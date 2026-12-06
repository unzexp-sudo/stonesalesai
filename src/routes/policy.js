import { getPolicyMatrix, updateChannelPolicy, updateCountryPolicy, listPolicyDecisions } from '../policy/engine.js';
import { getSetting, setSetting, getSystemState, setSystemState, audit, addAlert } from '../db/index.js';
import { ok, body, requirePerm, actor } from './helpers.js';
import { errors } from '../util/validate.js';
import { now, id } from '../util/ids.js';

export function register(router, { db }) {
  router.get('/api/policy', async (ctx) => {
    requirePerm(ctx, 'policy.read');
    return ok(ctx, getPolicyMatrix(db));
  });

  router.get('/api/policy/decisions', async (ctx) => {
    requirePerm(ctx, 'policy.read');
    return ok(ctx, { decisions: listPolicyDecisions(db, ctx.query) });
  });

  router.patch('/api/policy/channels/:channel', async (ctx) => {
    requirePerm(ctx, 'policy.write');
    if (!['admin', 'manager'].includes(ctx.user.role)) throw errors.forbidden('Manager approval required');
    const data = body(ctx);
    if (data.enabled === true && !['admin'].includes(ctx.user.role)) throw errors.forbidden('Only an administrator may enable a channel');
    const policy = updateChannelPolicy(db, ctx.params.channel, data, actor(ctx));
    return ok(ctx, { policy });
  });

  router.patch('/api/policy/countries/:country/:channel', async (ctx) => {
    requirePerm(ctx, 'policy.write');
    if (!['admin', 'manager'].includes(ctx.user.role)) throw errors.forbidden('Manager approval required');
    const data = body(ctx);
    if ((data.status === 'approved' || data.reviewStatus === 'approved') && data.confirm !== 'APPROVE') {
      throw errors.badRequest('Country/channel policy approval requires explicit confirmation: { "confirm": "APPROVE" }');
    }
    const policy = updateCountryPolicy(db, ctx.params.country.toUpperCase(), ctx.params.channel, data, actor(ctx));
    return ok(ctx, { policy });
  });

  router.patch('/api/policy/outbound', async (ctx) => {
    requirePerm(ctx, 'system.emergency');
    if (!['admin'].includes(ctx.user.role)) throw errors.forbidden('Administrator only');
    const data = body(ctx);
    if (data.enabled === true && data.confirm !== 'ENABLE OUTBOUND') {
      throw errors.badRequest('Enabling outbound requires explicit confirmation: { "confirm": "ENABLE OUTBOUND" }');
    }
    const before = {
      enabled: getSetting(db, 'outbound.enabled', false),
      emergencyPaused: getSetting(db, 'outbound.emergency_paused', false),
      requireApproval: getSetting(db, 'outreach.require_human_approval', true),
    };
    if (data.enabled !== undefined) setSetting(db, 'outbound.enabled', Boolean(data.enabled), ctx.user.id);
    if (data.emergencyPaused !== undefined) setSetting(db, 'outbound.emergency_paused', Boolean(data.emergencyPaused), ctx.user.id);
    if (data.requireApproval !== undefined) setSetting(db, 'outreach.require_human_approval', Boolean(data.requireApproval), ctx.user.id);
    if (data.autoSendAfterApproval !== undefined) setSetting(db, 'outreach.auto_send_after_approval', Boolean(data.autoSendAfterApproval), ctx.user.id);
    if (data.autoReply !== undefined) setSetting(db, 'conversation.auto_reply', Boolean(data.autoReply), ctx.user.id);
    audit(db, { actorType: 'user', actorId: ctx.user.id, actorName: ctx.user.name, action: 'policy.outbound.update', entityType: 'settings', entityId: 'outbound', before, after: data });
    return ok(ctx, { policy: getPolicyMatrix(db) });
  });

  router.post('/api/policy/emergency', async (ctx) => {
    requirePerm(ctx, 'system.emergency');
    if (!['admin', 'manager'].includes(ctx.user.role)) throw errors.forbidden('Manager approval required');
    const data = body(ctx);
    const action = String(data.action || '');
    const reason = String(data.reason || 'Emergency operator action').slice(0, 500);
    const disabledChannels = getSystemState(db, 'channel.disabled', []);
    const disabledAgents = getSystemState(db, 'agents.disabled', []);
    switch (action) {
      case 'pause_all':
        setSetting(db, 'outbound.emergency_paused', true, ctx.user.id);
        setSystemState(db, 'outbound.paused', true, ctx.user.id);
        break;
      case 'resume_all':
        setSetting(db, 'outbound.emergency_paused', false, ctx.user.id);
        setSystemState(db, 'outbound.paused', false, ctx.user.id);
        break;
      case 'stop_channel':
        if (!data.channel) throw errors.badRequest('channel is required');
        setSystemState(db, 'channel.disabled', [...new Set([...disabledChannels, data.channel])], ctx.user.id);
        break;
      case 'resume_channel':
        setSystemState(db, 'channel.disabled', disabledChannels.filter((c) => c !== data.channel), ctx.user.id);
        break;
      case 'disable_agent':
        if (!data.agentKey) throw errors.badRequest('agentKey is required');
        setSystemState(db, 'agents.disabled', [...new Set([...disabledAgents, data.agentKey])], ctx.user.id);
        break;
      case 'enable_agent':
        setSystemState(db, 'agents.disabled', disabledAgents.filter((a) => a !== data.agentKey), ctx.user.id);
        break;
      case 'block_company': {
        if (!data.companyId) throw errors.badRequest('companyId is required');
        db.run("UPDATE companies SET status = 'blocked', updated_at = ? WHERE id = ?", now(), data.companyId);
        db.run("UPDATE outreach SET status = 'cancelled', last_error = 'company_blocked', updated_at = ? WHERE company_id = ? AND status IN ('draft','pending_approval','queued','scheduled')", now(), data.companyId);
        break;
      }
      case 'block_contact': {
        if (!data.contactId) throw errors.badRequest('contactId is required');
        db.run("UPDATE contacts SET status = 'do_not_contact', opt_out_at = ?, updated_at = ? WHERE id = ?", now(), now(), data.contactId);
        db.run("UPDATE outreach SET status = 'cancelled', last_error = 'contact_blocked', updated_at = ? WHERE contact_id = ? AND status IN ('draft','pending_approval','queued','scheduled')", now(), data.contactId);
        db.insert('suppressions', { id: id('sup'), scope: 'contact', value: data.contactId, reason: `operator_block:${reason}`, source: 'emergency_control', active: 1, created_by: ctx.user.id, created_at: now(), expires_at: null });
        break;
      }
      case 'pause_campaign': {
        if (!data.campaignId) throw errors.badRequest('campaignId is required');
        db.run("UPDATE campaigns SET status = 'paused', updated_at = ? WHERE id = ?", now(), data.campaignId);
        break;
      }
      case 'resume_campaign': {
        if (!data.campaignId) throw errors.badRequest('campaignId is required');
        db.run("UPDATE campaigns SET status = 'active', updated_at = ? WHERE id = ?", now(), data.campaignId);
        break;
      }
      case 'revoke_integration': {
        if (!data.integrationKey) throw errors.badRequest('integrationKey is required');
        db.run("UPDATE integrations SET enabled = 0, status = 'disabled', secrets_enc = NULL, updated_at = ? WHERE key = ?", now(), data.integrationKey);
        setSystemState(db, 'integrations.revoked', [...new Set([...getSystemState(db, 'integrations.revoked', []), data.integrationKey])], ctx.user.id);
        break;
      }
      default:
        throw errors.badRequest('Unknown emergency action');
    }
    addAlert(db, { severity: 'critical', type: 'emergency.action', message: `Emergency control ${action}: ${reason}`, entityType: 'system', entityId: action });
    audit(db, { actorType: 'user', actorId: ctx.user.id, actorName: ctx.user.name, action: `emergency.${action}`, entityType: 'system', entityId: action, after: { reason, ...data } });
    return ok(ctx, { ok: true, action, policy: getPolicyMatrix(db) });
  });
}
