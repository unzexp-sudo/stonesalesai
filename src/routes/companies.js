import { createCompany, updateCompany, companyDetail, listCompanies, findCompanyDuplicates, mergeCompanies } from '../domain/companies.js';
import { createContact } from '../domain/contacts.js';
import { scorecard, scoreCompany, qualifyCompany } from '../domain/scoring.js';
import { listStages, stageForCompany, createOpportunity } from '../domain/crm.js';
import { addImportRecord } from '../domain/imports.js';
import { runAgent } from '../agents/orchestrator.js';
import { enqueueJob } from '../jobs/queue.js';
import { ok, body, requirePerm, actor } from './helpers.js';
import { errors } from '../util/validate.js';
import { jsonParse } from '../util/ids.js';
import { audit, activity } from '../db/index.js';

export function register(router, { db }) {
  router.get('/api/companies', async (ctx) => {
    requirePerm(ctx, 'company.read');
    return ok(ctx, listCompanies(db, ctx.query));
  });

  router.post('/api/companies', async (ctx) => {
    requirePerm(ctx, 'company.write');
    const data = body(ctx);
    const company = createCompany(db, data, actor(ctx), { allowDuplicate: Boolean(data.allowDuplicate) });
    return ok(ctx, { company }, 201);
  });

  router.post('/api/companies/bulk-import', async (ctx) => {
    requirePerm(ctx, 'company.write');
    const data = body(ctx);
    const rows = Array.isArray(data.rows) ? data.rows.slice(0, 500) : [];
    if (!rows.length) throw errors.badRequest('rows array is required');
    const created = []; const skipped = [];
    for (const row of rows) {
      try {
        const countryCode = String(row.countryCode || row.country || data.country || '').toUpperCase();
        if (!countryCode) { skipped.push({ name: row.name, reason: 'missing_country' }); continue; }
        const company = createCompany(db, {
          name: row.name || row.companyName, countryCode, website: row.website || null,
          city: row.city || null, category: row.category || null, businessType: row.business_type || row.businessType || null,
          description: row.description || null, sourceType: 'csv_import', sourceUrl: row.source_url || row.sourceUrl || null,
          tags: ['imported'],
        }, actor(ctx));
        created.push({ id: company.id, name: company.name });
      } catch (error) {
        skipped.push({ name: row.name || row.companyName || null, reason: error.message });
      }
    }
    return ok(ctx, { created, skipped }, 201);
  });

  router.get('/api/companies/:id', async (ctx) => {
    requirePerm(ctx, 'company.read');
    const company = companyDetail(db, ctx.params.id);
    const stage = stageForCompany(db, ctx.params.id);
    const stageKey = stage?.stage_key || null;
    return ok(ctx, { company: { ...company, stage: stageKey, stages: listStages(db) } });
  });

  router.patch('/api/companies/:id', async (ctx) => {
    requirePerm(ctx, 'company.write');
    const company = updateCompany(db, ctx.params.id, body(ctx), actor(ctx));
    return ok(ctx, { company });
  });

  router.delete('/api/companies/:id', async (ctx) => {
    requirePerm(ctx, 'company.write');
    if (!['admin', 'manager'].includes(ctx.user.role)) throw errors.forbidden('Only administrators or managers can archive companies');
    const company = db.get('SELECT * FROM companies WHERE id = ?', ctx.params.id);
    if (!company) return ok(ctx, { error: 'not_found' }, 404);
    db.run("UPDATE companies SET deleted_at = ?, status = 'archived', updated_at = ? WHERE id = ?", new Date().toISOString(), new Date().toISOString(), ctx.params.id);
    db.run("UPDATE outreach SET status = 'cancelled', last_error = 'company_archived', updated_at = ? WHERE company_id = ? AND status IN ('draft','pending_approval','queued','scheduled')", new Date().toISOString(), ctx.params.id);
    audit(db, { actorType: 'user', actorId: ctx.user.id, actorName: ctx.user.name, action: 'company.archive', entityType: 'company', entityId: ctx.params.id, before: company });
    return ok(ctx, { archived: true });
  });

  router.get('/api/companies/:id/duplicates', async (ctx) => {
    requirePerm(ctx, 'company.read');
    const company = companyDetail(db, ctx.params.id);
    const duplicates = findCompanyDuplicates(db, { name: company.name, countryCode: company.country_code, website: company.website, excludeId: company.id });
    return ok(ctx, { duplicates });
  });

  router.post('/api/companies/:id/merge', async (ctx) => {
    requirePerm(ctx, 'company.write');
    if (!['admin', 'manager'].includes(ctx.user.role)) throw errors.forbidden('Manager approval required');
    const data = body(ctx);
    if (data.confirm !== 'MERGE') throw errors.badRequest('Send confirm: "MERGE" to confirm');
    const company = mergeCompanies(db, ctx.params.id, data.sourceId, actor(ctx));
    return ok(ctx, { company });
  });

  router.post('/api/companies/:id/verify', async (ctx) => {
    requirePerm(ctx, 'agent.run');
    const result = await runAgent(db, 'company_verification', { companyId: ctx.params.id }, { trigger: 'manual', actor: actor(ctx) });
    return ok(ctx, result);
  });

  router.post('/api/companies/:id/score', async (ctx) => {
    requirePerm(ctx, 'company.write');
    const result = await runAgent(db, 'lead_scoring', { companyId: ctx.params.id }, { trigger: 'manual', actor: actor(ctx) });
    return ok(ctx, result);
  });

  router.get('/api/companies/:id/scorecard', async (ctx) => {
    requirePerm(ctx, 'company.read');
    return ok(ctx, scorecard(db, ctx.params.id));
  });

  router.post('/api/companies/:id/qualify', async (ctx) => {
    requirePerm(ctx, 'agent.run');
    const result = await runAgent(db, 'buyer_qualification', { companyId: ctx.params.id }, { trigger: 'manual', actor: actor(ctx) });
    return ok(ctx, result);
  });

  router.post('/api/companies/:id/strategy', async (ctx) => {
    requirePerm(ctx, 'agent.run');
    const result = await runAgent(db, 'sales_strategy', { companyId: ctx.params.id }, { trigger: 'manual', actor: actor(ctx) });
    return ok(ctx, result);
  });

  router.post('/api/companies/:id/decision-makers', async (ctx) => {
    requirePerm(ctx, 'agent.run');
    const result = await runAgent(db, 'decision_maker_discovery', { companyId: ctx.params.id }, { trigger: 'manual', actor: actor(ctx) });
    return ok(ctx, result);
  });

  router.post('/api/companies/:id/duplicates/scan', async (ctx) => {
    requirePerm(ctx, 'agent.run');
    const result = await runAgent(db, 'duplicate_detection', { companyId: ctx.params.id }, { trigger: 'manual', actor: actor(ctx) });
    return ok(ctx, result);
  });

  router.post('/api/companies/:id/research', async (ctx) => {
    requirePerm(ctx, 'agent.run');
    const companyId = ctx.params.id;
    const jobs = [
      enqueueJob(db, 'agent.run', { agentKey: 'company_verification', input: { companyId } }, { priority: 30 }),
      enqueueJob(db, 'agent.run', { agentKey: 'lead_scoring', input: { companyId } }, { priority: 40 }),
    ];
    activity(db, { entityType: 'company', entityId: companyId, companyId, type: 'research.queued', actorType: 'user', actorId: ctx.user.id, summary: 'Research pipeline queued' });
    return ok(ctx, { queued: true, jobs: jobs.map((j) => ({ id: j.id, type: j.type })) }, 202);
  });

  router.get('/api/companies/:id/timeline', async (ctx) => {
    requirePerm(ctx, 'company.read');
    const rows = db.all('SELECT * FROM activities WHERE company_id = ? ORDER BY occurred_at DESC LIMIT 300', ctx.params.id);
    return ok(ctx, { activities: rows.map((r) => ({ ...r, detail: jsonParse(r.detail_json, {}) })) });
  });

  router.post('/api/companies/:id/contacts', async (ctx) => {
    requirePerm(ctx, 'contact.write');
    const data = body(ctx);
    const contact = createContact(db, { ...data, companyId: ctx.params.id }, actor(ctx), { allowDuplicate: Boolean(data.allowDuplicate) });
    return ok(ctx, { contact }, 201);
  });

  router.post('/api/companies/:id/imports', async (ctx) => {
    requirePerm(ctx, 'knowledge.write');
    const data = body(ctx);
    const company = db.get('SELECT * FROM companies WHERE id = ?', ctx.params.id);
    if (!company) throw errors.notFound('Company not found');
    const record = addImportRecord(db, { ...data, companyId: ctx.params.id, marketCode: data.marketCode || company.country_code, scope: 'company' }, actor(ctx));
    scoreCompany(db, ctx.params.id, { actor: actor(ctx) });
    return ok(ctx, { record }, 201);
  });

  router.post('/api/companies/:id/opportunities', async (ctx) => {
    requirePerm(ctx, 'opportunity.write');
    const data = body(ctx);
    const opportunity = createOpportunity(db, { ...data, companyId: ctx.params.id }, actor(ctx));
    return ok(ctx, { opportunity }, 201);
  });

  router.post('/api/companies/:id/assign', async (ctx) => {
    requirePerm(ctx, 'company.write');
    const data = body(ctx);
    const company = updateCompany(db, ctx.params.id, { assigned_to: data.userId || null }, actor(ctx));
    return ok(ctx, { company });
  });
}
