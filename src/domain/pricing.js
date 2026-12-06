import { id, now, json, jsonParse, round, clamp } from '../util/ids.js';
import { errors, str, optionalStr, enumValue, number as numberValidator } from '../util/validate.js';
import { audit, activity, emitEvent, getSetting } from '../db/index.js';

const PRODUCT_STATUS = ['draft', 'approved', 'archived'];
const LIST_STATUS = ['draft', 'approved', 'archived'];
const QUOTE_STATUS = ['draft', 'pending_approval', 'approved', 'sent', 'accepted', 'rejected', 'expired', 'cancelled'];

export function createProduct(db, input, actor = null) {
  const name = str(input.name, { name: 'Product name', max: 300 });
  if (input.sourceDocumentId) {
    const doc = db.get('SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL', input.sourceDocumentId);
    if (!doc) throw errors.notFound('Source document not found');
  }
  const productId = id('prd');
  const ts = now();
  db.insert('products', {
    id: productId, sku: optionalStr(input.sku, { max: 100 }), name, category: optionalStr(input.category, { max: 200 }),
    description: optionalStr(input.description, { max: 10000 }), specs_json: json(input.specs || {}),
    status: 'draft', source_document_id: input.sourceDocumentId || null, created_by: actor?.id || null,
    created_at: ts, updated_at: ts,
  });
  if (Array.isArray(input.specsList)) {
    for (const spec of input.specsList.slice(0, 100)) {
      if (!spec.key || spec.value === undefined) continue;
      db.insert('product_specs', {
        id: id('psp'), product_id: productId, key: String(spec.key).slice(0, 100), value: String(spec.value).slice(0, 1000),
        unit: optionalStr(spec.unit, { max: 30 }), source_document_id: input.sourceDocumentId || null,
        confidence: Number(spec.confidence) || 0.5, created_at: ts,
      });
    }
  }
  audit(db, { actorType: 'user', actorId: actor?.id, actorName: actor?.name, action: 'product.create', entityType: 'product', entityId: productId, after: { name } });
  return getProduct(db, productId);
}

export function updateProduct(db, productId, patch, actor = null) {
  const product = db.get('SELECT * FROM products WHERE id = ?', productId);
  if (!product) throw errors.notFound('Product not found');
  const data = {};
  if (patch.name !== undefined) data.name = str(patch.name, { name: 'Product name', max: 300 });
  if (patch.sku !== undefined) data.sku = optionalStr(patch.sku, { max: 100 });
  if (patch.category !== undefined) data.category = optionalStr(patch.category, { max: 200 });
  if (patch.description !== undefined) data.description = optionalStr(patch.description, { max: 10000 });
  if (patch.specs !== undefined) data.specs_json = json(patch.specs);
  if (patch.status !== undefined) {
    data.status = enumValue(patch.status, PRODUCT_STATUS, { name: 'Product status' });
    if (data.status === 'approved' && product.source_document_id) {
      const source = db.get('SELECT status, is_current, deleted_at FROM documents WHERE id = ?', product.source_document_id);
      if (!source || source.status !== 'approved' || !source.is_current || source.deleted_at) throw errors.badRequest('Cannot approve a product whose source document is not approved and current');
    }
  }
  if (!Object.keys(data).length) return getProduct(db, productId);
  data.updated_at = now();
  db.update('products', productId, data);
  audit(db, { actorType: 'user', actorId: actor?.id, actorName: actor?.name, action: 'product.update', entityType: 'product', entityId: productId, before: product, after: data });
  return getProduct(db, productId);
}

export function getProduct(db, productId) {
  const product = db.get('SELECT * FROM products WHERE id = ?', productId);
  if (!product) throw errors.notFound('Product not found');
  const specs = db.all('SELECT * FROM product_specs WHERE product_id = ? ORDER BY key', productId);
  return { ...product, specs_json: jsonParse(product.specs_json, {}), specs };
}

