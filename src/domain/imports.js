import { id, now, json, normalizeDomain } from '../util/ids.js';
import { errors, url as urlValidator } from '../util/validate.js';
import { audit, activity, emitEvent } from '../db/index.js';
import { getIntegrationRuntime } from '../integrations/registry.js';

function createSource(db, { url = null, title = null, publisher = null, sourceType = 'trade_dataset', excerpt = null, reliability = 'medium' }) {
  const sourceId = id('src');
  db.insert('sources', {
    id: sourceId, url, title, publisher, source_type: sourceType, retrieved_at: now(), content_hash: null,
    excerpt: excerpt ? String(excerpt).slice(0, 4000) : null, reliability, created_at: now(),
  });
  return sourceId;
}

export function addImportRecord(db, input, actor = null) {
  const scope = input.scope === 'market' ? 'market' : 'company';
  const marketCode = String(input.marketCode || '').toUpperCase();
  if (!marketCode || !db.get('SELECT code FROM markets WHERE code = ?', marketCode)) throw errors.badRequest('A valid market code is required');
  let company = null;
  if (scope === 'company') {
    if (!input.companyId) throw errors.badRequest('Company-level import records require a company');
    company = db.get('SELECT * FROM companies WHERE id = ? AND deleted_at IS NULL', input.companyId);
    if (!company) throw errors.notFound('Company not found');
    if (company.country_code !== marketCode) throw errors.badRequest('Import market does not match the company country');
  }
  const sourceId = input.sourceId || createSource(db, {
    url: input.sourceUrl ? urlValidator(input.sourceUrl, { name: 'Source URL' }) : null, title: input.sourceTitle || input.dataCoverage || 'Licensed/uploaded trade data',
    publisher: input.publisher || null, sourceType: 'trade_dataset', excerpt: input.notes || null,
    reliability: input.classification === 'confirmed' ? 'high' : 'medium',
  });
  const recordId = id('imp');
  db.insert('import_records', {
    id: recordId, company_id: scope === 'company' ? input.companyId : null, market_code: marketCode, scope,
    product_description: input.productDescription ? String(input.productDescription).slice(0, 1000) : null,
    hs_code: input.hsCode ? String(input.hsCode).replace(/[^0-9.]/g, '').slice(0, 20) : null,
    origin_country: input.originCountry ? String(input.originCountry).slice(0, 100) : null,
    exporter_name: input.exporterName ? String(input.exporterName).slice(0, 300) : null,
    import_date: input.importDate || null, shipment_frequency: input.shipmentFrequency ? String(input.shipmentFrequency).slice(0, 100) : null,
    quantity: input.quantity !== undefined && input.quantity !== null && input.quantity !== '' ? Number(input.quantity) : null,
    quantity_unit: input.quantityUnit ? String(input.quantityUnit).slice(0, 30) : null,
    value_cents: input.valueCents !== undefined && input.valueCents !== null && input.valueCents !== '' ? Math.round(Number(input.valueCents)) : null,
    currency: input.currency ? String(input.currency).toUpperCase().slice(0, 3) : null,
    source_id: sourceId, classification: ['confirmed', 'inferred', 'unknown'].includes(input.classification) ? input.classification : 'confirmed',
    confidence: Math.min(1, Math.max(0, Number(input.confidence) || 0.7)),
    data_coverage: input.dataCoverage ? String(input.dataCoverage).slice(0, 500) : null,
    notes: input.notes ? String(input.notes).slice(0, 2000) : null, created_at: now(),
  });
  if (scope === 'company') {
    activity(db, {
      entityType: 'company', entityId: company.id, companyId: company.id, type: 'import.recorded',
      actorType: actor ? 'user' : 'agent', actorId: actor?.id || 'import_intelligence',
      summary: `Company-specific import evidence recorded${input.productDescription ? `: ${input.productDescription}` : ''}`,
      detail: { recordId, marketCode, hsCode: input.hsCode || null },
    });
    emitEvent(db, { type: 'import.recorded', aggregateType: 'company', aggregateId: company.id, payload: { companyId: company.id, recordId } });
  }
  return db.get('SELECT * FROM import_records WHERE id = ?', recordId);
}

