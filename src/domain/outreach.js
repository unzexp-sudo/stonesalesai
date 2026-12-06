import { id, now, json, jsonParse, addDays } from '../util/ids.js';
import { errors } from '../util/validate.js';
import { activity, emitEvent, audit, getSetting } from '../db/index.js';
import { evaluateOutbound } from '../policy/engine.js';
import { getOrCreateConversation, addMessage } from './conversations.js';
import { createTask } from './tasks.js';
import { sendMessageById } from './messaging.js';

export function createOutreachDraft(db, input, actor = null) {
  const company = db.get('SELECT * FROM companies WHERE id = ? AND deleted_at IS NULL', input.companyId);
  if (!company) throw errors.notFound('Company not found');
  const contact = db.get('SELECT * FROM contacts WHERE id = ? AND company_id = ?', input.contactId, company.id);
  if (!contact) throw errors.badRequest('Contact does not belong to that company');
  if (!['email', 'whatsapp', 'instagram', 'linkedin'].includes(input.channel)) throw errors.badRequest('Unsupported channel');
  if (!input.body || String(input.body).trim().length < 10) throw errors.badRequest('Outreach body is required');
  if (input.campaignId) {
    const campaign = db.get('SELECT * FROM campaigns WHERE id = ?', input.campaignId);
    if (!campaign) throw errors.notFound('Campaign not found');
  }
  if (input.templateId) {
    const template = db.get('SELECT * FROM templates WHERE id = ?', input.templateId);
    if (!template) throw errors.notFound('Template not found');
    if (template.status !== 'approved') throw errors.badRequest('Only approved templates may be used for outreach');
  }
  const recentDraft = db.get(
    `SELECT o.*, m.body FROM outreach o JOIN messages m ON m.id = o.message_id
     WHERE o.contact_id = ? AND o.channel = ? AND o.status IN ('draft','pending_approval','queued','scheduled')
       AND o.created_at >= ? ORDER BY o.created_at DESC LIMIT 1`,
    contact.id, input.channel, new Date(Date.now() - 3600_000).toISOString(),
  );
  if (recentDraft && !input.isFollowUp) {
    return { duplicate: true, outreach: outreachDetail(db, recentDraft.id), reason: 'An open outreach draft already exists for this contact/channel within the last hour.' };
  }

  const conversation = getOrCreateConversation(db, {
    companyId: company.id, contactId: contact.id, channel: input.channel,
    externalThreadId: input.externalThreadId || null, subject: input.subject || null, language: input.language || null,
  });
  const message = addMessage(db, {
    conversationId: conversation.id, direction: 'outbound', channel: input.channel, subject: input.subject || null,
    body: String(input.body).slice(0, 12000), status: 'draft', fromAddress: input.fromAddress || null, toAddress: input.toAddress || null,
    originalLanguage: input.language || null, meta: {
      campaignId: input.campaignId || null, templateId: input.templateId || null, strategyId: input.strategyId || null,
      isFollowUp: Boolean(input.isFollowUp), sequenceStep: input.sequenceStep || null, templateName: input.templateName || null,
      templateLanguage: input.templateLanguage || null, templateParams: input.templateParams || [],
    },
    idempotencyKey: input.idempotencyKey || null,
  });
  const outreachId = id('outr');
  const ts = now();
  db.insert('outreach', {
    id: outreachId, company_id: company.id, contact_id: contact.id, campaign_id: input.campaignId || null,
    channel: input.channel, template_id: input.templateId || null, conversation_id: conversation.id, message_id: message.id,
    status: 'draft', scheduled_at: input.scheduledAt || null, sent_at: null, attempts: 0, last_error: null,
    policy_decision_id: null, approved_by: null, approved_at: null, created_at: ts, updated_at: ts,
  });

  const decision = evaluateOutbound(db, {
    channel: input.channel, contactId: contact.id, companyId: company.id, body: message.body, subject: input.subject || '',
    templateId: input.templateId || null, campaignId: input.campaignId || null, purpose: input.isFollowUp ? 'followup' : 'initial',
    approvalGranted: false, actor, isFollowUp: Boolean(input.isFollowUp),
    purpose: input.purpose || (input.isFollowUp ? 'followup' : 'initial'), replyToInbound: input.purpose === 'quote' || input.purpose === 'reply',
    meta: { unsubscribeInjected: input.channel === 'email' },
  });

  if (decision.outcome === 'block') {
    db.run("UPDATE outreach SET status = 'blocked', policy_decision_id = ?, last_error = ?, updated_at = ? WHERE id = ?", decision.id, decision.reasons.map((r) => r.message).join('; ').slice(0, 1000), now(), outreachId);
    db.run("UPDATE messages SET status = 'blocked', error = ?, updated_at = ? WHERE id = ?", decision.reasons.map((r) => r.message).join('; ').slice(0, 1000), now(), message.id);
    return { outreach: outreachDetail(db, outreachId), decision, blocked: true };
  }

  if (decision.outcome === 'human_assisted' || input.channel === 'linkedin') {
    const task = createTask(db, {
      type: 'linkedin_manual_outreach', title: `LinkedIn human-assisted outreach: ${company.name}`,
      detail: `Review the verified profile and send a permitted LinkedIn message manually. Suggested draft:\n\n${message.body}\n\nLinkedIn automation is not permitted by this platform.`,
      companyId: company.id, contactId: contact.id, priority: 70,
      payload: { outreachId, messageId: message.id, linkedinUrl: contact.linkedin_url },
    });
    db.run("UPDATE outreach SET status = 'draft', policy_decision_id = ?, last_error = 'human_assisted_only', updated_at = ? WHERE id = ?", decision.id, now(), outreachId);
    return { outreach: outreachDetail(db, outreachId), decision, humanAssisted: true, task };
  }

  if (decision.outcome === 'approval_required') {
    const approvalId = id('apr');
    db.insert('approvals', {
      id: approvalId, type: 'outreach', entity_type: 'outreach', entity_id: outreachId,
      requested_by_agent: actor ? null : 'outreach', status: 'pending',
      reason: decision.reasons.map((r) => r.message).join('; ').slice(0, 2000) || 'Human approval required for outbound communication',
      payload_json: json({ outreachId, messageId: message.id, conversationId: conversation.id, companyId: company.id, contactId: contact.id, channel: input.channel, preview: message.body.slice(0, 1000) }),
      decided_by: null, decided_at: null, notes: null, created_at: now(),
    });
    db.run("UPDATE outreach SET status = 'pending_approval', policy_decision_id = ?, updated_at = ? WHERE id = ?", decision.id, now(), outreachId);
    db.run("UPDATE messages SET status = 'draft', updated_at = ? WHERE id = ?", now(), message.id);
    activity(db, {
      entityType: 'outreach', entityId: outreachId, companyId: company.id, contactId: contact.id,
      type: 'outreach.pending_approval', actorType: actor ? 'user' : 'agent', actorId: actor?.id || 'outreach',
      summary: `Outreach draft awaiting approval (${input.channel})`, detail: { approvalId, reasons: decision.reasons },
    });
    return { outreach: outreachDetail(db, outreachId), decision, approval: db.get('SELECT * FROM approvals WHERE id = ?', approvalId), approvalRequired: true };
  }

  const status = input.scheduledAt && new Date(input.scheduledAt) > new Date() ? 'scheduled' : 'queued';
  db.run("UPDATE outreach SET status = ?, policy_decision_id = ?, updated_at = ? WHERE id = ?", status, decision.id, now(), outreachId);
  db.run("UPDATE messages SET status = 'queued', updated_at = ? WHERE id = ?", now(), message.id);
  emitEvent(db, { type: 'outreach.approved', aggregateType: 'outreach', aggregateId: outreachId, payload: { outreachId } });
  return { outreach: outreachDetail(db, outreachId), decision, queued: true };
}