export function listProducts(db, query = {}) {
  const where = ['1=1'];
  const params = [];
  if (query.status) { where.push('status = ?'); params.push(query.status); }
  if (query.category) { where.push('category = ?'); params.push(query.category); }
  if (query.q) { where.push('(name LIKE ? OR sku LIKE ? OR description LIKE ?)'); const like = `%${query.q}%`; params.push(like, like, like); }
  return db.all(`SELECT * FROM products WHERE ${where.join(' AND ')} ORDER BY name LIMIT 500`, ...params).map((p) => ({ ...p, specs_json: jsonParse(p.specs_json, {}) }));
}

function parseCents(value, name = 'Amount') {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw errors.badRequest(`${name} must be a non-negative amount in minor units`);
  return Math.round(n);
}

export function createPriceList(db, input, actor = null) {
  const listId = id('pls');
  const ts = now();
  db.insert('price_lists', {
    id: listId, name: str(input.name, { name: 'Price list name', max: 200 }),
    currency: str(input.currency || 'USD', { name: 'Currency', max: 3 }).toUpperCase(),
    valid_from: input.validFrom || null, valid_to: input.validTo || null, status: 'draft',
    document_id: input.documentId || null, customer_company_id: input.customerCompanyId || null,
    notes: optionalStr(input.notes, { max: 2000 }), approved_by: null, created_at: ts, updated_at: ts,
  });
  audit(db, { actorType: 'user', actorId: actor?.id, actorName: actor?.name, action: 'price_list.create', entityType: 'price_list', entityId: listId, after: input });
  return db.get('SELECT * FROM price_lists WHERE id = ?', listId);
}

export function addPrice(db, listId, input, actor = null) {
  const list = db.get('SELECT * FROM price_lists WHERE id = ?', listId);
  if (!list) throw errors.notFound('Price list not found');
  if (list.status === 'approved') throw errors.badRequest('Approved price lists are immutable. Create a new version.');
  const product = db.get('SELECT * FROM products WHERE id = ?', input.productId);
  if (!product) throw errors.notFound('Product not found');
  const price = parseCents(input.unitPriceCents, 'Unit price');
  const cost = input.internalCostCents !== undefined ? parseCents(input.internalCostCents, 'Internal cost') : null;
  const floor = input.floorPriceCents !== undefined ? parseCents(input.floorPriceCents, 'Floor price') : null;
  if (floor !== null && price < floor) throw errors.badRequest('Unit price cannot be below the floor price');
  if (cost !== null && floor !== null && floor < cost) throw errors.badRequest('Floor price cannot be below internal cost');
  const priceId = id('prc');
  const ts = now();
  db.insert('prices', {
    id: priceId, price_list_id: listId, product_id: product.id, min_quantity: numberValidator(input.minQuantity || 1, { min: 0.0001, name: 'Minimum quantity' }),
    unit_price_cents: price, internal_cost_cents: cost, floor_price_cents: floor,
    max_discount_pct: input.maxDiscountPct !== undefined ? clamp(Number(input.maxDiscountPct), 0, 100) : null,
    status: 'draft', valid_from: input.validFrom || list.valid_from, valid_to: input.validTo || list.valid_to,
    source_document_id: input.sourceDocumentId || list.document_id || null, created_at: ts, updated_at: ts,
  });
  audit(db, { actorType: 'user', actorId: actor?.id, actorName: actor?.name, action: 'price.create', entityType: 'price', entityId: priceId, after: { listId, productId: product.id, price } });
  return db.get('SELECT * FROM prices WHERE id = ?', priceId);
}

