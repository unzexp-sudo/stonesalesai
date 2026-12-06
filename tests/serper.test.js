import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { setupApp } from './helpers.js';

async function startFakeSerper() {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      let parsed = {};
      try { parsed = JSON.parse(body || '{}'); } catch { /* ignore */ }
      requests.push({ method: req.method, url: req.url, apiKey: req.headers['x-api-key'], body: parsed });
      res.setHeader('content-type', 'application/json');
      if (req.url === '/search') {
        res.end(JSON.stringify({ organic: [{ title: 'PT Lantai Nusantara', link: 'https://lantai.example.test', snippet: 'Floor tile distributor in Jakarta' }] }));
      } else if (req.url === '/maps') {
        res.end(JSON.stringify({
          places: [
            { title: 'PT Lantai Nusantara', address: 'Jl. Sudirman 1, Jakarta', phone: '+62 21 555 0101', website: 'https://lantai.example.test', type: 'Tile store', rating: 4.6, ratingCount: 32, placeId: 'place_floor_1' },
            { title: 'PT Aluminium Nusantara', address: 'Jl. Industri 2, Jakarta', phone: '+62 21 555 0102', website: null, type: 'Aluminium fabricator', rating: 4.4, ratingCount: 18, placeId: 'place_alu_1' },
          ],
        }));
      } else {
        res.statusCode = 404; res.end(JSON.stringify({ error: 'not found' }));
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, requests, close: () => new Promise((r) => server.close(r)) };
}

test('Serper web and Google Maps adapters normalize responses and discovery stores map businesses', async (t) => {
  const env = await setupApp({ name: 'serper' });
  const fake = await startFakeSerper();
  t.after(async () => { await fake.close(); await env.app.stop(); });
  const { configureIntegration } = await import('../src/integrations/registry.js');
  configureIntegration(env.db, 'search', {
    config: { provider: 'serper', baseUrl: fake.url, gl: 'id', hl: 'id' },
    secrets: { apiKey: 'serper-test-key' }, enabled: true,
  }, null);
  const { searchWeb, searchMaps } = await import('../src/integrations/search.js');
  const web = await searchWeb(env.db, 'floor tiles Jakarta', { count: 5, gl: 'id', hl: 'id' });
  assert.equal(web.length, 1);
  assert.equal(web[0].url, 'https://lantai.example.test');
  assert.equal(fake.requests.at(-1).apiKey, 'serper-test-key');
  assert.equal(fake.requests.at(-1).body.gl, 'id');
  const maps = await searchMaps(env.db, 'floor tiles Jakarta', { count: 5, location: 'Jakarta, Indonesia', gl: 'id', hl: 'id' });
  assert.equal(maps.length, 2);
  assert.equal(maps[0].phone, '+62 21 555 0101');
  assert.ok(maps[0].mapsUrl.includes('place_floor_1'));

  const result = (await env.client.post('/api/agents/company_discovery/run', {
    countryCode: 'ID', useMaps: true, cities: ['Jakarta'], limit: 5,
  })).json;
  assert.ok(result.output.discovered >= 1, JSON.stringify(result.output));
  const company = env.db.get("SELECT * FROM companies WHERE google_place_id = 'place_floor_1' OR google_place_id = 'place_alu_1' LIMIT 1");
  assert.ok(company);
  assert.ok(company.phone);
  assert.ok(company.maps_url);
});
