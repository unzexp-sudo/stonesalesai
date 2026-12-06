import { id, now, json, jsonParse, normalizeEmail, normalizePhone } from '../util/ids.js';
import { errors, str, optionalStr, email as emailValidator, url as urlValidator, enumValue } from '../util/validate.js';
import { audit, activity, emitEvent } from '../db/index.js';
import { findContactDuplicates, recordEvidence } from './companies.js';

const ROLE_TYPES = ['owner', 'procurement', 'management', 'sales', 'technical', 'other'];
const STATUSES = ['active', 'unsuitable', 'do_not_contact', 'bounced'];

export function createContact(db, input, actor = null, { allowDuplicate = false, agent = null } = {}) {
  const company = db.get('SELECT * FROM companies WHERE id = ? AND deleted_at IS NULL', input.companyId);
  if (!company) throw errors.notFound('Company not found');
  const name = str(input.name, { name: 'Contact name', max: 200 });
  const emailAddress = emailValidator(input.email, { required: false });
  const phone = normalizePhone(input.phone);
  const whatsapp = normalizePhone(input.whatsapp || input.phone);
  if (!emailAddress && !phone && !input.linkedinUrl && !input.instagram) {
    throw errors.badRequest('At least one contact route (email, phone, LinkedIn or Instagram) is required');
  }
  if ((input.classification || 'inferred') === 'confirmed' && !input.sourceUrl) throw errors.badRequest('Confirmed contact details require a source URL');
  const duplicates = findContactDuplicates(db, { companyId: company.id, name, emailAddress, phone });
  if (duplicates.length && !allowDuplicate) {
    throw errors.conflict('A possible duplicate contact already exists', { duplicates });
  }
  const contactId = id('con');
  const ts = now();
  db.insert('contacts', {
    id: contactId, company_id: company.id, name, position: optionalStr(input.position, { max: 200 }),
    department: optionalStr(input.department, { max: 100 }), role_type: enumValue(input.roleType || 'other', ROLE_TYPES, { name: 'Role type' }),
    email: emailAddress, phone, whatsapp, linkedin_url: optionalStr(input.linkedinUrl, { max: 2048 }),
    instagram: optionalStr(input.instagram, { max: 300 }), instagram_igsid: optionalStr(input.instagramIgsid, { max: 100 }), language: optionalStr(input.language, { max: 20 }),
    timezone: optionalStr(input.timezone, { max: 100 }), country_code: company.country_code,
    source_url: urlValidator(input.sourceUrl, { required: false }), classification: enumValue(input.classification || 'inferred', ['confirmed', 'inferred', 'unknown'], { name: 'Classification' }),
    confidence: Math.min(1, Math.max(0, Number(input.confidence) || 0.5)), status: 'active',
    is_primary: input.isPrimary ? 1 : 0, opt_out_at: null, last_contacted_at: null,
    created_by: actor?.id || null, created_at: ts, updated_at: ts,
  });
  if (input.isPrimary) {
    db.run('UPDATE contacts SET is_primary = 0 WHERE company_id = ? AND id != ?', company.id, contactId);
  }
  if (input.sourceUrl && input.evidenceClaim) {
    recordEvidence(db, {
      companyId: company.id, contactId, claimType: input.evidenceType || 'contact_role',
      claim: input.evidenceClaim, classification: input.classification || 'inferred', confidence: input.confidence || 0.5,
      sourceUrl: input.sourceUrl, sourceTitle: input.sourceTitle || null, agent,
    });
  }
  activity(db, {
    entityType: 'contact', entityId: contactId, companyId: company.id, contactId, type: 'contact.created',
    actorType: actor ? 'user' : 'agent', actorId: actor?.id || agent,
    summary: `Contact identified: ${name}${input.position ? ` (${input.position})` : ''}`,
    detail: { classification: input.classification || 'inferred' },
  });
  emitEvent(db, { type: 'contact.identified', aggregateType: 'contact', aggregateId: contactId, payload: { contactId, companyId: company.id } });
  return db.get('SELECT * FROM contacts WHERE id = ?', contactId);
}

