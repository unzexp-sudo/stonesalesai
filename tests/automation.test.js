import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setupApp, startFakeSmtp, activateEmailChannel, uniqueName } from './helpers.js';

async function seedQualified(env) {
  const { recordEvidence, markVerified } = await import('../src/domain/companies.js');
  const company = (await env.client.post('/api/companies', {
    name: uniqueName('PT Automation Buyer'), countryCode: 'ID', businessType: 'distributor',
    category: 'stone cladding', description: 'Distributor of stone cladding and construction products.',
    sourceUrl: 'https://example.test/about',
  })).json.company;
  recordEvidence(env.db, { companyId: company.id, claimType: 'business_description', claim: 'Distributor of stone cladding.', classification: 'confirmed', confidence: 0.9, sourceUrl: 'https://example.test/about', sourceTitle: 'About', reliability: 'high' });
  markVerified(env.db, company.id, { status: 'verified', notes: 'test' });
  const contact = (await env.client.post(`/api/companies/${company.id}/contacts`, { name: 'Ayu Putri', position: 'Purchasing Manager', email: 'ayu@example.test', roleType: 'procurement', classification: 'confirmed', confidence: 0.9, sourceUrl: 'https://example.test/contact' })).json.contact;
  const product = (await env.client.post('/api/products', { name: 'Stone Cladding', category: 'stone cladding', description: 'Panel' })).json.product;
  await env.client.patch(`/api/products/${product.id}`, { status: 'approved' });
  const list = (await env.client.post('/api/price-lists', { name: 'USD' })).json.priceList;
  await env.client.post(`/api/price-lists/${list.id}/prices`, { productId: product.id, minQuantity: 1, unitPriceCents: 5000, internalCostCents: 3000, floorPriceCents: 4500 });
  await env.client.post(`/api/price-lists/${list.id}/approve`, {});
  await env.client.post(`/api/companies/${company.id}/imports`, { productDescription: 'Stone cladding', hsCode: '6802', originCountry: 'China', valueCents: 2000000, currency: 'USD', sourceTitle: 'Test license' });
  await env.client.post(`/api/companies/${company.id}/score`, {});
  await env.client.post(`/api/companies/${company.id}/qualify`, {});
  await env.client.post(`/api/companies/${company.id}/strategy`, {});
  return { company, contact, product };
}

test('follow-up intelligence creates an approved-gated draft and stops after reply', async (t) => {
  const env = await setupApp({ name: 'followup' });
  const smtp = await startFakeSmtp();
  t.after(async () => { await smtp.close(); await env.app.stop(); });
  const { company, contact } = await seedQualified(env);
  await activateEmailChannel(env.db, { smtpPort: smtp.port });
  const outreach = (await env.client.post('/api/outreach/agent', { companyId: company.id, channel: 'email', contactId: contact.id })).json;
  await env.client.post(`/api/outreach/${outreach.output.outreachId}/approve`, {});
  await env.client.post(`/api/outreach/${outreach.output.outreachId}/send`, {});
  assert.equal(smtp.messages.length, 1);
  const fourDaysAgo = new Date(Date.now() - 4 * 86400_000).toISOString();
  env.db.run('UPDATE outreach SET sent_at = ?, created_at = ? WHERE id = ?', fourDaysAgo, new Date(Date.now() - 5 * 86400_000).toISOString(), outreach.output.outreachId);
  env.db.run('UPDATE messages SET sent_at = ? WHERE id = (SELECT message_id FROM outreach WHERE id = ?)', fourDaysAgo, outreach.output.outreachId);
  const follow = (await env.client.post('/api/agents/followup_intelligence/run', { limit: 10 })).json;
  assert.ok(follow.output.generated >= 1, JSON.stringify(follow.output));
  assert.equal(smtp.messages.length, 1, 'follow-up agent must not send');
  const pending = env.db.get("SELECT * FROM outreach WHERE contact_id = ? AND status = 'pending_approval'", contact.id);
  assert.ok(pending);
  const inbound = await env.client.request('POST', '/api/webhooks/email', {
    raw: JSON.stringify({ from: contact.email, subject: 'Re: follow up', text: 'Yes, please send details.', messageId: '<followup-reply@test>', provider: 'test' }),
    headers: { 'content-type': 'application/json', 'x-stone-signature': (await import('./helpers.js')).signWebhook('webhook-secret', JSON.stringify({ from: contact.email, subject: 'Re: follow up', text: 'Yes, please send details.', messageId: '<followup-reply@test>', provider: 'test' })) },
  });
  assert.equal(inbound.json.matched, true);
  const follow2 = (await env.client.post('/api/agents/followup_intelligence/run', { limit: 10 })).json;
  assert.equal(follow2.output.generated, 0);
});

test('outbox and job runner process real queued work exactly once', async (t) => {
  const env = await setupApp({ name: 'jobs' });
  t.after(() => env.app.stop());
  const company = (await env.client.post('/api/companies', { name: uniqueName('PT Queue Buyer'), countryCode: 'ID' })).json.company;
  const { processOutboxBatch, dispatchJob } = await import('../src/jobs/worker.js');
  const { claimNextJob, completeJob } = await import('../src/jobs/queue.js');
  const processed = processOutboxBatch(env.db);
  assert.ok(processed >= 1);
  const job = env.db.get("SELECT * FROM jobs WHERE type = 'agent.run' AND status = 'queued' ORDER BY created_at LIMIT 1");
  assert.ok(job);
  const claimed = claimNextJob(env.db, 'test-worker');
  assert.ok(claimed);
  await dispatchJob(env.db, claimed);
  completeJob(env.db, claimed.id);
  const completed = env.db.get('SELECT * FROM jobs WHERE id = ?', claimed.id);
  assert.equal(completed.status, 'completed');
  const runs = env.db.get("SELECT COUNT(*) AS c FROM agent_runs WHERE agent_key = 'lead_scoring'").c;
  assert.ok(runs >= 1);
  const duplicate = claimNextJob(env.db, 'test-worker');
  assert.ok(!duplicate || duplicate.id !== claimed.id);
});

