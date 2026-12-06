import fs from 'node:fs';
import path from 'node:path';
import { uploadDocument, extractDocument, approveDocument, rejectDocument, listDocuments, documentDetail, searchKnowledge, listFacts, reviewFact, resolveConflict, knowledgeStats } from '../domain/knowledge.js';
import { parseMultipart, looksLikeAllowedUpload } from '../http/multipart.js';
import { ok, body, requirePerm, actor } from './helpers.js';
import { errors } from '../util/validate.js';
import { scanBuffer } from '../ingest/scan.js';

export function register(router, { db }) {
  router.get('/api/knowledge/documents', async (ctx) => {
    requirePerm(ctx, 'knowledge.read');
    const privileged = ['admin', 'manager'].includes(ctx.user.role);
    const documents = listDocuments(db, ctx.query).filter((d) => privileged || !['confidential', 'restricted'].includes(d.confidentiality)).map((d) => {
      const { extracted_text, storage_path, ...safe } = d;
      return { ...safe, preview: extracted_text ? extracted_text.slice(0, 300) : null };
    });
    return ok(ctx, { documents, stats: knowledgeStats(db) });
  });

  router.post('/api/knowledge/documents', async (ctx) => {
    requirePerm(ctx, 'knowledge.write');
    if (!String(ctx.req.headers['content-type'] || '').includes('multipart/form-data')) throw errors.badRequest('Use multipart/form-data upload');
    const { fields, files } = parseMultipart(ctx.rawBody, ctx.req.headers['content-type'], { maxFiles: 5 });
    if (!files.length) throw errors.badRequest('No file supplied');
    const results = [];
    for (const file of files) {
      const allowed = looksLikeAllowedUpload(file);
      if (!allowed.ok) { results.push({ filename: file.filename, error: allowed.reason }); continue; }
      try {
        const scan = await scanBuffer(file.data, file.filename);
        if (scan.status === 'infected') { results.push({ filename: file.filename, error: 'Malware detected; upload rejected.' }); continue; }
        const uploaded = uploadDocument(db, {
          title: fields.title || file.filename, filename: file.filename, mime: file.contentType, data: file.data,
          docType: fields.docType || 'other', confidentiality: fields.confidentiality || 'internal',
          supersedesId: fields.supersedesId || null, uploadedBy: ctx.user.id, scan,
        });
        const { storage_path, ...docSafe } = uploaded.document;
        results.push({ duplicate: uploaded.duplicate, document: docSafe });
      } catch (error) {
        results.push({ filename: file.filename, error: error.message });
      }
    }
    return ok(ctx, { results }, 201);
  });

  router.get('/api/knowledge/documents/:id', async (ctx) => {
    requirePerm(ctx, 'knowledge.read');
    const doc = documentDetail(db, ctx.params.id);
    if (['confidential', 'restricted'].includes(doc.confidentiality) && !['admin', 'manager'].includes(ctx.user.role)) throw errors.forbidden('Confidential document');
    const { storage_path, ...safe } = doc;
    return ok(ctx, { document: { ...safe, extracted_text: doc.extracted_text?.slice(0, 20000) || null } });
  });

  router.get('/api/knowledge/documents/:id/download', async (ctx) => {
    requirePerm(ctx, 'knowledge.read');
    const doc = db.get('SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL', ctx.params.id);
    if (!doc) throw errors.notFound('Document not found');
    if (doc.confidentiality === 'restricted' && !['admin', 'manager'].includes(ctx.user.role)) throw errors.forbidden('Restricted document');
    if (!fs.existsSync(doc.storage_path)) throw errors.notFound('Stored file missing');
    const data = fs.readFileSync(doc.storage_path);
    ctx.res.writeHead(200, {
      'Content-Type': doc.mime,
      'Content-Length': data.length,
      'Content-Disposition': `attachment; filename="${path.basename(doc.filename).replace(/"/g, '')}"`,
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    });
    ctx.res.end(data);
  });

  router.post('/api/knowledge/documents/:id/extract', async (ctx) => {
    requirePerm(ctx, 'knowledge.write');
    const doc = extractDocument(db, ctx.params.id);
    return ok(ctx, { document: doc });
  });

  router.post('/api/knowledge/documents/:id/approve', async (ctx) => {
    requirePerm(ctx, 'knowledge.write');
    if (!['admin', 'manager'].includes(ctx.user.role)) throw errors.forbidden('Only administrators or managers can approve documents');
    const data = body(ctx);
    const doc = approveDocument(db, ctx.params.id, { actor: actor(ctx), force: Boolean(data.force), notes: data.notes || null });
    return ok(ctx, { document: doc });
  });

  router.post('/api/knowledge/documents/:id/reject', async (ctx) => {
    requirePerm(ctx, 'knowledge.write');
    if (!['admin', 'manager'].includes(ctx.user.role)) throw errors.forbidden('Only administrators or managers can reject documents');
    const doc = rejectDocument(db, ctx.params.id, { actor: actor(ctx), reason: body(ctx).reason || 'rejected' });
    return ok(ctx, { document: doc });
  });

  router.get('/api/knowledge/search', async (ctx) => {
    requirePerm(ctx, 'knowledge.read');
    const q = String(ctx.query.q || '').trim();
    if (!q) return ok(ctx, { results: [] });
    const results = searchKnowledge(db, q, {
      limit: ctx.query.limit || 10, approvedOnly: ctx.query.all !== 'true',
      allowConfidential: ctx.query.confidential === 'true' && ['admin', 'manager'].includes(ctx.user.role),
    });
    return ok(ctx, { results });
  });

  router.get('/api/knowledge/facts', async (ctx) => {
    requirePerm(ctx, 'knowledge.read');
    return ok(ctx, { facts: listFacts(db, { status: ctx.query.status || 'pending' }) });
  });

  router.post('/api/knowledge/facts/:id/review', async (ctx) => {
    requirePerm(ctx, 'knowledge.write');
    const fact = reviewFact(db, ctx.params.id, body(ctx).status, actor(ctx));
    return ok(ctx, { fact });
  });

  router.get('/api/knowledge/conflicts', async (ctx) => {
    requirePerm(ctx, 'knowledge.read');
    const rows = db.all("SELECT * FROM document_conflicts WHERE status = ? ORDER BY created_at DESC", ctx.query.status || 'open');
    return ok(ctx, { conflicts: rows });
  });

  router.post('/api/knowledge/conflicts/:id/resolve', async (ctx) => {
    requirePerm(ctx, 'knowledge.write');
    const data = body(ctx);
    const conflict = resolveConflict(db, ctx.params.id, { resolution: data.resolution, actor: actor(ctx) });
    return ok(ctx, { conflict });
  });
}