export function approveOutreach(db, outreachId, actor, { notes = null, sendNow = false } = {}) {
  const outreach = db.get('SELECT * FROM outreach WHERE id = ?', outreachId);
  if (!outreach) throw errors.notFound('Outreach not found');
  if (outreach.status !== 'pending_approval') throw errors.badRequest('Outreach is not awaiting approval');
  const approval = db.get("SELECT * FROM approvals WHERE entity_type = 'outreach' AND entity_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 1", outreachId);
  const ts = now();
  const status = outreach.scheduled_at && new Date(outreach.scheduled_at) > new Date() ? 'scheduled' : 'queued';
  db.transaction(() => {
    if (approval) db.run("UPDATE approvals SET status = 'approved', decided_by = ?, decided_at = ?, notes = ? WHERE id = ?", actor?.id || null, ts, notes, approval.id);
    db.run("UPDATE outreach SET status = ?, approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ?", status, actor?.id || null, ts, ts, outreachId);
    db.run("UPDATE messages SET status = 'queued', updated_at = ? WHERE id = ?", ts, outreach.message_id);
    activity(db, {
      entityType: 'outreach', entityId: outreachId, companyId: outreach.company_id, contactId: outreach.contact_id,
      type: 'outreach.approved', actorType: 'user', actorId: actor?.id || null,
      summary: 'Outreach approved for sending', detail: { notes },
    });
    emitEvent(db, { type: 'outreach.approved', aggregateType: 'outreach', aggregateId: outreachId, payload: { outreachId, approvedBy: actor?.id } });
    audit(db, { actorType: 'user', actorId: actor?.id, actorName: actor?.name, action: 'outreach.approve', entityType: 'outreach', entityId: outreachId, after: { status, notes } });
  });
  if (sendNow) return sendOutreachById(db, outreachId, { actor, approvedBy: actor?.id || null });
  return outreachDetail(db, outreachId);
}

