import { randomUUID } from 'node:crypto';

export const now = () => new Date().toISOString();
export const uuid = () => randomUUID();
export const id = (prefix) => `${prefix}_${randomUUID().replaceAll('-', '')}`;

export function jsonParse(value, fallback = null) {
  if (value === null || value === undefined || value === '') return fallback;
  try { return JSON.parse(value); } catch { return fallback; }
}

export function json(value) {
  return JSON.stringify(value ?? null);
}

export function toBool(value) {
  return value === 1 || value === true || value === '1' || value === 'true';
}

export function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

export function round(n, places = 2) {
  const p = 10 ** places;
  return Math.round((Number(n) + Number.EPSILON) * p) / p;
}

export function addDays(dateIso, days) {
  const d = new Date(dateIso);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString();
}

export function hoursAgo(hours) {
  return new Date(Date.now() - hours * 3600_000).toISOString();
}

export function daysAgo(days) {
  return new Date(Date.now() - days * 86400_000).toISOString();
}

export function slugify(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

export function normalizeDomain(input) {
  if (!input) return null;
  let value = String(input).trim().toLowerCase();
  if (!value) return null;
  if (!/^https?:\/\//.test(value)) value = `https://${value}`;
  try {
    const url = new URL(value);
    return url.hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return null;
  }
}

export function normalizeEmail(input) {
  const value = String(input || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return null;
  return value;
}

export function normalizePhone(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;
  const plus = raw.startsWith('+');
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) return null;
  return `${plus ? '+' : ''}${digits}`;
}

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

export function truncate(value, max = 500) {
  const s = String(value ?? '');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

export function parsePagination(query, { defaultLimit = 25, maxLimit = 100 } = {}) {
  const limit = Math.min(maxLimit, Math.max(1, Number.parseInt(query.limit, 10) || defaultLimit));
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  return { limit, page, offset: (page - 1) * limit };
}

export function ensureArray(value) {
  return Array.isArray(value) ? value : [];
}

export function uniqueBy(list, fn) {
  const seen = new Set();
  return list.filter((item) => {
    const key = fn(item);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
