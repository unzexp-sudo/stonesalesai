import { id, now, json, jsonParse, normalizeDomain, normalizeEmail, normalizePhone, uniqueBy, clamp, round } from '../util/ids.js';
import { errors, str, optionalStr, url, email, enumValue } from '../util/validate.js';
import { audit, activity, emitEvent } from '../db/index.js';
import { savedOfferingFit, listOfferings } from './offerings.js';

const LEGAL_SUFFIXES = [
  'pt', 'cv', 'tb', 'ud', 'pd', 'persero', 'co', 'ltd', 'limited', 'pte', 'sdn', 'bhd',
  'inc', 'incorporated', 'corp', 'corporation', 'company', 'jsc', 'plc', 'llc', 'llp',
  'gmbh', 'sa', 'sas', 'srl', 'bv', 'nv', 'ag', 'oy', 'ab', 'as', 'aps', 'kk', 'gk',
];

export function normalizeCompanyName(name) {
  return String(name || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((token) => !LEGAL_SUFFIXES.includes(token))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function nameSimilarity(a, b) {
  const na = normalizeCompanyName(a);
  const nb = normalizeCompanyName(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const ta = new Set(na.split(' '));
  const tb = new Set(nb.split(' '));
  const intersection = [...ta].filter((t) => tb.has(t)).length;
  const union = new Set([...ta, ...tb]).size;
  const jaccard = union ? intersection / union : 0;
  const lev = 1 - levenshtein(na, nb) / Math.max(na.length, nb.length);
  return round(Math.max(jaccard, lev), 3);
}

function levenshtein(a, b) {
  if (a === b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let last = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const temp = prev[j];
      prev[j] = Math.min(
        prev[j] + 1,
        prev[j - 1] + 1,
        last + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      last = temp;
    }
  }
  return prev[b.length];
}

export function findCompanyDuplicates(db, { name, countryCode, domain, website, excludeId = null, googlePlaceId = null }) {
  if (googlePlaceId) {
    const byPlace = db.get('SELECT id, name, country_code, domain, website, verification_status, lead_score, status, created_at FROM companies WHERE google_place_id = ? AND deleted_at IS NULL', googlePlaceId);
    if (byPlace && byPlace.id !== excludeId) return [{ ...byPlace, matchScore: 1, reasons: ['same_google_place_id'], nameSimilarity: 1 }];
  }
  const normalized = normalizeCompanyName(name);
  const normalizedDomain = normalizeDomain(domain || website);
  const candidates = db.all(
    `SELECT id, name, country_code, domain, website, verification_status, lead_score, status, created_at
     FROM companies WHERE deleted_at IS NULL ${excludeId ? 'AND id != ?' : ''}`,
    ...(excludeId ? [excludeId] : []),
  );
  const matches = [];
  for (const candidate of candidates) {
    const reasons = [];
    let score = 0;
    if (normalizedDomain && candidate.domain === normalizedDomain) {
      score = Math.max(score, 0.98);
      reasons.push('same_domain');
    }
    const sim = nameSimilarity(name, candidate.name);
    if (sim >= 0.99 && candidate.country_code === countryCode) {
      score = Math.max(score, 0.96);
      reasons.push('exact_normalized_name_same_country');
    } else if (sim >= 0.9 && candidate.country_code === countryCode) {
      score = Math.max(score, 0.84);
      reasons.push('very_similar_name_same_country');
    } else if (sim >= 0.94) {
      score = Math.max(score, 0.62);
      reasons.push('very_similar_name');
    }
    if (score >= 0.6) matches.push({ ...candidate, matchScore: round(score, 3), reasons, nameSimilarity: sim });
  }
  return matches.sort((a, b) => b.matchScore - a.matchScore).slice(0, 10);
}

export function findContactDuplicates(db, { companyId, name, emailAddress, phone, excludeId = null }) {
  const normalizedEmail = normalizeEmail(emailAddress);
  const normalizedPhone = normalizePhone(phone);
  const rows = db.all(
    `SELECT id, company_id, name, email, phone, position, status, created_at
     FROM contacts WHERE company_id = ? ${excludeId ? 'AND id != ?' : ''}`,
    companyId, ...(excludeId ? [excludeId] : []),
  );
  return rows.map((row) => {
    const reasons = [];
    let score = 0;
    if (normalizedEmail && row.email && normalizeEmail(row.email) === normalizedEmail) {
      score = 0.99; reasons.push('same_email');
    }
    if (normalizedPhone && row.phone && normalizePhone(row.phone) === normalizedPhone) {
      score = Math.max(score, 0.96); reasons.push('same_phone');
    }
    if (name && nameSimilarity(name, row.name) >= 0.98) {
      score = Math.max(score, 0.8); reasons.push('same_name_same_company');
    }
    return { ...row, matchScore: score, reasons };
  }).filter((row) => row.matchScore >= 0.7).sort((a, b) => b.matchScore - a.matchScore);
}

export function recomputeCompanyConfidence(db, companyId) {
  const evidence = db.all(
    'SELECT classification, confidence FROM evidence WHERE company_id = ? AND claim_type != \'note\'',
    companyId,
  );
  if (!evidence.length) {
    db.run('UPDATE companies SET evidence_confidence = 0, updated_at = ? WHERE id = ?', now(), companyId);
    return 0;
  }
  const weight = { confirmed: 1, inferred: 0.55, unknown: 0.15 };
  let numerator = 0;
  let denominator = 0;
  for (const item of evidence) {
    const w = weight[item.classification] ?? 0.3;
    numerator += clamp(Number(item.confidence) || 0, 0, 1) * w;
    denominator += 1;
  }
  const confidence = round(numerator / denominator, 3);
  db.run('UPDATE companies SET evidence_confidence = ?, updated_at = ? WHERE id = ?', confidence, now(), companyId);
  return confidence;
}

export function recordEvidence(db, {
  companyId, contactId = null, claimType, claim, classification = 'inferred', confidence = 0.5,
  sourceId = null, sourceUrl = null, sourceTitle = null, publisher = null, sourceType = 'web',
  reliability = 'medium', observedAt = null, agent = null, excerpt = null,
}) {
  if (!['confirmed', 'inferred', 'unknown'].includes(classification)) throw errors.badRequest('Invalid evidence classification');
  if (!claimType || !claim) throw errors.badRequest('Evidence requires claimType and claim');
  let resolvedSource = sourceId;
  if (!resolvedSource && sourceUrl) {
    if (!/^https?:\/\//i.test(String(sourceUrl))) throw errors.badRequest('Source URL must use http(s)');
    const existing = db.get('SELECT id FROM sources WHERE url = ? ORDER BY created_at DESC LIMIT 1', sourceUrl);
    if (existing) resolvedSource = existing.id;
    else {
      resolvedSource = id('src');
      db.insert('sources', {
        id: resolvedSource, url: sourceUrl, title: sourceTitle, publisher, source_type: sourceType,
        retrieved_at: observedAt || now(), content_hash: null, excerpt: excerpt ? String(excerpt).slice(0, 4000) : null,
        reliability, created_at: now(),
      });
    }
  }
  if (classification === 'confirmed' && !resolvedSource) {
    throw errors.badRequest('Confirmed evidence requires a credible source');
  }
  const evidenceId = id('evd');
  db.insert('evidence', {
    id: evidenceId, company_id: companyId, contact_id: contactId, entity_type: contactId ? 'contact' : 'company',
    entity_id: contactId || companyId, claim_type: claimType, claim: String(claim).slice(0, 4000),
    classification, confidence: clamp(Number(confidence) || 0, 0, 1), source_id: resolvedSource,
    observed_at: observedAt || now(), created_by_agent: agent, created_at: now(),
  });
  if (contactId) {
    db.run('INSERT OR IGNORE INTO contact_evidence (contact_id, evidence_id) VALUES (?, ?)', contactId, evidenceId);
  }
  recomputeCompanyConfidence(db, companyId);
  return db.get('SELECT * FROM evidence WHERE id = ?', evidenceId);
}

export function createCompany(db, input, actor = null, { allowDuplicate = false, emit = true } = {}) {
  const name = str(input.name, { name: 'Company name', max: 300 });
  const countryCode = str(input.countryCode || input.country_code, { name: 'Country', max: 2 }).toUpperCase();
  const market = db.get('SELECT * FROM markets WHERE code = ?', countryCode);
  if (!market) throw errors.badRequest('Unsupported country code. Add the market in Settings first.');
  const website = input.website ? url(input.website, { name: 'Website' }) : null;
  const domain = normalizeDomain(website || input.domain);
  const duplicates = findCompanyDuplicates(db, { name, countryCode, website, domain, googlePlaceId: input.googlePlaceId || null });
  if (duplicates.length && !allowDuplicate) {
    throw errors.conflict('A possible duplicate company already exists', { duplicates });
  }
  const ts = now();
  const companyId = id('cmp');
  db.insert('companies', {
    id: companyId, name, normalized_name: normalizeCompanyName(name), trading_name: optionalStr(input.tradingName, { name: 'Trading name', max: 300 }),
    country_code: countryCode, city: optionalStr(input.city, { name: 'City', max: 200 }), address: optionalStr(input.address, { name: 'Address', max: 1000 }),
    website, domain, category: optionalStr(input.category, { name: 'Category', max: 200 }),
    business_type: optionalStr(input.businessType, { name: 'Business type', max: 100 }),
    description: optionalStr(input.description, { name: 'Description', max: 5000 }),
    size_band: optionalStr(input.sizeBand, { name: 'Size band', max: 50 }),
    employees_estimate: input.employeesEstimate ? Number(input.employeesEstimate) : null,
    revenue_estimate_cents: input.revenueEstimateCents ? Number(input.revenueEstimateCents) : null,
    revenue_currency: optionalStr(input.revenueCurrency, { max: 3 }),
    verification_status: 'unverified', evidence_confidence: 0, qualification_status: 'unqualified',
    lead_score: 0, score_confidence: 0, score_breakdown_json: '{}', status: 'active',
    source_type: optionalStr(input.sourceType, { max: 50 }) || 'manual', source_url: input.sourceUrl ? url(input.sourceUrl, { required: false }) : null,
    phone: normalizePhone(input.phone), maps_url: input.mapsUrl ? url(input.mapsUrl, { required: false }) : null,
    rating: input.rating !== undefined && input.rating !== null ? Number(input.rating) : null,
    review_count: input.reviewCount !== undefined && input.reviewCount !== null ? Number(input.reviewCount) : null,
    google_place_id: optionalStr(input.googlePlaceId, { max: 200 }),
    assigned_to: input.assignedTo || null, tags_json: json(Array.isArray(input.tags) ? input.tags.slice(0, 20) : []),
    last_researched_at: null, next_research_at: null, created_by: actor?.id || null,
    created_at: ts, updated_at: ts, deleted_at: null,
  });
  activity(db, {
    entityType: 'company', entityId: companyId, companyId, type: 'company.discovered',
    actorType: actor ? 'user' : 'system', actorId: actor?.id || null,
    summary: `Company discovered: ${name}`,
    detail: { sourceType: input.sourceType || 'manual', sourceUrl: input.sourceUrl || null },
  });
  if (emit) {
    emitEvent(db, {
      type: 'company.discovered', aggregateType: 'company', aggregateId: companyId,
      payload: { companyId, countryCode, sourceType: input.sourceType || 'manual' },
    });
  }
  if (input.evidence && Array.isArray(input.evidence)) {
    for (const item of input.evidence.slice(0, 20)) {
      recordEvidence(db, { companyId, sourceUrl: item.sourceUrl, sourceType: item.sourceType || 'manual', reliability: item.reliability || 'medium', ...item });
    }
  }
  return db.get('SELECT * FROM companies WHERE id = ?', companyId);
}

export function updateCompany(db, companyId, patch, actor = null) {
  const company = db.get('SELECT * FROM companies WHERE id = ? AND deleted_at IS NULL', companyId);
  if (!company) throw errors.notFound('Company not found');
  const allowed = ['name', 'trading_name', 'city', 'address', 'website', 'category', 'business_type', 'description', 'size_band', 'employees_estimate', 'verification_status', 'qualification_status', 'status', 'assigned_to', 'tags_json', 'verification_notes', 'source_url', 'phone', 'maps_url', 'rating', 'review_count', 'google_place_id'];
  const data = {};
  for (const [key, value] of Object.entries(patch)) {
    if (!allowed.includes(key)) continue;
    data[key] = value;
  }
  if (patch.name) {
    data.name = str(patch.name, { name: 'Company name', max: 300 });
    data.normalized_name = normalizeCompanyName(data.name);
  }
  if (patch.website !== undefined) {
    data.website = patch.website ? url(patch.website, { name: 'Website' }) : null;
    data.domain = normalizeDomain(data.website);
  }
  if (patch.countryCode) {
    const code = String(patch.countryCode).toUpperCase();
    if (!db.get('SELECT code FROM markets WHERE code = ?', code)) throw errors.badRequest('Unsupported country');
    data.country_code = code;
  }
  if (patch.tags) data.tags_json = json(patch.tags.slice(0, 20));
  if (patch.phone !== undefined) data.phone = normalizePhone(patch.phone);
  if (patch.mapsUrl !== undefined) data.maps_url = patch.mapsUrl ? url(patch.mapsUrl, { required: false }) : null;
  if (patch.rating !== undefined) data.rating = patch.rating === null ? null : Number(patch.rating);
  if (patch.reviewCount !== undefined) data.review_count = patch.reviewCount === null ? null : Number(patch.reviewCount);
  if (patch.googlePlaceId !== undefined) data.google_place_id = patch.googlePlaceId || null;
  if (patch.tradingName !== undefined) data.trading_name = patch.tradingName;
  if (patch.businessType !== undefined) data.business_type = patch.businessType;
  if (patch.sizeBand !== undefined) data.size_band = patch.sizeBand;
  if (Object.keys(data).length === 0) return company;
  data.updated_at = now();
  db.update('companies', companyId, data);
  if (data.status && ['blocked', 'archived'].includes(data.status)) {
    db.run("UPDATE outreach SET status = 'cancelled', last_error = 'company_blocked', updated_at = ? WHERE company_id = ? AND status IN ('draft','pending_approval','queued','scheduled')", now(), companyId);
  }
  activity(db, {
    entityType: 'company', entityId: companyId, companyId, type: 'company.updated',
    actorType: actor ? 'user' : 'agent', actorId: actor?.id || null,
    summary: `Company updated: ${Object.keys(data).filter((k) => k !== 'updated_at').join(', ')}`,
    detail: { changed: Object.keys(data) },
  });
  audit(db, { actorType: actor ? 'user' : 'agent', actorId: actor?.id, actorName: actor?.name, action: 'company.update', entityType: 'company', entityId: companyId, before: company, after: data });
  return db.get('SELECT * FROM companies WHERE id = ?', companyId);
}

export function markVerified(db, companyId, { status, notes, actor = null, agent = 'company_verification' }) {
  const company = db.get('SELECT * FROM companies WHERE id = ?', companyId);
  if (!company) throw errors.notFound('Company not found');
  db.run('UPDATE companies SET verification_status = ?, verification_notes = ?, last_researched_at = ?, updated_at = ? WHERE id = ?', status, notes || null, now(), now(), companyId);
  activity(db, {
    entityType: 'company', entityId: companyId, companyId, type: `company.${status}`,
    actorType: actor ? 'user' : 'agent', actorId: actor?.id || agent,
    summary: `Verification status changed to ${status}`, detail: { notes },
  });
  emitEvent(db, { type: `company.${status}`, aggregateType: 'company', aggregateId: companyId, payload: { companyId, status } });
  return db.get('SELECT * FROM companies WHERE id = ?', companyId);
}

export function mergeCompanies(db, targetId, sourceId, actor) {
  if (targetId === sourceId) throw errors.badRequest('Cannot merge a company into itself');
  const target = db.get('SELECT * FROM companies WHERE id = ? AND deleted_at IS NULL', targetId);
  const source = db.get('SELECT * FROM companies WHERE id = ? AND deleted_at IS NULL', sourceId);
  if (!target || !source) throw errors.notFound('Company not found');
  db.transaction(() => {
    for (const table of ['contacts', 'evidence', 'research_runs', 'import_records', 'opportunities', 'conversations', 'outreach', 'quotations', 'tasks', 'sales_strategies', 'learning_outcomes', 'agent_escalations']) {
      db.run(`UPDATE ${table} SET company_id = ? WHERE company_id = ?`, targetId, sourceId);
    }
    db.run('UPDATE OR IGNORE campaign_companies SET company_id = ? WHERE company_id = ?', targetId, sourceId);
    db.run('UPDATE opportunities SET updated_at = ? WHERE company_id = ?', now(), targetId);
    db.run('UPDATE conversations SET updated_at = ? WHERE company_id = ?', now(), targetId);
    db.run('UPDATE activities SET company_id = ? WHERE company_id = ?', targetId, sourceId);
    db.run('UPDATE companies SET status = \'archived\', deleted_at = ?, updated_at = ? WHERE id = ?', now(), now(), sourceId);
    db.run('INSERT INTO company_aliases (id, company_id, alias, normalized_alias, source, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      id('als'), targetId, source.name, normalizeCompanyName(source.name), `merged:${sourceId}`, now());
    activity(db, {
      entityType: 'company', entityId: targetId, companyId: targetId, type: 'company.merged',
      actorType: 'user', actorId: actor?.id || null,
      summary: `Merged duplicate ${source.name} into ${target.name}`,
      detail: { sourceId, sourceName: source.name },
    });
    emitEvent(db, { type: 'company.merged', aggregateType: 'company', aggregateId: targetId, payload: { targetId, sourceId } });
  });
  audit(db, { actorType: 'user', actorId: actor?.id, actorName: actor?.name, action: 'company.merge', entityType: 'company', entityId: targetId, before: { sourceId }, after: { targetId } });
  return db.get('SELECT * FROM companies WHERE id = ?', targetId);
}

export function companyDetail(db, companyId) {
  const company = db.get('SELECT * FROM companies WHERE id = ? AND deleted_at IS NULL', companyId);
  if (!company) throw errors.notFound('Company not found');
  const evidence = db.all(
    `SELECT e.*, s.url AS source_url, s.title AS source_title, s.publisher AS source_publisher, s.source_type AS source_type, s.reliability AS source_reliability
     FROM evidence e LEFT JOIN sources s ON s.id = e.source_id
     WHERE e.company_id = ? ORDER BY e.created_at DESC`, companyId,
  );
  const contacts = db.all('SELECT * FROM contacts WHERE company_id = ? ORDER BY is_primary DESC, created_at', companyId);
  const imports = db.all(
    `SELECT i.*, s.url AS source_url, s.title AS source_title FROM import_records i LEFT JOIN sources s ON s.id = i.source_id
     WHERE i.company_id = ? ORDER BY COALESCE(i.import_date, i.created_at) DESC`, companyId,
  );
  const opportunities = db.all('SELECT * FROM opportunities WHERE company_id = ? ORDER BY updated_at DESC', companyId);
  const conversations = db.all('SELECT * FROM conversations WHERE company_id = ? ORDER BY last_message_at DESC', companyId);
  const activities = db.all('SELECT * FROM activities WHERE company_id = ? ORDER BY occurred_at DESC LIMIT 200', companyId);
  const scoreHistory = db.all('SELECT * FROM lead_scores WHERE company_id = ? ORDER BY created_at DESC LIMIT 20', companyId);
  const researchRuns = db.all('SELECT * FROM research_runs WHERE company_id = ? ORDER BY started_at DESC LIMIT 50', companyId);
  const offeringFit = savedOfferingFit(db, companyId);
  const offerings = listOfferings(db);
  const duplicates = findCompanyDuplicates(db, { name: company.name, countryCode: company.country_code, website: company.website, excludeId: company.id });
  return {
    ...company,
    tags: jsonParse(company.tags_json, []),
    score_breakdown: jsonParse(company.score_breakdown_json, {}),
    evidence,
    contacts,
    imports,
    opportunities,
    conversations,
    activities,
    score_history: scoreHistory,
    research_runs: researchRuns,
    offering_fit: offeringFit,
    available_offerings: offerings.map((o) => ({ id: o.id, key: o.key, name: o.name, keywords: o.keywords })),
    duplicates,
  };
}

export function listCompanies(db, query = {}) {
  const where = ['deleted_at IS NULL'];
  const params = [];
  if (query.country) { where.push('country_code = ?'); params.push(String(query.country).toUpperCase()); }
  if (query.status) { where.push('status = ?'); params.push(query.status); }
  if (query.verification) { where.push('verification_status = ?'); params.push(query.verification); }
  if (query.qualification) { where.push('qualification_status = ?'); params.push(query.qualification); }
  if (query.category) { where.push('category = ?'); params.push(query.category); }
  if (query.minScore) { where.push('lead_score >= ?'); params.push(Number(query.minScore)); }
  if (query.q) {
    where.push('(name LIKE ? OR trading_name LIKE ? OR domain LIKE ? OR description LIKE ? OR city LIKE ?)');
    const like = `%${String(query.q).slice(0, 100)}%`;
    params.push(like, like, like, like, like);
  }
  const limit = Math.min(200, Math.max(1, Number(query.limit) || 25));
  const page = Math.max(1, Number(query.page) || 1);
  const offset = (page - 1) * limit;
  const total = db.get(`SELECT COUNT(*) AS c FROM companies WHERE ${where.join(' AND ')}`, ...params).c;
  const rows = db.all(
    `SELECT companies.*, (SELECT COUNT(*) FROM company_offering_fit f WHERE f.company_id = companies.id AND f.fit IN ('strong','possible')) AS offering_fit_count,
       (SELECT COUNT(*) FROM offerings o WHERE o.status = 'active') AS offering_count
     FROM companies WHERE ${where.join(' AND ')} ORDER BY lead_score DESC, created_at DESC LIMIT ? OFFSET ?`,
    ...params, limit, offset,
  );
  return { data: rows.map((r) => ({ ...r, tags: jsonParse(r.tags_json, []), score_breakdown: jsonParse(r.score_breakdown_json, {}) })), page, limit, total };
}

export function contactDetail(db, contactId) {
  const contact = db.get('SELECT * FROM contacts WHERE id = ?', contactId);
  if (!contact) throw errors.notFound('Contact not found');
  const company = db.get('SELECT id, name, country_code, domain, status, lead_score FROM companies WHERE id = ?', contact.company_id);
  const evidence = db.all(
    `SELECT e.*, s.url AS source_url, s.title AS source_title FROM evidence e
     LEFT JOIN sources s ON s.id = e.source_id WHERE e.contact_id = ? ORDER BY e.created_at DESC`, contactId,
  );
  const consent = db.all('SELECT * FROM consent_records WHERE contact_id = ? ORDER BY captured_at DESC', contactId);
  const conversations = db.all('SELECT * FROM conversations WHERE contact_id = ? ORDER BY last_message_at DESC', contactId);
  const outreach = db.all('SELECT * FROM outreach WHERE contact_id = ? ORDER BY created_at DESC', contactId);
  return { ...contact, company, evidence, consent, conversations, outreach };
}
