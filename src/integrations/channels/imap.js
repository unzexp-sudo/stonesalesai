import tls from 'node:tls';
import { AppError } from '../../util/validate.js';
import { getIntegrationRuntime, setIntegrationStatus } from '../registry.js';
import { findContactForInbound, recordInbound } from '../../domain/messaging.js';
import { addAlert } from '../../db/index.js';
import { logger } from '../../util/logger.js';

function quote(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

class ImapClient {
  constructor({ host, port = 993, timeoutMs = 20000 }) {
    this.host = host;
    this.port = port;
    this.timeoutMs = timeoutMs;
    this.tag = 0;
    this.buffer = Buffer.alloc(0);
    this.socket = null;
  }

  connect() {
    return new Promise((resolve, reject) => {
      if (!this.host) return reject(new AppError(400, 'imap_config', 'IMAP host is required'));
      const socket = tls.connect({ host: this.host, port: this.port, servername: this.host, rejectUnauthorized: true });
      const timer = setTimeout(() => { socket.destroy(); reject(new AppError(504, 'imap_timeout', 'IMAP connection timed out')); }, this.timeoutMs);
      socket.once('secureConnect', () => { clearTimeout(timer); resolve(socket); });
      socket.once('error', (error) => { clearTimeout(timer); reject(new AppError(502, 'imap_connect', `IMAP connection failed: ${error.message}`)); });
    });
  }

  attach(socket) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    socket.on('data', (chunk) => { this.buffer = Buffer.concat([this.buffer, chunk]); });
    socket.on('error', () => { /* handled by command timeouts */ });
  }

  async command(text) {
    const tag = `A${++this.tag}`;
    const marker = new RegExp(`(?:^|\\r\\n)${tag} (OK|NO|BAD)(?: |\\r\\n)`);
    this.buffer = Buffer.alloc(0);
    this.socket.write(`${tag} ${text}\r\n`);
    const started = Date.now();
    while (Date.now() - started < this.timeoutMs) {
      const textBuffer = this.buffer.toString('latin1');
      const match = marker.exec(textBuffer);
      if (match) {
        const data = Buffer.from(this.buffer);
        this.buffer = Buffer.alloc(0);
        return { tag, status: match[1], data, text: data.toString('latin1') };
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new AppError(504, 'imap_timeout', 'IMAP command timed out');
  }

  async login(username, password) {
    const result = await this.command(`LOGIN ${quote(username)} ${quote(password)}`);
    if (result.status !== 'OK') throw new AppError(502, 'imap_auth', 'IMAP login failed');
  }

  async select(mailbox = 'INBOX') {
    const result = await this.command(`SELECT ${quote(mailbox)}`);
    if (result.status !== 'OK') throw new AppError(502, 'imap_select', 'IMAP mailbox selection failed');
    const exists = /\* (\d+) EXISTS/.exec(result.text);
    return { exists: exists ? Number(exists[1]) : 0 };
  }

  async searchUnseen() {
    const result = await this.command('UID SEARCH UNSEEN');
    if (result.status !== 'OK') throw new AppError(502, 'imap_search', 'IMAP search failed');
    const match = /\* SEARCH([\d\s]*)\r?\n/.exec(result.text);
    if (!match) return [];
    return match[1].trim().split(/\s+/).filter(Boolean).map(Number).slice(0, 25);
  }

  async fetchMessage(uid) {
    const result = await this.command(`UID FETCH ${uid} (BODY.PEEK[])`);
    if (result.status !== 'OK') throw new AppError(502, 'imap_fetch', `IMAP fetch failed for UID ${uid}`);
    const text = result.data.toString('latin1');
    const literalStart = text.indexOf('{');
    if (literalStart < 0) return null;
    const closeBrace = text.indexOf('}', literalStart);
    const size = Number(text.slice(literalStart + 1, closeBrace));
    if (!Number.isFinite(size) || size <= 0 || size > 25 * 1024 * 1024) return null;
    const dataStart = text.indexOf('\r\n', closeBrace) + 2;
    if (dataStart < 2) return null;
    return Buffer.from(text.slice(dataStart, dataStart + size), 'latin1');
  }

  async markSeen(uid) {
    const result = await this.command(`UID STORE ${uid} +FLAGS (\\Seen)`);
    return result.status === 'OK';
  }

  async logout() {
    try { await this.command('LOGOUT'); } catch { /* ignore */ }
    try { this.socket?.end(); } catch { /* ignore */ }
  }
}

function decodeQuotedPrintable(input) {
  return Buffer.from(String(input)
    .replace(/=(?:\r\n|\n)/g, '')
    .replace(/=([0-9A-F]{2})/gi, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16))), 'latin1').toString('utf8');
}

