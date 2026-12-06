import { id, now, json, jsonParse } from '../util/ids.js';
import { errors, str, optionalStr, enumValue } from '../util/validate.js';
import { activity, emitEvent } from '../db/index.js';
import { createTask } from './tasks.js';

export const CHANNELS = ['email', 'whatsapp', 'instagram', 'linkedin'];

export function getOrCreateConversation(db, { companyId, contactId = null, channel, externalThreadId = null, subject = null, language = null }) {
  enumValue(channel, CHANNELS, { name: 'Channel' });
  const company = db.get('SELECT * FROM companies WHERE id = ? AND deleted_at IS NULL', companyId);
  if (!company) throw errors.notFound('Company not found');
  if (contactId) {
    const contact = db.get('SELECT * FROM contacts WHERE id = ? AND company_id = ?', contactId, companyId);
    if (!contact) throw errors.badRequest('Contact does not belong to that company');
  }
  let existing = null;
  if (externalThreadId) {
    existing = db.get('SELECT * FROM conversations WHERE channel = ? AND external_thread_id = ?', channel, externalThreadId);
  }
  if (!existing && contactId) {
    existing = db.get(
      `SELECT * FROM conversations WHERE company_id = ? AND contact_id = ? AND channel = ?
       AND status != 'closed' ORDER BY updated_at DESC LIMIT 1`, companyId, contactId, channel,
    );
  }
  if (existing) {
    if (subject && !existing.subject) db.run('UPDATE conversations SET subject = ?, updated_at = ? WHERE id = ?', subject, now(), existing.id);
    return db.get('SELECT * FROM conversations WHERE id = ?', existing.id);
  }
  const conversationId = id('cnv');
  const ts = now();
  db.insert('conversations', {
    id: conversationId, company_id: companyId, contact_id: contactId, channel, external_thread_id: externalThreadId,
    subject: optionalStr(subject, { max: 500 }), status: 'open', language: optionalStr(language, { max: 20 }),
    assigned_to: null, ai_enabled: 1, last_inbound_at: null, last_outbound_at: null, last_message_at: null,
    created_at: ts, updated_at: ts,
  });
  activity(db, {
    entityType: 'conversation', entityId: conversationId, companyId, contactId,
    type: 'conversation.created', actorType: 'system', actorId: null,
    summary: `Conversation opened on ${channel}`, detail: { channel },
  });
  return db.get('SELECT * FROM conversations WHERE id = ?', conversationId);
}

export function addMessage(db, input) {
  const conversation = db.get('SELECT * FROM conversations WHERE id = ?', input.conversationId);
  if (!conversation) throw errors.notFound('Conversation not found');
  if (input.idempotencyKey) {
    const existing = db.get('SELECT * FROM messages WHERE idempotency_key = ?', input.idempotencyKey);
    if (existing) return existing;
  }
  if (input.externalId) {
    const existing = db.get('SELECT * FROM messages WHERE channel = ? AND external_id = ? AND direction = ?', input.channel, input.externalId, input.direction);
    if (existing) return existing;
  }
  const messageId = id('msg');
  const ts = now();
  const direction = input.direction === 'inbound' ? 'inbound' : 'outbound';
  db.insert('messages', {
    id: messageId, conversation_id: conversation.id, channel: input.channel || conversation.channel, direction,
    external_id: input.externalId || null, idempotency_key: input.idempotencyKey || null,
    from_address: optionalStr(input.fromAddress, { max: 500 }), to_address: optionalStr(input.toAddress, { max: 500 }),
    subject: optionalStr(input.subject, { max: 500 }), body: String(input.body || '').slice(0, 100000),
    body_html: input.bodyHtml ? String(input.bodyHtml).slice(0, 200000) : null,
    original_language: optionalStr(input.originalLanguage, { max: 20 }), translated_body: input.translatedBody ? String(input.translatedBody).slice(0, 100000) : null,
    status: input.status || (direction === 'inbound' ? 'received' : 'draft'), delivery_status: input.deliveryStatus || null,
    read_status: input.readStatus || null, error: input.error || null,
    sent_at: input.sentAt || null, received_at: input.receivedAt || (direction === 'inbound' ? ts : null),
    meta_json: json(input.meta || {}), created_at: ts, updated_at: ts,
  });
  if (direction === 'inbound') {
    db.run('UPDATE conversations SET last_inbound_at = ?, last_message_at = ?, status = CASE WHEN status = \'closed\' THEN \'open\' ELSE status END, updated_at = ? WHERE id = ?', ts, ts, ts, conversation.id);
  } else if (['sent', 'delivered', 'read'].includes(input.status)) {
    db.run('UPDATE conversations SET last_outbound_at = ?, last_message_at = ?, updated_at = ? WHERE id = ?', ts, ts, ts, conversation.id);
  } else {
    db.run('UPDATE conversations SET updated_at = ? WHERE id = ?', ts, conversation.id);
  }
  if (direction === 'inbound') {
    activity(db, {
      entityType: 'conversation', entityId: conversation.id, companyId: conversation.company_id, contactId: conversation.contact_id,
      type: 'message.received', actorType: 'contact', actorId: conversation.contact_id,
      summary: `Inbound ${conversation.channel} message received`, detail: { messageId, preview: String(input.body || '').slice(0, 200) },
    });
    emitEvent(db, {
      type: 'message.received', aggregateType: 'conversation', aggregateId: conversation.id,
      payload: { conversationId: conversation.id, messageId, companyId: conversation.company_id, contactId: conversation.contact_id, channel: conversation.channel },
      idempotencyKey: input.externalId ? `message.received:${conversation.channel}:${input.externalId}` : null,
    });
  }
  return db.get('SELECT * FROM messages WHERE id = ?', messageId);
}

