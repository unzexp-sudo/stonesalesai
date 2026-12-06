import { createContact, updateContact, listContacts, recordConsent, optOutContact, addSuppression } from '../domain/contacts.js';
import { contactDetail } from '../domain/companies.js';
import { canContact } from '../policy/engine.js';
import { ok, body, requirePerm, actor } from './helpers.js';
import { errors } from '../util/validate.js';
import { audit } from '../db/index.js';

export function register(router, { db }) {
  router.get('/api/contacts', async (ctx) => {
    requirePerm(ctx, 'contact.read');
    return ok(ctx, listContacts(db, ctx.query));
  });

  router.post('/api/contacts', async (ctx) => {
    requirePerm(ctx, 'contact.write');
    const data = body(ctx);
    const contact = createContact(db, data, actor(ctx), { allowDuplicate: Boolean(data.allowDuplicate) });
    return ok(ctx, { contact }, 201);
  });

  router.get('/api/contacts/:id', async (ctx) => {
    requirePerm(ctx, 'contact.read');
    const contact = contactDetail(db, ctx.params.id);
    const eligibility = {};
    for (const channel of ['email', 'whatsapp', 'instagram', 'linkedin']) eligibility[channel] = canContact(db, contact.id, channel);
    return ok(ctx, { contact: { ...contact, eligibility } });
  });

  router.patch('/api/contacts/:id', async (ctx) => {
    requirePerm(ctx, 'contact.write');
    const contact = updateContact(db, ctx.params.id, body(ctx), actor(ctx));
    return ok(ctx, { contact });
  });

  router.post('/api/contacts/:id/consent', async (ctx) => {
    requirePerm(ctx, 'contact.write');
    const data = body(ctx);
    const consent = recordConsent(db, ctx.params.id, { ...data, actor: actor(ctx) });
    return ok(ctx, { consent }, 201);
  });

  router.post('/api/contacts/:id/opt-out', async (ctx) => {
    requirePerm(ctx, 'contact.write');
    const contact = optOutContact(db, ctx.params.id, { channel: body(ctx).channel || 'all', reason: body(ctx).reason || 'manual_opt_out', source: 'operator', actor: actor(ctx) });
    return ok(ctx, { contact });
  });

  router.post('/api/suppressions', async (ctx) => {
    requirePerm(ctx, 'contact.write');
    const data = body(ctx);
    if (!data.scope || !data.value || !data.reason) throw errors.badRequest('scope, value and reason are required');
    const id = addSuppression(db, { scope: data.scope, value: data.value, reason: data.reason, source: 'operator', createdBy: ctx.user.id, expiresAt: data.expiresAt || null });
    audit(db, { actorType: 'user', actorId: ctx.user.id, actorName: ctx.user.name, action: 'suppression.create', entityType: 'suppression', entityId: id, after: data });
    return ok(ctx, { id }, 201);
  });

  router.get('/api/suppressions', async (ctx) => {
    requirePerm(ctx, 'contact.read');
    const rows = db.all('SELECT * FROM suppressions ORDER BY created_at DESC LIMIT 500');
    return ok(ctx, { suppressions: rows });
  });
}