export function rejectOutreach(db, outreachId, actor, reason) {
  const outreach = db.get('SELECT * FROM outreach WHERE id = ?', outreachId);
  if (!outreach) throw errors.notFound('Outreach not found');
  const approval = db.get("SELECT * FROM approvals WHERE entity_type = 'outreach' AND entity_id = ? AND status = 'pending'", outreachId);
  db.transaction(() => {
    if (approval) db.run("UPDATE approvals SET status = 'rejected', decided_by = ?, decided_at = ?, notes = ? WHERE id = ?", actor?.id || null, now(), reason, approval.id);
    db.run("UPDATE outreach SET status = 'cancelled', last_error = ?, updated_at = ? WHERE id = ?", String(reason || 'rejected').slice(0, 1000), now(), outreachId);
    db.run("UPDATE messages SET status = 'cancelled', error = ?, updated_at = ? WHERE id = ?", String(reason || 'rejected').slice(0, 1000), now(), outreach.message_id);
    activity(db, {
      entityType: 'outreach', entityId: outreachId, companyId: outreach.company_id, contactId: outreach.contact_id,
      type: 'outreach.rejected', actorType: 'user', actorId: actor?.id || null, summary: 'Outreach rejected', detail: { reason },
    });
    audit(db, { actorType: 'user', actorId: actor?.id, actorName: actor?.name, action: 'outreach.reject', entityType: 'outreach', entityId: outreachId, after: { reason } });
  });
  return outreachDetail(db, outreachId);
}

export async function sendOutreachById(db, outreachId, { actor = null, approvedBy = null } = {}) {
  const outreach = db.get('SELECT * FROM outreach WHERE id = ?', outreachId);
  if (!outreach) throw errors.notFound('Outreach not found');
  if (!['queued', 'scheduled'].includes(outreach.status)) throw errors.badRequest('Outreach is not queued for sending');
  if (!outreach.approved_by && !approvedBy) throw errors.forbidden('Outreach has not been approved');
  const result = await sendMessageById(db, outreach.message_id, {
    actor, approvedBy: approvedBy || outreach.approved_by, outreach,
  });
  if (!result.sent && result.approvalRequired) {
    db.run("UPDATE outreach SET status = 'pending_approval', updated_at = ? WHERE id = ?", now(), outreachId);
  }
  return { ...result, outreach: outreachDetail(db, outreachId) };
}

