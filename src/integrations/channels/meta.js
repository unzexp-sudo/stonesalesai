import { AppError } from '../../util/validate.js';

const DEFAULT_VERSION = 'v23.0';

async function graphRequest(url, { method = 'GET', token, body = null, timeoutMs = 20000 }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const text = await response.text();
    let parsed;
    try { parsed = JSON.parse(text); } catch { parsed = { raw: text }; }
    if (!response.ok) {
      const detail = parsed?.error?.message || parsed?.error?.error_user_msg || text.slice(0, 300);
      throw new AppError(response.status === 429 ? 429 : 502, 'graph_error', `Meta Graph API error (${response.status}): ${detail}`);
    }
    return parsed;
  } catch (error) {
    if (error.name === 'AbortError') throw new AppError(504, 'graph_timeout', 'Meta Graph API timed out');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function graphBase(runtime) {
  const version = runtime.config.apiVersion || DEFAULT_VERSION;
  return `https://graph.facebook.com/${version}`;
}

export async function verifyWhatsApp(runtime) {
  const phoneNumberId = runtime.config.phoneNumberId;
  if (!phoneNumberId) throw new AppError(400, 'whatsapp_config', 'phoneNumberId is required');
  const data = await graphRequest(`${graphBase(runtime)}/${encodeURIComponent(phoneNumberId)}?fields=id,display_phone_number,verified_name,quality_rating`, {
    token: runtime.credentials.token,
    timeoutMs: Number(runtime.config.timeoutMs) || 15000,
  });
  return { ok: true, phone: data.display_phone_number, name: data.verified_name, quality: data.quality_rating };
}

export async function sendWhatsApp(runtime, { to, body, meta = {} }) {
  if (!runtime.credentials.token) throw new AppError(503, 'whatsapp_not_configured', 'WhatsApp access token is missing');
  const phoneNumberId = runtime.config.phoneNumberId;
  if (!phoneNumberId) throw new AppError(503, 'whatsapp_not_configured', 'WhatsApp phone number ID is missing');
  const toPhone = String(to || '').replace(/[^\d]/g, '');
  if (!/^\d{8,15}$/.test(toPhone)) throw new AppError(400, 'bad_recipient', 'WhatsApp recipient number is invalid');
  const payload = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: toPhone,
  };
  if (meta.templateName) {
    payload.type = 'template';
    payload.template = {
      name: meta.templateName,
      language: { code: meta.templateLanguage || runtime.config.templateLanguage || 'en' },
      components: meta.templateParams?.length ? [{
        type: 'body',
        parameters: meta.templateParams.map((value) => ({ type: 'text', text: String(value).slice(0, 1000) })),
      }] : undefined,
    };
  } else {
    payload.type = 'text';
    payload.text = { preview_url: false, body: String(body).slice(0, 4096) };
  }
  const data = await graphRequest(`${graphBase(runtime)}/${encodeURIComponent(phoneNumberId)}/messages`, {
    method: 'POST', token: runtime.credentials.token, body: payload, timeoutMs: Number(runtime.config.timeoutMs) || 20000,
  });
  const externalId = data.messages?.[0]?.id;
  if (!externalId) throw new AppError(502, 'whatsapp_no_id', 'WhatsApp did not return a message ID');
  return { externalId, provider: 'whatsapp_cloud' };
}

export async function verifyInstagram(runtime) {
  const accountId = runtime.config.instagramAccountId;
  if (!accountId) throw new AppError(400, 'instagram_config', 'Instagram professional account ID is required');
  const data = await graphRequest(`${graphBase(runtime)}/${encodeURIComponent(accountId)}?fields=id,username`, {
    token: runtime.credentials.token,
    timeoutMs: Number(runtime.config.timeoutMs) || 15000,
  });
  return { ok: true, id: data.id, username: data.username };
}

export async function sendInstagram(runtime, { to, body }) {
  if (!runtime.credentials.token) throw new AppError(503, 'instagram_not_configured', 'Instagram access token is missing');
  const accountId = runtime.config.instagramAccountId;
  if (!accountId) throw new AppError(503, 'instagram_not_configured', 'Instagram account ID is missing');
  const data = await graphRequest(`${graphBase(runtime)}/${encodeURIComponent(accountId)}/messages`, {
    method: 'POST',
    token: runtime.credentials.token,
    body: { recipient: { id: String(to) }, message: { text: String(body).slice(0, 1000) } },
    timeoutMs: Number(runtime.config.timeoutMs) || 20000,
  });
  const externalId = data.message_id;
  if (!externalId) throw new AppError(502, 'instagram_no_id', 'Instagram did not return a message ID');
  return { externalId, provider: 'instagram_messaging' };
}
