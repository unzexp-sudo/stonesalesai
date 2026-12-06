import { listIntegrations, configureIntegration, getIntegration, revokeIntegration } from '../integrations/registry.js';
import { testIntegration } from '../integrations/test.js';
import { ok, body, requirePerm, actor } from './helpers.js';
import { errors } from '../util/validate.js';

export function register(router, { db }) {
  router.get('/api/integrations', async (ctx) => {
    requirePerm(ctx, 'integration.read');
    return ok(ctx, { integrations: listIntegrations(db) });
  });

  router.get('/api/integrations/:key', async (ctx) => {
    requirePerm(ctx, 'integration.read');
    const integration = getIntegration(db, ctx.params.key);
    if (!integration) return ok(ctx, { error: 'not_found' }, 404);
    return ok(ctx, { integration });
  });

  router.patch('/api/integrations/:key', async (ctx) => {
    requirePerm(ctx, 'integration.configure');
    if (!['admin'].includes(ctx.user.role)) throw errors.forbidden('Only an administrator may configure integrations');
    const data = body(ctx);
    const integration = configureIntegration(db, ctx.params.key, {
      config: data.config || {}, secrets: data.secrets || {}, enabled: data.enabled === undefined ? null : Boolean(data.enabled), notes: data.notes ?? null,
    }, actor(ctx));
    return ok(ctx, { integration });
  });

  router.post('/api/integrations/:key/test', async (ctx) => {
    requirePerm(ctx, 'integration.configure');
    if (!['admin', 'manager'].includes(ctx.user.role)) throw errors.forbidden('Only administrators or managers may test integrations');
    const result = await testIntegration(db, ctx.params.key, actor(ctx));
    return ok(ctx, result, result.ok ? 200 : 422);
  });

  router.post('/api/integrations/:key/revoke', async (ctx) => {
    requirePerm(ctx, 'integration.configure');
    if (!['admin'].includes(ctx.user.role)) throw errors.forbidden('Only an administrator may revoke integrations');
    const integration = revokeIntegration(db, ctx.params.key, actor(ctx));
    return ok(ctx, { integration });
  });
}
