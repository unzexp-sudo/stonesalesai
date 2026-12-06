import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config, ensureDirs } from '../config.js';

const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 12) {
    throw new Error('Password must be at least 12 characters');
  }
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password.normalize('NFKC'), salt, 64, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(password, stored) {
  try {
    const [scheme, N, r, p, saltB64, hashB64] = String(stored).split('$');
    if (scheme !== 'scrypt') return false;
    const salt = Buffer.from(saltB64, 'base64');
    const expected = Buffer.from(hashB64, 'base64');
    const actual = crypto.scryptSync(String(password).normalize('NFKC'), salt, expected.length, {
      N: Number(N), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024,
    });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function hmacSha256(secret, value) {
  return crypto.createHmac('sha256', secret).update(value).digest();
}

export function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

let masterKey = null;

function loadMasterKey() {
  if (masterKey) return masterKey;
  ensureDirs();
  const file = path.join(config.dataDir, 'master.key');
  if (config.secretKeyEnv) {
    const raw = config.secretKeyEnv.trim();
    let buffer;
    if (/^[0-9a-f]{64}$/i.test(raw)) buffer = Buffer.from(raw, 'hex');
    else {
      const b64 = Buffer.from(raw, 'base64');
      buffer = b64.length === 32 ? b64 : crypto.createHash('sha256').update(raw).digest();
    }
    masterKey = buffer;
    return masterKey;
  }
  try {
    masterKey = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'base64');
    if (masterKey.length !== 32) throw new Error('invalid master key length');
  } catch {
    masterKey = crypto.randomBytes(32);
    fs.writeFileSync(file, masterKey.toString('base64'), { mode: 0o600 });
    fs.chmodSync(file, 0o600);
  }
  return masterKey;
}

export function encryptSecret(plaintext) {
  if (plaintext === null || plaintext === undefined || plaintext === '') return '';
  const key = loadMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${ciphertext.toString('base64')}`;
}

export function decryptSecret(payload) {
  if (!payload) return '';
  if (!String(payload).startsWith('v1:')) throw new Error('Unsupported secret payload');
  const [, ivB64, tagB64, dataB64] = String(payload).split(':');
  const key = loadMasterKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
}

export function redactSecret(value) {
  if (!value) return '';
  return '••••••••';
}

export function unsubscribeToken(contactId) {
  const key = loadMasterKey();
  const payload = Buffer.from(JSON.stringify({ contactId, t: Date.now() })).toString('base64url');
  const sig = crypto.createHmac('sha256', key).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyUnsubscribeToken(token) {
  try {
    const [payload, sig] = String(token).split('.');
    if (!payload || !sig) return null;
    const key = loadMasterKey();
    const expected = crypto.createHmac('sha256', key).update(payload).digest('base64url');
    if (!safeEqual(sig, expected)) return null;
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data.contactId) return null;
    return data;
  } catch {
    return null;
  }
}
