import test from 'node:test';
import assert from 'node:assert/strict';
import { setupApp, startWebsite, startFakeSmtp, activateEmailChannel, signWebhook, rawEmailPayload, uniqueName } from './helpers.js';

test('core workflow: discover, verify, enrich, qualify, outreach, inbound, reply, CRM', async (t) => {
  const env = await setupApp({ name: 'core' });
  const site = await startWebsite();
  const smtp = await startFakeSmtp();
  t.after(async () => { await site.close(); await smtp.close(); await env.app.stop(); });

  const companyName = 'PT Nusantara Industrial Supplies';
  const company = (await env.client.post('/api/companies', {
    name: companyName, countryCode: 'ID', website: site.baseUrl,
    businessType: 'distributor', category: 'stone cladding and construction supplies',
    description: 'Distributor of stone cladding, anchors and construction supplies for contractors.',
    sourceUrl: `${site.baseUrl}/about`,
  })).json.company;
  assert.ok(company.id);

  const verification = (await env.client.post(`/api/companies/${company.id}/verify`, {})).json;
  assert.equal(verification.output.status, 'verified');
  assert.ok(verification.output.nameMatch);

  const dm = (await env.client.post(`/api/companies/${company.id}/decision-makers`, {})).json;
  assert.ok(dm.output.created.length >= 1, 'named contact should be extracted');
  const contactId = dm.output.created[0].id;
  assert.equal(dm.output.created[0].name, 'Budi Santoso');

  const csv = 'Product: Stone Cladding Panel\nSpecification: 600x300x20mm\nPrice: USD 25.00\nMOQ: 100\nLead time: 21 days\n';
  const form = new FormData();
  form.append('file', new Blob([csv], { type: 'text/plain' }), 'catalogue.txt');
  form.append('title', 'Owner catalogue');
  form.append('docType', 'catalogue');
  form.append('confidentiality', 'internal');
  const upload = await env.client.request('POST', '/api/knowledge/documents', { form });
  const docId = upload.json.results[0].document.id;
  await env.client.post(`/api/knowledge/documents/${docId}/extract`, {});
  await env.client.post(`/api/knowledge/documents/${docId}/approve`, { force: true, notes: 'test review' });
  const product = (await env.client.post('/api/products', { name: 'Stone Cladding Panel', category: 'Stone cladding', description: 'Natural stone cladding panel', sourceDocumentId: docId, specs: { hs_code: '6802' } })).json.product;
  await env.client.patch(`/api/products/${product.id}`, { status: 'approved' });
  const priceList = (await env.client.post('/api/price-lists', { name: 'Export USD', currency: 'USD' })).json.priceList;
  await env.client.post(`/api/price-lists/${priceList.id}/prices`, { productId: product.id, minQuantity: 100, unitPriceCents: 2500, internalCostCents: 1500, floorPriceCents: 2000, maxDiscountPct: 5 });
  await env.client.post(`/api/price-lists/${priceList.id}/approve`, {});

  const importResult = await env.client.post(`/api/companies/${company.id}/imports`, {
    productDescription: 'Stone cladding panels', hsCode: '6802.10', originCountry: 'China', exporterName: 'Fujian Stone Export Co',
    importDate: '2026-10-01', valueCents: 5000000, currency: 'USD', quantity: 2000, quantityUnit: 'm2',
    sourceTitle: 'Licensed trade dataset (test fixture)', dataCoverage: 'Synthetic test fixture, not a real shipment',
  });
  assert.ok(importResult.json.record.id);

  const scored = (await env.client.post(`/api/companies/${company.id}/score`, {})).json;
  assert.ok(scored.output.score >= 70, `expected a high score, got ${scored.output.score}`);
  assert.ok(scored.output.criteria.catalogue_relevance.points > 0);
  const qualified = (await env.client.post(`/api/companies/${company.id}/qualify`, {})).json;
  assert.equal(qualified.output.status, 'qualified');

  const strategy = (await env.client.post(`/api/companies/${company.id}/strategy`, {})).json;
  assert.equal(strategy.output.blocked, undefined);
  assert.equal(strategy.output.strategy.channel, 'email');

  await activateEmailChannel(env.db, { smtpPort: smtp.port, secret: 'webhook-secret' });
  const outreach = (await env.client.post('/api/outreach/agent', { companyId: company.id, channel: 'email', contactId })).json;
  assert.equal(outreach.output.blocked, false);
  assert.equal(outreach.output.approvalRequired, true);
  const outreachId = outreach.output.outreachId;
  await env.client.post(`/api/outreach/${outreachId}/approve`, { sendNow: false });
  const sent = (await env.client.post(`/api/outreach/${outreachId}/send`, {})).json;
  assert.equal(sent.sent, true);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(smtp.messages.length, 1, 'SMTP should receive exactly one message');
  const decoded = smtp.decodedMessages()[0];
  assert.match(decoded.text, /Nusantara|Stone/);
  assert.match(decoded.headers, /List-Unsubscribe/i);

  const contact = env.db.get('SELECT * FROM contacts WHERE id = ?', contactId);
  const payload = rawEmailPayload({
    from: contact.email, subject: 'Re: catalogue and pricing',
    text: 'Thank you. Please send your catalogue and price for 500 units. We are interested.',
  });
  const raw = JSON.stringify(payload);
  const webhook = await env.client.request('POST', '/api/webhooks/email', {
    raw, headers: { 'content-type': 'application/json', 'x-stone-signature': signWebhook('webhook-secret', raw) },
  });
  assert.equal(webhook.json.matched, true);
  const convId = webhook.json.conversationId;
  const convoAgent = (await env.client.post('/api/agents/conversation_intelligence/run', { conversationId: convId })).json;
  assert.equal(convoAgent.output.draftCreated, true);
  assert.ok(convoAgent.output.messageId);

  const approvals = (await env.client.get('/api/approvals?status=pending')).json.approvals;
  const replyApproval = approvals.find((a) => a.entity_type === 'message');
  assert.ok(replyApproval, 'reply approval should exist');
  const approved = await env.client.post(`/api/approvals/${replyApproval.id}/decide`, { decision: 'approve', notes: 'reply approved', sendNow: true });
  assert.equal(approved.status, 200);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(smtp.messages.length, 2, 'reply should be sent through the real SMTP adapter');
  const stage = env.db.get("SELECT o.stage_key FROM opportunities o WHERE o.company_id = ? ORDER BY o.updated_at DESC LIMIT 1", company.id);
  assert.ok(['responded', 'interested', 'requirements_collected', 'quotation_requested'].includes(stage.stage_key));
  const activityCount = env.db.get('SELECT COUNT(*) AS c FROM activities WHERE company_id = ?', company.id).c;
  assert.ok(activityCount > 10, 'full activity history should be recorded');
  const policy = env.db.get("SELECT * FROM policy_decisions WHERE contact_id = ? ORDER BY created_at DESC LIMIT 1", contactId);
  assert.ok(policy);
});