export function approvePriceList(db, listId, actor) {
  const list = db.get('SELECT * FROM price_lists WHERE id = ?', listId);
  if (!list) throw errors.notFound('Price list not found');
  const prices = db.all('SELECT * FROM prices WHERE price_list_id = ?', listId);
  if (!prices.length) throw errors.badRequest('Cannot approve an empty price list');
  if (list.document_id) {
    const source = db.get('SELECT status, is_current, deleted_at FROM documents WHERE id = ?', list.document_id);
    if (!source || source.status !== 'approved' || !source.is_current || source.deleted_at) throw errors.badRequest('Price list source document must be approved and current');
  }
  const ts = now();
  db.transaction(() => {
    db.run('UPDATE price_lists SET status = \'approved\', approved_by = ?, updated_at = ? WHERE id = ?', actor?.id || null, ts, listId);
    db.run('UPDATE prices SET status = \'approved\', updated_at = ? WHERE price_list_id = ?', ts, listId);
    audit(db, { actorType: 'user', actorId: actor?.id, actorName: actor?.name, action: 'price_list.approve', entityType: 'price_list', entityId: listId, before: list, after: { status: 'approved' } });
    activity(db, { entityType: 'price_list', entityId: listId, type: 'price_list.approved', actorType: 'user', actorId: actor?.id || null, summary: `Price list approved: ${list.name}` });
  });
  return db.get('SELECT * FROM price_lists WHERE id = ?', listId);
}

export function listPriceLists(db, query = {}) {
  const where = ['1=1'];
  const params = [];
  if (query.status) { where.push('status = ?'); params.push(query.status); }
  if (query.currency) { where.push('currency = ?'); params.push(query.currency); }
  return db.all(
    `SELECT pl.*, (SELECT COUNT(*) FROM prices p WHERE p.price_list_id = pl.id) AS price_count
     FROM price_lists pl WHERE ${where.join(' AND ')} ORDER BY pl.created_at DESC LIMIT 200`,
    ...params,
  );
}

export function priceListDetail(db, listId, { includeCosts = false } = {}) {
  const list = db.get('SELECT * FROM price_lists WHERE id = ?', listId);
  if (!list) throw errors.notFound('Price list not found');
  const prices = db.all(
    `SELECT p.*, pr.name AS product_name, pr.sku FROM prices p JOIN products pr ON pr.id = p.product_id
     WHERE p.price_list_id = ? ORDER BY pr.name, p.min_quantity`, listId,
  ).map((price) => includeCosts ? price : redactPrice(price));
  return { ...list, prices };
}

export function redactPrice(price) {
  const { internal_cost_cents, floor_price_cents, ...rest } = price;
  return rest;
}

export function lookupPrice(db, { productId, quantity = 1, currency = null, companyId = null, at = now() }) {
  const params = [productId, Number(quantity) || 1, at, at, at, at];
  let where = `p.product_id = ? AND p.status = 'approved' AND p.min_quantity <= ?
    AND (p.valid_from IS NULL OR p.valid_from <= ?) AND (p.valid_to IS NULL OR p.valid_to >= ?)
    AND pl.status = 'approved' AND (pl.valid_from IS NULL OR pl.valid_from <= ?) AND (pl.valid_to IS NULL OR pl.valid_to >= ?)`;
  if (currency) { where += ' AND pl.currency = ?'; params.push(String(currency).toUpperCase()); }
  if (companyId) { where += ' AND (pl.customer_company_id IS NULL OR pl.customer_company_id = ?)'; params.push(companyId); }
  const row = db.get(
    `SELECT p.*, pl.name AS price_list_name, pl.currency AS list_currency, pl.customer_company_id
     FROM prices p JOIN price_lists pl ON pl.id = p.price_list_id
     WHERE ${where}
     ORDER BY CASE WHEN pl.customer_company_id = ? THEN 0 ELSE 1 END, p.min_quantity DESC LIMIT 1`,
    ...params, companyId || '',
  );
  if (!row) throw errors.blocked('No approved, currently valid price exists for this product, quantity and currency. A human must add or approve a price.');
  return { ...row, unit_price_cents: Number(row.unit_price_cents), floor_price_cents: row.floor_price_cents === null ? null : Number(row.floor_price_cents), internal_cost_cents: row.internal_cost_cents === null ? null : Number(row.internal_cost_cents) };
}

