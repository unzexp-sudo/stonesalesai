import { id, now, json, jsonParse, normalizeDomain } from '../util/ids.js';
import { AppError } from '../util/validate.js';
import { getSetting, getSystemState, audit } from '../db/index.js';
import { isSuppressed } from '../domain/contacts.js';

const CHANNELS = ['email', 'whatsapp', 'instagram', 'linkedin'];
const RULE_VERSION = 'policy-1.0';

function latestConsent(db, contactId, channel) {
  return db.get(
    `SELECT * FROM consent_records WHERE contact_id = ? AND (channel = ? OR channel = 'all')
     ORDER BY captured_at DESC LIMIT 1`,
    contactId, channel,
  );
}

function dayStartUtc() {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())).toISOString();
}

function countSent(db, { channel = null, countryCode = null, contactId = null, campaignId = null, since = dayStartUtc() }) {
  const where = ["m.direction = 'outbound'", "m.status IN ('sent','delivered','read')", 'm.sent_at >= ?'];
  const params = [since];
  if (channel) { where.push('m.channel = ?'); params.push(channel); }
  if (countryCode) { where.push('c.country_code = ?'); params.push(countryCode); }
  if (contactId) { where.push('cv.contact_id = ?'); params.push(contactId); }
  if (campaignId) { where.push('o.campaign_id = ?'); params.push(campaignId); }
  return db.get(
    `SELECT COUNT(*) AS c FROM messages m
     JOIN conversations cv ON cv.id = m.conversation_id
     JOIN companies c ON c.id = cv.company_id
     LEFT JOIN outreach o ON o.message_id = m.id
     WHERE ${where.join(' AND ')}`, ...params,
  ).c;
}

