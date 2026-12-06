import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from '../src/config.js';
import { verifyBackup } from '../src/domain/backup.js';

const [backupPath, confirmation] = process.argv.slice(2);
if (!backupPath || confirmation !== '--confirm') {
  console.error('Usage: node scripts/restore.js <path-to-backup.sqlite> --confirm');
  console.error('Stop the server before restoring. The current database is copied to a safety file first.');
  process.exit(1);
}
const source = path.resolve(backupPath);
const backupDir = path.resolve(config.backupDir);
if (!source.startsWith(backupDir + path.sep)) { console.error('Backup must be inside the configured backup directory.'); process.exit(1); }
const check = verifyBackup(source);
if (!check.ok) { console.error('Backup failed integrity verification.', check); process.exit(1); }
const target = config.dbPath;
const safety = `${target}.before-restore-${Date.now()}`;
if (fs.existsSync(target)) fs.copyFileSync(target, safety);
try {
  const db = new DatabaseSync(source);
  const pages = db.prepare('SELECT COUNT(*) AS c FROM sqlite_master').get();
  db.close();
  fs.copyFileSync(source, target);
  for (const suffix of ['-wal', '-shm']) { try { fs.unlinkSync(target + suffix); } catch {} }
  console.log(JSON.stringify({ restored: target, safetyCopy: safety, source, objects: Number(pages.c) }, null, 2));
} catch (error) {
  console.error('Restore failed:', error.message);
  process.exit(1);
}
