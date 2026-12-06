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
      const result = await ctx.tools['search.web']({ query: item.query, count: 10, gl: countryCode.toLowerCase(), hl: (market.market.languages || ['en'])[0] || 'en' });
      if (!result.available) break;
      const found = uniqueCandidateCompanies(result.results);
      for (const candidate of found) {
        candidates.push({ ...candidate, sourceType: 'web_search', sourceTitle: candidate.sourceTitle || item.query, discoveredFor: item.offering });
      }
      if (candidates.length >= maxToCreate * 2) break;
    }
  }

  const mapsSearched = [];
  let mapsFound = 0;
  if (!sourceRows.length && ctx.input.useMaps !== false && ctx.tools['search.maps']) {
    const configuredCities = Array.isArray(market.market.config?.cities) ? market.market.config.cities : [];
    const cities = (Array.isArray(ctx.input.cities) && ctx.input.cities.length ? ctx.input.cities : configuredCities).slice(0, 3);
    const mapTargets = offerings.length ? offerings.slice(0, 2) : [{ name: 'building materials', key: null }];
    const mapQueries = [];
    for (const offering of mapTargets) {
      if (cities.length) {
        for (const city of cities) mapQueries.push({ offering, city, query: `${offering.name} ${city}` });
      } else {
        mapQueries.push({ offering, city: null, query: `${market.market.name} ${offering.name} distributor` });
      }
    }
    for (const item of mapQueries.slice(0, 6)) {
      const result = await ctx.tools['search.maps']({
        query: item.query, count: 20, location: item.city ? `${item.city}, ${market.market.name}` : market.market.name,
        gl: countryCode.toLowerCase(), hl: (market.market.languages || ['en'])[0] || 'en',
      });
      mapsSearched.push({ query: item.query, city: item.city, offering: item.offering.name, available: result.available });
      if (!result.available) break;
      for (const place of result.results || []) {
        mapsFound += 1;
        const fallbackUrl = place.mapsUrl || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${place.name} ${place.address || ''}`)}`;
        candidates.push({
          name: place.name, website: place.website || null, description: place.category ? `Public Google Maps listing category: ${place.category}.` : 'Public Google Maps listing.',
          city: item.city, address: place.address || null, category: place.category || null, businessType: 'local_business',
          phone: place.phone || null, mapsUrl: fallbackUrl, rating: place.rating, reviewCount: place.reviewCount,
          googlePlaceId: place.placeId || null, sourceType: 'google_maps', sourceUrl: fallbackUrl,
          sourceTitle: `Google Maps keyword search: ${item.query}`, discoveredFor: item.offering,
          mapEvidence: true,
        });
      }
      if (candidates.length >= maxToCreate * 3) break;
    }
  }

  const created = [];
  const duplicates = [];
  for (const candidate of candidates) {
    if (created.length >= maxToCreate) break;
    if (!candidate.website && candidate.sourceType !== 'google_maps') { rejected.push({ reason: 'no_website', name: candidate.name }); continue; }
    try {
      const company = await ctx.tools['companies.create']({
        name: candidate.name, countryCode, city: candidate.city, website: candidate.website,
        description: candidate.description, category: candidate.category, businessType: candidate.businessType,
        address: candidate.address, phone: candidate.phone, mapsUrl: candidate.mapsUrl, rating: candidate.rating, reviewCount: candidate.reviewCount, googlePlaceId: candidate.googlePlaceId,
        sourceType: candidate.sourceType, sourceUrl: candidate.sourceUrl, sourceTitle: candidate.sourceTitle,
        tags: ['discovered', ...(candidate.discoveredFor ? [`offering:${candidate.discoveredFor.key}`] : [])],
      });
      await ctx.tools['evidence.record']({
        companyId: company.id, claimType: 'discovery_source',
        claim: candidate.mapEvidence
          ? `Public Google Maps listing: "${candidate.name}"${candidate.address ? ` at ${candidate.address}` : ''}${candidate.category ? `, category ${candidate.category}` : ''}${candidate.phone ? `, phone ${candidate.phone}` : ''}. Found while searching for${candidate.discoveredFor ? ` the target offering "${candidate.discoveredFor.name}"` : ' building-material businesses'}. This confirms the public listing, not purchasing intent or product fit.`
          : `Company candidate found via ${candidate.sourceType}${candidate.sourceTitle ? `: ${candidate.sourceTitle}` : ''}${candidate.discoveredFor ? ` while searching for the target offering "${candidate.discoveredFor.name}"` : ''}. Identity and product fit are not yet verified.`,
        classification: candidate.mapEvidence ? 'confirmed' : 'inferred', confidence: candidate.mapEvidence ? 0.65 : 0.4, sourceUrl: candidate.sourceUrl || candidate.website,
        sourceTitle: candidate.sourceTitle || candidate.name, sourceType: candidate.sourceType, reliability: candidate.mapEvidence ? 'medium' : 'low',
        agent: 'company_discovery',
      });
      created.push({ id: company.id, name: company.name, website: company.website, phone: company.phone, sourceType: candidate.sourceType });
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
    maps: { searches: mapsSearched, resultsFound: mapsFound, enabled: ctx.input.useMaps !== false },
    offeringsSearched: offerings.map((o) => ({ key: o.key, name: o.name })),
    note: 'Candidates remain unverified. No purchasing activity is inferred from discovery.',
  };
}
