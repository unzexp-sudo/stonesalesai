export default async function importIntelligence(ctx) {
  const companyId = ctx.input.companyId;
  if (!companyId) throw new Error('companyId is required');
  const company = await ctx.tools['companies.get']({ companyId });
  const companyRecords = (await ctx.tools['imports.list']({ companyId })).filter((r) => r.scope === 'company');
  const trade = await ctx.tools['trade.lookup']({ companyId, marketCode: company.country_code });
  const market = await ctx.tools['trade.lookup']({ marketCode: company.country_code });

  const products = [...new Set(companyRecords.map((r) => r.product_description).filter(Boolean))].slice(0, 20);
  const origins = [...new Set(companyRecords.map((r) => r.origin_country).filter(Boolean))].slice(0, 20);
  const hsCodes = [...new Set(companyRecords.map((r) => r.hs_code).filter(Boolean))].slice(0, 20);
  const totalValue = companyRecords.reduce((sum, r) => sum + (Number(r.value_cents) || 0), 0);
  const dates = companyRecords.map((r) => r.import_date).filter(Boolean).sort();
  const summary = companyRecords.length
    ? `${companyRecords.length} company-specific shipment record(s). Products: ${products.slice(0, 6).join('; ') || 'not stated'}. Origins: ${origins.slice(0, 6).join('; ') || 'not stated'}. HS codes: ${hsCodes.slice(0, 8).join(', ') || 'not stated'}. Declared value total: ${totalValue ? (totalValue / 100).toFixed(2) : 'not available'} ${companyRecords[0].currency || ''}. Date range: ${dates[0] || 'unknown'} to ${dates[dates.length - 1] || 'unknown'}.`
    : trade.available
      ? 'Company-level trade records exist but are not attached to this company record. Review the uploaded dataset.'
      : 'No company-specific import records are available. No purchasing activity is inferred.';
  if (companyRecords.length) {
    await ctx.tools['evidence.record']({
      companyId, claimType: 'import_activity',
      claim: `Licensed/uploaded company-specific trade data contains ${companyRecords.length} shipment record(s) for this company.`,
      classification: 'confirmed', confidence: Math.min(0.95, 0.5 + companyRecords.length * 0.03),
      sourceUrl: companyRecords[0].source_url || null, sourceTitle: companyRecords[0].source_title || 'Owner-uploaded licensed trade data',
      sourceType: 'trade_dataset', reliability: 'high', agent: 'import_intelligence',
    });
  } else {
    ctx.escalate('No company-level import evidence is available; qualification must rely on lower-confidence evidence.', { companyId, severity: 'info' });
  }
  ctx.decide(
    companyRecords.length ? 'Company-level trade evidence found' : 'No company-level trade evidence found',
    `Records: ${companyRecords.length}; market-level statistics: ${market.records?.length || 0}; national statistics are not attributed to this company.`,
    companyRecords.length ? 0.85 : 0.2, { type: 'company', id: companyId },
  );
  return {
    companyId,
    companySpecificRecords: companyRecords.length,
    products, origins, hsCodes,
    totalDeclaredValueCents: totalValue || null,
    currency: companyRecords[0]?.currency || null,
    dateRange: { from: dates[0] || null, to: dates[dates.length - 1] || null },
    marketLevelIndicators: market.records?.length || 0,
    marketDataWarning: market.warning || null,
    tradeDataStatus: trade.status,
    summary,
    confidence: companyRecords.length ? 0.85 : 0.1,
  };
}
