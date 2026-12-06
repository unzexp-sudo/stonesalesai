import { publicUser, ROLE_PERMISSIONS, createSession, sessionCookie, revokeSession } from '../auth.js';
import { verifyPassword } from '../util/crypto.js';
import { errors, email as emailValidator } from '../util/validate.js';
import { rateLimit } from '../http/rate-limit.js';
import { getSetting } from '../db/index.js';
import { audit } from '../db/index.js';
import { ok, body, actor } from './helpers.js';

export function register(router, { db }) {
  router.get('/api/bootstrap/status', async (ctx) => {
    const users = db.get('SELECT COUNT(*) AS c FROM users').c;
    const setup = getSetting(db, 'setup.completed', false);
    return ok(ctx, {
      hasUsers: Number(users) > 0,
      setupCompleted: Boolean(setup),
      version: '1.0.0',
      organizationName: getSetting(db, 'organization.name', '') || null,
    });
  }, { public: true });

  router.post('/api/auth/login', async (ctx) => {
    const data = body(ctx);
    const email = emailValidator(data.email, { name: 'Email' });
    const limiter = rateLimit(`login:${ctx.ip}:${email}`, { limit: 10, windowMs: 15 * 60_000 });
    if (!limiter.allowed) throw errors.tooMany('Too many login attempts. Try again later.');
    const user = db.get('SELECT * FROM users WHERE lower(email) = lower(?)', email);
    if (!user || user.status !== 'active' || !verifyPassword(data.password || '', user.password_hash)) {
      audit(db, { actorType: 'anonymous', action: 'auth.login_failed', entityType: 'user', entityId: user?.id || null, ip: ctx.ip, requestId: ctx.requestId });
      throw errors.unauthorized('Invalid email or password');
    }
    const session = createSession(db, user, { ip: ctx.ip, userAgent: ctx.req.headers['user-agent'] });
    ctx.setCookie(sessionCookie(session.token, session.expiresAt));
    audit(db, { actorType: 'user', actorId: user.id, actorName: user.name, action: 'auth.login', entityType: 'user', entityId: user.id, ip: ctx.ip, requestId: ctx.requestId });
    return ok(ctx, { user: publicUser(user), csrf: session.csrf, expiresAt: session.expiresAt, permissions: [...(ROLE_PERMISSIONS[user.role] || [])] });
  }, { public: true });

  router.get('/api/auth/me', async (ctx) => {
    return ok(ctx, {
      user: publicUser(ctx.user), csrf: ctx.auth.csrf, permissions: [...(ROLE_PERMISSIONS[ctx.user.role] || [])],
      organizationName: getSetting(db, 'organization.name', '') || null,
    });
  });

  router.post('/api/auth/logout', async (ctx) => {
    ctx.logout();
    audit(db, { actorType: 'user', actorId: ctx.user.id, actorName: ctx.user.name, action: 'auth.logout', entityType: 'user', entityId: ctx.user.id, ip: ctx.ip, requestId: ctx.requestId });
    return ok(ctx, { ok: true });
  });

  router.post('/api/auth/change-password', async (ctx) => {
    const data = body(ctx);
    if (!data.currentPassword || !data.newPassword) throw errors.badRequest('Current and new password are required');
    ctx.changePassword(data.currentPassword, data.newPassword);
    const user = db.get('SELECT * FROM users WHERE id = ?', ctx.user.id);
    const session = createSession(db, user, { ip: ctx.ip, userAgent: ctx.req.headers['user-agent'] });
    ctx.setCookie(sessionCookie(session.token, session.expiresAt));
    audit(db, { actorType: 'user', actorId: user.id, actorName: user.name, action: 'auth.password_change', entityType: 'user', entityId: user.id, ip: ctx.ip, requestId: ctx.requestId });
    return ok(ctx, { ok: true, user: publicUser(user), csrf: session.csrf, permissions: [...(ROLE_PERMISSIONS[user.role] || [])] });
  });

  router.post('/api/auth/revoke-sessions', async (ctx) => {
    const user = db.get('SELECT * FROM users WHERE id = ?', ctx.user.id);
    if (!verifyPassword(body(ctx).password || '', user.password_hash)) throw errors.forbidden('Password is incorrect');
    db.run('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', new Date().toISOString(), ctx.user.id);
    ctx.setCookie('sid=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
    return ok(ctx, { ok: true });
  });
}
