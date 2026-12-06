import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { Router } from './router.js';
import { sendJson, sendText, sendHtml, readRawBody } from './respond.js';
import { authenticate, verifyCsrf, sessionCookie, clearSessionCookie, publicUser, changePassword, createSession, revokeSession } from '../auth.js';
import { AppError, errors } from '../util/validate.js';
import { rateLimit } from './rate-limit.js';
import { logger } from '../util/logger.js';
import { registerRoutes } from '../routes/index.js';
import { renderQuotePage, renderUnsubscribePage } from './public-pages.js';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function securityHeaders(extra = {}) {
  return {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    ...(config.appUrl.startsWith('https://') ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
    ...extra,
  };
}

function serveStatic(res, pathname) {
  let relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const resolved = path.resolve(config.publicDir, relative);
  if (!resolved.startsWith(path.resolve(config.publicDir) + path.sep) && resolved !== path.resolve(config.publicDir, 'index.html')) {
    sendText(res, 403, 'Forbidden'); return;
  }
  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    const index = path.resolve(config.publicDir, 'index.html');
    if (!fs.existsSync(index)) { sendText(res, 404, 'UI not built'); return; }
    const body = fs.readFileSync(index);
    res.writeHead(200, securityHeaders({ 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-cache' }));
    res.end(body); return;
  }
  const ext = path.extname(resolved);
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };
  const body = fs.readFileSync(resolved);
  res.writeHead(200, securityHeaders({ 'Content-Type': types[ext] || 'application/octet-stream', 'Content-Length': body.length, 'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300' }));
  res.end(body);
}

export function createHttpServer({ db, worker = null }) {
  const router = new Router();
  registerRoutes(router, { db, worker });

  return http.createServer(async (req, res) => {
    const requestId = `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const started = Date.now();
    const url = new URL(req.url || '/', config.appUrl);
    const pathname = decodeURIComponent(url.pathname);
    const ip = req.socket?.remoteAddress || 'unknown';
    try {
      const general = rateLimit(`http:${ip}`, { limit: 600, windowMs: 60_000 });
      if (!general.allowed) {
        res.setHeader('Retry-After', String(general.retryAfter));
        throw errors.tooMany('Too many requests');
      }
      // Public HTML utilities
      if (req.method === 'GET' && pathname.startsWith('/u/')) {
        const token = pathname.slice(3);
        const html = await renderUnsubscribePage(db, token, false);
        return sendHtml(res, 200, html, securityHeaders());
      }
      if (req.method === 'POST' && pathname.startsWith('/u/')) {
        const token = pathname.slice(3);
        const html = await renderUnsubscribePage(db, token, true);
        return sendHtml(res, 200, html, securityHeaders());
      }
      if (req.method === 'GET' && pathname.startsWith('/q/')) {
        const token = pathname.slice(3);
        const html = await renderQuotePage(db, token);
        return sendHtml(res, html ? 200 : 404, html || 'Quotation not found', securityHeaders());
      }
      if (pathname === '/healthz' || pathname === '/api/health') {
        return sendJson(res, 200, { ok: true, version: config.version, time: new Date().toISOString() });
      }
      if (pathname.startsWith('/api/')) {
        const match = router.match(req.method, pathname);
        if (!match) throw errors.notFound('API route not found');
        const { route, params } = match;
        const publicRoute = route.options.public === true;
        let auth = null;
        if (!publicRoute) {
          auth = authenticate(db, req);
          if (!auth) throw errors.unauthorized();
          if (auth.user.must_change_password && !['/api/auth/me', '/api/auth/change-password', '/api/auth/logout'].includes(pathname)) {
            throw new AppError(403, 'password_change_required', 'You must change your initial password before continuing');
          }
          if (MUTATING.has(req.method)) verifyCsrf(auth, req);
        }
        let rawBody = null;
        let body = {};
        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
          const upload = pathname === '/api/knowledge/documents';
          rawBody = await readRawBody(req, upload ? config.uploadMaxBytes + 1024 * 1024 : config.requestBodyLimit);
          const type = String(req.headers['content-type'] || '');
          if (type.includes('application/json') && rawBody.length) {
            try { body = JSON.parse(rawBody.toString('utf8')); } catch { throw errors.badRequest('Request body must be valid JSON'); }
          }
        }
        const ctx = {
          req, res, db, worker, auth, user: auth?.user || null, params, query: Object.fromEntries(url.searchParams),
          body, rawBody, ip, requestId, method: req.method, pathname,
          setCookie: (cookie) => res.setHeader('Set-Cookie', cookie),
          login: (user) => {
            const session = createSession(db, user, { ip, userAgent: req.headers['user-agent'] });
            res.setHeader('Set-Cookie', sessionCookie(session.token, session.expiresAt));
            return { user: publicUser(user), csrf: session.csrf, expiresAt: session.expiresAt };
          },
          logout: () => { revokeSession(db, auth?.sessionId); res.setHeader('Set-Cookie', clearSessionCookie()); },
          changePassword: (current, next) => changePassword(db, auth.user.id, current, next),
          log: logger,
          config,
        };
        await route.handler(ctx);
        if (!res.writableEnded) throw new Error('Handler did not send a response');
        return;
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        if (pathname.startsWith('/api/')) return;
        return serveStatic(res, pathname);
      }
      throw errors.notFound('Not found');
    } catch (error) {
      const status = error instanceof AppError ? error.status : 500;
      if (status >= 500) logger.error('Request failed', { requestId, method: req.method, pathname, error });
      else logger.warn('Request rejected', { requestId, status, code: error.code || 'error', pathname });
      if (!res.headersSent) {
        sendJson(res, status, {
          error: {
            code: error.code || 'internal_error',
            message: status >= 500 && !(error instanceof AppError) ? 'Internal server error' : error.message,
            details: error.details || undefined,
            requestId,
          },
        }, securityHeaders());
      } else {
        try { res.end(); } catch { /* ignore */ }
      }
    } finally {
      logger.debug('Request completed', { requestId, method: req.method, pathname, status: res.statusCode, ms: Date.now() - started });
    }
  });
}
