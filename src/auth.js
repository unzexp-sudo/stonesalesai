import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';
import { hashPassword, verifyPassword, randomToken, sha256, safeEqual } from './util/crypto.js';
import { id, now, jsonParse } from './util/ids.js';
import { errors } from './util/validate.js';
import { logger } from './util/logger.js';

export const ROLES = ['admin', 'manager', 'sales', 'analyst', 'viewer'];

const ALL = [
  'company.read', 'company.write', 'contact.read', 'contact.write',
  'opportunity.read', 'opportunity.write', 'conversation.read', 'conversation.write',
  'outreach.read', 'outreach.write', 'outreach.send', 'knowledge.read', 'knowledge.write',
  'pricing.read', 'pricing.write', 'commercial.read', 'commercial.approve',
  'campaign.read', 'campaign.write', 'agent.read', 'agent.run', 'agent.configure',
  'integration.read', 'integration.configure', 'policy.read', 'policy.write',
  'user.manage', 'audit.read', 'settings.read', 'settings.write', 'approval.read',
  'approval.decide', 'backup.run', 'data.export', 'system.emergency', 'market.read',
  'report.read', 'learning.read',
];

export const ROLE_PERMISSIONS = {
  admin: new Set(ALL),
  manager: new Set([...ALL.filter((p) => p !== 'user.manage' && p !== 'settings.write' && p !== 'integration.configure'), 'system.emergency']),
  sales: new Set([
    'company.read', 'company.write', 'contact.read', 'contact.write', 'opportunity.read', 'opportunity.write',
    'conversation.read', 'conversation.write', 'outreach.read', 'outreach.write', 'outreach.send',
    'knowledge.read', 'pricing.read', 'campaign.read', 'agent.read', 'agent.run', 'market.read',
    'report.read', 'approval.read', 'approval.decide', 'policy.read', 'settings.read', 'learning.read',
  ]),
  analyst: new Set([
    'company.read', 'company.write', 'contact.read', 'contact.write', 'opportunity.read',
    'conversation.read', 'knowledge.read', 'knowledge.write', 'pricing.read', 'campaign.read',
    'agent.read', 'agent.run', 'market.read', 'report.read', 'approval.read', 'policy.read',
    'settings.read', 'learning.read', 'integration.read', 'audit.read',
  ]),
  viewer: new Set([
    'company.read', 'contact.read', 'opportunity.read', 'conversation.read', 'outreach.read',
    'knowledge.read', 'pricing.read', 'campaign.read', 'agent.read', 'market.read', 'report.read',
    'policy.read', 'settings.read', 'learning.read',
  ]),
};

export function can(user, permission) {
  if (!user) return false;
  const perms = ROLE_PERMISSIONS[user.role];
  return Boolean(perms && perms.has(permission));
}

export function requirePermission(ctx, permission) {
  if (!ctx.user) throw errors.unauthorized();
  if (!can(ctx.user, permission)) throw errors.forbidden(`Missing permission: ${permission}`);
}

export function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id, email: user.email, name: user.name, role: user.role,
    status: user.status, mustChangePassword: Boolean(user.must_change_password),
    lastLoginAt: user.last_login_at, createdAt: user.created_at,
  };
}

export function createUser(db, { email, password, name, role = 'sales', mustChangePassword = false }) {
  if (!ROLES.includes(role)) throw errors.badRequest('Invalid role');
  const existing = db.get('SELECT id FROM users WHERE lower(email) = lower(?)', email);
  if (existing) throw errors.conflict('A user with that email already exists');
  const userId = id('usr');
  const ts = now();
  db.insert('users', {
    id: userId, email: String(email).trim().toLowerCase(), password_hash: hashPassword(password),
    name, role, status: 'active', must_change_password: mustChangePassword ? 1 : 0,
    created_at: ts, updated_at: ts, last_login_at: null,
  });
  return db.get('SELECT * FROM users WHERE id = ?', userId);
}

export function bootstrapAdmin(db) {
  const existing = db.get('SELECT COUNT(*) AS c FROM users');
  if (Number(existing.c) > 0) return null;
  const supplied = config.initialAdminPassword;
  if (supplied && String(supplied).length < 12) {
    throw new Error(
      `ADMIN_PASSWORD is too short: ${String(supplied).length} character(s), minimum is 12. `
      + 'Set a stronger ADMIN_PASSWORD before starting, or leave ADMIN_PASSWORD unset to have one generated into DATA_DIR/initial-admin.txt.',
    );
  }
  const password = supplied || crypto.randomBytes(18).toString('base64url');
  const user = createUser(db, {
    email: config.initialAdminEmail,
    password,
    name: 'Administrator',
    role: 'admin',
    mustChangePassword: true,
  });
  if (!config.initialAdminPassword) {
    const file = path.join(config.dataDir, 'initial-admin.txt');
    fs.writeFileSync(file, `email=${user.email}\npassword=${password}\ncreated=${now()}\n\nChange this password at first login, then delete this file.\n`, { mode: 0o600 });
    fs.chmodSync(file, 0o600);
    logger.warn('Initial administrator created. One-time credentials written to DATA_DIR/initial-admin.txt', { email: user.email, file });
  } else {
    logger.info('Initial administrator created from ADMIN_EMAIL', { email: user.email });
  }
  return user;
}