function decodeEncodedWords(value) {
  return String(value || '').replace(/=\?([^?]+)\?([BQ])\?([^?]*)\?=/gi, (_, charset, encoding, data) => {
    try {
      if (encoding.toUpperCase() === 'B') return Buffer.from(data, 'base64').toString('utf8');
      const decoded = data.replace(/_/g, ' ').replace(/=([0-9A-F]{2})/gi, (__, hex) => String.fromCharCode(Number.parseInt(hex, 16)));
      return Buffer.from(decoded, 'latin1').toString('utf8');
    } catch { return data; }
  });
}

function parseHeaders(block) {
  const headers = {};
  let current = null;
  for (const line of String(block).split(/\r?\n/)) {
    if (/^\s/.test(line) && current) { headers[current] += ` ${line.trim()}`; continue; }
    const index = line.indexOf(':');
    if (index < 0) continue;
    current = line.slice(0, index).trim().toLowerCase();
    headers[current] = line.slice(index + 1).trim();
  }
  return headers;
}

function extractEmailAddress(value) {
  const match = /<([^>]+)>/.exec(value) || /\b([^\s<>]+@[^\s<>]+)\b/.exec(value);
  return match ? match[1].trim().toLowerCase() : null;
}

function extractBody(raw, contentType = '', transferEncoding = '') {
  const [headerBlock, ...rest] = raw.split(/\r?\n\r?\n/);
  const body = rest.join('\n\n');
  const boundaryMatch = /boundary="?([^";]+)"?/i.exec(contentType);
  if (/multipart\//i.test(contentType) && boundaryMatch) {
    const parts = body.split(`--${boundaryMatch[1]}`);
    let plain = '';
    let html = '';
    for (const part of parts) {
      const trimmed = part.replace(/^\r?\n/, '');
      if (!trimmed.trim() || trimmed.startsWith('--')) continue;
      const [headers, ...bodyParts] = trimmed.split(/\r?\n\r?\n/);
      const partHeaders = parseHeaders(headers);
      const partType = partHeaders['content-type'] || 'text/plain';
      let content = bodyParts.join('\n\n');
      const encoding = (partHeaders['content-transfer-encoding'] || '').toLowerCase();
      if (encoding === 'base64') content = Buffer.from(content.replace(/\s+/g, ''), 'base64').toString('utf8');
      else if (encoding === 'quoted-printable') content = decodeQuotedPrintable(content);
      if (/multipart\//i.test(partType)) content = extractBody(trimmed, partType);
      if (/text\/plain/i.test(partType)) plain += `${content}\n`;
      else if (/text\/html/i.test(partType)) html += `${content}\n`;
    }
    if (plain.trim()) return plain.trim();
    if (html.trim()) return html.replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    return '';
  }
  let content = body;
  if (String(transferEncoding).toLowerCase() === 'base64') content = Buffer.from(content.replace(/\s+/g, ''), 'base64').toString('utf8');
  else if (String(transferEncoding).toLowerCase() === 'quoted-printable') content = decodeQuotedPrintable(content);
  if (/text\/html/i.test(contentType)) {
    content = content.replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
  }
  return content.trim();
}

