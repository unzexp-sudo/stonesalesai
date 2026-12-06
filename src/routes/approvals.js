import { ok, body, requirePerm, actor } from './helpers.js';
import { errors } from '../util/validate.js';
import { now } from '../util/ids.js';
import { mergeCompanies } from '../domain/companies.js';
import { approveOutreach, rejectOutreach } from '../domain/outreach.js';
import { approveQuotation, rejectQuotation } from '../domain/pricing.js';
import { sendMessageById } from '../domain/messaging.js';
import { audit } from '../db/index.js';

export function register(router, { db }) {
  router.get('/api/approvals', async (ctx) => {
    requirePerm(ctx, 'approval.read');
    const status = ctx.query.status || 'pending';
    const rows = db.all('SELECT * FROM approvals WHERE status = ? ORDER BY created_at DESC LIMIT 300', status)
      .map((a) => ({ ...a, payload: JSON.parse(a.payload_json || '{}') }));
    return ok(ctx, { approvals: rows });
  });

  router.get('/api/approvals/:id', async (ctx) => {
    requirePerm(ctx, 'approval.read');
    const approval = db.get('SELECT * FROM approvals WHERE id = ?', ctx.params.id);
    if (!approval) throw errors.notFound('Approval not found');
    return ok(ctx, { approval: { ...approval, payload: JSON.parse(approval.payload_json || '{}') } });
  });

  router.post('/api/approvals/:id/decide', async (ctx) => {
    requirePerm(ctx, 'approval.decide');
    const data = body(ctx);
    if (!['approve', 'reject'].includes(data.decision)) throw errors.badRequest('decision must be approve or reject');
    const approval = db.get('SELECT * FROM approvals WHERE id = ?', ctx.params.id);
    if (!approval) throw errors.notFound('Approval not found');
    if (approval.status !== 'pending') throw errors.conflict('Approval is no longer pending');
    const notes = String(data.notes || '').slice(0, 2000);
    const sendNow = data.sendNow === true;
    let result = null;

    if (data.decision === 'reject') {
      if (approval.type === 'outreach') result = rejectOutreach(db, approval.entity_id, actor(ctx), notes || 'rejected');
      else if (approval.type === 'quotation') result = rejectQuotation(db, approval.entity_id, actor(ctx), notes || 'rejected');
      else {
        db.run("UPDATE approvals SET status = 'rejected', decided_by = ?, decided_at = ?, notes = ? WHERE id = ?", ctx.user.id, now(), notes, approval.id);
        if (approval.entity_type === 'message') db.run("UPDATE messages SET status = 'cancelled', error = ?, updated_at = ? WHERE id = ?", notes || 'rejected', now(), approval.entity_id);
      }
      audit(db, { actorType: 'user', actorId: ctx.user.id, actorName: ctx.user.name, action: 'approval.reject', entityType: 'approval', entityId: approval.id, after: { notes } });
      return ok(ctx, { decision: 'rejected', result });
    }

    if (approval.type === 'outreach') {
      result = await approveOutreach(db, approval.entity_id, actor(ctx), { notes, sendNow });
    } else if (approval.type === 'quotation') {
      result = approveQuotation(db, approval.entity_id, actor(ctx), notes);
      db.run("UPDATE approvals SET status = 'approved', decided_by = ?, decided_at = ?, notes = ? WHERE id = ?", ctx.user.id, now(), notes, approval.id);
    } else if (approval.type === 'company_merge') {
      const payload = JSON.parse(approval.payload_json || '{}');
      if (!payload.targetId || !payload.sourceId) throw errors.badRequest('Merge approval is missing record identifiers');
      result = mergeCompanies(db, payload.targetId, payload.sourceId, actor(ctx));
      db.run("UPDATE approvals SET status = 'approved', decided_by = ?, decided_at = ?, notes = ? WHERE id = ?", ctx.user.id, now(), notes, approval.id);
    } else if (approval.entity_type === 'message' || approval.type === 'conversation_reply') {
      requirePerm(ctx, 'outreach.send');
      result = await sendMessageById(db, approval.entity_id, { actor: actor(ctx), approvedBy: ctx.user.id, replyToInbound: true });
      db.run("UPDATE approvals SET status = 'approved', decided_by = ?, decided_at = ?, notes = ? WHERE id = ?", ctx.user.id, now(), notes, approval.id);
    } else {
      db.run("UPDATE approvals SET status = 'approved', decided_by = ?, decided_at = ?, notes = ? WHERE id = ?", ctx.user.id, now(), notes, approval.id);
      if (approval.type === 'conversation_escalation') {
        db.run("UPDATE tasks SET status = 'completed', completed_at = ?, updated_at = ? WHERE status IN ('open','in_progress') AND company_id = (SELECT company_id FROM conversations WHERE id = ?)", now(), now(), approval.entity_id);
      }
    }
    audit(db, { actorType: 'user', actorId: ctx.user.id, actorName: ctx.user.name, action: 'approval.approve', entityType: 'approval', entityId: approval.id, after: { notes, sendNow } });
    return ok(ctx, { decision: 'approved', result });
  });
}
