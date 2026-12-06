import { candidateFromSearchResult, uniqueCandidateCompanies, cleanFact } from '../helpers.js';

const DEFAULT_QUERIES = [
  'industrial products importer distributor',
  'wholesale distributor building materials',
  'manufacturing company procurement',
];

export default async function companyDiscovery(ctx) {
  const countryCode = String(ctx.input.countryCode || '').toUpperCase();
  if (!countryCode) throw new Error('countryCode is required');
  const market = await ctx.tools['market.profile']({ countryCode });
  const offerings = ctx.tools['offerings.list'] ? await ctx.tools['offerings.list']() : [];
  const capacity = await ctx.tools['research.capacity']();
  let campaign = null;
  let countryRemaining = capacity.remaining;
  if (ctx.input.campaignId && ctx.tools['campaigns.get']) {
    campaign = await ctx.tools['campaigns.get']({ campaignId: ctx.input.campaignId });
    if (campaign) {
      const perCountry = Number(campaign.perCountry?.[countryCode]);
      if (Number.isFinite(perCountry) && perCountry > 0) {
        countryRemaining = Math.max(0, perCountry - (capacity.byCountry?.[countryCode] || 0));
      }
    }
  }
  const maxToCreate = Math.min(
    Number(ctx.input.limit) || 15,
    countryRemaining,
    Number(ctx.input.maxPerRun) || 20,
  );
  if (maxToCreate <= 0) {
    return { companyId: null, discovered: 0, reason: 'daily_target_reached', capacity, countryCode };
  }

  const candidates = [];
  const rejected = [];
  const sourceRows = Array.isArray(ctx.input.rows) ? ctx.input.rows : [];
  for (const row of sourceRows.slice(0, 200)) {
    const name = cleanFact(row.name || row.companyName || row.company, 250);
    if (!name) { rejected.push({ reason: 'missing_name', row }); continue; }
    const country = String(row.countryCode || row.country || countryCode).toUpperCase();
    if (country !== countryCode) { rejected.push({ reason: 'wrong_country', name }); continue; }
    candidates.push({
      name, website: row.website || null, description: row.description || null,
      city: row.city || null, category: row.category || null, businessType: row.businessType || null,
      sourceType: ctx.input.sourceType || 'csv_import', sourceUrl: row.sourceUrl || ctx.input.sourceUrl || null,
      sourceTitle: row.sourceTitle || 'Owner-supplied discovery list',
    });
  }

  if (!sourceRows.length && ctx.tools['search.web']) {
    const queries = Array.isArray(ctx.input.queries) && ctx.input.queries.length
      ? ctx.input.queries.slice(0, 8).map((q) => ({ query: q, offering: null }))
      : [
        ...DEFAULT_QUERIES.map((q) => ({ query: `${market.market.name} ${q}`, offering: null })),
        ...offerings.slice(0, 4).map((o) => ({ query: `${market.market.name} ${o.name} importer distributor`, offering: o })),
      ];
    for (const item of queries) {
      const result = await ctx.tools['search.web']({ query: item.query, count: 10 });
      if (!result.available) break;
      const found = uniqueCandidateCompanies(result.results);
      for (const candidate of found) {
        candidates.push({ ...candidate, sourceType: 'web_search', sourceTitle: candidate.sourceTitle || item.query, discoveredFor: item.offering });
      }
      if (candidates.length >= maxToCreate * 2) break;
    }
  }

  const created = [];
  const duplicates = [];
  for (const candidate of candidates) {
    if (created.length >= maxToCreate) break;
    if (!candidate.website) { rejected.push({ reason: 'no_website', name: candidate.name }); continue; }
    try {
      const company = await ctx.tools['companies.create']({
        name: candidate.name, countryCode, city: candidate.city, website: candidate.website,
        description: candidate.description, category: candidate.category, businessType: candidate.businessType,
        sourceType: candidate.sourceType, sourceUrl: candidate.sourceUrl, sourceTitle: candidate.sourceTitle,
        tags: ['discovered', ...(candidate.discoveredFor ? [`offering:${candidate.discoveredFor.key}`] : [])],
      });
      await ctx.tools['evidence.record']({
        companyId: company.id, claimType: 'discovery_source',
        claim: `Company candidate found via ${candidate.sourceType}${candidate.sourceTitle ? `: ${candidate.sourceTitle}` : ''}${candidate.discoveredFor ? ` while searching for the target offering "${candidate.discoveredFor.name}"` : ''}. Identity and product fit are not yet verified.`,
        classification: 'inferred', confidence: 0.4, sourceUrl: candidate.sourceUrl || candidate.website,
        sourceTitle: candidate.sourceTitle || candidate.name, sourceType: candidate.sourceType, reliability: 'low',
        agent: 'company_discovery',
      });
      created.push({ id: company.id, name: company.name, website: company.website });
      ctx.decide(`Discovered candidate ${company.name}`, `Source: ${candidate.sourceType}; unverified by design`, 0.4, { type: 'company', id: company.id });
    } catch (error) {
      if (error.code === 'conflict') duplicates.push({ name: candidate.name, candidates: error.details?.duplicates?.length || 0 });
      else rejected.push({ reason: error.message, name: candidate.name });
    }
  }

  if (!created.length) {
    ctx.escalate('Company discovery produced no new companies. This may be due to no search provider, all duplicates, or invalid source rows.', {
      severity: 'warning', detail: { countryCode, rejected: rejected.slice(0, 10), duplicates: duplicates.slice(0, 10) },
    });
  }
  return {
    companyId: created[0]?.id || null,
    countryCode,
    discovered: created.length,
    companies: created,
    duplicates,
    rejected: rejected.slice(0, 30),
    capacity,
    searchConfigured: Boolean(ctx.tools['search.web']),
    offeringsSearched: offerings.map((o) => ({ key: o.key, name: o.name })),
    note: 'Candidates remain unverified. No purchasing activity is inferred from discovery.',
  };
}
