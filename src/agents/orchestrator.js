import { id, now, json, jsonParse } from '../util/ids.js';
import { AppError } from '../util/validate.js';
import { getSystemState, addAlert, activity, audit } from '../db/index.js';
import { chat, chatJson, recordFallback, getAiConfig } from '../ai/gateway.js';
import { buildTools } from './tools.js';
import { logger } from '../util/logger.js';

const registry = new Map();

export function registerAgent(key, handler) {
  registry.set(key, handler);
}

export async function loadAgents() {
  const modules = [
    'market_research', 'company_discovery', 'company_verification', 'import_intelligence',
    'decision_maker_discovery', 'buyer_qualification', 'lead_scoring', 'duplicate_detection',
    'sales_strategy', 'outreach', 'conversation_intelligence', 'followup_intelligence',
  ];
  for (const key of modules) {
    const mod = await import(`./handlers/${key}.js`);
    registerAgent(key, mod.default || mod.run);
  }
}

export function listAgentDefinitions(db) {
  return db.all('SELECT * FROM agent_definitions ORDER BY key').map((row) => ({
    ...row,
    enabled: Boolean(row.enabled),
    allowed_tools: jsonParse(row.allowed_tools_json, []),
    config: jsonParse(row.config_json, {}),
  }));
}

export function agentStats(db) {
  return db.all(
    `SELECT d.key AS agent_key, d.name, d.enabled,
       COUNT(r.id) AS runs,
       SUM(CASE WHEN r.status = 'completed' THEN 1 ELSE 0 END) AS completed,
       SUM(CASE WHEN r.status = 'failed' THEN 1 ELSE 0 END) AS failed,
       SUM(CASE WHEN r.status = 'blocked' THEN 1 ELSE 0 END) AS blocked,
       SUM(r.tokens_in) AS tokens_in, SUM(r.tokens_out) AS tokens_out, SUM(r.cost_micros) AS cost_micros,
       MAX(r.started_at) AS last_run
     FROM agent_definitions d LEFT JOIN agent_runs r ON r.agent_key = d.key
     GROUP BY d.key ORDER BY d.key`,
  );
}

