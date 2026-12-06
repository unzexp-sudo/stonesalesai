import { id, now } from '../util/ids.js';
import { AppError } from '../util/validate.js';
import { getIntegrationRuntime, setIntegrationStatus } from '../integrations/registry.js';
import { logger } from '../util/logger.js';

const DEFAULT_BASE = 'https://api.openai.com/v1';
const DEFAULT_ANTHROPIC = 'https://api.anthropic.com/v1';

export function getAiConfig(db) {
  const runtime = getIntegrationRuntime(db, 'ai_gateway');
  if (!runtime || !runtime.enabled) return { available: false, provider: null, reason: 'AI gateway integration is disabled.' };
  const provider = runtime.config.provider || 'openai';
  const model = runtime.config.model || '';
  const apiKey = runtime.credentials.apiKey || '';
  if (!apiKey || !model) return { available: false, provider, model, reason: 'AI provider credentials/model are not configured. Deterministic engines are in use.' };
  return {
    available: true, provider, model, apiKey,
    baseUrl: runtime.config.baseUrl || (provider === 'anthropic' ? DEFAULT_ANTHROPIC : DEFAULT_BASE),
    timeoutMs: Number(runtime.config.timeoutMs) || 45000,
    maxTokens: Number(runtime.config.maxTokens) || 1200,
    temperature: Number(runtime.config.temperature ?? 0.2),
  };
}

function parseJsonResponse(text) {
  const raw = String(text || '').trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  const candidate = fenced ? fenced[1].trim() : raw;
  const first = candidate.indexOf('{');
  const last = candidate.lastIndexOf('}');
  if (first >= 0 && last > first) {
    try { return JSON.parse(candidate.slice(first, last + 1)); } catch { /* fall through */ }
  }
  try { return JSON.parse(candidate); } catch { return null; }
}

function recordCall(db, { agentKey, purpose, status, provider, model, latencyMs, tokensIn = 0, tokensOut = 0, costMicros = 0, fallback = false, error = null }) {
  try {
    db.insert('ai_calls', {
      id: id('aic'), provider: provider || 'none', model: model || 'none', agent_key: agentKey || null,
      purpose: purpose || null, status, latency_ms: latencyMs || null, tokens_in: tokensIn || 0,
      tokens_out: tokensOut || 0, cost_micros: costMicros || 0, fallback: fallback ? 1 : 0,
      error: error ? String(error).slice(0, 1000) : null, created_at: now(),
    });
  } catch (err) { logger.error('Failed to record AI usage', { error: err }); }
}

async function postWithRetry(url, options, { retries = 2, timeoutMs = 45000 } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, { ...options, signal: controller.signal });
      const text = await response.text();
      clearTimeout(timer);
      if (response.status === 429 || response.status >= 500) {
        lastError = new AppError(502, 'ai_upstream', `AI provider HTTP ${response.status}`);
        if (attempt < retries) {
          await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
          continue;
        }
        throw lastError;
      }
      if (!response.ok) throw new AppError(502, 'ai_upstream', `AI provider error HTTP ${response.status}: ${text.slice(0, 300)}`);
      return { response, text };
    } catch (error) {
      clearTimeout(timer);
      lastError = error;
      if (error.name === 'AbortError') lastError = new AppError(504, 'ai_timeout', 'AI provider timed out');
      if (attempt >= retries) throw lastError;
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
    }
  }
  throw lastError;
}

export async function chat(db, { messages, system, agentKey = null, purpose = null, maxTokens = null, temperature = null, json = false }) {
  const config = getAiConfig(db);
  if (!config.available) throw new AppError(503, 'ai_not_configured', config.reason || 'AI is not configured');
  const start = Date.now();
  const allMessages = system ? [{ role: 'system', content: system }, ...messages] : messages;
  try {
    let text;
    let usage = { input_tokens: 0, output_tokens: 0 };
    if (config.provider === 'anthropic') {
      const response = await postWithRetry(`${config.baseUrl.replace(/\/$/, '')}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': config.apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({
          model: config.model, max_tokens: maxTokens || config.maxTokens, temperature: temperature ?? config.temperature,
          system: system || undefined,
          messages: messages.map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content })),
        }),
      }, { timeoutMs: config.timeoutMs });
      const parsed = JSON.parse(response.text);
      text = (parsed.content || []).filter((part) => part.type === 'text').map((part) => part.text).join('\n');
      usage = { input_tokens: parsed.usage?.input_tokens || 0, output_tokens: parsed.usage?.output_tokens || 0 };
    } else {
      const body = {
        model: config.model, messages: allMessages, temperature: temperature ?? config.temperature,
        max_tokens: maxTokens || config.maxTokens,
      };
      if (json) body.response_format = { type: 'json_object' };
      const response = await postWithRetry(`${config.baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${config.apiKey}` },
        body: JSON.stringify(body),
      }, { timeoutMs: config.timeoutMs });
      const parsed = JSON.parse(response.text);
      text = parsed.choices?.[0]?.message?.content || '';
      usage = { input_tokens: parsed.usage?.prompt_tokens || 0, output_tokens: parsed.usage?.completion_tokens || 0 };
    }
    const latency = Date.now() - start;
    recordCall(db, {
      agentKey, purpose, status: 'success', provider: config.provider, model: config.model, latencyMs: latency,
      tokensIn: usage.input_tokens, tokensOut: usage.output_tokens,
      costMicros: 0,
    });
    return { text, json: json ? parseJsonResponse(text) : null, provider: config.provider, model: config.model, usage, mode: 'ai' };
  } catch (error) {
    recordCall(db, {
      agentKey, purpose, status: 'error', provider: config.provider, model: config.model,
      latencyMs: Date.now() - start, error: error.message,
    });
    if (error instanceof AppError) throw error;
    throw new AppError(502, 'ai_failed', 'AI provider call failed');
  }
}

export async function chatJson(db, opts) {
  const result = await chat(db, { ...opts, json: true });
  if (!result.json) throw new AppError(502, 'ai_invalid_output', 'AI returned output that was not valid JSON');
  return result;
}

export function recordFallback(db, { agentKey, purpose, detail = null }) {
  recordCall(db, { agentKey, purpose, status: 'fallback', provider: 'deterministic', model: 'stone-rules-v1', fallback: true, error: detail });
}

export async function testAi(db) {
  const result = await chat(db, {
    system: 'Reply with exactly the word OK and nothing else.',
    messages: [{ role: 'user', content: 'Connectivity test.' }],
    maxTokens: 10, agentKey: 'system', purpose: 'integration_test',
  });
  return { ok: /OK/i.test(result.text), model: result.model, provider: result.provider, usage: result.usage };
}

export function aiUsageSummary(db) {
  return db.all(
    `SELECT date(created_at) AS day, provider, model, status, COUNT(*) AS calls,
            SUM(tokens_in) AS tokens_in, SUM(tokens_out) AS tokens_out, SUM(cost_micros) AS cost_micros
     FROM ai_calls GROUP BY day, provider, model, status ORDER BY day DESC LIMIT 60`,
  );
}
