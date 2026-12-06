import { addImportRecord, listImportRecords, addMarketTradeStat, listMarketStats, tradeDataStatus, importTradeCsv } from '../domain/imports.js';
import { parseMultipart } from '../http/multipart.js';
import { ok, body, requirePerm, actor } from './helpers.js';
import { errors } from '../util/validate.js';

export function register(router, { db }) {
  router.get('/api/imports', async (ctx) => {
    requirePerm(ctx, 'company.read');
    return ok(ctx, { imports: listImportRecords(db, ctx.query), status: tradeDataStatus(db) });
  });

  router.post('/api/imports', async (ctx) => {
    requirePerm(ctx, 'knowledge.write');
    const record = addImportRecord(db, body(ctx), actor(ctx));
    return ok(ctx, { record }, 201);
  });

  router.post('/api/imports/csv', async (ctx) => {
    requirePerm(ctx, 'knowledge.write');
    let text;
    let defaultMarketCode = null;
    if (String(ctx.req.headers['content-type'] || '').includes('multipart/form-data')) {
      const { fields, files } = parseMultipart(ctx.rawBody, ctx.req.headers['content-type'], { maxFiles: 1 });
      if (!files.length) throw errors.badRequest('CSV file required');
      text = files[0].data.toString('utf8');
      defaultMarketCode = fields.marketCode || null;
    } else {
      text = ctx.body?.csv || '';
      defaultMarketCode = ctx.body?.marketCode || null;
    }
    if (!text) throw errors.badRequest('CSV content is required');
    const result = importTradeCsv(db, text, { defaultMarketCode, actor: actor(ctx) });
    return ok(ctx, result);
  });

  router.get('/api/imports/trade-status', async (ctx) => {
    requirePerm(ctx, 'company.read');
    return ok(ctx, tradeDataStatus(db));
  });

  router.get('/api/imports/market-stats', async (ctx) => {
    requirePerm(ctx, 'market.read');
    return ok(ctx, { stats: listMarketStats(db, ctx.query) });
  });

  router.post('/api/imports/market-stats', async (ctx) => {
    requirePerm(ctx, 'knowledge.write');
    const stat = addMarketTradeStat(db, body(ctx), actor(ctx));
    return ok(ctx, { stat }, 201);
  });
}
