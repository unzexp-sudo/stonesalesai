import dns from 'node:dns/promises';
import net from 'node:net';
import { AppError } from '../util/validate.js';
import { config } from '../config.js';
import { logger } from '../util/logger.js';

const PRIVATE_V4 = [
  ['10.0.0.0', 8], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.168.0.0', 8], ['100.64.0.0', 10], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['0.0.0.0', 8],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
];

function ipv4ToInt(ip) {
  return ip.split('.').reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0;
}

export function isPrivateAddress(address) {
  if (!address) return true;
  if (net.isIPv4(address)) {
    const ip = ipv4ToInt(address);
    return PRIVATE_V4.some(([base, bits]) => {
      const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
      return (ip & mask) === (ipv4ToInt(base) & mask);
    });
  }
  if (net.isIPv6(address)) {
    const normalized = address.toLowerCase();
    if (normalized === '::1' || normalized === '::') return true;
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
    if (normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) return true;
    if (normalized.startsWith('::ffff:')) return isPrivateAddress(normalized.slice(7));
    return false;
  }
  return true;
}

export async function assertPublicUrl(rawUrl) {
  let url;
  try { url = new URL(rawUrl); } catch { throw new AppError(400, 'invalid_url', 'Invalid URL'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new AppError(400, 'invalid_url', 'Only http(s) URLs are allowed');
  if (url.username || url.password) throw new AppError(400, 'invalid_url', 'URLs with credentials are not allowed');
  if (url.port && !['80', '443'].includes(url.port)) {
    // Non-standard ports are allowed only when they still resolve publicly.
  }
  if (config.allowPrivateFetch) return url;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new AppError(400, 'blocked_url', 'Private hostnames are not allowed');
  }
  if (net.isIP(host)) {
    if (isPrivateAddress(host)) throw new AppError(400, 'blocked_url', 'Private IP addresses are not allowed');
    return url;
  }
  let addresses;
  try {
    addresses = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new AppError(400, 'dns_error', `Could not resolve host: ${host}`);
  }
  if (!addresses.length || addresses.some((entry) => isPrivateAddress(entry.address))) {
    throw new AppError(400, 'blocked_url', 'Host resolves to a private or reserved address');
  }
  return url;
}

async function readLimited(response, maxBytes) {
  const reader = response.body?.getReader();
  if (!reader) return { buffer: Buffer.alloc(0), truncated: false };
  const chunks = [];
  let total = 0;
  let truncated = false;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      truncated = true;
      chunks.push(value.subarray(0, Math.max(0, value.length - (total - maxBytes))));
      try { await reader.cancel(); } catch { /* ignore */ }
      break;
    }
    chunks.push(value);
  }
  return { buffer: Buffer.concat(chunks), truncated };
}

export async function safeFetch(rawUrl, { maxBytes = 2 * 1024 * 1024, timeoutMs = 15000, headers = {}, method = 'GET', body = undefined, maxRedirects = 3, accept = 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5' } = {}) {
  let current = rawUrl;
  for (let redirects = 0; redirects <= maxRedirects; redirects += 1) {
    const url = await assertPublicUrl(current);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await fetch(url, {
        method, headers: {
          'User-Agent': 'StoneIntelligenceBot/1.0 (permitted B2B research; contact site owner to opt out)',
          Accept: accept,
          'Accept-Language': 'en;q=0.8',
          ...headers,
        },
        body, redirect: 'manual', signal: controller.signal,
      });
    } catch (error) {
      clearTimeout(timer);
      if (error.name === 'AbortError') throw new AppError(504, 'fetch_timeout', 'Upstream request timed out');
      throw new AppError(502, 'fetch_failed', `Could not fetch ${url.hostname}`);
    }
    clearTimeout(timer);
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location) throw new AppError(502, 'fetch_failed', 'Redirect without a location');
      current = new URL(location, url).toString();
      continue;
    }
    const contentType = response.headers.get('content-type') || '';
    const { buffer, truncated } = await readLimited(response, maxBytes);
    return { status: response.status, headers: Object.fromEntries(response.headers), contentType, url: url.toString(), text: buffer.toString('utf8'), buffer, truncated };
  }
  throw new AppError(502, 'too_many_redirects', 'Too many redirects');
}

