import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function bool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function int(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

const env = process.env;
const nodeEnv = env.NODE_ENV || 'production';
const dataDir = path.resolve(ROOT, env.DATA_DIR || 'var');

export const config = Object.freeze({
  root: ROOT,
  env: nodeEnv,
  isTest: nodeEnv === 'test',
  isProduction: nodeEnv === 'production',
  host: env.HOST || '127.0.0.1',
  port: int(env.PORT, 4310),
  appUrl: (env.APP_URL || `http://127.0.0.1:${int(env.PORT, 4310)}`).replace(/\/$/, ''),
  dataDir,
  dbPath: path.resolve(dataDir, env.DB_FILE || 'stone.sqlite'),
  uploadDir: path.resolve(dataDir, 'documents'),
  backupDir: path.resolve(dataDir, 'backups'),
  logDir: path.resolve(dataDir, 'logs'),
  publicDir: path.resolve(ROOT, 'public'),
  docsDir: path.resolve(ROOT, 'docs'),
  secretKeyEnv: env.STONE_MASTER_KEY || '',
  initialAdminEmail: env.ADMIN_EMAIL || 'admin@stone.local',
  initialAdminPassword: env.ADMIN_PASSWORD || '',
  sessionHours: Math.max(1, int(env.SESSION_HOURS, 12)),
  uploadMaxBytes: Math.max(1, int(env.UPLOAD_MAX_MB, 50)) * 1024 * 1024,
  trustProxy: bool(env.TRUST_PROXY, false),
  workerEnabled: bool(env.WORKER_ENABLED, nodeEnv !== 'test'),
  workerIntervalMs: Math.max(250, int(env.WORKER_INTERVAL_MS, 1500)),
  requestBodyLimit: 2 * 1024 * 1024,
  // Insecure localhost fetch is available ONLY to automated tests. It is refused in production/dev.
  allowPrivateFetch: nodeEnv === 'test' && env.STONE_TEST_ALLOW_PRIVATE_FETCH === '1',
  version: '1.0.0',
});

export function ensureDirs() {
  for (const dir of [config.dataDir, config.uploadDir, config.backupDir, config.logDir]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  try { fs.chmodSync(config.dataDir, 0o700); } catch { /* best effort */ }
}
