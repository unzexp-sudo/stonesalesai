import { id, now, json, jsonParse, uniqueBy } from '../util/ids.js';
import { errors, str, optionalStr, enumValue } from '../util/validate.js';
import { audit, activity, emitEvent } from '../db/index.js';

export function listStages(db, { includeInactive = false } = {}) {
  return db.all(`SELECT * FROM pipeline_stages ${includeInactive ? '' : 'WHERE is_active = 1'} ORDER BY sort_order`);
}

export function stageByKey(db, key) {
  const stage = db.get('SELECT * FROM pipeline_stages WHERE key = ?', key);
  if (!stage) throw errors.badRequest('Unknown pipeline stage');
  return stage;
}

export function createOpportunity(db, input, actor = null) {
  const company = db.get('SELECT * FROM companies WHERE id = ? AND deleted_at IS NULL', input.companyId);
  if (!company) throw errors.notFound('Company not found');
  const stageKey = input.stageKey || 'discovered';
  stageByKey(db, stageKey);
  const number = `OPP-${new Date().getUTCFullYear()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
  const opportunityId = id('opp');
  const ts = now();
  db.insert('opportunities', {
    id: opportunityId, number, name: str(input.name || `${company.name} opportunity`, { name: 'Opportunity name', max: 300 }),
    company_id: company.id, stage_key: stageKey, value_cents: input.valueCents ? Math.round(Number(input.valueCents)) : null,
    currency: optionalStr(input.currency, { max: 3 }) || 'USD', requirements: optionalStr(input.requirements, { max: 5000 }),
    next_action: optionalStr(input.nextAction, { max: 500 }), next_action_at: input.nextActionAt || null,
    probability: input.probability !== undefined ? Math.min(100, Math.max(0, Number(input.probability))) : null,
    owner_user_id: input.ownerUserId || actor?.id || null, source: optionalStr(input.source, { max: 100 }) || 'manual',
    lost_reason: null, won_at: null, lost_at: null, created_at: ts, updated_at: ts,
  });
  if (Array.isArray(input.contactIds)) {
    for (const contactId of input.contactIds.slice(0, 20)) {
      if (db.get('SELECT id FROM contacts WHERE id = ? AND company_id = ?', contactId, company.id)) {
        db.run('INSERT OR IGNORE INTO opportunity_contacts (opportunity_id, contact_id, role) VALUES (?, ?, ?)', opportunityId, contactId, 'contact');
      }
    }
  }
  activity(db, {
    entityType: 'opportunity', entityId: opportunityId, companyId: company.id, opportunityId,
    type: 'opportunity.created', actorType: actor ? 'user' : 'system', actorId: actor?.id || null,
    summary: `Opportunity created: ${input.name || company.name}`, detail: { stageKey },
  });
  emitEvent(db, { type: 'opportunity.created', aggregateType: 'opportunity', aggregateId: opportunityId, payload: { opportunityId, companyId: company.id, stageKey } });
  return getOpportunity(db, opportunityId);
}

export function getOpportunity(db, opportunityId) {
  const opportunity = db.get('SELECT * FROM opportunities WHERE id = ?', opportunityId);
  if (!opportunity) throw errors.notFound('Opportunity not found');
  const company = db.get('SELECT id, name, country_code, lead_score, evidence_confidence, verification_status, qualification_status FROM companies WHERE id = ?', opportunity.company_id);
  const contacts = db.all(
    `SELECT c.*, oc.role AS opportunity_role FROM opportunity_contacts oc JOIN contacts c ON c.id = oc.contact_id WHERE oc.opportunity_id = ?`,
    opportunityId,
  );
  const activities = db.all('SELECT * FROM activities WHERE opportunity_id = ? ORDER BY occurred_at DESC LIMIT 200', opportunityId);
  const quotations = db.all('SELECT id, number, status, total_cents, currency, created_at FROM quotations WHERE opportunity_id = ? ORDER BY created_at DESC', opportunityId);
  return { ...opportunity, company, contacts, activities, quotations };
}

export function updateOpportunity(db, opportunityId, patch, actor = null) {
  const opportunity = db.get('SELECT * FROM opportunities WHERE id = ?', opportunityId);
  if (!opportunity) throw errors.notFound('Opportunity not found');
  const data = {};
  if (patch.name !== undefined) data.name = str(patch.name, { name: 'Name', max: 300 });
  if (patch.valueCents !== undefined) data.value_cents = patch.valueCents === null ? null : Math.round(Number(patch.valueCents));
  if (patch.currency !== undefined) data.currency = optionalStr(patch.currency, { max: 3 });
  if (patch.requirements !== undefined) data.requirements = optionalStr(patch.requirements, { max: 5000 });
  if (patch.nextAction !== undefined) data.next_action = optionalStr(patch.nextAction, { max: 500 });
  if (patch.nextActionAt !== undefined) data.next_action_at = patch.nextActionAt || null;
  if (patch.probability !== undefined) data.probability = Math.min(100, Math.max(0, Number(patch.probability)));
  if (patch.ownerUserId !== undefined) data.owner_user_id = patch.ownerUserId || null;
  if (patch.lostReason !== undefined) data.lost_reason = optionalStr(patch.lostReason, { max: 1000 });
  if (!Object.keys(data).length) return getOpportunity(db, opportunityId);
  data.updated_at = now();
  db.update('opportunities', opportunityId, data);
  activity(db, {
    entityType: 'opportunity', entityId: opportunityId, companyId: opportunity.company_id, opportunityId,
    type: 'opportunity.updated', actorType: actor ? 'user' : 'agent', actorId: actor?.id || null,
    summary: `Opportunity updated: ${Object.keys(data).filter((k) => k !== 'updated_at').join(', ')}`,
  });
  audit(db, { actorType: 'user', actorId: actor?.id, actorName: actor?.name, action: 'opportunity.update', entityType: 'opportunity', entityId: opportunityId, before: opportunity, after: data });
  return getOpportunity(db, opportunityId);
}

export function changeStage(db, opportunityId, stageKey, { actor = null, reason = null, agent = null } = {}) {
  const opportunity = db.get('SELECT * FROM opportunities WHERE id = ?', opportunityId);
  if (!opportunity) throw errors.notFound('Opportunity not found');
  const stage = stageByKey(db, stageKey);
  if (!stage.is_active) throw errors.badRequest('Stage is inactive');
  if (opportunity.stage_key === stageKey) return getOpportunity(db, opportunityId);
  const data = { stage_key: stageKey, updated_at: now() };
  if (stageKey === 'won') { data.won_at = now(); data.probability = 100; }
  if (stageKey === 'lost') { data.lost_at = now(); data.probability = 0; if (reason) data.lost_reason = String(reason).slice(0, 1000); }
  if (stageKey === 'do_not_contact') {
    db.run("UPDATE companies SET status = 'blocked', updated_at = ? WHERE id = ?", now(), opportunity.company_id);
  }
  db.transaction(() => {
    db.update('opportunities', opportunityId, data);
    db.insert('stage_history', {
      id: id('sth'), opportunity_id: opportunityId, from_stage: opportunity.stage_key, to_stage: stageKey,
      actor_type: actor ? 'user' : 'agent', actor_id: actor?.id || agent, reason: reason || null, created_at: now(),
    });
    activity(db, {
      entityType: 'opportunity', entityId: opportunityId, companyId: opportunity.company_id, opportunityId,
      type: 'opportunity.stage_changed', actorType: actor ? 'user' : 'agent', actorId: actor?.id || agent,
      summary: `Stage changed: ${opportunity.stage_key} → ${stageKey}`,
      detail: { from: opportunity.stage_key, to: stageKey, reason },
    });
    emitEvent(db, { type: 'opportunity.stage_changed', aggregateType: 'opportunity', aggregateId: opportunityId, payload: { opportunityId, companyId: opportunity.company_id, from: opportunity.stage_key, to: stageKey, reason } });
    if (stageKey === 'won' || stageKey === 'lost') {
      db.insert('learning_outcomes', {
        id: id('out'), company_id: opportunity.company_id, contact_id: null, opportunity_id: opportunityId,
        country_code: db.get('SELECT country_code FROM companies WHERE id = ?', opportunity.company_id)?.country_code,
        company_type: db.get('SELECT business_type FROM companies WHERE id = ?', opportunity.company_id)?.business_type,
        channel: null, language: null, lead_score: db.get('SELECT lead_score FROM companies WHERE id = ?', opportunity.company_id)?.lead_score,
        evidence_confidence: db.get('SELECT evidence_confidence FROM companies WHERE id = ?', opportunity.company_id)?.evidence_confidence,
        outcome: stageKey, reason: reason || null, value_cents: opportunity.value_cents, currency: opportunity.currency,
        margin_cents: null, occurred_at: now(), created_at: now(),
      });
    }
  });
  audit(db, { actorType: actor ? 'user' : 'agent', actorId: actor?.id || agent, actorName: actor?.name, action: 'opportunity.stage_change', entityType: 'opportunity', entityId: opportunityId, before: { stage: opportunity.stage_key }, after: { stage: stageKey, reason } });
  return getOpportunity(db, opportunityId);
}

export function listOpportunities(db, query = {}) {
  const where = ['1=1'];
  const params = [];
  if (query.stage) { where.push('o.stage_key = ?'); params.push(query.stage); }
  if (query.companyId) { where.push('o.company_id = ?'); params.push(query.companyId); }
  if (query.open === 'true') { where.push("ps.is_terminal = 0"); }
  if (query.q) { where.push('(o.name LIKE ? OR c.name LIKE ? OR o.number LIKE ?)'); const like = `%${query.q}%`; params.push(like, like, like); }
  const limit = Math.min(200, Math.max(1, Number(query.limit) || 50));
  const page = Math.max(1, Number(query.page) || 1);
  const rows = db.all(
    `SELECT o.*, c.name AS company_name, c.country_code, ps.label AS stage_label, ps.sort_order
     FROM opportunities o JOIN companies c ON c.id = o.company_id JOIN pipeline_stages ps ON ps.key = o.stage_key
     WHERE ${where.join(' AND ')} ORDER BY ps.sort_order, o.updated_at DESC LIMIT ? OFFSET ?`,
    ...params, limit, (page - 1) * limit,
  );
  const total = db.get(
    `SELECT COUNT(*) AS c FROM opportunities o JOIN companies c ON c.id = o.company_id JOIN pipeline_stages ps ON ps.key = o.stage_key WHERE ${where.join(' AND ')}`,
    ...params,
  ).c;
  return { data: rows, total, page, limit };
}

export function pipelineSummary(db) {
  const stages = db.all(
    `SELECT ps.key, ps.label, ps.sort_order, ps.is_terminal,
            COUNT(o.id) AS count,
            COALESCE(SUM(o.value_cents), 0) AS value_cents
     FROM pipeline_stages ps LEFT JOIN opportunities o ON o.stage_key = ps.key
     WHERE ps.is_active = 1 GROUP BY ps.key ORDER BY ps.sort_order`,
  );
  return stages.map((s) => ({ ...s, count: Number(s.count), value_cents: Number(s.value_cents) }));
}

export function updateStage(db, key, patch, actor) {
  const stage = stageByKey(db, key);
  const data = {};
  if (patch.label !== undefined) data.label = str(patch.label, { name: 'Label', max: 100 });
  if (patch.sortOrder !== undefined) data.sort_order = Number(patch.sortOrder);
  if (patch.isActive !== undefined) data.is_active = patch.isActive ? 1 : 0;
  if (!Object.keys(data).length) return stage;
  data.updated_at = now();
  db.update('pipeline_stages', key, data, 'key');
  audit(db, { actorType: 'user', actorId: actor?.id, actorName: actor?.name, action: 'pipeline.stage.update', entityType: 'pipeline_stage', entityId: key, before: stage, after: data });
  return db.get('SELECT * FROM pipeline_stages WHERE key = ?', key);
}

export function stageForCompany(db, companyId) {
  return db.get(
    `SELECT o.* FROM opportunities o JOIN pipeline_stages ps ON ps.key = o.stage_key
     WHERE o.company_id = ? ORDER BY ps.sort_order DESC LIMIT 1`, companyId,
  );
}

export function maybeAdvanceStage(db, companyId, targetKey, opts = {}) {
  const existing = db.get('SELECT * FROM opportunities WHERE company_id = ? ORDER BY updated_at DESC LIMIT 1', companyId);
  if (!existing) {
    const company = db.get('SELECT * FROM companies WHERE id = ?', companyId);
    if (!company) return null;
    return createOpportunity(db, { companyId, name: `${company.name} opportunity`, stageKey: targetKey }, opts.actor);
  }
  const current = stageByKey(db, existing.stage_key);
  const target = stageByKey(db, targetKey);
  if (current.is_terminal) return getOpportunity(db, existing.id);
  if (target.sort_order < current.sort_order) return getOpportunity(db, existing.id);
  return changeStage(db, existing.id, targetKey, opts);
}
