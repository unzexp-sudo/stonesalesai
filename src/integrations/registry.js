import { id, now, json, jsonParse } from '../util/ids.js';
import { errors } from '../util/validate.js';
import { encryptSecret, decryptSecret } from '../util/crypto.js';
import { audit } from '../db/index.js';
import { logger } from '../util/logger.js';

const STATUSES = ['not_configured', 'awaiting_credentials', 'awaiting_approval', 'awaiting_subscription', 'configured', 'connected', 'tested', 'operational', 'error', 'disabled'];

export function listIntegrations(db) {
  return db.all('SELECT * FROM integrations ORDER BY category, name').map(serialize);
}

export function getIntegration(db, key) {
  const row = db.get('SELECT * FROM integrations WHERE key = ?', key);
  return row ? serialize(row) : null;
}

export function serialize(row) {
  const { secrets_enc, ...safeRow } = row;
  return {
    ...safeRow,
    enabled: Boolean(row.enabled),
    config: jsonParse(row.config_json, {}),
    capabilities: jsonParse(row.capabilities_json, []),
    requiredPermissions: jsonParse(row.required_permissions_json, []),
    hasCredentials: Boolean(row.secrets_enc),
    lastTestOk: row.last_test_ok === null ? null : Boolean(row.last_test_ok),
  };
}

export function getCredentials(db, key) {
  const row = db.get('SELECT secrets_enc FROM integrations WHERE key = ?', key);
  if (!row?.secrets_enc) return {};
  try { return jsonParse(decryptSecret(row.secrets_enc), {}); } catch (error) {
    logger.error('Failed to decrypt integration credentials', { key, error });
    throw errors.unavailable('Integration credentials could not be decrypted');
  }
}

export function getIntegrationRuntime(db, key) {
  const row = db.get('SELECT * FROM integrations WHERE key = ?', key);
  if (!row) return null;
  return { ...row, config: jsonParse(row.config_json, {}), credentials: getCredentials(db, key), enabled: Boolean(row.enabled) };
}

export function configureIntegration(db, key, { config = {}, secrets = {}, enabled = null, notes = null }, actor) {
  const row = db.get('SELECT * FROM integrations WHERE key = ?', key);
  if (!row) throw errors.notFound('Integration not found');
  const existingSecrets = getCredentials(db, key);
  const mergedSecrets = { ...existingSecrets };
  for (const [field, value] of Object.entries(secrets || {})) {
    if (value === undefined) continue;
    if (typeof value === 'string' && (value === '' || value === '••••••••')) continue;
    mergedSecrets[field] = String(value);
  }
  const configJson = json({ ...jsonParse(row.config_json, {}), ...config });
  const data = {
    config_json: configJson,
    secrets_enc: Object.keys(mergedSecrets).length ? encryptSecret(json(mergedSecrets)) : null,
    status: Object.keys(mergedSecrets).length ? 'configured' : row.status === 'disabled' ? 'disabled' : 'awaiting_credentials',
    last_test_ok: null, last_tested_at: null, updated_at: now(),
  };
  if (enabled !== null) { data.enabled = enabled ? 1 : 0; } else if (Object.keys(mergedSecrets).length) { data.enabled = 1; }
  if (notes !== null) data.notes = String(notes).slice(0, 2000);
  db.update('integrations', key, data, 'key');
  audit(db, {
    actorType: 'user', actorId: actor?.id, actorName: actor?.name, action: 'integration.configure',
    entityType: 'integration', entityId: key, before: { status: row.status, enabled: row.enabled }, after: { status: data.status, enabled: data.enabled, config: data.config_json, secretFields: Object.keys(mergedSecrets) },
  });
  return getIntegration(db, key);
}

export function setIntegrationStatus(db, key, status, { error = null, actor = null, testOk = null } = {}) {
  if (!STATUSES.includes(status)) throw errors.badRequest('Invalid integration status');
  const ts = now();
  db.run(
    `UPDATE integrations SET status = ?, last_error = ?, last_test_ok = ?, last_tested_at = ?, updated_at = ? WHERE key = ?`,
    status, error ? String(error).slice(0, 2000) : null, testOk === null ? null : testOk ? 1 : 0, testOk === null ? null : ts, ts, key,
  );
  if (error) {
    db.insert('alerts', {
      id: id('alr'), severity: 'warning', type: 'integration.error',
      message: `Integration ${key}: ${String(error).slice(0, 500)}`, entity_type: 'integration', entity_id: key,
      status: 'open', created_at: ts,
    });
  }
}

export function markOperational(db, key) {
  db.run('UPDATE integrations SET status = \'operational\', last_test_ok = 1, last_error = NULL, updated_at = ? WHERE key = ? AND enabled = 1', now(), key);
}

export function revokeIntegration(db, key, actor) {
  const row = db.get('SELECT * FROM integrations WHERE key = ?', key);
  if (!row) throw errors.notFound('Integration not found');
  db.run("UPDATE integrations SET enabled = 0, status = 'disabled', secrets_enc = NULL, updated_at = ? WHERE key = ?", now(), key);
  audit(db, { actorType: 'user', actorId: actor?.id, actorName: actor?.name, action: 'integration.revoke', entityType: 'integration', entityId: key, before: { status: row.status }, after: { status: 'disabled' } });
  return getIntegration(db, key);
}

export function integrationHealth(db) {
  const rows = listIntegrations(db);
  return rows.map((r) => ({
    key: r.key, name: r.name, category: r.category, status: r.status, enabled: r.enabled,
    live: ['tested', 'operational'].includes(r.status) && r.enabled,
    lastError: r.last_error, lastTestedAt: r.last_tested_at,
  }));
}
