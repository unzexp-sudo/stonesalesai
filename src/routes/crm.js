import { listStages, updateStage, createOpportunity, getOpportunity, updateOpportunity, changeStage, listOpportunities, pipelineSummary } from '../domain/crm.js';
import { ok, body, requirePerm, actor } from './helpers.js';

export function register(router, { db }) {
  router.get('/api/pipeline/stages', async (ctx) => {
    requirePerm(ctx, 'opportunity.read');
    return ok(ctx, { stages: listStages(db, { includeInactive: ctx.query.includeInactive === 'true' }) });
  });

  router.patch('/api/pipeline/stages/:key', async (ctx) => {
    requirePerm(ctx, 'settings.write');
    const stage = updateStage(db, ctx.params.key, body(ctx), actor(ctx));
    return ok(ctx, { stage });
  });

  router.get('/api/pipeline/summary', async (ctx) => {
    requirePerm(ctx, 'opportunity.read');
    return ok(ctx, { pipeline: pipelineSummary(db) });
  });

  router.get('/api/opportunities', async (ctx) => {
    requirePerm(ctx, 'opportunity.read');
    return ok(ctx, listOpportunities(db, ctx.query));
  });

  router.post('/api/opportunities', async (ctx) => {
    requirePerm(ctx, 'opportunity.write');
    const opportunity = createOpportunity(db, body(ctx), actor(ctx));
    return ok(ctx, { opportunity }, 201);
  });

  router.get('/api/opportunities/:id', async (ctx) => {
    requirePerm(ctx, 'opportunity.read');
    return ok(ctx, { opportunity: getOpportunity(db, ctx.params.id) });
  });

  router.patch('/api/opportunities/:id', async (ctx) => {
    requirePerm(ctx, 'opportunity.write');
    const opportunity = updateOpportunity(db, ctx.params.id, body(ctx), actor(ctx));
    return ok(ctx, { opportunity });
  });

  router.post('/api/opportunities/:id/stage', async (ctx) => {
    requirePerm(ctx, 'opportunity.write');
    const data = body(ctx);
    const opportunity = changeStage(db, ctx.params.id, data.stageKey, { actor: actor(ctx), reason: data.reason || null });
    return ok(ctx, { opportunity });
  });
}