export async function runAgent(db, agentKey, input = {}, { trigger = 'manual', actor = null, timeoutMs = null } = {}) {
  const definition = db.get('SELECT * FROM agent_definitions WHERE key = ?', agentKey);
  if (!definition) throw new AppError(404, 'agent_not_found', `Unknown agent: ${agentKey}`);
  if (!definition.enabled) throw new AppError(422, 'agent_disabled', `Agent ${agentKey} is disabled`);
  const disabled = getSystemState(db, 'agents.disabled', []);
  if (disabled.includes(agentKey)) throw new AppError(422, 'agent_disabled', `Agent ${agentKey} is disabled by an operator`);

  const hourAgo = new Date(Date.now() - 3600_000).toISOString();
  const runsLastHour = db.get('SELECT COUNT(*) AS c FROM agent_runs WHERE agent_key = ? AND started_at >= ?', agentKey, hourAgo).c;
  const runId = id('run');
  const ts = now();
  if (runsLastHour >= definition.max_runs_per_hour) {
    db.insert('agent_runs', {
      id: runId, agent_key: agentKey, status: 'blocked', trigger, input_json: json(input), output_json: null,
      error: 'Agent hourly run limit reached', tokens_in: 0, tokens_out: 0, cost_micros: 0, retries: 0,
      parent_run_id: null, timeout_ms: definition.timeout_ms, started_at: ts, completed_at: ts, created_by: actor?.id || null,
    });
    throw new AppError(429, 'agent_rate_limited', 'Agent hourly run limit reached');
  }

  const allowedTools = jsonParse(definition.allowed_tools_json, []);
  const tools = buildTools(db, agentKey, allowedTools, { maxCalls: Number(definition.max_tool_calls) || 12 });
  const usage = { tokensIn: 0, tokensOut: 0, costMicros: 0, aiCalls: 0, fallbackCalls: 0 };
  const decisions = [];
  const escalations = [];
  const aiConfig = getAiConfig(db);

  const ctx = {
    input,
    runId,
    agentKey,
    trigger,
    now,
    tools,
    ai: {
      available: aiConfig.available,
      provider: aiConfig.provider,
      model: aiConfig.model,
      async chat(opts = {}) {
        if (!aiConfig.available) { recordFallback(db, { agentKey, purpose: opts.purpose || 'agent' }); usage.fallbackCalls += 1; return null; }
        try {
          const result = await chat(db, { ...opts, agentKey });
          usage.tokensIn += result.usage?.input_tokens || 0;
          usage.tokensOut += result.usage?.output_tokens || 0;
          usage.aiCalls += 1;
          return result;
        } catch (error) {
          logger.warn('AI call failed in agent', { agentKey, error });
          recordFallback(db, { agentKey, purpose: opts.purpose || 'agent', detail: error.message });
          usage.fallbackCalls += 1;
          return null;
        }
      },
      async json(opts = {}) {
        if (!aiConfig.available) { recordFallback(db, { agentKey, purpose: opts.purpose || 'agent_json' }); usage.fallbackCalls += 1; return null; }
        try {
          const result = await chatJson(db, { ...opts, agentKey });
          usage.tokensIn += result.usage?.input_tokens || 0;
          usage.tokensOut += result.usage?.output_tokens || 0;
          usage.aiCalls += 1;
          return result;
        } catch (error) {
          logger.warn('AI JSON call failed in agent', { agentKey, error });
          recordFallback(db, { agentKey, purpose: opts.purpose || 'agent_json', detail: error.message });
          usage.fallbackCalls += 1;
          return null;
        }
      },
    },
    decide(decision, rationale = null, confidence = null, entity = {}) {
      const decisionId = id('dec');
      db.insert('agent_decisions', {
        id: decisionId, run_id: runId, agent_key: agentKey, decision: String(decision).slice(0, 1000),
        rationale: rationale ? String(rationale).slice(0, 4000) : null,
        confidence: confidence === null ? null : Math.max(0, Math.min(1, Number(confidence))),
        entity_type: entity.type || null, entity_id: entity.id || null, created_at: now(),
      });
      decisions.push({ id: decisionId, decision, rationale, confidence });
      return decisionId;
    },
    escalate(reason, { severity = 'warning', companyId = null, contactId = null, detail = {} } = {}) {
      const escalationId = id('esc');
      db.insert('agent_escalations', {
        id: escalationId, agent_key: agentKey, run_id: runId, company_id: companyId, contact_id: contactId,
        severity, reason: String(reason).slice(0, 2000), detail_json: json(detail), status: 'open',
        created_at: now(), resolved_by: null, resolved_at: null,
      });
      addAlert(db, {
        severity: severity === 'critical' ? 'critical' : 'warning', type: 'agent.escalation',
        message: `${agentKey}: ${reason}`.slice(0, 1000), entityType: companyId ? 'company' : 'agent', entityId: companyId || agentKey,
      });
      escalations.push({ id: escalationId, reason, severity });
      return escalationId;
    },
    log(message, fields = {}) {
      logger.info(`[${agentKey}] ${message}`, { runId, ...fields });
    },
  };

  db.insert('agent_runs', {
    id: runId, agent_key: agentKey, status: 'running', trigger, input_json: json(input), output_json: null,
    error: null, tokens_in: 0, tokens_out: 0, cost_micros: 0, retries: 0, parent_run_id: null,
    timeout_ms: timeoutMs || definition.timeout_ms, started_at: ts, completed_at: null, created_by: actor?.id || null,
  });

  const researchAgents = new Set(['company_verification', 'import_intelligence', 'decision_maker_discovery', 'buyer_qualification', 'duplicate_detection']);
  let researchRunId = null;
  if (input.companyId && researchAgents.has(agentKey)) {
    researchRunId = id('rsr');
    db.insert('research_runs', {
      id: researchRunId, company_id: input.companyId, agent_run_id: runId, agent_key: agentKey, status: 'running',
      query: JSON.stringify(input).slice(0, 2000), findings_json: '{}', sources_count: 0, started_at: now(), completed_at: null, error: null,
    });
    db.run('UPDATE companies SET last_researched_at = ?, updated_at = ? WHERE id = ?', now(), now(), input.companyId);
  }
  const handler = registry.get(agentKey);
  if (!handler) {
    db.run('UPDATE agent_runs SET status = \'failed\', error = ?, completed_at = ? WHERE id = ?', 'Agent handler is not implemented', now(), runId);
    throw new AppError(500, 'agent_missing', 'Agent handler is not implemented');
  }
  let timer;
  try {
    const result = await Promise.race([
      handler(ctx),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new AppError(504, 'agent_timeout', `Agent ${agentKey} timed out`)), timeoutMs || definition.timeout_ms);
      }),
    ]);
    clearTimeout(timer);
    const output = result ?? {};
    if (JSON.stringify(output).length > 200_000) throw new AppError(500, 'agent_output_too_large', 'Agent output exceeded the size limit');
    db.run(
      `UPDATE agent_runs SET status = 'completed', output_json = ?, tokens_in = ?, tokens_out = ?, cost_micros = ?, completed_at = ? WHERE id = ?`,
      json(output), usage.tokensIn, usage.tokensOut, usage.costMicros, now(), runId,
    );
    if (researchRunId) {
      db.run('UPDATE research_runs SET status = \'completed\', findings_json = ?, sources_count = ?, completed_at = ? WHERE id = ?', json(output).slice(0, 100000), Array.isArray(output.sources) ? output.sources.length : 0, now(), researchRunId);
    }
    if (output.companyId) {
      activity(db, {
        entityType: 'company', entityId: output.companyId, companyId: output.companyId,
        type: `agent.${agentKey}.completed`, actorType: 'agent', actorId: agentKey,
        summary: `Agent ${agentKey} completed`, detail: { runId, decisions: decisions.length, escalations: escalations.length },
      });
    }
    return { runId, agentKey, status: 'completed', output, usage, decisions, escalations };
  } catch (error) {
    clearTimeout(timer);
    if (researchRunId) db.run('UPDATE research_runs SET status = \'failed\', error = ?, completed_at = ? WHERE id = ?', String(error.message).slice(0, 1000), now(), researchRunId);
    db.run(
      'UPDATE agent_runs SET status = \'failed\', error = ?, tokens_in = ?, tokens_out = ?, cost_micros = ?, completed_at = ? WHERE id = ?',
      String(error.message).slice(0, 2000), usage.tokensIn, usage.tokensOut, usage.costMicros, now(), runId,
    );
    addAlert(db, {
      severity: error instanceof AppError && error.code === 'agent_timeout' ? 'critical' : 'warning',
      type: 'agent.failed', message: `${agentKey} failed: ${error.message}`.slice(0, 1000),
      entityType: 'agent', entityId: agentKey,
    });
    logger.error('Agent run failed', { agentKey, runId, error });
    const wrapped = error instanceof AppError ? error : new AppError(500, 'agent_failed', 'Agent execution failed');
    wrapped.runId = runId;
    throw wrapped;
  }
}