const robotsCache = new Map();

function parseRobots(content, userAgent) {
  const lines = String(content).split(/\r?\n/);
  const groups = [];
  let current = null;
  for (const raw of lines) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const [keyRaw, ...rest] = line.split(':');
    const key = keyRaw.trim().toLowerCase();
    const value = rest.join(':').trim();
    if (key === 'user-agent') {
      if (!current || current.rules.length) { current = { agents: [], rules: [] }; groups.push(current); }
      current.agents.push(value.toLowerCase());
    } else if ((key === 'disallow' || key === 'allow') && current) {
      current.rules.push({ type: key, path: value });
    }
  }
  const uaLower = userAgent.toLowerCase();
  const relevant = groups.filter((g) => g.agents.some((a) => a === '*' || uaLower.includes(a)));
  const rules = relevant.flatMap((g) => g.rules).filter((r) => r.path);
  return rules;
}

export async function robotsAllowed(rawUrl) {
  const url = new URL(rawUrl);
  const origin = url.origin;
  if (robotsCache.has(origin)) return robotsAllowedPath(url, robotsCache.get(origin));
  let rules = [];
  try {
    const response = await safeFetch(`${origin}/robots.txt`, { maxBytes: 200_000, timeoutMs: 6000 });
    if (response.status === 200) rules = parseRobots(response.text, 'StoneIntelligenceBot');
    else if (response.status === 401 || response.status === 403) rules = [{ type: 'disallow', path: '/' }];
  } catch {
    rules = [];
  }
  robotsCache.set(origin, rules);
  return robotsAllowedPath(url, rules);
}

function robotsAllowedPath(url, rules) {
  const path = `${url.pathname}${url.search}`;
  let allowed = true;
  let matchLength = -1;
  for (const rule of rules) {
    if (!path.startsWith(rule.path)) continue;
    if (rule.path.length > matchLength) {
      matchLength = rule.path.length;
      allowed = rule.type === 'allow';
    }
  }
  return allowed;
}

export async function safeFetchPage(rawUrl, opts = {}) {
  const allowed = await robotsAllowed(rawUrl);
  if (!allowed) throw new AppError(403, 'robots_disallowed', 'The site robots.txt disallows this fetch');
  return safeFetch(rawUrl, opts);
}

export function extractHtmlSignals(html, baseUrl = '') {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.replace(/\s+/g, ' ').trim() || '';
  const description = /<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i.exec(html)?.[1]
    || /<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i.exec(html)?.[1] || '';
  const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1]?.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() || '';
  const emails = [...new Set((html.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || []).map((e) => e.toLowerCase()))].slice(0, 30);
  const phones = [...new Set((html.match(/(?:\+?\d[\d\s().-]{7,}\d)/g) || []).map((p) => p.trim()))].slice(0, 30);
  const linkedin = [...new Set((html.match(/https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/[^\s"'<>]+/gi) || []))].slice(0, 20);
  const instagram = [...new Set((html.match(/https?:\/\/(?:www\.)?instagram\.com\/[^\s"'<>]+/gi) || []))].slice(0, 20);
  const addresses = [...new Set((html.match(/\b(?:street|st\.|road|rd\.|avenue|ave\.|boulevard|blvd\.|jalan|jl\.|soi|đường|quận|kecamatan|district|city)\b[^<\n]{0,160}/gi) || []))].slice(0, 20).map((s) => s.trim());
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
  return { title, description, h1, emails, phones, linkedin, instagram, addresses, text, textLength: text.length, baseUrl };
}

export function extractLinks(html, baseUrl) {
  const links = [];
  for (const match of String(html).matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    try {
      const url = new URL(match[1], baseUrl).toString();
      if (!/^https?:/i.test(url)) continue;
      links.push({ url, text: match[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() });
    } catch { /* ignore */ }
  }
  return links.slice(0, 500);
}