export function listConversations(db, query = {}) {
  const where = ['1=1'];
  const params = [];
  if (query.companyId) { where.push('cv.company_id = ?'); params.push(query.companyId); }
  if (query.contactId) { where.push('cv.contact_id = ?'); params.push(query.contactId); }
  if (query.status) { where.push('cv.status = ?'); params.push(query.status); }
  if (query.channel) { where.push('cv.channel = ?'); params.push(query.channel); }
  if (query.q) { where.push('(c.name LIKE ? OR ct.name LIKE ? OR cv.subject LIKE ?)'); const like = `%${query.q}%`; params.push(like, like, like); }
  const limit = Math.min(200, Math.max(1, Number(query.limit) || 50));
  return db.all(
    `SELECT cv.*, c.name AS company_name, c.country_code, ct.name AS contact_name, ct.email AS contact_email,
       (SELECT body FROM messages m WHERE m.conversation_id = cv.id ORDER BY m.created_at DESC LIMIT 1) AS last_message,
       (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = cv.id AND m.direction = 'inbound' AND m.read_status IS NULL) AS unread_count
     FROM conversations cv JOIN companies c ON c.id = cv.company_id LEFT JOIN contacts ct ON ct.id = cv.contact_id
     WHERE ${where.join(' AND ')} ORDER BY COALESCE(cv.last_message_at, cv.created_at) DESC LIMIT ?`,
    ...params, limit,
  ).map((c) => ({ ...c, unread_count: Number(c.unread_count) }));
}

export function getConversationDetail(db, conversationId, { markRead = false } = {}) {
  const conversation = db.get('SELECT * FROM conversations WHERE id = ?', conversationId);
  if (!conversation) throw errors.notFound('Conversation not found');
  const company = db.get('SELECT id, name, country_code, lead_score, verification_status, qualification_status FROM companies WHERE id = ?', conversation.company_id);
  const contact = conversation.contact_id ? db.get('SELECT * FROM contacts WHERE id = ?', conversation.contact_id) : null;
  const messages = db.all('SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at', conversationId)
    .map((m) => ({ ...m, meta: jsonParse(m.meta_json, {}) }));
  for (const message of messages) {
    message.attachments = db.all('SELECT ma.*, d.title, d.status AS document_status, d.confidentiality FROM message_attachments ma LEFT JOIN documents d ON d.id = ma.document_id WHERE ma.message_id = ?', message.id);
  }
  const approvals = db.all("SELECT * FROM approvals WHERE entity_type = 'conversation' AND entity_id = ? ORDER BY created_at DESC", conversationId)
    .map((a) => ({ ...a, payload: jsonParse(a.payload_json, {}) }));
  if (markRead) db.run("UPDATE messages SET read_status = 'read' WHERE conversation_id = ? AND direction = 'inbound' AND read_status IS NULL", conversationId);
  return { ...conversation, company, contact, messages, approvals };
}

export function updateConversation(db, conversationId, patch, actor = null) {
  const conversation = db.get('SELECT * FROM conversations WHERE id = ?', conversationId);
  if (!conversation) throw errors.notFound('Conversation not found');
  const data = {};
  if (patch.status !== undefined) data.status = enumValue(patch.status, ['open', 'pending', 'closed', 'snoozed'], { name: 'Conversation status' });
  if (patch.assignedTo !== undefined) data.assigned_to = patch.assignedTo || null;
  if (patch.aiEnabled !== undefined) data.ai_enabled = patch.aiEnabled ? 1 : 0;
  if (patch.language !== undefined) data.language = optionalStr(patch.language, { max: 20 });
  if (!Object.keys(data).length) return conversation;
  data.updated_at = now();
  db.update('conversations', conversationId, data);
  activity(db, {
    entityType: 'conversation', entityId: conversationId, companyId: conversation.company_id, contactId: conversation.contact_id,
    type: 'conversation.updated', actorType: actor ? 'user' : 'system', actorId: actor?.id || null,
    summary: `Conversation updated: ${Object.keys(data).filter((k) => k !== 'updated_at').join(', ')}`,
  });
  return db.get('SELECT * FROM conversations WHERE id = ?', conversationId);
}

export function addConversationTask(db, conversationId, { title, detail, assignedTo = null, dueAt = null }) {
  const conversation = db.get('SELECT * FROM conversations WHERE id = ?', conversationId);
  if (!conversation) throw errors.notFound('Conversation not found');
  return createTask(db, {
    type: 'conversation_followup', title, detail, companyId: conversation.company_id, contactId: conversation.contact_id,
    assignedTo, dueAt, priority: 60,
  });
}
