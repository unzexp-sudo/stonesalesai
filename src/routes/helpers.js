import { sendJson } from '../http/respond.js';
import { requirePermission } from '../auth.js';
import { errors } from '../util/validate.js';

export function ok(ctx, data, status = 200, extraHeaders = {}) {
  return sendJson(ctx.res, status, data, extraHeaders);
}

export function requirePerm(ctx, permission) {
  requirePermission(ctx, permission);
}

export function body(ctx) {
  if (!ctx.body || typeof ctx.body !== 'object') throw errors.badRequest('A JSON body is required');
  return ctx.body;
}

export function pageParams(ctx) {
  return {
    page: Math.max(1, Number(ctx.query.page) || 1),
    limit: Math.min(200, Math.max(1, Number(ctx.query.limit) || 25)),
  };
}

export function actor(ctx) {
  return ctx.user ? { id: ctx.user.id, name: ctx.user.name, role: ctx.user.role } : null;
}

export function requestMeta(ctx) {
  return { ip: ctx.ip, requestId: ctx.requestId };
}
