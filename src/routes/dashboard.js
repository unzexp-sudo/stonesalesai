import { ok, requirePerm } from './helpers.js';
import { pipelineSummary } from '../domain/crm.js';
import { jobStats } from '../jobs/queue.js';
import { integrationHealth } from '../integrations/registry.js';
import { getSetting } from '../db/index.js';
import { aiUsageSummary } from '../ai/gateway.js';

export function register(router, { db }) {
  router.get('/api/dashboard/overview', async (ctx) => {
    requirePerm(ctx, 'report.read');
    const today = new Date().toISOString().slice(0, 10);
    const weekAgo = new Date(Date.now() - 7 * 86400_000).toISOString();
    const totalCompanies = db.get('SELECT COUNT(*) AS c FROM companies WHERE deleted_at IS NULL').c;
    const newToday = db.get('SELECT COUNT(*) AS c FROM companies WHERE deleted_at IS NULL AND created_at >= ?', `${today}T00:00:00.000Z`).c;
    const newWeek = db.get('SELECT COUNT(*) AS c FROM companies WHERE deleted_at IS NULL AND created_at >= ?', weekAgo).c;
    const verified = db.get("SELECT COUNT(*) AS c FROM companies WHERE deleted_at IS NULL AND verification_status = 'verified'").c;
    const qualified = db.get("SELECT COUNT(*) AS c FROM companies WHERE deleted_at IS NULL AND qualification_status = 'qualified'").c;
    const blocked = db.get("SELECT COUNT(*) AS c FROM companies WHERE deleted_at IS NULL AND status = 'blocked'").c;
    const byCountry = db.all(
      `SELECT co.country_code, m.name AS country, COUNT(*) AS companies,
         SUM(CASE WHEN co.qualification_status = 'qualified' THEN 1 ELSE 0 END) AS qualified,
         SUM(CASE WHEN co.verification_status = 'verified' THEN 1 ELSE 0 END) AS verified,
         ROUND(AVG(co.lead_score), 1) AS avg_score
       FROM companies co LEFT JOIN markets m ON m.code = co.country_code
       WHERE co.deleted_at IS NULL GROUP BY co.country_code ORDER BY companies DESC`,
    );
    const scoreDistribution = db.all(
      `SELECT CASE WHEN lead_score >= 85 THEN 'A' WHEN lead_score >= 70 THEN 'B' WHEN lead_score >= 50 THEN 'C' ELSE 'D' END AS priority,
         COUNT(*) AS count FROM companies WHERE deleted_at IS NULL GROUP BY priority ORDER BY priority`,
    );
    const outbound = db.get("SELECT COUNT(*) AS c FROM messages WHERE direction = 'outbound' AND status IN ('sent','delivered','read')").c;
    const inbound = db.get("SELECT COUNT(*) AS c FROM messages WHERE direction = 'inbound'").c;
    const repliedConversations = db.get("SELECT COUNT(DISTINCT conversation_id) AS c FROM messages WHERE direction = 'inbound'").c;
    const contactedConversations = db.get("SELECT COUNT(DISTINCT conversation_id) AS c FROM messages WHERE direction = 'outbound' AND status IN ('sent','delivered','read')").c;
    const positiveIntents = db.get("SELECT COUNT(*) AS c FROM conversation_insights WHERE intent IN ('positive_interest','catalogue_request','price_enquiry','quote_request','sample_request','technical_question')").c;
    const catalogueRequests = db.get("SELECT COUNT(*) AS c FROM conversation_insights WHERE intent = 'catalogue_request'").c;
    const quotationRequests = db.get("SELECT COUNT(*) AS c FROM conversation_insights WHERE intent = 'quote_request'").c;
    const quoteCount = db.get('SELECT COUNT(*) AS c FROM quotations').c;
    const opportunities = db.get('SELECT COUNT(*) AS c FROM opportunities').c;
    const won = db.get("SELECT COUNT(*) AS c, COALESCE(SUM(value_cents),0) AS value FROM opportunities WHERE stage_key = 'won'").c;
    const wonValue = db.get("SELECT COALESCE(SUM(value_cents),0) AS v FROM opportunities WHERE stage_key = 'won'").v;
    const lost = db.get("SELECT COUNT(*) AS c FROM opportunities WHERE stage_key = 'lost'").c;
    const openPipeline = db.get('SELECT COALESCE(SUM(o.value_cents),0) AS v FROM opportunities o JOIN pipeline_stages ps ON ps.key = o.stage_key WHERE ps.is_terminal = 0').v;
    const pendingApprovals = db.get("SELECT COUNT(*) AS c FROM approvals WHERE status = 'pending'").c;
    const openAlerts = db.get("SELECT COUNT(*) AS c FROM alerts WHERE status = 'open'").c;
    const failedJobs = db.get("SELECT COUNT(*) AS c FROM jobs WHERE status IN ('failed','dead')").c;
    const dailyDiscovery = db.all(
      `SELECT date(created_at) AS day, COUNT(*) AS count FROM companies
       WHERE deleted_at IS NULL AND created_at >= ? GROUP BY day ORDER BY day`,
      new Date(Date.now() - 13 * 86400_000).toISOString(),
    );
    const dailyOutreach = db.all(
      `SELECT date(sent_at) AS day, COUNT(*) AS count FROM messages
       WHERE direction = 'outbound' AND sent_at IS NOT NULL AND sent_at >= ? GROUP BY day ORDER BY day`,
      new Date(Date.now() - 13 * 86400_000).toISOString(),
    );
    const agents = db.all(
      `SELECT d.key AS agent_key, d.name, d.enabled, COUNT(r.id) AS runs,
         SUM(CASE WHEN r.status = 'failed' THEN 1 ELSE 0 END) AS failed,
         MAX(r.started_at) AS last_run
       FROM agent_definitions d LEFT JOIN agent_runs r ON r.agent_key = d.key
       WHERE r.started_at >= ? GROUP BY d.key ORDER BY runs DESC`,
      new Date(Date.now() - 7 * 86400_000).toISOString(),
    );
    const capacity = {
      discoveredToday: newToday,
      targetMin: Number(getSetting(db, 'research.daily_target_min', 25)),
      targetMax: Number(getSetting(db, 'research.daily_target_max', 50)),
      autoResearch: Boolean(getSetting(db, 'research.auto_enabled', false)),
    };
    return ok(ctx, {
      metrics: {
        totalCompanies, newToday, newWeek, verified, qualified, blocked,
        outbound, inbound, repliedConversations, contactedConversations,
        replyRate: contactedConversations ? Math.round((repliedConversations / contactedConversations) * 1000) / 10 : 0,
        positiveReplyRate: repliedConversations ? Math.round((positiveIntents / repliedConversations) * 1000) / 10 : 0,
        positiveIntents, catalogueRequests, quotationRequests, quoteCount,
        opportunities, won, wonValueCents: Number(wonValue), lost, openPipelineCents: Number(openPipeline),
        pendingApprovals, openAlerts, failedJobs,
      },
      byCountry, scoreDistribution, dailyDiscovery, dailyOutreach, agents,
      pipeline: pipelineSummary(db), capacity,
      integrations: integrationHealth(db),
      queue: jobStats(db),
      aiUsage: aiUsageSummary(db).slice(0, 10),
      generatedAt: new Date().toISOString(),
    });
  });

  router.get('/api/dashboard/market-intelligence', async (ctx) => {
    requirePerm(ctx, 'market.read');
    const byCountry = db.all(
      `SELECT m.code, m.name, m.currency, m.enabled,
         (SELECT COUNT(*) FROM companies co WHERE co.country_code = m.code AND co.deleted_at IS NULL) AS companies,
         (SELECT COUNT(*) FROM companies co WHERE co.country_code = m.code AND co.deleted_at IS NULL AND co.qualification_status = 'qualified') AS qualified,
         (SELECT ROUND(AVG(co.lead_score),1) FROM companies co WHERE co.country_code = m.code AND co.deleted_at IS NULL) AS avg_score,
         (SELECT COUNT(DISTINCT m2.conversation_id) FROM messages m2 JOIN conversations cv ON cv.id = m2.conversation_id JOIN companies co ON co.id = cv.company_id WHERE co.country_code = m.code AND m2.direction = 'inbound') AS replies,
         (SELECT COALESCE(SUM(o.value_cents),0) FROM opportunities o JOIN companies co ON co.id = o.company_id WHERE co.country_code = m.code AND o.stage_key = 'won') AS won_value_cents
       FROM markets m ORDER BY companies DESC`,
    );
    const categories = db.all(
      `SELECT COALESCE(category, 'Uncategorised') AS category, COUNT(*) AS count FROM companies
       WHERE deleted_at IS NULL GROUP BY category ORDER BY count DESC LIMIT 20`,
    );
    const briefs = db.all('SELECT * FROM market_briefs ORDER BY created_at DESC LIMIT 20');
    const importCoverage = db.all(
      `SELECT market_code, COUNT(*) AS records, COUNT(DISTINCT company_id) AS companies,
         SUM(CASE WHEN scope = 'company' THEN 1 ELSE 0 END) AS company_level,
         SUM(CASE WHEN scope = 'market' THEN 1 ELSE 0 END) AS market_level
       FROM import_records GROUP BY market_code`,
    );
    const recommendations = db.all("SELECT * FROM recommendations WHERE status = 'new' ORDER BY created_at DESC LIMIT 20");
    return ok(ctx, {
      byCountry, categories, briefs: briefs.map((b) => ({ ...b, opportunities: JSON.parse(b.opportunities_json || '[]'), gaps: JSON.parse(b.gaps_json || '[]') })),
      importCoverage, recommendations,
      complianceNote: 'Country policies are drafts until owner/compliance approval. Market statistics are never attributed to a specific company.',
    });
  });
}