export function parseEmail(raw) {
  const text = raw.toString('utf8');
  const splitIndex = text.search(/\r?\n\r?\n/);
  if (splitIndex < 0) return null;
  const headers = parseHeaders(text.slice(0, splitIndex));
  const body = extractBody(text, headers['content-type'] || 'text/plain', headers['content-transfer-encoding'] || '');
  const from = extractEmailAddress(headers.from || '');
  return {
    from, to: extractEmailAddress(headers.to || ''), subject: decodeEncodedWords(headers.subject || ''),
    messageId: (headers['message-id'] || '').replace(/[<>]/g, '') || null,
    inReplyTo: (headers['in-reply-to'] || '').replace(/[<>]/g, '') || null,
    date: headers.date ? new Date(headers.date).toISOString() : new Date().toISOString(),
    body, headers,
  };
}

export async function verifyImap(runtime) {
  const client = new ImapClient({ host: runtime.config.host, port: Number(runtime.config.port) || 993, timeoutMs: Number(runtime.config.timeoutMs) || 15000 });
  try {
    client.attach(await client.connect());
    const greeting = await client.command('CAPABILITY');
    if (greeting.status !== 'OK') throw new AppError(502, 'imap_capability', 'IMAP capability check failed');
    await client.login(runtime.credentials.username, runtime.credentials.password);
    const mailbox = await client.select(runtime.config.mailbox || 'INBOX');
    await client.logout();
    return { ok: true, mailbox, exists: mailbox.exists };
  } catch (error) {
    try { client.socket?.destroy(); } catch { /* ignore */ }
    throw error;
  }
}

export async function pollImapMailbox(db) {
  const runtime = getIntegrationRuntime(db, 'imap');
  if (!runtime || !runtime.enabled) return { skipped: 'imap_disabled' };
  if (!runtime.credentials.username || !runtime.credentials.password) return { skipped: 'imap_credentials_missing' };
  const client = new ImapClient({ host: runtime.config.host, port: Number(runtime.config.port) || 993, timeoutMs: Number(runtime.config.timeoutMs) || 20000 });
  const results = { fetched: 0, matched: 0, unmatched: 0, errors: [] };
  try {
    client.attach(await client.connect());
    await client.command('CAPABILITY');
    await client.login(runtime.credentials.username, runtime.credentials.password);
    await client.select(runtime.config.mailbox || 'INBOX');
    const uids = await client.searchUnseen();
    for (const uid of uids) {
      try {
        const raw = await client.fetchMessage(uid);
        if (!raw) { results.errors.push({ uid, error: 'empty_literal' }); continue; }
        const email = parseEmail(raw);
        if (!email?.from) { results.errors.push({ uid, error: 'unparseable_email' }); await client.markSeen(uid); continue; }
        const contact = findContactForInbound(db, { channel: 'email', address: email.from });
        if (contact) {
          const company = db.get('SELECT * FROM companies WHERE id = ?', contact.company_id);
          const result = recordInbound(db, {
            channel: 'email', fromAddress: email.from, toAddress: email.to, body: email.body || email.subject,
            subject: email.subject, externalId: email.messageId, externalThreadId: email.inReplyTo || email.messageId || `uid:${uid}`,
            contact, company, meta: { imapUid: uid, inReplyTo: email.inReplyTo },
          });
          if (result.matched) results.matched += 1; else results.unmatched += 1;
        } else {
          results.unmatched += 1;
          addAlert(db, {
            severity: 'warning', type: 'inbound.unmatched', message: `Unmatched inbound email from ${email.from}: ${String(email.subject).slice(0, 200)}`,
            entityType: 'channel', entityId: 'email',
          });
        }
        await client.markSeen(uid);
        results.fetched += 1;
      } catch (error) {
        results.errors.push({ uid, error: error.message });
      }
    }
    await client.logout();
    if (results.fetched > 0) setIntegrationStatus(db, 'imap', 'operational', { testOk: true });
    return results;
  } catch (error) {
    logger.error('IMAP poll failed', { error });
    setIntegrationStatus(db, 'imap', 'error', { error: error.message });
    throw error;
  }
}
