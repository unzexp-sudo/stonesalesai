import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { config, ensureDirs } from '../config.js';
import { id, now, json, jsonParse, normalizeDomain } from '../util/ids.js';
import { errors, str, optionalStr, enumValue } from '../util/validate.js';
import { audit, activity, emitEvent } from '../db/index.js';
import { extractTextFromBuffer, validateMagic } from '../ingest/extract.js';

export const DOC_TYPES = ['catalogue', 'price_list', 'company_info', 'technical', 'terms', 'other'];
export const CONFIDENTIALITY = ['public', 'internal', 'confidential', 'restricted'];

const CURRENCY_SYMBOLS = { '$': 'USD', '€': 'EUR', '£': 'GBP', '¥': 'CNY', '₹': 'INR' };
const PRICE_LINE_RE = /^(.{2,120}?)(?:[:=\-–]\s*)?(?:USD|EUR|GBP|CNY|RMB|IDR|VND|THB|MYR|SGD|PHP|KHR|INR|AUD|\$|€|£|¥|₹)\s*([0-9][0-9.,]*)/i;
const FACT_LINE_RE = /^([A-Za-z][A-Za-z0-9 /&()_\-.]{2,80})\s*[:=]\s*(.{1,200})$/;

function sha256Buffer(buffer) { return createHash('sha256').update(buffer).digest('hex'); }

export function storagePathFor(hash, ext) {
  ensureDirs();
  return path.join(config.uploadDir, `${hash}${ext}`);
}

export function uploadDocument(db, { title, filename, mime, data, docType = 'other', confidentiality = 'internal', supersedesId = null, uploadedBy = null, scan = null }) {
  if (!Buffer.isBuffer(data) || data.length === 0) throw errors.badRequest('File is empty');
  if (data.length > config.uploadMaxBytes) throw errors.badRequest(`File exceeds the ${Math.round(config.uploadMaxBytes / 1024 / 1024)} MB upload limit`);
  const ext = path.extname(filename).toLowerCase();
  if (!validateMagic(data, ext)) throw errors.badRequest('File signature does not match the file extension');
  const hash = sha256Buffer(data);
  const existing = db.get('SELECT * FROM documents WHERE sha256 = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1', hash);
  if (existing && !supersedesId) {
    return { duplicate: true, document: existing };
  }
  let version = 1;
  let supersedes = null;
  if (supersedesId) {
    supersedes = db.get('SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL', supersedesId);
    if (!supersedes) throw errors.notFound('Document to supersede not found');
    version = supersedes.version + 1;
  }
  enumValue(docType, DOC_TYPES, { name: 'Document type' });
  enumValue(confidentiality, CONFIDENTIALITY, { name: 'Confidentiality' });
  const docId = id('doc');
  const storagePath = storagePathFor(hash, ext);
  fs.writeFileSync(storagePath, data, { mode: 0o600 });
  const ts = now();
  db.transaction(() => {
    if (supersedes) {
      db.run('UPDATE documents SET is_current = 0, updated_at = ? WHERE id = ?', ts, supersedes.id);
    }
    db.insert('documents', {
      id: docId, title: str(title || filename, { name: 'Title', max: 300 }), filename: str(filename, { name: 'Filename', max: 255 }),
      mime: mime || 'application/octet-stream', size_bytes: data.length, sha256: hash, storage_path: storagePath,
      status: 'uploaded', version, supersedes_id: supersedes?.id || null, doc_type: docType,
      confidentiality, language: null, uploaded_by: uploadedBy, approved_by: null, approved_at: null,
      extracted_text: null, extraction_meta_json: '{}', extraction_confidence: 0, is_current: 1, notes: null,
      scan_status: scan?.status || null, scan_note: scan?.note || null,
      created_at: ts, updated_at: ts, deleted_at: null,
    });
    activity(db, {
      entityType: 'document', entityId: docId, type: 'document.uploaded',
      actorType: uploadedBy ? 'user' : 'system', actorId: uploadedBy,
      summary: `Document uploaded: ${title || filename}`,
      detail: { docType, confidentiality, size: data.length, version, sha256: hash },
    });
    emitEvent(db, { type: 'document.uploaded', aggregateType: 'document', aggregateId: docId, payload: { documentId: docId, docType } });
    audit(db, { actorType: 'user', actorId: uploadedBy, action: 'document.upload', entityType: 'document', entityId: docId, after: { title, filename, docType, confidentiality, sha256: hash } });
  });
  return { duplicate: false, document: db.get('SELECT * FROM documents WHERE id = ?', docId) };
}

