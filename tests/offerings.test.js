import test from 'node:test';
import assert from 'node:assert/strict';
import { setupApp, uniqueName } from './helpers.js';

async function makeFitCompany(env, description) {
  const { recordEvidence, markVerified } = await import('../src/domain/companies.js');
  const company = (await env.client.post('/api/companies', {
    name: uniqueName('PT Fit Buyer'), countryCode: 'ID', businessType: 'distributor',
    category: 'construction products', description, sourceUrl: 'https://fit.example.test/about',
  })).json.company;
  recordEvidence(env.db, { companyId: company.id, claimType: 'business_description', claim: description, classification: 'confirmed', confidence: 0.9, sourceUrl: 'https://fit.example.test/about', sourceTitle: 'About', reliability: 'high' });
  markVerified(env.db, company.id, { status: 'verified', notes: 'test' });
  const contact = (await env.client.post(`/api/companies/${company.id}/contacts`, { name: 'Rudi Hartono', position: 'Procurement Manager', email: `rudi-${company.id}@example.test`, roleType: 'procurement', classification: 'confirmed', confidence: 0.9, sourceUrl: 'https://fit.example.test/contact' })).json.contact;
  await env.client.post(`/api/companies/${company.id}/imports`, { productDescription: description, hsCode: '6907', originCountry: 'China', valueCents: 3000000, currency: 'USD', sourceTitle: 'Licensed test fixture' });
  const scored = (await env.client.post(`/api/companies/${company.id}/score`, {})).json;
  const qualified = (await env.client.post(`/api/companies/${company.id}/qualify`, {})).json;
  const strategy = (await env.client.post(`/api/companies/${company.id}/strategy`, {})).json;
  const outreach = (await env.client.post('/api/outreach/agent', { companyId: company.id, channel: 'email', contactId: contact.id })).json;
  return { company, contact, scored: scored.output, qualified: qualified.output, strategy: strategy.output, outreach: outreach.output };
}

test('offering fit ranks multi-category buyers higher than single-category buyers', async (t) => {
  const env = await setupApp({ name: 'fit-ranking' });
  t.after(() => env.app.stop());
  const single = await makeFitCompany(env, 'Distributor of floor tiles for contractors and retailers.');
  const multi = await makeFitCompany(env, 'Distributor of floor tiles and aluminium building systems for contractors and project developers.');
  assert.equal(single.qualified.offeringFit.fitLevel, 'single');
  assert.equal(multi.qualified.offeringFit.fitLevel, 'multi');
  assert.equal(single.qualified.status, 'qualified');
  assert.equal(multi.qualified.status, 'qualified');
  assert.ok(single.scored.criteria.catalogue_relevance.points < multi.scored.criteria.catalogue_relevance.points, `${single.scored.criteria.catalogue_relevance.points} !< ${multi.scored.criteria.catalogue_relevance.points}`);
  assert.ok(multi.scored.score > single.scored.score, `${multi.scored.score} !> ${single.scored.score}`);
  assert.match(single.outreach.preview, /floor/i);
  assert.match(single.outreach.preview, /aluminium/i);
  assert.match(single.outreach.preview, /not assuming/i);
  assert.match(multi.outreach.preview, /floor/i);
  assert.match(multi.outreach.preview, /aluminium/i);
  assert.match(multi.outreach.preview, /both/i);
});

test('offerings are configurable and fit can be evaluated through the API', async (t) => {
  const env = await setupApp({ name: 'offerings-api' });
  t.after(() => env.app.stop());
  const list = (await env.client.get('/api/offerings')).json.offerings;
  assert.ok(list.some((o) => o.key === 'floor_tiles'));
  assert.ok(list.some((o) => o.key === 'aluminium_building_systems'));
  const created = (await env.client.post('/api/offerings', {
    name: 'Sanitary ware', key: 'sanitary_ware', keywords: ['sanitary ware', 'bathroom'], pitchAngle: 'Ask about bathroom projects.',
  })).json.offering;
  assert.equal(created.key, 'sanitary_ware');
  const company = (await env.client.post('/api/companies', { name: uniqueName('PT Config Buyer'), countryCode: 'ID', description: 'Distributor of bathroom and sanitary ware.' })).json.company;
  const fit = (await env.client.post(`/api/companies/${company.id}/offering-fit/evaluate`, {})).json.fit;
  assert.ok(fit.all.some((f) => f.key === 'sanitary_ware' && ['strong', 'possible'].includes(f.fit)));
  const detail = (await env.client.get(`/api/companies/${company.id}`)).json.company;
  assert.ok(detail.offering_fit);
  assert.ok(detail.available_offerings.length >= 3);
});