export function logManualOutreach(db, outreachId, { body, actor = null, channel = 'linkedin', notes = null }) {
  const outreach = db.get('SELECT * FROM outreach WHERE id = ?', outreachId);
  if (!outreach) throw errors.notFound('Outreach not found');
  const contact = db.get('SELECT * FROM contacts WHERE id = ?', outreach.contact_id);
  const company = db.get('SELECT * FROM companies WHERE id = ?', outreach.company_id);
  if (!contact || !company) throw errors.notFound('Contact or company not found');
  if (!body || String(body).trim().length < 10) throw errors.badRequest('Manually sent message body is required');
  const conversation = getOrCreateConversation(db, { companyId: company.id, contactId: contact.id, channel });
  const message = addMessage(db, {
    conversationId: conversation.id, direction: 'outbound', channel, body: String(body).slice(0, 12000),
    status: 'sent', externalId: null, meta: { manuallySent: true, loggedBy: actor?.id || null, notes },
    idempotencyKey: `manual:${outreach.id}`,
  });
  const ts = now();
  db.transaction(() => {
    db.run("UPDATE outreach SET status = 'sent', sent_at = ?, message_id = ?, approved_by = ?, approved_at = ?, last_error = NULL, updated_at = ? WHERE id = ?", ts, message.id, actor?.id || null, ts, ts, outreachId);
    db.run("UPDATE messages SET sent_at = ?, delivery_status = 'manual', updated_at = ? WHERE id = ?", ts, ts, message.id);
    db.run('UPDATE contacts SET last_contacted_at = ?, updated_at = ? WHERE id = ?', ts, ts, contact.id);
    activity(db, {
      entityType: 'outreach', entityId: outreachId, companyId: company.id, contactId: contact.id,
      type: 'outreach.manual_sent', actorType: 'user', actorId: actor?.id || null,
      summary: 'LinkedIn message manually sent and logged by operator', detail: { channel, notes },
    });
  });
  audit(db, { actorType: 'user', actorId: actor?.id, actorName: actor?.name, action: 'outreach.manual_log', entityType: 'outreach', entityId: outreachId, after: { bodyPreview: String(body).slice(0, 200) } });
  return { outreach: outreachDetail(db, outreachId), message };
}

export function outreachDetail(db, outreachId) {
  const row = db.get(
    `SELECT o.*, c.name AS company_name, ct.name AS contact_name, m.body, m.subject, m.status AS message_status, m.sent_at AS message_sent_at, m.error AS message_error
     FROM outreach o JOIN companies c ON c.id = o.company_id JOIN contacts ct ON ct.id = o.contact_id
     LEFT JOIN messages m ON m.id = o.message_id WHERE o.id = ?`, outreachId,
  );
  if (!row) throw errors.notFound('Outreach not found');
  const approvals = db.all("SELECT * FROM approvals WHERE entity_type = 'outreach' AND entity_id = ? ORDER BY created_at DESC", outreachId)
    .map((a) => ({ ...a, payload: jsonParse(a.payload_json, {}) }));
  const policy = row.policy_decision_id ? db.get('SELECT * FROM policy_decisions WHERE id = ?', row.policy_decision_id) : null;
  return { ...row, approvals, policy: policy ? { ...policy, reasons: jsonParse(policy.reasons_json, []) } : null };
}

