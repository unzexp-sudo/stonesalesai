import { createOutreachDraft, listOutreach, outreachDetail, approveOutreach, rejectOutreach, sendOutreachById, logManualOutreach } from '../domain/outreach.js';
import { runAgent } from '../agents/orchestrator.js';
import { ok, body, requirePerm, actor } from './helpers.js';
import { id } from '../util/ids.js';
import { errors } from '../util/validate.js';

export function register(router, { db }) {
  router.get('/api/outreach', async (ctx) => {
    requirePerm(ctx, 'outreach.read');
    return ok(ctx, { outreach: listOutreach(db, ctx.query) });
  });

  router.post('/api/outreach', async (ctx) => {
    requirePerm(ctx, 'outreach.write');
    const result = createOutreachDraft(db, body(ctx), actor(ctx));
    return ok(ctx, result, result.duplicate ? 200 : 201);
  });

  router.post('/api/outreach/agent', async (ctx) => {
    requirePerm(ctx, 'agent.run');
    const result = await runAgent(db, 'outreach', body(ctx), { trigger: 'manual', actor: actor(ctx) });
    return ok(ctx, result);
  });

  router.get('/api/outreach/:id', async (ctx) => {
    requirePerm(ctx, 'outreach.read');
    return ok(ctx, { outreach: outreachDetail(db, ctx.params.id) });
  });

  router.post('/api/outreach/:id/approve', async (ctx) => {
    requirePerm(ctx, 'approval.decide');
    const data = body(ctx);
    const result = await approveOutreach(db, ctx.params.id, actor(ctx), { notes: data.notes || null, sendNow: Boolean(data.sendNow) });
    return ok(ctx, result);
  });

  router.post('/api/outreach/:id/reject', async (ctx) => {
    requirePerm(ctx, 'approval.decide');
    return ok(ctx, { outreach: rejectOutreach(db, ctx.params.id, actor(ctx), body(ctx).reason || 'rejected') });
  });

  router.post('/api/outreach/:id/send', async (ctx) => {
    requirePerm(ctx, 'outreach.send');
    const result = await sendOutreachById(db, ctx.params.id, { actor: actor(ctx), approvedBy: ctx.user.id });
    return ok(ctx, result);
  });

  router.post('/api/outreach/:id/manual-log', async (ctx) => {
    requirePerm(ctx, 'outreach.write');
    const data = body(ctx);
    const result = logManualOutreach(db, ctx.params.id, { body: data.body, notes: data.notes || null, channel: data.channel || 'linkedin', actor: actor(ctx) });
    return ok(ctx, result);
  });

  router.get('/api/templates', async (ctx) => {
    requirePerm(ctx, 'outreach.read');
    const rows = db.all('SELECT * FROM templates ORDER BY created_at DESC LIMIT 200');
    return ok(ctx, { templates: rows });
  });

  router.post('/api/templates', async (ctx) => {
    requirePerm(ctx, 'outreach.write');
    const data = body(ctx);
    if (!data.name || !data.body || !data.channel) throw errors.badRequest('name, channel and body are required');
    const templateId = id('tpl');
    const ts = new Date().toISOString();
    db.insert('templates', {
      id: templateId, name: String(data.name).slice(0, 200), channel: data.channel,
      language: data.language || 'en', country_code: data.countryCode || null, subject: data.subject || null,
      body: String(data.body).slice(0, 12000), variables_json: JSON.stringify(data.variables || []),
      status: 'draft', version: 1, approved_by: null, created_at: ts, updated_at: ts,
    });
    return ok(ctx, { template: db.get('SELECT * FROM templates WHERE id = ?', templateId) }, 201);
  });

  router.post('/api/templates/:id/approve', async (ctx) => {
    requirePerm(ctx, 'approval.decide');
    const template = db.get('SELECT * FROM templates WHERE id = ?', ctx.params.id);
    if (!template) throw errors.notFound('Template not found');
    db.run("UPDATE templates SET status = 'approved', approved_by = ?, updated_at = ? WHERE id = ?", ctx.user.id, new Date().toISOString(), ctx.params.id);
    return ok(ctx, { template: db.get('SELECT * FROM templates WHERE id = ?', ctx.params.id) });
  });
}
