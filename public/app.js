/* Stone Intelligence AI — dependency-free SPA */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = (v) => v ? new Date(v).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
const fmtDay = (v) => v ? new Date(v).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '—';
const money = (cents, cur = 'USD') => `${cur} ${((Number(cents) || 0) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const safeHref = (value) => /^https?:\/\//i.test(String(value || '')) ? value : '#';
const initials = (name) => String(name || '?').split(/\s+/).slice(0, 2).map((x) => x[0]).join('').toUpperCase();
const pct = (n) => `${Number(n || 0).toFixed(1)}%`;

const S = {
  user: null, csrf: null, permissions: new Set(), route: { name: 'overview', parts: [] },
  selectedCompany: null, companyTab: 'overview', selectedConversation: null, inboxFilter: 'open',
  knowledgeTab: 'documents', settingsTab: 'general', campaignId: null, loginEmail: '',
};

const NAV = [
  { group: 'Operate', items: [
    ['overview', 'Overview', '◈', 'report.read'], ['market', 'Market Intelligence', '◎', 'market.read'],
    ['companies', 'Companies', '▣', 'company.read'], ['contacts', 'Contacts', '◉', 'contact.read'],
    ['pipeline', 'Pipeline', '▤', 'opportunity.read'], ['inbox', 'Unified Inbox', '✉', 'conversation.read'],
  ] },
  { group: 'Revenue', items: [
    ['outreach', 'Outreach', '↗', 'outreach.read'], ['campaigns', 'Campaigns', '⚑', 'campaign.read'],
    ['knowledge', 'Company Knowledge', '▦', 'knowledge.read'], ['pricing', 'Pricing & Quotes', '¤', 'pricing.read'],
    ['research', 'Research Queue', '⌕', 'company.read'], ['learning', 'Learning', '∿', 'learning.read'],
  ] },
  { group: 'Control', items: [
    ['agents', 'AI Agents', '⬡', 'agent.read'], ['approvals', 'Approvals', '✓', 'approval.read'],
    ['integrations', 'Integrations', '⇄', 'integration.read'], ['settings', 'Settings & Audit', '⚙', 'settings.read'],
  ] },
];

const KNOWN_COUNTRIES = [['ID','Indonesia'],['VN','Vietnam'],['TH','Thailand'],['MY','Malaysia'],['SG','Singapore'],['PH','Philippines'],['KH','Cambodia'],['IN','India'],['AU','Australia']];

function has(perm) { return S.permissions.has(perm); }
function canAny(...perms) { return perms.some((p) => has(p)); }

async function api(path, { method = 'GET', body, form, headers = {}, allowAuthError = false } = {}) {
  const opts = { method, headers: { ...headers }, credentials: 'same-origin' };
  if (S.csrf && !['GET', 'HEAD'].includes(method)) opts.headers['X-CSRF-Token'] = S.csrf;
  if (form) opts.body = form;
  else if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  const res = await fetch(path, opts);
  let payload = null;
  const text = await res.text();
  try { payload = text ? JSON.parse(text) : null; } catch { payload = { raw: text }; }
  if (res.status === 401 && !allowAuthError) { S.user = null; renderLogin(); throw new Error('Session expired'); }
  if (res.status === 403 && payload?.error?.code === 'password_change_required' && !allowAuthError) { renderChangePassword(); throw new Error('Password change required'); }
  if (!res.ok) {
    const unreachable = [502, 503, 504].includes(res.status);
    const message = unreachable
      ? `The server is not responding (HTTP ${res.status}). The deployment may still be starting, or it stopped — check the host logs for the last error line.`
      : (payload?.error?.message || `Request failed (${res.status})`);
    const err = new Error(message);
    err.status = res.status; err.payload = payload;
    throw err;
  }
  return payload;
}

function toast(message, type = '') {
  const root = $('#toast');
  const el = document.createElement('div');
  el.className = `t ${type}`;
  el.textContent = message;
  root.appendChild(el);
  setTimeout(() => el.remove(), 5200);
}

function errorText(err) {
  const reasons = err?.payload?.error?.details?.reasons;
  if (Array.isArray(reasons) && reasons.length) return `${err.message}: ${reasons.map((r) => r.message || r.code).slice(0, 4).join('; ')}`;
  return err?.message || 'Something went wrong';
}

function pill(value, tone = '') {
  const map = { verified: 'green', qualified: 'green', won: 'green', operational: 'green', active: 'green', approved: 'green', connected: 'green', A: 'green', B: 'blue', C: 'amber', D: 'gray', failed: 'red', blocked: 'red', error: 'red', disabled: 'red', rejected: 'red', pending_approval: 'amber', needs_review: 'amber', awaiting_credentials: 'amber', awaiting_approval: 'amber', awaiting_subscription: 'amber', draft: 'gray', qualifying: 'blue', pending: 'amber', sent: 'blue', delivered: 'green', responded: 'blue', interested: 'green', lost: 'red' };
  return `<span class="tag ${tone || map[String(value).toLowerCase()] || ''}">${esc(value || '—')}</span>`;
}

function barChart(series, key = 'count') {
  const max = Math.max(1, ...series.map((s) => Number(s[key]) || 0));
  return `<div class="chart">${series.map((s) => `<div class="col" style="height:${Math.max(3, (Number(s[key]) || 0) / max * 100)}%" title="${esc(s.day || s.label || '')}: ${s[key]}"></div>`).join('')}</div>
    <div class="chart-labels">${series.map((s) => `<span>${esc((s.day || '').slice(5) || s.label || '')}</span>`).join('')}</div>`;
}

function scoreBar(label, item) {
  const pct = item.max ? Math.max(0, Math.min(100, (item.points / item.max) * 100)) : 0;
  return `<div style="margin-bottom:10px"><div class="inline"><span class="small" style="flex:1">${esc(label.replaceAll('_',' '))}</span><span class="tiny muted">${item.points}/${item.max}</span></div><div class="bar"><span style="width:${pct}%"></span></div><div class="tiny faint" style="margin-top:3px">${esc((item.reasons || []).slice(0,2).join(' '))}</div></div>`;
}

function statusDot(status) {
  const tone = ['operational','tested','connected','active','verified'].includes(status) ? 'var(--green)' : ['error','failed','disabled'].includes(status) ? 'var(--red)' : 'var(--accent)';
  return `<span class="dot" style="color:${tone}"></span>`;
}

function navHtml() {
  return NAV.map((group) => `<div class="nav-group">${group.group}</div>${group.items.filter(([, , , perm]) => has(perm)).map(([key, label, ico]) => `<a href="#/${key}" class="${S.route.name === key ? 'active' : ''}"><span class="ico">${ico}</span>${esc(label)}</a>`).join('')}`).join('');
}

function shell(title, content, subtitle = '', actions = '') {
  $('#app').className = 'app';
  $('#app').innerHTML = `
    <aside class="sidebar">
      <div class="brand"><div class="logo-mark">S</div><div><div class="name">Stone Intelligence</div><div class="sub">Export Sales OS</div></div></div>
      <nav class="nav">${navHtml()}</nav>
      <div class="sidebar-foot">
        <div class="user">${esc(S.user?.name || '')}</div>
        <div>${esc(S.user?.role || '')} · ${esc(S.user?.email || '')}</div>
        <div style="margin-top:8px"><a href="#/settings" class="small">Settings</a> · <a href="#" id="logout-link" class="small">Sign out</a></div>
      </div>
    </aside>
    <main class="main">
      <header class="topbar">
        <div><div class="title">${esc(title)}</div>${subtitle ? `<div class="crumb">${esc(subtitle)}</div>` : ''}</div>
        <div class="spacer"></div>
        <div class="inline">${actions}<button class="btn sm ghost" id="refresh-btn">Refresh</button></div>
      </header>
      <div class="content" id="content">${content}</div>
    </main>`;
  $('#refresh-btn')?.addEventListener('click', () => render());
  $('#logout-link')?.addEventListener('click', async (e) => { e.preventDefault(); try { await api('/api/auth/logout', { method: 'POST' }); } catch {} S.user = null; S.csrf = null; renderLogin(); });
}

function setTitle(title, subtitle = '') {
  const el = $('.topbar .title'); if (el) el.textContent = title;
  const crumb = $('.topbar .crumb'); if (crumb) crumb.textContent = subtitle;
}

function openModal({ title, body, submitLabel = 'Save', onSubmit, wide = false, cancelLabel = 'Cancel', hideSubmit = false }) {
  $('#modal-root').innerHTML = `<div class="modal-backdrop"><div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true"><div class="m-head"><h3>${esc(title)}</h3><div class="spacer"></div><button class="btn sm ghost" id="modal-x">✕</button></div><form id="modal-form"><div class="m-body">${body}</div><div class="m-foot"><button type="button" class="btn ghost" id="modal-cancel">${esc(cancelLabel)}</button>${hideSubmit ? '' : `<button type="submit" class="btn primary">${esc(submitLabel)}</button>`}</div></form></div></div>`;
  const close = () => { $('#modal-root').innerHTML = ''; };
  $('#modal-x').onclick = close; $('#modal-cancel').onclick = close;
  $('#modal-form').onsubmit = async (e) => {
    e.preventDefault();
    const submit = $('#modal-form button[type=submit]');
    if (submit) { submit.disabled = true; submit.textContent = 'Working…'; }
    try {
      const fd = new FormData(e.target);
      const data = Object.fromEntries(fd.entries());
      for (const el of $$('input[type=checkbox]', e.target)) data[el.name] = el.checked;
      const outcome = await onSubmit(data, close);
      if (outcome !== false) close();
    } catch (err) { toast(errorText(err), 'err'); }
    finally { if (submit) { submit.disabled = false; submit.textContent = submitLabel; } }
  };
  setTimeout(() => $('#modal-form input, #modal-form textarea, #modal-form select')?.focus(), 30);
}

function jsonBlock(value) { return `<pre class="mono" style="white-space:pre-wrap;max-height:300px;overflow:auto;background:#0b1420;border:1px solid var(--line);border-radius:8px;padding:10px">${esc(JSON.stringify(value, null, 2))}</pre>`; }

/* ---------------- Authentication ---------------- */
function renderLogin(error = '') {
  $('#app').className = 'login-wrap';
  $('#app').innerHTML = `
    <section class="login-left">
      <div><div class="inline"><div class="logo-mark">S</div><div><div class="name" style="font-weight:750">STONE INTELLIGENCE AI</div><div class="tiny faint">INTERNATIONAL EXPORT SALES OPERATING SYSTEM</div></div></div>
        <h1>An AI sales department, under your control.</h1>
        <p class="pitch">Discover, verify, qualify and engage international buyers. Every claim is sourced. Every external action passes an independent policy engine. Your catalogue, pricing and permissions remain yours.</p>
        <div class="feature-list">
          <div class="feature"><span class="n">01</span><span>Twelve coordinated research and sales agents with a central orchestrator.</span></div>
          <div class="feature"><span class="n">02</span><span>Evidence-first CRM: confirmed, inferred and unknown are kept separate.</span></div>
          <div class="feature"><span class="n">03</span><span>Independent compliance gate, human approvals and emergency stop controls.</span></div>
          <div class="feature"><span class="n">04</span><span>Official channel adapters only. No scraping, no unauthorised automation.</span></div>
        </div>
      </div>
      <div class="tiny faint">Environment-native build · Node + SQLite · no third-party runtime dependencies</div>
    </section>
    <section class="login-right">
      <div class="login-box">
        <div class="logo-mark" style="margin-bottom:16px">S</div>
        <h2>Sign in</h2>
        <p class="muted small">Use the administrator credentials created during installation.</p>
        ${error ? `<div class="callout danger" style="margin:12px 0">${esc(error)}</div>` : ''}
        <form id="login-form">
          <label class="field"><span class="lbl">Email</span><input class="input" type="email" name="email" autocomplete="username" required value="${esc(S.loginEmail)}"></label>
          <label class="field"><span class="lbl">Password</span><input class="input" type="password" name="password" autocomplete="current-password" required></label>
          <button class="btn primary" style="width:100%;padding:11px" type="submit">Sign in</button>
        </form>
        <div class="help">First run? If <code>ADMIN_PASSWORD</code> was set it must be at least <strong>12 characters</strong>. Otherwise the one-time administrator credentials are in <code>var/initial-admin.txt</code> on the host. Change the password at first login. External integrations remain unconfigured until you supply credentials and complete review.</div>
      </div>
    </section>`;
  $('#login-form').onsubmit = async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.target).entries());
    S.loginEmail = data.email;
    const btn = e.target.querySelector('button');
    btn.disabled = true; btn.textContent = 'Signing in…';
    try {
      const result = await api('/api/auth/login', { method: 'POST', body: data, allowAuthError: true });
      S.user = result.user; S.csrf = result.csrf; S.permissions = new Set(result.permissions || []);
      if (result.user.mustChangePassword) { renderChangePassword(data.password); return; }
      if (!location.hash) location.hash = '#/overview';
      await render();
    } catch (err) {
      renderLogin(err.message === 'Invalid email or password' ? 'Invalid email or password.' : errorText(err));
    }
  };
}

function renderChangePassword(currentPassword = '') {
  $('#app').className = 'login-wrap';
  $('#app').innerHTML = `<section class="login-left"><div><div class="inline"><div class="logo-mark">S</div><div><div class="name" style="font-weight:750">STONE INTELLIGENCE AI</div><div class="tiny faint">SECURITY</div></div></div><h1>Set a permanent administrator password.</h1><p class="pitch">The one-time password must be replaced before the platform can be used. Passwords are hashed with scrypt; sessions are HttpOnly and CSRF-protected.</p></div><div class="tiny faint">Minimum 12 characters. Do not reuse a password.</div></section>
    <section class="login-right"><div class="login-box"><h2>Change password</h2><p class="muted small">Signed in as ${esc(S.user?.email || '')}</p>
    <form id="pw-form"><label class="field"><span class="lbl">Current password</span><input class="input" type="password" name="currentPassword" id="current-password" required value="${esc(currentPassword)}"></label>
    <label class="field"><span class="lbl">New password</span><input class="input" type="password" name="newPassword" minlength="12" required></label>
    <label class="field"><span class="lbl">Confirm new password</span><input class="input" type="password" name="confirmPassword" minlength="12" required></label>
    <button class="btn primary" style="width:100%;padding:11px" type="submit">Update password</button></form>
    <div class="help">After changing the password, delete <code>var/initial-admin.txt</code> from the host.</div></div></section>`;
  $('#pw-form').onsubmit = async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.target).entries());
    if (data.newPassword !== data.confirmPassword) return toast('Passwords do not match', 'err');
    const btn = e.target.querySelector('button'); btn.disabled = true; btn.textContent = 'Updating…';
    try {
      const result = await api('/api/auth/change-password', { method: 'POST', body: { currentPassword: data.currentPassword, newPassword: data.newPassword } });
      S.user = result.user; S.csrf = result.csrf; S.permissions = new Set(result.permissions || []);
      toast('Password updated', 'ok');
      if (!location.hash) location.hash = '#/overview';
      await render();
    } catch (err) { toast(errorText(err), 'err'); btn.disabled = false; btn.textContent = 'Update password'; }
  };
}

