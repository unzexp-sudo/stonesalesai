import { AppError } from '../util/validate.js';
import { getIntegrationRuntime, setIntegrationStatus } from './registry.js';
import { logger } from '../util/logger.js';

async function requestJson(url, { method = 'GET', headers = {}, body = undefined, timeoutMs = 15000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method, headers: { Accept: 'application/json', ...headers }, body,
      signal: controller.signal,
    });
    const text = await response.text();
    let json;
    try { json = JSON.parse(text); } catch { throw new AppError(502, 'search_bad_response', 'Search provider returned invalid JSON'); }
    if (!response.ok) throw new AppError(502, 'search_failed', `Search provider HTTP ${response.status}: ${text.slice(0, 300)}`);
    return json;
  } catch (error) {
    if (error.name === 'AbortError') throw new AppError(504, 'search_timeout', 'Search provider timed out');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function runtimeOrThrow(db, purpose = 'Web search') {
  const integration = getIntegrationRuntime(db, 'search');
  if (!integration || !integration.enabled) {
    throw new AppError(503, 'search_not_configured', `No permitted web search provider is configured. Configure Search in Integrations before using ${purpose}.`);
  }
  const provider = integration.config.provider;
  const apiKey = integration.credentials.apiKey;
  if (!provider || !apiKey) throw new AppError(503, 'search_not_configured', 'Search provider credentials are missing.');
  return { integration, provider, apiKey };
}

export function searchConfigured(db) {
  const integration = getIntegrationRuntime(db, 'search');
  if (!integration || !integration.enabled) return false;
  return Boolean(integration.config.provider && integration.credentials.apiKey);
}

function serperBase(integration) {
  return String(integration.config.baseUrl || 'https://google.serper.dev').replace(/\/$/, '');
}

function normalizeCountry(value, fallback = 'us') {
  const code = String(value || '').toLowerCase();
  return /^[a-z]{2}$/.test(code) ? code : fallback;
}

export async function searchWeb(db, query, { count = 10, gl = null, hl = null } = {}) {
  const { integration, provider, apiKey } = runtimeOrThrow(db, 'web search');
  const limit = Math.min(Math.max(Number(count) || 10, 1), 20);
  let results = [];
  try {
    if (provider === 'serper') {
      const data = await requestJson(`${serperBase(integration)}/search`, {
        method: 'POST',
        headers: { 'X-API-KEY': apiKey, 'content-type': 'application/json' },
        body: JSON.stringify({ q: query, num: limit, gl: normalizeCountry(gl, integration.config.gl || 'us'), hl: hl || integration.config.hl || 'en' }),
      });
      results = (data.organic || []).map((r) => ({ title: r.title, url: r.link, description: r.snippet, position: r.position, source: 'serper' }));
    } else if (provider === 'brave') {
      const url = new URL('https://api.search.brave.com/res/v1/web/search');
      url.searchParams.set('q', query);
      url.searchParams.set('count', String(limit));
      const data = await requestJson(url, { headers: { 'X-Subscription-Token': apiKey } });
      results = (data.web?.results || []).map((r) => ({ title: r.title, url: r.url, description: r.description, source: 'brave' }));
    } else if (provider === 'google') {
      const cx = integration.config.cx;
      if (!cx) throw new AppError(503, 'search_not_configured', 'Google Programmable Search requires a cx search engine ID.');
      const url = new URL('https://www.googleapis.com/customsearch/v1');
      url.searchParams.set('key', apiKey);
      url.searchParams.set('cx', cx);
      url.searchParams.set('q', query);
      url.searchParams.set('num', String(Math.min(limit, 10)));
      const data = await requestJson(url);
      results = (data.items || []).map((r) => ({ title: r.title, url: r.link, description: r.snippet, source: 'google' }));
    } else if (provider === 'serpapi') {
      const url = new URL('https://serpapi.com/search.json');
      url.searchParams.set('engine', 'google');
      url.searchParams.set('q', query);
      url.searchParams.set('api_key', apiKey);
      url.searchParams.set('num', String(limit));
      const data = await requestJson(url);
      results = (data.organic_results || []).map((r) => ({ title: r.title, url: r.link, description: r.snippet, source: 'serpapi' }));
    } else if (provider === 'bing') {
      const url = new URL('https://api.bing.microsoft.com/v7.0/search');
      url.searchParams.set('q', query);
      url.searchParams.set('count', String(limit));
      const data = await requestJson(url, { headers: { 'Ocp-Apim-Subscription-Key': apiKey } });
      results = (data.webPages?.value || []).map((r) => ({ title: r.name, url: r.url, description: r.snippet, source: 'bing' }));
    } else {
      throw new AppError(503, 'search_not_configured', `Unsupported search provider: ${provider}`);
    }
    return results.filter((r) => r.url && /^https?:\/\//.test(r.url)).slice(0, limit);
  } catch (error) {
    logger.error('Search provider failed', { provider, error });
    setIntegrationStatus(db, 'search', 'error', { error: error.message });
    if (error instanceof AppError) throw error;
    throw new AppError(502, 'search_failed', 'Search provider request failed');
  }
}

export async function searchMaps(db, query, { count = 20, location = null, gl = null, hl = null } = {}) {
  const { integration, provider, apiKey } = runtimeOrThrow(db, 'Google Maps discovery');
  if (provider !== 'serper') {
    throw new AppError(503, 'maps_not_configured', 'Google Maps keyword discovery currently requires the Serper provider. Select Serper in Integrations and add the same API key.');
  }
  const limit = Math.min(Math.max(Number(count) || 20, 1), 20);
  try {
    const body = {
      q: query,
      gl: normalizeCountry(gl, integration.config.gl || 'us'),
      hl: hl || integration.config.hl || 'en',
    };
    if (location) body.location = location;
    const data = await requestJson(`${serperBase(integration)}/maps`, {
      method: 'POST',
      headers: { 'X-API-KEY': apiKey, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const places = Array.isArray(data.places) ? data.places : [];
    return places.slice(0, limit).map((place) => {
      const placeId = place.placeId || place.place_id || null;
      const cid = place.cid || null;
      const mapsUrl = placeId ? `https://www.google.com/maps/place/?q=place_id:${encodeURIComponent(placeId)}`
        : cid ? `https://maps.google.com/?cid=${encodeURIComponent(cid)}`
          : null;
      return {
        name: place.title || place.name || null,
        address: place.address || null,
        phone: place.phoneNumber || place.phone || null,
        website: place.website || null,
        category: place.type || place.category || (Array.isArray(place.types) ? place.types[0] : null),
        rating: place.rating ?? null,
        reviewCount: place.ratingCount ?? place.reviews ?? place.userRatingCount ?? null,
        latitude: place.latitude ?? null,
        longitude: place.longitude ?? null,
        placeId,
        cid,
        mapsUrl,
        source: 'serper_maps',
      };
    }).filter((place) => place.name);
  } catch (error) {
    logger.error('Google Maps search failed', { provider, error });
    setIntegrationStatus(db, 'search', 'error', { error: error.message });
    if (error instanceof AppError) throw error;
    throw new AppError(502, 'maps_failed', 'Google Maps search request failed');
  }
}

export async function testSearch(db) {
  const { provider } = runtimeOrThrow(db, 'search test');
  const results = await searchWeb(db, 'industrial distributor Indonesia', { count: 3, gl: 'id', hl: 'en' });
  let maps = null;
  if (provider === 'serper') {
    try {
      maps = await searchMaps(db, 'floor tiles Jakarta', { count: 2, location: 'Jakarta, Indonesia', gl: 'id', hl: 'id' });
    } catch (error) {
      maps = { error: error.message };
    }
  }
  return { ok: true, provider, resultCount: results.length, sample: results.slice(0, 2), maps };
}
