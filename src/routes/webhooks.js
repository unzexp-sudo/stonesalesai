import crypto from 'node:crypto';
import { safeEqual } from '../util/crypto.js';
import { getIntegrationRuntime, setIntegrationStatus } from '../integrations/registry.js';
import { findContactForInbound, recordInbound, markMessageStatus } from '../domain/messaging.js';
import { addAlert, audit } from '../db/index.js';
import { id, now } from '../util/ids.js';
import { logger } from '../util/logger.js';
import { ok } from './helpers.js';
import { sendText } from '../http/respond.js';

function verifyMetaSignature(rawBody, header, appSecret) {
  if (!header || !appSecret || !rawBody) return false;
  const expected = `sha256=${crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex')}`;
  return safeEqual(header, expected);
}

function storeWebhook(db, { provider, externalId, valid, payload }) {
  const existing = db.get('SELECT * FROM webhook_events WHERE provider = ? AND external_id = ?', provider, externalId);
  if (existing) return { duplicate: true, event: existing };
  const eventId = id('whk');
  db.insert('webhook_events', {
    id: eventId, provider, external_id: externalId, signature_valid: valid ? 1 : 0,
    payload_json: JSON.stringify(payload), status: 'received', error: null,
    received_at: now(), processed_at: null,
  });
  return { duplicate: false, event: db.get('SELECT * FROM webhook_events WHERE id = ?', eventId) };
}

function handleWhatsApp(db, body) {
  const processed = { messages: 0, statuses: 0, unmatched: 0 };
  for (const entry of body.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      for (const message of value.messages || []) {
        const from = message.from;
        let text = message.text?.body || message.button?.text || message.interactive?.button_reply?.title || message.interactive?.list_reply?.title || '';
        if (!text) text = `[${message.type || 'unsupported'} message received; media/text not extracted]`;
        const contact = findContactForInbound(db, { channel: 'whatsapp', address: from });
        if (contact) {
          const company = db.get('SELECT * FROM companies WHERE id = ?', contact.company_id);
          recordInbound(db, {
            channel: 'whatsapp', fromAddress: from, body: text, externalId: message.id,
            externalThreadId: from, contact, company, language: null,
            meta: { type: message.type, profileName: value.contacts?.[0]?.profile?.name || null, mediaId: message.image?.id || message.document?.id || null },
            receivedAt: message.timestamp ? new Date(Number(message.timestamp) * 1000).toISOString() : now(),
          });
          processed.messages += 1;
        } else {
          processed.unmatched += 1;
          addAlert(db, { severity: 'warning', type: 'inbound.unmatched', message: `Unmatched WhatsApp message from +${from}. Link the sender to a CRM contact before replying.`, entityType: 'channel', entityId: 'whatsapp' });
        }
      }
      for (const status of value.statuses || []) {
        markMessageStatus(db, { externalId: status.id, channel: 'whatsapp', status: status.status, error: status.errors?.[0]?.title || null, timestamp: status.timestamp });
        processed.statuses += 1;
      }
    }
  }
  return processed;
}

function handleInstagram(db, body) {
  const processed = { messages: 0, statuses: 0, unmatched: 0 };
  for (const entry of body.entry || []) {
    for (const event of entry.messaging || []) {
      if (event.message?.is_echo) continue;
      const senderId = event.sender?.id;
      const text = event.message?.text || (event.message?.attachments?.length ? '[Instagram attachment received; content not extracted]' : '');
      if (!senderId || !text) continue;
      const contact = findContactForInbound(db, { channel: 'instagram', address: senderId, externalId: senderId });
      if (contact) {
        const company = db.get('SELECT * FROM companies WHERE id = ?', contact.company_id);
        recordInbound(db, {
          channel: 'instagram', fromAddress: senderId, body: text, externalId: event.message.mid || `ig:${event.timestamp}`,
          externalThreadId: senderId, contact, company,
          meta: { igsid: senderId, attachments: event.message.attachments || [] },
          receivedAt: event.timestamp ? new Date(Number(event.timestamp)).toISOString() : now(),
        });
        processed.messages += 1;
      } else {
        processed.unmatched += 1;
        addAlert(db, { severity: 'warning', type: 'inbound.unmatched', message: `Unmatched Instagram message from IGSID ${senderId}. Link the sender to a CRM contact before replying.`, entityType: 'channel', entityId: 'instagram' });
      }
    }
  }
  return processed;
}

