import { listConversations, getConversationDetail, updateConversation, addMessage } from '../domain/conversations.js';
import { sendMessageById } from '../domain/messaging.js';
import { runAgent } from '../agents/orchestrator.js';
import { ok, body, requirePerm, actor } from './helpers.js';
import { errors } from '../util/validate.js';
import { id, now } from '../util/ids.js';

export function register(router, { db }) {
  router.get('/api/conversations', async (ctx) => {
    requirePerm(ctx, 'conversation.read');
    return ok(ctx, { conversations: listConversations(db, ctx.query) });
  });

  router.get('/api/conversations/:id', async (ctx) => {
    requirePerm(ctx, 'conversation.read');
    const conversation = getConversationDetail(db, ctx.params.id, { markRead: ctx.query.markRead === 'true' });
    return ok(ctx, { conversation });
  });

  router.patch('/api/conversations/:id', async (ctx) => {
    requirePerm(ctx, 'conversation.write');
    const conversation = updateConversation(db, ctx.params.id, body(ctx), actor(ctx));
    return ok(ctx, { conversation });
  });

  router.post('/api/conversations/:id/reply', async (ctx) => {
    requirePerm(ctx, 'conversation.write');
    const data = body(ctx);
    if (!data.body || String(data.body).trim().length < 2) throw errors.badRequest('Reply body is required');
    const conversation = db.get('SELECT * FROM conversations WHERE id = ?', ctx.params.id);
    if (!conversation) throw errors.notFound('Conversation not found');
    const message = addMessage(db, {
      conversationId: conversation.id, direction: 'outbound', channel: conversation.channel,
      subject: data.subject || (conversation.subject ? `Re: ${conversation.subject}` : null),
      body: String(data.body).slice(0, 12000), status: 'draft', meta: { humanAuthored: true },
      idempotencyKey: data.idempotencyKey || `manual-reply:${conversation.id}:${id('x')}`,
    });
    let sendResult = null;
    if (data.sendNow) {
      requirePerm(ctx, 'outreach.send');
      sendResult = await sendMessageById(db, message.id, { actor: actor(ctx), approvedBy: ctx.user.id, replyToInbound: true });
    }
    return ok(ctx, { message: db.get('SELECT * FROM messages WHERE id = ?', message.id), sendResult }, 201);
  });

  router.post('/api/conversations/:id/ai-reply', async (ctx) => {
    requirePerm(ctx, 'agent.run');
    const result = await runAgent(db, 'conversation_intelligence', { conversationId: ctx.params.id }, { trigger: 'manual', actor: actor(ctx) });
    return ok(ctx, result);
  });

  router.post('/api/conversations/:id/assign', async (ctx) => {
    requirePerm(ctx, 'conversation.write');
    const data = body(ctx);
    const conversation = updateConversation(db, ctx.params.id, { assignedTo: data.userId || null }, actor(ctx));
    return ok(ctx, { conversation });
  });

  router.post('/api/conversations/:id/read', async (ctx) => {
    requirePerm(ctx, 'conversation.read');
    db.run("UPDATE messages SET read_status = 'read' WHERE conversation_id = ? AND direction = 'inbound' AND read_status IS NULL", ctx.params.id);
    return ok(ctx, { ok: true });
  });

  router.post('/api/messages/:id/send', async (ctx) => {
    requirePerm(ctx, 'outreach.send');
    const result = await sendMessageById(db, ctx.params.id, { actor: actor(ctx), approvedBy: ctx.user.id, replyToInbound: true });
    return ok(ctx, result);
  });

  router.post('/api/messages/:id/attachments', async (ctx) => {
    requirePerm(ctx, 'conversation.write');
    const data = body(ctx);
    if (!data.documentId) throw errors.badRequest('documentId is required');
    const message = db.get('SELECT * FROM messages WHERE id = ?', ctx.params.id);
    if (!message) throw errors.notFound('Message not found');
    if (message.direction !== 'outbound' || !['draft', 'queued'].includes(message.status)) throw errors.badRequest('Attachments can only be added to an unsent outbound message');
    const doc = db.get('SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL', data.documentId);
    if (!doc) throw errors.notFound('Document not found');
    if (doc.status !== 'approved' || !doc.is_current) throw errors.badRequest('Only approved, current documents may be attached');
    if (!['public', 'internal'].includes(doc.confidentiality)) throw errors.forbidden('Confidential/restricted documents cannot be sent to prospects');
    db.run('INSERT INTO message_attachments (id, message_id, document_id, filename, mime, size_bytes, external_url) VALUES (?, ?, ?, ?, ?, ?, NULL)', id('att'), message.id, doc.id, doc.filename, doc.mime, doc.size_bytes);
    return ok(ctx, { attached: true, document: { id: doc.id, title: doc.title, filename: doc.filename, mime: doc.mime, sizeBytes: doc.size_bytes } }, 201);
  });

  router.get('/api/messages/:id', async (ctx) => {
    requirePerm(ctx, 'conversation.read');
    const message = db.get('SELECT * FROM messages WHERE id = ?', ctx.params.id);
    if (!message) throw errors.notFound('Message not found');
    return ok(ctx, { message });
  });
}
