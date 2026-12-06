import { AppError } from '../util/validate.js';
import { getIntegrationRuntime, setIntegrationStatus } from './registry.js';
import { logger } from '../util/logger.js';

async function fetchJson(url, { headers = {}, timeoutMs = 15000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { headers, signal: controller.signal });
    const text = await response.text();
    let json;
    try { json = JSON.parse(text); } catch { throw new AppError(502, 'search_bad_response', 'Search provider returned invalid JSON'); }
    if (!response.ok) throw new AppError(502, 'search_failed', `Search provider HTTP ${response.status}: ${text.slice(0, 300)}`);
    return json;
  } catch (error) {
    if (error.name === 'AbortError') throw new AppError(504, 'search_timeout', 'Search provider timed out');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export function searchConfigured(db) {
  const integration = getIntegrationRuntime(db, 'search');
  if (!integration || !integration.enabled) return false;
  const provider = integration.config.provider;
  if (!provider) return false;
  const key = integration.credentials.apiKey;
  return Boolean(key);
}

export async function searchWeb(db, query, { count = 10 } = {}) {
  const integration = getIntegrationRuntime(db, 'search');
  if (!integration || !integration.enabled) {
    throw new AppError(503, 'search_not_configured', 'No permitted web search provider is configured. Configure Search in Integrations or supply companies via CSV/manual entry.');
  }
  const provider = integration.config.provider;
  const apiKey = integration.credentials.apiKey;
  if (!provider || !apiKey) throw new AppError(503, 'search_not_configured', 'Search provider credentials are missing.');
  const limit = Math.min(Math.max(Number(count) || 10, 1), 20);
  let results = [];
  try {
    if (provider === 'brave') {
      const url = new URL('https://api.search.brave.com/res/v1/web/search');
      url.searchParams.set('q', query);
      url.searchParams.set('count', String(limit));
      const data = await fetchJson(url, { headers: { Accept: 'application/json', 'X-Subscription-Token': apiKey } });
      results = (data.web?.results || []).map((r) => ({ title: r.title, url: r.url, description: r.description, source: 'brave' }));
    } else if (provider === 'google') {
      const cx = integration.config.cx;
      if (!cx) throw new AppError(503, 'search_not_configured', 'Google Programmable Search requires a cx search engine ID.');
      const url = new URL('https://www.googleapis.com/customsearch/v1');
      url.searchParams.set('key', apiKey);
      url.searchParams.set('cx', cx);
      url.searchParams.set('q', query);
      url.searchParams.set('num', String(Math.min(limit, 10)));
      const data = await fetchJson(url);
      results = (data.items || []).map((r) => ({ title: r.title, url: r.link, description: r.snippet, source: 'google' }));
    } else if (provider === 'serpapi') {
      const url = new URL('https://serpapi.com/search.json');
      url.searchParams.set('engine', 'google');
      url.searchParams.set('q', query);
      url.searchParams.set('api_key', apiKey);
      url.searchParams.set('num', String(limit));
      const data = await fetchJson(url);
      results = (data.organic_results || []).map((r) => ({ title: r.title, url: r.link, description: r.snippet, source: 'serpapi' }));
    } else if (provider === 'bing') {
      const url = new URL('https://api.bing.microsoft.com/v7.0/search');
      url.searchParams.set('q', query);
      url.searchParams.set('count', String(limit));
      const data = await fetchJson(url, { headers: { 'Ocp-Apim-Subscription-Key': apiKey } });
      results = (data.webPages?.value || []).map((r) => ({ title: r.name, url: r.url, description: r.snippet, source: 'bing' }));
    } else {
      throw new AppError(503, 'search_not_configured', `Unsupported search provider: ${provider}`);
    }
    return results.filter((r) => r.url && /^https?:\/\//.test(r.url)).slice(0, limit);
  } catch (error) {
    logger.error('Search provider failed', { provider, error });
    setIntegrationStatus(db, 'search', 'error', { error: error.message });
    if (error instanceof AppError) throw error;
    throw new AppError(502, 'search_failed', 'Search provider request failed');
  }
}

export async function testSearch(db) {
  const results = await searchWeb(db, 'industrial distributor Indonesia', { count: 3 });
  return { ok: true, resultCount: results.length, sample: results.slice(0, 2) };
}