/* ---------------- Top-level render ---------------- */
async function render() {
  if (!S.user) { renderLogin(); return; }
  const hash = location.hash.replace(/^#\/?/, '') || 'overview';
  const [nameRaw, ...parts] = hash.split('/');
  const [name, queryString = ''] = nameRaw.split('?');
  S.query = Object.fromEntries(new URLSearchParams(queryString));
  S.route = { name: name || 'overview', parts };
  const renderers = {
    overview: renderOverview, market: renderMarket, companies: renderCompanies, contacts: renderContacts,
    pipeline: renderPipeline, inbox: renderInbox, outreach: renderOutreach, campaigns: renderCampaigns,
    knowledge: renderKnowledge, pricing: renderPricing, research: renderResearchQueue, learning: renderLearning,
    agents: renderAgents, approvals: renderApprovals, integrations: renderIntegrations, settings: renderSettings,
  };
  const fn = renderers[S.route.name] || renderOverview;
  $('#content')?.classList.add('hidden');
  try { await fn(); } catch (err) {
    if (!S.user) return;
    shell('Error', `<div class="panel"><div class="panel-body"><div class="callout danger">${esc(errorText(err))}</div><button class="btn" id="error-reload">Reload</button></div></div>`, 'Unable to load this view');
    toast(errorText(err), 'err');
    $('#error-reload')?.addEventListener('click', () => location.reload());
  }
}

window.addEventListener('hashchange', () => render());
window.addEventListener('DOMContentLoaded', async () => {
  try {
    const status = await api('/api/bootstrap/status', { allowAuthError: true });
    if (!status.hasUsers) { renderLogin('No administrator account exists. Create one with scripts/create-admin.js.'); return; }
  } catch {}
  try {
    const me = await api('/api/auth/me', { allowAuthError: true });
    S.user = me.user; S.csrf = me.csrf; S.permissions = new Set(me.permissions || []);
    if (me.user.mustChangePassword) { renderChangePassword(); return; }
    if (!location.hash) location.hash = '#/overview';
    await render();
  } catch { renderLogin(); }
});

/* ---------------- Overview ---------------- */
async function renderOverview() {
  const d = await api('/api/dashboard/overview');
  let tasks = { tasks: [] };
  try { tasks = await api('/api/tasks?status=open'); } catch {}
  const m = d.metrics;
  const kpi = (label, value, hint, tone = '') => `<div class="kpi ${tone}"><div class="label">${esc(label)}</div><div class="value">${value}</div><div class="hint">${esc(hint || '')}</div></div>`;
  const actions = `<a class="btn sm" href="#/companies">Companies</a>${has('agent.run') ? `<button class="btn sm primary" id="quick-research">Run market research</button>` : ''}`;
  const content = `
    <div class="grid c4">
      ${kpi('New companies today', m.newToday, `${m.totalCompanies} total · ${d.capacity.targetMin}–${d.capacity.targetMax} daily target`)}
      ${kpi('Verified', m.verified, `${m.qualified} qualified · ${m.blocked} blocked`, '')}
      ${kpi('Outreach sent', m.outbound, `${m.replyRate}% conversation reply rate`)}
      ${kpi('Positive replies', m.positiveIntents, `${m.positiveReplyRate}% of replies · ${m.catalogueRequests} catalogue requests`)}
    </div>
    <div class="grid c4" style="margin-top:16px">
      ${kpi('Opportunities', m.opportunities, `${money(m.openPipelineCents)} open pipeline`)}
      ${kpi('Won', m.won, `${money(m.wonValueCents)} recorded value`, 'good')}
      ${kpi('Quotation requests', m.quotationRequests, `${m.quoteCount} quotations created`)}
      ${kpi('Needs attention', m.pendingApprovals + m.openAlerts + m.failedJobs, `${m.pendingApprovals} approvals · ${m.openAlerts} alerts · ${m.failedJobs} failed jobs`, m.pendingApprovals + m.openAlerts + m.failedJobs ? 'accent' : '')}
    </div>
    <div class="grid c23" style="margin-top:16px">
      <div class="panel">
        <div class="panel-head"><h2>Discovery activity — 14 days</h2><div class="spacer"></div><span class="tag ${d.capacity.autoResearch ? 'green' : 'amber'}">${d.capacity.autoResearch ? 'Auto research on' : 'Auto research off'}</span></div>
        <div class="panel-body">${barChart(d.dailyDiscovery)}<div class="inline" style="margin-top:12px"><span class="small muted">New companies per day</span><div class="spacer" style="flex:1"></div><span class="small">${m.newWeek} in the last 7 days</span></div></div>
      </div>
      <div class="panel">
        <div class="panel-head"><h2>Pipeline</h2><div class="spacer"></div><a class="small" href="#/pipeline">Open CRM →</a></div>
        <div class="panel-body flush"><div class="list" style="padding:0 18px">
          ${d.pipeline.filter((s) => s.count > 0).slice(0, 9).map((s) => `<div class="list-item"><div class="grow"><div class="title">${esc(s.label)}</div><div class="desc">${s.count} opportunit${s.count === 1 ? 'y' : 'ies'} · ${money(s.value_cents)}</div></div><span class="tag">${s.count}</span></div>`).join('') || '<div class="empty">No opportunities yet. Discover and qualify a company to begin.</div>'}
        </div></div>
      </div>
    </div>
    <div class="grid c23" style="margin-top:16px">
      <div class="panel">
        <div class="panel-head"><h2>Markets</h2><div class="spacer"></div><a class="small" href="#/market">Market intelligence →</a></div>
        <div class="table-wrap"><table><thead><tr><th>Country</th><th class="num">Companies</th><th class="num">Verified</th><th class="num">Qualified</th><th class="num">Avg score</th></tr></thead><tbody>
          ${d.byCountry.map((c) => `<tr class="clickable" data-country-link="${esc(c.country_code)}"><td><strong>${esc(c.country || c.country_code)}</strong> <span class="faint small">${esc(c.country_code)}</span></td><td class="num">${c.companies}</td><td class="num">${c.verified || 0}</td><td class="num">${c.qualified || 0}</td><td class="num">${c.avg_score || 0}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">No companies yet.</td></tr>'}
        </tbody></table></div>
      </div>
      <div class="panel">
        <div class="panel-head"><h2>Integration health</h2><div class="spacer"></div><a class="small" href="#/integrations">Configure →</a></div>
        <div class="panel-body"><div class="list">${d.integrations.map((i) => `<div class="list-item"><div class="grow"><div class="title">${statusDot(i.status)} ${esc(i.name)}</div><div class="desc">${esc(i.status.replaceAll('_',' '))}${i.lastError ? ` · ${esc(i.lastError.slice(0,100))}` : ''}</div></div>${i.live ? '<span class="tag green">live</span>' : '<span class="tag gray">inactive</span>'}</div>`).join('')}</div></div>
      </div>
    </div>
    <div class="grid c2" style="margin-top:16px">
      <div class="panel"><div class="panel-head"><h2>Agent activity — 7 days</h2><div class="spacer"></div><a class="small" href="#/agents">Monitor →</a></div><div class="panel-body flush"><div class="list" style="padding:0 18px">${d.agents.map((a) => `<div class="list-item"><div class="grow"><div class="title">${esc(a.name)}</div><div class="desc">${a.runs} run${a.runs === 1 ? '' : 's'}${a.failed ? ` · ${a.failed} failed` : ''}${a.last_run ? ` · ${fmtDate(a.last_run)}` : ''}</div></div>${a.enabled ? '<span class="tag green">enabled</span>' : '<span class="tag red">disabled</span>'}${has('agent.configure') ? `<button class="btn sm ghost" data-toggle-agent="${a.key}" data-enabled="${a.enabled}">${a.enabled ? 'Disable' : 'Enable'}</button>` : ''}</div>`).join('') || '<div class="empty">No agent runs yet.</div>'}</div></div></div>
      <div class="panel"><div class="panel-head"><h2>Research capacity</h2><div class="spacer"></div></div><div class="panel-body">
        <div class="stat-row"><div class="stat"><div class="n">${d.capacity.discoveredToday}</div><div class="l">Discovered today</div></div><div class="stat"><div class="n">${d.capacity.targetMin}–${d.capacity.targetMax}</div><div class="l">Daily target</div></div><div class="stat"><div class="n">${Math.max(0, d.capacity.targetMax - d.capacity.discoveredToday)}</div><div class="l">Remaining</div></div></div>
        <div class="bar" style="margin-top:16px"><span style="width:${Math.min(100, d.capacity.discoveredToday / Math.max(1,d.capacity.targetMax) * 100)}%"></span></div>
        <p class="small muted" style="margin-top:14px">Quality beats volume. Duplicates and unsourced candidates are rejected. Discovery does not imply purchasing activity.</p>
        ${has('agent.run') ? '<button class="btn sm" id="quick-discover">Run company discovery</button>' : ''}
      </div></div>
    </div>
    <div class="panel" style="margin-top:16px"><div class="panel-head"><h2>Open tasks</h2><div class="spacer"></div><span class="tag amber">${tasks.tasks.length}</span></div><div class="table-wrap"><table><thead><tr><th>Task</th><th>Company</th><th>Due</th><th></th></tr></thead><tbody>${(tasks.tasks||[]).slice(0,10).map((task) => `<tr><td><strong>${esc(task.title)}</strong><div class="tiny faint">${esc(task.type)}</div></td><td>${esc(task.company_name || '—')}</td><td class="tiny faint">${task.due_at ? fmtDate(task.due_at) : '—'}</td><td><button class="btn sm" data-complete-task="${task.id}">Complete</button></td></tr>`).join('') || '<tr><td colspan="4" class="empty">No open tasks.</td></tr>'}</tbody></table></div></div>`;
  shell('Overview', content, 'Operational command centre', actions);
  $$('[data-complete-task]').forEach((b) => b.addEventListener('click', async () => { await api(`/api/tasks/${b.dataset.completeTask}`, { method: 'PATCH', body: { status: 'completed' } }); toast('Task completed', 'ok'); render(); }));
  $$('[data-country-link]').forEach((tr) => tr.addEventListener('click', () => { location.hash = `#/companies?country=${tr.dataset.countryLink}`; }));
  $('#quick-research')?.addEventListener('click', () => runAgentModal('market_research', { countryCode: 'ID' }));
  $('#quick-discover')?.addEventListener('click', () => runAgentModal('company_discovery', { countryCode: 'ID', limit: 10, useMaps: true }));
}

async function runAgentModal(agentKey, defaults = {}) {
  const agents = await api('/api/agents');
  const agent = agents.agents.find((a) => a.key === agentKey);
  if (!agent) return toast('Agent not found', 'err');
  openModal({
    title: `Run ${agent.name}`, submitLabel: 'Run agent',
    body: `<p class="small muted">${esc(agent.description)}</p><label class="field"><span class="lbl">Input (JSON)</span><textarea name="input" class="mono" style="min-height:180px">${esc(JSON.stringify(defaults, null, 2))}</textarea></label><div class="callout">Agents obey their tool allowlist, run limits and orchestrator logging. They cannot send external messages without the policy engine and human approval.</div>`,
    onSubmit: async (data) => {
      let input; try { input = JSON.parse(data.input || '{}'); } catch { throw new Error('Input must be valid JSON'); }
      toast('Agent running…');
      const result = await api(`/api/agents/${encodeURIComponent(agentKey)}/run`, { method: 'POST', body: input });
      await render();
      openModal({ title: `${agent.name} completed`, wide: true, hideSubmit: true, body: `<div class="callout warn">Run ${esc(result.runId)} · ${result.status} · ${result.decisions.length} decision(s)</div>${jsonBlock(result.output)}`, submitLabel: 'Close' });
      return false;
    },
  });
}

/* ---------------- Companies ---------------- */
async function markets() {
  try { const p = await api('/api/policy'); return p.markets; } catch { return KNOWN_COUNTRIES.map(([code, name]) => ({ code, name })); }
}

function countryOptions(selected = '') {
  return `<option value="">All countries</option>${KNOWN_COUNTRIES.map(([code, name]) => `<option value="${code}" ${selected === code ? 'selected' : ''}>${esc(name)}</option>`).join('')}`;
}

async function renderCompanies() {
  if (S.route.parts[0]) return renderCompanyDetail(S.route.parts[0]);
  const q = new URLSearchParams({ ...S.query, limit: S.query.limit || '50' }).toString();
  const data = await api(`/api/companies?${q}`);
  const filters = `<div class="toolbar"><div class="search"><input class="input" id="company-search" placeholder="Search name, domain, city…" value="${esc(S.query.q || '')}"></div><select class="input" style="width:auto" id="filter-country">${countryOptions(S.query.country || '')}</select><select class="input" style="width:auto" id="filter-verification"><option value="">All verification</option>${['verified','pending','unverified','failed'].map((v) => `<option ${S.query.verification === v ? 'selected' : ''}>${v}</option>`).join('')}</select><select class="input" style="width:auto" id="filter-qual"><option value="">All qualification</option>${['qualified','qualifying','unqualified','disqualified'].map((v) => `<option ${S.query.qualification === v ? 'selected' : ''}>${v}</option>`).join('')}</select><div class="spacer"></div>${has('company.write') ? '<button class="btn primary" id="new-company">+ New company</button>' : ''}</div>`;
  const rows = data.data.map((c) => `<tr class="clickable" data-company="${c.id}">
    <td><div class="name-cell"><div class="avatar">${initials(c.name)}</div><div><div style="font-weight:600">${esc(c.name)}</div><div class="tiny faint">${esc(c.domain || c.website || 'no website')}</div></div></div></td>
    <td>${esc(c.country_code)} <span class="faint small">${esc(c.city || '')}</span></td>
    <td>${esc(c.business_type || c.category || '—')}</td>
    <td><span class="tag ${c.lead_score >= 85 ? 'green' : c.lead_score >= 70 ? 'blue' : c.lead_score >= 50 ? 'amber' : 'gray'}">${c.lead_score}/100</span></td>
    <td>${c.offering_count && c.offering_fit_count ? `<span class="tag ${c.offering_fit_count >= c.offering_count ? 'green' : 'amber'}">${c.offering_fit_count}/${c.offering_count}</span>` : c.offering_count ? '<span class="tag gray">not evaluated</span>' : '<span class="tag gray">scope unset</span>'}</td>
    <td>${pill(c.verification_status)}</td><td>${pill(c.qualification_status)}</td>
    <td class="num">${Math.round((c.evidence_confidence || 0) * 100)}%</td><td class="tiny faint">${fmtDay(c.created_at)}</td></tr>`).join('');
  const content = `${filters}<div class="panel"><div class="panel-head"><h2>${data.total} compan${data.total === 1 ? 'y' : 'ies'}</h2><div class="spacer"></div><span class="small muted">Unverified candidates are not buyers</span></div><div class="table-wrap"><table><thead><tr><th>Company</th><th>Market</th><th>Type</th><th>Score</th><th>Portfolio fit</th><th>Verification</th><th>Qualification</th><th class="num">Evidence</th><th>Added</th></tr></thead><tbody>${rows || '<tr><td colspan="9"><div class="empty"><div class="big">▣</div>No companies yet. Add one manually or run discovery after configuring a search provider.</div></td></tr>'}</tbody></table></div>${data.total > 50 ? `<div class="panel-body small muted">Showing ${data.data.length} of ${data.total}. Use search/filters to narrow.</div>` : ''}</div>`;
  shell('Companies', content, 'Research-backed company records', has('company.write') ? '<button class="btn sm" id="import-csv">Import CSV</button>' : '');
  const apply = () => { const p = new URLSearchParams(); const qv = $('#company-search').value.trim(); if (qv) p.set('q', qv); const c = $('#filter-country').value; if (c) p.set('country', c); const v = $('#filter-verification').value; if (v) p.set('verification', v); const qu = $('#filter-qual').value; if (qu) p.set('qualification', qu); location.hash = `#/companies${p.toString() ? `?${p}` : ''}`; };
  $('#company-search').addEventListener('keydown', (e) => { if (e.key === 'Enter') apply(); });
  for (const id of ['filter-country', 'filter-verification', 'filter-qual']) $(`#${id}`).addEventListener('change', apply);
  $$('[data-company]').forEach((tr) => tr.addEventListener('click', () => { location.hash = `#/companies/${tr.dataset.company}`; }));
  $('#new-company')?.addEventListener('click', newCompanyModal);
  $('#import-csv')?.addEventListener('click', importCompanyCsvModal);
}

async function newCompanyModal() {
  const ms = await markets();
  openModal({
    title: 'New company', submitLabel: 'Create company', wide: true,
    body: `<div class="callout">Only record what is known. Every material claim needs a source or must be classified as inferred. Duplicate domains/names are checked before saving.</div>
      <div class="field-row"><label class="field"><span class="lbl">Company name *</span><input class="input" name="name" required maxlength="300"></label><label class="field"><span class="lbl">Country *</span><select class="input" name="countryCode" required>${ms.map((m) => `<option value="${m.code}">${esc(m.name)}</option>`).join('')}</select></label></div>
      <div class="field-row"><label class="field"><span class="lbl">Website</span><input class="input" name="website" placeholder="https://…"></label><label class="field"><span class="lbl">City</span><input class="input" name="city"></label></div><div class="field-row"><label class="field"><span class="lbl">Phone</span><input class="input" name="phone"></label><label class="field"><span class="lbl">Address</span><input class="input" name="address"></label></div>
      <div class="field-row"><label class="field"><span class="lbl">Business type</span><input class="input" name="businessType" placeholder="importer, distributor, contractor…"></label><label class="field"><span class="lbl">Category / sector</span><input class="input" name="category"></label></div>
      <label class="field"><span class="lbl">Description (only verified/public facts)</span><textarea class="input" name="description"></textarea></label>
      <label class="field"><span class="lbl">Source URL</span><input class="input" name="sourceUrl" placeholder="https://…"></label>`,
    onSubmit: async (data) => {
      const result = await api('/api/companies', { method: 'POST', body: data });
      toast('Company created', 'ok');
      location.hash = `#/companies/${result.company.id}`;
    },
  });
}

async function importCompanyCsvModal() {
  openModal({
    title: 'Import companies from CSV', submitLabel: 'Import', wide: true,
    body: `<p class="small muted">CSV columns: name, country, website, city, category, business_type, description, source_url. Rows are deduplicated; imports remain unverified.</p><label class="field"><span class="lbl">Country default</span><select class="input" name="country"><option value="">Use column</option>${KNOWN_COUNTRIES.map(([c,n]) => `<option value="${c}">${esc(n)}</option>`).join('')}</select></label><label class="field"><span class="lbl">CSV file</span><input class="input" type="file" name="file" accept=".csv,text/csv" required></label>`,
    onSubmit: async (data) => {
      const file = $('#modal-form input[type=file]').files[0];
      if (!file) throw new Error('Choose a CSV file');
      const text = await file.text();
      const rows = parseCsvClient(text);
      if (!rows.length) throw new Error('No rows found');
      const country = data.country || null;
      const result = await api('/api/companies/bulk-import', { method: 'POST', body: { rows, country } });
      openModal({ title: 'Import complete', hideSubmit: true, body: `<div class="callout">Created ${result.created.length}; skipped ${result.skipped.length}.</div>${jsonBlock(result.skipped.slice(0,20))}` });
      await render();
    },
  });
}

function parseCsvClient(text) {
  const rows = []; let row = [], field = '', quoted = false;
  const input = String(text).replace(/^\uFEFF/, '');
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quoted) { if (ch === '"' && input[i+1] === '"') { field += '"'; i++; } else if (ch === '"') quoted = false; else field += ch; }
    else if (ch === '"') quoted = true; else if (ch === ',') { row.push(field); field = ''; } else if (ch === '\n') { row.push(field); field=''; if (row.some(Boolean)) rows.push(row); row=[]; } else if (ch !== '\r') field += ch;
  }
  row.push(field); if (row.some(Boolean)) rows.push(row);
  if (!rows.length) return [];
  const headers = rows[0].map((h) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g,'_'));
  return rows.slice(1).map((r) => Object.fromEntries(headers.map((h,i) => [h, r[i] || ''])));
}

