import { ok, body, requirePerm, actor } from './helpers.js';
import { errors } from '../util/validate.js';
import { id, now, json, jsonParse } from '../util/ids.js';
import { audit, getSetting } from '../db/index.js';

export function register(router, { db }) {
  router.get('/api/campaigns', async (ctx) => {
    requirePerm(ctx, 'campaign.read');
    const rows = db.all(
      `SELECT ca.*, (SELECT COUNT(*) FROM campaign_companies cc WHERE cc.campaign_id = ca.id) AS companies,
        (SELECT COUNT(*) FROM outreach o WHERE o.campaign_id = ca.id AND o.status = 'sent') AS sent
       FROM campaigns ca ORDER BY ca.created_at DESC`,
    );
    return ok(ctx, { campaigns: rows.map((r) => ({ ...r, countries: jsonParse(r.countries_json, []), channels: jsonParse(r.channels_json, []), followup: jsonParse(r.followup_json, {}) })) });
  });

  router.post('/api/campaigns', async (ctx) => {
    requirePerm(ctx, 'campaign.write');
    const data = body(ctx);
    if (!data.name) throw errors.badRequest('Campaign name is required');
    const countries = Array.isArray(data.countries) ? data.countries.map((c) => String(c).toUpperCase()) : [];
    for (const code of countries) if (!db.get('SELECT code FROM markets WHERE code = ?', code)) throw errors.badRequest(`Unknown market: ${code}`);
    const campaignId = id('cmp');
    const ts = now();
    db.insert('campaigns', {
      id: campaignId, name: String(data.name).slice(0, 200), description: data.description || null, status: 'draft',
      countries_json: json(countries), channels_json: json((data.channels || ['email']).filter((c) => ['email', 'whatsapp', 'instagram', 'linkedin'].includes(c))),
      daily_limit: Math.max(0, Number(data.dailyLimit) || 10), per_country_json: json(data.perCountry || {}),
      followup_json: json(data.followup || { days: [3, 7, 14] }), target_daily: Math.max(0, Number(data.targetDaily) || 25),
      require_approval: 1, starts_at: data.startsAt || null, ends_at: data.endsAt || null,
      created_by: ctx.user.id, created_at: ts, updated_at: ts,
    });
    audit(db, { actorType: 'user', actorId: ctx.user.id, actorName: ctx.user.name, action: 'campaign.create', entityType: 'campaign', entityId: campaignId, after: data });
    return ok(ctx, { campaign: db.get('SELECT * FROM campaigns WHERE id = ?', campaignId) }, 201);
  });

  router.patch('/api/campaigns/:id', async (ctx) => {
    requirePerm(ctx, 'campaign.write');
    const campaign = db.get('SELECT * FROM campaigns WHERE id = ?', ctx.params.id);
    if (!campaign) throw errors.notFound('Campaign not found');
    const data = body(ctx);
    const updates = { updated_at: now() };
    if (data.name !== undefined) updates.name = String(data.name).slice(0, 200);
    if (data.description !== undefined) updates.description = data.description;
    if (data.countries !== undefined) {
      const countries = data.countries.map((c) => String(c).toUpperCase());
      for (const code of countries) if (!db.get('SELECT code FROM markets WHERE code = ?', code)) throw errors.badRequest(`Unknown market: ${code}`);
      updates.countries_json = json(countries);
    }
    if (data.channels !== undefined) updates.channels_json = json(data.channels);
    if (data.dailyLimit !== undefined) updates.daily_limit = Math.max(0, Number(data.dailyLimit));
    if (data.targetDaily !== undefined) updates.target_daily = Math.max(0, Number(data.targetDaily));
    if (data.followup !== undefined) updates.followup_json = json(data.followup);
    if (data.perCountry !== undefined) updates.per_country_json = json(data.perCountry);
    db.update('campaigns', ctx.params.id, updates);
    audit(db, { actorType: 'user', actorId: ctx.user.id, actorName: ctx.user.name, action: 'campaign.update', entityType: 'campaign', entityId: ctx.params.id, before: campaign, after: updates });
    return ok(ctx, { campaign: db.get('SELECT * FROM campaigns WHERE id = ?', ctx.params.id) });
  });

  router.post('/api/campaigns/:id/status', async (ctx) => {
    requirePerm(ctx, 'campaign.write');
    const { status } = body(ctx);
    if (!['draft', 'active', 'paused', 'stopped', 'complete'].includes(status)) throw errors.badRequest('Invalid campaign status');
    const campaign = db.get('SELECT * FROM campaigns WHERE id = ?', ctx.params.id);
    if (!campaign) throw errors.notFound('Campaign not found');
    db.run('UPDATE campaigns SET status = ?, updated_at = ? WHERE id = ?', status, now(), ctx.params.id);
    audit(db, { actorType: 'user', actorId: ctx.user.id, actorName: ctx.user.name, action: 'campaign.status', entityType: 'campaign', entityId: ctx.params.id, before: { status: campaign.status }, after: { status } });
    if (status === 'active' && !getSetting(db, 'outbound.enabled', false)) {
      db.insert('alerts', {
        id: id('alr'), severity: 'warning', type: 'campaign.activation_blocked',
        message: `Campaign "${campaign.name}" is active but global outbound remains disabled. Activate outbound only after compliance review.`,
        entity_type: 'campaign', entity_id: campaign.id, status: 'open', created_at: now(),
      });
    }
    return ok(ctx, { campaign: db.get('SELECT * FROM campaigns WHERE id = ?', ctx.params.id) });
  });

  router.post('/api/campaigns/:id/companies', async (ctx) => {
    requirePerm(ctx, 'campaign.write');
    const data = body(ctx);
    const company = db.get('SELECT * FROM companies WHERE id = ? AND deleted_at IS NULL', data.companyId);
    if (!company) throw errors.notFound('Company not found');
    db.run('INSERT OR IGNORE INTO campaign_companies (campaign_id, company_id, state, added_at) VALUES (?, ?, ?, ?)', ctx.params.id, company.id, 'queued', now());
    return ok(ctx, { added: true }, 201);
  });

  router.get('/api/campaigns/:id', async (ctx) => {
    requirePerm(ctx, 'campaign.read');
    const campaign = db.get('SELECT * FROM campaigns WHERE id = ?', ctx.params.id);
    if (!campaign) throw errors.notFound('Campaign not found');
    const companies = db.all(
      `SELECT cc.*, c.name, c.country_code, c.lead_score, c.qualification_status FROM campaign_companies cc
       JOIN companies c ON c.id = cc.company_id WHERE cc.campaign_id = ? ORDER BY c.lead_score DESC`, ctx.params.id,
    );
    return ok(ctx, { campaign: { ...campaign, countries: jsonParse(campaign.countries_json, []), channels: jsonParse(campaign.channels_json, []), companies } });
  });
}
