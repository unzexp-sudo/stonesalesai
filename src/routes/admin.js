import fs from 'node:fs';
import { ok, body, requirePerm, actor } from './helpers.js';
import { errors, email as emailValidator, enumValue } from '../util/validate.js';
import { createUser, publicUser, ROLES, createApiKey, ROLE_PERMISSIONS } from '../auth.js';
import { getSetting, setSetting, audit } from '../db/index.js';
import { listJobs, retryJob, jobStats } from '../jobs/queue.js';
import { createBackup, listBackups, verifyBackup } from '../domain/backup.js';
import { config } from '../config.js';
import { id } from '../util/ids.js';

export function register(router, { db }) {
  router.get('/api/settings', async (ctx) => {
    requirePerm(ctx, 'settings.read');
    const rows = db.all('SELECT key, value_json, updated_at, updated_by FROM settings ORDER BY key');
    const settings = Object.fromEntries(rows.map((r) => [r.key, JSON.parse(r.value_json)]));
    return ok(ctx, { settings, rolePermissions: Object.fromEntries(Object.entries(ROLE_PERMISSIONS).map(([role, perms]) => [role, [...perms]])) });
  });

  router.put('/api/settings', async (ctx) => {
    requirePerm(ctx, 'settings.write');
    if (!['admin'].includes(ctx.user.role)) throw errors.forbidden('Administrator only');
    const updates = body(ctx);
    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) throw errors.badRequest('settings object required');
    const before = {};
    for (const [key, value] of Object.entries(updates)) {
      if (!/^[a-z][a-z0-9_.]{1,80}$/.test(key)) throw errors.badRequest(`Invalid setting key: ${key}`);
      before[key] = getSetting(db, key, null);
      setSetting(db, key, value, ctx.user.id);
    }
    audit(db, { actorType: 'user', actorId: ctx.user.id, actorName: ctx.user.name, action: 'settings.update', entityType: 'settings', entityId: 'global', before, after: updates });
    return ok(ctx, { ok: true, updated: Object.keys(updates) });
  });

  router.get('/api/markets', async (ctx) => {
    requirePerm(ctx, 'settings.read');
    return ok(ctx, { markets: db.all('SELECT * FROM markets ORDER BY priority DESC, name') });
  });

  router.post('/api/markets', async (ctx) => {
    requirePerm(ctx, 'settings.write');
    if (!['admin'].includes(ctx.user.role)) throw errors.forbidden('Administrator only');
    const data = body(ctx);
    const code = String(data.code || '').toUpperCase();
    if (!/^[A-Z]{2}$/.test(code)) throw errors.badRequest('Market code must be a two-letter ISO code');
    if (db.get('SELECT code FROM markets WHERE code = ?', code)) throw errors.conflict('Market already exists');
    if (!data.name || !data.currency || !data.timezone) throw errors.badRequest('name, currency and timezone are required');
    const ts = new Date().toISOString();
    db.transaction(() => {
      db.insert('markets', {
        code, name: String(data.name).slice(0, 100), currency: String(data.currency).toUpperCase().slice(0, 3),
        languages_json: JSON.stringify(Array.isArray(data.languages) ? data.languages : ['en']), timezone: data.timezone,
        enabled: data.enabled === false ? 0 : 1, priority: Number(data.priority) || 50, config_json: JSON.stringify(data.config || {}),
        created_at: ts, updated_at: ts,
      });
      for (const channel of ['email', 'whatsapp', 'instagram', 'linkedin']) {
        db.insert('country_policies', {
          id: id('cp'), country_code: code, channel, status: 'draft', requires_consent: channel === 'email' ? 0 : 1,
          requires_optin: channel === 'email' || channel === 'linkedin' ? 0 : 1, lawful_basis: 'pending_review',
          quiet_hours_json: JSON.stringify({ start: '20:00', end: '08:00', timezone: data.timezone }),
          daily_cap: channel === 'email' ? 20 : 5, review_status: 'draft',
          notes: 'DRAFT — legal/compliance review required before activation.', version: 1, updated_at: ts,
        });
      }
      audit(db, { actorType: 'user', actorId: ctx.user.id, actorName: ctx.user.name, action: 'market.create', entityType: 'market', entityId: code, after: data });
    });
    return ok(ctx, { market: db.get('SELECT * FROM markets WHERE code = ?', code) }, 201);
  });

  router.get('/api/users', async (ctx) => {
    requirePerm(ctx, 'user.manage');
    const users = db.all('SELECT * FROM users ORDER BY created_at').map(publicUser);
    return ok(ctx, { users });
  });

  router.post('/api/users', async (ctx) => {
    requirePerm(ctx, 'user.manage');
    const data = body(ctx);
    const user = createUser(db, {
      email: emailValidator(data.email), password: data.password, name: data.name || 'User',
      role: enumValue(data.role || 'sales', ROLES, { name: 'Role' }), mustChangePassword: Boolean(data.mustChangePassword),
    });
    audit(db, { actorType: 'user', actorId: ctx.user.id, actorName: ctx.user.name, action: 'user.create', entityType: 'user', entityId: user.id, after: { email: user.email, role: user.role } });
    return ok(ctx, { user: publicUser(user) }, 201);
  });

  router.patch('/api/users/:id', async (ctx) => {
    requirePerm(ctx, 'user.manage');
    const data = body(ctx);
    const user = db.get('SELECT * FROM users WHERE id = ?', ctx.params.id);
    if (!user) throw errors.notFound('User not found');
    const updates = { updated_at: new Date().toISOString() };
    if (data.name !== undefined) updates.name = String(data.name).slice(0, 200);
    if (data.role !== undefined) updates.role = enumValue(data.role, ROLES, { name: 'Role' });
    if (data.status !== undefined) updates.status = enumValue(data.status, ['active', 'suspended'], { name: 'Status' });
    if (data.role === 'admin' || user.role === 'admin') {
      if (ctx.user.id === user.id && data.role && data.role !== 'admin') throw errors.badRequest('You cannot remove your own administrator role');
    }
    db.update('users', user.id, updates);
    if (data.status === 'suspended') db.run('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', new Date().toISOString(), user.id);
    audit(db, { actorType: 'user', actorId: ctx.user.id, actorName: ctx.user.name, action: 'user.update', entityType: 'user', entityId: user.id, before: { role: user.role, status: user.status }, after: updates });
    return ok(ctx, { user: publicUser(db.get('SELECT * FROM users WHERE id = ?', user.id)) });
  });

  router.get('/api/api-keys', async (ctx) => {
    requirePerm(ctx, 'user.manage');
    const keys = db.all('SELECT id, name, role, created_at, last_used_at, expires_at, revoked_at FROM api_keys ORDER BY created_at DESC');
    return ok(ctx, { keys });
  });

  router.post('/api/api-keys', async (ctx) => {
    requirePerm(ctx, 'user.manage');
    const data = body(ctx);
    if (!data.name) throw errors.badRequest('Key name is required');
    const result = createApiKey(db, { name: String(data.name).slice(0, 200), role: data.role || ctx.user.role, createdBy: ctx.user.id, expiresAt: data.expiresAt || null });
    audit(db, { actorType: 'user', actorId: ctx.user.id, actorName: ctx.user.name, action: 'api_key.create', entityType: 'api_key', entityId: result.id, after: { name: data.name, role: data.role } });
    return ok(ctx, { key: result.key, id: result.id, note: 'This key is shown once and stored hashed.' }, 201);
  });

  router.delete('/api/api-keys/:id', async (ctx) => {
    requirePerm(ctx, 'user.manage');
    db.run('UPDATE api_keys SET revoked_at = ? WHERE id = ?', new Date().toISOString(), ctx.params.id);
    audit(db, { actorType: 'user', actorId: ctx.user.id, actorName: ctx.user.name, action: 'api_key.revoke', entityType: 'api_key', entityId: ctx.params.id });
    return ok(ctx, { revoked: true });
  });

  router.get('/api/audit', async (ctx) => {
    requirePerm(ctx, 'audit.read');
    const where = ['1=1'];
    const params = [];
    if (ctx.query.entityType) { where.push('entity_type = ?'); params.push(ctx.query.entityType); }
    if (ctx.query.action) { where.push('action = ?'); params.push(ctx.query.action); }
    const rows = db.all(`SELECT * FROM audit_log WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT 500`, ...params);
    return ok(ctx, { audit: rows });
  });

  router.get('/api/alerts', async (ctx) => {
    requirePerm(ctx, 'report.read');
    const status = ctx.query.status || 'open';
    const alerts = db.all('SELECT * FROM alerts WHERE status = ? ORDER BY created_at DESC LIMIT 300', status);
    return ok(ctx, { alerts });
  });

  router.post('/api/alerts/:id/ack', async (ctx) => {
    requirePerm(ctx, 'report.read');
    db.run("UPDATE alerts SET status = 'acknowledged', acknowledged_by = ?, acknowledged_at = ? WHERE id = ?", ctx.user.id, new Date().toISOString(), ctx.params.id);
    return ok(ctx, { ok: true });
  });

  router.get('/api/jobs', async (ctx) => {
    requirePerm(ctx, 'agent.read');
    return ok(ctx, { jobs: listJobs(db, { status: ctx.query.status || null }), stats: jobStats(db) });
  });

  router.post('/api/jobs/:id/retry', async (ctx) => {
    requirePerm(ctx, 'agent.configure');
    const job = retryJob(db, ctx.params.id);
    return ok(ctx, { job });
  });

  router.get('/api/backups', async (ctx) => {
    requirePerm(ctx, 'backup.run');
    return ok(ctx, { backups: listBackups(db) });
  });

  router.post('/api/backups', async (ctx) => {
    requirePerm(ctx, 'backup.run');
    if (!['admin'].includes(ctx.user.role)) throw errors.forbidden('Administrator only');
    const result = await createBackup(db, { reason: `manual:${ctx.user.email}` });
    return ok(ctx, result, 201);
  });

  router.post('/api/backups/verify', async (ctx) => {
    requirePerm(ctx, 'backup.run');
    const result = verifyBackup(body(ctx).path);
    return ok(ctx, result);
  });

  router.get('/api/system/status', async (ctx) => {
    requirePerm(ctx, 'settings.read');
    const dbSize = ['', '-wal', '-shm'].reduce((sum, suffix) => sum + (fs.existsSync(config.dbPath + suffix) ? fs.statSync(config.dbPath + suffix).size : 0), 0);
    return ok(ctx, {
      version: config.version, env: config.env, node: process.version, dbSizeBytes: dbSize,
      migrations: db.all('SELECT version, applied_at FROM schema_migrations ORDER BY version'),
      counts: {
        users: db.get('SELECT COUNT(*) AS c FROM users').c,
        companies: db.get('SELECT COUNT(*) AS c FROM companies WHERE deleted_at IS NULL').c,
        contacts: db.get('SELECT COUNT(*) AS c FROM contacts').c,
        documents: db.get('SELECT COUNT(*) AS c FROM documents WHERE deleted_at IS NULL').c,
        messages: db.get('SELECT COUNT(*) AS c FROM messages').c,
        jobs: jobStats(db),
      },
      maintenance: { lastBackupAt: getSetting(db, 'backup.last_at', null) },
    });
  });

  router.get('/api/scoring/weights', async (ctx) => {
    requirePerm(ctx, 'settings.read');
    const { getWeights } = await import('../domain/scoring.js');
    return ok(ctx, { weights: getWeights(db) });
  });

  router.put('/api/scoring/weights', async (ctx) => {
    requirePerm(ctx, 'settings.write');
    if (!['admin'].includes(ctx.user.role)) throw errors.forbidden('Administrator only');
    const { updateWeights } = await import('../domain/scoring.js');
    const data = body(ctx);
    const weights = updateWeights(db, data.weights || data, actor(ctx));
    return ok(ctx, { weights });
  });

  router.post('/api/learning/refresh', async (ctx) => {
    requirePerm(ctx, 'learning.read');
    if (!['admin', 'manager', 'analyst'].includes(ctx.user.role)) throw errors.forbidden('Analyst or above required');
    const { refreshLearning } = await import('../domain/learning.js');
    const result = refreshLearning(db);
    return ok(ctx, result);
  });

  router.get('/api/learning', async (ctx) => {
    requirePerm(ctx, 'learning.read');
    const byCountry = db.all('SELECT country_code, outcome, COUNT(*) AS count, COALESCE(SUM(value_cents),0) AS value FROM learning_outcomes GROUP BY country_code, outcome');
    const byChannel = db.all('SELECT channel, outcome, COUNT(*) AS count FROM learning_outcomes GROUP BY channel, outcome');
    const recommendations = db.all('SELECT * FROM recommendations ORDER BY created_at DESC LIMIT 100');
    return ok(ctx, {
      outcomes: db.all('SELECT * FROM learning_outcomes ORDER BY created_at DESC LIMIT 200'),
      byCountry, byChannel, recommendations,
      note: 'Learning never changes compliance rules, pricing permissions or commercial limits automatically.',
    });
  });
}
