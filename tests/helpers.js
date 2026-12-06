import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import crypto from 'node:crypto';

let counter = 0;

export async function setupApp({ name = 'test' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `stone-${name}-`));
  process.env.NODE_ENV = 'test';
  process.env.DATA_DIR = dir;
  process.env.STONE_TEST_ALLOW_PRIVATE_FETCH = '1';
  const { createApp } = await import('../src/app.js');
  const { createUser } = await import('../src/auth.js');
  const app = await createApp({ dbPath: path.join(dir, 'stone.sqlite'), startWorker: false, bootstrap: false, seed: true });
  createUser(app.db, { email: 'admin@test.local', password: 'TestPassword123!', name: 'Test Admin', role: 'admin', mustChangePassword: false });
  const started = await app.start(0, '127.0.0.1');
  const client = makeClient(started.url);
  await client.login('admin@test.local', 'TestPassword123!');
  return { app, db: app.db, dir, ...started, client };
}

export function makeClient(baseUrl) {
  let cookie = '';
  let csrf = '';
  const request = async (method, urlPath, { body, form, raw, headers = {}, treatError = false } = {}) => {
    const h = { ...headers };
    if (cookie) h.cookie = cookie;
    if (csrf && !['GET', 'HEAD'].includes(method)) h['x-csrf-token'] = csrf;
    if (body !== undefined) h['content-type'] = 'application/json';
    const response = await fetch(baseUrl + urlPath, {
      method, headers: h,
      body: form || (raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined),
    });
    const setCookie = response.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const text = await response.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
    if (!response.ok && !treatError) {
      const error = new Error(json?.error?.message || `HTTP ${response.status}`);
      error.status = response.status; error.payload = json;
      throw error;
    }
    return { status: response.status, json, text, headers: response.headers };
  };
  return {
    baseUrl,
    request,
    get: (p, opts) => request('GET', p, opts),
    post: (p, body, opts) => request('POST', p, { ...opts, body }),
    patch: (p, body, opts) => request('PATCH', p, { ...opts, body }),
    async login(email, password) {
      const result = await request('POST', '/api/auth/login', { body: { email, password } });
      csrf = result.json.csrf;
      return result.json;
    },
    get csrf() { return csrf; },
    get cookie() { return cookie; },
  };
}

export async function startWebsite({ name = 'PT Nusantara Industrial Supplies', email = 'procurement@example.test' } = {}) {
  const requests = [];
  const pages = {
    '/': `<!doctype html><html><head><title>${name} — Industrial Distributor</title><meta name="description" content="PT Nusantara Industrial Supplies is a distributor of industrial anchors and construction products in Indonesia."></head><body><h1>${name}</h1><p>We distribute industrial anchors, fasteners and construction products across Indonesia.</p><a href="/contact">Contact</a><a href="/about">About</a></body></html>`,
    '/contact': `<!doctype html><html><head><title>Contact ${name}</title></head><body><h1>Contact us</h1><p>Budi Santoso</p><p>Procurement Manager</p><a href="mailto:${email}">Budi Santoso</a><p>+62 812 3456 7890</p><p>Jakarta, Indonesia</p></body></html>`,
    '/about': `<!doctype html><html><head><title>About ${name}</title></head><body><h1>About</h1><p>Established distributor serving contractors and industrial buyers in Indonesia.</p></body></html>`,
    '/robots.txt': 'User-agent: *\nAllow: /\n',
  };
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    if (req.url === '/robots.txt') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end(pages['/robots.txt']); }
    const html = pages[req.url.split('?')[0]];
    if (html) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(html); }
    res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return { server, baseUrl, requests, close: () => new Promise((r) => server.close(r)) };
}