export function listOutreach(db, query = {}) {
  const where = ['1=1'];
  const params = [];
  if (query.status) { where.push('o.status = ?'); params.push(query.status); }
  if (query.channel) { where.push('o.channel = ?'); params.push(query.channel); }
  if (query.companyId) { where.push('o.company_id = ?'); params.push(query.companyId); }
  if (query.campaignId) { where.push('o.campaign_id = ?'); params.push(query.campaignId); }
  return db.all(
    `SELECT o.*, c.name AS company_name, ct.name AS contact_name, m.body, m.subject
     FROM outreach o JOIN companies c ON c.id = o.company_id JOIN contacts ct ON ct.id = o.contact_id
     LEFT JOIN messages m ON m.id = o.message_id
     WHERE ${where.join(' AND ')} ORDER BY o.created_at DESC LIMIT 300`, ...params,
  );
}

export function dueFollowUpCandidates(db, { limit = 100 } = {}) {
  const channelPolicies = db.all('SELECT * FROM channel_policies WHERE enabled = 1');
  const daysByChannel = Object.fromEntries(channelPolicies.map((p) => [p.channel, jsonParse(p.followup_days_json, [3, 7, 14])]));
  const sent = db.all(
    `SELECT o.*, c.name AS company_name, ct.name AS contact_name, ct.status AS contact_status,
            (SELECT MAX(m.received_at) FROM messages m JOIN conversations cv ON cv.id = m.conversation_id
             WHERE cv.contact_id = o.contact_id AND m.direction = 'inbound') AS last_inbound,
            (SELECT COUNT(*) FROM outreach o2 WHERE o2.contact_id = o.contact_id AND o2.status = 'sent') AS sent_count
     FROM outreach o JOIN companies c ON c.id = o.company_id JOIN contacts ct ON ct.id = o.contact_id
     WHERE o.status = 'sent' AND ct.status = 'active' AND c.status = 'active'
     ORDER BY o.sent_at DESC LIMIT 500`,
  );
  const candidates = [];
  const nowMs = Date.now();
  for (const row of sent) {
    const campaign = row.campaign_id ? db.get('SELECT followup_json FROM campaigns WHERE id = ?', row.campaign_id) : null;
    const campaignFollowup = campaign ? jsonParse(campaign.followup_json, {}) : {};
    const days = Array.isArray(campaignFollowup.days) && campaignFollowup.days.length ? campaignFollowup.days : (daysByChannel[row.channel] || [3, 7, 14]);
    const sentAt = row.sent_at ? new Date(row.sent_at).getTime() : null;
    if (!sentAt) continue;
    if (row.last_inbound && new Date(row.last_inbound).getTime() > sentAt) continue;
    const followUpIndex = Math.max(0, Number(row.sent_count) - 1);
    const dueDay = days[followUpIndex];
    if (dueDay === undefined) continue;
    if (nowMs < sentAt + dueDay * 86400_000) continue;
    if (nowMs > sentAt + (days[days.length - 1] + 7) * 86400_000) continue;
    const already = db.get(
      "SELECT id FROM outreach WHERE contact_id = ? AND channel = ? AND created_at > ? AND status IN ('draft','pending_approval','queued','scheduled','sent')",
      row.contact_id, row.channel, new Date(sentAt).toISOString(),
    );
    if (already) continue;
    candidates.push({ ...row, sequenceStep: followUpIndex + 1, dueDay });
  }
  return candidates.slice(0, limit);
}

export function revenuePerformance(db, { days = 90 } = {}) {
  const since = new Date(Date.now() - days * 86400_000).toISOString();
  return db.all(
    `SELECT c.country_code, m.channel,
       COUNT(DISTINCT cv.id) AS conversations,
       SUM(CASE WHEN m.direction = 'outbound' THEN 1 ELSE 0 END) AS outbound,
       SUM(CASE WHEN m.direction = 'inbound' THEN 1 ELSE 0 END) AS inbound
     FROM conversations cv JOIN companies c ON c.id = cv.company_id
     LEFT JOIN messages m ON m.conversation_id = cv.id AND m.created_at >= ?
     GROUP BY c.country_code, m.channel ORDER BY outbound DESC`, since,
  );
}
