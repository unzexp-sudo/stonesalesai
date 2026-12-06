import { id, now, json, jsonParse, clamp, round, normalizeEmail, normalizePhone } from '../util/ids.js';
import { errors } from '../util/validate.js';
import { audit, activity, emitEvent } from '../db/index.js';
import { offeringFitForScoring, savedOfferingFit, listOfferings } from './offerings.js';

const DEFAULT_WEIGHTS = {
  purchasing_activity: 20,
  sourcing_behaviour: 15,
  catalogue_relevance: 15,
  purchasing_capacity: 15,
  commercial_relevance: 10,
  scale_credibility: 10,
  decision_maker: 10,
  contact_quality: 5,
};

const CLASS_WEIGHT = { confirmed: 1, inferred: 0.55, unknown: 0 };

const COMMERCIAL_TERMS = [
  'importer', 'import', 'distributor', 'distribution', 'wholesaler', 'wholesale', 'trading', 'trader',
  'retailer', 'retail', 'processor', 'contractor', 'developer', 'stockist', 'supplier', 'buyer',
];

const PROCUREMENT_ROLES = ['procurement', 'owner', 'management'];
const ROLE_TERMS = ['purchase', 'procurement', 'buyer', 'sourcing', 'owner', 'founder', 'director', 'manager', 'ceo', 'md', 'president', 'head'];

function approvedProducts(db) {
  return db.all("SELECT * FROM products WHERE status = 'approved'");
}

function productKeywords(products) {
  const words = new Set();
  for (const product of products) {
    for (const value of [product.name, product.category, product.description]) {
      for (const token of String(value || '').toLowerCase().split(/[^a-z0-9]+/)) {
        if (token.length >= 4) words.add(token);
      }
    }
    const specs = jsonParse(product.specs_json, {});
    for (const key of ['keywords', 'applications', 'hs_codes', 'hsCodes', 'materials']) {
      const value = specs[key];
      if (Array.isArray(value)) value.forEach((v) => String(v).toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 2).forEach((t) => words.add(t)));
    }
  }
  return words;
}

function productHsCodes(products) {
  const codes = new Set();
  for (const product of products) {
    const specs = jsonParse(product.specs_json, {});
    const values = [specs.hs_code, specs.hsCode, ...(Array.isArray(specs.hs_codes) ? specs.hs_codes : []), ...(Array.isArray(specs.hsCodes) ? specs.hsCodes : [])];
    values.filter(Boolean).forEach((v) => codes.add(String(v).replace(/[^0-9]/g, '')));
  }
  return codes;
}

function textMatch(text, keywords) {
  if (!text || !keywords.size) return { matched: [], score: 0 };
  const normalized = String(text).toLowerCase();
  const matched = [...keywords].filter((keyword) => keyword.length >= 4 && normalized.includes(keyword)).slice(0, 15);
  return { matched, score: clamp(matched.length / 3, 0, 1) };
}

function hsMatch(hsCode, productCodes) {
  if (!hsCode || !productCodes.size) return false;
  const normalized = String(hsCode).replace(/[^0-9]/g, '');
  return [...productCodes].some((code) => code && (normalized.startsWith(code) || code.startsWith(normalized)));
}

export function getWeights(db) {
  const rows = db.all('SELECT key, label, max_points FROM scoring_weights ORDER BY rowid');
  const weights = {};
  for (const row of rows) weights[row.key] = { label: row.label, points: Number(row.max_points) };
  for (const [key, points] of Object.entries(DEFAULT_WEIGHTS)) {
    if (!weights[key]) weights[key] = { label: key, points };
  }
  return weights;
}