export function listImportRecords(db, { companyId = null, marketCode = null, limit = 500 } = {}) {
  const where = ['1=1'];
  const params = [];
  if (companyId) { where.push('i.company_id = ?'); params.push(companyId); }
  if (marketCode) { where.push('i.market_code = ?'); params.push(String(marketCode).toUpperCase()); }
  return db.all(
    `SELECT i.*, s.url AS source_url, s.title AS source_title, s.publisher
     FROM import_records i LEFT JOIN sources s ON s.id = i.source_id
     WHERE ${where.join(' AND ')} ORDER BY COALESCE(i.import_date, i.created_at) DESC LIMIT ?`, ...params, Math.min(Number(limit) || 500, 2000),
  );
}

export function addMarketTradeStat(db, input, actor = null) {
  const marketCode = String(input.marketCode || '').toUpperCase();
  if (!db.get('SELECT code FROM markets WHERE code = ?', marketCode)) throw errors.badRequest('Unknown market');
  const sourceId = input.sourceId || createSource(db, {
    url: input.sourceUrl || null, title: input.sourceTitle || 'Market trade statistics', publisher: input.publisher || null,
    sourceType: 'national_statistics', excerpt: input.notes || null, reliability: 'high',
  });
  const statId = id('mts');
  db.insert('market_trade_stats', {
    id: statId, market_code: marketCode, hs_code: input.hsCode || null, product_description: input.productDescription || null,
    period: String(input.period || ''), value_cents: input.valueCents ? Math.round(Number(input.valueCents)) : null,
    currency: input.currency || null, quantity: input.quantity !== undefined ? Number(input.quantity) : null,
    quantity_unit: input.quantityUnit || null, source_id: sourceId, created_at: now(),
  });
  audit(db, { actorType: actor ? 'user' : 'agent', actorId: actor?.id || 'import_intelligence', action: 'market_trade_stat.create', entityType: 'market_trade_stat', entityId: statId, after: input });
  return db.get('SELECT * FROM market_trade_stats WHERE id = ?', statId);
}

export function listMarketStats(db, query = {}) {
  const where = ['1=1'];
  const params = [];
  if (query.marketCode) { where.push('market_code = ?'); params.push(String(query.marketCode).toUpperCase()); }
  if (query.hsCode) { where.push('hs_code LIKE ?'); params.push(`${query.hsCode}%`); }
  return db.all('SELECT * FROM market_trade_stats WHERE ' + where.join(' AND ') + ' ORDER BY period DESC LIMIT 500', ...params);
}

export function tradeDataStatus(db) {
  const runtime = getIntegrationRuntime(db, 'trade_data');
  const configured = Boolean(runtime?.enabled && ['tested', 'operational'].includes(runtime.status));
  const uploaded = db.get("SELECT COUNT(*) AS c FROM import_records WHERE scope = 'company'").c;
  return {
    configured,
    uploadedCompanyRecords: uploaded,
    status: configured ? 'configured' : uploaded ? 'uploads_only' : 'awaiting_subscription',
    note: configured
      ? 'A licensed trade data integration is configured.'
      : uploaded
        ? 'No licensed provider is connected; company-level records come only from owner-uploaded licensed data.'
        : 'No licensed trade data is connected. No company-level import evidence is available. National statistics never imply a company imports.',
  };
}

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const input = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (quoted) {
      if (ch === '"' && input[i + 1] === '"') { field += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); field = ''; if (row.some((c) => c.trim())) rows.push(row); row = []; }
    else if (ch !== '\r') field += ch;
  }
  row.push(field);
  if (row.some((c) => c.trim())) rows.push(row);
  if (!rows.length) return [];
  const headers = rows[0].map((h) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''));
  return rows.slice(1).map((values) => Object.fromEntries(headers.map((h, i) => [h, (values[i] || '').trim()])));
}

