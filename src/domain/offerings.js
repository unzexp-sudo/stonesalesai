import { id, now, json, jsonParse } from '../util/ids.js';
import { errors, str, optionalStr, enumValue } from '../util/validate.js';
import { audit } from '../db/index.js';

const FIT_VALUES = ['strong', 'possible', 'unknown', 'none'];

export function listOfferings(db, { includeArchived = false } = {}) {
  return db.all(
    `SELECT * FROM offerings ${includeArchived ? '' : "WHERE status = 'active'"} ORDER BY priority DESC, name`,
  ).map((row) => ({ ...row, keywords: jsonParse(row.keywords_json, []) }));
}

export function getOffering(db, offeringId) {
  const row = db.get('SELECT * FROM offerings WHERE id = ? OR key = ?', offeringId, offeringId);
  if (!row) throw errors.notFound('Offering not found');
  return { ...row, keywords: jsonParse(row.keywords_json, []) };
}

export function createOffering(db, input, actor = null) {
  const key = String(input.key || input.name || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 80);
  if (!key) throw errors.badRequest('An offering key or name is required');
  if (db.get('SELECT id FROM offerings WHERE key = ?', key)) throw errors.conflict('An offering with that key already exists');
  const offeringId = id('off');
  const ts = now();
  db.insert('offerings', {
    id: offeringId, key, name: str(input.name, { name: 'Offering name', max: 200 }),
    description: optionalStr(input.description, { max: 3000 }),
    keywords_json: json(Array.isArray(input.keywords) ? input.keywords.map((k) => String(k).toLowerCase().trim()).filter(Boolean).slice(0, 60) : []),
    pitch_angle: optionalStr(input.pitchAngle, { max: 2000 }), priority: Math.min(100, Math.max(0, Number(input.priority) || 50)),
    status: 'active', created_at: ts, updated_at: ts,
  });
  audit(db, { actorType: 'user', actorId: actor?.id, actorName: actor?.name, action: 'offering.create', entityType: 'offering', entityId: offeringId, after: { key, name: input.name } });
  return getOffering(db, offeringId);
}

export function updateOffering(db, offeringId, patch, actor = null) {
  const offering = getOffering(db, offeringId);
  const data = {};
  if (patch.name !== undefined) data.name = str(patch.name, { name: 'Offering name', max: 200 });
  if (patch.description !== undefined) data.description = optionalStr(patch.description, { max: 3000 });
  if (patch.keywords !== undefined) data.keywords_json = json(Array.isArray(patch.keywords) ? patch.keywords.map((k) => String(k).toLowerCase().trim()).filter(Boolean).slice(0, 60) : []);
  if (patch.pitchAngle !== undefined) data.pitch_angle = optionalStr(patch.pitchAngle, { max: 2000 });
  if (patch.priority !== undefined) data.priority = Math.min(100, Math.max(0, Number(patch.priority) || 0));
  if (patch.status !== undefined) data.status = enumValue(patch.status, ['active', 'archived'], { name: 'Offering status' });
  if (!Object.keys(data).length) return offering;
  data.updated_at = now();
  db.update('offerings', offering.id, data);
  audit(db, { actorType: 'user', actorId: actor?.id, actorName: actor?.name, action: 'offering.update', entityType: 'offering', entityId: offering.id, before: offering, after: data });
  return getOffering(db, offering.id);
}