export async function startFakeSmtp() {
  const messages = [];
  const connections = [];
  const server = net.createServer((socket) => {
    connections.push(socket);
    socket.setEncoding('utf8');
    socket.write('220 stone-test ESMTP\r\n');
    let buffer = '';
    let inData = false;
    let dataLines = [];
    let authStep = 0;
    socket.on('data', (chunk) => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (inData) {
          if (line === '.') {
            inData = false;
            const raw = dataLines.join('\r\n');
            messages.push(raw);
            dataLines = [];
            socket.write('250 OK queued\r\n');
          } else {
            dataLines.push(line);
          }
          continue;
        }
        const upper = line.toUpperCase();
        if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
          socket.write('250-stone-test\r\n250-AUTH LOGIN PLAIN\r\n250 OK\r\n');
        } else if (upper === 'AUTH LOGIN') {
          authStep = 1; socket.write('334 VXNlcm5hbWU6\r\n');
        } else if (authStep === 1) {
          authStep = 2; socket.write('334 UGFzc3dvcmQ6\r\n');
        } else if (authStep === 2) {
          authStep = 3; socket.write('235 Authentication successful\r\n');
        } else if (upper.startsWith('MAIL FROM') || upper.startsWith('RCPT TO')) {
          socket.write('250 OK\r\n');
        } else if (upper === 'DATA') {
          inData = true; socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
        } else if (upper === 'QUIT') {
          socket.write('221 Bye\r\n'); socket.end();
        } else if (upper === 'RSET' || upper === 'NOOP') {
          socket.write('250 OK\r\n');
        } else {
          socket.write('250 OK\r\n');
        }
      }
    });
    socket.on('error', () => {});
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    host: '127.0.0.1', port: server.address().port, messages,
    close: () => new Promise((resolve) => { for (const s of connections) s.destroy(); server.close(resolve); }),
    decodedMessages: () => messages.map((raw) => {
      const [headerBlock, body] = raw.split('\r\n\r\n');
      let text = body || '';
      try { text = Buffer.from(text.replace(/\r?\n/g, ''), 'base64').toString('utf8'); } catch { /* plain */ }
      return { raw, headers: headerBlock, text };
    }),
  };
}

export function signWebhook(secret, raw) {
  return `sha256=${crypto.createHmac('sha256', secret).update(raw).digest('hex')}`;
}

export async function activateEmailChannel(db, { smtpPort = 2525, secret = 'webhook-secret' } = {}) {
  const { configureIntegration, setIntegrationStatus } = await import('../src/integrations/registry.js');
  const { setSetting } = await import('../src/db/index.js');
  configureIntegration(db, 'smtp', {
    config: { host: '127.0.0.1', port: smtpPort, secure: false, requireTLS: false, fromEmail: 'sales@stone.test', fromName: 'Stone Export Sales' },
    secrets: { username: 'sales@stone.test', password: 'secret' }, enabled: true, notes: 'test',
  }, { id: 'test', name: 'Test' });
  setIntegrationStatus(db, 'smtp', 'tested', { testOk: true });
  db.run("UPDATE channel_policies SET enabled = 1, automation_level = 'approval_required', requires_optin = 0, daily_cap = 50, hourly_cap = 20, updated_at = ? WHERE channel = 'email'", new Date().toISOString());
  db.run("UPDATE country_policies SET status = 'approved', review_status = 'approved', requires_consent = 0, requires_optin = 0, quiet_hours_json = '{\"start\":\"00:00\",\"end\":\"00:00\"}', daily_cap = 50, updated_at = ? WHERE country_code = 'ID' AND channel = 'email'", new Date().toISOString());
  db.run("UPDATE country_policies SET status = 'approved', review_status = 'approved', requires_consent = 0, requires_optin = 0, quiet_hours_json = '{\"start\":\"00:00\",\"end\":\"00:00\"}', daily_cap = 50, updated_at = ? WHERE channel = 'email'", new Date().toISOString());
  setSetting(db, 'outbound.enabled', true, 'test');
  setSetting(db, 'outreach.require_human_approval', true, 'test');
  configureIntegration(db, 'email_webhook', { config: {}, secrets: { secret }, enabled: true }, { id: 'test', name: 'Test' });
}

export function uniqueName(prefix = 'Buyer') {
  counter += 1;
  return `${prefix} ${Date.now().toString(36)} ${counter}`;
}

export async function createQualifiedCompany(client, db, { website = null, countryCode = 'ID' } = {}) {
  const { recordEvidence, markVerified } = await import('../src/domain/companies.js');
  const company = (await client.post('/api/companies', {
    name: uniqueName('PT Stone Buyer'), countryCode, website,
    businessType: 'distributor', category: 'stone cladding and industrial supplies',
    description: 'Distributor of stone cladding, anchors and construction supplies for contractors.',
    sourceUrl: website,
  })).json.company;
  recordEvidence(db, {
    companyId: company.id, claimType: 'business_description', claim: 'Public company profile describes stone cladding and construction product distribution.',
    classification: 'confirmed', confidence: 0.9, sourceUrl: website || 'https://example.test/about', sourceTitle: 'Company profile', reliability: 'high',
  });
  markVerified(db, company.id, { status: 'verified', notes: 'Test fixture verified' });
  return company;
}

export function rawEmailPayload({ from, to = 'sales@stone.test', subject = 'Re: enquiry', text, messageId = `<${crypto.randomUUID()}@example.test>`, inReplyTo = null }) {
  return { from, to, subject, text, messageId, inReplyTo, provider: 'test' };
}