async function renderCompanyDetail(companyId) {
  const data = await api(`/api/companies/${companyId}`);
  const c = data.company;
  S.selectedCompany = c;
  const tab = S.companyTab || 'overview';
  const tabs = ['overview','evidence','contacts','imports','research','timeline'];
  const actions = `<a class="btn sm ghost" href="#/companies">← All companies</a>${has('agent.run') ? '<button class="btn sm" id="research-company">Research pipeline</button>' : ''}${has('company.write') ? '<button class="btn sm" id="edit-company">Edit</button>' : ''}`;
  const hero = `<div class="hero"><div class="avatar lg">${initials(c.name)}</div><div style="flex:1"><h1>${esc(c.name)}</h1><div class="meta"><span>${esc(c.country_code)}${c.city ? ` · ${esc(c.city)}` : ''}</span><span>${pill(c.verification_status)} ${pill(c.qualification_status)}</span><span>${c.website ? `<a href="${esc(safeHref(c.website))}" target="_blank" rel="noopener noreferrer">${esc(c.domain || c.website)}</a>` : 'No website'}</span></div>
    <div class="stat-row" style="margin-top:16px"><div class="stat"><div class="n">${c.lead_score}<span class="faint" style="font-size:12px">/100</span></div><div class="l">Lead score</div></div><div class="stat"><div class="n">${Math.round((c.evidence_confidence||0)*100)}%</div><div class="l">Evidence confidence</div></div><div class="stat"><div class="n">${c.contacts?.length || 0}</div><div class="l">Contacts</div></div><div class="stat"><div class="n">${c.imports?.length || 0}</div><div class="l">Import records</div></div><div class="stat"><div class="n">${c.opportunities?.length || 0}</div><div class="l">Opportunities</div></div></div></div>
    <div style="display:flex;flex-direction:column;gap:7px">${has('agent.run') ? '<button class="btn sm" data-agent="company_verification">Verify</button><button class="btn sm" data-agent="decision_maker_discovery">Find contacts</button><button class="btn sm" data-agent="sales_strategy">Build strategy</button><button class="btn sm primary" data-agent="outreach">Prepare outreach</button>' : ''}</div></div>`;
  const tabButtons = tabs.map((t) => `<button class="${t === tab ? 'active' : ''}" data-tab="${t}">${esc(t[0].toUpperCase()+t.slice(1))}</button>`).join('');
  let body = '';
  if (tab === 'overview') {
    body = `<div class="grid c23"><div>
      <div class="panel"><div class="panel-head"><h2>Company profile</h2><div class="spacer"></div><span class="small faint">Research date: ${c.last_researched_at ? fmtDate(c.last_researched_at) : 'not researched'}</span></div><div class="panel-body"><dl class="kv"><dt>Legal / trading name</dt><dd>${esc(c.trading_name || c.name)}</dd><dt>Business type</dt><dd>${esc(c.business_type || 'Unknown')}</dd><dt>Category</dt><dd>${esc(c.category || 'Unknown')}</dd><dt>Description</dt><dd>${esc(c.description || 'No verified description')}</dd><dt>Address</dt><dd>${esc(c.address || 'Unknown')}</dd><dt>Phone</dt><dd>${esc(c.phone || 'Unknown')}</dd><dt>Google Maps</dt><dd>${c.maps_url ? `<a href="${esc(safeHref(c.maps_url))}" target="_blank" rel="noopener noreferrer">Open listing</a>${c.rating ? ` · ${c.rating}★ (${c.review_count || 0})` : ''}` : 'Not linked'}</dd><dt>Source</dt><dd>${c.source_url ? `<a href="${esc(safeHref(c.source_url))}" target="_blank" rel="noopener noreferrer">${esc(c.source_url)}</a>` : esc(c.source_type || 'Manual')}</dd><dt>Verification note</dt><dd>${esc(c.verification_notes || '—')}</dd></dl></div></div>
      <div class="panel" style="margin-top:16px"><div class="panel-head"><h2>Score breakdown</h2><div class="spacer"></div><span class="tag ${c.lead_score >= 70 ? 'green' : c.lead_score >= 50 ? 'amber' : 'gray'}">${c.lead_score}/100</span></div><div class="panel-body">${Object.entries(c.score_breakdown?.criteria || {}).map(([k,v]) => scoreBar(k, v)).join('') || '<div class="empty">Not scored yet.</div>'}<div class="callout">Score and evidence confidence are separate. A high score with weak evidence is shown as exactly that.</div></div></div>
    </div><div>
      <div class="panel"><div class="panel-head"><h2>Recommended next actions</h2></div><div class="panel-body"><div class="list">
        ${!c.website ? '<div class="list-item"><div class="grow"><div class="title">Add a website</div><div class="desc">Verification needs a public source.</div></div></div>' : ''}
        ${c.verification_status !== 'verified' ? '<div class="list-item"><div class="grow"><div class="title">Verify identity</div><div class="desc">Fetch the public website and check name/contact signals.</div></div><button class="btn sm" data-agent="company_verification">Run</button></div>' : ''}
        ${!c.contacts?.length ? '<div class="list-item"><div class="grow"><div class="title">Find a decision-maker</div><div class="desc">Public names only; generic inboxes are not converted into people.</div></div></div>' : ''}
        ${c.qualification_status !== 'qualified' ? '<div class="list-item"><div class="grow"><div class="title">Qualify against target scope</div><div class="desc">Uses approved catalogue and single/multi-category fit evidence.</div></div><button class="btn sm" data-agent="buyer_qualification">Run</button></div>' : ''}
        ${c.qualification_status === 'qualified' && has('agent.run') ? '<div class="list-item"><div class="grow"><div class="title">Prepare outreach</div><div class="desc">Draft only. Policy and human approval gate sending.</div></div><button class="btn sm primary" data-agent="outreach">Draft</button></div>' : ''}
        ${c.duplicates?.length ? `<div class="list-item"><div class="grow"><div class="title">${c.duplicates.length} possible duplicate(s)</div><div class="desc">Review before merging. No automatic merges.</div></div><button class="btn sm" id="scan-duplicates">Review</button></div>` : ''}
      </div></div></div>
      <div class="panel" style="margin-top:16px"><div class="panel-head"><h2>Target portfolio fit</h2><div class="spacer"></div>${has('company.write') ? '<button class="btn sm" id="evaluate-fit">Evaluate</button>' : ''}</div><div class="panel-body">${offeringFitPanel(c)}</div></div>
      <div class="panel" style="margin-top:16px"><div class="panel-head"><h2>Latest activity</h2><div class="spacer"></div><button class="btn sm ghost" data-tab="timeline">View all</button></div><div class="panel-body"><div class="list">${(c.activities||[]).slice(0,6).map((a) => `<div class="list-item"><div class="grow"><div class="title">${esc(a.summary)}</div><div class="desc">${fmtDate(a.occurred_at)}</div></div></div>`).join('') || '<div class="empty">No activity yet.</div>'}</div></div></div>
    </div></div>`;
  } else if (tab === 'evidence') {
    body = `<div class="panel"><div class="panel-head"><h2>Evidence ledger</h2><div class="spacer"></div><span class="small muted">Confirmed · inferred · unknown</span></div><div class="table-wrap"><table><thead><tr><th>Claim</th><th>Type</th><th>Classification</th><th>Confidence</th><th>Source</th><th>Observed</th></tr></thead><tbody>${(c.evidence||[]).map((e) => `<tr><td>${esc(e.claim)}</td><td class="small">${esc(e.claim_type)}</td><td>${pill(e.classification)}</td><td>${Math.round((e.confidence||0)*100)}%</td><td>${e.source_url ? `<a href="${esc(safeHref(e.source_url))}" target="_blank" rel="noopener noreferrer">${esc(e.source_title || e.source_url)}</a>` : '<span class="faint">No source</span>'}</td><td class="tiny faint">${fmtDate(e.observed_at)}</td></tr>`).join('') || '<tr><td colspan="6"><div class="empty">No evidence recorded. Nothing should be presented as a fact.</div></td></tr>'}</tbody></table></div></div>`;
  } else if (tab === 'contacts') {
    body = `<div class="toolbar"><div class="spacer"></div>${has('contact.write') ? '<button class="btn primary" id="add-contact">+ Add contact</button>' : ''}</div><div class="panel"><div class="panel-head"><h2>Decision-makers & contacts</h2></div><div class="table-wrap"><table><thead><tr><th>Name</th><th>Position</th><th>Email</th><th>Phone / WhatsApp</th><th>Role</th><th>Classification</th><th>Status</th></tr></thead><tbody>${(c.contacts||[]).map((ct) => `<tr><td><strong>${esc(ct.name)}</strong>${ct.is_primary ? ' <span class="tag amber">primary</span>' : ''}</td><td>${esc(ct.position || '—')}</td><td>${esc(ct.email || '—')}</td><td>${esc(ct.phone || ct.whatsapp || '—')}</td><td>${esc(ct.role_type)}</td><td>${pill(ct.classification)}</td><td>${pill(ct.status)}</td></tr>`).join('') || '<tr><td colspan="7"><div class="empty">No contacts. Only named people explicitly published by the company are added.</div></td></tr>'}</tbody></table></div></div>`;
  } else if (tab === 'research') {
    body = `<div class="panel"><div class="panel-head"><h2>Research history</h2><div class="spacer"></div><span class="small muted">Every agent research run is logged</span></div><div class="table-wrap"><table><thead><tr><th>Agent</th><th>Status</th><th>Started</th><th>Completed</th><th>Error</th></tr></thead><tbody>${(c.research_runs||[]).map((r) => `<tr><td>${esc(r.agent_key)}</td><td>${pill(r.status)}</td><td class="tiny faint">${fmtDate(r.started_at)}</td><td class="tiny faint">${r.completed_at ? fmtDate(r.completed_at) : '—'}</td><td class="tiny faint">${esc(r.error || '—')}</td></tr>`).join('') || '<tr><td colspan="5"><div class="empty">No research runs yet.</div></td></tr>'}</tbody></table></div></div>`;
  } else if (tab === 'imports') {
    body = `<div class="toolbar"><div class="spacer"></div>${has('knowledge.write') ? '<button class="btn" id="add-import">+ Add import record</button>' : ''}</div><div class="panel"><div class="panel-head"><h2>Company-level import evidence</h2><div class="spacer"></div><span class="tag amber">National statistics never count</span></div><div class="table-wrap"><table><thead><tr><th>Product</th><th>HS</th><th>Origin</th><th>Date</th><th class="num">Value</th><th>Source</th><th>Confidence</th></tr></thead><tbody>${(c.imports||[]).map((i) => `<tr><td>${esc(i.product_description || '—')}</td><td class="mono">${esc(i.hs_code || '—')}</td><td>${esc(i.origin_country || '—')}</td><td>${esc(i.import_date || '—')}</td><td class="num">${i.value_cents ? money(i.value_cents, i.currency || 'USD') : '—'}</td><td class="small">${esc(i.source_title || i.data_coverage || '—')}</td><td>${Math.round((i.confidence||0)*100)}%</td></tr>`).join('') || '<tr><td colspan="7"><div class="empty">No company-specific import records. This is explicitly unknown, not zero.</div></td></tr>'}</tbody></table></div></div>`;
  } else {
    body = `<div class="panel"><div class="panel-head"><h2>Activity timeline</h2></div><div class="panel-body"><div class="timeline">${(c.activities||[]).map((a) => `<div class="tl-item"><div class="t">${esc(a.summary)}</div><div class="d">${fmtDate(a.occurred_at)} · ${esc(a.actor_type)} ${esc(a.type)}</div></div>`).join('') || '<div class="empty">No activity.</div>'}</div></div></div>`;
  }
  const content = `${hero}<div class="panel" style="margin-top:16px"><div class="tabs" style="margin:0;padding:0 10px">${tabButtons}</div><div class="panel-body">${body}</div></div>`;
  shell(c.name, content, `${c.country_code} · ${c.business_type || 'Business type unknown'} · lead score ${c.lead_score}/100`, actions);
  $$('[data-tab]').forEach((el) => el.addEventListener('click', () => { S.companyTab = el.dataset.tab; render(); }));
  $$('[data-agent]').forEach((el) => el.addEventListener('click', () => {
    const agent = el.dataset.agent;
    const defaults = agent === 'outreach'
      ? { companyId: c.id, channel: 'email' }
      : { companyId: c.id };
    runAgentModal(agent, defaults);
  }));
  $('#research-company')?.addEventListener('click', async () => {
    await api(`/api/companies/${c.id}/research`, { method: 'POST', body: {} });
    toast('Research pipeline queued. Verification runs first; results appear in the timeline.', 'ok');
    setTimeout(render, 1500);
  });
  $('#evaluate-fit')?.addEventListener('click', async () => { try { await api(`/api/companies/${c.id}/offering-fit/evaluate`, { method: 'POST', body: {} }); toast('Portfolio fit evaluated', 'ok'); await render(); } catch (err) { toast(errorText(err), 'err'); } });
  $('#add-contact')?.addEventListener('click', () => addContactModal(c.id));
  $('#add-import')?.addEventListener('click', () => addImportModal(c.id));
  $('#scan-duplicates')?.addEventListener('click', async () => { const r = await api(`/api/companies/${c.id}/duplicates`); openModal({ title: 'Possible duplicates', hideSubmit: true, wide: true, body: `<p class="small muted">Review carefully. Merging is irreversible and requires manager approval.</p>${(r.duplicates||[]).map((d) => `<div class="approval"><div class="head"><strong>${esc(d.name)}</strong><div class="spacer"></div>${pill(Math.round(d.matchScore*100)+'%','amber')}</div><div class="small muted">${esc(d.reasons.join(', '))} · ${esc(d.country_code)}</div></div>`).join('') || '<div class="empty">No duplicates.</div>'}` }); });
  $('#edit-company')?.addEventListener('click', () => editCompanyModal(c));
}

function offeringFitPanel(c) {
  const offerings = c.available_offerings || [];
  if (!offerings.length) return '<div class="empty">No target offerings configured. Add floor tiles and aluminium building systems under Settings → Portfolio.</div>';
  const fit = c.offering_fit || { all: [], matched: [], fitLevel: 'unknown' };
  const byId = Object.fromEntries((fit.all || []).map((f) => [f.offeringId, f]));
  return `<div class="inline">${fit.fitLevel === 'multi' ? '<span class="tag green">multi-category fit</span>' : fit.fitLevel === 'single' ? '<span class="tag green">single-category fit</span>' : '<span class="tag gray">not evaluated</span>'}<span class="small muted">${esc(fit.summary || 'No evaluation yet.')}</span></div><div class="list" style="margin-top:10px">${offerings.map((o) => { const f = byId[o.id]; return `<div class="list-item"><div class="grow"><div class="title">${esc(o.name)}</div><div class="desc">${esc(f?.evidence?.reasons?.join(' ') || 'Not evaluated against this company.')}</div></div>${f ? pill(f.fit, f.fit === 'strong' ? 'green' : f.fit === 'possible' ? 'amber' : 'gray') : '<span class="tag gray">unknown</span>'}</div>`; }).join('')}</div><div class="callout" style="margin-top:10px">A company may sell both categories, one, or neither. Fit is inferred only from company-specific evidence; unknown means not established, not “no”.</div>`;
}

function addContactModal(companyId) {
  openModal({
    title: 'Add contact', submitLabel: 'Save contact',
    body: `<div class="callout">Do not guess names or emails. If a name is not explicitly published, leave the person unidentified and record the public email as evidence instead.</div>
      <div class="field-row"><label class="field"><span class="lbl">Name *</span><input class="input" name="name" required></label><label class="field"><span class="lbl">Position</span><input class="input" name="position"></label></div>
      <div class="field-row"><label class="field"><span class="lbl">Email</span><input class="input" type="email" name="email"></label><label class="field"><span class="lbl">Phone / WhatsApp</span><input class="input" name="phone"></label></div>
      <div class="field-row"><label class="field"><span class="lbl">Role type</span><select class="input" name="roleType">${['procurement','owner','management','technical','sales','other'].map((r) => `<option>${r}</option>`).join('')}</select></label><label class="field"><span class="lbl">Classification</span><select class="input" name="classification"><option value="confirmed">confirmed</option><option value="inferred" selected>inferred</option><option value="unknown">unknown</option></select></label></div>
      <label class="field"><span class="lbl">Source URL</span><input class="input" name="sourceUrl"></label>
      <label class="field"><span class="lbl">Evidence claim</span><textarea class="input" name="evidenceClaim"></textarea></label>`,
    onSubmit: async (data) => {
      if (!data.email && !data.phone && !data.linkedinUrl && !data.instagram) throw new Error('At least one contact route is required');
      await api(`/api/companies/${companyId}/contacts`, { method: 'POST', body: data });
      toast('Contact saved', 'ok'); await render();
    },
  });
}

function addImportModal(companyId) {
  openModal({
    title: 'Add company-specific import record', submitLabel: 'Add record', wide: true,
    body: `<div class="callout warn">Only company-level records from a licensed or owner-supplied dataset. Never enter national statistics as company evidence.</div>
      <div class="field-row"><label class="field"><span class="lbl">Product description</span><input class="input" name="productDescription"></label><label class="field"><span class="lbl">HS code</span><input class="input" name="hsCode"></label></div>
      <div class="field-row"><label class="field"><span class="lbl">Origin country</span><input class="input" name="originCountry"></label><label class="field"><span class="lbl">Exporter name</span><input class="input" name="exporterName"></label></div>
      <div class="field-row3"><label class="field"><span class="lbl">Import date</span><input class="input" type="date" name="importDate"></label><label class="field"><span class="lbl">Declared value (minor units)</span><input class="input" type="number" name="valueCents"></label><label class="field"><span class="lbl">Currency</span><input class="input" name="currency" value="USD" maxlength="3"></label></div>
      <div class="field-row"><label class="field"><span class="lbl">Quantity</span><input class="input" type="number" name="quantity" step="0.01"></label><label class="field"><span class="lbl">Unit</span><input class="input" name="quantityUnit"></label></div>
      <label class="field"><span class="lbl">Source URL / dataset reference</span><input class="input" name="sourceUrl"></label>
      <label class="field"><span class="lbl">Coverage / notes</span><textarea class="input" name="dataCoverage"></textarea></label>`,
    onSubmit: async (data) => { await api(`/api/companies/${companyId}/imports`, { method: 'POST', body: data }); toast('Import record added; score recalculated', 'ok'); await render(); },
  });
}

function editCompanyModal(c) {
  openModal({
    title: 'Edit company', submitLabel: 'Save changes',
    body: `<label class="field"><span class="lbl">Name</span><input class="input" name="name" value="${esc(c.name)}"></label><div class="field-row"><label class="field"><span class="lbl">Website</span><input class="input" name="website" value="${esc(c.website || '')}"></label><label class="field"><span class="lbl">City</span><input class="input" name="city" value="${esc(c.city || '')}"></label></div><div class="field-row"><label class="field"><span class="lbl">Phone</span><input class="input" name="phone" value="${esc(c.phone || '')}"></label><label class="field"><span class="lbl">Address</span><input class="input" name="address" value="${esc(c.address || '')}"></label></div><div class="field-row"><label class="field"><span class="lbl">Business type</span><input class="input" name="businessType" value="${esc(c.business_type || '')}"></label><label class="field"><span class="lbl">Category</span><input class="input" name="category" value="${esc(c.category || '')}"></label></div><label class="field"><span class="lbl">Description</span><textarea class="input" name="description">${esc(c.description || '')}</textarea></label><label class="field"><span class="lbl">Verification note</span><input class="input" name="verification_notes" value="${esc(c.verification_notes || '')}"></label><label class="field"><span class="lbl">Company status</span><select class="input" name="status">${['active','blocked','archived'].map((x) => `<option ${x === c.status ? 'selected' : ''}>${x}</option>`).join('')}</select></label>`,
    onSubmit: async (data) => { await api(`/api/companies/${c.id}`, { method: 'PATCH', body: data }); toast('Company updated', 'ok'); await render(); },
  });
}

/* ---------------- Contacts ---------------- */
async function renderContacts() {
  const q = new URLSearchParams({ limit: '100', ...(S.query.q ? { q: S.query.q } : {}) }).toString();
  const data = await api(`/api/contacts?${q}`);
  let suppressions = { suppressions: [] };
  try { suppressions = await api('/api/suppressions'); } catch {}
  const rows = data.data.map((c) => `<tr class="clickable" data-contact="${c.id}"><td><div class="name-cell"><div class="avatar sm">${initials(c.name)}</div><div><div style="font-weight:600">${esc(c.name)}</div><div class="tiny faint">${esc(c.position || 'Role not established')}</div></div></div></td><td>${esc(c.company_name)}<div class="tiny faint">${esc(c.country_code)}</div></td><td>${esc(c.email || '—')}</td><td>${esc(c.phone || c.whatsapp || '—')}</td><td>${pill(c.classification)}</td><td>${pill(c.status)}</td><td class="tiny faint">${fmtDay(c.created_at)}</td></tr>`).join('');
  const content = `<div class="toolbar"><div class="search"><input class="input" id="contact-search" placeholder="Search contacts…" value="${esc(S.query.q || '')}"></div><div class="spacer"></div>${has('contact.write') ? '<button class="btn primary" id="new-contact">+ New contact</button>' : ''}</div><div class="panel"><div class="panel-head"><h2>${data.total} contact${data.total === 1 ? '' : 's'}</h2><div class="spacer"></div><span class="small muted">Named people only</span></div><div class="table-wrap"><table><thead><tr><th>Contact</th><th>Company</th><th>Email</th><th>Phone</th><th>Classification</th><th>Status</th><th>Added</th></tr></thead><tbody>${rows || '<tr><td colspan="7"><div class="empty">No contacts yet.</div></td></tr>'}</tbody></table></div></div><div class="panel" style="margin-top:16px"><div class="panel-head"><h2>Suppression list</h2><div class="spacer"></div><span class="tag amber">${suppressions.suppressions.length}</span></div><div class="panel-body"><div class="list">${suppressions.suppressions.slice(0,10).map((sp) => `<div class="list-item"><div class="grow"><div class="title">${esc(sp.scope)}: ${esc(sp.value)}</div><div class="desc">${esc(sp.reason)} · ${fmtDay(sp.created_at)}</div></div><span class="tag red">blocked</span></div>`).join('') || '<div class="empty">No suppressions.</div>'}</div></div></div>`;
  shell('Contacts', content, 'Decision-makers and communication eligibility');
  $('#contact-search').addEventListener('keydown', (e) => { if (e.key === 'Enter') location.hash = `#/contacts?q=${encodeURIComponent(e.target.value)}`; });
  $('#new-contact')?.addEventListener('click', newContactModal);
  $$('[data-contact]').forEach((tr) => tr.addEventListener('click', () => openContact(tr.dataset.contact)));
}

async function newContactModal() {
  const companies = await api('/api/companies?limit=200');
  if (!companies.data.length) return toast('Create or discover a company first', 'err');
  openModal({
    title: 'New contact', submitLabel: 'Create contact',
    body: `<label class="field"><span class="lbl">Company *</span><select class="input" name="companyId">${companies.data.map((c) => `<option value="${c.id}">${esc(c.name)} (${esc(c.country_code)})</option>`).join('')}</select></label><div class="field-row"><label class="field"><span class="lbl">Name *</span><input class="input" name="name" required></label><label class="field"><span class="lbl">Position</span><input class="input" name="position"></label></div><div class="field-row"><label class="field"><span class="lbl">Email</span><input class="input" name="email" type="email"></label><label class="field"><span class="lbl">Phone</span><input class="input" name="phone"></label></div><div class="field-row"><label class="field"><span class="lbl">LinkedIn URL</span><input class="input" name="linkedinUrl"></label><label class="field"><span class="lbl">Role type</span><select class="input" name="roleType">${['procurement','owner','management','technical','sales','other'].map((r) => `<option>${r}</option>`).join('')}</select></label></div><label class="field"><span class="lbl">Source URL / evidence</span><input class="input" name="sourceUrl"></label>`,
    onSubmit: async (data) => { await api('/api/contacts', { method: 'POST', body: data }); toast('Contact created', 'ok'); await render(); },
  });
}

async function openContact(id) {
  const data = await api(`/api/contacts/${id}`);
  const c = data.contact;
  const eligibility = Object.entries(c.eligibility || {}).map(([ch, e]) => `<div class="list-item"><div class="grow"><div class="title">${esc(ch)}</div><div class="desc">${esc((e.reasons || []).map((r) => r.message).join('; ').slice(0, 300))}</div></div>${e.allowed ? '<span class="tag green">eligible</span>' : `<span class="tag ${e.outcome === 'human_assisted' ? 'amber' : 'red'}">${esc(e.outcome)}</span>`}</div>`).join('');
  openModal({
    title: c.name, hideSubmit: true, wide: true,
    body: `<div class="inline">${pill(c.classification)} ${pill(c.status)} <span class="small muted">${esc(c.company?.name || '')}</span></div><dl class="kv" style="margin-top:14px"><dt>Position</dt><dd>${esc(c.position || '—')}</dd><dt>Email</dt><dd>${esc(c.email || '—')}</dd><dt>Phone</dt><dd>${esc(c.phone || '—')}</dd><dt>Source</dt><dd>${c.source_url ? `<a href="${esc(safeHref(c.source_url))}" target="_blank" rel="noopener">${esc(c.source_url)}</a>` : '—'}</dd><dt>Consent records</dt><dd>${(c.consent||[]).length ? c.consent.map((x) => `${esc(x.channel)}: ${esc(x.status)}`).join(' · ') : 'None'}</dd></dl><h3 style="margin-top:18px">Channel eligibility</h3><div class="list">${eligibility}</div><div class="form-actions">${has('contact.write') ? `<button class="btn" id="add-consent">Record consent</button><button class="btn danger" id="opt-out">Opt out / suppress</button>` : ''}</div>`,
  });
  $('#add-consent')?.addEventListener('click', () => openModal({ title: 'Record consent', submitLabel: 'Save consent', body: `<div class="field-row"><label class="field"><span class="lbl">Channel</span><select class="input" name="channel">${['email','whatsapp','instagram','linkedin','all'].map((x) => `<option>${x}</option>`).join('')}</select></label><label class="field"><span class="lbl">Status</span><select class="input" name="status"><option value="granted">granted</option><option value="withdrawn">withdrawn</option><option value="unknown">unknown</option></select></label></div><label class="field"><span class="lbl">Basis / source</span><input class="input" name="source" placeholder="e.g. inbound request, signed form"></label><label class="field"><span class="lbl">Evidence</span><textarea class="input" name="evidence"></textarea></label>`, onSubmit: async (d) => { await api(`/api/contacts/${c.id}/consent`, { method: 'POST', body: d }); toast('Consent recorded', 'ok'); } }));
  $('#opt-out')?.addEventListener('click', async () => { if (!confirm('Suppress this contact across all channels?')) return; await api(`/api/contacts/${c.id}/opt-out`, { method: 'POST', body: { reason: 'operator_suppression' } }); toast('Contact suppressed', 'ok'); $('#modal-root').innerHTML = ''; await render(); });
}