function inQuietHours(quiet, timezone) {
  if (!quiet || !quiet.start || !quiet.end) return false;
  try {
    const local = new Intl.DateTimeFormat('en-GB', { timeZone: timezone || 'UTC', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
    const [h, m] = local.split(':').map(Number);
    const minutes = h * 60 + m;
    const start = Number(quiet.start.split(':')[0]) * 60 + Number(quiet.start.split(':')[1] || 0);
    const end = Number(quiet.end.split(':')[0]) * 60 + Number(quiet.end.split(':')[1] || 0);
    if (start <= end) return minutes >= start && minutes < end;
    return minutes >= start || minutes < end;
  } catch { return true; }
}

function containsConfidentialLeak(text) {
  const patterns = [
    /internal\s+cost/i, /gross\s+margin/i, /minimum\s+acceptable\s+price/i,
    /floor\s+price/i, /confidential\s+(?:cost|margin|price)/i, /api[_\s-]?key/i,
    /password\s*[:=]/i, /secret\s*[:=]/i,
  ];
  return patterns.some((p) => p.test(String(text || '')));
}

export function evaluateOutbound(db, input) {
  const {
    channel, contactId, companyId = null, body = '', subject = '', templateId = null,
    campaignId = null, purpose = 'initial', approvalGranted = false, actor = null, persist = true,
    replyToInbound = false, isFollowUp = false, meta = {}, excludeOutreachId = null,
  } = input;
  const reasons = [];
  let outcome = 'allow';
  const check = (condition, reason, level = 'block') => {
    if (!condition) {
      reasons.push({ code: reason, level, message: reason });
      if (level === 'block') outcome = 'block';
      else if (level === 'approval' && outcome === 'allow') outcome = 'approval_required';
      else if (level === 'human' && outcome === 'allow') outcome = 'human_assisted';
    }
    return condition;
  };

  if (!CHANNELS.includes(channel)) {
    return finalize(db, { ...input, allowed: false, outcome: 'block', reasons: [{ code: 'unknown_channel', level: 'block', message: 'Unknown channel' }] });
  }
  const contact = contactId ? db.get('SELECT * FROM contacts WHERE id = ?', contactId) : null;
  const company = companyId ? db.get('SELECT * FROM companies WHERE id = ?', companyId) : contact ? db.get('SELECT * FROM companies WHERE id = ?', contact.company_id) : null;
  if (!contact) check(false, 'contact_not_found');
  if (!company) check(false, 'company_not_found');
  if (contact && company && contact.company_id !== company.id) check(false, 'contact_company_mismatch');

  const country = company?.country_code || input.countryCode || null;
  const channelPolicy = db.get('SELECT * FROM channel_policies WHERE channel = ?', channel);
  const countryPolicy = country ? db.get('SELECT * FROM country_policies WHERE country_code = ? AND channel = ?', country, channel) : null;
  const market = country ? db.get('SELECT * FROM markets WHERE code = ?', country) : null;
  const integrationKey = channel === 'email' ? 'smtp' : channel === 'whatsapp' ? 'whatsapp' : channel === 'instagram' ? 'instagram' : 'linkedin';
  const integration = db.get('SELECT * FROM integrations WHERE key = ?', integrationKey);

  // Emergency and global switches always win.
  const outboundEnabled = getSetting(db, 'outbound.enabled', false);
  const emergencyPaused = getSetting(db, 'outbound.emergency_paused', false) || getSystemState(db, 'outbound.paused', false);
  check(!emergencyPaused, 'emergency_outbound_pause');
  check(Boolean(outboundEnabled), 'global_outbound_disabled');
  const disabledChannels = getSystemState(db, 'channel.disabled', []);
  check(!disabledChannels.includes(channel), 'channel_disabled_by_operator');
  if (channel === 'linkedin') {
    check(false, 'linkedin_automation_not_permitted', 'human');
  }
  check(Boolean(channelPolicy?.enabled), 'channel_policy_disabled');
  check(Boolean(market?.enabled), 'market_disabled');
  check(Boolean(countryPolicy), 'country_channel_policy_missing');
  if (countryPolicy) {
    check(countryPolicy.status === 'approved', 'country_channel_policy_not_approved');
    check(countryPolicy.review_status === 'approved', 'country_compliance_review_not_approved');
  }
  check(Boolean(company && company.status === 'active'), 'company_blocked_or_archived');
  check(Boolean(contact && contact.status === 'active'), 'contact_not_active');

  const suppressed = contact ? isSuppressed(db, contact) : null;
  check(!suppressed, 'suppression_list_match');
  const consent = contact ? latestConsent(db, contact.id, channel) : null;
  const needsOptIn = Boolean(channelPolicy?.requires_optin || countryPolicy?.requires_optin || countryPolicy?.requires_consent);
  if (needsOptIn) {
    check(Boolean(consent && consent.status === 'granted'), 'consent_required');
    if (consent?.expires_at) check(new Date(consent.expires_at) > new Date(), 'consent_expired');
  }
  check(!contact?.opt_out_at, 'contact_opted_out');

  // Channel route must exist.
  const route = {
    email: contact?.email,
    whatsapp: contact?.whatsapp || contact?.phone,
    instagram: contact?.instagram_igsid || contact?.instagram,
    linkedin: contact?.linkedin_url,
  }[channel];
  check(Boolean(route), `missing_${channel}_route`);
  if (channel === 'instagram') check(/^\d+$/.test(String(contact?.instagram_igsid || (contact?.instagram && /^\d+$/.test(contact.instagram) ? contact.instagram : ''))), 'instagram_igsid_required');

  // Sending infrastructure must actually be operational.
  if (channel !== 'linkedin') {
    check(Boolean(integration && integration.enabled), 'integration_disabled');
    check(Boolean(integration && ['tested', 'operational'].includes(integration.status)), 'integration_not_tested_or_operational');
  }

  // Platform windows.
  if (channelPolicy?.response_window_hours && ['whatsapp', 'instagram'].includes(channel)) {
    const inbound = contact ? db.get(
      `SELECT MAX(received_at) AS last FROM messages m JOIN conversations cv ON cv.id = m.conversation_id
       WHERE cv.contact_id = ? AND m.channel = ? AND m.direction = 'inbound'`, contact.id, channel,
    ) : null;
    const within = replyToInbound && inbound?.last && (Date.now() - new Date(inbound.last).getTime()) < channelPolicy.response_window_hours * 3600_000;
    if (!within) {
      const hasTemplate = templateId && db.get("SELECT id FROM templates WHERE id = ? AND status = 'approved'", templateId);
      check(Boolean(hasTemplate) || channelPolicy.requires_template === 0, 'outside_service_window_requires_approved_template');
    }
  }
  if (channelPolicy?.requires_template && channel !== 'linkedin') {
    const template = templateId ? db.get("SELECT * FROM templates WHERE id = ? AND status = 'approved'", templateId) : null;
    check(Boolean(template), 'approved_template_required');
  }

  // Quiet hours (skip for direct replies inside an active conversation).
  if (!replyToInbound && countryPolicy?.quiet_hours_json) {
    const quiet = jsonParse(countryPolicy.quiet_hours_json, {});
    check(!inQuietHours(quiet, market?.timezone), 'quiet_hours');
  }

  // Daily/hourly limits.
  const sinceHour = new Date(Date.now() - 3600_000).toISOString();
  const channelSentToday = countSent(db, { channel });
  const channelSentHour = countSent(db, { channel, since: sinceHour });
  const countrySentToday = country ? countSent(db, { channel, countryCode: country }) : 0;
  const campaignSentToday = campaignId ? countSent(db, { campaignId }) : 0;
  const globalSentToday = countSent(db, {});
  check(channelSentToday < (channelPolicy?.daily_cap ?? 10), 'channel_daily_cap_reached');
  check(channelSentHour < (channelPolicy?.hourly_cap ?? 5), 'channel_hourly_cap_reached');
  check(countrySentToday < (countryPolicy?.daily_cap ?? 10), 'country_daily_cap_reached');
  check(globalSentToday < getSetting(db, 'outreach.max_daily_global', 50), 'global_daily_cap_reached');
  if (campaignId) {
    const campaign = db.get('SELECT * FROM campaigns WHERE id = ?', campaignId);
    check(Boolean(campaign && campaign.status === 'active'), 'campaign_not_active');
    if (campaign) check(campaignSentToday < campaign.daily_limit, 'campaign_daily_cap_reached');
  }

  // Duplicate / over-contact prevention.
  const cooldownDays = Number(getSetting(db, 'outreach.contact_cooldown_days', 7));
  const recent = contact ? db.get(
    `SELECT o.*, m.channel AS message_channel FROM outreach o LEFT JOIN messages m ON m.id = o.message_id
     WHERE o.contact_id = ? AND o.status IN ('sent','queued','scheduled','pending_approval')
       AND (? IS NULL OR o.id != ?)
       AND o.created_at >= ? ORDER BY o.created_at DESC LIMIT 1`,
    contact.id, excludeOutreachId, excludeOutreachId, new Date(Date.now() - cooldownDays * 86400_000).toISOString(),
  ) : null;
  if (recent && !isFollowUp && !replyToInbound) check(false, 'recent_outreach_cooldown');
  if (isFollowUp) {
    const sentCount = contact ? db.get("SELECT COUNT(*) AS c FROM outreach WHERE contact_id = ? AND status = 'sent'", contact.id).c : 0;
    check(sentCount < (channelPolicy?.max_followups ?? 3), 'max_followups_reached');
  }
  if (purpose === 'initial' && !replyToInbound && contact && db.get("SELECT COUNT(*) AS c FROM outreach WHERE contact_id = ? AND status = 'sent'", contact.id).c > 0) {
    check(false, 'contact_already_outreached');
  }

  // Content checks.
  check(String(body || '').trim().length >= 10, 'message_body_too_short');
  check(String(body || '').length <= 12000, 'message_body_too_long');
  check(!containsConfidentialLeak(`${subject} ${body}`), 'confidential_commercial_content_in_message');
  if (channel === 'email') {
    check(/unsubscribe|opt.?out|stop receiving/i.test(`${body} ${subject}`) || Boolean(meta.unsubscribeInjected), 'email_optout_notice_missing');
  }

  // Human approval gate.
  const settingsApproval = getSetting(db, 'outreach.require_human_approval', true);
  const requiresApproval = Boolean(settingsApproval || [ 'approval_required' ].includes(channelPolicy?.automation_level) || channelPolicy?.automation_level === 'human_assisted');
  if (requiresApproval) check(Boolean(approvalGranted), 'human_approval_required', 'approval');

  // Unknown decision => block. This is the default outcome.
  const allowed = outcome === 'allow';
  if (!reasons.length) reasons.push({ code: 'all_checks_passed', level: 'info', message: 'All policy checks passed' });
  return finalize(db, {
    ...input, channel, country, contactId: contact?.id || contactId, companyId: company?.id || companyId,
    allowed, outcome, reasons, ruleVersion: RULE_VERSION, actor, persist,
    checks: {
      outboundEnabled, emergencyPaused, channelPolicy, countryPolicy, consentStatus: consent?.status || 'none',
      suppressed: suppressed ? suppressed.reason : null, integrationStatus: integration?.status || 'missing',
      channelSentToday, countrySentToday, campaignSentToday, globalSentToday, route: Boolean(route),
    },
  });
}

function finalize(db, decision) {
  if (decision.persist === false) return decision;
  const decisionId = id('pol');
  const ts = now();
  db.insert('policy_decisions', {
    id: decisionId, action: decision.purpose === 'reply' ? 'reply.send' : 'outreach.send', channel: decision.channel || null,
    country_code: decision.country || null, contact_id: decision.contactId || null, company_id: decision.companyId || null,
    allowed: decision.allowed ? 1 : 0, outcome: decision.outcome || 'block',
    reasons_json: json(decision.reasons || []), rule_version: RULE_VERSION,
    actor_type: decision.actor?.id ? 'user' : 'agent', actor_id: decision.actor?.id || 'policy_engine', created_at: ts,
  });
  if (decision.actor?.id) {
    audit(db, {
      actorType: 'user', actorId: decision.actor.id, actorName: decision.actor.name,
      action: 'policy.evaluate', entityType: decision.contactId ? 'contact' : 'channel',
      entityId: decision.contactId || decision.channel, after: { outcome: decision.outcome, allowed: decision.allowed, reasons: decision.reasons },
    });
  }
  return { ...decision, id: decisionId, ruleVersion: RULE_VERSION };
}

export function assertOutboundAllowed(db, input) {
  const decision = evaluateOutbound(db, input);
  if (!decision.allowed) {
    throw new AppError(422, 'policy_blocked', 'Outbound action blocked by the compliance policy engine', {
      outcome: decision.outcome, reasons: decision.reasons, decisionId: decision.id,
    });
  }
  return decision;
}

export function canContact(db, contactId, channel) {
  const decision = evaluateOutbound(db, { channel, contactId, body: 'Eligibility probe for this channel.', purpose: 'probe', persist: false });
  return { allowed: decision.allowed, outcome: decision.outcome, reasons: decision.reasons };
}

export function listPolicyDecisions(db, query = {}) {
  const where = ['1=1'];
  const params = [];
  if (query.allowed !== undefined) { where.push('allowed = ?'); params.push(query.allowed === 'true' ? 1 : 0); }
  if (query.channel) { where.push('channel = ?'); params.push(query.channel); }
  if (query.companyId) { where.push('company_id = ?'); params.push(query.companyId); }
  return db.all(`SELECT * FROM policy_decisions WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT 300`, ...params)
    .map((d) => ({ ...d, reasons: jsonParse(d.reasons_json, []) }));
}

export function getPolicyMatrix(db) {
  const channels = db.all('SELECT * FROM channel_policies ORDER BY channel');
  const countries = db.all('SELECT * FROM country_policies ORDER BY country_code, channel');
  const markets = db.all('SELECT code, name, enabled, currency, timezone FROM markets ORDER BY priority DESC');
  return {
    channels: channels.map((c) => ({ ...c, followup_days: jsonParse(c.followup_days_json, []) })),
    countries: countries.map((c) => ({ ...c, quiet_hours: jsonParse(c.quiet_hours_json, {}) })),
    markets,
    outbound: {
      enabled: getSetting(db, 'outbound.enabled', false),
      emergencyPaused: getSetting(db, 'outbound.emergency_paused', false) || getSystemState(db, 'outbound.paused', false),
      disabledChannels: getSystemState(db, 'channel.disabled', []),
      requireApproval: getSetting(db, 'outreach.require_human_approval', true),
    },
    ruleVersion: RULE_VERSION,
  };
}

export function updateChannelPolicy(db, channel, patch, actor) {
  if (!CHANNELS.includes(channel)) throw new AppError(400, 'bad_request', 'Unknown channel');
  const policy = db.get('SELECT * FROM channel_policies WHERE channel = ?', channel);
  if (!policy) throw new AppError(404, 'not_found', 'Channel policy not found');
  const data = {};
  if (patch.enabled !== undefined) data.enabled = patch.enabled ? 1 : 0;
  if (patch.automationLevel !== undefined) {
    if (!['disabled', 'human_assisted', 'approval_required', 'autonomous'].includes(patch.automationLevel)) throw new AppError(400, 'bad_request', 'Invalid automation level');
    data.automation_level = patch.automationLevel;
  }
  if (patch.requiresOptin !== undefined) data.requires_optin = patch.requiresOptin ? 1 : 0;
  if (patch.requiresTemplate !== undefined) data.requires_template = patch.requiresTemplate ? 1 : 0;
  if (patch.dailyCap !== undefined) data.daily_cap = Math.max(0, Number(patch.dailyCap));
  if (patch.hourlyCap !== undefined) data.hourly_cap = Math.max(0, Number(patch.hourlyCap));
  if (patch.maxFollowups !== undefined) data.max_followups = Math.max(0, Number(patch.maxFollowups));
  if (patch.followupDays !== undefined) data.followup_days_json = json(patch.followupDays);
  if (patch.notes !== undefined) data.notes = String(patch.notes).slice(0, 2000);
  data.updated_at = now();
  db.update('channel_policies', channel, data, 'channel');
  audit(db, { actorType: 'user', actorId: actor?.id, actorName: actor?.name, action: 'policy.channel.update', entityType: 'channel_policy', entityId: channel, before: policy, after: data });
  return db.get('SELECT * FROM channel_policies WHERE channel = ?', channel);
}

export function updateCountryPolicy(db, countryCode, channel, patch, actor) {
  const policy = db.get('SELECT * FROM country_policies WHERE country_code = ? AND channel = ?', countryCode, channel);
  if (!policy) throw new AppError(404, 'not_found', 'Country policy not found');
  const data = {};
  if (patch.status !== undefined) {
    if (!['draft', 'approved', 'disabled'].includes(patch.status)) throw new AppError(400, 'bad_request', 'Invalid country policy status');
    data.status = patch.status;
  }
  if (patch.reviewStatus !== undefined) {
    if (!['draft', 'approved'].includes(patch.reviewStatus)) throw new AppError(400, 'bad_request', 'Invalid review status');
    data.review_status = patch.reviewStatus;
  }
  if (patch.requiresConsent !== undefined) data.requires_consent = patch.requiresConsent ? 1 : 0;
  if (patch.requiresOptin !== undefined) data.requires_optin = patch.requiresOptin ? 1 : 0;
  if (patch.lawfulBasis !== undefined) data.lawful_basis = String(patch.lawfulBasis).slice(0, 200);
  if (patch.quietHours !== undefined) data.quiet_hours_json = json(patch.quietHours);
  if (patch.dailyCap !== undefined) data.daily_cap = Math.max(0, Number(patch.dailyCap));
  if (patch.notes !== undefined) data.notes = String(patch.notes).slice(0, 2000);
  if (data.status === 'approved' || data.review_status === 'approved') {
    data.version = policy.version + 1;
    data.updated_by = actor?.id || null;
  }
  data.updated_at = now();
  db.update('country_policies', policy.id, data);
  audit(db, { actorType: 'user', actorId: actor?.id, actorName: actor?.name, action: 'policy.country.update', entityType: 'country_policy', entityId: policy.id, before: policy, after: data });
  return db.get('SELECT * FROM country_policies WHERE id = ?', policy.id);
}

export function assertChannelEnabledForSend(db, channel) {
  const policy = db.get('SELECT * FROM channel_policies WHERE channel = ?', channel);
  if (!policy?.enabled) throw new AppError(422, 'policy_blocked', 'Channel is disabled');
  if (policy.automation_level === 'disabled') throw new AppError(422, 'policy_blocked', 'Channel automation is disabled');
}
