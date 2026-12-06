import dns from 'node:dns/promises';
import { id, now, json, jsonParse, normalizeDomain } from '../util/ids.js';
import { errors } from '../util/validate.js';
import { addAlert, getSetting } from '../db/index.js';
import { searchWeb, searchMaps, searchConfigured } from '../integrations/search.js';
import { safeFetchPage, extractHtmlSignals, extractLinks } from '../integrations/http.js';
import { getIntegrationRuntime } from '../integrations/registry.js';
import { searchKnowledge, knowledgeContext, currentKnowledgeStatus, listFacts } from '../domain/knowledge.js';
import { createCompany, updateCompany, companyDetail, findCompanyDuplicates, recordEvidence, mergeCompanies } from '../domain/companies.js';
import { createContact, listContacts } from '../domain/contacts.js';
import { scoreCompany, qualifyCompany, getWeights } from '../domain/scoring.js';
import { createOpportunity, maybeAdvanceStage } from '../domain/crm.js';
import { prepareQuotation, lookupPrice } from '../domain/pricing.js';
import { evaluateOutbound } from '../policy/engine.js';
import { addImportRecord, listImportRecords, tradeDataStatus } from '../domain/imports.js';
import { getOrCreateConversation, addMessage, listConversations, getConversationDetail } from '../domain/conversations.js';
import { createTask } from '../domain/tasks.js';
import { listOfferings, evaluateOfferingFit, savedOfferingFit } from '../domain/offerings.js';

function requireCompany(db, companyId) {
  const company = db.get('SELECT * FROM companies WHERE id = ? AND deleted_at IS NULL', companyId);
  if (!company) throw errors.notFound('Company not found');
  return company;
}

function sourceFromPage(page, title = null) {
  return page?.url ? { sourceUrl: page.url, sourceTitle: title || page.signals?.title || page.url, sourceType: 'company_website', reliability: 'high', excerpt: page.signals?.description || null } : {};
}