export function prepareQuotation(db, input, actor = null) {
  const company = db.get('SELECT * FROM companies WHERE id = ? AND deleted_at IS NULL', input.companyId);
  if (!company) throw errors.notFound('Company not found');
  const items = Array.isArray(input.items) ? input.items : [];
  if (!items.length) throw errors.badRequest('A quotation requires at least one item');
  if (items.length > 50) throw errors.badRequest('A quotation may contain at most 50 items');
  const currency = String(input.currency || 'USD').toUpperCase();
  const prepared = [];
  let requiresApproval = false;
  const reasons = [];
  for (const item of items) {
    const product = db.get("SELECT * FROM products WHERE id = ? AND status = 'approved'", item.productId);
    if (!product) throw errors.badRequest('Every quotation item must reference an approved product');
    const quantity = Number(item.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) throw errors.badRequest('Item quantity must be greater than zero');
    const price = lookupPrice(db, { productId: product.id, quantity, currency, companyId: company.id });
    const discountPct = clamp(Number(item.discountPct) || 0, 0, 100);
    if (discountPct > 0) {
      const allowed = price.max_discount_pct === null ? 0 : Number(price.max_discount_pct);
      if (discountPct > allowed) { requiresApproval = true; reasons.push(`Discount ${discountPct}% exceeds approved limit for ${product.name}`); }
    }
    const unitAfterDiscount = Math.round(price.unit_price_cents * (1 - discountPct / 100));
    if (price.floor_price_cents !== null && unitAfterDiscount < price.floor_price_cents) {
      requiresApproval = true;
      reasons.push(`Price for ${product.name} is below the approved floor`);
    }
    const lineTotal = Math.round(unitAfterDiscount * quantity);
    if (price.internal_cost_cents !== null && unitAfterDiscount < price.internal_cost_cents) {
      throw errors.blocked(`Quotation for ${product.name} would be below internal cost and is blocked`);
    }
    prepared.push({
      product, quantity, discountPct, unitPrice: unitAfterDiscount, listPrice: price.unit_price_cents,
      lineTotal, cost: price.internal_cost_cents, sourcePriceId: price.id,
    });
  }
  const subtotal = prepared.reduce((sum, item) => sum + Math.round(item.listPrice * item.quantity), 0);
  const total = prepared.reduce((sum, item) => sum + item.lineTotal, 0);
  const discount = subtotal - total;
  const approvalRequired = requiresApproval || Boolean(getSetting(db, 'quotes.require_approval', true));
  const quoteId = id('qte');
  const ts = now();
  const publicToken = approvalRequired ? null : id('qtk').replace('qtk_', '');
  const number = `Q-${new Date().getUTCFullYear()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
  db.transaction(() => {
    db.insert('quotations', {
      id: quoteId, number, company_id: company.id, contact_id: input.contactId || null, opportunity_id: input.opportunityId || null,
      currency, incoterm: optionalStr(input.incoterm, { max: 20 }), validity_date: input.validityDate || null,
      status: approvalRequired ? 'pending_approval' : 'approved', subtotal_cents: subtotal, discount_cents: discount,
      total_cents: total, internal_cost_cents: prepared.reduce((sum, item) => sum + (item.cost === null ? 0 : item.cost * item.quantity), 0),
      notes: optionalStr(input.notes, { max: 5000 }), terms: optionalStr(input.terms, { max: 10000 }),
      approval_id: null, created_by: actor?.id || null, approved_by: approvalRequired ? null : (actor?.id || null), approved_at: approvalRequired ? null : ts, sent_at: null,
      public_token: publicToken, created_at: ts, updated_at: ts,
    });
    for (const item of prepared) {
      db.insert('quotation_items', {
        id: id('qti'), quotation_id: quoteId, product_id: item.product.id,
        description: item.product.name, quantity: item.quantity, unit_price_cents: item.unitPrice,
        discount_pct: item.discountPct, line_total_cents: item.lineTotal,
        internal_cost_cents: item.cost, source_price_id: item.sourcePriceId,
      });
    }
    db.insert('quote_events', { id: id('qev'), quotation_id: quoteId, type: 'quote.prepared', actor_type: actor ? 'user' : 'agent', actor_id: actor?.id || null, detail_json: json({ approvalRequired, reasons }), created_at: ts });
    if (approvalRequired) {
      const approvalId = id('apr');
      db.insert('approvals', {
        id: approvalId, type: 'quotation', entity_type: 'quotation', entity_id: quoteId,
        requested_by_agent: actor?.id ? null : 'pricing', status: 'pending',
        reason: reasons.length ? reasons.join('; ') : 'Formal quotation requires human approval',
        payload_json: json({ quoteId, total, currency }), decided_by: null, decided_at: null, notes: null, created_at: ts,
      });
      db.run('UPDATE quotations SET approval_id = ? WHERE id = ?', approvalId, quoteId);
    }
    activity(db, {
      entityType: 'quotation', entityId: quoteId, companyId: company.id, opportunityId: input.opportunityId || null,
      type: 'quotation.prepared', actorType: actor ? 'user' : 'agent', actorId: actor?.id || 'pricing',
      summary: `Quotation ${number} prepared: ${currency} ${(total / 100).toFixed(2)}`,
      detail: { approvalRequired, reasons },
    });
    emitEvent(db, { type: 'quotation.prepared', aggregateType: 'quotation', aggregateId: quoteId, payload: { quoteId, companyId: company.id, approvalRequired } });
  });
  return getQuotation(db, quoteId, { includeCommercial: true });
}

export function approveQuotation(db, quoteId, actor, notes = null) {
  const quote = db.get('SELECT * FROM quotations WHERE id = ?', quoteId);
  if (!quote) throw errors.notFound('Quotation not found');
  if (!['pending_approval', 'draft'].includes(quote.status)) throw errors.badRequest('Quotation is not awaiting approval');
  const token = id('qtk').replace('qtk_', '');
  const ts = now();
  db.transaction(() => {
    db.run('UPDATE quotations SET status = \'approved\', approved_by = ?, approved_at = ?, public_token = ?, updated_at = ? WHERE id = ?', actor?.id || null, ts, token, ts, quoteId);
    if (quote.approval_id) db.run('UPDATE approvals SET status = \'approved\', decided_by = ?, decided_at = ?, notes = ? WHERE id = ?', actor?.id || null, ts, notes, quote.approval_id);
    db.insert('quote_events', { id: id('qev'), quotation_id: quoteId, type: 'quote.approved', actor_type: 'user', actor_id: actor?.id || null, detail_json: json({ notes }), created_at: ts });
    activity(db, { entityType: 'quotation', entityId: quoteId, companyId: quote.company_id, type: 'quotation.approved', actorType: 'user', actorId: actor?.id || null, summary: `Quotation approved: ${quote.number}` });
    emitEvent(db, { type: 'quotation.approved', aggregateType: 'quotation', aggregateId: quoteId, payload: { quoteId, companyId: quote.company_id } });
    audit(db, { actorType: 'user', actorId: actor?.id, actorName: actor?.name, action: 'quotation.approve', entityType: 'quotation', entityId: quoteId, before: { status: quote.status }, after: { status: 'approved' } });
  });
  return getQuotation(db, quoteId, { includeCommercial: true });
}

export function rejectQuotation(db, quoteId, actor, reason) {
  const quote = db.get('SELECT * FROM quotations WHERE id = ?', quoteId);
  if (!quote) throw errors.notFound('Quotation not found');
  const ts = now();
  db.transaction(() => {
    db.run('UPDATE quotations SET status = \'rejected\', updated_at = ? WHERE id = ?', ts, quoteId);
    if (quote.approval_id) db.run('UPDATE approvals SET status = \'rejected\', decided_by = ?, decided_at = ?, notes = ? WHERE id = ?', actor?.id || null, ts, reason, quote.approval_id);
    db.insert('quote_events', { id: id('qev'), quotation_id: quoteId, type: 'quote.rejected', actor_type: 'user', actor_id: actor?.id || null, detail_json: json({ reason }), created_at: ts });
    audit(db, { actorType: 'user', actorId: actor?.id, actorName: actor?.name, action: 'quotation.reject', entityType: 'quotation', entityId: quoteId, after: { reason } });
  });
  return getQuotation(db, quoteId, { includeCommercial: true });
}

export function getQuotation(db, quoteId, { includeCommercial = false } = {}) {
  const quote = db.get('SELECT * FROM quotations WHERE id = ?', quoteId);
  if (!quote) throw errors.notFound('Quotation not found');
  const items = db.all(
    `SELECT qi.*, p.name AS product_name, p.sku FROM quotation_items qi LEFT JOIN products p ON p.id = qi.product_id WHERE qi.quotation_id = ?`,
    quoteId,
  ).map((item) => includeCommercial ? item : { ...item, internal_cost_cents: undefined });
  const company = db.get('SELECT id, name, country_code FROM companies WHERE id = ?', quote.company_id);
  const contact = quote.contact_id ? db.get('SELECT id, name, email FROM contacts WHERE id = ?', quote.contact_id) : null;
  const events = db.all('SELECT * FROM quote_events WHERE quotation_id = ? ORDER BY created_at', quoteId);
  if (!includeCommercial) {
    const { internal_cost_cents, ...safe } = quote;
    return { ...safe, items, company, contact, events };
  }
  return { ...quote, items, company, contact, events };
}

export function listQuotations(db, query = {}) {
  const where = ['1=1'];
  const params = [];
  if (query.status) { where.push('q.status = ?'); params.push(query.status); }
  if (query.companyId) { where.push('q.company_id = ?'); params.push(query.companyId); }
  if (query.q) { where.push('(q.number LIKE ? OR c.name LIKE ?)'); params.push(`%${query.q}%`, `%${query.q}%`); }
  return db.all(
    `SELECT q.*, c.name AS company_name FROM quotations q JOIN companies c ON c.id = q.company_id
     WHERE ${where.join(' AND ')} ORDER BY q.created_at DESC LIMIT 200`, ...params,
  );
}

export function publicQuote(db, token) {
  const quote = db.get("SELECT * FROM quotations WHERE public_token = ? AND status IN ('approved','sent','accepted','rejected')", token);
  if (!quote) throw errors.notFound('Quotation not found');
  const items = db.all('SELECT description, quantity, unit_price_cents, discount_pct, line_total_cents FROM quotation_items WHERE quotation_id = ?', quote.id);
  const company = db.get('SELECT name, country_code FROM companies WHERE id = ?', quote.company_id);
  return {
    number: quote.number, currency: quote.currency, incoterm: quote.incoterm, validityDate: quote.validity_date,
    subtotal: quote.subtotal_cents, discount: quote.discount_cents, total: quote.total_cents,
    notes: quote.notes, terms: quote.terms, status: quote.status, createdAt: quote.created_at,
    items, company,
  };
}

export function pricingStatus(db) {
  const approvedProducts = db.get("SELECT COUNT(*) AS c FROM products WHERE status = 'approved'").c;
  const approvedLists = db.get("SELECT COUNT(*) AS c FROM price_lists WHERE status = 'approved'").c;
  return {
    approvedProducts, approvedLists,
    ready: approvedProducts > 0 && approvedLists > 0,
    note: approvedProducts === 0 ? 'No approved products. The owner catalogue must be loaded and reviewed.' : approvedLists === 0 ? 'No approved price list. Quotes are blocked.' : 'Pricing is available for approved products.',
  };
}
