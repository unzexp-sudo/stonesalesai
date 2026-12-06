import { listAgentDefinitions, agentStats, runAgent, listAgentRuns, agentRunDetail, updateAgentDefinition, listEscalations, resolveEscalation } from '../agents/orchestrator.js';
import { ok, body, requirePerm, actor } from './helpers.js';
import { errors } from '../util/validate.js';

export function register(router, { db }) {
  router.get('/api/agents', async (ctx) => {
    requirePerm(ctx, 'agent.read');
    return ok(ctx, { agents: listAgentDefinitions(db), stats: agentStats(db) });
  });

  router.get('/api/agents/runs', async (ctx) => {
    requirePerm(ctx, 'agent.read');
    return ok(ctx, { runs: listAgentRuns(db, ctx.query) });
  });

  router.get('/api/agents/runs/:id', async (ctx) => {
    requirePerm(ctx, 'agent.read');
    return ok(ctx, agentRunDetail(db, ctx.params.id));
  });

  router.post('/api/agents/:key/run', async (ctx) => {
    requirePerm(ctx, 'agent.run');
    const result = await runAgent(db, ctx.params.key, body(ctx), { trigger: 'manual', actor: actor(ctx) });
    return ok(ctx, result);
  });

  router.patch('/api/agents/:key', async (ctx) => {
    requirePerm(ctx, 'agent.configure');
    if (!['admin', 'manager'].includes(ctx.user.role)) throw errors.forbidden('Manager approval required');
    const agent = updateAgentDefinition(db, ctx.params.key, body(ctx), actor(ctx));
    return ok(ctx, { agent });
  });

  router.get('/api/escalations', async (ctx) => {
    requirePerm(ctx, 'agent.read');
    return ok(ctx, { escalations: listEscalations(db, { status: ctx.query.status || 'open' }) });
  });

  router.post('/api/escalations/:id/resolve', async (ctx) => {
    requirePerm(ctx, 'agent.run');
    const escalation = resolveEscalation(db, ctx.params.id, actor(ctx), body(ctx).resolution || null);
    return ok(ctx, { escalation });
  });
}
