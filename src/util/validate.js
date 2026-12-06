export class AppError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const errors = {
  badRequest: (message = 'Invalid request', details) => new AppError(400, 'bad_request', message, details),
  unauthorized: (message = 'Authentication required') => new AppError(401, 'unauthorized', message),
  forbidden: (message = 'Not permitted') => new AppError(403, 'forbidden', message),
  notFound: (message = 'Not found') => new AppError(404, 'not_found', message),
  conflict: (message = 'Conflict', details) => new AppError(409, 'conflict', message, details),
  tooMany: (message = 'Too many requests') => new AppError(429, 'rate_limited', message),
  unavailable: (message = 'Service unavailable') => new AppError(503, 'unavailable', message),
  blocked: (message = 'Action blocked by policy', details) => new AppError(422, 'policy_blocked', message, details),
};

export function assert(condition, error) {
  if (!condition) throw error;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const URL_RE = /^https?:\/\/[^\s]+$/i;

export function str(value, { name = 'value', min = 1, max = 5000, required = true, trim = true } = {}) {
  let v = value;
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string') throw errors.badRequest(`${name} must be a string`);
  if (trim) v = v.trim();
  if (required && !v) throw errors.badRequest(`${name} is required`);
  if (v.length < min) throw errors.badRequest(`${name} must be at least ${min} characters`);
  if (v.length > max) throw errors.badRequest(`${name} must be at most ${max} characters`);
  return v;
}

export function optionalStr(value, opts = {}) {
  if (value === undefined || value === null || value === '') return null;
  return str(value, { ...opts, required: false });
}

export function email(value, { required = true, name = 'email' } = {}) {
  const v = String(value || '').trim().toLowerCase();
  if (!v && !required) return null;
  if (!EMAIL_RE.test(v) || v.length > 254) throw errors.badRequest(`${name} is invalid`);
  return v;
}

export function url(value, { required = true, name = 'url' } = {}) {
  const v = String(value || '').trim();
  if (!v && !required) return null;
  if (!URL_RE.test(v) || v.length > 2048) throw errors.badRequest(`${name} must be an http(s) URL`);
  let parsed;
  try { parsed = new URL(v); } catch { throw errors.badRequest(`${name} is invalid`); }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw errors.badRequest(`${name} must use http or https`);
  return parsed.toString();
}

export function enumValue(value, allowed, { name = 'value', required = true } = {}) {
  if ((value === undefined || value === null || value === '') && !required) return null;
  if (!allowed.includes(value)) throw errors.badRequest(`${name} must be one of: ${allowed.join(', ')}`);
  return value;
}

export function number(value, { name = 'value', min = -Infinity, max = Infinity, required = true, integer = false } = {}) {
  if ((value === undefined || value === null || value === '') && !required) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) throw errors.badRequest(`${name} is invalid`);
  if (integer && !Number.isInteger(n)) throw errors.badRequest(`${name} must be an integer`);
  return n;
}

export function boolean(value, { name = 'value', fallback = false } = {}) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'boolean') return value;
  if (['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase())) return true;
  if (['0', 'false', 'no', 'off'].includes(String(value).toLowerCase())) return false;
  throw errors.badRequest(`${name} must be a boolean`);
}

export function object(value, { name = 'value', required = true } = {}) {
  if ((value === undefined || value === null) && !required) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw errors.badRequest(`${name} must be an object`);
  return value;
}

export function array(value, { name = 'value', max = 500, required = true } = {}) {
  if ((value === undefined || value === null) && !required) return [];
  if (!Array.isArray(value)) throw errors.badRequest(`${name} must be an array`);
  if (value.length > max) throw errors.badRequest(`${name} may contain at most ${max} items`);
  return value;
}
