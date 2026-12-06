import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { backup, DatabaseSync } from 'node:sqlite';
import { config, ensureDirs } from '../config.js';
import { id, now } from '../util/ids.js';
import { setSystemState } from '../db/index.js';
import { logger } from '../util/logger.js';

export async function createBackup(db, { reason = 'manual', retention = 14 } = {}) {
  ensureDirs();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `stone-${stamp}.sqlite`;
  const dest = path.join(config.backupDir, filename);
  const pages = await backup(db.conn, dest);
  fs.chmodSync(dest, 0o600);
  const stat = fs.statSync(dest);
  const hash = crypto.createHash('sha256').update(fs.readFileSync(dest)).digest('hex');
  db.insert('backup_runs', {
    id: id('bak'), path: dest, size_bytes: stat.size, sha256: hash, status: 'completed', notes: reason, created_at: now(),
  });
  setSystemState(db, 'last_backup_at', now(), null);
  const old = db.all('SELECT * FROM backup_runs ORDER BY created_at DESC');
  for (const row of old.slice(retention)) {
    try { fs.unlinkSync(row.path); } catch { /* ignore */ }
    db.run('DELETE FROM backup_runs WHERE id = ?', row.id);
  }
  logger.info('Backup created', { path: dest, pages, size: stat.size });
  return { path: dest, sizeBytes: stat.size, sha256: hash, pages };
}

export function listBackups(db) {
  return db.all('SELECT * FROM backup_runs ORDER BY created_at DESC LIMIT 100');
}

export function verifyBackup(file) {
  const resolved = path.resolve(file);
  if (!resolved.startsWith(path.resolve(config.backupDir) + path.sep)) throw new Error('Backup path must be inside the configured backup directory');
  if (!fs.existsSync(resolved)) throw new Error('Backup file not found');
  const db = new DatabaseSync(resolved, { readOnly: true });
  try {
    const integrity = db.prepare('PRAGMA integrity_check').all();
    const tables = db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table'").get();
    return { path: resolved, integrity, tables: Number(tables.c), ok: integrity.every((r) => Object.values(r)[0] === 'ok') };
  } finally {
    db.close();
  }
}