/* ---------------- Pipeline ---------------- */
async function renderPipeline() {
  const [stages, opps, summary] = await Promise.all([api('/api/pipeline/stages'), api('/api/opportunities?limit=200'), api('/api/pipeline/summary')]);
  const byStage = Object.fromEntries(stages.stages.map((s) => [s.key, []]));
  for (const o of opps.data) (byStage[o.stage_key] ||= []).push(o);
  const totalValue = summary.pipeline.filter((s) => !s.is_terminal).reduce((a, s) => a + Number(s.value_cents || 0), 0);
  const columns = stages.stages.filter((s) => s.is_active).map((s) => `<div class="kcol"><h4><span>${esc(s.label)}</span><span>${(byStage[s.key] || []).length}</span></h4>${(byStage[s.key] || []).map((o) => `<div class="kcard" data-opp="${o.id}"><div class="name">${esc(o.name)}</div><div class="sub">${esc(o.company_name)} · ${esc(o.country_code)}</div><div class="inline" style="margin-top:6px">${o.value_cents ? `<span class="tag">${money(o.value_cents, o.currency)}</span>` : '<span class="tag gray">no value</span>'}<span class="tag gray">${fmtDay(o.updated_at)}</span></div></div>`).join('') || '<div class="tiny faint" style="padding:8px">Empty</div>'}</div>`).join('');
  const content = `<div class="grid c4"><div class="kpi"><div class="label">Open pipeline</div><div class="value">${money(totalValue)}</div><div class="hint">${summary.pipeline.filter((s) => !s.is_terminal).reduce((a, s) => a + s.count, 0)} open opportunities</div></div><div class="kpi"><div class="label">Won</div><div class="value">${summary.pipeline.find((s) => s.key === 'won')?.count || 0}</div><div class="hint">${money(summary.pipeline.find((s) => s.key === 'won')?.value_cents || 0)}</div></div><div class="kpi"><div class="label">Lost</div><div class="value">${summary.pipeline.find((s) => s.key === 'lost')?.count || 0}</div><div class="hint">Reasons are recorded for learning</div></div><div class="kpi"><div class="label">Stages</div><div class="value">${stages.stages.length}</div><div class="hint">Configurable by administrators</div></div></div><div class="toolbar" style="margin-top:16px"><span class="small muted">Drag is intentionally not used — changing stage is an audited action.</span><div class="spacer"></div>${has('opportunity.write') ? '<button class="btn primary" id="new-opp">+ New opportunity</button>' : ''}</div><div class="kanban">${columns}</div>`;
  shell('Pipeline', content, 'Eighteen configurable sales stages');
  $$('[data-opp]').forEach((el) => el.addEventListener('click', () => openOpportunity(el.dataset.opp)));
  $('#new-opp')?.addEventListener('click', newOpportunityModal);
}

