import { publicQuote } from '../domain/pricing.js';
import { verifyUnsubscribeToken } from '../util/crypto.js';
import { optOutContact } from '../domain/contacts.js';
import { ok } from './helpers.js';
import { errors } from '../util/validate.js';
import { audit } from '../db/index.js';

export function register(router, { db }) {
  router.get('/api/public/quotes/:token', async (ctx) => {
    return ok(ctx, { quotation: publicQuote(db, ctx.params.token) });
  }, { public: true });

  router.get('/api/public/unsubscribe/:token', async (ctx) => {
    const data = verifyUnsubscribeToken(ctx.params.token);
    if (!data) throw errors.badRequest('Invalid unsubscribe token');
    const contact = db.get('SELECT id, name, email, status FROM contacts WHERE id = ?', data.contactId);
    if (!contact) throw errors.notFound('Contact not found');
    return ok(ctx, { contact: { name: contact.name, email: contact.email }, alreadyOptedOut: contact.status === 'do_not_contact' });
  }, { public: true });

  router.post('/api/public/unsubscribe/:token', async (ctx) => {
    const data = verifyUnsubscribeToken(ctx.params.token);
    if (!data) throw errors.badRequest('Invalid unsubscribe token');
    const contact = db.get('SELECT * FROM contacts WHERE id = ?', data.contactId);
    if (!contact) throw errors.notFound('Contact not found');
    optOutContact(db, contact.id, { channel: 'all', reason: 'public_unsubscribe_link', source: 'email_unsubscribe' });
    audit(db, { actorType: 'anonymous', action: 'contact.unsubscribe', entityType: 'contact', entityId: contact.id, ip: ctx.ip });
    return ok(ctx, { unsubscribed: true });
  }, { public: true });
}