const impl = {
  'search.web': async (db, { query, count = 10, gl = null, hl = null }) => {
    if (!searchConfigured(db)) return { available: false, reason: 'No permitted search provider is configured. This is an external activation dependency.', results: [] };
    try {
      const results = await searchWeb(db, query, { count, gl, hl });
      return { available: true, results };
    } catch (error) {
      if (error.code === 'search_not_configured') return { available: false, reason: error.message, results: [] };
      throw error;
    }
  },
  'search.maps': async (db, { query, count = 20, location = null, gl = null, hl = null }) => {
    if (!searchConfigured(db)) return { available: false, reason: 'No permitted search provider is configured. Configure Serper in Integrations.', results: [] };
    try {
      const results = await searchMaps(db, query, { count, location, gl, hl });
      return { available: true, results };
    } catch (error) {
      if (error.code === 'maps_not_configured') return { available: false, reason: error.message, results: [] };
      throw error;
    }
  },
  'web.fetch': async (db, { url, maxBytes = 1_500_000, includeHtml = false }) => {
    const page = await safeFetchPage(url, { maxBytes });
    const signals = extractHtmlSignals(page.text, page.url);
    return {
      ok: page.status >= 200 && page.status < 300,
      status: page.status,
      url: page.url,
      contentType: page.contentType,
      truncated: page.truncated,
      signals,
      links: extractLinks(page.text, page.url).slice(0, 120),
      html: includeHtml ? page.text.slice(0, 500_000) : undefined,
      untrusted: true,
    };
  },
  'dns.lookup': async (db, { hostname }) => {
    try {
      const records = await dns.lookup(hostname, { all: true });
      return { resolved: records.length > 0, addresses: records.map((r) => r.address) };
    } catch {
      return { resolved: false, addresses: [] };
    }
  },
  'knowledge.search': async (db, { query, limit = 8, docTypes = null }) => {
    const status = currentKnowledgeStatus(db);
    const results = searchKnowledge(db, query, { limit, approvedOnly: true, allowConfidential: false, docTypes: docTypes || ['catalogue', 'company_info', 'technical', 'terms', 'other'] });
    return { status, results, context: results.map((r) => `${r.title}: ${r.snippet.replace(/<\/?mark>/g, '')}`).join('\n\n') };
  },
  'knowledge.status': async (db) => currentKnowledgeStatus(db),
  'knowledge.products': async (db, { limit = 50 } = {}) => db.all("SELECT * FROM products WHERE status = 'approved' ORDER BY name LIMIT ?", Math.min(Number(limit) || 50, 200)),
  'offerings.list': async (db) => listOfferings(db),
  'offerings.evaluate': async (db, { companyId, persist = true }) => evaluateOfferingFit(db, companyId, { persist, agent: 'offering_fit' }),
  'offerings.getFit': async (db, { companyId }) => savedOfferingFit(db, companyId),
  'policy.matrix': async (db) => {
    const { getPolicyMatrix } = await import('../policy/engine.js');
    return getPolicyMatrix(db);
  },
  'market.profile': async (db, { countryCode }) => {
    const market = db.get('SELECT * FROM markets WHERE code = ?', String(countryCode).toUpperCase());
    if (!market) throw errors.notFound('Market not found');
    const briefs = db.all('SELECT * FROM market_briefs WHERE country_code = ? ORDER BY created_at DESC LIMIT 5', market.code)
      .map((b) => ({ ...b, opportunities: jsonParse(b.opportunities_json, []), gaps: jsonParse(b.gaps_json, []), sources: jsonParse(b.sources_json, []) }));
    return { market: { ...market, languages: jsonParse(market.languages_json, []), config: jsonParse(market.config_json, {}) }, briefs };
  },
  'research.capacity': async (db) => {
    const dayStart = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z').toISOString();
    const discoveredToday = db.get('SELECT COUNT(*) AS c FROM companies WHERE created_at >= ?', dayStart).c;
    const targetMin = Number(getSetting(db, 'research.daily_target_min', 25));
    const targetMax = Number(getSetting(db, 'research.daily_target_max', 50));
    const byCountry = db.all('SELECT country_code, COUNT(*) AS count FROM companies WHERE created_at >= ? GROUP BY country_code', dayStart);
    return { discoveredToday, targetMin, targetMax, remaining: Math.max(0, targetMax - discoveredToday), byCountry: Object.fromEntries(byCountry.map((r) => [r.country_code, Number(r.count)])) };
  },
  'campaigns.get': async (db, { campaignId }) => {
    const row = db.get('SELECT * FROM campaigns WHERE id = ?', campaignId);
    return row ? { ...row, countries: JSON.parse(row.countries_json || '[]'), channels: JSON.parse(row.channels_json || '[]'), perCountry: JSON.parse(row.per_country_json || '{}') } : null;
  },
  'market.brief.save': async (db, input) => {
    const briefId = id('mbr');
    db.insert('market_briefs', {
      id: briefId, country_code: input.countryCode, title: input.title, summary: input.summary,
      opportunities_json: json(input.opportunities || []), buyer_segments_json: json(input.buyerSegments || []),
      sources_json: json(input.sources || []), gaps_json: json(input.gaps || []), confidence: Number(input.confidence) || 0.3,
      status: 'draft', created_by_agent: input.agent || 'market_research', created_at: now(),
    });
    return db.get('SELECT * FROM market_briefs WHERE id = ?', briefId);
  },
  'companies.lookup': async (db, { name, countryCode = null, website = null, domain = null }) => {
    if (website || domain) {
      const normalized = normalizeDomain(website || domain);
      const rows = db.all('SELECT * FROM companies WHERE domain = ? AND deleted_at IS NULL', normalized);
      if (rows.length) return rows;
    }
    if (!name) return [];
    if (countryCode) {
      const duplicates = findCompanyDuplicates(db, { name, countryCode, website });
      if (duplicates.length) return duplicates;
    }
    return db.all('SELECT * FROM companies WHERE name LIKE ? AND deleted_at IS NULL LIMIT 10', `%${String(name).slice(0, 100)}%`);
  },
  'companies.get': async (db, { companyId }) => companyDetail(db, companyId),
  'companies.create': async (db, input) => createCompany(db, input, null, { allowDuplicate: false }),
  'companies.update': async (db, { companyId, patch }) => updateCompany(db, companyId, patch, null),
  'companies.verify': async (db, { companyId, status, notes }) => {
    const { markVerified } = await import('../domain/companies.js');
    return markVerified(db, companyId, { status, notes, agent: 'company_verification' });
  },
  'companies.duplicates': async (db, { companyId }) => {
    const company = requireCompany(db, companyId);
    return findCompanyDuplicates(db, { name: company.name, countryCode: company.country_code, website: company.website, excludeId: company.id });
  },
  'companies.merge': async (db, { targetId, sourceId }) => mergeCompanies(db, targetId, sourceId, { id: 'agent:duplicate_detection', name: 'Duplicate Detection Agent' }),
  'opportunities.create': async (db, input) => createOpportunity(db, input, null),
  'crm.advanceStage': async (db, { companyId, stageKey, reason = null }) => maybeAdvanceStage(db, companyId, stageKey, { agent: 'conversation_intelligence', reason }),
  'contacts.list': async (db, { companyId }) => listContacts(db, { companyId, limit: 100 }).data,
  'contacts.lookup': async (db, { companyId, email, name }) => {
    if (email) return db.all('SELECT * FROM contacts WHERE company_id = ? AND lower(email) = lower(?)', companyId, email);
    if (name) return db.all('SELECT * FROM contacts WHERE company_id = ? AND lower(name) = lower(?)', companyId, name);
    return db.all('SELECT * FROM contacts WHERE company_id = ?', companyId);
  },
  'contacts.create': async (db, input) => createContact(db, input, null, { allowDuplicate: false, agent: input.agent || 'decision_maker_discovery' }),
  'evidence.record': async (db, input) => recordEvidence(db, { ...input, agent: input.agent || 'research' }),
  'evidence.list': async (db, { companyId, claimType = null }) => {
    return db.all(
      `SELECT e.*, s.url AS source_url, s.title AS source_title FROM evidence e LEFT JOIN sources s ON s.id = e.source_id
       WHERE e.company_id = ? ${claimType ? 'AND e.claim_type = ?' : ''} ORDER BY e.created_at DESC`,
      companyId, ...(claimType ? [claimType] : []),
    );
  },
  'imports.list': async (db, { companyId = null, marketCode = null }) => listImportRecords(db, { companyId, marketCode }),
  'imports.ingest': async (db, { records, source }) => {
    const created = [];
    for (const record of records.slice(0, 500)) created.push(addImportRecord(db, { ...record, source }, { id: 'agent:import_intelligence' }));
    return created;
  },
  'trade.lookup': async (db, { companyId = null, marketCode = null, hsCode = null }) => {
    const status = tradeDataStatus(db);
    if (companyId) {
      const rows = listImportRecords(db, { companyId });
      return { available: rows.length > 0, source: rows.length ? 'uploaded_company_records' : 'none', records: rows, status };
    }
    const stats = db.all(
      `SELECT * FROM market_trade_stats WHERE (? IS NULL OR market_code = ?) AND (? IS NULL OR hs_code LIKE ?) ORDER BY period DESC LIMIT 100`,
      marketCode, marketCode, hsCode, hsCode ? `${hsCode}%` : null,
    );
    return { available: stats.length > 0, source: stats.length ? 'market_statistics' : 'none', records: stats, status, warning: 'National statistics are market-level and are never evidence that a specific company imports anything.' };
  },
  'scoring.compute': async (db, { companyId }) => scoreCompany(db, companyId, { agent: 'lead_scoring' }),
  'scoring.qualify': async (db, { companyId }) => qualifyCompany(db, companyId, { agent: 'buyer_qualification' }),
  'scoring.weights': async (db) => getWeights(db),
  'strategy.save': async (db, input) => {
    requireCompany(db, input.companyId);
    const strategyId = id('str');
    db.run('UPDATE sales_strategies SET status = \'superseded\', updated_at = ? WHERE company_id = ? AND status = \'draft\'', now(), input.companyId);
    db.insert('sales_strategies', {
      id: strategyId, company_id: input.companyId, approach: input.approach, rationale: input.rationale || null,
      evidence_ids_json: json(input.evidenceIds || []), contact_id: input.contactId || null, channel: input.channel || null,
      language: input.language || null, message_angle: input.messageAngle || null, documents_json: json(input.documents || []), offerings_json: json(input.offerings || []),
      next_step: input.nextStep || null, status: 'draft', created_by_agent: 'sales_strategy', created_at: now(), updated_at: now(),
    });
    return db.get('SELECT * FROM sales_strategies WHERE id = ?', strategyId);
  },
  'strategy.get': async (db, { companyId }) => {
    const row = db.get('SELECT * FROM sales_strategies WHERE company_id = ? ORDER BY created_at DESC LIMIT 1', companyId);
    return row ? { ...row, evidence_ids: jsonParse(row.evidence_ids_json, []), documents: jsonParse(row.documents_json, []), offerings: jsonParse(row.offerings_json, []) } : null;
  },
  'policy.check': async (db, input) => evaluateOutbound(db, { ...input, persist: true }),
  'outreach.draft': async (db, input) => {
    const { createOutreachDraft } = await import('../domain/outreach.js');
    return createOutreachDraft(db, input, null);
  },
  'outreach.send': async (db, input) => {
    const { sendOutreachById } = await import('../domain/outreach.js');
    return sendOutreachById(db, input.outreachId, { actor: null, approvedBy: input.approvedBy || null, automated: true });
  },
  'outreach.due': async (db, { limit = 50 }) => {
    return db.all(
      `SELECT o.*, c.name AS company_name, ct.name AS contact_name, ct.email, ct.whatsapp, ct.phone, ct.instagram, ct.linkedin_url
       FROM outreach o JOIN companies c ON c.id = o.company_id JOIN contacts ct ON ct.id = o.contact_id
       WHERE o.status IN ('queued','scheduled') AND (o.scheduled_at IS NULL OR o.scheduled_at <= ?)
       ORDER BY o.scheduled_at LIMIT ?`, now(), limit,
    );
  },
  'outreach.followupCandidates': async (db, { limit = 50 }) => {
    const { dueFollowUpCandidates } = await import('../domain/outreach.js');
    return dueFollowUpCandidates(db, { limit });
  },
  'conversations.list': async (db, { companyId = null, status = 'open' }) => listConversations(db, { companyId, status }),
  'conversations.get': async (db, { conversationId }) => getConversationDetail(db, conversationId),
  'conversations.translateMessage': async (db, { messageId, translatedBody, language }) => {
    db.run('UPDATE messages SET translated_body = ?, original_language = COALESCE(original_language, ?), updated_at = ? WHERE id = ?', String(translatedBody).slice(0, 100000), language || null, now(), messageId);
    return db.get('SELECT * FROM messages WHERE id = ?', messageId);
  },
  'conversations.recordInsight': async (db, { conversationId, messageId, intent, language, confidence, requiresHuman }) => {
    const insightId = id('ins');
    db.insert('conversation_insights', {
      id: insightId, conversation_id: conversationId, message_id: messageId || null, intent: String(intent).slice(0, 80),
      language: language || null, confidence: confidence === null || confidence === undefined ? null : Number(confidence),
      requires_human: requiresHuman ? 1 : 0, created_at: now(),
    });
    return db.get('SELECT * FROM conversation_insights WHERE id = ?', insightId);
  },
  'messages.draft': async (db, input) => {
    const conversation = getOrCreateConversation(db, { companyId: input.companyId, contactId: input.contactId, channel: input.channel, subject: input.subject });
    const message = addMessage(db, {
      conversationId: conversation.id, direction: 'outbound', channel: input.channel, body: input.body,
      subject: input.subject, status: 'draft', idempotencyKey: input.idempotencyKey || null,
      fromAddress: input.fromAddress || null, toAddress: input.toAddress || null, meta: input.meta || {},
    });
    return { conversation, message };
  },
  'messages.send': async (db, input) => {
    const { sendMessageById } = await import('../domain/messaging.js');
    return sendMessageById(db, input.messageId, { actor: null, approvedBy: input.approvedBy || null, replyToInbound: Boolean(input.replyToInbound) });
  },
  'quotes.draft': async (db, input) => prepareQuotation(db, input, null),
  'quotes.price': async (db, input) => lookupPrice(db, input),
  'approvals.request': async (db, input) => {
    const existing = db.get("SELECT * FROM approvals WHERE type = ? AND entity_type = ? AND entity_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 1", input.type, input.entityType, input.entityId);
    if (existing) return existing;
    const approvalId = id('apr');
    db.insert('approvals', {
      id: approvalId, type: input.type, entity_type: input.entityType, entity_id: input.entityId,
      requested_by_agent: input.agent || null, status: 'pending', reason: input.reason, payload_json: json(input.payload || {}),
      decided_by: null, decided_at: null, notes: null, created_at: now(),
    });
    return db.get('SELECT * FROM approvals WHERE id = ?', approvalId);
  },
  'tasks.create': async (db, input) => createTask(db, input),
  'analytics.performance': async (db) => performance(db),
  'files.scan': async () => ({ available: false, reason: 'Host malware scanner is not configured.' }),
};