function normalizeText(value) {
  return String(value || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
}

function keywordMatches(text, keyword) {
  const needle = normalizeText(keyword).trim();
  if (!needle) return false;
  if (/\s/.test(needle)) return text.includes(needle);
  return new RegExp(`(?:^|[^a-z0-9])${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^a-z0-9])`, 'i').test(text);
}

export function evaluateOfferingFit(db, companyId, { persist = true, agent = 'buyer_qualification' } = {}) {
  const company = db.get('SELECT * FROM companies WHERE id = ? AND deleted_at IS NULL', companyId);
  if (!company) throw errors.notFound('Company not found');
  const offerings = listOfferings(db);
  if (!offerings.length) {
    return { companyId, configured: false, fitLevel: 'unknown', matched: [], strong: [], possible: [], unknown: [], score: 0, message: 'No target offerings are configured.' };
  }
  const evidence = db.all('SELECT claim_type, claim, classification, confidence, source_id FROM evidence WHERE company_id = ? AND classification != \'unknown\' ORDER BY created_at DESC LIMIT 100', companyId);
  const products = db.all("SELECT id, name, category, description FROM products WHERE status = 'approved'");
  const text = normalizeText([
    company.name, company.trading_name, company.description, company.category, company.business_type,
    ...evidence.map((e) => e.claim),
  ].filter(Boolean).join(' \n '));
  const productText = normalizeText(products.map((p) => `${p.name} ${p.category || ''} ${p.description || ''}`).join(' \n '));
  const results = [];
  for (const offering of offerings) {
    const keywords = Array.isArray(offering.keywords) ? offering.keywords : [];
    const matchedKeywords = keywords.filter((keyword) => keyword && keywordMatches(text, keyword));
    const productMatches = products.filter((product) => {
      const haystack = normalizeText(`${product.name} ${product.category || ''} ${product.description || ''}`);
      return keywords.some((keyword) => keyword && keywordMatches(haystack, keyword));
    });
    let fit = 'unknown';
    let confidence = 0.1;
    if (matchedKeywords.length >= 2 || (matchedKeywords.length >= 1 && productMatches.length)) {
      fit = 'strong';
      confidence = 0.8;
    } else if (matchedKeywords.length === 1) {
      fit = 'possible';
      confidence = 0.5;
    }
    const reasons = [];
    if (matchedKeywords.length) reasons.push(`Public/company evidence contains target terms: ${matchedKeywords.slice(0, 6).join(', ')}.`);
    if (productMatches.length) reasons.push(`Approved catalogue products relevant to this offering exist (${productMatches.slice(0, 3).map((p) => p.name).join(', ')}).`);
    if (!reasons.length) reasons.push('No company-specific evidence for this offering has been established. This is unknown, not a negative finding.');
    if (fit === 'unknown' && productMatches.length) {
      fit = 'possible';
      confidence = 0.4;
      reasons.push('The owner has relevant approved products, but company-level demand is unconfirmed.');
    }
    results.push({
      offering, fit, confidence,
      evidence: { matchedKeywords, productIds: productMatches.map((p) => p.id), reasons, evidenceCount: evidence.length, source: 'company record and evidence ledger' },
    });
  }
  const strong = results.filter((r) => r.fit === 'strong');
  const possible = results.filter((r) => r.fit === 'possible');
  const matched = [...strong, ...possible];
  const unknown = results.filter((r) => r.fit === 'unknown');
  const fitLevel = matched.length === 0 ? 'unknown' : matched.length > 1 ? 'multi' : 'single';
  const score = strong.length === offerings.length && offerings.length > 1 ? 1
    : strong.length >= 1 && matched.length === offerings.length ? 0.95
      : strong.length >= 1 ? 0.8
        : possible.length >= 1 ? 0.5 : 0;
  if (persist) {
    db.transaction(() => {
      for (const result of results) {
        const existing = db.get('SELECT id FROM company_offering_fit WHERE company_id = ? AND offering_id = ?', companyId, result.offering.id);
        if (existing) {
          db.run('UPDATE company_offering_fit SET fit = ?, confidence = ?, evidence_json = ?, evaluated_at = ? WHERE id = ?', result.fit, result.confidence, json(result.evidence), now(), existing.id);
        } else {
          db.insert('company_offering_fit', {
            id: id('cof'), company_id: companyId, offering_id: result.offering.id, fit: result.fit,
            confidence: result.confidence, evidence_json: json(result.evidence), evaluated_at: now(),
          });
        }
      }
    });
  }
  return {
    companyId, configured: true, fitLevel,
    matched: matched.map(serializeFit), strong: strong.map(serializeFit), possible: possible.map(serializeFit),
    unknown: unknown.map(serializeFit), all: results.map(serializeFit), score,
    summary: buildSummary(fitLevel, matched, offerings.length),
    message: 'Fit is inferred from company-specific public evidence and approved catalogue records. Unknown means evidence has not been established.',
  };
}

function serializeFit(result) {
  return {
    offeringId: result.offering.id, key: result.offering.key, name: result.offering.name,
    fit: result.fit, confidence: result.confidence, evidence: result.evidence,
    pitchAngle: result.offering.pitch_angle || null,
  };
}

function buildSummary(fitLevel, matched, total) {
  if (!matched.length) return 'No target-offering fit established yet.';
  if (fitLevel === 'multi') return `Company activity matches ${matched.length} of ${total} target offerings (${matched.map((m) => m.offering?.name || m.name).join(', ')}). Use a multi-category pitch only for evidenced fit and probe the remainder.`;
  return `Company activity matches ${matched.map((m) => m.offering?.name || m.name).join(', ')} only. Focus the pitch on that category and explicitly probe for the other target categories instead of assuming them.`;
}

export function savedOfferingFit(db, companyId) {
  const offeringRows = db.all(
    `SELECT cof.*, o.key, o.name, o.pitch_angle, o.keywords_json FROM company_offering_fit cof
     JOIN offerings o ON o.id = cof.offering_id WHERE cof.company_id = ? ORDER BY o.priority DESC, o.name`, companyId,
  );
  if (!offeringRows.length) return { companyId, configured: listOfferings(db).length > 0, fitLevel: 'unknown', matched: [], all: [] };
  const all = offeringRows.map((row) => ({
    offeringId: row.offering_id, key: row.key, name: row.name, fit: row.fit, confidence: row.confidence,
    evidence: jsonParse(row.evidence_json, {}), pitchAngle: row.pitch_angle,
  }));
  const matched = all.filter((r) => ['strong', 'possible'].includes(r.fit));
  const strong = matched.filter((r) => r.fit === 'strong');
  const fitLevel = matched.length === 0 ? 'unknown' : matched.length > 1 ? 'multi' : 'single';
  const score = strong.length === all.length && all.length > 1 ? 1 : strong.length >= 1 && matched.length === all.length ? 0.95 : strong.length >= 1 ? 0.8 : matched.length ? 0.5 : 0;
  return { companyId, configured: true, fitLevel, matched, strong, possible: matched.filter((r) => r.fit === 'possible'), unknown: all.filter((r) => r.fit === 'unknown'), all, score, summary: buildSummary(fitLevel, matched, all.length) };
}

export function offeringFitForScoring(db, companyId) {
  return evaluateOfferingFit(db, companyId, { persist: false, agent: 'lead_scoring' });
}