export function updateWeights(db, updates, actor) {
  const allowed = new Set(Object.keys(DEFAULT_WEIGHTS));
  const clean = {};
  for (const [key, points] of Object.entries(updates)) {
    if (!allowed.has(key)) throw errors.badRequest(`Unknown scoring criterion: ${key}`);
    const n = Number(points);
    if (!Number.isInteger(n) || n < 0 || n > 100) throw errors.badRequest('Weights must be integers from 0 to 100');
    clean[key] = n;
  }
  const total = Object.keys(DEFAULT_WEIGHTS).map((key) => clean[key] ?? getWeights(db)[key].points).reduce((a, b) => a + b, 0);
  if (total !== 100) throw errors.badRequest(`Scoring weights must total exactly 100 points (currently ${total})`);
  const before = getWeights(db);
  db.transaction(() => {
    for (const [key, points] of Object.entries(clean)) {
      db.run('UPDATE scoring_weights SET max_points = ?, updated_at = ? WHERE key = ?', points, now(), key);
    }
    audit(db, { actorType: 'user', actorId: actor?.id, actorName: actor?.name, action: 'scoring.weights.update', entityType: 'scoring_weights', entityId: 'default', before, after: clean });
  });
  return getWeights(db);
}

export function scoreCompany(db, companyId, { actor = null, persist = true, agent = 'lead_scoring' } = {}) {
  const company = db.get('SELECT * FROM companies WHERE id = ? AND deleted_at IS NULL', companyId);
  if (!company) throw errors.notFound('Company not found');
  const weights = getWeights(db);
  const products = approvedProducts(db);
  const keywords = productKeywords(products);
  const hsCodes = productHsCodes(products);
  const evidence = db.all('SELECT * FROM evidence WHERE company_id = ?', companyId);
  const imports = db.all('SELECT * FROM import_records WHERE company_id = ? AND scope = \'company\'', companyId);
  const contacts = db.all('SELECT * FROM contacts WHERE company_id = ?', companyId);
  const sources = db.get('SELECT COUNT(DISTINCT source_id) AS c FROM evidence WHERE company_id = ? AND source_id IS NOT NULL', companyId).c;
  const confirmedClaims = evidence.filter((e) => e.classification === 'confirmed').length;

  const result = {};
  const maxFor = (key) => weights[key]?.points ?? DEFAULT_WEIGHTS[key];
  const add = (key, fraction, reasons, evidenceIds = [], classification = 'unknown') => {
    const points = round(maxFor(key) * clamp(Number(fraction) || 0, 0, 1), 1);
    result[key] = { points, max: maxFor(key), reasons, evidenceIds, classification };
  };

  // 1. Purchasing activity — only company-specific evidence counts.
  if (!imports.length) {
    const purchaseEvidence = evidence.filter((e) => ['purchasing_activity', 'import_activity'].includes(e.claim_type) && e.classification !== 'unknown');
    if (!purchaseEvidence.length) {
      add('purchasing_activity', 0, ['No company-specific purchasing or import evidence on record.'], [], 'unknown');
    } else {
      const best = purchaseEvidence.reduce((a, b) => (CLASS_WEIGHT[a.classification] > CLASS_WEIGHT[b.classification] ? a : b));
      const fraction = (CLASS_WEIGHT[best.classification] || 0) * (best.confidence || 0.5);
      add('purchasing_activity', fraction, [best.claim], [best.id], best.classification);
    }
  } else {
    const relevant = imports.filter((record) => {
      if (!products.length) return false;
      return hsMatch(record.hs_code, hsCodes) || textMatch(record.product_description, keywords).score > 0;
    });
    const usable = relevant.length ? relevant : imports;
    const avgConfidence = usable.reduce((sum, r) => sum + (Number(r.confidence) || 0.5), 0) / usable.length;
    const relevanceFactor = products.length ? (relevant.length ? 1 : 0.35) : 0.2;
    add(
      'purchasing_activity',
      Math.min(1, avgConfidence * relevanceFactor + (usable.length > 1 ? 0.1 : 0)),
      [
        relevant.length
          ? `${relevant.length} company-specific import record(s) match approved catalogue products/HS codes.`
          : products.length
            ? `${imports.length} company-specific import record(s) found, but none match approved catalogue products/HS codes.`
            : 'Company-specific import records exist; catalogue relevance cannot be assessed until the product catalogue is approved.',
      ],
      usable.map((r) => r.id),
      'confirmed',
    );
  }

  // 2. Sourcing behaviour.
  const chinaImports = imports.filter((r) => /china|cn/i.test(r.origin_country || '') || /china/i.test(r.exporter_name || ''));
  const sourcingEvidence = evidence.filter((e) => e.claim_type === 'sourcing_behaviour' && e.classification !== 'unknown');
  if (chinaImports.length) {
    add('sourcing_behaviour', 0.9, [`${chinaImports.length} shipment record(s) show China origin or exporter.`], chinaImports.map((r) => r.id), 'confirmed');
  } else if (sourcingEvidence.length) {
    const best = sourcingEvidence[0];
    add('sourcing_behaviour', (CLASS_WEIGHT[best.classification] || 0) * (best.confidence || 0.5), [best.claim], [best.id], best.classification);
  } else {
    add('sourcing_behaviour', 0, ['No company-specific sourcing-behaviour evidence.'], [], 'unknown');
  }

  // 3. Relevance to configured target offerings and approved catalogue.
  const offeringFit = offeringFitForScoring(db, companyId);
  const text = [company.description, company.category, company.business_type, ...evidence.map((e) => e.claim)].join(' ').toLowerCase();
  const productMatch = products.length ? textMatch(text, keywords) : { matched: [], score: 0 };
  const supporting = evidence.filter((e) => (keywords.size && [...keywords].some((k) => e.claim.toLowerCase().includes(k))) || (e.claim && offeringFit.matched?.some((m) => m.name && e.claim.toLowerCase().includes(m.name.toLowerCase()))));
  if (offeringFit.configured) {
    const offeringScore = Number(offeringFit.score) || 0;
    const fraction = Math.max(offeringScore, productMatch.score);
    const reasons = [];
    if (offeringFit.matched?.length) reasons.push(offeringFit.summary);
    if (productMatch.matched.length) reasons.push(`Approved catalogue terms matched: ${productMatch.matched.join(', ')}.`);
    if (!reasons.length) reasons.push('No company-specific fit to the configured target offerings has been established.');
    add('catalogue_relevance', fraction, reasons, supporting.map((e) => e.id), fraction >= 0.5 ? 'inferred' : 'unknown');
  } else if (!products.length) {
    add('catalogue_relevance', 0, ['No target offerings or approved product catalogue are configured. Upload/configure the commercial scope before scoring relevance.'], [], 'unknown');
  } else if (productMatch.matched.length) {
    add('catalogue_relevance', productMatch.score, [`Matched approved catalogue terms: ${productMatch.matched.join(', ')}.`], supporting.map((e) => e.id), supporting.some((e) => e.classification === 'confirmed') ? 'confirmed' : 'inferred');
  } else {
    add('catalogue_relevance', 0, ['No verified match to approved catalogue terms.'], [], 'unknown');
  }

  // 4. Purchasing capacity.
  const capacityEvidence = evidence.filter((e) => ['purchasing_capacity', 'company_size'].includes(e.claim_type) && e.classification !== 'unknown');
  const valueRecords = imports.filter((r) => r.value_cents || r.quantity);
  if (valueRecords.length || capacityEvidence.length) {
    const reasons = [];
    let fraction = 0;
    if (valueRecords.length) {
      fraction = Math.min(0.9, 0.45 + valueRecords.length * 0.1);
      reasons.push(`${valueRecords.length} company-specific record(s) include declared value or quantity.`);
    }
    if (capacityEvidence.length) {
      fraction = Math.max(fraction, Math.min(0.8, 0.35 + capacityEvidence.length * 0.1));
      reasons.push(...capacityEvidence.slice(0, 2).map((e) => e.claim));
    }
    add('purchasing_capacity', fraction, reasons, [...valueRecords.map((r) => r.id), ...capacityEvidence.map((e) => e.id)], valueRecords.length ? 'confirmed' : capacityEvidence[0].classification);
  } else {
    add('purchasing_capacity', 0, ['No company-specific capacity indicators (values, volume, branches, projects or credible size evidence).'], [], 'unknown');
  }

  // 5. Commercial relevance.
  const companyTypeText = [company.business_type, company.category, company.description, ...evidence.map((e) => e.claim)].join(' ').toLowerCase();
  const commercialTerms = COMMERCIAL_TERMS.filter((term) => companyTypeText.includes(term));
  if (commercialTerms.length) {
    add('commercial_relevance', Math.min(1, 0.55 + commercialTerms.length * 0.1), [`Commercial-channel indicators: ${commercialTerms.slice(0, 6).join(', ')}.`], evidence.filter((e) => COMMERCIAL_TERMS.some((t) => e.claim.toLowerCase().includes(t))).map((e) => e.id), company.business_type ? 'confirmed' : 'inferred');
  } else if (company.business_type) {
    add('commercial_relevance', 0.25, [`Business type recorded as ${company.business_type}; commercial-channel fit unconfirmed.`], [], 'inferred');
  } else {
    add('commercial_relevance', 0, ['Business type and channel role are not established.'], [], 'unknown');
  }

  // 6. Scale and credibility.
  if (company.verification_status === 'verified') {
    const fraction = Math.min(1, 0.55 + confirmedClaims * 0.05 + sources * 0.05);
    add('scale_credibility', fraction, [`Company verified; ${confirmedClaims} confirmed claim(s) across ${sources} distinct source(s).`], evidence.filter((e) => e.classification === 'confirmed').map((e) => e.id), 'confirmed');
  } else if (company.verification_status === 'failed') {
    add('scale_credibility', 0, ['Company verification failed.'], [], 'unknown');
  } else {
    add('scale_credibility', company.evidence_confidence * 0.35, ['Company not yet verified; partial evidence confidence used.'], [], 'inferred');
  }

  // 7. Decision-maker identification.
  const decisionContacts = contacts.filter((c) => c.status === 'active' && (PROCUREMENT_ROLES.includes(c.role_type) || ROLE_TERMS.some((term) => `${c.position || ''} ${c.role_type}`.toLowerCase().includes(term))));
  if (decisionContacts.length) {
    const best = decisionContacts.sort((a, b) => (b.classification === 'confirmed') - (a.classification === 'confirmed') || b.confidence - a.confidence)[0];
    add('decision_maker', Math.min(1, 0.5 + CLASS_WEIGHT[best.classification] * 0.45), [`Decision-maker identified: ${best.name}${best.position ? ` — ${best.position}` : ''} (${best.classification}).`], [], best.classification);
  } else {
    add('decision_maker', 0, ['No commercially relevant decision-maker identified.'], [], 'unknown');
  }

  // 8. Contact quality.
  const usableContacts = contacts.filter((c) => c.status === 'active' && (normalizeEmail(c.email) || normalizePhone(c.phone) || c.linkedin_url));
  if (usableContacts.length) {
    const verified = usableContacts.filter((c) => c.classification === 'confirmed');
    const fraction = verified.length ? 1 : 0.55;
    add('contact_quality', fraction, [`${usableContacts.length} usable contact route(s); ${verified.length} confirmed.`], [], verified.length ? 'confirmed' : 'inferred');
  } else {
    add('contact_quality', 0, ['No usable contact route recorded.'], [], 'unknown');
  }

  const total = Math.round(Object.values(result).reduce((sum, item) => sum + item.points, 0));
  const evidenceConfidence = Number(company.evidence_confidence) || 0;
  const breakdown = {
    total,
    max: 100,
    criteria: result,
    weights: Object.fromEntries(Object.entries(weights).map(([k, v]) => [k, v.points])),
    evidenceConfidence,
    offeringFit: { configured: Boolean(offeringFit.configured), level: offeringFit.fitLevel, matched: (offeringFit.matched || []).map((m) => ({ key: m.key, name: m.name, fit: m.fit })), summary: offeringFit.summary },
    evaluatedAt: now(),
    version: '1.0',
  };
  if (persist) {
    db.transaction(() => {
      db.run('UPDATE companies SET lead_score = ?, score_confidence = ?, score_breakdown_json = ?, updated_at = ? WHERE id = ?', total, evidenceConfidence, json(breakdown), now(), companyId);
      db.insert('lead_scores', {
        id: id('scr'), company_id: companyId, total, breakdown_json: json(breakdown),
        evidence_confidence: evidenceConfidence, weights_version: '1.0', created_at: now(),
      });
      activity(db, {
        entityType: 'company', entityId: companyId, companyId, type: 'lead.scored',
        actorType: actor ? 'user' : 'agent', actorId: actor?.id || agent,
        summary: `Lead score recalculated: ${total}/100`,
        detail: { total, evidenceConfidence },
      });
      emitEvent(db, { type: 'lead.score_updated', aggregateType: 'company', aggregateId: companyId, payload: { companyId, score: total } });
    });
  }
  return breakdown;
}