export function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (key) out[key] = decodeURIComponent(value);
  }
  return out;
}

export function sessionCookie(token, expiresAt) {
  const maxAge = Math.max(0, Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000));
  const secure = config.isProduction && config.appUrl.startsWith('https://') ? '; Secure' : '';
  return `sid=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`;
}

export function clearSessionCookie() {
  const secure = config.isProduction && config.appUrl.startsWith('https://') ? '; Secure' : '';
  return `sid=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure}`;
}

export function createSession(db, user, { ip = null, userAgent = null } = {}) {
  const token = randomToken(32);
  const csrf = randomToken(24);
  const expiresAt = new Date(Date.now() + config.sessionHours * 3600_000).toISOString();
  db.insert('sessions', {
    id: sha256(token), user_id: user.id, csrf_token: csrf, created_at: now(), expires_at: expiresAt,
    revoked_at: null, ip, user_agent: String(userAgent || '').slice(0, 500),
  });
  db.run('UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?', now(), now(), user.id);
  return { token, csrf, expiresAt };
}

export function authenticate(db, req) {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    const raw = authHeader.slice(7).trim();
    if (!raw) return null;
    const row = db.get(
      `SELECT k.*, u.id AS uid, u.email, u.name, u.role, u.status, u.must_change_password, u.last_login_at, u.created_at
       FROM api_keys k JOIN users u ON u.id = k.created_by
       WHERE k.key_hash = ? AND k.revoked_at IS NULL AND u.status = 'active'
         AND (k.expires_at IS NULL OR k.expires_at > ?)`,
      sha256(raw), now(),
    );
    if (!row) return null;
    db.run('UPDATE api_keys SET last_used_at = ? WHERE id = ?', now(), row.id);
    return {
      user: { id: row.uid, email: row.email, name: row.name, role: row.role, status: row.status, must_change_password: row.must_change_password, last_login_at: row.last_login_at, created_at: row.created_at },
      csrf: null, sessionId: null, method: 'api_key',
    };
  }
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies.sid;
  if (!token) return null;
  const sessionId = sha256(token);
  const row = db.get(
    `SELECT s.id AS session_id, s.csrf_token, s.expires_at, s.revoked_at,
            u.id, u.email, u.name, u.role, u.status, u.must_change_password, u.last_login_at, u.created_at
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.id = ?`,
    sessionId,
  );
  if (!row || row.revoked_at || new Date(row.expires_at) <= new Date() || row.status !== 'active') return null;
  return {
    user: {
      id: row.id, email: row.email, name: row.name, role: row.role, status: row.status,
      must_change_password: row.must_change_password, last_login_at: row.last_login_at, created_at: row.created_at,
    },
    csrf: row.csrf_token, sessionId, method: 'session',
  };
}

export function verifyCsrf(auth, req) {
  if (!auth || auth.method === 'api_key') return;
  const token = req.headers['x-csrf-token'];
  if (!token || !safeEqual(token, auth.csrf)) throw errors.forbidden('CSRF validation failed');
}

export function revokeSession(db, sessionId) {
  if (!sessionId) return;
  db.run('UPDATE sessions SET revoked_at = ? WHERE id = ?', now(), sessionId);
}

export function changePassword(db, userId, currentPassword, newPassword) {
  const user = db.get('SELECT * FROM users WHERE id = ?', userId);
  if (!user) throw errors.notFound('User not found');
  if (!verifyPassword(currentPassword, user.password_hash)) throw errors.forbidden('Current password is incorrect');
  if (String(newPassword).length < 12) throw errors.badRequest('New password must be at least 12 characters');
  if (currentPassword === newPassword) throw errors.badRequest('New password must differ from the current password');
  db.run('UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?', hashPassword(newPassword), now(), userId);
  db.run('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', now(), userId);
}

export function createApiKey(db, { name, role, createdBy, expiresAt = null }) {
  if (!ROLES.includes(role)) throw errors.badRequest('Invalid role');
  const raw = `sk_stone_${randomToken(24)}`;
  const keyId = id('key');
  db.insert('api_keys', {
    id: keyId, name, key_hash: sha256(raw), role, created_by: createdBy,
    created_at: now(), last_used_at: null, expires_at: expiresAt, revoked_at: null,
  });
  return { id: keyId, key: raw };
}

export function safeJson(value, fallback = null) {
  return jsonParse(value, fallback);
}