export function agentRunDetail(db, runId) {
  const run = db.get('SELECT * FROM agent_runs WHERE id = ?', runId);
  if (!run) throw new AppError(404, 'not_found', 'Agent run not found');
  const decisions = db.all('SELECT * FROM agent_decisions WHERE run_id = ? ORDER BY created_at', runId);
  const escalations = db.all('SELECT * FROM agent_escalations WHERE run_id = ? ORDER BY created_at', runId);
  return { ...run, input: jsonParse(run.input_json, {}), output: jsonParse(run.output_json, {}), decisions, escalations };
}

export function listAgentRuns(db, query = {}) {
  const where = ['1=1'];
  const params = [];
  if (query.agent) { where.push('agent_key = ?'); params.push(query.agent); }
  if (query.status) { where.push('status = ?'); params.push(query.status); }
  return db.all(`SELECT * FROM agent_runs WHERE ${where.join(' AND ')} ORDER BY started_at DESC LIMIT 200`, ...params)
    .map((r) => ({ ...r, input: jsonParse(r.input_json, {}), output: jsonParse(r.output_json, {}) }));
}

export function updateAgentDefinition(db, key, patch, actor) {
  const row = db.get('SELECT * FROM agent_definitions WHERE key = ?', key);
  if (!row) throw new AppError(404, 'not_found', 'Agent not found');
  const data = {};
  if (patch.enabled !== undefined) data.enabled = patch.enabled ? 1 : 0;
  if (patch.maxRunsPerHour !== undefined) data.max_runs_per_hour = Math.max(1, Math.min(1000, Number(patch.maxRunsPerHour)));
  if (patch.maxToolCalls !== undefined) data.max_tool_calls = Math.max(1, Math.min(100, Number(patch.maxToolCalls)));
  if (patch.timeoutMs !== undefined) data.timeout_ms = Math.max(5000, Math.min(600000, Number(patch.timeoutMs)));
  if (patch.config !== undefined) data.config_json = json(patch.config);
  if (!Object.keys(data).length) return row;
  data.updated_at = now();
  db.update('agent_definitions', key, data, 'key');
  audit(db, { actorType: 'user', actorId: actor?.id, actorName: actor?.name, action: 'agent.update', entityType: 'agent', entityId: key, before: row, after: data });
  return db.get('SELECT * FROM agent_definitions WHERE key = ?', key);
}

export function listEscalations(db, { status = 'open' } = {}) {
  return db.all('SELECT * FROM agent_escalations WHERE status = ? ORDER BY created_at DESC LIMIT 200', status)
    .map((e) => ({ ...e, detail: jsonParse(e.detail_json, {}) }));
}

export function resolveEscalation(db, escalationId, actor, resolution = null) {
  const row = db.get('SELECT * FROM agent_escalations WHERE id = ?', escalationId);
  if (!row) throw new AppError(404, 'not_found', 'Escalation not found');
  db.run('UPDATE agent_escalations SET status = \'resolved\', resolved_by = ?, resolved_at = ? WHERE id = ?', actor?.id || null, now(), escalationId);
  audit(db, { actorType: 'user', actorId: actor?.id, actorName: actor?.name, action: 'agent.escalation.resolve', entityType: 'agent_escalation', entityId: escalationId, after: { resolution } });
  return db.get('SELECT * FROM agent_escalations WHERE id = ?', escalationId);
}