export function priorityFor(score) {
  if (score >= 85) return 'A';
  if (score >= 70) return 'B';
  if (score >= 50) return 'C';
  return 'D';
}

export function qualifyCompany(db, companyId, { actor = null, agent = 'buyer_qualification' } = {}) {
  const company = db.get('SELECT * FROM companies WHERE id = ?', companyId);
  if (!company) throw errors.notFound('Company not found');
  const products = approvedProducts(db);
  const offerings = listOfferings(db);
  const fit = savedOfferingFit(db, companyId);
  if (!products.length && !offerings.length) {
    db.run("UPDATE companies SET qualification_status = 'qualifying', updated_at = ? WHERE id = ?", now(), companyId);
    return { status: 'qualifying', reason: 'approved_catalogue_or_target_scope_required', score: company.lead_score };
  }
  if (offerings.length && !fit.matched?.length) {
    db.run("UPDATE companies SET qualification_status = 'qualifying', updated_at = ? WHERE id = ?", now(), companyId);
    return { status: 'qualifying', reason: 'target_offering_fit_unknown', score: company.lead_score, offeringFit: fit.fitLevel };
  }
  if (company.verification_status !== 'verified') {
    db.run("UPDATE companies SET qualification_status = 'qualifying', updated_at = ? WHERE id = ?", now(), companyId);
    return { status: 'qualifying', reason: 'verification_required', score: company.lead_score };
  }
  const score = company.lead_score;
  if (score >= 50) {
    db.run("UPDATE companies SET qualification_status = 'qualified', updated_at = ? WHERE id = ?", now(), companyId);
    activity(db, {
      entityType: 'company', entityId: companyId, companyId, type: 'lead.qualified',
      actorType: actor ? 'user' : 'agent', actorId: actor?.id || agent,
      summary: `Qualified at ${score}/100`, detail: { score },
    });
    emitEvent(db, { type: 'lead.qualified', aggregateType: 'company', aggregateId: companyId, payload: { companyId, score } });
    return { status: 'qualified', score, offeringFit: fit.fitLevel, matchedOfferings: fit.matched?.map((m) => m.name) || [] };
  }
  db.run("UPDATE companies SET qualification_status = 'unqualified', updated_at = ? WHERE id = ?", now(), companyId);
  return { status: 'unqualified', score, reason: 'score_below_50' };
}

export function scorecard(db, companyId) {
  const company = db.get('SELECT id, name, lead_score, evidence_confidence, score_breakdown_json, score_confidence, verification_status, qualification_status FROM companies WHERE id = ?', companyId);
  if (!company) throw errors.notFound('Company not found');
  const breakdown = jsonParse(company.score_breakdown_json, {});
  return {
    ...company,
    priority: priorityFor(company.lead_score),
    breakdown,
    scoreConfidence: company.score_confidence,
    evidenceConfidenceSeparate: company.evidence_confidence,
    criteria: breakdown.criteria || {},
  };
}
