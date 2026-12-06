import { createProduct, updateProduct, getProduct, listProducts, createPriceList, addPrice, approvePriceList, listPriceLists, priceListDetail, prepareQuotation, approveQuotation, rejectQuotation, getQuotation, listQuotations, pricingStatus } from '../domain/pricing.js';
import { runAgent } from '../agents/orchestrator.js';
import { ok, body, requirePerm, actor } from './helpers.js';
import { can } from '../auth.js';
import { getSetting } from '../db/index.js';
import { config } from '../config.js';
import { errors } from '../util/validate.js';

function canCommercial(ctx) { return can(ctx.user, 'commercial.read'); }

export function register(router, { db }) {
  router.get('/api/pricing/status', async (ctx) => {
    requirePerm(ctx, 'pricing.read');
    return ok(ctx, pricingStatus(db));
  });

  router.get('/api/products', async (ctx) => {
    requirePerm(ctx, 'pricing.read');
    return ok(ctx, { products: listProducts(db, ctx.query) });
  });

  router.post('/api/products', async (ctx) => {
    requirePerm(ctx, 'pricing.write');
    const product = createProduct(db, body(ctx), actor(ctx));
    return ok(ctx, { product }, 201);
  });

  router.get('/api/products/:id', async (ctx) => {
    requirePerm(ctx, 'pricing.read');
    return ok(ctx, { product: getProduct(db, ctx.params.id) });
  });

  router.patch('/api/products/:id', async (ctx) => {
    requirePerm(ctx, 'pricing.write');
    const data = body(ctx);
    if (data.status === 'approved' && !['admin', 'manager'].includes(ctx.user.role)) throw errors.forbidden('Only administrators or managers can approve products');
    const product = updateProduct(db, ctx.params.id, data, actor(ctx));
    return ok(ctx, { product });
  });

  router.post('/api/products/from-document', async (ctx) => {
    requirePerm(ctx, 'pricing.write');
    const data = body(ctx);
    if (!data.documentId) throw errors.badRequest('documentId is required');
    const doc = db.get("SELECT * FROM documents WHERE id = ? AND status = 'approved'", data.documentId);
    if (!doc) throw errors.badRequest('Products can only be created from approved documents');
    const product = createProduct(db, { ...data, sourceDocumentId: doc.id }, actor(ctx));
    return ok(ctx, { product }, 201);
  });

  router.get('/api/price-lists', async (ctx) => {
    requirePerm(ctx, 'pricing.read');
    return ok(ctx, { priceLists: listPriceLists(db, ctx.query) });
  });

  router.post('/api/price-lists', async (ctx) => {
    requirePerm(ctx, 'pricing.write');
    const priceList = createPriceList(db, body(ctx), actor(ctx));
    return ok(ctx, { priceList }, 201);
  });

  router.get('/api/price-lists/:id', async (ctx) => {
    requirePerm(ctx, 'pricing.read');
    return ok(ctx, { priceList: priceListDetail(db, ctx.params.id, { includeCosts: canCommercial(ctx) }) });
  });

  router.post('/api/price-lists/:id/prices', async (ctx) => {
    requirePerm(ctx, 'pricing.write');
    const price = addPrice(db, ctx.params.id, body(ctx), actor(ctx));
    return ok(ctx, { price }, 201);
  });

  router.post('/api/price-lists/:id/approve', async (ctx) => {
    requirePerm(ctx, 'commercial.approve');
    const list = approvePriceList(db, ctx.params.id, actor(ctx));
    return ok(ctx, { priceList: list });
  });

  router.get('/api/quotations', async (ctx) => {
    requirePerm(ctx, 'pricing.read');
    const rows = listQuotations(db, ctx.query).map((q) => { if (canCommercial(ctx)) return q; const { internal_cost_cents, ...safe } = q; return safe; });
    return ok(ctx, { quotations: rows });
  });

  router.post('/api/quotations', async (ctx) => {
    requirePerm(ctx, 'pricing.read');
    const quotation = prepareQuotation(db, body(ctx), actor(ctx));
    return ok(ctx, { quotation }, 201);
  });

  router.post('/api/quotations/draft-ai', async (ctx) => {
    requirePerm(ctx, 'agent.run');
    const data = body(ctx);
    const result = await runAgent(db, 'conversation_intelligence', { conversationId: data.conversationId }, { trigger: 'manual', actor: actor(ctx) });
    return ok(ctx, result);
  });

  router.get('/api/quotations/:id', async (ctx) => {
    requirePerm(ctx, 'pricing.read');
    return ok(ctx, { quotation: getQuotation(db, ctx.params.id, { includeCommercial: canCommercial(ctx) }) });
  });

  router.post('/api/quotations/:id/approve', async (ctx) => {
    requirePerm(ctx, 'commercial.approve');
    const quotation = approveQuotation(db, ctx.params.id, actor(ctx), body(ctx).notes || null);
    return ok(ctx, { quotation });
  });

  router.post('/api/quotations/:id/reject', async (ctx) => {
    requirePerm(ctx, 'commercial.approve');
    const quotation = rejectQuotation(db, ctx.params.id, actor(ctx), body(ctx).reason || 'rejected');
    return ok(ctx, { quotation });
  });

  router.post('/api/quotations/:id/send', async (ctx) => {
    requirePerm(ctx, 'outreach.send');
    const quote = db.get('SELECT * FROM quotations WHERE id = ?', ctx.params.id);
    if (!quote) throw errors.notFound('Quotation not found');
    if (quote.status !== 'approved') throw errors.badRequest('Only approved quotations can be sent');
    if (quote.validity_date && new Date(quote.validity_date) < new Date(new Date().toISOString().slice(0, 10))) throw errors.badRequest('Quotation has expired; prepare a new version with current approved pricing');
    const data = body(ctx);
    if (!quote.contact_id && !data.contactId) throw errors.badRequest('A contact is required');
    const { createOutreachDraft } = await import('../domain/outreach.js');
    const contactId = data.contactId || quote.contact_id;
    const contact = db.get('SELECT * FROM contacts WHERE id = ?', contactId);
    const company = db.get('SELECT * FROM companies WHERE id = ?', quote.company_id);
    const link = `${config.appUrl}/q/${quote.public_token}`;
    const bodyText = `Dear ${contact?.name || 'Sir/Madam'},\n\nPlease find our quotation ${quote.number} for ${company?.name || 'your company'}: ${link}\n\nTotal: ${quote.currency} ${(quote.total_cents / 100).toFixed(2)}\nThis quotation is valid${quote.validity_date ? ` until ${quote.validity_date}` : ' for the stated validity period'}.\n\nIf you prefer not to receive further messages, reply STOP.`;
    const draft = createOutreachDraft(db, {
      companyId: quote.company_id, contactId, channel: 'email', body: bodyText,
      subject: `Quotation ${quote.number} — ${company?.name || ''}`, isFollowUp: false, purpose: 'quote',
      idempotencyKey: `quote-send:${quote.id}`,
    }, actor(ctx));
    return ok(ctx, draft, 201);
  });
}