export function register(router, { db }) {
  router.get('/api/webhooks/whatsapp', async (ctx) => {
    const runtime = getIntegrationRuntime(db, 'whatsapp');
    if (!runtime) return ok(ctx, { error: 'not_configured' }, 404);
    const mode = ctx.query['hub.mode'];
    const token = ctx.query['hub.verify_token'];
    const challenge = ctx.query['hub.challenge'];
    if (mode !== 'subscribe' || !token || !runtime.credentials.verifyToken || !safeEqual(token, runtime.credentials.verifyToken)) {
      return ok(ctx, { error: 'verification_failed' }, 403);
    }
    return sendText(ctx.res, 200, String(challenge || ''));
  }, { public: true });

  router.post('/api/webhooks/whatsapp', async (ctx) => {
    const runtime = getIntegrationRuntime(db, 'whatsapp');
    if (!runtime || !runtime.credentials.appSecret) return ok(ctx, { error: 'not_configured' }, 503);
    const valid = verifyMetaSignature(ctx.rawBody, ctx.req.headers['x-hub-signature-256'], runtime.credentials.appSecret);
    const body = ctx.body || {};
    const externalId = `wa:${crypto.createHash('sha256').update(ctx.rawBody || Buffer.alloc(0)).digest('hex')}`;
    const stored = storeWebhook(db, { provider: 'whatsapp', externalId, valid, payload: body });
    if (!valid) {
      audit(db, { actorType: 'anonymous', action: 'webhook.invalid_signature', entityType: 'webhook', entityId: stored.event.id, ip: ctx.ip });
      return ok(ctx, { error: 'invalid_signature' }, 401);
    }
    if (stored.duplicate) return ok(ctx, { received: true, duplicate: true });
    try {
      const processed = handleWhatsApp(db, body);
      db.run("UPDATE webhook_events SET status = 'processed', processed_at = ? WHERE id = ?", now(), stored.event.id);
      return ok(ctx, { received: true, processed });
    } catch (error) {
      logger.error('WhatsApp webhook processing failed', { error });
      db.run("UPDATE webhook_events SET status = 'failed', error = ? WHERE id = ?", String(error.message).slice(0, 1000), stored.event.id);
      setIntegrationStatus(db, 'whatsapp', 'error', { error: error.message });
      return ok(ctx, { received: false }, 500);
    }
  }, { public: true });

  router.get('/api/webhooks/instagram', async (ctx) => {
    const runtime = getIntegrationRuntime(db, 'instagram');
    if (!runtime) return ok(ctx, { error: 'not_configured' }, 404);
    const mode = ctx.query['hub.mode'];
    const token = ctx.query['hub.verify_token'];
    if (mode !== 'subscribe' || !token || !runtime.credentials.verifyToken || !safeEqual(token, runtime.credentials.verifyToken)) {
      return ok(ctx, { error: 'verification_failed' }, 403);
    }
    return sendText(ctx.res, 200, String(ctx.query['hub.challenge'] || ''));
  }, { public: true });

  router.post('/api/webhooks/instagram', async (ctx) => {
    const runtime = getIntegrationRuntime(db, 'instagram');
    if (!runtime || !runtime.credentials.appSecret) return ok(ctx, { error: 'not_configured' }, 503);
    const valid = verifyMetaSignature(ctx.rawBody, ctx.req.headers['x-hub-signature-256'], runtime.credentials.appSecret);
    const body = ctx.body || {};
    const externalId = `ig:${crypto.createHash('sha256').update(ctx.rawBody || Buffer.alloc(0)).digest('hex')}`;
    const stored = storeWebhook(db, { provider: 'instagram', externalId, valid, payload: body });
    if (!valid) return ok(ctx, { error: 'invalid_signature' }, 401);
    if (stored.duplicate) return ok(ctx, { received: true, duplicate: true });
    try {
      const processed = handleInstagram(db, body);
      db.run("UPDATE webhook_events SET status = 'processed', processed_at = ? WHERE id = ?", now(), stored.event.id);
      return ok(ctx, { received: true, processed });
    } catch (error) {
      logger.error('Instagram webhook processing failed', { error });
      db.run("UPDATE webhook_events SET status = 'failed', error = ? WHERE id = ?", String(error.message).slice(0, 1000), stored.event.id);
      return ok(ctx, { received: false }, 500);
    }
  }, { public: true });

  router.post('/api/webhooks/email', async (ctx) => {
    const runtime = getIntegrationRuntime(db, 'email_webhook');
    if (!runtime || !runtime.enabled || !runtime.credentials.secret) return ok(ctx, { error: 'not_configured' }, 503);
    const header = String(ctx.req.headers['x-stone-signature'] || '');
    const expected = `sha256=${crypto.createHmac('sha256', runtime.credentials.secret).update(ctx.rawBody || Buffer.alloc(0)).digest('hex')}`;
    if (!safeEqual(header, expected)) return ok(ctx, { error: 'invalid_signature' }, 401);
    const payload = ctx.body || {};
    if (!payload.from || (!payload.text && !payload.subject && !payload.bounce)) return ok(ctx, { error: 'invalid_payload' }, 400);
    const emailExternalId = `email:${payload.messageId || crypto.createHash('sha256').update(ctx.rawBody || Buffer.alloc(0)).digest('hex')}`;
    const emailEvent = storeWebhook(db, { provider: 'email', externalId: emailExternalId, valid: true, payload });
    if (emailEvent.duplicate) return ok(ctx, { received: true, duplicate: true });
    db.run("UPDATE webhook_events SET status = 'processed', processed_at = ? WHERE id = ?", now(), emailEvent.event.id);
    const contact = findContactForInbound(db, { channel: 'email', address: payload.from });
    if (payload.event === 'bounce' || payload.bounce === true) {
      if (contact) {
        db.run("UPDATE contacts SET status = 'bounced', updated_at = ? WHERE id = ?", now(), contact.id);
        db.run("UPDATE outreach SET status = 'cancelled', last_error = 'email_bounced', updated_at = ? WHERE contact_id = ? AND status IN ('draft','pending_approval','queued','scheduled')", now(), contact.id);
        db.insert('suppressions', { id: id('sup'), scope: 'email', value: String(contact.email || '').toLowerCase(), reason: 'email_bounce', source: 'provider_webhook', active: 1, created_by: null, created_at: now(), expires_at: null });
        addAlert(db, { severity: 'warning', type: 'email.bounce', message: `Email bounced for ${contact.email || contact.id}; contact suppressed.`, entityType: 'contact', entityId: contact.id });
      }
      return ok(ctx, { received: true, bounce: true, matched: Boolean(contact) });
    }
    if (payload.event === 'complaint' || payload.complaint === true) {
      if (contact) {
        db.run("UPDATE contacts SET status = 'do_not_contact', opt_out_at = ?, updated_at = ? WHERE id = ?", now(), now(), contact.id);
        db.insert('suppressions', { id: id('sup'), scope: 'contact', value: contact.id, reason: 'spam_complaint', source: 'provider_webhook', active: 1, created_by: null, created_at: now(), expires_at: null });
        addAlert(db, { severity: 'critical', type: 'email.complaint', message: `Spam complaint from ${contact.email || contact.id}; contact suppressed.`, entityType: 'contact', entityId: contact.id });
      }
      return ok(ctx, { received: true, complaint: true, matched: Boolean(contact) });
    }
    if (!contact) {
      addAlert(db, { severity: 'warning', type: 'inbound.unmatched', message: `Unmatched inbound email from ${payload.from}`, entityType: 'channel', entityId: 'email' });
      return ok(ctx, { received: true, matched: false });
    }
    const company = db.get('SELECT * FROM companies WHERE id = ?', contact.company_id);
    const result = recordInbound(db, {
      channel: 'email', fromAddress: payload.from, toAddress: payload.to || null, subject: payload.subject || '',
      body: payload.text || payload.subject, externalId: payload.messageId || null,
      externalThreadId: payload.inReplyTo || payload.messageId || null, contact, company,
      meta: { provider: payload.provider || 'webhook' },
    });
    return ok(ctx, { received: true, ...result });
  }, { public: true });
}
