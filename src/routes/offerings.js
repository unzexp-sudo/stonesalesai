import { listOfferings, createOffering, updateOffering, evaluateOfferingFit, savedOfferingFit } from '../domain/offerings.js';
import { ok, body, requirePerm, actor } from './helpers.js';
import { errors } from '../util/validate.js';
import { activity } from '../db/index.js';
import { now } from '../util/ids.js';

export function register(router, { db }) {
  router.get('/api/offerings', async (ctx) => {
    requirePerm(ctx, 'company.read');
    return ok(ctx, { offerings: listOfferings(db, { includeArchived: ctx.query.includeArchived === 'true' }) });
  });

  router.post('/api/offerings', async (ctx) => {
    requirePerm(ctx, 'settings.write');
    if (!['admin'].includes(ctx.user.role)) throw errors.forbidden('Only an administrator may change the target offering scope');
    const offering = createOffering(db, body(ctx), actor(ctx));
    return ok(ctx, { offering }, 201);
  });

  router.patch('/api/offerings/:id', async (ctx) => {
    requirePerm(ctx, 'settings.write');
    if (!['admin'].includes(ctx.user.role)) throw errors.forbidden('Only an administrator may change the target offering scope');
    const offering = updateOffering(db, ctx.params.id, body(ctx), actor(ctx));
    return ok(ctx, { offering });
  });

  router.get('/api/companies/:id/offering-fit', async (ctx) => {
    requirePerm(ctx, 'company.read');
    return ok(ctx, { fit: savedOfferingFit(db, ctx.params.id) });
  });

  router.post('/api/companies/:id/offering-fit/evaluate', async (ctx) => {
    requirePerm(ctx, 'company.write');
    const fit = evaluateOfferingFit(db, ctx.params.id, { persist: true, agent: 'offering_fit' });
    activity(db, {
      entityType: 'company', entityId: ctx.params.id, companyId: ctx.params.id,
      type: 'offering_fit.evaluated', actorType: 'user', actorId: ctx.user.id,
      summary: `Offering fit evaluated: ${fit.fitLevel}`, detail: { matched: fit.matched.map((m) => m.name), score: fit.score },
    });
    return ok(ctx, { fit, evaluatedAt: now() });
  });
}