test('market research records gaps instead of inventing evidence', async (t) => {
  const env = await setupApp({ name: 'market' });
  t.after(() => env.app.stop());
  const result = (await env.client.post('/api/agents/market_research/run', { countryCode: 'ID' })).json;
  assert.equal(result.output.sourceCount, 0);
  assert.ok(result.output.gaps.length >= 1);
  assert.ok(result.escalations.length >= 1);
  const brief = env.db.get('SELECT * FROM market_briefs ORDER BY created_at DESC LIMIT 1');
  assert.ok(brief);
});

test('company discovery from owner-supplied rows deduplicates and does not invent import evidence', async (t) => {
  const env = await setupApp({ name: 'discovery' });
  t.after(() => env.app.stop());
  const rows = [
    { name: 'PT Sumber Batu', website: 'https://sumberbatu.example.test', city: 'Surabaya', category: 'stone distributor' },
    { name: 'PT Sumber Batu', website: 'https://sumberbatu.example.test', city: 'Surabaya', category: 'stone distributor' },
  ];
  const result = (await env.client.post('/api/agents/company_discovery/run', { countryCode: 'ID', rows, limit: 5 })).json;
  assert.equal(result.output.discovered, 1);
  assert.equal(result.output.duplicates.length, 1);
  const company = env.db.get('SELECT * FROM companies WHERE name = ?', 'PT Sumber Batu');
  const imports = env.db.get('SELECT COUNT(*) AS c FROM import_records WHERE company_id = ?', company.id).c;
  assert.equal(imports, 0);
});

test('agent hourly limit blocks excessive execution', async (t) => {
  const env = await setupApp({ name: 'limits' });
  t.after(() => env.app.stop());
  env.db.run("UPDATE agent_definitions SET max_runs_per_hour = 1 WHERE key = 'lead_scoring'");
  const company = (await env.client.post('/api/companies', { name: uniqueName('PT Limit Buyer'), countryCode: 'ID' })).json.company;
  await env.client.post(`/api/companies/${company.id}/score`, {});
  const second = await env.client.post(`/api/companies/${company.id}/score`, {}, { treatError: true });
  assert.equal(second.status, 429);
});

test('parse MIME email and PDF extraction primitives', async () => {
  const { parseEmail } = await import('../src/integrations/channels/imap.js');
  const raw = Buffer.from('From: "Budi" <budi@example.test>\r\nTo: sales@stone.test\r\nSubject: =?UTF-8?B?VGVzdCByZXBseQ==?=\r\nMessage-ID: <m1@example.test>\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\nSGVsbG8gZnJvbSB0aGUgYnV5ZXIu\r\n');
  const email = parseEmail(raw);
  assert.equal(email.from, 'budi@example.test');
  assert.equal(email.subject, 'Test reply');
  assert.match(email.body, /Hello from the buyer/);
  const { extractPdf } = await import('../src/ingest/extract.js');
  const stream = Buffer.from('BT /F1 12 Tf (Hello PDF buyer) Tj ET');
  const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n1 0 obj\n<< /Length ' + stream.length + ' >>\nstream\n'), stream, Buffer.from('\nendstream\nendobj\n%%EOF')]);
  const result = extractPdf(pdf);
  assert.match(result.text, /Hello PDF buyer/);
});

test('approved documents can be attached to an email and arrive via multipart', async (t) => {
  const env = await setupApp({ name: 'attachment' });
  const smtp = await startFakeSmtp();
  t.after(async () => { await smtp.close(); await env.app.stop(); });
  const { company, contact } = await seedQualified(env);
  const form = new FormData();
  form.append('file', new Blob(['Approved company catalogue\nProduct: Stone Cladding Panel\n'], { type: 'text/plain' }), 'catalogue.txt');
  form.append('title', 'Approved catalogue');
  form.append('docType', 'catalogue');
  form.append('confidentiality', 'internal');
  const upload = (await env.client.request('POST', '/api/knowledge/documents', { form })).json.results[0];
  await env.client.post(`/api/knowledge/documents/${upload.document.id}/extract`, {});
  await env.client.post(`/api/knowledge/documents/${upload.document.id}/approve`, { force: true, notes: 'test review' });
  await activateEmailChannel(env.db, { smtpPort: smtp.port });
  const outreach = (await env.client.post('/api/outreach/agent', { companyId: company.id, channel: 'email', contactId: contact.id })).json;
  const attach = await env.client.post(`/api/messages/${outreach.output.messageId}/attachments`, { documentId: upload.document.id });
  assert.equal(attach.status, 201);
  await env.client.post(`/api/outreach/${outreach.output.outreachId}/approve`, {});
  const sent = (await env.client.post(`/api/outreach/${outreach.output.outreachId}/send`, {})).json;
  assert.equal(sent.sent, true);
  assert.equal(smtp.messages.length, 1);
  assert.match(smtp.messages[0], /multipart\/mixed/i);
  assert.match(smtp.messages[0], /catalogue\.txt/i);
});