export function chunkText(text, { maxChars = 1500, overlap = 180 } = {}) {
  const normalized = String(text || '').replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  if (!normalized) return [];
  const paragraphs = normalized.split(/\n\n+/);
  const chunks = [];
  let current = '';
  for (const paragraph of paragraphs) {
    if (paragraph.length > maxChars) {
      if (current) { chunks.push(current); current = ''; }
      for (let i = 0; i < paragraph.length; i += maxChars - overlap) {
        chunks.push(paragraph.slice(i, i + maxChars));
      }
      continue;
    }
    if ((current + '\n\n' + paragraph).length > maxChars && current) {
      chunks.push(current);
      current = current.slice(-overlap) + '\n\n' + paragraph;
    } else {
      current = current ? `${current}\n\n${paragraph}` : paragraph;
    }
  }
  if (current) chunks.push(current);
  return chunks.filter((c) => c.trim().length > 20).slice(0, 500);
}

function parseFacts(document, text) {
  const facts = [];
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const seen = new Set();
  for (const line of lines.slice(0, 4000)) {
    if (line.length > 300) continue;
    const priceMatch = PRICE_LINE_RE.exec(line);
    if (priceMatch) {
      const label = priceMatch[1].trim().replace(/[-–:]+$/, '').trim();
      if (label.length >= 2 && /\d/.test(priceMatch[2])) {
        const symbol = /(?:USD|EUR|GBP|CNY|RMB|IDR|VND|THB|MYR|SGD|PHP|KHR|INR|AUD|\$|€|£|¥|₹)/i.exec(line)?.[0];
        const currency = CURRENCY_SYMBOLS[symbol] || (symbol ? symbol.toUpperCase().replace('RMB', 'CNY') : null);
        const key = `price|${label.toLowerCase()}|${priceMatch[2]}`;
        if (!seen.has(key)) {
          seen.add(key);
          facts.push({ factType: 'price', label, value: priceMatch[2], currency, confidence: 0.5, excerpt: line });
        }
        continue;
      }
    }
    const factMatch = FACT_LINE_RE.exec(line);
    if (factMatch) {
      const label = factMatch[1].trim();
      const value = factMatch[2].trim();
      if (!/[A-Za-z]{2,}/.test(label) || !value) continue;
      const lower = label.toLowerCase();
      let factType = 'other';
      if (/price|harga|giá|ราคา|价格|单价| giá |usd|amount/.test(lower)) factType = 'price';
      else if (/moq|minimum order|min\.? order|起订/.test(lower)) factType = 'moq';
      else if (/lead time|delivery|交期|waktu pengiriman/.test(lower)) factType = 'lead_time';
      else if (/payment|incoterm|fob|cif|validity|warranty|term/.test(lower)) factType = 'term';
      else if (/spec|material|size|grade|thickness|dimension|density|weight|power/.test(lower)) factType = 'specification';
      if (factType === 'other') continue;
      const key = `${factType}|${lower}|${value.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      facts.push({ factType, label, value, currency: null, confidence: 0.45, excerpt: line });
    }
  }
  return facts.slice(0, 120);
}

function detectConflicts(db, documentId) {
  const doc = db.get('SELECT * FROM documents WHERE id = ?', documentId);
  if (!doc || !['price_list', 'catalogue', 'terms'].includes(doc.doc_type)) return 0;
  const newFacts = db.all('SELECT * FROM document_facts WHERE document_id = ? AND status = \'pending\'', documentId);
  const open = db.all(
    `SELECT f.*, d.title FROM document_facts f JOIN documents d ON d.id = f.document_id
     WHERE f.document_id != ? AND f.status = 'pending' AND d.is_current = 1 AND d.deleted_at IS NULL
       AND d.doc_type IN ('price_list','catalogue','terms') LIMIT 2000`,
    documentId,
  );
  let count = 0;
  for (const fact of newFacts) {
    for (const other of open) {
      if (fact.fact_type !== other.fact_type) continue;
      if (String(fact.label).toLowerCase().trim() !== String(other.label).toLowerCase().trim()) continue;
      const normalizeValue = (v) => String(v).toLowerCase().replace(/[,\s]/g, '');
      if (normalizeValue(fact.value) === normalizeValue(other.value)) continue;
      const existing = db.get(
        `SELECT id FROM document_conflicts WHERE status = 'open' AND field = ?
         AND ((document_a_id = ? AND document_b_id = ?) OR (document_a_id = ? AND document_b_id = ?))`,
        fact.fact_type, documentId, other.document_id, other.document_id, documentId,
      );
      if (existing) continue;
      db.insert('document_conflicts', {
        id: id('cnf'), field: fact.fact_type, document_a_id: documentId, document_b_id: other.document_id,
        values_json: json({
          label: fact.label,
          a: { documentId, title: doc.title, value: fact.value, currency: fact.currency, excerpt: fact.source_excerpt },
          b: { documentId: other.document_id, title: other.title, value: other.value, currency: other.currency, excerpt: other.source_excerpt },
        }),
        status: 'open', resolution: null, resolved_by: null, resolved_at: null, created_at: now(),
      });
      count += 1;
      if (count >= 50) return count;
    }
  }
  return count;
}

export function extractDocument(db, documentId) {
  const doc = db.get('SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL', documentId);
  if (!doc) throw errors.notFound('Document not found');
  db.run('UPDATE documents SET status = \'extracting\', updated_at = ? WHERE id = ?', now(), documentId);
  try {
    if (!fs.existsSync(doc.storage_path)) throw new Error('Stored file is missing');
    const buffer = fs.readFileSync(doc.storage_path);
    if (sha256Buffer(buffer) !== doc.sha256) throw new Error('Stored file failed integrity check');
    const result = extractTextFromBuffer(buffer, doc.mime, doc.filename);
    const text = String(result.text || '').replace(/\u0000/g, '').trim();
    const confidence = Math.max(0, Math.min(1, Number(result.confidence) || 0));
    const needsReview = confidence < 0.5 || Boolean(result.meta?.ocrRequired) || text.length < 40;
    const status = text ? (needsReview ? 'needs_review' : 'extracted') : 'needs_review';
    const meta = { ...result.meta, charCount: text.length, extractedAt: now(), extractor: 'stone-native-v1' };
    let chunks = 0;
    let conflicts = 0;
    db.transaction(() => {
      db.run(
        `UPDATE documents SET status = ?, extracted_text = ?, extraction_meta_json = ?, extraction_confidence = ?, updated_at = ? WHERE id = ?`,
        status, text.slice(0, 2_000_000), json(meta), confidence, now(), documentId,
      );
      db.run('DELETE FROM document_chunks WHERE document_id = ?', documentId);
      db.run('DELETE FROM document_fts WHERE document_id = ?', documentId);
      db.run('DELETE FROM document_facts WHERE document_id = ?', documentId);
      const parts = chunkText(text);
      for (const [index, content] of parts.entries()) {
        const chunkId = id('chk');
        const tokens = content.split(/\s+/).length;
        db.insert('document_chunks', {
          id: chunkId, document_id: documentId, ordinal: index, content, tokens,
          hash: createHash('sha256').update(content).digest('hex').slice(0, 16), metadata_json: '{}', created_at: now(),
        });
        db.run('INSERT INTO document_fts (document_id, chunk_id, title, content) VALUES (?, ?, ?, ?)', documentId, chunkId, doc.title, content);
        chunks += 1;
      }
      for (const fact of parseFacts(doc, text)) {
        db.insert('document_facts', {
          id: id('fct'), document_id: documentId, fact_type: fact.factType, label: fact.label,
          value: fact.value, unit: null, currency: fact.currency, confidence: fact.confidence,
          status: 'pending', source_excerpt: fact.excerpt, reviewed_by: null, reviewed_at: null, created_at: now(),
        });
      }
      conflicts = detectConflicts(db, documentId);
      if (status === 'needs_review') {
        db.insert('alerts', {
          id: id('alr'), severity: 'warning', type: 'document.needs_review',
          message: `Document "${doc.title}" requires review: ${result.meta?.ocrRequired ? 'OCR is not configured for scanned content.' : 'low extraction confidence.'}`,
          entity_type: 'document', entity_id: documentId, status: 'open',
          created_at: now(), acknowledged_by: null, acknowledged_at: null, resolved_at: null,
        });
      }
      activity(db, {
        entityType: 'document', entityId: documentId, type: 'document.extracted',
        actorType: 'agent', actorId: 'knowledge_ingestion',
        summary: `Document extraction ${status}: ${chunks} chunk(s), ${conflicts} conflict(s)`,
        detail: { confidence, chunks, conflicts, ocrRequired: Boolean(result.meta?.ocrRequired) },
      });
      emitEvent(db, { type: 'document.extracted', aggregateType: 'document', aggregateId: documentId, payload: { documentId, status, chunks, conflicts } });
    });
    return db.get('SELECT * FROM documents WHERE id = ?', documentId);
  } catch (error) {
    db.run('UPDATE documents SET status = \'failed\', extraction_meta_json = ?, updated_at = ? WHERE id = ?', json({ error: error.message, failedAt: now() }), now(), documentId);
    db.insert('alerts', {
      id: id('alr'), severity: 'warning', type: 'document.extraction_failed',
      message: `Document extraction failed for "${doc.title}": ${error.message}`.slice(0, 1000),
      entity_type: 'document', entity_id: documentId, status: 'open', created_at: now(),
    });
    throw error;
  }
}

export function approveDocument(db, documentId, { actor, force = false, notes = null }) {
  const doc = db.get('SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL', documentId);
  if (!doc) throw errors.notFound('Document not found');
  if (doc.status === 'failed' || doc.status === 'uploaded') throw errors.badRequest('Document must be extracted before approval');
  if (doc.extraction_confidence < 0.5 && !force) throw errors.badRequest('Low-confidence extraction requires an explicit force approval and review note');
  if (!doc.extracted_text && doc.doc_type !== 'other' && !force) throw errors.badRequest('No extracted content to approve. A forced approval requires an explicit human review note.');
  const ts = now();
  db.transaction(() => {
    db.run('UPDATE documents SET status = \'approved\', approved_by = ?, approved_at = ?, notes = ?, updated_at = ? WHERE id = ?', actor?.id || null, ts, notes, ts, documentId);
    if (doc.supersedes_id) {
      db.run("UPDATE products SET status = 'draft', updated_at = ? WHERE source_document_id = ? AND status = 'approved'", ts, doc.supersedes_id);
      db.insert('alerts', { id: id('alr'), severity: 'warning', type: 'products.need_reapproval', message: `A newer document version was approved. Products sourced from the superseded document were returned to draft for review.`, entity_type: 'document', entity_id: documentId, status: 'open', created_at: ts });
    }
    activity(db, {
      entityType: 'document', entityId: documentId, type: 'document.approved',
      actorType: 'user', actorId: actor?.id || null, summary: `Document approved: ${doc.title}`, detail: { force, notes },
    });
    audit(db, { actorType: 'user', actorId: actor?.id, actorName: actor?.name, action: 'document.approve', entityType: 'document', entityId: documentId, before: { status: doc.status }, after: { status: 'approved', force, notes } });
    emitEvent(db, { type: 'document.approved', aggregateType: 'document', aggregateId: documentId, payload: { documentId } });
  });
  return db.get('SELECT * FROM documents WHERE id = ?', documentId);
}

export function rejectDocument(db, documentId, { actor, reason }) {
  const doc = db.get('SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL', documentId);
  if (!doc) throw errors.notFound('Document not found');
  db.run('UPDATE documents SET status = \'rejected\', notes = ?, updated_at = ? WHERE id = ?', String(reason || '').slice(0, 2000), now(), documentId);
  activity(db, { entityType: 'document', entityId: documentId, type: 'document.rejected', actorType: 'user', actorId: actor?.id || null, summary: `Document rejected: ${doc.title}`, detail: { reason } });
  audit(db, { actorType: 'user', actorId: actor?.id, actorName: actor?.name, action: 'document.reject', entityType: 'document', entityId: documentId, before: { status: doc.status }, after: { status: 'rejected', reason } });
  return db.get('SELECT * FROM documents WHERE id = ?', documentId);
}

export function listDocuments(db, query = {}) {
  const where = ['deleted_at IS NULL'];
  const params = [];
  if (query.docType) { where.push('doc_type = ?'); params.push(query.docType); }
  if (query.status) { where.push('status = ?'); params.push(query.status); }
  if (query.current === 'true') where.push('is_current = 1');
  if (query.q) { where.push('(title LIKE ? OR filename LIKE ?)'); params.push(`%${query.q}%`, `%${query.q}%`); }
  return db.all(`SELECT * FROM documents WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT 300`, ...params);
}

export function documentDetail(db, documentId) {
  const doc = db.get('SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL', documentId);
  if (!doc) throw errors.notFound('Document not found');
  const facts = db.all('SELECT * FROM document_facts WHERE document_id = ? ORDER BY fact_type, label', documentId);
  const conflicts = db.all(
    'SELECT * FROM document_conflicts WHERE document_a_id = ? OR document_b_id = ? ORDER BY created_at DESC',
    documentId, documentId,
  );
  const versions = doc.supersedes_id
    ? db.all('SELECT id, version, title, status, created_at FROM documents WHERE id = ? OR supersedes_id = ? ORDER BY version', doc.supersedes_id, doc.supersedes_id)
    : db.all('SELECT id, version, title, status, created_at FROM documents WHERE id = ? OR supersedes_id = ? ORDER BY version', documentId, documentId);
  return { ...doc, facts, conflicts, versions, extraction_meta: jsonParse(doc.extraction_meta_json, {}) };
}

export function searchKnowledge(db, query, { limit = 8, approvedOnly = true, allowConfidential = false, docTypes = null } = {}) {
  const terms = String(query || '').toLowerCase().match(/[a-z0-9\u00c0-\uffff]{2,}/g) || [];
  const safeTerms = [...new Set(terms)].slice(0, 12);
  if (!safeTerms.length) return [];
  const ftsQuery = safeTerms.map((t) => `"${t.replaceAll('"', '')}"`).join(' OR ');
  const conditions = ['d.deleted_at IS NULL', 'd.is_current = 1'];
  const params = [ftsQuery];
  if (approvedOnly) conditions.push("d.status = 'approved'");
  if (!allowConfidential) conditions.push("d.confidentiality IN ('public','internal')");
  if (Array.isArray(docTypes) && docTypes.length) {
    conditions.push(`d.doc_type IN (${docTypes.map(() => '?').join(',')})`);
    params.push(...docTypes);
  }
  let rows = [];
  try {
    rows = db.all(
      `SELECT f.document_id, f.chunk_id, f.title, snippet(document_fts, 3, '<mark>', '</mark>', '…', 28) AS snippet,
              bm25(document_fts) AS rank, d.doc_type, d.confidentiality, d.status, d.version
       FROM document_fts f JOIN documents d ON d.id = f.document_id
       WHERE document_fts MATCH ? AND ${conditions.join(' AND ')}
       ORDER BY rank LIMIT ?`,
      ...params, Math.min(Number(limit) || 8, 30),
    );
  } catch {
    const fallbackConditions = ['d.deleted_at IS NULL', 'd.is_current = 1'];
    const fallbackParams = [];
    if (approvedOnly) fallbackConditions.push("d.status = 'approved'");
    if (!allowConfidential) fallbackConditions.push("d.confidentiality IN ('public','internal')");
    if (Array.isArray(docTypes) && docTypes.length) {
      fallbackConditions.push(`d.doc_type IN (${docTypes.map(() => '?').join(',')})`);
      fallbackParams.push(...docTypes);
    }
    rows = db.all(
      `SELECT c.document_id, c.id AS chunk_id, d.title, substr(c.content, 1, 500) AS snippet, 0 AS rank,
              d.doc_type, d.confidentiality, d.status, d.version
       FROM document_chunks c JOIN documents d ON d.id = c.document_id
       WHERE ${fallbackConditions.join(' AND ')} AND (${safeTerms.map(() => 'c.content LIKE ?').join(' OR ')})
       ORDER BY d.created_at DESC LIMIT ?`,
      ...fallbackParams, ...safeTerms.map((t) => `%${t}%`), Math.min(Number(limit) || 8, 30),
    );
  }
  return rows;
}

export function knowledgeContext(db, query, opts = {}) {
  const results = searchKnowledge(db, query, opts);
  if (!results.length) return { context: '', results: [] };
  const context = results.map((r, index) => `[KB-${index + 1}] ${r.title} (${r.doc_type}, ${r.document_id})\n${r.snippet.replace(/<\/?mark>/g, '')}`).join('\n\n');
  return { context, results };
}

export function listFacts(db, { status = 'pending', limit = 200 } = {}) {
  return db.all(
    `SELECT f.*, d.title AS document_title, d.doc_type FROM document_facts f JOIN documents d ON d.id = f.document_id
     WHERE f.status = ? AND d.deleted_at IS NULL ORDER BY f.created_at DESC LIMIT ?`,
    status, Math.min(Number(limit) || 200, 500),
  );
}

export function reviewFact(db, factId, status, actor) {
  enumValue(status, ['accepted', 'rejected'], { name: 'Fact status' });
  const fact = db.get('SELECT * FROM document_facts WHERE id = ?', factId);
  if (!fact) throw errors.notFound('Fact not found');
  db.run('UPDATE document_facts SET status = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?', status, actor?.id || null, now(), factId);
  audit(db, { actorType: 'user', actorId: actor?.id, actorName: actor?.name, action: 'document.fact.review', entityType: 'document_fact', entityId: factId, before: { status: fact.status }, after: { status } });
  return db.get('SELECT * FROM document_facts WHERE id = ?', factId);
}

export function resolveConflict(db, conflictId, { resolution, actor }) {
  const conflict = db.get('SELECT * FROM document_conflicts WHERE id = ?', conflictId);
  if (!conflict) throw errors.notFound('Conflict not found');
  db.run('UPDATE document_conflicts SET status = \'resolved\', resolution = ?, resolved_by = ?, resolved_at = ? WHERE id = ?', String(resolution).slice(0, 2000), actor?.id || null, now(), conflictId);
  audit(db, { actorType: 'user', actorId: actor?.id, actorName: actor?.name, action: 'document.conflict.resolve', entityType: 'document_conflict', entityId: conflictId, after: { resolution } });
  return db.get('SELECT * FROM document_conflicts WHERE id = ?', conflictId);
}

export function knowledgeStats(db) {
  return {
    documents: db.get('SELECT COUNT(*) AS c FROM documents WHERE deleted_at IS NULL').c,
    approved: db.get("SELECT COUNT(*) AS c FROM documents WHERE deleted_at IS NULL AND status = 'approved'").c,
    needsReview: db.get("SELECT COUNT(*) AS c FROM documents WHERE deleted_at IS NULL AND status = 'needs_review'").c,
    conflicts: db.get("SELECT COUNT(*) AS c FROM document_conflicts WHERE status = 'open'").c,
    products: db.get("SELECT COUNT(*) AS c FROM products WHERE status = 'approved'").c,
    priceLists: db.get("SELECT COUNT(*) AS c FROM price_lists WHERE status = 'approved'").c,
  };
}

export function currentKnowledgeStatus(db) {
  const approved = db.get("SELECT COUNT(*) AS c FROM documents WHERE status = 'approved' AND is_current = 1 AND deleted_at IS NULL").c;
  const products = db.get("SELECT COUNT(*) AS c FROM products WHERE status = 'approved'").c;
  return {
    hasApprovedDocuments: approved > 0,
    approvedDocuments: approved,
    approvedProducts: products,
    readyForOutboundClaims: approved > 0 && products > 0,
    note: approved === 0
      ? 'No approved company documents. Upload the owner catalogue and commercial terms in Knowledge.'
      : products === 0
        ? 'Documents are approved but no product records are approved; product claims and quotes remain blocked.'
        : 'Approved knowledge is available. Only approved, current, non-confidential information may be sent.',
  };
}
