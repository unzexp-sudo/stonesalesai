import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { config, ensureDirs } from '../config.js';
import { now, id, json, jsonParse } from '../util/ids.js';
import { logger } from '../util/logger.js';

const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');

export class Db {
  constructor(filename = config.dbPath) {
    ensureDirs();
    this.filename = filename;
    this.conn = new DatabaseSync(filename);
    this.conn.exec('PRAGMA journal_mode = WAL;');
    this.conn.exec('PRAGMA foreign_keys = ON;');
    this.conn.exec('PRAGMA busy_timeout = 5000;');
    this.conn.exec('PRAGMA synchronous = NORMAL;');
    this.stmts = new Map();
    this.depth = 0;
    this.migrate();
  }

  migrate() {
    this.conn.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    )`);
    const applied = new Set(this.all('SELECT version FROM schema_migrations').map((r) => r.version));
    const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      const version = file.replace(/\.sql$/, '');
      if (applied.has(version)) continue;
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      this.transaction(() => {
        this.conn.exec(sql);
        this.run('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', version, now());
      });
      logger.info('Applied migration', { version });
    }
  }

  prepare(sql) {
    let stmt = this.stmts.get(sql);
    if (!stmt) {
      stmt = this.conn.prepare(sql);
      this.stmts.set(sql, stmt);
    }
    return stmt;
  }

  run(sql, ...params) {
    return this.prepare(sql).run(...params);
  }

  get(sql, ...params) {
    return this.prepare(sql).get(...params);
  }

  all(sql, ...params) {
    return this.prepare(sql).all(...params);
  }

  exec(sql) {
    return this.conn.exec(sql);
  }

  transaction(fn) {
    const isOuter = this.depth === 0;
    const savepoint = `sp_${this.depth}`;
    if (isOuter) this.conn.exec('BEGIN IMMEDIATE');
    else this.conn.exec(`SAVEPOINT ${savepoint}`);
    this.depth += 1;
    try {
      const result = fn();
      this.depth -= 1;
      if (isOuter) this.conn.exec('COMMIT');
      else this.conn.exec(`RELEASE ${savepoint}`);
      return result;
    } catch (error) {
      this.depth -= 1;
      try {
        if (isOuter) this.conn.exec('ROLLBACK');
        else this.conn.exec(`ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`);
      } catch (rollbackError) {
        logger.error('Rollback failed', { error: rollbackError });
      }
      throw error;
    }
  }

  insert(table, data) {
    const keys = Object.keys(data);
    if (!keys.length) throw new Error('insert requires data');
    const sql = `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`;
    return this.run(sql, ...keys.map((k) => data[k]));
  }

  update(table, idValue, data, keyColumn = 'id') {
    const keys = Object.keys(data);
    if (!keys.length) return { changes: 0 };
    const sql = `UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE ${keyColumn} = ?`;
    return this.run(sql, ...keys.map((k) => data[k]), idValue);
  }

  close() {
    this.stmts.clear();
    this.conn.close();
  }
}

export function openDatabase(filename = config.dbPath) {
  return new Db(filename);
}

// ---- shared domain helpers -------------------------------------------------

export function audit(db, { actorType = 'system', actorId = null, actorName = null, action, entityType = null, entityId = null, before = null, after = null, ip = null, requestId = null }) {
  db.insert('audit_log', {
    id: id('aud'),
    actor_type: actorType,
    actor_id: actorId,
    actor_name: actorName,
    action,
    entity_type: entityType,
    entity_id: entityId,
    before_json: before ? json(before) : null,
    after_json: after ? json(after) : null,
    ip,
    request_id: requestId,
    created_at: now(),
  });
}

export function activity(db, { entityType, entityId, companyId = null, contactId = null, opportunityId = null, type, actorType = 'system', actorId = null, summary, detail = {}, occurredAt = null }) {
  db.insert('activities', {
    id: id('act'),
    entity_type: entityType,
    entity_id: entityId,
    company_id: companyId,
    contact_id: contactId,
    opportunity_id: opportunityId,
    type,
    actor_type: actorType,
    actor_id: actorId,
    summary: String(summary).slice(0, 1000),
    detail_json: json(detail),
    occurred_at: occurredAt || now(),
    created_at: now(),
  });
}

export function emitEvent(db, { type, aggregateType, aggregateId, payload = {}, idempotencyKey = null, availableAt = null }) {
  db.insert('outbox_events', {
    id: id('evt'),
    type,
    aggregate_type: aggregateType,
    aggregate_id: aggregateId,
    payload_json: json(payload),
    status: 'pending',
    attempts: 0,
    available_at: availableAt || now(),
    processed_at: null,
    error: null,
    idempotency_key: idempotencyKey,
    created_at: now(),
  });
}

export function getSetting(db, key, fallback = null) {
  const row = db.get('SELECT value_json FROM settings WHERE key = ?', key);
  return row ? jsonParse(row.value_json, fallback) : fallback;
}

export function setSetting(db, key, value, updatedBy = null) {
  db.run(
    `INSERT INTO settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    key, json(value), now(), updatedBy,
  );
}

export function getSystemState(db, key, fallback = null) {
  const row = db.get('SELECT value_json FROM system_state WHERE key = ?', key);
  return row ? jsonParse(row.value_json, fallback) : fallback;
}

export function setSystemState(db, key, value, updatedBy = null) {
  db.run(
    `INSERT INTO system_state (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    key, json(value), now(), updatedBy,
  );
}

export function addAlert(db, { severity = 'warning', type, message, entityType = null, entityId = null }) {
  const alertId = id('alr');
  db.insert('alerts', {
    id: alertId,
    severity,
    type,
    message: String(message).slice(0, 2000),
    entity_type: entityType,
    entity_id: entityId,
    status: 'open',
    created_at: now(),
  });
  return alertId;
}

export function timeline(db, { companyId = null, contactId = null, opportunityId = null, limit = 100 }) {
  const where = [];
  const params = [];
  if (companyId) { where.push('company_id = ?'); params.push(companyId); }
  if (contactId) { where.push('contact_id = ?'); params.push(contactId); }
  if (opportunityId) { where.push('opportunity_id = ?'); params.push(opportunityId); }
  if (!where.length) return [];
  return db.all(
    `SELECT * FROM activities WHERE ${where.join(' OR ')} ORDER BY occurred_at DESC LIMIT ?`,
    ...params, Math.min(Number(limit) || 100, 500),
  );
}