export function updateContact(db, contactId, patch, actor = null) {
  const contact = db.get('SELECT * FROM contacts WHERE id = ?', contactId);
  if (!contact) throw errors.notFound('Contact not found');
  const data = {};
  const map = {
    name: 'name', position: 'position', department: 'department', roleType: 'role_type', email: 'email',
    phone: 'phone', whatsapp: 'whatsapp', linkedinUrl: 'linkedin_url', instagram: 'instagram',
    language: 'language', timezone: 'timezone', classification: 'classification', status: 'status', isPrimary: 'is_primary', instagramIgsid: 'instagram_igsid',
  };
  for (const [inputKey, column] of Object.entries(map)) {
    if (patch[inputKey] === undefined) continue;
    if (column === 'email') data.email = emailValidator(patch.email, { required: false });
    else if (column === 'phone') data.phone = normalizePhone(patch.phone);
    else if (column === 'whatsapp') data.whatsapp = normalizePhone(patch.whatsapp);
    else if (column === 'role_type') data.role_type = enumValue(patch.roleType, ROLE_TYPES, { name: 'Role type' });
    else if (column === 'status') data.status = enumValue(patch.status, STATUSES, { name: 'Status' });
    else if (column === 'classification') data.classification = enumValue(patch.classification, ['confirmed', 'inferred', 'unknown'], { name: 'Classification' });
    else if (column === 'is_primary') data.is_primary = patch.isPrimary ? 1 : 0;
    else data[column] = optionalStr(patch[inputKey], { max: 2048 });
  }
  if (data.status === 'do_not_contact') data.opt_out_at = now();
  if (!Object.keys(data).length) return contact;
  data.updated_at = now();
  db.update('contacts', contactId, data);
  if (data.is_primary) db.run('UPDATE contacts SET is_primary = 0 WHERE company_id = ? AND id != ?', contact.company_id, contactId);
  if (['do_not_contact', 'unsuitable', 'bounced'].includes(data.status)) stopContactOutreach(db, contactId, `contact_marked_${data.status}`);
  activity(db, {
    entityType: 'contact', entityId: contactId, companyId: contact.company_id, contactId,
    type: 'contact.updated', actorType: actor ? 'user' : 'agent', actorId: actor?.id || null,
    summary: `Contact updated: ${Object.keys(data).filter((k) => k !== 'updated_at').join(', ')}`,
  });
  audit(db, { actorType: 'user', actorId: actor?.id, actorName: actor?.name, action: 'contact.update', entityType: 'contact', entityId: contactId, before: contact, after: data });
  return db.get('SELECT * FROM contacts WHERE id = ?', contactId);
}

export function recordConsent(db, contactId, { channel, status, basis, source, evidence, expiresAt = null, actor = null }) {
  const contact = db.get('SELECT * FROM contacts WHERE id = ?', contactId);
  if (!contact) throw errors.notFound('Contact not found');
  enumValue(status, ['granted', 'withdrawn', 'unknown'], { name: 'Consent status' });
  const consentId = id('cns');
  db.insert('consent_records', {
    id: consentId, contact_id: contactId, channel: str(channel, { name: 'Channel', max: 30 }), status,
    basis: optionalStr(basis, { max: 100 }), source: optionalStr(source, { max: 100 }),
    evidence: optionalStr(evidence, { max: 2000 }), captured_at: now(), expires_at: expiresAt,
    created_by: actor?.id || null, created_at: now(),
  });
  if (status === 'withdrawn') {
    stopContactOutreach(db, contactId, 'consent_withdrawn');
    db.run('UPDATE contacts SET opt_out_at = COALESCE(opt_out_at, ?) WHERE id = ?', now(), contactId);
    addSuppression(db, {
      scope: 'contact', value: contactId, reason: `consent_withdrawn:${channel}`,
      source: 'consent_record', createdBy: actor?.id || null,
    });
    emitEvent(db, { type: 'contact.opted_out', aggregateType: 'contact', aggregateId: contactId, payload: { contactId, channel, reason: 'consent_withdrawn' } });
  }
  activity(db, {
    entityType: 'contact', entityId: contactId, companyId: contact.company_id, contactId,
    type: 'consent.recorded', actorType: actor ? 'user' : 'system', actorId: actor?.id || null,
    summary: `Consent ${status} recorded for ${channel}`,
    detail: { basis, source },
  });
  return db.get('SELECT * FROM consent_records WHERE id = ?', consentId);
}