const IMPORT_COLUMN_MAP = {
  company_name: 'companyName', company: 'companyName', buyer: 'companyName', importer: 'companyName',
  country: 'marketCode', market: 'marketCode', market_code: 'marketCode',
  company_id: 'companyId', product: 'productDescription', product_description: 'productDescription',
  description: 'productDescription', hs_code: 'hsCode', hscode: 'hsCode', hs: 'hsCode',
  origin: 'originCountry', origin_country: 'originCountry', exporter: 'exporterName', exporter_name: 'exporterName',
  date: 'importDate', import_date: 'importDate', shipment_date: 'importDate',
  frequency: 'shipmentFrequency', value: 'valueCents', value_usd: 'valueUsd', quantity: 'quantity',
  unit: 'quantityUnit', currency: 'currency', source: 'sourceTitle', source_url: 'sourceUrl',
};

export function importTradeCsv(db, text, { defaultMarketCode = null, actor = null, companyId = null } = {}) {
  const rows = parseCsv(text);
  if (!rows.length) throw errors.badRequest('CSV contains no data rows');
  const headers = Object.keys(rows[0]);
  if (!headers.some((h) => ['company_name', 'company', 'buyer', 'importer', 'company_id'].includes(h))) {
    throw errors.badRequest('Trade CSV must include a company/buyer column and should include product, HS code, origin, date and value columns');
  }
  const results = { imported: 0, skipped: 0, errors: [] };
  for (const [index, raw] of rows.slice(0, 2000).entries()) {
    const mapped = {};
    for (const [key, value] of Object.entries(raw)) {
      const column = IMPORT_COLUMN_MAP[key];
      if (column) mapped[column] = value;
    }
    try {
      let resolvedCompanyId = mapped.companyId || companyId;
      if (!resolvedCompanyId && mapped.companyName) {
        const company = db.get('SELECT id FROM companies WHERE lower(name) = lower(?) AND deleted_at IS NULL LIMIT 1', mapped.companyName);
        if (!company) {
          results.skipped += 1;
          results.errors.push({ row: index + 2, error: `No CRM company matched "${mapped.companyName}"; create/verify the company first.` });
          continue;
        }
        resolvedCompanyId = company.id;
      }
      if (!resolvedCompanyId) throw new Error('Missing company identifier');
      const company = db.get('SELECT * FROM companies WHERE id = ?', resolvedCompanyId);
      if (!company) throw new Error('Company not found');
      const marketCode = (mapped.marketCode || defaultMarketCode || company.country_code).toUpperCase();
      addImportRecord(db, {
        companyId: company.id, marketCode, scope: 'company', productDescription: mapped.productDescription,
        hsCode: mapped.hsCode, originCountry: mapped.originCountry, exporterName: mapped.exporterName,
        importDate: normalizeDate(mapped.importDate), valueCents: mapped.valueCents ? Math.round(Number(mapped.valueCents)) : mapped.valueUsd ? Math.round(Number(mapped.valueUsd) * 100) : null,
        quantity: mapped.quantity, quantityUnit: mapped.quantityUnit, currency: mapped.currency || 'USD',
        sourceTitle: mapped.sourceTitle || 'Owner-uploaded licensed trade CSV', sourceUrl: mapped.sourceUrl || null,
        dataCoverage: 'Owner-uploaded licensed data', classification: 'confirmed', confidence: 0.8,
        notes: `Imported from CSV row ${index + 2}`,
      }, actor);
      results.imported += 1;
    } catch (error) {
      results.skipped += 1;
      results.errors.push({ row: index + 2, error: error.message });
    }
  }
  audit(db, { actorType: 'user', actorId: actor?.id, actorName: actor?.name, action: 'trade_data.csv_import', entityType: 'import_records', entityId: null, after: { imported: results.imported, skipped: results.skipped } });
  return results;
}

function normalizeDate(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}