async function openOpportunity(id) {
  const data = await api(`/api/opportunities/${id}`);
  const o = data.opportunity;
  const stages = await api('/api/pipeline/stages');
  openModal({
    title: o.name, hideSubmit: true, wide: true,
    body: `<div class="inline">${pill(o.stage_key)} <span class="small muted">${esc(o.company?.name || '')} · ${esc(o.number)}</span></div><dl class="kv" style="margin-top:14px"><dt>Value</dt><dd>${o.value_cents ? money(o.value_cents, o.currency) : 'Not set'}</dd><dt>Requirements</dt><dd>${esc(o.requirements || '—')}</dd><dt>Next action</dt><dd>${esc(o.next_action || '—')} ${o.next_action_at ? `· ${fmtDate(o.next_action_at)}` : ''}</dd><dt>Probability</dt><dd>${o.probability ?? '—'}%</dd><dt>Owner</dt><dd>${esc(o.owner_user_id || '—')}</dd></dl>${has('opportunity.write') ? `<div class="divider"></div><div class="field-row"><label class="field"><span class="lbl">Move stage</span><select class="input" id="stage-select">${stages.stages.filter((s) => s.is_active).map((s) => `<option value="${s.key}" ${s.key === o.stage_key ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}</select></label><label class="field"><span class="lbl">Reason / note</span><input class="input" id="stage-reason" placeholder="Required for lost"></label></div><div class="form-actions"><button class="btn" id="update-opp">Update stage</button></div>` : ''}<h3 style="margin-top:18px">Timeline</h3><div class="timeline">${(o.activities || []).map((a) => `<div class="tl-item"><div class="t">${esc(a.summary)}</div><div class="d">${fmtDate(a.occurred_at)}</div></div>`).join('') || '<div class="faint small">No activity.</div>'}</div>`,
  });
  $('#update-opp')?.addEventListener('click', async () => { await api(`/api/opportunities/${o.id}/stage`, { method: 'POST', body: { stageKey: $('#stage-select').value, reason: $('#stage-reason').value } }); toast('Stage updated', 'ok'); $('#modal-root').innerHTML = ''; await render(); });
}

async function newOpportunityModal() {
  const companies = await api('/api/companies?limit=200');
  const stages = await api('/api/pipeline/stages');
  openModal({
    title: 'New opportunity', submitLabel: 'Create',
    body: `<label class="field"><span class="lbl">Company</span><select class="input" name="companyId">${companies.data.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label><label class="field"><span class="lbl">Name</span><input class="input" name="name"></label><div class="field-row"><label class="field"><span class="lbl">Stage</span><select class="input" name="stageKey">${stages.stages.map((s) => `<option value="${s.key}" ${s.key === 'discovered' ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}</select></label><label class="field"><span class="lbl">Estimated value (minor units)</span><input class="input" type="number" name="valueCents"></label></div><div class="field-row"><label class="field"><span class="lbl">Currency</span><input class="input" name="currency" value="USD"></label><label class="field"><span class="lbl">Probability %</span><input class="input" type="number" name="probability" min="0" max="100"></label></div><label class="field"><span class="lbl">Requirements</span><textarea class="input" name="requirements"></textarea></label>`,
    onSubmit: async (data) => { await api('/api/opportunities', { method: 'POST', body: data }); toast('Opportunity created', 'ok'); await render(); },
  });
}

/* ---------------- Inbox ---------------- */
async function renderInbox() {
  const list = await api(`/api/conversations?status=${encodeURIComponent(S.inboxFilter)}&limit=100`);
  S.conversations = list.conversations;
  if (!S.selectedConversation && list.conversations[0]) S.selectedConversation = list.conversations[0].id;
  const selected = S.selectedConversation ? list.conversations.find((c) => c.id === S.selectedConversation) : null;
  let detail = null;
  if (selected) detail = (await api(`/api/conversations/${selected.id}`)).conversation;
  const convList = list.conversations.map((c) => `<a class="list-item" style="padding:12px 16px;border-bottom:1px solid var(--line-soft);display:block;color:inherit" href="#/inbox" data-conv="${c.id}"><div class="inline"><strong class="small">${esc(c.contact_name || c.company_name)}</strong><span class="spacer" style="flex:1"></span>${c.unread_count ? `<span class="badge-n">${c.unread_count}</span>` : ''}</div><div class="desc" style="display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden">${esc(c.last_message || 'No messages')}</div><div class="inline" style="margin-top:5px">${pill(c.channel)} <span class="tiny faint">${fmtDay(c.last_message_at || c.created_at)}</span></div></a>`).join('');
  const detailHtml = detail ? conversationDetailHtml(detail) : '<div class="empty" style="padding:60px"><div class="big">✉</div>Select a conversation to view the unified history.</div>';
  const content = `<div class="toolbar"><button class="btn sm ${S.inboxFilter === 'open' ? 'primary' : ''}" data-filter="open">Open</button><button class="btn sm ${S.inboxFilter === 'pending' ? 'primary' : ''}" data-filter="pending">Pending</button><button class="btn sm ${S.inboxFilter === 'closed' ? 'primary' : ''}" data-filter="closed">Closed</button><div class="spacer"></div><span class="small muted">One record across email, WhatsApp, Instagram and LinkedIn</span></div><div class="grid" style="grid-template-columns:340px minmax(0,1fr)"><div class="panel" style="overflow:hidden"><div class="panel-head"><h2>Conversations</h2><div class="spacer"></div><span class="tag">${list.conversations.length}</span></div><div style="max-height:70vh;overflow:auto">${convList || '<div class="empty">No conversations.</div>'}</div></div><div class="panel">${detailHtml}</div></div>`;
  shell('Unified Inbox', content, 'Inbound replies, AI drafts and human takeover');
  $$('[data-filter]').forEach((b) => b.addEventListener('click', () => { S.inboxFilter = b.dataset.filter; S.selectedConversation = null; render(); }));
  $$('[data-conv]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); S.selectedConversation = a.dataset.conv; render(); }));
  if (detail) bindConversation(detail);
}

function conversationDetailHtml(c) {
  const company = c.company;
  const contact = c.contact;
  const msgs = c.messages.map((m) => `<div class="msg ${m.direction === 'outbound' ? 'out' : ''}"><div>${esc(m.body)}</div><div class="meta"><span>${m.direction === 'outbound' ? 'Outbound' : 'Inbound'} · ${esc(m.channel)}</span><span>${fmtDate(m.sent_at || m.received_at || m.created_at)}</span>${pill(m.status)}${(m.attachments||[]).map((a) => `<span class="tag blue">📎 ${esc(a.title || a.filename)}</span>`).join('')}${m.status === 'draft' && m.direction === 'outbound' ? `<button class="btn sm" data-attach-msg="${m.id}">Attach</button><button class="btn sm primary" data-send-msg="${m.id}">Send</button>` : ''}</div></div>`).join('');
  return `<div class="panel-head"><div><h2>${esc(contact?.name || company?.name || 'Unknown')}</h2><div class="tiny faint">${esc(company?.name || '')} · ${esc(c.channel)} · ${esc(c.status)}</div></div><div class="spacer"></div>${company ? `<a class="btn sm ghost" href="#/companies/${company.id}">Company</a>` : ''}${has('agent.run') ? '<button class="btn sm" id="ai-draft">AI draft</button>' : ''}${has('conversation.write') ? `<button class="btn sm" id="takeover">${c.ai_enabled ? 'Human takeover' : 'Resume AI'}</button>` : ''}</div><div class="panel-body"><div class="inline" style="margin-bottom:10px">${contact?.email ? `<span class="tag blue">${esc(contact.email)}</span>` : ''}${contact?.position ? `<span class="tag">${esc(contact.position)}</span>` : ''}<span class="tag">${esc(c.language || 'language unknown')}</span></div><div class="messages">${msgs || '<div class="empty">No messages.</div>'}</div><div class="divider"></div><label class="field"><span class="lbl">Reply</span><textarea class="input" id="reply-body" placeholder="Write a verified, non-committal reply…"></textarea></label><div class="inline"><label class="inline small"><input type="checkbox" id="send-now"> Send now (policy + approval apply)</label><div class="spacer" style="flex:1"></div><button class="btn" id="save-draft">Save draft</button></div><div class="callout" style="margin-top:12px">AI drafts never invent technical or commercial answers. Price/quote requests are escalated for approval. Opt-outs suppress the contact immediately.</div></div>`;
}

function bindConversation(c) {
  const send = async (sendNow) => {
    const body = $('#reply-body').value.trim();
    if (!body) return toast('Reply is empty', 'err');
    try {
      const result = await api(`/api/conversations/${c.id}/reply`, { method: 'POST', body: { body, sendNow } });
      if (result.sendResult?.approvalRequired) toast('Draft saved; human approval required before sending.', '');
      else toast(sendNow ? 'Reply sent' : 'Draft saved', 'ok');
      await render();
    } catch (err) { toast(errorText(err), 'err'); }
  };
  $('#save-draft')?.addEventListener('click', () => send(false));
  $('#send-now')?.addEventListener('change', async (e) => { if (e.target.checked) { await send(true); } });
  $('#takeover')?.addEventListener('click', async () => { const enable = !c.ai_enabled; await api(`/api/conversations/${c.id}`, { method: 'PATCH', body: { aiEnabled: enable, status: enable ? 'open' : 'pending' } }); toast(enable ? 'AI re-enabled' : 'Human takeover active', 'ok'); await render(); });
  $('#ai-draft')?.addEventListener('click', async () => { try { toast('Generating draft…'); const res = await api(`/api/conversations/${c.id}/ai-reply`, { method: 'POST', body: {} }); toast(res.output?.draftCreated ? 'Draft created for review' : 'No draft created', 'ok'); await render(); } catch (err) { toast(errorText(err), 'err'); } });
  $$('[data-attach-msg]').forEach((b) => b.addEventListener('click', async () => {
    const docs = await api('/api/knowledge/documents');
    const eligible = docs.documents.filter((d) => d.status === 'approved' && d.is_current && ['public','internal'].includes(d.confidentiality));
    if (!eligible.length) return toast('No approved, non-confidential documents available', 'err');
    openModal({ title: 'Attach approved document', submitLabel: 'Attach', body: `<div class="callout">Only approved, current, non-confidential documents can be sent.</div><label class="field"><span class="lbl">Document</span><select class="input" name="documentId">${eligible.map((d) => `<option value="${d.id}">${esc(d.title)} (${esc(d.doc_type)})</option>`).join('')}</select></label>`, onSubmit: async (data) => { await api(`/api/messages/${b.dataset.attachMsg}/attachments`, { method: 'POST', body: data }); toast('Document attached', 'ok'); await render(); } });
  }));
  $$('[data-send-msg]').forEach((b) => b.addEventListener('click', async () => {
    try { const res = await api(`/api/messages/${b.dataset.sendMsg}/send`, { method: 'POST', body: {} }); if (res.approvalRequired) toast('Approval created. Review it in Approvals.', ''); else toast('Message sent', 'ok'); await render(); }
    catch (err) { toast(errorText(err), 'err'); }
  }));
}

/* ---------------- Knowledge ---------------- */
async function renderKnowledge() {
  const tab = S.knowledgeTab || 'documents';
  const content = `<div class="toolbar"><div class="tabs" style="margin:0;border:0">${['documents','facts','conflicts'].map((t) => `<button class="${t === tab ? 'active' : ''}" data-ktab="${t}">${esc(t[0].toUpperCase()+t.slice(1))}</button>`).join('')}</div><div class="spacer"></div>${has('knowledge.write') && tab === 'documents' ? '<button class="btn primary" id="upload-doc">+ Upload document</button>' : ''}</div><div id="knowledge-body"></div>`;
  shell('Company Knowledge', content, 'Owner-supplied catalogue, technical and commercial documents');
  $$('[data-ktab]').forEach((b) => b.addEventListener('click', () => { S.knowledgeTab = b.dataset.ktab; render(); }));
  const body = $('#knowledge-body');
  if (tab === 'documents') {
    const data = await api('/api/knowledge/documents');
    body.innerHTML = `<div class="grid c4"><div class="kpi"><div class="label">Documents</div><div class="value">${data.stats.documents}</div><div class="hint">${data.stats.approved} approved</div></div><div class="kpi"><div class="label">Needs review</div><div class="value">${data.stats.needsReview}</div><div class="hint">Extraction or OCR review</div></div><div class="kpi"><div class="label">Product records</div><div class="value">${data.stats.products}</div><div class="hint">Approved products only drive claims</div></div><div class="kpi"><div class="label">Conflicts</div><div class="value">${data.stats.conflicts}</div><div class="hint">Open document contradictions</div></div></div><div class="panel" style="margin-top:16px"><div class="panel-head"><h2>Document library</h2><div class="spacer"></div><span class="small muted">Latest approved, current version is authoritative</span></div><div class="table-wrap"><table><thead><tr><th>Document</th><th>Type</th><th>Confidentiality</th><th>Status</th><th>Version</th><th>Extraction</th><th>Uploaded</th></tr></thead><tbody>${data.documents.map((d) => `<tr class="clickable" data-doc="${d.id}"><td><div class="name-cell"><div class="avatar">${esc((d.filename.split('.').pop() || '?').toUpperCase().slice(0,3))}</div><div><div style="font-weight:600">${esc(d.title)}</div><div class="tiny faint">${esc(d.filename)} · ${(d.size_bytes/1024).toFixed(1)} KB</div></div></div></td><td>${esc(d.doc_type)}</td><td>${pill(d.confidentiality)}</td><td>${pill(d.status)}</td><td>v${d.version}${d.is_current ? '' : ' <span class="tiny faint">superseded</span>'}</td><td>${Math.round((d.extraction_confidence||0)*100)}%</td><td class="tiny faint">${fmtDay(d.created_at)}</td></tr>`).join('') || '<tr><td colspan="7"><div class="empty"><div class="big">▦</div>No documents. Upload the owner catalogue, price list, company profile and technical files. The platform will not invent products.</div></td></tr>'}</tbody></table></div></div><div class="callout" style="margin-top:14px">PDFs with embedded text are parsed in-process. Scanned/image-only files require OCR, which is not configured; they are flagged for review. Internal costs, floor prices and margins are never exposed to prospects.</div>`;
    $('#upload-doc')?.addEventListener('click', uploadDocModal);
    $$('[data-doc]').forEach((tr) => tr.addEventListener('click', () => openDocument(tr.dataset.doc)));
  } else if (tab === 'facts') {
    const data = await api('/api/knowledge/facts?status=pending');
    body.innerHTML = `<div class="panel"><div class="panel-head"><h2>Extracted facts pending review</h2><div class="spacer"></div><span class="small muted">Review before using commercially</span></div><div class="table-wrap"><table><thead><tr><th>Document</th><th>Type</th><th>Label</th><th>Value</th><th>Confidence</th><th></th></tr></thead><tbody>${(data.facts||[]).map((f) => `<tr><td class="small">${esc(f.document_title)}</td><td>${esc(f.fact_type)}</td><td>${esc(f.label)}</td><td><strong>${esc(f.value)}</strong> ${esc(f.currency || '')}</td><td>${Math.round((f.confidence||0)*100)}%</td><td><div class="inline"><button class="btn sm" data-fact-accept="${f.id}">Accept</button><button class="btn sm danger" data-fact-reject="${f.id}">Reject</button></div></td></tr>`).join('') || '<tr><td colspan="6"><div class="empty">No facts awaiting review.</div></td></tr>'}</tbody></table></div></div>`;
    $$('[data-fact-accept]').forEach((b) => b.addEventListener('click', async () => { await api(`/api/knowledge/facts/${b.dataset.factAccept}/review`, { method: 'POST', body: { status: 'accepted' } }); toast('Fact accepted', 'ok'); render(); }));
    $$('[data-fact-reject]').forEach((b) => b.addEventListener('click', async () => { await api(`/api/knowledge/facts/${b.dataset.factReject}/review`, { method: 'POST', body: { status: 'rejected' } }); toast('Fact rejected', 'ok'); render(); }));
  } else {
    const data = await api('/api/knowledge/conflicts');
    body.innerHTML = `<div class="panel"><div class="panel-head"><h2>Open conflicts</h2></div><div class="panel-body">${(data.conflicts||[]).map((c) => { const v = JSON.parse(c.values_json || '{}'); return `<div class="approval"><div class="head"><strong>${esc(c.field)} · ${esc(v.label || '')}</strong><div class="spacer"></div>${pill('open')}</div><div class="small">A: <strong>${esc(v.a?.value)}</strong> — ${esc(v.a?.title)}<br>B: <strong>${esc(v.b?.value)}</strong> — ${esc(v.b?.title)}</div>${has('knowledge.write') ? `<div class="form-actions"><button class="btn sm" data-resolve="${c.id}">Record resolution</button></div>` : ''}</div>`; }).join('') || '<div class="empty">No open conflicts.</div>'}</div></div>`;
    $$('[data-resolve]').forEach((b) => b.addEventListener('click', () => openModal({ title: 'Resolve conflict', submitLabel: 'Resolve', body: `<label class="field"><span class="lbl">Resolution / authoritative value</span><textarea class="input" name="resolution" required></textarea></label><div class="callout">The resolution is recorded in the audit log. Change the underlying price/product record separately if needed.</div>`, onSubmit: async (d) => { await api(`/api/knowledge/conflicts/${b.dataset.resolve}/resolve`, { method: 'POST', body: d }); toast('Conflict resolved', 'ok'); await render(); } })));
  }
}

function uploadDocModal() {
  openModal({
    title: 'Upload company document', submitLabel: 'Upload & extract', wide: true,
    body: `<div class="callout">Original files are preserved, hashed and versioned. Only approved, current documents may be used for outbound claims.</div><label class="field"><span class="lbl">File *</span><input class="input" type="file" name="file" required accept=".pdf,.docx,.xlsx,.pptx,.csv,.txt,.md,.json,.html,.png,.jpg,.jpeg,.webp"></label><div class="field-row"><label class="field"><span class="lbl">Title</span><input class="input" name="title" placeholder="Defaults to filename"></label><label class="field"><span class="lbl">Document type</span><select class="input" name="docType">${['catalogue','price_list','company_info','technical','terms','other'].map((t) => `<option>${t}</option>`).join('')}</select></label></div><div class="field-row"><label class="field"><span class="lbl">Confidentiality</span><select class="input" name="confidentiality"><option value="internal">internal</option><option value="public">public</option><option value="confidential">confidential</option><option value="restricted">restricted</option></select></label><label class="field"><span class="lbl">Supersedes document ID (optional)</span><input class="input" name="supersedesId" placeholder="doc_…"></label></div>`,
    onSubmit: async (data) => {
      const file = $('#modal-form input[type=file]').files[0];
      if (!file) throw new Error('Choose a file');
      const form = new FormData();
      form.append('file', file);
      for (const k of ['title','docType','confidentiality','supersedesId']) if (data[k]) form.append(k, data[k]);
      const result = await api('/api/knowledge/documents', { method: 'POST', form });
      const first = result.results[0];
      if (first?.error) throw new Error(first.error);
      toast(first?.duplicate ? 'Identical document already exists' : 'Uploaded. Extraction queued.', 'ok');
      await render();
    },
  });
}

async function openDocument(id) {
  const data = await api(`/api/knowledge/documents/${id}`);
  const d = data.document;
  openModal({
    title: d.title, hideSubmit: true, wide: true,
    body: `<div class="inline">${pill(d.status)} ${pill(d.doc_type)} ${pill(d.confidentiality)} <span class="small muted">v${d.version} · ${esc(d.filename)}</span></div><div class="stat-row" style="margin-top:14px"><div class="stat"><div class="n">${Math.round((d.extraction_confidence||0)*100)}%</div><div class="l">Extraction confidence</div></div><div class="stat"><div class="n">${(d.size_bytes/1024).toFixed(1)} KB</div><div class="l">Size</div></div><div class="stat"><div class="n">${(d.facts||[]).length}</div><div class="l">Extracted facts</div></div><div class="stat"><div class="n">${(d.conflicts||[]).length}</div><div class="l">Conflicts</div></div></div>${d.extraction_meta?.ocrRequired ? '<div class="callout danger" style="margin-top:12px">OCR is required (scanned/image content). OCR is not configured; extraction is low confidence.</div>' : ''}<h3 style="margin-top:16px">Extracted preview</h3><div class="chunk" style="max-height:260px;overflow:auto;white-space:pre-wrap;background:#0b1420;border:1px solid var(--line);border-radius:8px;padding:12px">${esc(d.extracted_text || 'No text extracted yet.')}</div><h3 style="margin-top:16px">Extracted facts</h3><div class="table-wrap"><table><thead><tr><th>Type</th><th>Label</th><th>Value</th><th>Confidence</th></tr></thead><tbody>${(d.facts||[]).slice(0,50).map((f) => `<tr><td>${esc(f.fact_type)}</td><td>${esc(f.label)}</td><td>${esc(f.value)} ${esc(f.currency||'')}</td><td>${Math.round((f.confidence||0)*100)}%</td></tr>`).join('') || '<tr><td colspan="4" class="empty">No facts extracted.</td></tr>'}</tbody></table></div><div class="form-actions">${has('knowledge.write') ? `<button class="btn" id="extract-doc">Re-extract</button>` : ''}${has('knowledge.write') && ['admin','manager'].includes(S.user.role) ? `<button class="btn" id="reject-doc">Reject</button><button class="btn primary" id="approve-doc">Approve</button>` : ''}</div>`,
  });
  $('#extract-doc')?.addEventListener('click', async () => { await api(`/api/knowledge/documents/${d.id}/extract`, { method: 'POST', body: {} }); toast('Extraction complete', 'ok'); $('#modal-root').innerHTML = ''; await render(); });
  $('#approve-doc')?.addEventListener('click', async () => {
    let force = false;
    if (d.extraction_confidence < 0.5) { force = confirm('Low-confidence extraction. Approve with explicit review override?') ; if (!force) return; }
    await api(`/api/knowledge/documents/${d.id}/approve`, { method: 'POST', body: { force, notes: prompt('Approval note (optional)') || null } });
    toast('Document approved', 'ok'); $('#modal-root').innerHTML = ''; await render();
  });
  $('#reject-doc')?.addEventListener('click', async () => { const reason = prompt('Rejection reason'); if (!reason) return; await api(`/api/knowledge/documents/${d.id}/reject`, { method: 'POST', body: { reason } }); toast('Document rejected', 'ok'); $('#modal-root').innerHTML=''; await render(); });
}

/* ---------------- Pricing & Quotes ---------------- */
async function renderPricing() {
  const tab = S.pricingTab || 'quotes';
  const content = `<div class="toolbar"><div class="tabs" style="margin:0;border:0">${[['quotes','Quotations'],['price-lists','Price lists'],['products','Products']].map(([k,l]) => `<button class="${k === tab ? 'active' : ''}" data-ptab="${k}">${l}</button>`).join('')}</div><div class="spacer"></div><span id="pricing-actions"></span></div><div id="pricing-body"></div>`;
  shell('Pricing & Quotations', content, 'Internal cost, approved selling price and final quotation are distinct');
  $$('[data-ptab]').forEach((b) => b.addEventListener('click', () => { S.pricingTab = b.dataset.ptab; render(); }));
  const body = $('#pricing-body');
  if (tab === 'quotes') {
    const data = await api('/api/quotations');
    $('#pricing-actions').innerHTML = has('pricing.read') ? '<button class="btn primary" id="new-quote">+ New quotation</button>' : '';
    body.innerHTML = `<div class="callout warn">Quotations are prepared from approved price lists. Prices below floor, exceptional discounts and formal commitments require human approval. Internal costs are never exposed.</div><div class="panel" style="margin-top:14px"><div class="panel-head"><h2>Quotations</h2></div><div class="table-wrap"><table><thead><tr><th>Number</th><th>Company</th><th>Status</th><th class="num">Total</th><th>Created</th><th></th></tr></thead><tbody>${(data.quotations||[]).map((q) => `<tr><td class="mono">${esc(q.number)}</td><td>${esc(q.company_name)}</td><td>${pill(q.status)}</td><td class="num">${money(q.total_cents, q.currency)}</td><td class="tiny faint">${fmtDate(q.created_at)}</td><td><button class="btn sm" data-quote="${q.id}">View</button></td></tr>`).join('') || '<tr><td colspan="6"><div class="empty">No quotations yet.</div></td></tr>'}</tbody></table></div></div>`;
    $('#new-quote')?.addEventListener('click', newQuoteModal);
    $$('[data-quote]').forEach((b) => b.addEventListener('click', () => openQuote(b.dataset.quote)));
  } else if (tab === 'price-lists') {
    const data = await api('/api/price-lists');
    $('#pricing-actions').innerHTML = has('pricing.write') ? '<button class="btn primary" id="new-price-list">+ New price list</button>' : '';
    body.innerHTML = `<div class="panel"><div class="panel-head"><h2>Price lists</h2><div class="spacer"></div><span class="small muted">Multiple currencies and customer-specific lists</span></div><div class="table-wrap"><table><thead><tr><th>Name</th><th>Currency</th><th>Status</th><th class="num">Prices</th><th>Validity</th><th></th></tr></thead><tbody>${(data.priceLists||[]).map((p) => `<tr><td><strong>${esc(p.name)}</strong>${p.customer_company_id ? ' <span class="tag blue">customer-specific</span>' : ''}</td><td>${esc(p.currency)}</td><td>${pill(p.status)}</td><td class="num">${p.price_count}</td><td class="tiny faint">${p.valid_from ? fmtDay(p.valid_from) : '—'} → ${p.valid_to ? fmtDay(p.valid_to) : 'open'}</td><td><button class="btn sm" data-pricelist="${p.id}">Open</button></td></tr>`).join('') || '<tr><td colspan="6"><div class="empty">No price lists. Add approved prices before quotations are possible.</div></td></tr>'}</tbody></table></div></div>`;
    $('#new-price-list')?.addEventListener('click', newPriceListModal);
    $$('[data-pricelist]').forEach((b) => b.addEventListener('click', () => openPriceList(b.dataset.pricelist)));
  } else {
    const data = await api('/api/products');
    $('#pricing-actions').innerHTML = has('pricing.write') ? '<button class="btn primary" id="new-product">+ New product</button>' : '';
    body.innerHTML = `<div class="panel"><div class="panel-head"><h2>Approved catalogue products</h2><div class="spacer"></div><span class="small muted">Only approved products may be referenced</span></div><div class="table-wrap"><table><thead><tr><th>Product</th><th>Category</th><th>SKU</th><th>Status</th><th>Source</th><th></th></tr></thead><tbody>${(data.products||[]).map((p) => `<tr><td><strong>${esc(p.name)}</strong><div class="tiny faint">${esc((p.description || '').slice(0,100))}</div></td><td>${esc(p.category || '—')}</td><td class="mono">${esc(p.sku || '—')}</td><td>${pill(p.status)}</td><td class="tiny faint">${esc(p.source_document_id || 'manual')}</td><td>${p.status !== 'approved' && ['admin','manager'].includes(S.user.role) ? `<button class="btn sm primary" data-approve-product="${p.id}">Approve</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="6"><div class="empty">No products. Upload the catalogue and approve it, then add products.</div></td></tr>'}</tbody></table></div></div>`;
    $('#new-product')?.addEventListener('click', newProductModal);
    $$('[data-approve-product]').forEach((b) => b.addEventListener('click', async () => { await api(`/api/products/${b.dataset.approveProduct}`, { method: 'PATCH', body: { status: 'approved' } }); toast('Product approved', 'ok'); render(); }));
  }
}

function newProductModal() {
  openModal({
    title: 'New product', submitLabel: 'Create draft', wide: true,
    body: `<div class="callout">Add only information supplied by the owner or extracted from an approved document. No invented specifications.</div><div class="field-row"><label class="field"><span class="lbl">Name *</span><input class="input" name="name" required></label><label class="field"><span class="lbl">SKU</span><input class="input" name="sku"></label></div><div class="field-row"><label class="field"><span class="lbl">Category</span><input class="input" name="category"></label><label class="field"><span class="lbl">Source document ID</span><input class="input" name="sourceDocumentId"></label></div><label class="field"><span class="lbl">Description</span><textarea class="input" name="description"></textarea></label><label class="field"><span class="lbl">Specs JSON</span><textarea class="input mono" name="specs">{}</textarea></label>`,
    onSubmit: async (data) => { data.specs = JSON.parse(data.specs || '{}'); await api('/api/products', { method: 'POST', body: data }); toast('Product draft created', 'ok'); await render(); },
  });
}

function newPriceListModal() {
  openModal({
    title: 'New price list', submitLabel: 'Create',
    body: `<div class="field-row"><label class="field"><span class="lbl">Name *</span><input class="input" name="name" required></label><label class="field"><span class="lbl">Currency</span><input class="input" name="currency" value="USD" maxlength="3"></label></div><div class="field-row"><label class="field"><span class="lbl">Valid from</span><input class="input" type="date" name="validFrom"></label><label class="field"><span class="lbl">Valid to</span><input class="input" type="date" name="validTo"></label></div><label class="field"><span class="lbl">Notes</span><textarea class="input" name="notes"></textarea></label>`,
    onSubmit: async (data) => { await api('/api/price-lists', { method: 'POST', body: data }); toast('Price list created', 'ok'); await render(); },
  });
}

async function openPriceList(id) {
  const data = await api(`/api/price-lists/${id}`);
  const p = data.priceList;
  const products = await api('/api/products');
  openModal({
    title: p.name, hideSubmit: true, wide: true,
    body: `<div class="inline">${pill(p.status)} <span class="small muted">${esc(p.currency)} · ${p.prices.length} price tiers</span></div><div class="table-wrap" style="margin-top:14px"><table><thead><tr><th>Product</th><th class="num">Min qty</th><th class="num">Unit price</th><th class="num">Floor</th><th class="num">Max discount</th><th>Status</th></tr></thead><tbody>${p.prices.map((pr) => `<tr><td>${esc(pr.product_name)}</td><td class="num">${pr.min_quantity}</td><td class="num">${money(pr.unit_price_cents, p.currency)}</td><td class="num">${pr.floor_price_cents !== undefined ? money(pr.floor_price_cents, p.currency) : '<span class="faint">hidden</span>'}</td><td class="num">${pr.max_discount_pct ?? 0}%</td><td>${pill(pr.status)}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">No price tiers.</td></tr>'}</tbody></table></div>${has('pricing.write') && p.status === 'draft' ? `<h3 style="margin-top:16px">Add price tier</h3><div class="field-row3"><label class="field"><span class="lbl">Product</span><select class="input" id="price-product">${products.products.filter((x) => x.status === 'approved').map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select></label><label class="field"><span class="lbl">Min quantity</span><input class="input" type="number" id="price-qty" value="1" step="0.01"></label><label class="field"><span class="lbl">Unit price (minor units)</span><input class="input" type="number" id="price-unit"></label></div><div class="field-row3"><label class="field"><span class="lbl">Internal cost (minor)</span><input class="input" type="number" id="price-cost"></label><label class="field"><span class="lbl">Floor price (minor)</span><input class="input" type="number" id="price-floor"></label><label class="field"><span class="lbl">Max discount %</span><input class="input" type="number" id="price-disc" value="0"></label></div><div class="form-actions"><button class="btn" id="add-price">Add tier</button>${['admin','manager'].includes(S.user.role) ? `<button class="btn primary" id="approve-list">Approve list</button>` : ''}</div>` : ''}`,
  });
  $('#add-price')?.addEventListener('click', async () => {
    await api(`/api/price-lists/${p.id}/prices`, { method: 'POST', body: { productId: $('#price-product').value, minQuantity: Number($('#price-qty').value), unitPriceCents: Number($('#price-unit').value), internalCostCents: $('#price-cost').value === '' ? undefined : Number($('#price-cost').value), floorPriceCents: $('#price-floor').value === '' ? undefined : Number($('#price-floor').value), maxDiscountPct: Number($('#price-disc').value) } });
    toast('Price tier added', 'ok'); $('#modal-root').innerHTML = ''; await openPriceList(p.id);
  });
  $('#approve-list')?.addEventListener('click', async () => { await api(`/api/price-lists/${p.id}/approve`, { method: 'POST', body: {} }); toast('Price list approved', 'ok'); $('#modal-root').innerHTML=''; await render(); });
}

async function newQuoteModal() {
  const [companies, products] = await Promise.all([api('/api/companies?limit=200&qualification=qualified'), api('/api/products?status=approved')]);
  if (!products.products.length) return toast('No approved products. Approve the catalogue and pricing first.', 'err');
  openModal({
    title: 'Prepare quotation', submitLabel: 'Prepare draft', wide: true,
    body: `<div class="callout">Draft is prepared from approved prices. A human must approve any formal quotation. Never enter a price below the configured floor.</div><label class="field"><span class="lbl">Company</span><select class="input" id="quote-company">${companies.data.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label><div class="field-row"><label class="field"><span class="lbl">Currency</span><input class="input" id="quote-currency" value="USD" maxlength="3"></label><label class="field"><span class="lbl">Incoterm</span><input class="input" id="quote-incoterm" placeholder="FOB"></label></div><label class="field"><span class="lbl">Line items</span><div id="quote-lines"><div class="field-row"><select class="input quote-product">${products.products.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select><input class="input quote-qty" type="number" value="1" step="0.01"></div></div><button type="button" class="btn sm" id="add-line">+ Add line</button></label><label class="field"><span class="lbl">Notes</span><textarea class="input" id="quote-notes"></textarea></label>`,
    onSubmit: async () => {
      const items = $$('#quote-lines .field-row').map((row) => ({ productId: row.querySelector('.quote-product').value, quantity: Number(row.querySelector('.quote-qty').value) }));
      const result = await api('/api/quotations', { method: 'POST', body: { companyId: $('#quote-company').value, currency: $('#quote-currency').value, incoterm: $('#quote-incoterm').value || null, notes: $('#quote-notes').value || null, items } });
      toast(result.quotation.status === 'pending_approval' ? 'Quotation prepared and sent for approval' : 'Quotation prepared', 'ok');
      await render();
    },
  });
  $('#add-line').addEventListener('click', () => { const div = document.createElement('div'); div.className='field-row'; div.style.marginTop='8px'; div.innerHTML = `<select class="input quote-product">${products.products.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select><input class="input quote-qty" type="number" value="1" step="0.01">`; $('#quote-lines').appendChild(div); });
}

async function openQuote(id) {
  const data = await api(`/api/quotations/${id}`);
  const q = data.quotation;
  openModal({
    title: `Quotation ${q.number}`, hideSubmit: true, wide: true,
    body: `<div class="inline">${pill(q.status)} <span class="small muted">${esc(q.company?.name || '')} · ${esc(q.currency)}</span></div><div class="table-wrap" style="margin-top:14px"><table><thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Unit</th><th class="num">Discount</th><th class="num">Total</th></tr></thead><tbody>${(q.items||[]).map((i) => `<tr><td>${esc(i.description)}</td><td class="num">${i.quantity}</td><td class="num">${money(i.unit_price_cents, q.currency)}</td><td class="num">${i.discount_pct || 0}%</td><td class="num">${money(i.line_total_cents, q.currency)}</td></tr>`).join('')}</tbody></table></div><div class="totals" style="max-width:320px;margin-left:auto"><div class="inline"><span>Subtotal</span><span style="flex:1"></span><span>${money(q.subtotal_cents, q.currency)}</span></div><div class="inline"><span>Discount</span><span style="flex:1"></span><span>${money(q.discount_cents, q.currency)}</span></div><div class="inline" style="font-weight:700;font-size:16px;margin-top:8px"><span>Total</span><span style="flex:1"></span><span>${money(q.total_cents, q.currency)}</span></div></div>${q.public_token ? `<p class="small" style="margin-top:14px">Share link: <a href="/q/${esc(q.public_token)}" target="_blank">/q/${esc(q.public_token)}</a></p>` : ''}${has('commercial.approve') && q.status === 'pending_approval' ? `<div class="form-actions"><button class="btn danger" id="reject-quote">Reject</button><button class="btn primary" id="approve-quote">Approve quotation</button></div>` : ''}${q.status === 'approved' && has('outreach.send') ? `<div class="form-actions"><button class="btn" id="send-quote">Prepare email to send quote</button></div>` : ''}`,
  });
  $('#approve-quote')?.addEventListener('click', async () => { await api(`/api/quotations/${q.id}/approve`, { method: 'POST', body: {} }); toast('Quotation approved', 'ok'); $('#modal-root').innerHTML=''; await render(); });
  $('#reject-quote')?.addEventListener('click', async () => { const reason = prompt('Reason'); if (!reason) return; await api(`/api/quotations/${q.id}/reject`, { method: 'POST', body: { reason } }); toast('Quotation rejected', 'ok'); $('#modal-root').innerHTML=''; await render(); });
  $('#send-quote')?.addEventListener('click', async () => { try { const r = await api(`/api/quotations/${q.id}/send`, { method: 'POST', body: {} }); toast(r.approvalRequired ? 'Quote email prepared and awaiting approval' : 'Quote email queued', 'ok'); $('#modal-root').innerHTML=''; await render(); } catch (err) { toast(errorText(err), 'err'); } });
}

/* ---------------- Outreach ---------------- */
async function renderOutreach() {
  const [data, templates] = await Promise.all([api('/api/outreach'), api('/api/templates')]);
  const actions = `${has('agent.run') ? '<button class="btn primary" id="prepare-outreach">+ Prepare outreach</button>' : ''}`;
  const rows = (data.outreach || []).map((o) => `<tr><td><div style="font-weight:600">${esc(o.company_name)}</div><div class="tiny faint">${esc(o.contact_name)}</div></td><td>${pill(o.channel)}</td><td style="max-width:420px"><div class="small">${esc((o.subject || '').slice(0,100))}</div><div class="tiny muted" style="display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden">${esc((o.body || '').slice(0,220))}</div></td><td>${pill(o.status)}</td><td class="tiny faint">${fmtDay(o.created_at)}</td><td><div class="inline"><button class="btn sm" data-outreach="${o.id}">Open</button>${o.status === 'pending_approval' && has('approval.decide') ? `<button class="btn sm primary" data-approve-outreach="${o.id}">Approve</button>` : ''}${o.status === 'queued' && has('outreach.send') ? `<button class="btn sm primary" data-send-outreach="${o.id}">Send</button>` : ''}</div></td></tr>`).join('');
  const content = `<div class="toolbar"><span class="small muted">No external action occurs from this screen without the independent policy gate.</span><div class="spacer"></div>${has('outreach.write') ? '<button class="btn" id="new-template">+ Template</button>' : ''}${actions}</div><div class="grid c4"><div class="kpi"><div class="label">Drafts</div><div class="value">${(data.outreach||[]).filter((x) => x.status === 'pending_approval').length}</div><div class="hint">Awaiting approval</div></div><div class="kpi"><div class="label">Queued</div><div class="value">${(data.outreach||[]).filter((x) => ['queued','scheduled'].includes(x.status)).length}</div><div class="hint">Approved and ready</div></div><div class="kpi"><div class="label">Sent</div><div class="value">${(data.outreach||[]).filter((x) => x.status === 'sent').length}</div><div class="hint">Provider-accepted</div></div><div class="kpi"><div class="label">Blocked</div><div class="value">${(data.outreach||[]).filter((x) => x.status === 'blocked').length}</div><div class="hint">Policy prevented send</div></div></div><div class="panel" style="margin-top:16px"><div class="panel-head"><h2>Outreach queue</h2><div class="spacer"></div><span class="tag ${templates.templates.some((t) => t.status === 'approved') ? 'green' : 'amber'}">${templates.templates.filter((t) => t.status === 'approved').length} approved templates</span></div><div class="table-wrap"><table><thead><tr><th>Recipient</th><th>Channel</th><th>Message</th><th>Status</th><th>Created</th><th></th></tr></thead><tbody>${rows || '<tr><td colspan="6"><div class="empty">No outreach. Qualify a company, build a strategy, then prepare a draft.</div></td></tr>'}</tbody></table></div></div>`;
  shell('Outreach', content, 'Personalised, permission-gated communication');
  $('#prepare-outreach')?.addEventListener('click', prepareOutreachModal);
  $('#new-template')?.addEventListener('click', newTemplateModal);
  $$('[data-outreach]').forEach((b) => b.addEventListener('click', () => openOutreach(b.dataset.outreach)));
  $$('[data-approve-outreach]').forEach((b) => b.addEventListener('click', async () => { await api(`/api/outreach/${b.dataset.approveOutreach}/approve`, { method: 'POST', body: { sendNow: false } }); toast('Outreach approved and queued', 'ok'); render(); }));
  $$('[data-send-outreach]').forEach((b) => b.addEventListener('click', async () => { try { const r = await api(`/api/outreach/${b.dataset.sendOutreach}/send`, { method: 'POST', body: {} }); toast(r.sent ? 'Sent' : 'Approval required', 'ok'); render(); } catch (err) { toast(errorText(err), 'err'); } }));
}

async function prepareOutreachModal() {
  const companies = await api('/api/companies?limit=200&qualification=qualified');
  if (!companies.data.length) return toast('No qualified companies yet. Verify and qualify a company first.', 'err');
  openModal({
    title: 'Prepare outreach', submitLabel: 'Run outreach agent', wide: true,
    body: `<div class="callout">The agent composes from approved catalogue and verified facts. Policy checks consent, suppression, caps, channel status and approval. No send here.</div><label class="field"><span class="lbl">Company</span><select class="input" id="outreach-company">${companies.data.map((c) => `<option value="${c.id}">${esc(c.name)} (${esc(c.country_code)})</option>`).join('')}</select></label><div class="field-row"><label class="field"><span class="lbl">Channel</span><select class="input" id="outreach-channel"><option value="email">Email</option><option value="whatsapp">WhatsApp</option><option value="instagram">Instagram</option><option value="linkedin">LinkedIn (human-assisted)</option></select></label><label class="field"><span class="lbl">Campaign ID (optional)</span><input class="input" id="outreach-campaign"></label></div><label class="field"><span class="lbl">Contact ID (optional)</span><input class="input" id="outreach-contact"></label>`,
    onSubmit: async () => {
      const result = await api('/api/outreach/agent', { method: 'POST', body: { companyId: $('#outreach-company').value, channel: $('#outreach-channel').value, campaignId: $('#outreach-campaign').value || null, contactId: $('#outreach-contact').value || null } });
      const out = result.output || {};
      openModal({ title: 'Outreach agent result', hideSubmit: true, wide: true, body: `<div class="callout ${out.blocked ? 'danger' : out.approvalRequired ? 'warn' : ''}">${out.blocked ? 'Blocked' : out.approvalRequired ? 'Awaiting human approval' : out.humanAssisted ? 'Human-assisted task created' : 'Draft queued'} · ${esc(out.policyDecision?.outcome || '')}</div>${out.preview ? `<h3>Draft</h3><div class="chunk" style="white-space:pre-wrap;background:#0b1420;border:1px solid var(--line);border-radius:8px;padding:12px">${esc(out.preview)}</div>` : ''}${jsonBlock(out.policyDecision || {})}` });
      await render();
      return false;
    },
  });
}

async function openOutreach(id) {
  const data = await api(`/api/outreach/${id}`);
  const o = data.outreach;
  openModal({
    title: `${o.company_name} · ${o.channel}`, hideSubmit: true, wide: true,
    body: `<div class="inline">${pill(o.status)} <span class="small muted">${esc(o.contact_name)}</span></div><h3 style="margin-top:14px">${esc(o.subject || 'No subject')}</h3><div class="chunk" style="white-space:pre-wrap;background:#0b1420;border:1px solid var(--line);border-radius:8px;padding:12px;margin-top:8px">${esc(o.body || '')}</div><h3 style="margin-top:16px">Policy decision</h3>${(o.policy?.reasons || []).map((r) => `<div class="list-item"><div class="grow"><div class="title">${esc(r.code)}</div><div class="desc">${esc(r.message)}</div></div><span class="tag ${r.level === 'block' ? 'red' : r.level === 'approval' ? 'amber' : 'green'}">${esc(r.level)}</span></div>`).join('') || '<div class="faint small">No policy decision recorded.</div>'}<div class="form-actions">${o.channel === 'linkedin' && has('outreach.write') ? '<button class="btn" id="manual-log">Log manually sent message</button>' : ''}${o.status === 'pending_approval' && has('approval.decide') ? `<button class="btn primary" id="approve-this">Approve & queue</button>` : ''}${['queued','scheduled'].includes(o.status) && has('outreach.send') ? `<button class="btn primary" id="send-this">Send now</button>` : ''}</div>`,
  });
  $('#manual-log')?.addEventListener('click', () => openModal({ title: 'Log LinkedIn message', submitLabel: 'Log as sent', body: `<div class="callout">Send the message yourself on LinkedIn, then paste exactly what you sent. The platform does not automate LinkedIn. This record updates the CRM and conversation history.</div><label class="field"><span class="lbl">Sent message</span><textarea class="input" name="body" required>${esc(o.body || '')}</textarea></label><label class="field"><span class="lbl">Notes</span><input class="input" name="notes" placeholder="Optional"></label>`, onSubmit: async (data) => { await api(`/api/outreach/${o.id}/manual-log`, { method: 'POST', body: data }); toast('Manual message logged', 'ok'); $('#modal-root').innerHTML=''; await render(); } }));
  $('#approve-this')?.addEventListener('click', async () => { await api(`/api/outreach/${o.id}/approve`, { method: 'POST', body: { sendNow: false } }); toast('Approved', 'ok'); $('#modal-root').innerHTML=''; await render(); });
  $('#send-this')?.addEventListener('click', async () => { try { await api(`/api/outreach/${o.id}/send`, { method: 'POST', body: {} }); toast('Sent', 'ok'); $('#modal-root').innerHTML=''; await render(); } catch (err) { toast(errorText(err), 'err'); } });
}

function newTemplateModal() {
  openModal({
    title: 'New message template', submitLabel: 'Create draft',
    body: `<div class="field-row"><label class="field"><span class="lbl">Name</span><input class="input" name="name" required></label><label class="field"><span class="lbl">Channel</span><select class="input" name="channel">${['email','whatsapp','instagram','linkedin'].map((c) => `<option>${c}</option>`).join('')}</select></label></div><div class="field-row"><label class="field"><span class="lbl">Language</span><input class="input" name="language" value="en"></label><label class="field"><span class="lbl">Subject</span><input class="input" name="subject"></label></div><label class="field"><span class="lbl">Body</span><textarea class="input" name="body" style="min-height:180px" required></textarea></label><div class="callout">Templates must be approved before use. Never include internal costs, floor prices or unverified claims.</div>`,
    onSubmit: async (data) => { await api('/api/templates', { method: 'POST', body: data }); toast('Template created', 'ok'); await render(); },
  });
}

/* ---------------- Campaigns ---------------- */
async function renderCampaigns() {
  const data = await api('/api/campaigns');
  const cards = (data.campaigns || []).map((c) => `<div class="panel"><div class="panel-head"><h2>${esc(c.name)}</h2><div class="spacer"></div>${pill(c.status)}</div><div class="panel-body"><div class="stat-row"><div class="stat"><div class="n">${c.companies}</div><div class="l">Companies</div></div><div class="stat"><div class="n">${c.sent}</div><div class="l">Sent</div></div><div class="stat"><div class="n">${c.target_daily}</div><div class="l">Daily research target</div></div></div><div class="inline" style="margin-top:10px">${(c.countries||[]).map((x) => `<span class="tag">${esc(x)}</span>`).join('')}${(c.channels||[]).map((x) => pill(x)).join('')}</div><div class="form-actions">${['active','paused','draft'].includes(c.status) && has('campaign.write') ? `<button class="btn sm" data-camp-status="${c.id}" data-status="${c.status === 'active' ? 'paused' : 'active'}">${c.status === 'active' ? 'Pause' : 'Activate'}</button><button class="btn sm danger" data-camp-stop="${c.id}">Stop</button>` : ''}<button class="btn sm" data-camp-detail="${c.id}">Details</button></div></div></div>`).join('');
  const content = `<div class="toolbar"><div class="spacer"></div>${has('campaign.write') ? '<button class="btn primary" id="new-campaign">+ New campaign</button>' : ''}</div>${cards ? `<div class="grid c2">${cards}</div>` : '<div class="panel"><div class="empty"><div class="big">⚑</div>No campaigns. A campaign defines countries, channels, limits and follow-up rules.</div></div>'}`;
  shell('Campaigns', content, 'Configurable market allocation and outreach limits');
  $('#new-campaign')?.addEventListener('click', newCampaignModal);
  $$('[data-camp-status]').forEach((b) => b.addEventListener('click', async () => { await api(`/api/campaigns/${b.dataset.campStatus}/status`, { method: 'POST', body: { status: b.dataset.status } }); toast('Campaign updated', 'ok'); render(); }));
  $$('[data-camp-stop]').forEach((b) => b.addEventListener('click', async () => { if (!confirm('Stop this campaign permanently? Existing sent messages remain.')) return; await api(`/api/campaigns/${b.dataset.campStop}/status`, { method: 'POST', body: { status: 'stopped' } }); toast('Campaign stopped', 'ok'); render(); }));
  $$('[data-camp-detail]').forEach((b) => b.addEventListener('click', () => openCampaign(b.dataset.campDetail)));
}

function newCampaignModal() {
  openModal({
    title: 'New campaign', submitLabel: 'Create campaign', wide: true,
    body: `<label class="field"><span class="lbl">Name</span><input class="input" name="name" required></label><label class="field"><span class="lbl">Description</span><textarea class="input" name="description"></textarea></label><div class="field-row"><label class="field"><span class="lbl">Daily outreach limit</span><input class="input" type="number" name="dailyLimit" value="10"></label><label class="field"><span class="lbl">Daily research target</span><input class="input" type="number" name="targetDaily" value="25"></label></div><label class="field"><span class="lbl">Target countries</span><div class="inline">${KNOWN_COUNTRIES.map(([c,n]) => `<label class="tag" style="cursor:pointer"><input type="checkbox" name="country_${c}" value="${c}"> ${esc(n)}</label>`).join('')}</div></label><label class="field"><span class="lbl">Channels</span><div class="inline">${['email','whatsapp','instagram','linkedin'].map((c) => `<label class="tag" style="cursor:pointer"><input type="checkbox" name="channel_${c}" value="${c}" ${c === 'email' ? 'checked' : ''}> ${esc(c)}</label>`).join('')}</div></label>`,
    onSubmit: async (data) => {
      const countries = Object.entries(data).filter(([k]) => k.startsWith('country_')).map(([,v]) => v);
      const channels = Object.entries(data).filter(([k]) => k.startsWith('channel_')).map(([,v]) => v);
      await api('/api/campaigns', { method: 'POST', body: { name: data.name, description: data.description, dailyLimit: Number(data.dailyLimit), targetDaily: Number(data.targetDaily), countries, channels } });
      toast('Campaign created', 'ok'); await render();
    },
  });
}

async function openCampaign(id) {
  const data = await api(`/api/campaigns/${id}`);
  const c = data.campaign;
  openModal({ title: c.name, hideSubmit: true, wide: true, body: `<div class="inline">${pill(c.status)} ${(c.countries||[]).map((x)=>`<span class="tag">${esc(x)}</span>`).join('')}</div><p class="small muted" style="margin-top:10px">${esc(c.description || '')}</p><h3 style="margin-top:14px">Companies</h3><div class="table-wrap"><table><thead><tr><th>Company</th><th>Country</th><th>Score</th><th>Qualification</th></tr></thead><tbody>${(c.companies||[]).map((x) => `<tr><td>${esc(x.name)}</td><td>${esc(x.country_code)}</td><td>${x.lead_score}</td><td>${pill(x.qualification_status)}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">No companies attached.</td></tr>'}</tbody></table></div>` });
}

/* ---------------- Agents ---------------- */
async function renderAgents() {
  const [data, runs, escs] = await Promise.all([api('/api/agents'), api('/api/agents/runs'), api('/api/escalations')]);
  const statBy = Object.fromEntries((data.stats||[]).map((s) => [s.agent_key, s]));
  const cards = data.agents.map((a) => { const st = statBy[a.key] || {}; return `<div class="panel"><div class="panel-head"><div class="avatar sm">${esc(a.name.slice(0,2))}</div><h2>${esc(a.name)}</h2><div class="spacer"></div>${a.enabled ? '<span class="tag green">enabled</span>' : '<span class="tag red">disabled</span>'}${has('agent.configure') ? `<button class="btn sm ghost" data-toggle-agent="${a.key}" data-enabled="${a.enabled}">${a.enabled ? 'Disable' : 'Enable'}</button>` : ''}</div><div class="panel-body"><p class="small muted" style="min-height:52px">${esc(a.description)}</p><div class="stat-row"><div class="stat"><div class="n">${st.runs||0}</div><div class="l">Runs</div></div><div class="stat"><div class="n">${st.failed||0}</div><div class="l">Failed</div></div><div class="stat"><div class="n">${(st.tokens_in||0)+(st.tokens_out||0)}</div><div class="l">Tokens</div></div></div><div class="inline" style="margin-top:12px"><span class="tiny faint">Tools: ${(a.allowed_tools||[]).length}</span><div class="spacer" style="flex:1"></div>${has('agent.run') ? `<button class="btn sm" data-run-agent="${a.key}">Run</button>` : ''}</div></div></div>`; }).join('');
  const content = `<div class="grid c3">${cards}</div><div class="grid c23" style="margin-top:16px"><div class="panel"><div class="panel-head"><h2>Recent runs</h2><div class="spacer"></div><span class="small muted">Execution history</span></div><div class="table-wrap"><table><thead><tr><th>Agent</th><th>Status</th><th class="num">Tokens</th><th>Started</th><th></th></tr></thead><tbody>${(runs.runs||[]).slice(0,30).map((r) => `<tr><td>${esc(r.agent_key)}</td><td>${pill(r.status)}</td><td class="num">${(r.tokens_in||0)+(r.tokens_out||0)}</td><td class="tiny faint">${fmtDate(r.started_at)}</td><td><button class="btn sm" data-run-detail="${r.id}">View</button></td></tr>`).join('') || '<tr><td colspan="5" class="empty">No runs yet.</td></tr>'}</tbody></table></div></div><div class="panel"><div class="panel-head"><h2>Escalations</h2><div class="spacer"></div><span class="tag amber">${escs.escalations.length}</span></div><div class="panel-body"><div class="list">${(escs.escalations||[]).slice(0,12).map((e) => `<div class="list-item"><div class="grow"><div class="title">${esc(e.reason)}</div><div class="desc">${esc(e.agent_key)} · ${fmtDate(e.created_at)}</div></div>${has('agent.run') ? `<button class="btn sm" data-resolve-esc="${e.id}">Resolve</button>` : ''}</div>`).join('') || '<div class="empty">No open escalations.</div>'}</div></div></div></div>`;
  shell('AI Agents', content, 'Twelve coordinated agents through one orchestrator');
  $$('[data-toggle-agent]').forEach((b) => b.addEventListener('click', async () => { await api(`/api/agents/${b.dataset.toggleAgent}`, { method: 'PATCH', body: { enabled: b.dataset.enabled !== 'true' } }); toast('Agent updated', 'ok'); render(); }));
  $$('[data-run-agent]').forEach((b) => b.addEventListener('click', () => runAgentFor(b.dataset.runAgent)));
  $$('[data-run-detail]').forEach((b) => b.addEventListener('click', async () => { const r = await api(`/api/agents/runs/${b.dataset.runDetail}`); openModal({ title: `${r.agent_key} run`, hideSubmit: true, wide: true, body: `<div class="inline">${pill(r.status)} <span class="small muted">${fmtDate(r.started_at)}</span></div><h3 style="margin-top:14px">Input</h3>${jsonBlock(r.input)}<h3 style="margin-top:14px">Output</h3>${jsonBlock(r.output)}${r.error ? `<div class="callout danger">${esc(r.error)}</div>` : ''}` }); }));
  $$('[data-resolve-esc]').forEach((b) => b.addEventListener('click', async () => { await api(`/api/escalations/${b.dataset.resolveEsc}/resolve`, { method: 'POST', body: { resolution: 'reviewed' } }); toast('Escalation resolved', 'ok'); render(); }));
}

async function runAgentFor(key) {
  const defaults = {
    market_research: { countryCode: 'ID' }, company_discovery: { countryCode: 'ID', limit: 10, useMaps: true },
    company_verification: { companyId: '' }, import_intelligence: { companyId: '' }, decision_maker_discovery: { companyId: '' },
    buyer_qualification: { companyId: '' }, lead_scoring: { companyId: '' }, duplicate_detection: { companyId: '' },
    sales_strategy: { companyId: '' }, outreach: { companyId: '', channel: 'email' }, conversation_intelligence: { conversationId: '' },
    followup_intelligence: { limit: 10 },
  }[key] || {};
  runAgentModal(key, defaults);
}

/* ---------------- Market Intelligence ---------------- */
async function renderMarket() {
  const d = await api('/api/dashboard/market-intelligence');
  let offerings = { offerings: [] };
  try { offerings = await api('/api/offerings'); } catch {}
  const rows = d.byCountry.map((c) => `<tr><td><strong>${esc(c.name)}</strong> <span class="faint small">${esc(c.code)}</span></td><td class="num">${c.companies}</td><td class="num">${c.qualified || 0}</td><td class="num">${c.avg_score || 0}</td><td class="num">${c.replies || 0}</td><td class="num">${money(c.won_value_cents, c.currency)}</td><td>${c.enabled ? '<span class="tag green">enabled</span>' : '<span class="tag gray">disabled</span>'}</td></tr>`).join('');
  const briefs = (d.briefs || []).map((b) => `<div class="panel" style="margin-bottom:12px"><div class="panel-head"><h2>${esc(b.title)}</h2><div class="spacer"></div>${pill(b.status)}<span class="tag ${b.confidence >= .5 ? 'green' : 'amber'}">${Math.round(b.confidence*100)}% confidence</span></div><div class="panel-body"><p class="small">${esc(b.summary)}</p><div class="inline">${(b.opportunities||[]).slice(0,5).map((o) => `<span class="tag">${esc(o)}</span>`).join('')}</div>${(b.gaps||[]).length ? `<div class="callout warn" style="margin-top:10px">${(b.gaps||[]).map((g) => `<div>• ${esc(g)}</div>`).join('')}</div>` : ''}</div></div>`).join('');
  const content = `<div class="toolbar"><span class="small muted">Country policies remain drafts until compliance sign-off.</span><div class="spacer"></div>${has('agent.run') ? '<button class="btn primary" id="run-market">Run market research</button>' : ''}</div><div class="panel"><div class="panel-head"><h2>Target offering scope</h2><div class="spacer"></div><a class="small" href="#/settings">Manage in Settings → Portfolio</a></div><div class="panel-body"><div class="inline">${(offerings.offerings||[]).map((o) => `<span class="tag blue">${esc(o.name)}</span>`).join('') || '<span class="tag gray">No target offerings configured</span>'}</div><p class="small muted" style="margin:8px 0 0">Discovery searches each category separately. A company can fit both, one or neither; the fit is included in the 15-point catalogue/target-scope criterion and changes the pitch.</p></div></div><div class="panel" style="margin-top:16px"><div class="panel-head"><h2>Country performance</h2></div><div class="table-wrap"><table><thead><tr><th>Market</th><th class="num">Companies</th><th class="num">Qualified</th><th class="num">Avg score</th><th class="num">Replies</th><th class="num">Won value</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div></div><div class="grid c2" style="margin-top:16px"><div class="panel"><div class="panel-head"><h2>Buyer categories</h2></div><div class="panel-body"><div class="list">${(d.categories||[]).map((c) => `<div class="list-item"><div class="grow"><div class="title">${esc(c.category)}</div></div><span class="tag">${c.count}</span></div>`).join('') || '<div class="empty">No categories recorded.</div>'}</div></div></div><div class="panel"><div class="panel-head"><h2>Import intelligence coverage</h2></div><div class="panel-body"><div class="list">${(d.importCoverage||[]).map((i) => `<div class="list-item"><div class="grow"><div class="title">${esc(i.market_code)}</div><div class="desc">${i.company_level} company-level · ${i.market_level} market-level</div></div><span class="tag gray">${i.records}</span></div>`).join('') || '<div class="empty">No trade data. Configure a licensed provider or upload licensed CSV; national statistics are not company evidence.</div>'}</div><div class="callout" style="margin-top:10px">${esc(d.complianceNote)}</div></div></div></div><h2 class="section-title">Market briefs</h2>${briefs || '<div class="panel"><div class="empty">No market briefs. Run market research to create an evidence-limited brief.</div></div>'}`;
  shell('Market Intelligence', content, 'Countries, buyer segments and trade-evidence coverage');
  $('#run-market')?.addEventListener('click', () => runAgentModal('market_research', { countryCode: 'ID' }));
}

/* ---------------- Integrations ---------------- */
async function renderIntegrations() {
  const data = await api('/api/integrations');
  const cards = data.integrations.map((i) => `<div class="integr-card"><div class="head"><div><h3>${esc(i.name)}</h3><div class="tiny faint">${esc(i.category)} · ${esc(i.key)}</div></div><div class="spacer" style="flex:1"></div>${statusDot(i.status)} ${pill(i.status)}</div><div class="cap">${esc(i.notes || '')}</div><div class="cap" style="margin-top:8px">${i.live ? '<span class="tag green">operational</span>' : '<span class="tag amber">not live</span>'} ${i.hasCredentials ? '<span class="tag blue">credentials stored</span>' : '<span class="tag gray">no credentials</span>'}</div>${i.last_error ? `<div class="callout danger small" style="margin-top:8px">${esc(i.last_error.slice(0,250))}</div>` : ''}<div class="inline" style="margin-top:12px">${has('integration.configure') ? `<button class="btn sm" data-config-int="${i.key}">Configure</button><button class="btn sm" data-test-int="${i.key}">Test</button>` : ''}${has('integration.configure') && i.key !== 'linkedin' ? `<button class="btn sm danger" data-revoke-int="${i.key}">Revoke</button>` : ''}</div></div>`).join('');
  const content = `<div class="callout warn">The registry is honest: integrations remain “awaiting credentials” until a real account, permission and successful test exist. Mock integrations are never used in production.</div><div class="grid c2" style="margin-top:16px">${cards}</div>`;
  shell('Integrations', content, 'External dependencies, permissions and activation state');
  $$('[data-config-int]').forEach((b) => b.addEventListener('click', () => configIntegrationModal(b.dataset.configInt, data.integrations.find((x) => x.key === b.dataset.configInt))));
  $$('[data-test-int]').forEach((b) => b.addEventListener('click', async () => { try { toast('Testing…'); const r = await api(`/api/integrations/${b.dataset.testInt}/test`, { method: 'POST', body: {} }); toast(r.ok ? 'Integration test passed' : (r.message || 'Test failed'), r.ok ? 'ok' : 'err'); await render(); } catch (err) { toast(errorText(err), 'err'); } }));
  $$('[data-revoke-int]').forEach((b) => b.addEventListener('click', async () => { if (!confirm('Revoke credentials and disable this integration?')) return; await api(`/api/integrations/${b.dataset.revokeInt}/revoke`, { method: 'POST', body: {} }); toast('Integration revoked', 'ok'); render(); }));
}

function configIntegrationModal(key, integration) {
  const hint = key === 'search'
    ? `<div class="callout" style="margin-bottom:12px"><strong>Serper.dev (recommended low-cost):</strong> config <code>{"provider":"serper"}</code> and secrets <code>{"apiKey":"YOUR_KEY"}</code>. Serper provides both Google web search and Google Maps keyword discovery. A Serper key does not belong under Licensed Trade Data.</div>`
    : key === 'trade_data'
      ? `<div class="callout danger" style="margin-bottom:12px"><strong>This is not a search integration.</strong> A Serper search key does not provide shipment records. Use a licensed trade-data provider or upload a licensed CSV under Research Queue. Configure Serper under <strong>Web Search Provider</strong> instead.</div>`
      : '';
  openModal({
    title: `Configure ${integration.name}`, submitLabel: 'Save configuration', wide: true,
    body: `${hint}<div class="callout">Credentials are encrypted at rest with AES-256-GCM and never returned by the API. Enabling an integration does not make it “tested” or “operational”.</div><label class="field"><span class="lbl">Configuration (non-secret JSON)</span><textarea name="config" class="mono" style="min-height:150px">${esc(JSON.stringify(integration.config || {}, null, 2))}</textarea></label><label class="field"><span class="lbl">Secrets JSON (leave blank to keep existing)</span><textarea name="secrets" class="mono" style="min-height:110px" placeholder='{"apiKey":"…"}'></textarea></label><label class="inline small"><input type="checkbox" name="enabled" ${integration.enabled ? 'checked' : ''}> Enabled</label><div class="field-row" style="margin-top:12px"><label class="field"><span class="lbl">Notes</span><input class="input" name="notes" value="${esc(integration.notes || '')}"></label></div>`,
    onSubmit: async (data) => {
      let config, secrets;
      try { config = JSON.parse(data.config || '{}'); } catch { throw new Error('Config must be valid JSON'); }
      try { secrets = JSON.parse(data.secrets || '{}'); } catch { throw new Error('Secrets must be valid JSON'); }
      await api(`/api/integrations/${key}`, { method: 'PATCH', body: { config, secrets, enabled: data.enabled, notes: data.notes } });
      toast('Integration saved. Run a real test before claiming it is operational.', 'ok'); await render();
    },
  });
}

/* ---------------- Approvals ---------------- */
async function renderApprovals() {
  const data = await api('/api/approvals?status=pending');
  const cards = (data.approvals || []).map((a) => `<div class="approval"><div class="head"><strong>${esc(a.type.replaceAll('_',' '))}</strong><div class="spacer"></div>${pill('pending')}<span class="tiny faint">${fmtDate(a.created_at)}</span></div><div class="small">${esc(a.reason || '')}</div><div class="small mono" style="margin-top:6px">${esc(a.entity_type)} · ${esc(a.entity_id)}</div>${a.payload?.preview ? `<div class="chunk" style="margin-top:8px;white-space:pre-wrap;background:#0b1420;border:1px solid var(--line);border-radius:8px;padding:10px">${esc(a.payload.preview)}</div>` : ''}<div class="form-actions"><label class="inline small"><input type="checkbox" data-sendnow="${a.id}"> Send immediately after approval (external integration required)</label><button class="btn danger" data-reject-approval="${a.id}">Reject</button><button class="btn primary" data-approve-approval="${a.id}">Approve</button></div></div>`).join('');
  const content = `<div class="callout">Approval actions are audited. Prices outside approved limits and formal commitments always require a human. Compliance rules cannot be changed by an agent.</div><div style="margin-top:16px">${cards || '<div class="panel"><div class="empty"><div class="big">✓</div>No pending approvals.</div></div>'}</div>`;
  shell('Approvals', content, 'Human decision queue');
  $$('[data-approve-approval]').forEach((b) => b.addEventListener('click', async () => {
    const sendNow = $(`[data-sendnow="${b.dataset.approveApproval}"]`)?.checked || false;
    try { await api(`/api/approvals/${b.dataset.approveApproval}/decide`, { method: 'POST', body: { decision: 'approve', sendNow } }); toast('Approved', 'ok'); render(); } catch (err) { toast(errorText(err), 'err'); }
  }));
  $$('[data-reject-approval]').forEach((b) => b.addEventListener('click', async () => {
    const notes = prompt('Reason for rejection') || 'rejected';
    try { await api(`/api/approvals/${b.dataset.rejectApproval}/decide`, { method: 'POST', body: { decision: 'reject', notes } }); toast('Rejected', 'ok'); render(); } catch (err) { toast(errorText(err), 'err'); }
  }));
}

/* ---------------- Settings ---------------- */
async function renderSettings() {
  const tab = S.settingsTab || 'general';
  const settingsData = await api('/api/settings');
  const policy = await api('/api/policy');
  const weights = await api('/api/scoring/weights');
  let pipelineStages = { stages: [] };
  let offerings = { offerings: [] };
  try { offerings = await api('/api/offerings'); } catch {}
  try { pipelineStages = await api('/api/pipeline/stages?includeInactive=true'); } catch {}
  let users = { users: [] }; let backups = { backups: [] }; let system = null; let audit = { audit: [] };
  if (has('user.manage')) { try { users = await api('/api/users'); } catch {} }
  if (has('backup.run')) { try { backups = await api('/api/backups'); } catch {} }
  if (has('settings.read')) { try { system = await api('/api/system/status'); } catch {} }
  if (has('audit.read')) { try { audit = await api('/api/audit'); } catch {} }
  const tabs = [['general','General'],['policies','Policies & emergency'],['portfolio','Portfolio'],['scoring','Lead scoring'],['pipeline','Pipeline stages']];
  if (has('user.manage')) tabs.push(['users','Users']);
  if (has('audit.read')) tabs.push(['audit','Audit']);
  tabs.push(['system','System & backups']);
  const content = `<div class="tabs">${tabs.map(([k,l]) => `<button class="${k === tab ? 'active' : ''}" data-stab="${k}">${l}</button>`).join('')}</div><div id="settings-body"></div>`;
  shell('Settings & Audit', content, 'Control over commercial policy, permissions and data');
  $$('[data-stab]').forEach((b) => b.addEventListener('click', () => { S.settingsTab = b.dataset.stab; render(); }));
  const body = $('#settings-body');
  if (tab === 'general') body.innerHTML = generalSettingsHtml(settingsData.settings, policy);
  else if (tab === 'policies') body.innerHTML = policyHtml(policy);
  else if (tab === 'portfolio') body.innerHTML = offeringSettingsHtml(offerings.offerings);
  else if (tab === 'scoring') body.innerHTML = scoringHtml(weights.weights);
  else if (tab === 'pipeline') body.innerHTML = pipelineSettingsHtml(pipelineStages.stages);
  else if (tab === 'users') body.innerHTML = usersHtml(users.users, settingsData.settings);
  else if (tab === 'audit') body.innerHTML = `<div class="panel"><div class="panel-head"><h2>Audit log</h2><div class="spacer"></div><span class="small muted">Append-only</span></div><div class="table-wrap"><table><thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Entity</th><th>IP</th></tr></thead><tbody>${(audit.audit||[]).map((a) => `<tr><td class="tiny faint">${fmtDate(a.created_at)}</td><td>${esc(a.actor_name || a.actor_id || a.actor_type)}</td><td class="mono small">${esc(a.action)}</td><td class="small">${esc(a.entity_type || '')} <span class="faint">${esc(a.entity_id || '')}</span></td><td class="tiny faint">${esc(a.ip || '')}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">No audit entries.</td></tr>'}</tbody></table></div></div>`;
  else body.innerHTML = systemHtml(system, backups);
  bindSettings(tab, settingsData.settings, policy, weights, pipelineStages, users, backups, system, offerings);
}

function generalSettingsHtml(s, p) {
  const get = (k, d = '') => s[k] ?? d;
  const check = (k) => Boolean(get(k));
  return `<div class="grid c2"><div class="panel"><div class="panel-head"><h2>Organisation & research</h2></div><div class="panel-body"><form id="settings-general">
    <label class="field"><span class="lbl">Company display name</span><input class="input" name="organization.name" value="${esc(get('organization.name'))}" placeholder="Owner company name"></label>
    <label class="field"><span class="lbl">Company website</span><input class="input" name="organization.website" value="${esc(get('organization.website'))}"></label>
    <div class="field-row"><label class="field"><span class="lbl">Daily discovery minimum</span><input class="input" type="number" name="research.daily_target_min" value="${esc(get('research.daily_target_min',25))}"></label><label class="field"><span class="lbl">Daily discovery maximum</span><input class="input" type="number" name="research.daily_target_max" value="${esc(get('research.daily_target_max',50))}"></label></div>
    <label class="inline small"><input type="checkbox" name="research.auto_enabled" ${check('research.auto_enabled') ? 'checked' : ''}> Automatically verify and enrich discovered companies</label>
    <label class="inline small" style="margin-top:8px;display:flex"><input type="checkbox" name="outreach.auto_send_after_approval" ${check('outreach.auto_send_after_approval') ? 'checked' : ''}> Send automatically after human approval when policy allows</label>
    <label class="inline small" style="margin-top:8px;display:flex"><input type="checkbox" name="followup.enabled" ${check('followup.enabled') ? 'checked' : ''}> Generate due follow-up drafts</label>
    <label class="inline small" style="margin-top:8px;display:flex"><input type="checkbox" name="conversation.auto_reply" ${check('conversation.auto_reply') ? 'checked' : ''}> Allow automatic replies when policy explicitly permits</label>
    <label class="inline small" style="margin-top:8px;display:flex"><input type="checkbox" name="quotes.require_approval" ${check('quotes.require_approval') !== false ? 'checked' : ''}> Formal quotations require human approval</label>
    <div class="form-actions"><button class="btn primary" type="submit">Save settings</button></div></form></div></div>
    <div><div class="panel"><div class="panel-head"><h2>Commercial safety</h2></div><div class="panel-body"><dl class="kv"><dt>Global outbound</dt><dd>${pill(p.outbound.enabled ? 'enabled' : 'disabled', p.outbound.enabled ? 'green' : 'red')}</dd><dt>Emergency pause</dt><dd>${pill(p.outbound.emergencyPaused ? 'paused' : 'clear', p.outbound.emergencyPaused ? 'red' : 'green')}</dd><dt>Human approval</dt><dd>${p.outbound.requireApproval ? 'Required' : 'Not required'}</dd><dt>Disabled channels</dt><dd>${(p.outbound.disabledChannels||[]).length ? esc(p.outbound.disabledChannels.join(', ')) : 'None'}</dd></dl><div class="callout warn" style="margin-top:12px">Enabling outbound is a separate, explicit administrator action on the Policies tab. Country policy approval does not imply legal advice.</div></div></div>
    <div class="panel" style="margin-top:16px"><div class="panel-head"><h2>Commercial</h2></div><div class="panel-body"><div class="field-row"><label class="field"><span class="lbl">Max daily outreach (global)</span><input class="input" type="number" name="outreach.max_daily_global" value="${esc(get('outreach.max_daily_global',50))}"></label><label class="field"><span class="lbl">Contact cooldown (days)</span><input class="input" type="number" name="outreach.contact_cooldown_days" value="${esc(get('outreach.contact_cooldown_days',7))}"></label></div><label class="field"><span class="lbl">Data retention (days)</span><input class="input" type="number" name="privacy.retention_days" value="${esc(get('privacy.retention_days',730))}"></label></div></div></div></div>`;
}

function policyHtml(p) {
  const channels = p.channels.map((c) => `<tr><td><strong>${esc(c.channel)}</strong><div class="tiny faint">${esc(c.automation_level)}</div></td><td>${c.enabled ? '<span class="tag green">enabled</span>' : '<span class="tag red">disabled</span>'}</td><td>${c.requires_optin ? 'Yes' : 'No'}</td><td class="num">${c.daily_cap}</td><td class="num">${c.hourly_cap}</td><td class="num">${c.max_followups}</td><td><div class="inline"><button class="btn sm" data-channel-policy="${c.channel}">Edit</button>${has('system.emergency') ? `<button class="btn sm danger" data-stop-channel="${c.channel}">Stop</button>` : ''}</div></td></tr>`).join('');
  const countries = p.markets.map((m) => `<div class="approval"><div class="head"><strong>${esc(m.name)}</strong><span class="small faint">${esc(m.code)} · ${esc(m.currency)} · ${esc(m.timezone)}</span><div class="spacer"></div>${m.enabled ? '<span class="tag green">market enabled</span>' : '<span class="tag gray">market disabled</span>'}</div><div class="table-wrap"><table><thead><tr><th>Channel</th><th>Status</th><th>Consent</th><th>Opt-in</th><th>Daily cap</th><th>Review</th><th></th></tr></thead><tbody>${p.countries.filter((c) => c.country_code === m.code).map((c) => `<tr><td>${esc(c.channel)}</td><td>${pill(c.status)}</td><td>${c.requires_consent ? 'required' : '—'}</td><td>${c.requires_optin ? 'required' : '—'}</td><td class="num">${c.daily_cap}</td><td>${pill(c.review_status)}</td><td>${has('policy.write') ? `<button class="btn sm" data-country-policy="${c.id}">Edit</button>` : ''}</td></tr>`).join('')}</tbody></table></div></div>`).join('');
  return `<div class="callout danger">Emergency controls are available to administrators and managers. Any external action is independently checked by the backend policy engine; an enabled UI toggle is not sufficient.</div><div class="inline" style="margin-top:12px">${has('system.emergency') ? `<button class="btn danger" data-emergency="pause_all">Pause all outbound</button><button class="btn" data-emergency="resume_all">Clear emergency pause</button>` : ''}<span class="small muted">Global outbound: ${p.outbound.enabled ? 'ENABLED' : 'DISABLED'} · emergency pause: ${p.outbound.emergencyPaused ? 'ACTIVE' : 'clear'}</span></div><div class="panel" style="margin-top:16px"><div class="panel-head"><h2>Channel policies</h2><div class="spacer"></div><span class="small muted">Draft defaults are disabled</span></div><div class="table-wrap"><table><thead><tr><th>Channel</th><th>Enabled</th><th>Opt-in</th><th class="num">Daily</th><th class="num">Hourly</th><th class="num">Max follow-ups</th><th></th></tr></thead><tbody>${channels}</tbody></table></div></div><div class="inline" style="margin-top:10px"><h2 class="section-title" style="margin:0">Country / channel approval matrix</h2><div style="flex:1"></div>${has('settings.write') ? '<button class="btn sm" id="add-market">+ Add market</button>' : ''}</div>${countries}`;
}

function scoringHtml(weights) {
  const entries = Object.entries(weights);
  return `<div class="grid c23"><div class="panel"><div class="panel-head"><h2>100-point score model</h2><div class="spacer"></div><span class="small muted">Must total exactly 100</span></div><div class="panel-body"><form id="weights-form">${entries.map(([k, v]) => `<div class="field-row" style="align-items:end"><label class="field"><span class="lbl">${esc(v.label)}</span><input class="input" type="number" name="${k}" value="${v.points}" min="0" max="100"></label><div class="small muted" style="padding-bottom:12px">${esc(k)}</div></div>`).join('')}<div class="form-actions"><button class="btn primary" type="submit">Save weights</button></div></form></div></div><div class="panel"><div class="panel-head"><h2>Scoring rules</h2></div><div class="panel-body"><p class="small muted">Evidence confidence is reported separately from the score. National import statistics never count as company purchasing evidence. Unknown dimensions contribute zero and are visible in the breakdown.</p><div class="callout">A company can be commercially attractive but weakly evidenced. The UI always shows both dimensions.</div></div></div></div>`;
}

function offeringSettingsHtml(offerings) {
  return `<div class="callout warn">These are owner-supplied target categories, not product specifications. The actual products, sizes, finishes, systems and prices must still come from approved catalogue documents. Agents use these categories to discover and rank companies and to choose a single- or multi-category pitch.</div><div class="toolbar" style="margin-top:14px"><span class="small muted">${(offerings||[]).length} active target offering(s)</span><div class="spacer"></div>${has('settings.write') ? '<button class="btn primary" id="new-offering">+ Add target offering</button>' : ''}</div><div class="grid c2">${(offerings||[]).map((o) => `<div class="panel"><div class="panel-head"><h2>${esc(o.name)}</h2><div class="spacer"></div><span class="tag blue">${esc(o.key)}</span>${has('settings.write') ? `<button class="btn sm" data-edit-offering="${o.id}">Edit</button>` : ''}</div><div class="panel-body"><p class="small">${esc(o.description || '')}</p><div class="inline">${(o.keywords||[]).map((k) => `<span class="tag">${esc(k)}</span>`).join('')}</div>${o.pitch_angle ? `<div class="callout" style="margin-top:10px">${esc(o.pitch_angle)}</div>` : ''}</div></div>`).join('') || '<div class="empty">No target offerings configured.</div>'}</div>`;
}

function offeringModal(offering = null) {
  openModal({ title: offering ? `Edit ${offering.name}` : 'Add target offering', submitLabel: offering ? 'Save' : 'Create', wide: true, body: `<div class="callout">Use category language only. Do not add unverified specifications or prices here.</div><div class="field-row"><label class="field"><span class="lbl">Name</span><input class="input" name="name" required value="${esc(offering?.name || '')}"></label><label class="field"><span class="lbl">Key (stable, optional on edit)</span><input class="input" name="key" value="${esc(offering?.key || '')}"></label></div><label class="field"><span class="lbl">Description</span><textarea class="input" name="description">${esc(offering?.description || '')}</textarea></label><label class="field"><span class="lbl">Keywords (comma-separated)</span><input class="input" name="keywords" value="${esc((offering?.keywords || []).join(', '))}" placeholder="floor tile, tiles, flooring"></label><label class="field"><span class="lbl">Pitch angle</span><textarea class="input" name="pitchAngle">${esc(offering?.pitch_angle || '')}</textarea></label><div class="field-row"><label class="field"><span class="lbl">Priority</span><input class="input" type="number" name="priority" value="${esc(offering?.priority ?? 50)}"></label><label class="field"><span class="lbl">Status</span><select class="input" name="status">${['active','archived'].map((x) => `<option ${x === (offering?.status || 'active') ? 'selected' : ''}>${x}</option>`).join('')}</select></label></div>`, onSubmit: async (data) => { const payload = { name: data.name, description: data.description, keywords: data.keywords.split(',').map((x) => x.trim()).filter(Boolean), pitchAngle: data.pitchAngle, priority: Number(data.priority), status: data.status }; if (!offering) payload.key = data.key || undefined; if (offering) await api(`/api/offerings/${offering.id}`, { method: 'PATCH', body: payload }); else await api('/api/offerings', { method: 'POST', body: payload }); toast('Target offering saved', 'ok'); await render(); } });
}

function pipelineSettingsHtml(stages) {
  return `<div class="callout">Stages are configurable. Terminal stages are not deactivated from this screen. Changes are audited and affect every opportunity.</div><div class="panel" style="margin-top:14px"><div class="panel-head"><h2>Pipeline stages</h2></div><div class="table-wrap"><table><thead><tr><th>Key</th><th>Label</th><th>Order</th><th>Active</th><th></th></tr></thead><tbody>${(stages||[]).map((s) => `<tr><td class="mono small">${esc(s.key)}</td><td><form data-stage-form="${s.key}" class="inline"><input class="input" name="label" value="${esc(s.label)}" style="min-width:220px"><input class="input" name="sort" type="number" value="${s.sort_order}" style="width:90px"><label class="inline small"><input type="checkbox" name="active" ${s.is_active ? 'checked' : ''}> active</label><button class="btn sm">Save</button></form></td><td>${s.is_terminal ? '<span class="tag">terminal</span>' : ''}</td><td></td><td></td></tr>`).join('')}</tbody></table></div></div>`;
}

function usersHtml(users, settings) {
  return `<div class="toolbar"><div class="spacer"></div><button class="btn primary" id="new-user">+ New user</button></div><div class="panel"><div class="panel-head"><h2>Users & roles</h2></div><div class="table-wrap"><table><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Last login</th><th></th></tr></thead><tbody>${(users||[]).map((u) => `<tr><td>${esc(u.name)}</td><td>${esc(u.email)}</td><td>${pill(u.role)}</td><td>${pill(u.status)}</td><td class="tiny faint">${u.lastLoginAt ? fmtDate(u.lastLoginAt) : 'never'}</td><td>${u.role !== 'admin' ? `<button class="btn sm" data-user-status="${u.id}" data-status="${u.status === 'active' ? 'suspended' : 'active'}">${u.status === 'active' ? 'Suspend' : 'Activate'}</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">No users.</td></tr>'}</tbody></table></div></div><div class="panel" style="margin-top:16px"><div class="panel-head"><h2>API keys</h2><div class="spacer"></div><button class="btn sm" id="new-api-key">Create key</button></div><div class="panel-body"><div id="api-key-list" class="small muted">API keys are shown once at creation. They use Bearer authentication and the same role permissions.</div></div></div>`;
}

function systemHtml(sys, backups) {
  return `<div class="grid c2"><div class="panel"><div class="panel-head"><h2>System status</h2></div><div class="panel-body">${sys ? `<dl class="kv"><dt>Version</dt><dd>${esc(sys.version)}</dd><dt>Environment</dt><dd>${esc(sys.env)}</dd><dt>Node</dt><dd>${esc(sys.node)}</dd><dt>Database size</dt><dd>${(sys.dbSizeBytes/1024/1024).toFixed(2)} MB</dd><dt>Users</dt><dd>${sys.counts.users}</dd><dt>Companies</dt><dd>${sys.counts.companies}</dd><dt>Contacts</dt><dd>${sys.counts.contacts}</dd><dt>Documents</dt><dd>${sys.counts.documents}</dd><dt>Messages</dt><dd>${sys.counts.messages}</dd></dl>` : '<div class="empty">Status unavailable.</div>'}<div class="form-actions">${has('backup.run') ? '<button class="btn" id="run-backup">Create backup</button>' : ''}</div></div></div><div class="panel"><div class="panel-head"><h2>Backups</h2></div><div class="panel-body"><div class="list">${(backups.backups||[]).map((b) => `<div class="list-item"><div class="grow"><div class="title mono">${esc(b.path.split('/').pop())}</div><div class="desc">${(b.size_bytes/1024/1024).toFixed(2)} MB · ${fmtDate(b.created_at)}</div></div><span class="tag green">${esc(b.status)}</span></div>`).join('') || '<div class="empty">No backups yet.</div>'}</div><div class="callout" style="margin-top:12px">Backups are SQLite online copies stored under <code>var/backups</code>. Verify integrity with <code>node scripts/integrity.js</code> or the API.</div></div></div></div><div class="panel" style="margin-top:16px"><div class="panel-head"><h2>Migrations</h2></div><div class="table-wrap"><table><thead><tr><th>Version</th><th>Applied</th></tr></thead><tbody>${(sys?.migrations||[]).map((m) => `<tr><td class="mono">${esc(m.version)}</td><td class="tiny faint">${fmtDate(m.applied_at)}</td></tr>`).join('')}</tbody></table></div></div>`;
}

function bindSettings(tab, settings, policy, weights, pipelineStages, users, backups, system, offerings) {
  if (tab === 'general') {
    $('#settings-general')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const data = {};
      for (const el of $$('#settings-body input[name]')) {
        if (el.type === 'checkbox') data[el.name] = el.checked;
        else data[el.name] = el.type === 'number' ? Number(el.value) : el.value;
      }
      await api('/api/settings', { method: 'PUT', body: data }); toast('Settings saved', 'ok'); render();
    });
  } else if (tab === 'policies') {
    $$('[data-channel-policy]').forEach((b) => b.addEventListener('click', () => channelPolicyModal(policy.channels.find((x) => x.channel === b.dataset.channelPolicy))));
    $$('[data-country-policy]').forEach((b) => b.addEventListener('click', () => { const cp = policy.countries.find((x) => x.id === b.dataset.countryPolicy); countryPolicyModal(cp, policy.markets.find((m) => m.code === cp.country_code)); }));
    $$('[data-emergency]').forEach((b) => b.addEventListener('click', async () => {
      const action = b.dataset.emergency;
      const reason = prompt(`Reason for ${action.replaceAll('_',' ')}`) || 'Operator emergency action';
      if (action === 'pause_all' && !confirm('Pause ALL outbound communication immediately?')) return;
      await api('/api/policy/emergency', { method: 'POST', body: { action, reason } }); toast('Emergency control applied', 'ok'); render();
    }));
    $$('[data-stop-channel]').forEach((b) => b.addEventListener('click', async () => { await api('/api/policy/emergency', { method: 'POST', body: { action: 'stop_channel', channel: b.dataset.stopChannel, reason: 'operator channel stop' } }); toast('Channel stopped', 'ok'); render(); }));
    $('#add-market')?.addEventListener('click', addMarketModal);
  } else if (tab === 'scoring') {
    $('#weights-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const data = {}; for (const el of $$('input', e.target)) if (el.name) data[el.name] = Number(el.value);
      try { await api('/api/scoring/weights', { method: 'PUT', body: { weights: data } }); toast('Weights saved', 'ok'); render(); } catch (err) { toast(errorText(err), 'err'); }
    });
  } else if (tab === 'portfolio') {
    $('#new-offering')?.addEventListener('click', () => offeringModal());
    $$('[data-edit-offering]').forEach((b) => b.addEventListener('click', () => { const o = (offerings.offerings || []).find((x) => x.id === b.dataset.editOffering); offeringModal(o); }));
  } else if (tab === 'pipeline') {
    $$('[data-stage-form]').forEach((form) => form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const key = form.dataset.stageForm;
      await api(`/api/pipeline/stages/${key}`, { method: 'PATCH', body: { label: form.querySelector('[name=label]').value, sortOrder: Number(form.querySelector('[name=sort]').value), isActive: form.querySelector('[name=active]').checked } });
      toast('Stage updated', 'ok'); await render();
    }));
  } else if (tab === 'users') {
    $('#new-user')?.addEventListener('click', newUserModal);
    $$('[data-user-status]').forEach((b) => b.addEventListener('click', async () => { await api(`/api/users/${b.dataset.userStatus}`, { method: 'PATCH', body: { status: b.dataset.status } }); toast('User updated', 'ok'); render(); }));
    $('#new-api-key')?.addEventListener('click', () => openModal({ title: 'Create API key', submitLabel: 'Create', body: `<label class="field"><span class="lbl">Name</span><input class="input" name="name" required></label><label class="field"><span class="lbl">Role</span><select class="input" name="role">${['admin','manager','sales','analyst','viewer'].map((r) => `<option>${r}</option>`).join('')}</select></label>`, onSubmit: async (data) => { const r = await api('/api/api-keys', { method: 'POST', body: data }); openModal({ title: 'API key created', hideSubmit: true, body: `<div class="callout warn">Copy this key now. It is stored hashed and cannot be shown again.</div><div class="chunk mono" style="user-select:all;background:#0b1420;border:1px solid var(--line);padding:12px;border-radius:8px">${esc(r.key)}</div>` }); return false; } }));
  } else if (tab === 'system') {
    $('#run-backup')?.addEventListener('click', async () => { const r = await api('/api/backups', { method: 'POST', body: {} }); toast(`Backup created (${(r.sizeBytes/1024/1024).toFixed(2)} MB)`, 'ok'); render(); });
  }
}

function addMarketModal() {
  openModal({ title: 'Add market', submitLabel: 'Add market', body: `<div class="callout warn">Adding a market creates four DRAFT country/channel policies. They must be reviewed and explicitly approved before outreach is possible.</div><div class="field-row"><label class="field"><span class="lbl">ISO country code</span><input class="input" name="code" maxlength="2" required placeholder="KR"></label><label class="field"><span class="lbl">Country name</span><input class="input" name="name" required></label></div><div class="field-row"><label class="field"><span class="lbl">Currency</span><input class="input" name="currency" maxlength="3" required placeholder="KRW"></label><label class="field"><span class="lbl">IANA timezone</span><input class="input" name="timezone" required placeholder="Asia/Seoul"></label></div><label class="field"><span class="lbl">Languages (comma-separated)</span><input class="input" name="languages" placeholder="ko,en"></label>`, onSubmit: async (data) => { await api('/api/markets', { method: 'POST', body: { ...data, code: data.code.toUpperCase(), currency: data.currency.toUpperCase(), languages: data.languages.split(',').map((x) => x.trim()).filter(Boolean) } }); toast('Market added with draft policies', 'ok'); await render(); } });
}

function channelPolicyModal(c) {
  openModal({
    title: `Channel policy · ${c.channel}`, submitLabel: 'Save policy',
    body: `<div class="callout warn">${esc(c.notes || '')}</div><label class="inline small"><input type="checkbox" name="enabled" ${c.enabled ? 'checked' : ''}> Enabled</label><div class="field-row" style="margin-top:12px"><label class="field"><span class="lbl">Automation level</span><select class="input" name="automationLevel">${['disabled','human_assisted','approval_required','autonomous'].map((x) => `<option ${x === c.automation_level ? 'selected' : ''}>${x}</option>`).join('')}</select></label><label class="field"><span class="lbl">Daily cap</span><input class="input" type="number" name="dailyCap" value="${c.daily_cap}"></label></div><div class="field-row"><label class="field"><span class="lbl">Hourly cap</span><input class="input" type="number" name="hourlyCap" value="${c.hourly_cap}"></label><label class="field"><span class="lbl">Max follow-ups</span><input class="input" type="number" name="maxFollowups" value="${c.max_followups}"></label></div><label class="inline small"><input type="checkbox" name="requiresOptin" ${c.requires_optin ? 'checked' : ''}> Opt-in required</label><label class="inline small" style="display:flex;margin-top:8px"><input type="checkbox" name="requiresTemplate" ${c.requires_template ? 'checked' : ''}> Approved template required</label>`,
    onSubmit: async (data) => { await api(`/api/policy/channels/${c.channel}`, { method: 'PATCH', body: data }); toast('Channel policy saved', 'ok'); await render(); },
  });
}

function countryPolicyModal(c, market) {
  openModal({
    title: `${market?.name || c.country_code} · ${c.channel}`, submitLabel: 'Save policy', wide: true,
    body: `<div class="callout danger">${esc(c.notes || '')}<br><br>Approving a policy is an explicit compliance decision. This platform does not provide legal advice.</div><div class="field-row"><label class="field"><span class="lbl">Policy status</span><select class="input" name="status">${['draft','approved','disabled'].map((x) => `<option ${x === c.status ? 'selected' : ''}>${x}</option>`).join('')}</select></label><label class="field"><span class="lbl">Review status</span><select class="input" name="reviewStatus">${['draft','approved'].map((x) => `<option ${x === c.review_status ? 'selected' : ''}>${x}</option>`).join('')}</select></label></div><div class="field-row"><label class="field"><span class="lbl">Lawful basis</span><input class="input" name="lawfulBasis" value="${esc(c.lawful_basis || '')}"></label><label class="field"><span class="lbl">Daily cap</span><input class="input" type="number" name="dailyCap" value="${c.daily_cap}"></label></div><label class="inline small"><input type="checkbox" name="requiresConsent" ${c.requires_consent ? 'checked' : ''}> Consent required</label><label class="inline small" style="display:flex;margin-top:8px"><input type="checkbox" name="requiresOptin" ${c.requires_optin ? 'checked' : ''}> Opt-in required</label><label class="field" style="margin-top:12px"><span class="lbl">Review notes</span><textarea class="input" name="notes">${esc(c.notes || '')}</textarea></label><label class="field"><span class="lbl">Type APPROVE to explicitly approve this country/channel policy</span><input class="input" name="confirm" placeholder="APPROVE"></label>`,
    onSubmit: async (data) => { if (data.status === 'approved' && data.confirm !== 'APPROVE') throw new Error('Type APPROVE to confirm'); await api(`/api/policy/countries/${c.country_code}/${c.channel}`, { method: 'PATCH', body: data }); toast('Country policy saved', 'ok'); await render(); },
  });
}

function newUserModal() {
  openModal({
    title: 'New user', submitLabel: 'Create user',
    body: `<label class="field"><span class="lbl">Name</span><input class="input" name="name" required></label><label class="field"><span class="lbl">Email</span><input class="input" type="email" name="email" required></label><div class="field-row"><label class="field"><span class="lbl">Role</span><select class="input" name="role">${['manager','sales','analyst','viewer','admin'].map((r) => `<option>${r}</option>`).join('')}</select></label><label class="field"><span class="lbl">Temporary password</span><input class="input" type="password" name="password" minlength="12" required></label></div><label class="inline small"><input type="checkbox" name="mustChangePassword" checked> Require password change at first login</label>`,
    onSubmit: async (data) => { await api('/api/users', { method: 'POST', body: data }); toast('User created', 'ok'); await render(); },
  });
}

/* ---------------- Research & Learning ---------------- */
async function renderResearchQueue() {
  const [companies, runs] = await Promise.all([api('/api/companies?limit=100&verification=unverified'), api('/api/agents/runs')]);
  const researchRuns = (runs.runs || []).filter((r) => ['company_discovery','company_verification','import_intelligence','decision_maker_discovery','buyer_qualification','lead_scoring'].includes(r.agent_key)).slice(0, 20);
  const content = `<div class="toolbar"><span class="small muted">Research runs are logged, rate-limited and sourced.</span><div class="spacer"></div>${has('knowledge.write') ? '<button class="btn" id="import-trade">Import licensed trade CSV</button>' : ''}${has('agent.run') ? '<button class="btn primary" id="run-discovery">Run discovery</button>' : ''}</div><div class="grid c23"><div class="panel"><div class="panel-head"><h2>Unverified companies</h2><div class="spacer"></div><span class="tag amber">${companies.total}</span></div><div class="table-wrap"><table><thead><tr><th>Company</th><th>Market</th><th>Website</th><th></th></tr></thead><tbody>${companies.data.map((c) => `<tr><td><strong>${esc(c.name)}</strong></td><td>${esc(c.country_code)}</td><td class="small">${c.website ? `<a href="${esc(safeHref(c.website))}" target="_blank" rel="noopener">${esc(c.domain)}</a>` : '—'}</td><td>${has('agent.run') ? `<button class="btn sm" data-verify="${c.id}">Verify</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">No unverified companies.</td></tr>'}</tbody></table></div></div><div class="panel"><div class="panel-head"><h2>Recent research runs</h2></div><div class="panel-body"><div class="list">${researchRuns.map((r) => `<div class="list-item"><div class="grow"><div class="title">${esc(r.agent_key)}</div><div class="desc">${esc(r.status)} · ${fmtDate(r.started_at)}</div></div>${r.status === 'failed' ? '<span class="tag red">failed</span>' : '<span class="tag green">logged</span>'}</div>`).join('') || '<div class="empty">No research runs.</div>'}</div></div></div></div>`;
  shell('Research Queue', content, 'Verification and enrichment work');
  $('#run-discovery')?.addEventListener('click', () => runAgentModal('company_discovery', { countryCode: 'ID', limit: 10, useMaps: true }));
  $('#import-trade')?.addEventListener('click', importTradeModal);
  $$('[data-verify]').forEach((b) => b.addEventListener('click', async () => { try { toast('Verifying…'); await api(`/api/companies/${b.dataset.verify}/verify`, { method: 'POST', body: {} }); toast('Verification complete', 'ok'); await render(); } catch (err) { toast(errorText(err), 'err'); } }));
}

function importTradeModal() {
  openModal({ title: 'Import licensed trade CSV', submitLabel: 'Import records', wide: true, body: `<div class="callout warn">Only company-level shipment data from a licensed or owner-supplied dataset. National statistics must be recorded separately and are never company evidence. CSV needs a company/buyer column; matching CRM companies are required.</div><label class="field"><span class="lbl">Default market</span><select class="input" name="marketCode"><option value="">Use column</option>${KNOWN_COUNTRIES.map(([c,n]) => `<option value="${c}">${esc(n)}</option>`).join('')}</select></label><label class="field"><span class="lbl">CSV file</span><input class="input" type="file" name="file" accept=".csv,text/csv" required></label>`, onSubmit: async () => { const file = $('#modal-form input[type=file]').files[0]; if (!file) throw new Error('Choose a CSV'); const form = new FormData(); form.append('file', file); const market = $('#modal-form select').value; if (market) form.append('marketCode', market); const result = await api('/api/imports/csv', { method: 'POST', form }); openModal({ title: 'Trade import complete', hideSubmit: true, wide: true, body: `<div class="callout">Imported ${result.imported}; skipped ${result.skipped}.</div>${jsonBlock(result.errors?.slice(0,20) || [])}` }); await render(); return false; } });
}

async function renderLearning() {
  const d = await api('/api/learning');
  const outcomes = {}; for (const o of d.outcomes || []) outcomes[o.outcome] = (outcomes[o.outcome] || 0) + 1;
  const content = `<div class="grid c4"><div class="kpi"><div class="label">Recorded outcomes</div><div class="value">${(d.outcomes||[]).length}</div><div class="hint">Won, lost and other outcomes</div></div><div class="kpi"><div class="label">Won</div><div class="value">${outcomes.won || 0}</div><div class="hint">From CRM stage changes</div></div><div class="kpi"><div class="label">Lost</div><div class="value">${outcomes.lost || 0}</div><div class="hint">Reasons retained for learning</div></div><div class="kpi"><div class="label">Recommendations</div><div class="value">${(d.recommendations||[]).length}</div><div class="hint">Never auto-applied</div></div></div><div class="grid c2" style="margin-top:16px"><div class="panel"><div class="panel-head"><h2>Outcomes by country</h2></div><div class="table-wrap"><table><thead><tr><th>Country</th><th>Outcome</th><th class="num">Count</th><th class="num">Value</th></tr></thead><tbody>${(d.byCountry||[]).map((x) => `<tr><td>${esc(x.country_code || '—')}</td><td>${pill(x.outcome)}</td><td class="num">${x.count}</td><td class="num">${money(x.value)}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">No outcomes yet.</td></tr>'}</tbody></table></div></div><div class="panel"><div class="panel-head"><h2>Recommendations</h2></div><div class="panel-body"><div class="list">${(d.recommendations||[]).map((r) => `<div class="list-item"><div class="grow"><div class="title">${esc(r.title)}</div><div class="desc">${esc(r.detail)}</div></div>${pill(r.status)}</div>`).join('') || '<div class="empty">Not enough outcome data for recommendations. The system does not invent improvements.</div>'}</div><div class="callout" style="margin-top:12px">${esc(d.note)}</div></div></div></div>`;
  shell('Learning & Optimisation', content, 'Outcome-based recommendations, never automatic policy changes', has('learning.read') ? '<button class="btn sm" id="refresh-learning">Refresh analysis</button>' : '');
  $('#refresh-learning')?.addEventListener('click', async () => { const r = await api('/api/learning/refresh', { method: 'POST', body: {} }); toast(`${r.created.length} new recommendation(s)`, 'ok'); render(); });
}