function performance(db) {
  const byCountry = db.all(
    `SELECT c.country_code, COUNT(DISTINCT c.id) AS companies,
       SUM(CASE WHEN c.qualification_status = 'qualified' THEN 1 ELSE 0 END) AS qualified,
       AVG(c.lead_score) AS avg_score
     FROM companies c WHERE c.deleted_at IS NULL GROUP BY c.country_code ORDER BY companies DESC`,
  );
  const byChannel = db.all(
    `SELECT m.channel, COUNT(*) AS sent,
       SUM(CASE WHEN m.delivery_status IN ('delivered','read') THEN 1 ELSE 0 END) AS delivered,
       COUNT(DISTINCT cv.id) AS conversations
     FROM messages m JOIN conversations cv ON cv.id = m.conversation_id
     WHERE m.direction = 'outbound' AND m.status IN ('sent','delivered','read') GROUP BY m.channel`,
  );
  const outcomes = db.all("SELECT outcome, COUNT(*) AS c, COALESCE(SUM(value_cents),0) AS value_cents FROM learning_outcomes GROUP BY outcome");
  return { byCountry, byChannel, outcomes };
}

export function buildTools(db, agentKey, allowedTools = [], { maxCalls = 12 } = {}) {
  const tools = {};
  let calls = 0;
  for (const name of allowedTools) {
    if (!impl[name]) continue;
    tools[name] = (...args) => {
      calls += 1;
      if (calls > maxCalls) throw errors.tooMany(`Agent tool-call limit (${maxCalls}) reached`);
      return impl[name](db, ...args);
    };
  }
  Object.defineProperty(tools, '__calls', { get: () => calls });
  Object.defineProperty(tools, '__agentKey', { get: () => agentKey });
  return tools;
}

export const toolNames = Object.keys(impl);