export function addSuppression(db, { scope, value, reason, source = 'manual', createdBy = null, expiresAt = null }) {
  const suppressionId = id('sup');
  db.insert('suppressions', {
    id: suppressionId, scope, value: String(value).trim().toLowerCase(), reason: String(reason).slice(0, 500),
    source, active: 1, created_by: createdBy, created_at: now(), expires_at: expiresAt,
  });
  return suppressionId;
}

export function isSuppressed(db, contact) {
  if (!contact) return null;
  const company = db.get('SELECT domain, id FROM companies WHERE id = ?', contact.company_id);
  const values = [
    ['contact', contact.id],
    ['company', contact.company_id],
    ['email', normalizeEmail(contact.email)],
    ['phone', normalizePhone(contact.phone)],
    ['phone', normalizePhone(contact.whatsapp)],
    ['domain', company?.domain],
  ].filter(([, v]) => v);
  for (const [scope, value] of values) {
    const row = db.get(
      `SELECT * FROM suppressions WHERE scope = ? AND value = ? AND active = 1
       AND (expires_at IS NULL OR expires_at > ?) LIMIT 1`,
      scope, String(value).toLowerCase(), now(),
    );
    if (row) return row;
  }
  return null;
}

export function optOutContact(db, contactId, { channel = 'all', reason = 'recipient_opt_out', source = 'inbound', actor = null } = {}) {
  const contact = db.get('SELECT * FROM contacts WHERE id = ?', contactId);
  if (!contact) throw errors.notFound('Contact not found');
  db.transaction(() => {
    db.run('UPDATE contacts SET status = \'do_not_contact\', opt_out_at = ?, updated_at = ? WHERE id = ?', now(), now(), contactId);
    stopContactOutreach(db, contactId, 'opt_out');
    addSuppression(db, {
      scope: 'contact', value: contactId, reason: `opt_out:${reason}`, source, createdBy: actor?.id || null,
    });
    if (contact.email) addSuppression(db, { scope: 'email', value: normalizeEmail(contact.email), reason: `opt_out:${reason}`, source, createdBy: actor?.id || null });
    if (contact.phone) addSuppression(db, { scope: 'phone', value: normalizePhone(contact.phone), reason: `opt_out:${reason}`, source, createdBy: actor?.id || null });
    activity(db, {
      entityType: 'contact', entityId: contactId, companyId: contact.company_id, contactId,
      type: 'contact.opted_out', actorType: actor ? 'user' : 'system', actorId: actor?.id || null,
      summary: `Contact opted out (${channel})`, detail: { reason, source },
    });
    emitEvent(db, { type: 'contact.opted_out', aggregateType: 'contact', aggregateId: contactId, payload: { contactId, companyId: contact.company_id, channel, reason } });
  });
  return db.get('SELECT * FROM contacts WHERE id = ?', contactId);
}

export function stopContactOutreach(db, contactId, reason) {
  db.run(
    `UPDATE outreach SET status = 'cancelled', last_error = ?, updated_at = ?
     WHERE contact_id = ? AND status IN ('draft','pending_approval','queued','scheduled')`,
    reason, now(), contactId,
  );
}

export function listContacts(db, query = {}) {
  const where = ['1=1'];
  const params = [];
  if (query.companyId) { where.push('c.company_id = ?'); params.push(query.companyId); }
  if (query.status) { where.push('c.status = ?'); params.push(query.status); }
  if (query.q) {
    where.push('(c.name LIKE ? OR c.email LIKE ? OR c.position LIKE ? OR co.name LIKE ?)');
    const like = `%${String(query.q).slice(0, 100)}%`;
    params.push(like, like, like, like);
  }
  const limit = Math.min(200, Math.max(1, Number(query.limit) || 25));
  const offset = (Math.max(1, Number(query.page) || 1) - 1) * limit;
  const total = db.get(`SELECT COUNT(*) AS c FROM contacts c JOIN companies co ON co.id = c.company_id WHERE ${where.join(' AND ')}`, ...params).c;
  const rows = db.all(
    `SELECT c.*, co.name AS company_name, co.country_code FROM contacts c JOIN companies co ON co.id = c.company_id
     WHERE ${where.join(' AND ')} ORDER BY c.created_at DESC LIMIT ? OFFSET ?`,
    ...params, limit, offset,
  );
  return { data: rows, total, limit, page: Math.max(1, Number(query.page) || 1) };
}
