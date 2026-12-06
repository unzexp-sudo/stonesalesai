import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

let stream = null;
let bytesWritten = 0;
const MAX_LOG_BYTES = 10 * 1024 * 1024;

function ensureStream() {
  if (stream) return stream;
  const file = path.join(config.logDir, 'app.log');
  try {
    const st = fs.statSync(file);
    bytesWritten = st.size;
    if (bytesWritten > MAX_LOG_BYTES) {
      fs.renameSync(file, path.join(config.logDir, `app-${Date.now()}.log`));
      bytesWritten = 0;
    }
  } catch { /* new file */ }
  stream = fs.createWriteStream(file, { flags: 'a', mode: 0o600 });
  return stream;
}

function safe(value) {
  if (value === undefined) return undefined;
  if (value instanceof Error) return { name: value.name, message: value.message, stack: config.isProduction ? undefined : value.stack };
  return value;
}

function write(level, message, fields = {}) {
  const entry = {
    ts: new Date().toISOString(),
    level,
    msg: String(message).slice(0, 2000),
    ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, safe(v)])),
  };
  const line = JSON.stringify(entry);
  const consoleFn = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
  consoleFn(line);
  try {
    ensureStream().write(line + '\n');
    bytesWritten += Buffer.byteLength(line) + 1;
  } catch { /* logging must never crash the app */ }
}

export const logger = {
  info: (message, fields) => write('info', message, fields),
  warn: (message, fields) => write('warn', message, fields),
  error: (message, fields) => write('error', message, fields),
  debug: (message, fields) => { if (!config.isProduction) write('debug', message, fields); },
};
