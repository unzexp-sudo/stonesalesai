import fs from 'node:fs';
import { id, now, json, jsonParse, normalizeEmail, normalizePhone, normalizeDomain } from '../util/ids.js';
import { errors, AppError } from '../util/validate.js';
import { config } from '../config.js';
import { activity, emitEvent, addAlert, audit } from '../db/index.js';
import { getIntegrationRuntime, markOperational } from '../integrations/registry.js';
import { evaluateOutbound } from '../policy/engine.js';
import { unsubscribeToken } from '../util/crypto.js';
import { sendSmtpEmail } from '../integrations/channels/smtp.js';
import { sendWhatsApp, sendInstagram } from '../integrations/channels/meta.js';
import { optOutContact, stopContactOutreach } from './contacts.js';
import { maybeAdvanceStage } from './crm.js';
import { getOrCreateConversation, addMessage } from './conversations.js';

const OPT_OUT_PATTERNS = /\b(unsubscribe|opt[\s-]?out|remove me|stop (?:emailing|messaging|contacting)|do not contact|don't contact|jangan hubungi|berhenti|hủy|ngừng|退订|不要联系|停止发送|ถอน|ยกเลิก|berhenti|batal|optout)\b/i;

function emailBodyWithUnsubscribe(body, contact) {
  const token = unsubscribeToken(contact.id);
  const url = `${config.appUrl}/u/${token}`;
  const text = String(body);
  if (/unsubscribe|opt.?out/i.test(text)) return { text, unsubscribeUrl: url };
  return {
    text: `${text}\n\n—\nYou are receiving this business message because your company is publicly listed as a relevant buyer or supplier. Unsubscribe: ${url}\nOr reply STOP.`,
    unsubscribeUrl: url,
  };
}

function messageAttachments(db, messageId) {
  const rows = db.all(
    `SELECT ma.*, d.title, d.storage_path, d.mime AS document_mime, d.status AS document_status, d.confidentiality, d.is_current
     FROM message_attachments ma JOIN documents d ON d.id = ma.document_id WHERE ma.message_id = ?`, messageId,
  );
  let total = 0;
  const attachments = [];
  for (const row of rows) {
    if (row.document_status !== 'approved' || !row.is_current) continue;
    if (!['public', 'internal'].includes(row.confidentiality)) continue;
    if (!fs.existsSync(row.storage_path)) continue;
    const data = fs.readFileSync(row.storage_path);
    total += data.length;
    if (total > 20 * 1024 * 1024) throw errors.badRequest('Attachments exceed the 20 MB email limit');
    attachments.push({ filename: row.filename || row.title, mime: row.mime || row.document_mime, data });
  }
  return attachments;
}

export async function sendMessageById(db, messageId, { actor = null, approvedBy = null, replyToInbound = false, outreach = null } = {}) {
  const message = db.get('SELECT * FROM messages WHERE id = ?', messageId);
  if (!message) throw errors.notFound('Message not found');
  if (message.direction !== 'outbound') throw errors.badRequest('Only outbound messages can be sent');
  if (['sent', 'delivered', 'read'].includes(message.status)) return { sent: true, message, idempotent: true };
  const conversation = db.get('SELECT * FROM conversations WHERE id = ?', message.conversation_id);
  if (!conversation) throw errors.notFound('Conversation not found');
  const contact = conversation.contact_id ? db.get('SELECT * FROM contacts WHERE id = ?', conversation.contact_id) : null;
  if (!contact) throw errors.badRequest('Conversation has no contact');
  const company = db.get('SELECT * FROM companies WHERE id = ?', conversation.company_id);
  if (!company) throw errors.notFound('Company not found');
  const channel = message.channel;
  const runtime = getIntegrationRuntime(db, channel === 'email' ? 'smtp' : channel === 'whatsapp' ? 'whatsapp' : channel === 'instagram' ? 'instagram' : 'linkedin');
  const meta = jsonParse(message.meta_json, {});

  let body = message.body || '';
  let unsubscribeUrl = null;
  if (channel === 'email') {
    const decorated = emailBodyWithUnsubscribe(body, contact);
    body = decorated.text;
    unsubscribeUrl = decorated.unsubscribeUrl;
  }

  const decision = evaluateOutbound(db, {
    channel, contactId: contact.id, companyId: company.id, body, subject: message.subject || '',
    templateId: meta.templateId || null, campaignId: meta.campaignId || null,
    purpose: replyToInbound ? 'reply' : 'outreach', approvalGranted: Boolean(approvedBy),
    actor, replyToInbound, isFollowUp: Boolean(meta.isFollowUp), excludeOutreachId: outreach?.id || null,
    meta: { unsubscribeInjected: Boolean(unsubscribeUrl) },
  });

  if (decision.outcome === 'human_assisted') {
    return { sent: false, humanAssisted: true, decision };
  }
  if (!decision.allowed) {
    if (decision.outcome === 'approval_required') {
      let approval = db.get("SELECT * FROM approvals WHERE entity_type = 'message' AND entity_id = ? AND status = 'pending'", message.id);
      if (!approval) {
        const approvalId = id('apr');
        db.insert('approvals', {
          id: approvalId, type: 'message', entity_type: 'message', entity_id: message.id,
          requested_by_agent: actor ? null : 'outreach', status: 'pending',
          reason: decision.reasons.map((r) => r.message).join('; ').slice(0, 1000),
          payload_json: json({ messageId: message.id, conversationId: conversation.id, channel, preview: body.slice(0, 500) }),
          decided_by: null, decided_at: null, notes: null, created_at: now(),
        });
        approval = db.get('SELECT * FROM approvals WHERE id = ?', approvalId);
      }
      return { sent: false, approvalRequired: true, decision, approval };
    }
    db.run("UPDATE messages SET status = 'blocked', error = ?, updated_at = ? WHERE id = ?", decision.reasons.map((r) => r.message).join('; ').slice(0, 1000), now(), message.id);
    if (outreach) db.run("UPDATE outreach SET status = 'blocked', last_error = ?, updated_at = ? WHERE id = ?", decision.reasons.map((r) => r.message).join('; ').slice(0, 1000), now(), outreach.id);
    throw new AppError(422, 'policy_blocked', 'Outbound message blocked by policy', { outcome: decision.outcome, reasons: decision.reasons, decisionId: decision.id });
  }

  const claim = db.run("UPDATE messages SET status = 'sending', updated_at = ? WHERE id = ? AND status IN ('draft','queued','scheduled')", now(), message.id);
  if (claim.changes === 0) {
    const current = db.get('SELECT * FROM messages WHERE id = ?', message.id);
    if (['sent', 'delivered', 'read'].includes(current.status)) return { sent: true, message: current, idempotent: true };
    throw errors.conflict('Message is already being sent or has failed; it will not be sent twice automatically');
  }

  try {
    let result;
    if (channel === 'email') {
      result = await sendSmtpEmail(runtime.config, runtime.credentials, {
        to: contact.email, subject: message.subject || 'Business enquiry', text: body, unsubscribeUrl,
        attachments: messageAttachments(db, message.id),
      });
    } else if (channel === 'whatsapp') {
      result = await sendWhatsApp(runtime, { to: contact.whatsapp || contact.phone, body, meta });
    } else if (channel === 'instagram') {
      const igsid = contact.instagram_igsid || (/^\d+$/.test(contact.instagram || '') ? contact.instagram : null);
      if (!igsid) throw new AppError(422, 'instagram_igsid_required', 'Instagram outbound requires a verified IGSID captured from an inbound message. Cold messaging by handle is not permitted.');
      result = await sendInstagram(runtime, { to: igsid, body });
    } else {
      throw new AppError(422, 'linkedin_automation_not_permitted', 'LinkedIn automation is not permitted. Use the human-assisted task.');
    }
    const ts = now();
    db.transaction(() => {
      db.run(
        `UPDATE messages SET status = 'sent', delivery_status = 'accepted', sent_at = ?, external_id = ?, body = ?, error = NULL, updated_at = ? WHERE id = ?`,
        ts, result.externalId || null, body, ts, message.id,
      );
      db.run('UPDATE contacts SET last_contacted_at = ?, updated_at = ? WHERE id = ?', ts, ts, contact.id);
      if (outreach) {
        db.run("UPDATE outreach SET status = 'sent', sent_at = ?, message_id = ?, attempts = attempts + 1, last_error = NULL, updated_at = ? WHERE id = ?", ts, message.id, ts, outreach.id);
      }
      activity(db, {
        entityType: 'conversation', entityId: conversation.id, companyId: company.id, contactId: contact.id,
        type: 'message.sent', actorType: actor ? 'user' : 'agent', actorId: actor?.id || 'outreach',
        summary: `Outbound ${channel} message sent`, detail: { messageId: message.id, externalId: result.externalId },
      });
      emitEvent(db, { type: 'message.sent', aggregateType: 'conversation', aggregateId: conversation.id, payload: { messageId: message.id, conversationId: conversation.id, companyId: company.id, channel } });
    });
    maybeAdvanceStage(db, company.id, 'contacted', { agent: 'outreach', reason: 'Outbound message sent' });
    markOperational(db, channel === 'email' ? 'smtp' : channel);
    return { sent: true, message: db.get('SELECT * FROM messages WHERE id = ?', message.id), decision, provider: result.provider };
  } catch (error) {
    const ts = now();
    db.transaction(() => {
      db.run("UPDATE messages SET status = 'failed', error = ?, updated_at = ? WHERE id = ?", String(error.message).slice(0, 2000), ts, message.id);
      if (outreach) db.run("UPDATE outreach SET status = 'failed', last_error = ?, updated_at = ? WHERE id = ?", String(error.message).slice(0, 2000), ts, outreach.id);
      addAlert(db, { severity: 'warning', type: 'message.failed', message: `Failed to send ${channel} message to ${contact.name || contact.id}: ${error.message}`, entityType: 'contact', entityId: contact.id });
    });
    throw error instanceof AppError ? error : new AppError(502, 'send_failed', 'Message sending failed');
  }
}

export function findContactForInbound(db, { channel, address, externalId = null }) {
  const normalized = String(address || '').trim();
  if (!normalized && !externalId) return null;
  if (channel === 'email') {
    const email = normalizeEmail(normalized);
    if (!email) return null;
    return db.get('SELECT * FROM contacts WHERE lower(email) = ? ORDER BY created_at DESC LIMIT 1', email);
  }
  if (channel === 'whatsapp') {
    const phone = normalizePhone(normalized);
    if (!phone) return null;
    const tail = phone.replace(/\D/g, '').slice(-9);
    return db.get("SELECT * FROM contacts WHERE REPLACE(REPLACE(REPLACE(COALESCE(whatsapp, phone),'+',''),'-',''),' ','') LIKE ? ORDER BY created_at DESC LIMIT 1", `%${tail}`);
  }
  if (channel === 'instagram') {
    const found = db.get('SELECT * FROM contacts WHERE instagram_igsid = ? OR instagram = ? OR instagram = ? ORDER BY created_at DESC LIMIT 1', externalId || normalized, externalId || normalized, normalized);
    if (found && externalId && !found.instagram_igsid) db.run('UPDATE contacts SET instagram_igsid = ?, updated_at = ? WHERE id = ?', externalId, now(), found.id);
    return found;
  }
  return null;
}

export function recordInbound(db, {
  channel, fromAddress, toAddress = null, body, subject = null, externalId, externalThreadId = null,
  contact = null, company = null, language = null, meta = {}, receivedAt = null,
}) {
  if (!['email', 'whatsapp', 'instagram', 'linkedin'].includes(channel)) throw errors.badRequest('Unsupported channel');
  const text = String(body || '').trim();
  if (!text) throw errors.badRequest('Inbound message is empty');
  const resolvedContact = contact || null;
  const resolvedCompany = company || (resolvedContact ? db.get('SELECT * FROM companies WHERE id = ?', resolvedContact.company_id) : null);
  if (!resolvedContact || !resolvedCompany) {
    addAlert(db, {
      severity: 'warning', type: 'inbound.unmatched',
      message: `Unmatched inbound ${channel} message from ${fromAddress || externalId || 'unknown sender'}: ${text.slice(0, 200)}`,
      entityType: 'channel', entityId: channel,
    });
    return { matched: false, reason: 'no_contact_match' };
  }
  const conversation = getOrCreateConversation(db, {
    companyId: resolvedCompany.id, contactId: resolvedContact.id, channel,
    externalThreadId: externalThreadId || null, subject, language,
  });
  const message = addMessage(db, {
    conversationId: conversation.id, direction: 'inbound', channel, externalId,
    fromAddress, toAddress, subject, body: text, originalLanguage: language, status: 'received', meta,
    receivedAt: receivedAt || now(),
  });
  db.run("UPDATE contacts SET last_contacted_at = ?, updated_at = ? WHERE id = ?", now(), now(), resolvedContact.id);
  stopContactOutreach(db, resolvedContact.id, 'recipient_replied');
  const optOut = OPT_OUT_PATTERNS.test(text);
  if (optOut) {
    optOutContact(db, resolvedContact.id, { channel, reason: 'inbound_opt_out', source: 'inbound_message' });
    db.run("UPDATE outreach SET status = 'cancelled', last_error = 'recipient_opted_out', updated_at = ? WHERE contact_id = ? AND status IN ('draft','pending_approval','queued','scheduled')", now(), resolvedContact.id);
  } else {
    const target = /price|quote|quotation|rfq|sample|catalog|catalogue|brochure|spec|detail|interested|requirement|order|purchase|buy/i.test(text) ? 'interested' : 'responded';
    maybeAdvanceStage(db, resolvedCompany.id, target, { agent: 'conversation_intelligence', reason: 'inbound reply' });
  }
  return { matched: true, conversationId: conversation.id, messageId: message.id, optOut };
}

export function markMessageStatus(db, { externalId, channel, status, error = null, timestamp = null }) {
  const message = db.get('SELECT * FROM messages WHERE external_id = ? AND channel = ?', externalId, channel);
  if (!message) return null;
  const normalizedStatus = String(status || '').toLowerCase();
  const map = {
    sent: 'sent', delivered: 'delivered', read: 'read', failed: 'failed', undelivered: 'failed', accepted: 'sent',
  };
  const next = map[normalizedStatus];
  if (!next) return null;
  const data = { delivery_status: normalizedStatus, updated_at: now() };
  if (next === 'failed') data.error = error || 'Provider reported failure';
  if (next === 'read') data.read_status = 'read';
  if (['delivered', 'read'].includes(next)) data.status = next;
  db.update('messages', message.id, data);
  db.run('UPDATE conversations SET updated_at = ? WHERE id = ?', now(), message.conversation_id);
  if (next === 'failed') {
    addAlert(db, { severity: 'warning', type: 'message.bounce', message: `Provider reported ${channel} message failure: ${error || externalId}`, entityType: 'contact', entityId: null });
  }
  return db.get('SELECT * FROM messages WHERE id = ?', message.id);
}
