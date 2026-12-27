// PSArelay admin console — no framework, no build step. Every value from
// the server is inserted as text (never as HTML).
'use strict';

const app = document.getElementById('app');
let me = null;
// The release this page's code came from; the server sends its own with every
// API answer. Different = a deploy happened while this tab was open.
// Kaseya Billing's email-to-case address (src/sla/claim.ts KASEYA_BILLING_EMAIL).
const KASEYA_BILLING_EMAIL = 'billing.support@kaseya.com';
const LOADED_VERSION = (document.querySelector('meta[name="psarelay-version"]') || {}).content || '';
let reloadShown = false;
function checkVersion(res) {
  const v = res.headers.get('X-PSArelay-Version');
  if (!v || !LOADED_VERSION || v === LOADED_VERSION || reloadShown) return;
  reloadShown = true;
  document.body.append(h('div', { class: 'reload-bar', role: 'status' },
    `Version ${v} was deployed (this page is ${LOADED_VERSION}). `,
    h('button', { class: 'small primary', onclick: () => location.reload() }, 'Reload')));
}
let refreshTimer = null;

// ── tiny DOM helper ───────────────────────────────────────────────────────
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v; // CSSOM, so the strict CSP (no inline style attributes) allows it
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'checked' || k === 'disabled' || k === 'value') el[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}
/** replaceChildren that skips null / false like h() does (replaceChildren would print "null"). */
const fill = (el, ...kids) => el.replaceChildren(...kids.flat().filter((k) => k != null && k !== false));
const fmt = (n) => (n == null ? '—' : Number(n).toLocaleString());
function ago(iso) {
  if (!iso) return 'never';
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${(s / 3600).toFixed(1)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}
const when = (iso) => (iso ? new Date(iso).toLocaleString() : '—');
function duration(sec) {
  if (sec == null) return '—';
  const d = Math.floor(sec / 86400), hr = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${hr}h` : hr ? `${hr}h ${m}m` : `${m}m`;
}
function toast(msg) {
  const t = h('div', { class: 'toast', role: 'status' }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), 3200);
}

// ── API ───────────────────────────────────────────────────────────────────
async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: { 'X-PSArelay': '1', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  checkVersion(res);
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  if (res.status === 401 && path !== '/api/login' && path !== '/api/me/password') { me = null; render(); throw new Error(data.error || 'Signed out.'); }
  if (res.status === 403 && data.code === 'password_change_required') { me = { ...(me || {}), mustChangePassword: true }; render(); throw new Error(data.error); }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status}).`);
  return data;
}

// ── shell ─────────────────────────────────────────────────────────────────
const ROUTES = [
  { hash: '#/', label: 'Dashboard', view: dashboard, help: 'guides/console-pages#dashboard' },
  { hash: '#/calls', label: 'Calls', view: calls, help: 'guides/console-pages#calls' },
  { hash: '#/usage', label: 'Usage', view: usagePage, help: 'guides/console-pages#usage', admin: true },
  { hash: '#/actors', label: 'Actors', view: actors, help: 'guides/console-pages#actors' },
  { hash: '#/requests', label: 'Requests', view: requests, help: 'guides/console-pages#requests' },
  { hash: '#/bulk', label: 'Bulk jobs', view: bulk, help: 'guides/bulk-cleanup' },
  { hash: '#/connect', label: 'Connect', view: connect, help: 'guides/connect' },
  { hash: '#/setup', label: 'Setup', view: setup, help: 'guides/console-pages#setup' },
  { hash: '#/plan', label: 'Plan', view: planView, help: 'guides/console-pages#plan' },
  { hash: '#/notifications', label: 'Notifications', view: notifications, help: 'guides/console-pages#notifications' },
  { hash: '#/settings', label: 'Settings', view: settings, help: 'guides/console-pages#settings' },
  { hash: '#/access', label: 'Access', view: access, help: 'guides/console-pages#access', admin: true },
  { hash: '#/integrations', label: 'Integrations', view: integrations, help: 'guides/integration-api', admin: true },
  { hash: '#/users', label: 'Users', view: users, help: 'guides/console-pages#users', admin: true },
  { hash: '#/m365', label: 'Microsoft 365', view: m365, help: 'guides/console-pages#microsoft-365', admin: true },
  { hash: '#/sla', label: 'SLA credits', view: slaCredits, help: 'guides/sla-credits', admin: true },
  { hash: '#/changes', label: 'Service changes', view: serviceChanges, help: 'guides/service-changes', admin: true },
  { hash: '#/staff', label: 'Staff activity', view: staffActivity, help: 'guides/staff-activity', admin: true },
  { hash: '#/deletes', label: 'Deletes', view: deletesPage, help: 'guides/deletes', admin: true },
  { hash: '#/edits', label: 'Edits', view: editsPage, help: 'guides/edits', admin: true },
  { hash: '#/activity', label: 'Activity', view: activity, help: 'guides/console-pages#activity', admin: true },
  { hash: '#/account', label: 'Account', view: account, help: 'guides/console-pages#account' },
  { hash: '#/help', label: 'Help', view: helpPage },
];

function shell(active, content) {
  return h('div', null,
    h('header', { class: 'top' }, h('div', { class: 'top-inner' },
      h('div', { class: 'brand' }, h('img', { src: '/favicon.svg', alt: '' }), 'PSArelay'),
      h('nav', null, ROUTES.filter((r) => !r.admin || me.role === 'admin').map((r) =>
        h('a', { href: r.hash, class: r.hash === active ? 'active' : null }, r.label))),
      h('div', { class: 'who' },
        h('span', { class: 'name muted' }, me.username),
        h('span', { class: `badge ${me.role === 'admin' ? 'accent' : ''}` }, me.role === 'admin' ? 'Admin' : 'Read-only'),
        h('button', { class: 'small', onclick: logout }, 'Sign out')))),
    planStrip(),
    h('main', null, pageHelp(active), content));
}

// Free trial / read-only plan: a strip on every page with what's left and the way to a plan.
let planInfo = null;
function planStrip() {
  const p = planInfo;
  if (!p || (!p.trial && !p.readOnly)) return null;
  const ended = p.mode === 'expired';
  const msg = ended ? (p.trial ? 'Your free trial has ended. PSArelay is locked until you choose a plan; your setup is kept.' : p.detail)
    : p.trial ? `${p.detail} Tools that change Autotask are locked until you choose a plan.` : p.detail;
  return h('div', { class: `plan-strip ${ended ? 'bad' : 'warn'}` }, h('div', { class: 'top-inner' },
    h('span', null, msg),
    location.hash === '#/plan' ? null : h('button', { class: 'small primary', onclick: () => { location.hash = '#/plan'; } }, 'Choose a plan')));
}

/** "Help for this page": opens the part of the help that explains the page you are on. */
function pageHelp(active) {
  const to = (ROUTES.find((r) => r.hash === active) || {}).help;
  return to ? h('a', { class: 'page-help', href: `#/help/${to}` }, 'Help for this page') : null;
}

async function render() {
  clearInterval(refreshTimer);
  if (!me) return loginView();
  if (me.mustChangePassword) return changePasswordView(true);
  const route = ROUTES.find((r) => r.hash === (location.hash.startsWith('#/help/') ? '#/help' : location.hash || '#/')) || ROUTES[0];
  if (route.admin && me.role !== 'admin') { location.hash = '#/'; return; }
  const body = h('div', null, h('p', { class: 'muted' }, 'Loading…'));
  try { planInfo = await api('GET', '/api/plan'); } catch { planInfo = null; }
  app.replaceChildren(shell(route.hash, body));
  try { await route.view(body); } catch (e) { body.replaceChildren(h('div', { class: 'banner bad' }, e.message)); }
}

async function logout() {
  try { await api('POST', '/api/logout', {}); } catch { /* ignore */ }
  me = null;
  location.hash = '#/';
  render();
}

// ── sign in / password ────────────────────────────────────────────────────
function loginView() {
  const err = h('p', { class: 'error', role: 'alert' });
  const user = h('input', { type: 'text', id: 'u', autocomplete: 'username', required: true, autofocus: true });
  const pass = h('input', { type: 'password', id: 'p', autocomplete: 'current-password', required: true });
  const btn = h('button', { class: 'primary login-submit', type: 'submit' }, 'Sign in');
  // Show / hide the password (a button, so it is reachable by keyboard and announced).
  const peek = h('button', { type: 'button', class: 'login-peek', 'aria-label': 'Show password', 'aria-pressed': 'false', onclick: () => {
    const show = pass.type === 'password'; pass.type = show ? 'text' : 'password';
    peek.textContent = show ? 'Hide' : 'Show'; peek.setAttribute('aria-pressed', String(show)); peek.setAttribute('aria-label', show ? 'Hide password' : 'Show password'); pass.focus();
  } }, 'Show');
  const form = h('form', { class: 'login-card', 'aria-labelledby': 'login-title', onsubmit: async (e) => {
    e.preventDefault(); err.textContent = ''; btn.disabled = true; btn.textContent = 'Signing in…';
    try { me = (await api('POST', '/api/login', { username: user.value.trim(), password: pass.value })).user; render(); }
    catch (x) { err.textContent = x.message; pass.value = ''; pass.focus(); }
    finally { btn.disabled = false; btn.textContent = 'Sign in'; }
  } },
    h('h1', { id: 'login-title' }, 'Sign in'),
    h('div', { class: 'field' }, h('label', { for: 'u' }, 'Username'), user),
    h('div', { class: 'field' }, h('label', { for: 'p' }, 'Password'), h('div', { class: 'login-pass' }, pass, peek)),
    btn, err);
  app.replaceChildren(h('main', { class: 'login-wrap' }, h('div', { class: 'login' },
    h('div', { class: 'login-brand' }, h('img', { src: '/favicon.svg', alt: '' }), h('span', null, 'PSA', h('strong', null, 'relay'))),
    h('p', { class: 'login-tagline' }, 'Your Autotask, relayed to AI and automation — safely.'),
    form,
    h('p', { class: 'login-foot' }, h('a', { href: 'https://docs.psarelay.app', target: '_blank', rel: 'noopener noreferrer' }, 'Documentation'), ' · ', h('a', { href: 'https://github.com/GDSTechnology/psarelay', target: '_blank', rel: 'noopener noreferrer' }, 'Open source')))));
  user.focus();
}

function passwordForm(onDone, forced) {
  const err = h('p', { class: 'error', role: 'alert' });
  const cur = h('input', { type: 'password', id: 'cur', autocomplete: 'current-password', required: true });
  const nw = h('input', { type: 'password', id: 'new', autocomplete: 'new-password', required: true, minlength: 12 });
  const nw2 = h('input', { type: 'password', id: 'new2', autocomplete: 'new-password', required: true });
  const btn = h('button', { class: 'primary', type: 'submit' }, 'Change password');
  return h('form', { onsubmit: async (e) => {
    e.preventDefault(); err.textContent = '';
    if (nw.value !== nw2.value) { err.textContent = 'The new passwords do not match.'; return; }
    btn.disabled = true;
    try { me = (await api('POST', '/api/me/password', { currentPassword: cur.value, newPassword: nw.value })).user; onDone(); }
    catch (x) { err.textContent = x.message; }
    finally { btn.disabled = false; }
  } },
    h('div', { class: 'field' }, h('label', { for: 'cur' }, forced ? 'Temporary password' : 'Current password'), cur),
    h('div', { class: 'field' }, h('label', { for: 'new' }, 'New password'), nw, h('div', { class: 'muted' }, 'At least 12 characters. A passphrase works well.')),
    h('div', { class: 'field' }, h('label', { for: 'new2' }, 'Repeat new password'), nw2),
    h('div', { class: 'row' }, btn, forced ? h('button', { type: 'button', onclick: logout }, 'Sign out') : null), err);
}

function changePasswordView() {
  app.replaceChildren(h('div', { class: 'center' }, h('div', { class: 'panel card' },
    h('div', { class: 'brand' }, h('img', { src: '/favicon.svg', alt: '' }), 'Choose your password'),
    h('p', { class: 'muted' }, `Signed in as ${me.username}. Replace the temporary password before continuing.`),
    passwordForm(() => { toast('Password changed.'); render(); }, true))));
}

// ── dashboard ─────────────────────────────────────────────────────────────
function usageBar(pct) {
  const cls = pct == null ? '' : pct >= 75 ? 'bad' : pct >= 50 ? 'warn' : '';
  return h('div', { class: `bar ${cls}` }, h('span', { style: `width:${Math.min(100, pct || 0)}%` }));
}

/** Open Calls on a given tab (Reads by entity / Tool gaps). */
function openCalls(tab) { callsStartTab = tab; if (location.hash === '#/calls') render(); else location.hash = '#/calls'; }
let callsStartTab = null;

/**
 * THIS MCP's traffic, last 24 h: reads Autotask answered live (what to cache or
 * mirror next) and raw_request calls no tool covers (what to build next).
 */
function trafficCards(t) {
  if (!t) return null;
  const r = t.reads, g = t.gaps;
  const link = (tab, label) => h('button', { class: 'small', style: 'margin-top:10px', onclick: () => openCalls(tab) }, label);
  return [
    h('section', { class: 'panel' }, h('h2', null, 'Reads Autotask answered live (24 h)'),
      h('div', { class: 'stat' }, fmt(r.live), h('small', null, r.localPct == null ? '' : ` · ${r.localPct}% answered locally`)),
      r.top.length ? h('dl', { class: 'kv' }, r.top.flatMap((e) => [
        h('dt', { title: e.topCaller ? `Mostly from ${e.topCaller}` : '' }, e.entity),
        h('dd', null, `${fmt(e.live)} `, e.candidate ? h('span', { class: 'badge warn' }, 'mirror it') : (e.localPct ?? 0) > 0 ? h('span', { class: 'badge' }, `${e.localPct}% local`) : h('span', { class: 'badge warn' }, e.cached ? 'cache misses' : 'not cached'))]))
        : h('p', { class: 'muted' }, 'No live reads recorded yet.'),
      link('entities', 'Reads by entity →')),
    h('section', { class: 'panel' }, h('h2', null, 'Tool gaps: raw_request (24 h)'),
      h('div', { class: 'stat' }, fmt(g.uncoveredCalls), h('small', null, ` call(s) no tool covers · ${fmt(g.uncoveredShapes)} kind(s)`)),
      g.top.length ? h('dl', { class: 'kv' }, g.top.flatMap((x) => [
        h('dt', { class: 'mono', style: 'font-size:12px', title: x.caller ? `From ${x.caller}` : '' }, x.shape),
        h('dd', null, fmt(x.calls), x.errors ? [' ', h('span', { class: 'badge bad' }, `${fmt(x.errors)} failed`)] : null)]))
        : h('p', { class: 'muted' }, 'Every raw_request call has a tool that covers it.'),
      g.coveredCalls ? h('div', { class: 'muted', style: 'font-size:12.5px' }, `${fmt(g.coveredCalls)} more raw_request call(s) already have a tool — switch the caller.`) : null,
      link('gaps', 'Tool gaps →')),
  ];
}

async function dashboard(body) {
  const draw = async () => {
    const s = await api('GET', '/api/status');
    const at = s.api && s.api.autotask && !s.api.autotask.error ? s.api.autotask : null;
    const srv = s.api && s.api.server;
    const noApi = 'No Autotask API user is configured.';
    const banners = [];
    if (!s.tools.writesEnabled && !s.tools.planReadOnly) banners.push(h('div', { class: 'banner warn' }, 'Read-only mode: write tools are switched off for every agent.'));
    if (s.tools.disabledCategories.length) banners.push(h('div', { class: 'banner warn' }, `Disabled tool groups: ${s.tools.disabledCategories.join(', ')}.`));
    if (s.autotaskAuth) {
      const a = s.autotaskAuth;
      const retry = me.role === 'admin' ? h('button', { class: 'small', style: 'margin-left:10px', onclick: async (e) => {
        e.target.disabled = true;
        try { toast((await api('POST', '/api/actions/auth-retry', {})).message); await draw(); } catch (x) { toast(x.message); e.target.disabled = false; }
      } }, 'Retry now') : null;
      banners.push(a.held
        ? h('div', { class: 'banner bad' }, h('strong', null, 'Autotask calls are HELD: Autotask rejected the API login. '),
            `${a.failures} rejected logins since ${new Date(a.since).toLocaleString()}. The MCP sends no more test logins on its own, so the account can't be locked further. Fix the API user in Autotask (unlock it, or update the secret in the env file — a changed secret clears this by itself), then press Retry now.`, retry,
            h('div', { class: 'mono', style: 'margin-top:6px;font-size:12px' }, a.lastError))
        : a.blockedUntil
        ? h('div', { class: 'banner bad' }, h('strong', null, 'Autotask rejected the API credentials. '),
            `Autotask calls are paused until ${new Date(a.blockedUntil).toLocaleTimeString()} (failure ${a.failures} since ${new Date(a.since).toLocaleTimeString()}) so repeated failed logins don't lock the API user. Fix the user in Autotask (unlock it, or update the secret in the env file), then retry.`, retry,
            h('div', { class: 'mono', style: 'margin-top:6px;font-size:12px' }, a.lastError))
        : h('div', { class: 'banner warn' }, 'Autotask rejected the credentials earlier; the next Autotask call will test them again.', retry));
    }
    if (s.postgres.enabled && !s.postgres.ok) banners.push(h('div', { class: 'banner bad' }, `Postgres is unreachable: ${s.postgres.error || 'unknown error'}`));
    if (at && at.usedPct >= 75) banners.push(h('div', { class: 'banner bad' }, `Autotask API usage is at ${at.usedPct}% — Autotask is adding a 1 s delay to every call.`));
    else if (at && at.usedPct >= 50) banners.push(h('div', { class: 'banner warn' }, `Autotask API usage is at ${at.usedPct}% — Autotask is adding a 0.5 s delay to every call.`));

    const cards = h('div', { class: 'grid' },
      h('section', { class: 'panel' }, h('h2', null, 'Server'),
        h('div', { class: 'stat' }, s.version),
        h('dl', { class: 'kv' },
          h('dt', null, 'Up for'), h('dd', null, duration(s.uptimeSeconds)),
          h('dt', null, 'Started'), h('dd', null, when(s.startedAt)),
          h('dt', null, 'Node'), h('dd', null, s.node))),
      h('section', { class: 'panel' }, h('h2', null, 'Autotask API (whole tenant)'),
        at ? [h('div', { class: 'stat' }, `${at.usedPct ?? '—'}%`, h('small', null, ` of ${fmt(at.limit)} / h`)), usageBar(at.usedPct),
          h('div', { class: 'muted' }, `${fmt(at.used)} calls this hour · checked ${ago(s.api.autotaskCheckedAt)}`),
          s.outsideTraffic ? h('div', { class: 'muted', style: 'margin-top:6px;font-size:12.5px', title: 'The tenant total includes every integration with its own API user (Pax8, Datto RMM, IT Glue, …). Autotask’s API usage report says whose they are.' },
            `This MCP ${fmt(s.outsideTraffic.mcpCalls)} · other integrations ~${fmt(s.outsideTraffic.otherCalls)}${s.outsideTraffic.partial ? ' (MCP restarted < 1 h ago)' : ''}`) : null]
          : h('p', { class: 'muted' }, s.autotaskAuth ? 'Paused: Autotask rejected the credentials (see above).' : s.api && s.api.autotask && s.api.autotask.error ? `Unavailable: ${s.api.autotask.error}` : noApi)),
      h('section', { class: 'panel' }, h('h2', null, 'This MCP’s calls'),
        srv ? [h('div', { class: 'stat' }, fmt(srv.upstreamLastHour), h('small', null, ' last hour')),
          h('dl', { class: 'kv' },
            h('dt', null, 'Last 5 minutes'), h('dd', null, fmt(srv.upstreamLastFiveMinutes)),
            h('dt', null, 'Answered from cache'), h('dd', null, srv.savedPct == null ? '—' : `${srv.savedPct}%`),
            h('dt', null, 'Read cache'), h('dd', null, srv.cacheEnabled ? 'On' : 'Off'),
            h('dt', null, 'Rate-limited (429)'), h('dd', null, fmt(srv.rateLimited)))]
          : h('p', { class: 'muted' }, noApi)),
      trafficCards(s.mcpTraffic),
      h('section', { class: 'panel' }, h('h2', null, 'Tools'),
        h('div', { class: 'stat' }, fmt(s.tools.enabled), h('small', null, ` of ${fmt(s.tools.total)} enabled`)),
        h('dl', { class: 'kv' },
          h('dt', null, 'Write tools'), h('dd', null, s.tools.writesEnabled ? h('span', { class: 'badge ok' }, 'Allowed') : h('span', { class: 'badge warn' }, 'Off')),
          h('dt', null, 'Autotask credentials'), h('dd', null, s.secrets.autotaskCredentials ? h('span', { class: 'badge ok' }, 'Set') : h('span', { class: 'badge bad' }, 'Missing')),
          h('dt', null, 'Webhook secret'), h('dd', null, s.secrets.webhookSecret ? h('span', { class: 'badge ok' }, 'Set') : h('span', { class: 'badge' }, 'Not set')),
          h('dt', null, 'Postgres'), h('dd', null, !s.postgres.enabled ? 'Off' : s.postgres.ok ? h('span', { class: 'badge ok' }, `OK · ${s.postgres.latencyMs} ms`) : h('span', { class: 'badge bad' }, 'Down')))));

    const shadow = s.shadow.enabled
      ? h('section', { class: 'panel' },
          h('div', { class: 'row', style: 'justify-content:space-between' },
            h('h2', null, 'Postgres shadow'),
            h('div', { class: 'row' },
              h('span', { class: `badge ${s.shadow.syncEnabled ? 'ok' : 'warn'}` }, s.shadow.syncEnabled ? 'Sync on' : 'Sync paused'),
              h('span', { class: `badge ${s.shadow.serveReads ? 'ok' : ''}` }, s.shadow.serveReads ? 'Serving reads' : 'Not serving reads'),
              me.role === 'admin' ? h('button', { class: 'small', onclick: async (e) => {
                e.target.disabled = true;
                try { toast((await api('POST', '/api/actions/shadow-sync', {})).message); } catch (x) { toast(x.message); }
                setTimeout(() => { e.target.disabled = false; }, 5000);
              } }, 'Sync now') : null)),
          h('p', { class: 'muted' }, s.shadow.lastRun
            ? `Last run ${ago(s.shadow.lastRun.at)}: ${s.shadow.lastRun.skipped || `${s.shadow.lastRun.calls} Autotask call(s)`}. Max age ${s.shadow.maxAgeSeconds}s · pauses at ${s.shadow.pauseAtPct}% API usage · ${s.shadow.pendingRowRefreshes} row(s) queued for refresh.`
            : 'No sync run since this server started.'),
          h('div', { class: 'table-wrap' }, h('table', null,
            h('thead', null, h('tr', null, h('th', null, 'Entity'), h('th', { class: 'num' }, 'Rows'), h('th', null, 'State'), h('th', null, 'Last sync'), h('th', null, 'History from'), h('th', { class: 'num' }, 'API calls (total)'), h('th', null, 'Last error'))),
            h('tbody', null, s.shadow.entities.map((e) => h('tr', null,
              h('td', null, e.entity), h('td', { class: 'num' }, fmt(e.rows)),
              h('td', null, e.ready ? (e.ageSeconds != null && e.ageSeconds > s.shadow.maxAgeSeconds ? h('span', { class: 'badge warn' }, 'Stale') : h('span', { class: 'badge ok' }, 'Ready')) : h('span', { class: 'badge warn' }, 'Backfilling')),
              h('td', null, ago(e.lastSyncedAt)), h('td', null, e.windowFrom || 'all'),
              h('td', { class: 'num' }, fmt(e.apiCallsTotal)),
              h('td', { class: e.lastError ? '' : 'muted' }, e.lastError ? `${e.lastError} (${ago(e.lastErrorAt)})` : '—')))))))
      : h('section', { class: 'panel' }, h('h2', null, 'Postgres shadow'), h('p', { class: 'muted' }, 'Not running on this server (MCP_PG_SHADOW_ENABLED is off).'));

    const v = s.shadow.enabled ? s.shadow.verify : null;
    const verifyBtn = me.role === 'admin' && s.shadow.enabled ? h('button', { class: 'small', onclick: async (e) => {
      e.target.disabled = true;
      try { toast((await api('POST', '/api/actions/shadow-verify', {})).message); } catch (x) { toast(x.message); }
      setTimeout(() => { e.target.disabled = false; draw().catch(() => undefined); }, 45_000);
    } }, 'Check now') : null;
    const issues = v && v.entities ? v.entities.filter((x) => x.differs || x.missing || x.countOk === false || x.error) : [];
    const verifyPanel = s.shadow.enabled ? h('section', { class: 'panel' },
      h('div', { class: 'row', style: 'justify-content:space-between' },
        h('h2', null, 'Mirror check (does Postgres match Autotask?)'),
        h('div', { class: 'row' },
          v ? h('span', { class: `badge ${v.status === 'ok' ? 'ok' : v.status === 'skipped' ? '' : 'warn'}` }, v.status === 'ok' ? 'Matches Autotask' : v.status === 'skipped' ? 'Skipped' : 'Needs attention') : h('span', { class: 'badge' }, 'Not run yet'),
          verifyBtn)),
      v ? h('p', { class: 'muted' }, v.skipped || `Last run ${ago(v.at)} (${v.trigger}): ${v.entities.reduce((n, x) => n + x.sampled, 0)} random rows across ${v.entities.length} entities re-read from Autotask and compared field by field, plus row counts; ${v.calls} Autotask calls. ${v.entities.reduce((n, x) => n + x.changed + x.pending, 0)} recently edited row(s) were simply waiting for the next sync. Differences are repaired from Autotask.`)
        : h('p', { class: 'muted' }, 'Runs nightly (about 2 Autotask calls per entity), or press Check now.'),
      issues.length ? h('div', { class: 'table-wrap' }, h('table', null,
        h('thead', null, h('tr', null, h('th', null, 'Entity'), h('th', { class: 'num' }, 'Sampled'), h('th', { class: 'num' }, 'Differ'), h('th', { class: 'num' }, 'Missing'), h('th', null, 'Rows: mirror vs Autotask'), h('th', null, 'Examples'))),
        h('tbody', null, issues.map((x) => h('tr', null,
          h('td', null, h('strong', null, x.entity)), h('td', { class: 'num' }, fmt(x.sampled)),
          h('td', { class: 'num' }, x.differs ? h('span', { class: 'badge bad' }, fmt(x.differs)) : '0'),
          h('td', { class: 'num' }, x.missing ? h('span', { class: 'badge warn' }, fmt(x.missing)) : '0'),
          h('td', null, x.autotaskCount == null ? '—' : [`${fmt(x.mirrorCount)} vs ${fmt(x.autotaskCount)} `, x.countOk === false ? h('span', { class: 'badge warn' }, `Δ ${x.countDelta}`) : h('span', { class: 'badge ok' }, 'OK')]),
          h('td', { class: 'muted mono' }, x.error || x.examples.map((ex) => h('div', null, `#${ex.id} ${ex.status === 'missing' ? 'gone from Autotask' : ex.fields.join(', ')}`))))))))
        : null) : null;

    const top = srv && srv.topUpstream.length
      ? h('section', { class: 'panel' }, h('h2', null, 'Busiest Autotask calls since start'),
          h('p', { class: 'muted' }, `Since ${when(srv.since)} · ${fmt(srv.upstreamCalls)} upstream calls in total.`),
          h('div', { class: 'table-wrap' }, h('table', null,
            h('thead', null, h('tr', null, h('th', null, 'Call'), h('th', { class: 'num' }, 'Count'))),
            h('tbody', null, srv.topUpstream.map((t) => h('tr', null, h('td', { class: 'mono' }, t.call), h('td', { class: 'num' }, fmt(t.count))))))))
      : null;

    const audit = s.audit
      ? h('section', { class: 'panel' }, h('h2', null, 'Audit ledger (last 24 h)'),
          Object.keys(s.audit.last24h).length
            ? h('dl', { class: 'kv' }, Object.entries(s.audit.last24h).map(([k, v]) => [h('dt', null, k), h('dd', null, fmt(v))]))
            : h('p', { class: 'muted' }, 'No events recorded in the last 24 hours.'))
      : null;

    body.replaceChildren(h('div', { class: 'row', style: 'justify-content:space-between' }, h('h1', null, 'Dashboard'), h('span', { class: 'muted' }, `Updated ${new Date().toLocaleTimeString()} · refreshes every 30 s`)),
      ...[...banners, cards, shadow, verifyPanel, top, audit].filter(Boolean));
  };
  await draw();
  refreshTimer = setInterval(() => { if (document.visibilityState === 'visible') draw().catch(() => undefined); }, 30_000);
}

// ── calls (diagnostics) ───────────────────────────────────────────────────
const OUTCOME_LABEL = { ok: 'OK', error: 'Error', 'not-found': 'Not found', 'confirmation-required': 'Needs confirm', 'identification-required': 'Needs identity', 'idempotent-replay': 'Replayed', 'idempotency-refused': 'Key refused', 'permission-denied': 'Denied', running: 'Running' };
function outcomeBadge(o) {
  const cls = o === 'ok' || o === 'idempotent-replay' ? 'ok' : o === 'running' ? '' : o === 'error' || o === 'permission-denied' ? 'bad' : 'warn';
  return h('span', { class: `badge ${cls}` }, OUTCOME_LABEL[o] || o);
}
function statusBadge(s) {
  if (s == null) return h('span', { class: 'badge' }, '…');
  if (s === 0) return h('span', { class: 'badge bad' }, 'No answer');
  return h('span', { class: `badge ${s >= 500 || s === 429 ? 'bad' : s >= 400 ? 'warn' : 'ok'}` }, String(s));
}
const ms = (n) => (n == null ? '—' : n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${n} ms`);
const timeOf = (iso) => new Date(iso).toLocaleTimeString();
function callerCell(r) {
  return h('div', null,
    h('span', { class: `badge ${r.named ? 'accent' : ''}`, title: r.named ? 'Named by a "Caller names" rule (Settings)' : r.app ? APP_HOW[r.appHow] : null }, r.app || r.source || 'unknown'),
    r.user ? h('span', { class: 'muted' }, ` ${r.user}`) : null,
    r.ip || r.userAgent ? h('div', { class: 'muted mono' }, [r.ip, r.userAgent].filter(Boolean).join(' · ')) : null);
}

// How PSArelay knows an application's or a person's name.
const APP_HOW = {
  declared: 'The app says so on every call', rule: 'Named by you (Settings → Caller names)', token: 'Known by its access token',
  client: 'The name the app gave when it connected', guess: 'The app sent no name', key: 'Known by its integration key',
};
const REFUSED_WHY = {
  live_cap: 'its hourly limit of live Autotask calls was used up', hourly_cap: 'its hourly limit was used up', write_cap: 'its hourly limit of changes was used up',
  pressure: 'Autotask was under load', autotask_busy: 'Autotask asked PSArelay to slow down', autotask_error: 'Autotask answered with an error',
  mirror_only: 'the key may not read Autotask live, and the mirror had no answer', not_allowed: 'the key is not allowed to do this', bad_request: 'the request was not valid',
  unavailable: 'PSArelay could not serve it at that moment', internal: 'PSArelay had an internal error',
};
const PERSON_HOW = {
  verified: ['Signed in', 'ok', 'Signed in, or used an access token issued to them'],
  vouched: ['Named by a trusted app', '', 'An app whose access token is trusted to name people'],
  said: ['Not verified', 'warn', 'The app gave this name; PSArelay could not check it'],
};

// ── usage: which applications and people use PSArelay ─────────────────────
async function usagePage(body) {
  const state = { days: 7, open: new Set() };
  const how = (k) => h('span', { class: `badge ${PERSON_HOW[k][1]}`, title: PERSON_HOW[k][2] }, PERSON_HOW[k][0]);
  const tool = (t) => t.replace(/^autotask_/, '');
  const errs = (n) => (n ? h('span', { class: 'badge bad' }, fmt(n)) : '0');
  const failed = (a) => { const r = a.refused; return [errs(a.errors),
    r && r.waits ? h('div', { class: 'muted', style: 'white-space:nowrap', title: 'Asked to come back later (a limit, or Autotask was busy)' }, `${fmt(r.waits)} told to wait`) : null,
    r && r.unexplained ? h('div', { class: 'muted', style: 'white-space:nowrap', title: 'Refused before PSArelay recorded why' }, `${fmt(r.unexplained)} older`) : null]; };
  const pct = (t) => { const n = t.live + t.local; return n ? `${Math.round((t.local / n) * 100)}%` : '—'; };

  /** Name an app that sent no name: a "Caller names" rule for its address (or its client name). */
  async function nameApp(a) {
    const pattern = a.addresses[0] || a.clients[0];
    const name = (prompt(`What is the app at ${pattern}${a.clients[0] ? ` (${a.clients[0]})` : ''}? The name applies to its past and future calls.`) || '').trim();
    if (!name) return;
    if (/[=\n]/.test(name)) { toast('The name can’t contain "=".'); return; }
    try {
      const list = (await api('GET', '/api/settings')).settings.find((x) => x.key === 'callers.labels');
      await api('PUT', '/api/settings/callers.labels', { value: [...((list && list.value) || []), `${pattern}=${name}`] });
      toast('Saved.');
      await draw();
    } catch (e) { toast(e.message); }
  }

  const whoCell = (a) => {
    const out = a.people.slice(0, 4).map((p) => h('div', null, p.name, ' ', how(p.how), a.people.length > 1 || a.unnamedCalls ? h('span', { class: 'muted' }, ` ${fmt(p.calls)}`) : null));
    if (a.people.length > 4) out.push(h('div', { class: 'muted' }, `and ${a.people.length - 4} more`));
    if (a.unnamedCalls) out.push(h('div', { class: 'muted' }, a.people.length ? `Nobody named on ${fmt(a.unnamedCalls)} call(s)` : 'Nobody named'));
    for (const p of a.possible) out.push(h('div', { class: 'muted', title: 'A lead, not a fact' }, `Possibly ${p.name}: ${p.why}`));
    return out;
  };

  const details = (a) => h('div', null,
    a.topTools.length ? h('div', null, h('strong', null, 'Most used: '), a.topTools.map((t) => `${tool(t.tool)} (${fmt(t.calls)})`).join(', ')) : null,
    a.people.length > 4 ? h('div', null, h('strong', null, 'People: '), a.people.map((p) => `${p.name} (${fmt(p.calls)})`).join(', ')) : null,
    a.addresses.length ? h('div', null, h('strong', null, 'From: '), h('span', { class: 'mono' }, a.addresses.join(', '))) : null,
    a.clients.length ? h('div', null, h('strong', null, 'Client: '), h('span', { class: 'mono' }, a.clients.join(', '))) : null,
    a.refused ? a.refused.reasons.map((r) => h('div', null, h('strong', null, r.wait ? 'Told to wait: ' : 'Failed: '), `${fmt(r.count)}, ${REFUSED_WHY[r.reason] || r.reason}`, r.entities.length ? ` (${r.entities.join(', ')})` : '')) : null,
    a.refused && a.refused.unexplained ? h('div', null, `${fmt(a.refused.unexplained)} more were refused before PSArelay recorded why.`) : null,
    a.kind === 'integration' ? h('div', null, 'Uses the integration API. Its limits and recent changes are on the ', h('a', { href: '#/integrations' }, 'Integrations'), ' page.') : null);

  async function draw() {
    const r = await api('GET', `/api/usage?days=${state.days}`);
    const days = h('select', { 'aria-label': 'Period', style: 'width:auto', onchange: (e) => { state.days = Number(e.target.value); void draw().catch((x) => toast(x.message)); } },
      [1, 7, 30, 90].map((d) => h('option', { value: d, selected: d === state.days ? true : null }, d === 1 ? 'Last 24 hours' : `Last ${d} days`)));
    const short = r.recordingSince && Date.now() - Date.parse(r.recordingSince) < state.days * 864e5;

    const appRows = r.apps.flatMap((a) => {
      const id = `${a.kind}|${a.app}`;
      const detail = h('tr', { hidden: !state.open.has(id) }, h('td', { colspan: '8' }, details(a)));
      const btn = h('button', { class: 'small', type: 'button', 'aria-expanded': String(state.open.has(id)), onclick: () => {
        detail.hidden = !detail.hidden; if (detail.hidden) state.open.delete(id); else state.open.add(id);
        btn.textContent = detail.hidden ? 'Details' : 'Hide'; btn.setAttribute('aria-expanded', String(!detail.hidden));
      } }, state.open.has(id) ? 'Hide' : 'Details');
      return [h('tr', null,
        h('td', null, h('strong', null, a.app), h('div', { class: 'muted', style: 'font-size:12px' }, APP_HOW[a.how])),
        h('td', null, whoCell(a)),
        h('td', { class: 'num' }, fmt(a.calls)), h('td', { class: 'num' }, fmt(a.changes)), h('td', { class: 'num' }, failed(a)),
        h('td', { class: 'num' }, fmt(a.live), a.live + a.local ? h('div', { class: 'muted' }, `${pct(a)} local`) : null),
        h('td', null, ago(a.lastAt)),
        h('td', null, h('div', { class: 'row', style: 'gap:6px;flex-wrap:nowrap' }, btn, a.how === 'guess' && (a.addresses[0] || a.clients[0]) ? h('button', { class: 'small primary', type: 'button', style: 'white-space:nowrap', onclick: () => nameApp(a) }, 'Name it') : null))), detail];
    });

    fill(body,
      h('h1', null, 'Usage'),
      h('p', { class: 'muted' }, 'Which applications use PSArelay, and who is behind them. What was asked and answered is never recorded.'),
      h('div', { class: 'row', style: 'justify-content:space-between;margin-bottom:14px;gap:8px' }, days, h('a', { class: 'button-link', href: `/api/usage/export?days=${state.days}`, download: '' }, 'Export CSV')),
      short ? h('div', { class: 'banner' }, `AI clients and automations have been recorded since ${when(r.recordingSince)}, so this period is not complete yet.`) : null,
      h('div', { class: 'grid' },
        h('section', { class: 'panel' }, h('h2', null, 'Applications'), h('div', { class: 'stat' }, fmt(r.apps.length))),
        h('section', { class: 'panel' }, h('h2', null, 'People'), h('div', { class: 'stat' }, fmt(r.people.length))),
        h('section', { class: 'panel' }, h('h2', null, 'Calls'), h('div', { class: 'stat' }, fmt(r.totals.calls), h('small', null, r.totals.calls ? ` ${Math.round((r.unnamedCalls / r.totals.calls) * 100)}% with nobody named` : ''))),
        h('section', { class: 'panel' }, h('h2', null, 'Autotask calls'), h('div', { class: 'stat' }, fmt(r.totals.live), r.totals.live + r.totals.local ? h('small', null, ` ${pct(r.totals)} answered locally`) : null))),
      h('section', { class: 'panel' }, h('h2', null, 'Applications'),
        r.apps.length ? h('div', { class: 'table-wrap' }, h('table', null,
          h('thead', null, h('tr', null, h('th', null, 'Application'), h('th', null, 'Who'), h('th', { class: 'num' }, 'Calls'), h('th', { class: 'num', title: 'Changes made in Autotask' }, 'Changes'), h('th', { class: 'num', title: 'Failed or not allowed. Requests told to wait are shown apart.' }, 'Failed'), h('th', { class: 'num' }, 'Autotask calls'), h('th', null, 'Last used'), h('th', null, ''))),
          h('tbody', null, appRows))) : h('p', { class: 'muted' }, 'Nothing used PSArelay in this period.')),
      h('section', { class: 'panel' }, h('h2', null, 'People'),
        r.people.length ? h('div', { class: 'table-wrap' }, h('table', null,
          h('thead', null, h('tr', null, h('th', null, 'Person'), h('th', null, 'Through'), h('th', { class: 'num' }, 'Calls'), h('th', { class: 'num' }, 'Changes'), h('th', null, 'Most used'), h('th', null, 'Last used'))),
          h('tbody', null, r.people.map((p) => h('tr', null,
            h('td', null, h('strong', null, p.name), ' ', how(p.how), p.email && p.email !== p.name ? h('div', { class: 'muted', style: 'font-size:12px' }, p.email) : null),
            h('td', null, p.apps.map((x) => h('div', null, x.app, p.apps.length > 1 ? h('span', { class: 'muted' }, ` ${fmt(x.calls)}`) : null))),
            h('td', { class: 'num' }, fmt(p.calls), p.unverifiedCalls && p.how !== 'said' ? h('div', { class: 'muted', title: PERSON_HOW.said[2] }, `${fmt(p.unverifiedCalls)} not verified`) : null), h('td', { class: 'num' }, fmt(p.changes)),
            h('td', { class: 'muted' }, p.topTools.slice(0, 3).map((t) => h('div', null, tool(t.tool)))),
            h('td', null, ago(p.lastAt))))))) : h('p', { class: 'muted' }, 'No call named a person in this period. People are named when they sign in from their AI client, or use an access token issued to them (Access page).')));
  }
  try { await draw(); } catch (e) { fill(body, h('h1', null, 'Usage'), h('p', { class: 'error' }, e.message)); }
}

async function calls(body) {
  const state = { tab: callsStartTab || 'tools', errors: false, tool: '', source: '', auto: true, open: new Set(), hours: 24 };
  callsStartTab = null;
  const content = h('div');
  const errBox = h('input', { type: 'checkbox', onchange: (e) => { state.errors = e.target.checked; draw(); } });
  const toolBox = h('input', { type: 'text', placeholder: 'Filter by tool or path…', style: 'max-width:260px', oninput: (e) => { state.tool = e.target.value.trim(); clearTimeout(toolBox._t); toolBox._t = setTimeout(draw, 300); } });
  const sourceSel = h('select', { style: 'max-width:180px', onchange: (e) => { state.source = e.target.value; draw(); } }, h('option', { value: '' }, 'All callers'));
  const autoBox = h('input', { type: 'checkbox', checked: true, onchange: (e) => { state.auto = e.target.checked; } });
  const tabBtn = (id, label) => h('button', { class: `small ${state.tab === id ? 'primary' : ''}`, onclick: () => { state.tab = id; draw(); } }, label);

  const qs = () => {
    const p = new URLSearchParams({ limit: '150' });
    if (state.errors) p.set('errors', '1');
    if (state.tool) p.set('tool', state.tool);
    if (state.source && state.tab === 'tools') p.set('source', state.source);
    return p.toString();
  };

  async function apiCallsOf(id, cell) {
    cell.replaceChildren(h('span', { class: 'muted' }, 'Loading…'));
    const r = await api('GET', `/api/calls/api?toolCallId=${id}&limit=200`);
    cell.replaceChildren(r.calls.length
      ? h('table', null, h('tbody', null, r.calls.map((c) => h('tr', null,
          h('td', { class: 'muted' }, timeOf(c.at)), h('td', { class: 'mono' }, `${c.method} ${c.path}`), h('td', null, statusBadge(c.status)), h('td', { class: 'num' }, ms(c.durationMs)),
          h('td', { class: 'muted' }, c.error || '')))))
      : h('span', { class: 'muted' }, 'No Autotask calls: answered from the cache or the Postgres shadow, or the tool made none.'));
  }

  async function draw() {
    const [sum, list] = await Promise.all([
      api('GET', '/api/calls/summary?minutes=60'),
      state.tab === 'gaps' ? api('GET', `/api/calls/gaps?hours=${state.hours}`).then((r) => ({ ...r, calls: r.raw.filter((x) => !state.tool || x.shape.toLowerCase().includes(state.tool.toLowerCase())) }))
      : state.tab === 'entities' ? api('GET', `/api/calls/entities?hours=${state.hours}`).then((r) => ({ ...r, calls: r.entities.filter((e) => !state.tool || e.entity.toLowerCase().includes(state.tool.toLowerCase())) }))
      : state.tab === 'logs' ? api('GET', '/api/logs?limit=300').then((r) => ({ calls: r.logs.filter((l) => (!state.errors || l.level === 'error') && (!state.tool || (l.message + (l.meta || '')).toLowerCase().includes(state.tool.toLowerCase()))) }))
        : api('GET', `/api/calls/${state.tab === 'tools' ? 'tools' : 'api'}?${qs()}`),
    ]);
    const sources = [...new Set(sum.callers.map((c) => c.source))].sort();
    if (sourceSel.options.length - 1 !== sources.length) {
      sourceSel.replaceChildren(h('option', { value: '' }, 'All callers'), ...sources.map((s) => h('option', { value: s }, s)));
      sourceSel.value = state.source;
    }

    const callers = h('section', { class: 'panel' },
      h('h2', null, 'Who is calling (last hour)'),
      sum.callers.length || sum.background.length
        ? h('div', { class: 'table-wrap' }, h('table', null,
            h('thead', null, h('tr', null, h('th', null, 'Caller'), h('th', { class: 'num' }, 'Tool calls'), h('th', { class: 'num' }, 'Errors'), h('th', { class: 'num', title: 'Searches that found nothing — not failures' }, 'Not found'), h('th', { class: 'num' }, 'Autotask calls'), h('th', null, 'Last seen'))),
            h('tbody', null,
              sum.callers.map((c) => h('tr', null, h('td', null, callerCell(c)), h('td', { class: 'num' }, fmt(c.calls)),
                h('td', { class: 'num' }, c.errors ? h('span', { class: 'badge bad' }, fmt(c.errors)) : '0'), h('td', { class: 'num' }, c.notFound ? h('span', { class: 'badge warn' }, fmt(c.notFound)) : '0'), h('td', { class: 'num' }, fmt(c.apiCalls)),
                h('td', null, `${ago(c.lastAt)} · `, h('span', { class: 'mono' }, c.lastTool)))),
              sum.background.map((b) => h('tr', null, h('td', null, h('span', { class: 'badge accent' }, 'background'), ' ', b.job), h('td', { class: 'num muted' }, '—'),
                h('td', { class: 'num' }, b.errors ? h('span', { class: 'badge bad' }, fmt(b.errors)) : '0'), h('td', { class: 'num muted' }, '—'), h('td', { class: 'num' }, fmt(b.apiCalls)), h('td', null, ago(b.lastAt)))))))
        : h('p', { class: 'muted' }, 'No calls in the last hour.'));

    let table;
    if (state.tab === 'gaps') {
      const o = list.outside;
      table = h('div', null,
        h('h3', null, 'raw_request use (the escape hatch)'),
        list.calls.length ? h('table', null,
          h('thead', null, h('tr', null, h('th', null, 'Request'), h('th', { class: 'num' }, 'Calls'), h('th', { class: 'num' }, 'Failed'), h('th', null, 'Existing tool'), h('th', null, 'Who'), h('th', null, 'Last'))),
          h('tbody', null, list.calls.map((r) => h('tr', null,
            h('td', { class: 'mono' }, r.shape, r.lastError ? h('div', { class: 'error', style: 'margin:2px 0 0;font-size:12px' }, r.lastError) : null),
            h('td', { class: 'num' }, fmt(r.calls)), h('td', { class: 'num' }, r.errors ? h('span', { class: 'badge bad' }, fmt(r.errors)) : '0'),
            h('td', null, r.coveredBy ? [h('span', { class: 'badge ok' }, 'Covered'), ' ', h('span', { class: 'mono' }, r.coveredBy.replace(/^autotask_/, '')), h('div', { class: 'muted', style: 'font-size:12px' }, 'switch the caller to this tool')] : h('span', { class: 'badge warn' }, 'No tool covers this — build one')),
            h('td', { class: 'muted' }, r.callers.map((c) => h('div', { class: 'mono' }, `${c.caller} × ${fmt(c.count)}`))),
            h('td', { class: 'muted' }, ago(r.lastAt))))))
          : h('p', { class: 'muted' }, 'No raw_request calls in this period.'),
        h('h3', null, 'Fallbacks: a tool failed, then the same caller used raw_request'),
        list.fallbacks.length ? h('table', null,
          h('thead', null, h('tr', null, h('th', null, 'Tool that failed'), h('th', null, 'Then raw_request'), h('th', { class: 'num' }, 'Times'), h('th', null, 'Tool error'), h('th', null, 'Last'))),
          h('tbody', null, list.fallbacks.map((f) => h('tr', null,
            h('td', { class: 'mono' }, f.failedTool.replace(/^autotask_/, '')), h('td', { class: 'mono' }, f.thenRaw), h('td', { class: 'num' }, fmt(f.count)),
            h('td', { class: 'muted' }, f.lastError || '—'), h('td', { class: 'muted' }, ago(f.lastAt))))))
          : h('p', { class: 'muted' }, 'None in this period.'),
        o ? h('p', { class: 'muted', style: 'font-size:12.5px;margin-top:14px' }, `For reference, not part of this MCP: other integrations made ~${fmt(o.otherCalls)} of the tenant's ${fmt(o.tenantCalls)} Autotask calls this hour (24 h average ~${fmt(o.otherAvg24h)}). They use their own API users; Autotask's API usage report lists them.`) : null);
    } else if (state.tab === 'entities') {
      const keep = (e) => {
        const out = [];
        if (e.mirrored) out.push(h('span', { class: `badge ${e.servedFromShadow ? 'ok' : ''}` }, e.servedFromShadow ? 'Mirrored · serving' : 'Mirrored · not serving'));
        out.push(h('span', { class: 'badge' }, e.cacheTtlSeconds ? `Cache ${e.cacheTtlSeconds >= 120 ? `${Math.round(e.cacheTtlSeconds / 60)} min` : `${e.cacheTtlSeconds} s`}` : 'Not cached'));
        if (e.candidate) out.push(h('span', { class: 'badge warn' }, 'Candidate to mirror'));
        return h('div', { class: 'row', style: 'gap:4px' }, out);
      };
      table = h('table', null,
        h('thead', null, h('tr', null, h('th', null, 'Entity'), h('th', { class: 'num' }, 'Autotask reads'), h('th', { class: 'num' }, 'From cache'), h('th', { class: 'num' }, 'From shadow'), h('th', { class: 'num' }, 'Writes'), h('th', null, 'Answered locally'), h('th', null, 'Kept locally'), h('th', null, 'Who causes the Autotask reads'))),
        h('tbody', null, list.calls.map((e) => h('tr', null,
          h('td', null, h('strong', null, e.entity)),
          h('td', { class: 'num' }, fmt(e.upstream)), h('td', { class: 'num' }, fmt(e.cache)), h('td', { class: 'num' }, fmt(e.shadow)), h('td', { class: 'num muted' }, fmt(e.writes)),
          h('td', { style: 'min-width:110px' }, e.localPct == null ? '—' : [`${e.localPct}%`, h('div', { class: `bar ${e.localPct < 25 ? 'bad' : e.localPct < 60 ? 'warn' : ''}` }, h('span', { style: `width:${e.localPct}%` }))]),
          h('td', null, keep(e)),
          h('td', { class: 'muted' }, e.topCallers.map((c) => h('div', { class: 'mono' }, `${c.caller.replace(/^autotask_/, '')} × ${fmt(c.count)}`)))))));
    } else if (state.tab === 'logs') {
      table = h('table', null,
        h('thead', null, h('tr', null, h('th', null, 'Time'), h('th', null, 'Level'), h('th', null, 'Message'))),
        h('tbody', null, list.calls.map((l) => h('tr', null,
          h('td', { class: 'muted', style: 'white-space:nowrap' }, `${new Date(l.at).toLocaleDateString()} ${timeOf(l.at)}`),
          h('td', null, h('span', { class: `badge ${l.level === 'error' ? 'bad' : 'warn'}` }, l.level)),
          h('td', null, l.message, l.meta ? h('div', { class: 'mono muted', style: 'word-break:break-all' }, l.meta) : null)))));
    } else if (state.tab === 'tools') {
      const rows = [];
      for (const c of list.calls) {
        const detail = h('td', { colspan: '6' });
        const detailRow = h('tr', { hidden: !state.open.has(c.id) }, detail);
        if (state.open.has(c.id)) apiCallsOf(c.id, detail).catch((e) => detail.replaceChildren(e.message));
        rows.push(h('tr', { style: 'cursor:pointer', title: 'Show the Autotask calls this tool call made', onclick: () => {
          detailRow.hidden = !detailRow.hidden;
          if (detailRow.hidden) state.open.delete(c.id); else { state.open.add(c.id); apiCallsOf(c.id, detail).catch((e) => detail.replaceChildren(e.message)); }
        } },
          h('td', { class: 'muted' }, timeOf(c.at)),
          h('td', null, h('span', { class: 'mono' }, c.tool.replace(/^autotask_/, '')), c.error ? h('div', { class: 'error', style: 'margin:2px 0 0;font-size:12.5px' }, c.error) : null),
          h('td', null, callerCell(c)),
          h('td', null, outcomeBadge(c.outcome)),
          h('td', { class: 'num' }, ms(c.durationMs)),
          h('td', { class: 'num' }, `${c.apiCalls} API`, c.cacheHits ? h('div', { class: 'muted' }, `${c.cacheHits} cached`) : null, c.shadowReads ? h('div', { class: 'muted' }, `${c.shadowReads} shadow`) : null)));
        rows.push(detailRow);
      }
      table = h('table', null,
        h('thead', null, h('tr', null, h('th', null, 'Time'), h('th', null, 'Tool'), h('th', null, 'Caller'), h('th', null, 'Result'), h('th', { class: 'num' }, 'Took'), h('th', { class: 'num' }, 'Autotask'))),
        h('tbody', null, rows));
    } else {
      table = h('table', null,
        h('thead', null, h('tr', null, h('th', null, 'Time'), h('th', null, 'Request'), h('th', null, 'Status'), h('th', { class: 'num' }, 'Took'), h('th', null, 'Caused by'))),
        h('tbody', null, list.calls.map((c) => h('tr', null,
          h('td', { class: 'muted' }, timeOf(c.at)),
          h('td', null, h('span', { class: 'mono' }, `${c.method} ${c.path}`), c.error ? h('div', { class: 'error', style: 'margin:2px 0 0;font-size:12.5px' }, c.error) : null),
          h('td', null, statusBadge(c.status)),
          h('td', { class: 'num' }, ms(c.durationMs)),
          h('td', null, c.tool ? h('span', { class: 'mono' }, c.tool.replace(/^autotask_/, '')) : h('span', { class: 'badge accent' }, c.job || 'background'))))));
    }

    content.replaceChildren(callers,
      h('section', { class: 'panel' },
        h('div', { class: 'row', style: 'justify-content:space-between;margin-bottom:10px' },
          h('div', { class: 'row' }, tabBtn('tools', 'Tool calls'), tabBtn('api', 'Autotask API calls'), tabBtn('entities', 'Reads by entity'), tabBtn('gaps', 'Tool gaps'), tabBtn('logs', 'Server log'),
            state.tab === 'entities' || state.tab === 'gaps' ? h('select', { style: 'max-width:150px', 'aria-label': 'Period', onchange: (e) => { state.hours = Number(e.target.value); draw(); } }, [1, 6, 24, 168].map((n) => { const o = h('option', { value: String(n) }, n === 168 ? 'Last 7 days' : `Last ${n} h`); o.selected = n === state.hours; return o; })) : null),
          h('div', { class: 'row' }, toolBox, state.tab === 'tools' ? sourceSel : null,
            h('label', { style: 'font-weight:500;display:flex;gap:6px;align-items:center;margin:0' }, errBox, 'Errors only'))),
        list.calls.length || state.tab === 'gaps' ? h('div', { class: 'table-wrap' }, table) : h('p', { class: 'muted' }, state.tab === 'logs' ? 'No warnings or errors since the server started.' : state.tab === 'entities' ? 'No Autotask reads recorded in this period yet.' : 'Nothing matches.'),
        h('p', { class: 'muted', style: 'margin:10px 0 0' }, state.tab === 'gaps'
          ? '"Covered": an existing tool does the same thing (matched by name), so point that caller at it to get the cache, the shadow and the safety checks. "No tool covers this": a tool to build. Fallbacks show which tool is missing something.'
          : state.tab === 'entities'
          ? `Where each read was answered: Autotask, the short-lived read cache, or the Postgres shadow. "Candidate to mirror": ${list.candidateRule}. Counts are kept for 7 days, across restarts.`
          : state.tab === 'logs'
          ? 'Warnings and errors the server logged since it started (last 500). Credential-like fields are redacted.'
          : state.tab === 'tools'
          ? 'Newest first; click a row to see the Autotask calls it made. Arguments are never recorded.'
          : 'Newest first. Calls answered from the read cache or the Postgres shadow never reach Autotask, so they are not listed here.')));
  }

  const dl = (label, q) => h('a', { class: 'button-link', href: `/api/export?${q}`, download: '' }, label);
  const exportPanel = h('section', { class: 'panel' },
    h('h2', null, 'Export for testing and issue tracking'),
    h('p', { class: 'muted' }, 'Downloads what is in memory right now (direct calls: from the database). Never includes credentials, tool arguments or response bodies.'),
    h('div', { class: 'row' },
      dl('Diagnostics bundle (JSON)', 'kind=bundle'),
      dl('Tool calls (CSV)', 'kind=tools&format=csv'),
      dl('Autotask calls (CSV)', 'kind=api&format=csv'),
      dl('Reads by entity (CSV)', 'kind=entities&format=csv'),
      dl('Tool gaps (CSV)', 'kind=gaps&format=csv'),
      dl('Direct Autotask calls, 30 days (CSV)', 'kind=direct&format=csv'),
      dl('Server log (CSV)', 'kind=logs&format=csv')),
    h('p', { class: 'muted', style: 'margin:8px 0 0' }, 'The bundle holds the dashboard status, settings, callers for the last 24 h, every logged tool and Autotask call, the server log' + (me.role === 'admin' ? ', and the console activity log.' : '.')));
  body.replaceChildren(
    h('div', { class: 'row', style: 'justify-content:space-between' }, h('h1', null, 'Calls'),
      h('label', { style: 'font-weight:500;display:flex;gap:6px;align-items:center' }, autoBox, 'Refresh every 10 s')),
    h('p', { class: 'muted' }, 'Recent tool calls from n8n, ChatGPT and other clients, and every request this MCP sent to Autotask. Kept in memory: the last 500 tool calls and 2,000 Autotask calls since the server started.'),
    content, exportPanel);
  await draw();
  refreshTimer = setInterval(() => { if (state.auto && document.visibilityState === 'visible') draw().catch(() => undefined); }, 10_000);
}

// ── actors (MCP-001: who is a person, who is automation) ─────────────────────
const ACTOR_TYPE_LABEL = { human: 'Person', service_account: 'Service account', integration: 'Integration', system: 'System', unknown: 'Unknown' };
const SOURCE_LABEL = { registry: 'set in registry', 'system-resource': 'Autotask system account', 'mcp-api-user': 'this MCP (n8n / Nexus / ChatGPT writes)', 'license-api-user': 'API User license', 'name-suggests-automation': 'name looks like automation — confirm', 'licensed-user': 'licensed user', 'not-found': 'no resource record', 'no-actor': 'no actor' };
async function actors(body) {
  const isAdmin = me.role === 'admin';
  const state = { type: '', q: '', inactive: false };
  const content = h('div');
  const getSetting = async (key) => ((await api('GET', '/api/settings')).settings.find((s) => s.key === key) || {}).value || [];
  async function saveLines(key, mutate) {
    const lines = await getSetting(key);
    const next = mutate(lines.slice());
    await api('PUT', `/api/settings/${key}`, { value: next });
  }
  async function setType(id, type, label) {
    await saveLines('actors.registry', (lines) => {
      const rest = lines.filter((l) => l.split('=')[0].trim() !== String(id));
      if (type) rest.push(`${id}=${type}${label ? ':' + label : ''}`);
      return rest;
    });
  }
  async function setReference(id, on, label) {
    await saveLines('actors.reference', (lines) => {
      const rest = lines.filter((l) => l.split('=')[0].trim() !== String(id));
      if (on) rest.push(`${id}${label ? '=' + label : ''}`);
      return rest;
    });
  }
  async function draw() {
    const r = await api('GET', `/api/actors${state.inactive ? '?inactive=1' : ''}`);
    const list = r.actors.filter((a) => (!state.type || a.actorType === state.type) && (!state.q || `${a.displayName || ''} ${a.resourceId}`.toLowerCase().includes(state.q.toLowerCase())));
    const typeBadge = (t) => h('span', { class: `badge ${t === 'human' ? 'ok' : t === 'unknown' ? 'warn' : ''}` }, ACTOR_TYPE_LABEL[t] || t);
    content.replaceChildren(
      h('div', { class: 'row', style: 'margin-bottom:10px' },
        ...Object.entries(r.counts).map(([k, v]) => h('span', { class: 'badge' }, `${ACTOR_TYPE_LABEL[k] || k}: ${v}`)),
        h('span', { class: 'badge accent' }, `★ reference: ${r.referenceCount}`)),
      h('div', { class: 'table-wrap' }, h('table', null,
        h('thead', null, h('tr', null, h('th', null, 'Resource'), h('th', { class: 'num' }, 'ID'), h('th', null, 'Type'), h('th', null, 'Why'), h('th', null, 'Reference'), isAdmin ? h('th', null, 'Set type') : null)),
        h('tbody', null, list.map((a) => {
          const sel = isAdmin ? h('select', { 'aria-label': `Type of ${a.displayName || a.resourceId}`, onchange: async (e) => {
            try { await setType(a.resourceId, e.target.value, a.displayName); toast('Saved.'); await draw(); } catch (x) { toast(x.message); }
          } }, h('option', { value: '' }, '(automatic)'), ...['human', 'service_account', 'integration', 'system', 'unknown'].map((t) => h('option', { value: t }, ACTOR_TYPE_LABEL[t]))) : null;
          if (sel) sel.value = a.classificationSource === 'registry' && !a.reference ? a.actorType : '';
          return h('tr', null,
            h('td', null, h('strong', null, a.displayName || '—'), a.isActive === false ? h('span', { class: 'muted' }, ' (inactive)') : null),
            h('td', { class: 'num mono' }, String(a.resourceId)),
            h('td', null, typeBadge(a.actorType)),
            h('td', { class: 'muted' }, SOURCE_LABEL[a.classificationSource] || a.classificationSource),
            h('td', null, isAdmin
              ? h('label', { class: 'switch', title: 'Reference technician' }, h('input', { type: 'checkbox', checked: a.reference, 'aria-label': 'Reference technician', disabled: a.actorType !== 'human' && !a.reference, onchange: async (e) => {
                  try { await setReference(a.resourceId, e.target.checked, a.displayName); toast('Saved.'); await draw(); } catch (x) { toast(x.message); e.target.checked = !e.target.checked; }
                } }), h('span'))
              : (a.reference ? '★' : '')),
            sel ? h('td', null, sel) : null);
        }))))
    );
  }
  const search = h('input', { type: 'text', placeholder: 'Search name or id…', style: 'max-width:240px', oninput: (e) => { state.q = e.target.value.trim(); clearTimeout(search._t); search._t = setTimeout(draw, 250); } });
  const typeSel = h('select', { style: 'max-width:180px', onchange: (e) => { state.type = e.target.value; draw(); } }, h('option', { value: '' }, 'All types'), ...['human', 'service_account', 'integration', 'system', 'unknown'].map((t) => h('option', { value: t }, ACTOR_TYPE_LABEL[t])));
  const inactive = h('label', { style: 'font-weight:500;display:flex;gap:6px;align-items:center;margin:0' }, h('input', { type: 'checkbox', onchange: (e) => { state.inactive = e.target.checked; draw(); } }), 'Show inactive');
  // API users: last write the mirror saw from each — finds integrations nobody uses any more.
  const auditBox = h('div', null, h('p', { class: 'muted' }, 'Loading…'));
  const auditDays = h('select', { 'aria-label': 'Quiet after', style: 'width:auto', onchange: () => loadAudit() }, [30, 90, 180, 365].map((d) => h('option', { value: d, selected: d === 90 ? true : null }, `Quiet after ${d} days`)));
  const VERDICT = { active: ['Active', 'ok'], quiet: ['Quiet', 'warn'], 'no-writes-seen': ['No writes seen', 'warn'], deactivated: ['Deactivated', ''] };
  async function loadAudit() {
    try {
      const a = await api('GET', `/api/actors/api-users?days=${auditDays.value}`);
      auditBox.replaceChildren(
        h('div', { class: 'row', style: 'margin-bottom:8px;gap:6px' }, ...Object.entries(a.counts).map(([k, v]) => h('span', { class: `badge ${VERDICT[k][1]}` }, `${VERDICT[k][0]}: ${v}`))),
        h('p', { class: 'muted', style: 'font-size:12.5px' }, `${a.note}${a.mirrorFrom ? ` The mirror holds data from ${new Date(a.mirrorFrom).toLocaleDateString()}, so "no writes seen" means none since then.` : ''}`),
        h('div', { class: 'table-wrap' }, h('table', null,
          h('thead', null, h('tr', null, h('th', null, 'API user'), h('th', { class: 'num' }, 'ID'), h('th', null, 'Status'), h('th', null, 'Last write seen'), h('th', { class: 'num' }, '30 d'), h('th', { class: 'num' }, '90 d'))),
          h('tbody', null, a.accounts.map((x) => h('tr', null,
            h('td', null, h('strong', null, x.label || x.name), x.thisServer ? h('span', { class: 'badge accent', style: 'margin-left:6px' }, 'this PSArelay') : null,
              h('div', { class: 'muted', style: 'font-size:12px' }, [x.label ? x.name : null, x.userName, x.email].filter(Boolean).join(' · '))),
            h('td', { class: 'num mono' }, String(x.resourceId)),
            h('td', null, h('span', { class: `badge ${VERDICT[x.verdict][1]}` }, VERDICT[x.verdict][0])),
            h('td', null, x.lastSeen ? `${when(x.lastSeen)} — ${x.lastSeenAs}` : '—'),
            h('td', { class: 'num' }, String(x.writes30d)), h('td', { class: 'num' }, String(x.writes90d))))))));
    } catch (e) { auditBox.replaceChildren(h('p', { class: 'muted' }, e.message)); }
  }
  body.replaceChildren(
    h('h1', null, 'Actors'),
    h('section', { class: 'panel' }, h('div', { class: 'row', style: 'justify-content:space-between;align-items:center' }, h('h2', { style: 'margin:0' }, 'API users — still in use?'), auditDays),
      h('p', { class: 'muted' }, 'Every integration signs in as an Autotask API user with access to the whole database. This shows the last change each one made that the mirror has seen (tickets, notes, time entries, tasks, projects, to-dos, service calls, companies, ticket history) — no Autotask calls. Deactivate the ones nothing uses in Autotask (Admin → Resources/Users), after checking the API Activity By Hour report for reads.'),
      auditBox),
    h('p', { class: 'muted' }, 'Who changed a ticket: a person, or automation. Ticket history and the activity feed use this, and anything learning from technicians (Hermes) must only learn from "Person" — never from automation, including this MCP\'s own n8n / Nexus changes. "Unknown" needs confirming. ★ Reference technicians are the trusted standard.'),
    h('section', { class: 'panel' }, h('div', { class: 'row', style: 'margin-bottom:10px' }, search, typeSel, inactive), content));
  void loadAudit();
  await draw();
}

// ── plan: what's on the account, and the upgrade path (locked modules stay visible) ──
const PLAN_MODE = { 'self-hosted': ['Self-hosted', 'ok'], licensed: ['Active', 'ok'], trial: ['Free trial', 'warn'], grace: ['Renewal due', 'warn'], expired: ['Expired', 'bad'], invalid: ['Licence problem', 'bad'] };
/** The upgrade card for one locked module (also used where a locked page would be). */
function upgradeCard(m, plan, onDone) {
  const where = [m.offer?.includedIn?.length ? `Included in ${m.offer.includedIn.join(' / ')}` : null, m.offer?.addon ? `Add-on: ${m.offer.addon}` : null].filter(Boolean);
  const note = h('textarea', { rows: 2, placeholder: 'Anything we should know? (optional)' });
  const btn = h('button', { class: 'primary small', onclick: async () => {
    btn.disabled = true;
    try { const r = await api('POST', '/api/plan/request', { module: m.id, note: note.value.trim() }); toast(r.message); onDone?.(); } catch (x) { toast(x.message); btn.disabled = false; }
  } }, 'Request upgrade');
  return h('div', { class: 'panel', style: 'border-style:dashed' },
    h('div', { class: 'row', style: 'justify-content:space-between;align-items:flex-start' }, h('h3', { style: 'margin:0' }, `🔒 ${m.name}`), h('span', { class: 'badge warn' }, 'Not on your plan')),
    h('p', null, m.description),
    where.length ? h('p', { class: 'muted', style: 'font-size:13px' }, where.join(' · ')) : null,
    note, h('div', { class: 'row', style: 'margin-top:8px;gap:8px' }, btn, plan.upgradeUrl ? h('a', { href: plan.upgradeUrl, target: '_blank', rel: 'noopener noreferrer' }, 'See plans ↗') : null));
}
const PLAN_CHOICES = ['Starter', 'Pro', 'Enterprise'];
function choosePlanPanel(p, onDone) {
  const note = h('textarea', { rows: 2, placeholder: 'Anything we should know? Team size, billing contact… (optional)' });
  const pick = h('select', { 'aria-label': 'Plan', style: 'width:auto;min-width:160px' }, PLAN_CHOICES.map((n) => h('option', { value: n, selected: n === (p.planName || 'Pro') ? true : null }, n)));
  const btn = h('button', { class: 'primary', onclick: async () => {
    btn.disabled = true;
    try { const r = await api('POST', '/api/plan/request', { plan: pick.value, note: note.value.trim() }); toast(r.message); onDone?.(); } catch (x) { toast(x.message); btn.disabled = false; }
  } }, 'Request this plan');
  return h('section', { class: 'panel', style: 'border-color:var(--accent)' },
    h('h2', { style: 'margin-top:0' }, p.trial ? 'Keep PSArelay after your trial' : 'Turn on changes'),
    h('p', null, p.trial ? 'Choose a plan and we\'ll set up billing. Your setup, users and settings carry over, and tools that change Autotask unlock within a minute.' : 'Your plan is read-only. Choose a plan with changes and we\'ll update your account.'),
    h('div', { class: 'row', style: 'gap:8px;align-items:center;flex-wrap:wrap' }, pick, btn, p.upgradeUrl ? h('a', { href: p.upgradeUrl, target: '_blank', rel: 'noopener noreferrer' }, 'Compare plans ↗') : null),
    h('div', { style: 'margin-top:8px' }, note));
}
async function planView(body) {
  const p = await api('GET', '/api/plan');
  const [label, cls] = PLAN_MODE[p.trial && p.mode === 'licensed' ? 'trial' : p.mode] || [p.mode, ''];
  const on = p.modules.filter((m) => m.included), off = p.modules.filter((m) => !m.included);
  fill(body, 
    h('h1', null, 'Plan'),
    p.trial || p.readOnly ? choosePlanPanel(p, () => planView(body)) : null,
    h('section', { class: 'panel' },
      h('div', { class: 'row', style: 'justify-content:space-between;align-items:center' },
        h('div', null, h('h2', { style: 'margin:0' }, p.mode === 'self-hosted' ? 'Self-hosted' : (p.planName || 'Your plan')), p.customer ? h('div', { class: 'muted' }, p.customer) : null),
        h('span', { class: `badge ${cls}` }, label)),
      h('p', { class: p.mode === 'invalid' || p.mode === 'expired' ? 'error' : 'muted' }, p.detail),
      p.expiresAt && p.mode !== 'self-hosted' ? h('p', { class: 'muted', style: 'font-size:13px' }, `Renews / expires ${p.expiresAt.slice(0, 10)}.`) : null),
    h('section', { class: 'panel' }, h('h2', null, `Included (${on.length})`),
      h('div', { class: 'row', style: 'flex-wrap:wrap;gap:10px' }, on.map((m) => h('div', { class: 'panel', style: 'flex:1 1 240px;margin:0' }, h('div', { class: 'row', style: 'justify-content:space-between' }, h('strong', null, m.name), h('span', { class: 'badge ok' }, '✓ Included')), h('p', { class: 'muted', style: 'font-size:13px;margin:6px 0 0' }, m.description))))),
    off.length ? h('section', null, h('h2', null, `Add to your plan (${off.length})`), h('div', { class: 'row', style: 'flex-wrap:wrap;gap:10px;align-items:stretch' }, off.map((m) => h('div', { style: 'flex:1 1 300px' }, upgradeCard(m, p, () => planView(body)))))) : null);
}

// ── setup: connection, API-user permissions per module, mirror progress, connecting AI clients ──
const SETUP_STATUS = { ready: ['Ready', 'ok'], blocked: ['Blocked', 'bad'], unknown: ['Not fully checked', 'warn'] };
async function setup(body) {
  const isAdmin = me.role === 'admin';
  const out = h('div', { class: 'muted' }, 'Loading…');
  const copy = (text) => h('button', { class: 'small secondary', onclick: async () => { try { await navigator.clipboard.writeText(text); toast('Copied.'); } catch { toast('Copy failed — select and copy it.'); } } }, 'Copy');
  const draw = (r) => {
    if (!r) { fill(out, h('p', { class: 'muted' }, isAdmin ? 'No check run yet on this server — press Run check (about 30 Autotask calls).' : 'No check run yet — ask an administrator to run it.')); return; }
    const c = r.connection;
    fill(out, 
      h('section', { class: 'panel' }, h('h2', null, 'Connection'),
        c.ok ? h('div', null,
          h('p', null, h('span', { class: 'badge ok' }, 'Connected'), ' Signed in as ', h('strong', null, c.apiUser?.name || `resource #${c.apiUser?.id ?? '?'}`), c.apiUser?.id ? h('span', { class: 'muted' }, ` (#${c.apiUser.id})`) : null),
          h('p', { class: 'muted', style: 'font-size:13px' }, `Autotask API usage ${c.usage?.usedPct ?? '?'}% of ${fmt(c.usage?.limit)} / hour.`, r.stopped ? h('span', { class: 'error' }, ` Stopped early: ${r.stopped}`) : null))
          : h('div', { class: 'banner bad' }, `Not connected: ${c.detail}`),
        h('p', { class: 'muted', style: 'font-size:12px' }, `Checked ${ago(r.at)}.`)),
      r.impersonation ? h('section', { class: 'panel' }, h('h2', null, 'Acting as people'),
        h('p', { class: 'muted', style: 'font-size:13px' }, 'Every change a signed-in person makes from an AI client is sent to Autotask as them. The API user’s security level must allow that under Web Services API → Resource Impersonation, or Autotask refuses every such change.'),
        h('p', null, h('span', { class: `badge ${({ ok: 'ok', blocked: 'bad', unchecked: 'warn' })[r.impersonation.status] || ''}` }, ({ ok: 'Allowed (read)', blocked: 'Blocked', unchecked: 'Not checked' })[r.impersonation.status] || r.impersonation.status), ' ', r.impersonation.detail),
        r.impersonation.probes.length ? h('div', { class: 'row', style: 'flex-wrap:wrap;gap:6px' }, r.impersonation.probes.map((p) => h('span', { class: `badge ${p.outcome === 'ok' ? 'ok' : p.outcome === 'denied' ? 'bad' : 'warn'}`, title: p.detail || '' }, p.label))) : null,
        h('div', { class: `banner ${r.impersonation.status === 'blocked' ? 'bad' : 'warn'}`, style: 'margin-top:10px;font-size:13px' }, h('strong', null, 'Permissions PSArelay needs: '), r.impersonation.fix)) : null,
      h('section', { class: 'panel' }, h('h2', null, 'Modules'),
        h('p', { class: 'muted', style: 'font-size:13px' }, 'Read access is probed live. Write access can’t be probed without writing — the security level of the API user must also allow the writes listed.'),
        h('div', { class: 'table-wrap' }, h('table', null,
          h('thead', null, h('tr', null, h('th', null, 'Module'), h('th', null, 'Status'), h('th', null, 'Problems'), h('th', null, 'Writes it needs'))),
          h('tbody', null, r.modules.map((m) => { const [label, cls] = SETUP_STATUS[m.status] || [m.status, '']; return h('tr', null,
            h('td', null, h('strong', null, m.name)),
            h('td', null, h('span', { class: `badge ${cls}` }, label)),
            h('td', { style: 'font-size:13px' }, !c.ok ? h('span', { class: 'muted' }, 'Not checked — connect to Autotask first') : m.denied.length || m.unchecked.length ? [
              ...m.denied.map((d) => h('div', { class: 'error' }, `No read access: ${d.entity}`)),
              ...m.unchecked.map((d) => h('div', { class: 'muted' }, `${d.entity}: ${d.detail || 'not checked'}`))] : h('span', { class: 'muted' }, '—')),
            h('td', { style: 'font-size:12px' }, m.writes.length ? m.writes.map((w) => h('div', null, h('strong', null, w.entity), `: ${w.ops.join(', ')}`, h('span', { class: 'muted' }, ` — ${w.why}`))) : h('span', { class: 'muted' }, 'read only'))); }))))),
      r.mirror ? h('section', { class: 'panel' }, h('h2', null, 'Mirror'),
        h('div', { class: 'row', style: 'justify-content:space-between' }, h('strong', null, `${r.mirror.ready} of ${r.mirror.total} entities backfilled`), h('span', { class: 'muted' }, `${fmt(r.mirror.entities.reduce((t, e) => t + e.rows, 0))} rows`)),
        h('div', { class: 'bar' }, h('span', { style: `width:${r.mirror.total ? Math.round((r.mirror.ready / r.mirror.total) * 100) : 0}%` })),
        h('div', { class: 'row', style: 'flex-wrap:wrap;gap:6px;margin-top:8px' }, r.mirror.entities.map((e) => h('span', { class: `badge ${e.ready ? 'ok' : 'warn'}`, title: `${fmt(e.rows)} rows` }, e.entity))))
        : h('section', { class: 'panel' }, h('h2', null, 'Mirror'), h('p', { class: 'muted' }, 'The Postgres mirror is off on this server — every read goes to Autotask.')),
      h('section', { class: 'panel' }, h('h2', null, 'Connect your AI'),
        h('div', { class: 'row', style: 'align-items:center;gap:8px' }, h('span', null, 'MCP endpoint:'), h('code', { class: 'mono' }, r.connect.mcpUrl), copy(r.connect.mcpUrl)),
        /<this-host>/.test(r.connect.mcpUrl) ? h('p', { class: 'muted', style: 'font-size:12px' }, 'Set MCP_PUBLIC_URL to the address clients use (e.g. your tunnel), and this page shows it.') : null,
        h('div', { class: 'table-wrap' }, h('table', null, h('tbody', null, r.connect.clients.map((x) => h('tr', null, h('th', null, x.client), h('td', { style: 'font-size:13px' }, x.how), h('td', null, copy(x.how)))))))));
  };
  const run = h('button', { class: 'primary', onclick: async () => {
    run.disabled = true; run.textContent = 'Checking…';
    try { const r = await api('POST', '/api/setup/run', {}); draw(r.report); toast('Check finished.'); } catch (x) { toast(x.message); }
    finally { run.disabled = false; run.textContent = 'Run check'; }
  } }, 'Run check');
  fill(body, 
    h('div', { class: 'row', style: 'justify-content:space-between;align-items:center' }, h('h1', null, 'Setup'), isAdmin ? run : null),
    h('p', { class: 'muted' }, 'Is this server connected to Autotask, and is its API user allowed to do what each module needs? Then how to connect ChatGPT, Claude and n8n.'),
    isAdmin ? credentialsPanel() : null,
    securityPanel(),
    out);
  try { const r = await api('GET', '/api/setup'); draw(r.report); } catch (x) { fill(out, h('div', { class: 'error' }, x.message)); }
}

// ── the Autotask API user: test (carefully) and save in the console ──
function credentialsPanel() {
  const box = h('section', { class: 'panel' }, h('h2', null, 'Autotask API user'), h('p', { class: 'muted' }, 'Loading…'));
  const draw = async () => {
    const r = await api('GET', '/api/autotask/credentials');
    const user = h('input', { type: 'email', autocomplete: 'off', placeholder: 'API user email', value: r.username || '' , style: 'flex:1 1 220px' });
    const secret = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'Secret', style: 'flex:1 1 180px' });
    const code = h('input', { type: 'password', autocomplete: 'off', placeholder: 'Integration code', style: 'flex:1 1 180px' });
    const url = h('input', { type: 'url', autocomplete: 'off', placeholder: 'API URL (optional — found from the username)', style: 'flex:1 1 320px' });
    const steps = h('div');
    const values = () => ({ username: user.value.trim(), secret: secret.value, integrationCode: code.value.trim(), apiUrl: url.value.trim() });
    let tested = null;
    const save = h('button', { class: 'primary', disabled: true, onclick: async () => {
      if (JSON.stringify(values()) !== tested) { toast('The values changed since the test — test again.'); save.disabled = true; return; }
      if (!confirm('Use these credentials for every Autotask call from now on?')) return;
      save.disabled = true;
      try { const x = await api('POST', '/api/autotask/credentials', values()); toast(x.message); secret.value = ''; code.value = ''; await draw(); } catch (x) { toast(x.message); save.disabled = false; }
    } }, 'Save and use');
    const test = h('button', { class: 'secondary', onclick: async () => {
      test.disabled = true; save.disabled = true; steps.replaceChildren(h('p', { class: 'muted' }, 'Testing — one login attempt…'));
      try {
        const x = await api('POST', '/api/autotask/credentials/test', values());
        steps.replaceChildren(h('ul', { style: 'margin:8px 0' }, x.steps.map((s) => h('li', null, h('span', { class: `badge ${s.ok ? 'ok' : 'bad'}` }, s.ok ? '✓' : '✗'), ' ', s.detail))));
        if (x.ok) { tested = JSON.stringify(values()); save.disabled = !r.key.ok || !r.pg; }
      } catch (x) { steps.replaceChildren(h('div', { class: 'banner warn' }, x.message)); }
      finally { test.disabled = false; }
    } }, 'Test');
    for (const i of [user, secret, code, url]) i.oninput = () => { if (tested && JSON.stringify(values()) !== tested) save.disabled = true; };
    const clear = r.stored ? h('button', { class: 'small secondary', onclick: async () => {
      if (!confirm('Remove the credentials saved in the console and go back to the AUTOTASK_* environment variables?')) return;
      try { const x = await api('POST', '/api/autotask/credentials/clear', {}); toast(x.message); await draw(); } catch (x) { toast(x.message); }
    } }, 'Use the environment variables instead') : null;
    fill(box, h('h2', null, 'Autotask API user'),
      h('p', null, r.username ? h('span', null, 'In use: ', h('strong', null, r.username), r.source === 'console' ? h('span', { class: 'muted' }, ` — saved in the console by ${r.stored?.updatedBy ?? '?'} ${ago(r.stored?.updatedAt)}${r.stored?.verifiedAs ? `, verified as ${r.stored.verifiedAs}` : ''}`) : h('span', { class: 'muted' }, ' — from the environment variables (env file)')) : h('span', { class: 'error' }, 'No Autotask API user is configured.'), ' ', clear),
      r.problem ? h('div', { class: 'banner bad' }, r.problem) : null,
      !r.key.ok ? h('div', { class: 'banner warn' }, `Saving here needs an encryption key: ${r.key.detail}`) : null,
      h('p', { class: 'muted', style: 'font-size:13px' }, 'Replace or rotate the API user here. A test tries the login exactly once — a rejected one counts toward Autotask locking the user, so at most 3 tests per 15 minutes. Saved secrets are encrypted; a different Autotask database is refused.'),
      h('div', { class: 'row', style: 'flex-wrap:wrap;gap:8px' }, user, secret, code),
      h('div', { class: 'row', style: 'flex-wrap:wrap;gap:8px;margin-top:8px' }, url, test, save),
      steps);
  };
  draw().catch((x) => fill(box, h('h2', null, 'Autotask API user'), h('div', { class: 'error' }, x.message)));
  return box;
}

// ── connect: one card per AI client; they sign in with the console login (OAuth), so there is nothing to install ──
async function connect(body) {
  const r = await api('GET', '/api/connect');
  const copy = (text, label = 'Copy') => h('button', { class: 'small secondary', onclick: async () => { try { await navigator.clipboard.writeText(text); toast('Copied.'); } catch { toast('Copy failed — select it instead.'); } } }, label);
  const code = (text) => h('div', { class: 'row', style: 'gap:8px;align-items:center;margin:6px 0' }, h('code', { class: 'mono', style: 'flex:1;word-break:break-all;padding:6px 8px;border-radius:6px;background:var(--bg-soft, rgba(127,127,127,.12))' }, text), copy(text));
  const card = (title, steps, extra) => h('section', { class: 'panel', style: 'flex:1 1 320px;margin:0' }, h('h2', { style: 'margin-top:0' }, title), h('ol', { style: 'padding-left:18px;margin:6px 0' }, steps.map((s) => h('li', { style: 'margin:6px 0' }, s))), extra || null);
  const link = (href, text) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text);
  const url = r.mcpUrl;
  const conns = h('div');
  const drawConns = (list) => fill(conns,
    list.length ? h('div', { class: 'table-wrap' }, h('table', null,
      h('thead', null, h('tr', null, ['Client', 'Connected', 'Last sign-in refresh', ''].map((x) => h('th', null, x)))),
      h('tbody', null, list.map((c) => h('tr', null, h('td', null, c.clientName), h('td', { class: 'muted' }, ago(c.since)), h('td', { class: 'muted' }, ago(c.lastUsedAt)),
        h('td', null, h('button', { class: 'small secondary', onclick: async () => {
          if (!confirm(`Disconnect "${c.clientName}"? It has to sign in again to use PSArelay.`)) return;
          try { const x = await api('POST', `/api/me/connections/${c.family}/revoke`, {}); toast(x.message); drawConns((await api('GET', '/api/connect')).connections); } catch (x) { toast(x.message); }
        } }, 'Disconnect'))))))) : h('p', { class: 'muted' }, 'No AI client is signed in as you yet.'));
  drawConns(r.connections);
  const allowed = r.allowedClients || [];
  const on = (k) => allowed.includes(k);
  fill(body,
    h('h1', null, 'Connect your AI'),
    h('p', { class: 'muted' }, 'Add PSArelay to your AI client, then sign in with this console login. The client then works as ', h('strong', null, r.linked?.name || 'your Autotask user'), ' — Autotask applies your own permissions. Nothing to install or configure on the server.'),
    !r.signIn.ready ? h('div', { class: 'banner warn' }, `Sign-in for AI clients is not available yet: ${r.signIn.reasons.join('; ')}. An administrator sets it; until then use an access token (Account page).`) : null,
    !r.linked ? h('div', { class: 'banner warn' }, 'Your console login is not linked to an Autotask user yet — ask an administrator (Users page). Signing in from an AI client is refused until then.') : null,
    h('section', { class: 'panel' }, h('h2', { style: 'margin-top:0' }, 'Your PSArelay address'), code(url)),
    allowed.length < 6 ? h('p', { class: 'muted', style: 'font-size:13px' }, 'Only the AI clients your administrator allows are shown (Settings → Security → AI clients allowed to connect).') : null,
    h('div', { class: 'row', style: 'flex-wrap:wrap;gap:12px;align-items:stretch' },
      on('chatgpt') && card('ChatGPT', [
        h('span', null, link('https://chatgpt.com/plugins', 'ChatGPT → Plugins'), ' → ', h('strong', null, '+'), ' → ', h('strong', null, 'Add custom MCP server'), '.'),
        h('span', null, 'Name it ', h('strong', null, 'PSArelay'), '. Under ', h('strong', null, 'Connection'), ', paste the address above as the Server URL. Authentication: ', h('strong', null, 'OAuth'), '.'),
        h('span', null, 'Tick ', h('strong', null, 'I understand and want to continue'), ' → ', h('strong', null, 'Create as a plugin'), '. When the PSArelay sign-in opens, sign in with this console login.'),
        h('span', null, 'Business / Enterprise / Edu: a workspace admin or owner creates it once and publishes it (Admin Console → ', h('strong', null, 'Plugins'), '); each person installs it from ', h('strong', null, 'Settings → Plugins'), ' and signs in as themselves.'),
        h('span', { class: 'muted' }, 'After a PSArelay update, open the plugin\'s details page and refresh it to pick up new tools.'),
      ]),
      on('claude') && card('Claude', [
        h('span', null, link('https://claude.ai/settings/connectors', 'Claude → Settings → Connectors'), ' → ', h('strong', null, 'Add custom connector'), '.'),
        'Paste the address above as the server URL and continue. Name it PSArelay.',
        h('span', null, h('strong', null, 'Sign-in method'), ' must show a sign-in option such as ', h('strong', null, 'OAuth'), ' (Claude detects it). If it says ', h('strong', null, 'No sign-in'), ', don\'t add it: go back and enter the address again. If it still says so, ask your administrator to turn on Settings → Security → Require sign-in from the internet.'),
        h('span', null, 'Leave the other options empty → ', h('strong', null, 'Add'), ' → ', h('strong', null, 'Connect'), '.'),
        'The PSArelay sign-in page opens: sign in with this console login. The connection then appears under "Signed in as you" below.',
        h('span', { class: 'muted' }, 'Added it earlier without signing in? Remove that connector in Claude and add it again.'),
        'Team / Enterprise: an owner adds it for the organisation; each person connects and signs in as themselves.',
      ]),
      on('copilot') && card('Microsoft 365 Copilot', [
        h('span', null, h('strong', null, 'For staff, use single sign-on'), ' (no PSArelay login): administrators set it up on the ', h('a', { href: '#/m365' }, 'Microsoft 365'), ' page. Quick trial with your console login instead:'),
        h('span', null, 'An administrator builds the agent once: VS Code with the ', link('https://aka.ms/M365AgentsToolkit', 'Microsoft 365 Agents Toolkit'), ' → ', h('strong', null, 'Create a New Agent/App → Declarative Agent → Add an Action → Start with an MCP Server'), '.'),
        h('span', null, 'Paste the address above. Authentication: ', h('strong', null, 'OAuth (with dynamic registration)'), '. Name it ', h('strong', null, 'PSArelay'), '.'),
        h('span', null, h('strong', null, 'Provision'), ', then open ', link('https://m365.cloud.microsoft/chat', 'Copilot'), ' → Agents → PSArelay → ', h('strong', null, 'Sign in'), ' with this console login.'),
        h('span', null, 'For everyone: ', h('strong', null, 'Publish'), ', approve it in the Teams admin center (Manage apps) and assign it to your staff; each person signs in as themselves.'),
        h('span', { class: 'muted' }, 'Free Copilot Chat seats may need pay-as-you-go billing turned on (Microsoft 365 admin center) to use agents with actions.'),
      ]),
      on('grok') && card('Grok', [
        'If your Grok plan lets you add a remote MCP server (custom connector), add the address above with OAuth sign-in.',
        'Sign in with this console login when the PSArelay page opens.',
      ]),
      on('desktop') && card('Codex', [
        'In a terminal on your computer:',
        code(`codex mcp add psarelay --url ${url}`),
        code('codex mcp login psarelay'),
        'The login opens a browser — sign in with this console login.',
      ]),
      on('other') && card('Other MCP clients', [
        'Any client that supports remote MCP servers with OAuth sign-in: add the address above and sign in with this console login.',
      ]),
      card('n8n and scripts', [
        'They can\'t sign in interactively: create a token for them on your Account page (Connect your AI) — or an administrator creates a service token on the Access page.',
        h('span', null, 'Send it as ', h('span', { class: 'mono' }, 'Authorization: Bearer <token>'), ' to the address above.'),
      ])),
    h('section', { class: 'panel', style: 'margin-top:12px' }, h('h2', { style: 'margin-top:0' }, 'Signed in as you'), conns));
}

// ── security posture (zero trust): what this server exposes and who it trusts ──
const POSTURE = { ok: ['OK', 'ok'], warn: ['Check', 'warn'], bad: ['Exposed', 'bad'], info: ['Note', ''] };
function securityPanel() {
  const box = h('section', { class: 'panel' }, h('h2', null, 'Security'), h('p', { class: 'muted' }, 'Loading…'));
  api('GET', '/api/security').then((r) => {
    box.replaceChildren(h('h2', null, 'Security'),
      h('p', { class: 'muted', style: 'font-size:13px' }, 'Zero trust: who can reach this server, and who a call runs as. Fix anything marked Exposed first.'),
      h('div', { class: 'table-wrap' }, h('table', null, h('tbody', null, r.checks.map((c) => {
        const [label, cls] = POSTURE[c.status] || [c.status, ''];
        return h('tr', null, h('th', null, c.label), h('td', null, h('span', { class: `badge ${cls}` }, label)),
          h('td', { style: 'font-size:13px' }, c.detail, c.fix ? h('div', { class: 'muted' }, `→ ${c.fix}`) : null));
      })))));
  }).catch((x) => box.replaceChildren(h('h2', null, 'Security'), h('div', { class: 'error' }, x.message)));
  return box;
}

// ── access: tokens for /mcp (shown once, stored hashed), revocable ──
async function access(body) {
  const list = h('div');
  const shown = h('div');
  const draw = async () => {
    const r = await api('GET', '/api/access-tokens');
    if (!r.available) { list.replaceChildren(h('p', { class: 'muted' }, 'Access tokens need the Postgres layer (MCP_PG_ENABLED) and migration 0018.')); return; }
    const active = r.tokens.filter((t) => !t.revokedAt && !(t.expiresAt && Date.parse(t.expiresAt) < Date.now()));
    list.replaceChildren(
      r.required ? h('div', { class: 'banner ok' }, 'Tokens are required: calls without a valid token get HTTP 401.')
        : h('div', { class: 'banner warn' }, `${r.requiredOutside ? 'From the internet, sign-in or a token is required. On the private network tokens are optional: any service there can use the MCP.' : 'Tokens are optional right now: anyone who can reach the MCP address can use it. Turn on Settings → Security → Require sign-in from the internet.'} When every client has a token (${active.length} active), turn on Settings → Security → Require an access token.`),
      r.tokens.length ? h('div', { class: 'table-wrap' }, h('table', null,
        h('thead', null, h('tr', null, ['Name', 'Runs as', 'Token', 'Created', 'Last used', 'Status', ''].map((x) => h('th', null, x)))),
        h('tbody', null, r.tokens.map((t) => {
          const expired = t.expiresAt && Date.parse(t.expiresAt) < Date.now();
          const status = t.revokedAt ? h('span', { class: 'badge' }, `Revoked ${ago(t.revokedAt)}`) : expired ? h('span', { class: 'badge warn' }, 'Expired') : h('span', { class: 'badge ok' }, t.expiresAt ? `Active · until ${t.expiresAt.slice(0, 10)}` : 'Active');
          const revoke = !t.revokedAt ? h('button', { class: 'small secondary', onclick: async () => {
            if (!confirm(`Revoke "${t.name}"?\n\nEvery call with this token is refused from now on.`)) return;
            try { const x = await api('POST', `/api/access-tokens/${t.id}/revoke`, {}); toast(x.message); draw(); } catch (x) { toast(x.message); }
          } }, 'Revoke') : null;
          return h('tr', null, h('td', null, t.name, t.ownerUsername ? h('div', { class: 'muted', style: 'font-size:12px' }, `self-service · ${t.ownerUsername}`) : null), h('td', { style: 'font-size:13px' }, t.resourceId ? `Autotask resource #${t.resourceId}` : t.delegate ? 'The person it names (delegate)' : 'API user (service)'),
            h('td', { class: 'mono' }, `${t.prefix}…`), h('td', { class: 'muted' }, `${ago(t.createdAt)} by ${t.createdBy}`), h('td', { class: 'muted' }, t.lastUsedAt ? ago(t.lastUsedAt) : 'never'), h('td', null, status), h('td', null, revoke));
        })))) : h('p', { class: 'muted' }, 'No tokens yet.'));
  };
  const name = h('input', { placeholder: 'Who or what uses it, e.g. n8n', maxlength: 80, style: 'flex:1 1 220px' });
  const kind = h('select', null, h('option', { value: 'service' }, 'Service — runs as the API user'), h('option', { value: 'person' }, 'One person — runs as an Autotask resource'), h('option', { value: 'delegate' }, 'Delegate — may name the person it acts for (e.g. n8n for Teams)'));
  const rid = h('input', { type: 'number', min: 1, placeholder: 'Autotask resource id', style: 'display:none' });
  kind.onchange = () => { rid.style.display = kind.value === 'person' ? '' : 'none'; };
  const days = h('input', { type: 'number', min: 1, max: 3650, placeholder: 'Expires in days (empty = never)' });
  const create = h('button', { class: 'primary', onclick: async () => {
    create.disabled = true;
    try {
      const r = await api('POST', '/api/access-tokens', { name: name.value.trim(), resourceId: kind.value === 'person' ? rid.value : null, delegate: kind.value === 'delegate', expiresInDays: days.value });
      name.value = ''; rid.value = ''; days.value = '';
      shown.replaceChildren(h('div', { class: 'panel', style: 'border-style:dashed' },
        h('h3', { style: 'margin-top:0' }, `Token for "${r.item.name}"`),
        h('p', null, h('strong', null, 'Copy it now — it is shown only once.'), ' Only a fingerprint is stored, so it can\'t be shown again; if it is lost, revoke it and create a new one.'),
        h('p', { class: 'mono', style: 'word-break:break-all' }, r.token),
        h('div', { class: 'row', style: 'gap:8px' },
          h('button', { class: 'primary small', onclick: async () => { try { await navigator.clipboard.writeText(r.token); toast('Copied.'); } catch { toast('Copy failed — select the text instead.'); } } }, 'Copy'),
          h('button', { class: 'small secondary', onclick: () => shown.replaceChildren() }, 'Done')),
        h('p', { class: 'muted', style: 'font-size:13px' }, 'The client sends it on every call as the header ', h('span', { class: 'mono' }, 'Authorization: Bearer <token>'), '. In n8n: the MCP Client / HTTP Request credential → Header Auth.')));
      draw();
    } catch (x) { toast(x.message); } finally { create.disabled = false; }
  } }, 'Create token');
  body.replaceChildren(
    h('h1', null, 'Access'),
    h('p', { class: 'muted' }, 'Access tokens for the MCP endpoint. One per client, so each can be revoked on its own, and the token — not what the client claims — decides who a call runs as.'),
    shown,
    h('section', { class: 'panel' }, h('h2', null, 'New token'),
      h('div', { class: 'row', style: 'flex-wrap:wrap;gap:8px' }, name, kind, rid, days, create)),
    h('section', { class: 'panel' }, h('h2', null, 'Tokens'), list));
  try { await draw(); } catch (x) { list.replaceChildren(h('div', { class: 'error' }, x.message)); }
}

// ── integrations: API keys for other systems — reads from the mirror, writes through PSArelay's Autotask connection ──
async function integrations(body) {
  const list = h('div');
  const writesBox = h('div');
  const shown = h('div');
  let entities = [];
  let writable = [];
  // Policy editor shared by "new key" and "edit": entity checkboxes, live fallback, outside use, caps.
  const policyForm = (k) => {
    const picked = new Set(k ? k.entities : []);
    const boxes = entities.map((e) => {
      const cb = h('input', { type: 'checkbox', value: e.name, checked: picked.has(e.name) });
      return h('label', { class: 'row', style: 'gap:4px;font-size:13px;min-width:170px' }, cb, e.name,
        h('span', { class: 'muted', style: 'font-size:11px' }, e.ready ? `· ${duration(e.ageSeconds)} old` : '· not ready'));
    });
    const wpicked = new Set(k ? k.writeEntities || [] : []);
    const wboxes = writable.map((e) => h('label', { class: 'row', style: 'gap:4px;font-size:13px;min-width:170px' }, h('input', { type: 'checkbox', value: e, checked: wpicked.has(e) }), e));
    const del = h('input', { type: 'checkbox', checked: k ? !!k.allowDelete : false });
    const wcap = h('input', { type: 'number', min: 0, max: 5000, value: k && k.writeHourlyLimit != null ? k.writeHourlyLimit : 200, style: 'width:110px' });
    const alerts = h('input', { type: 'checkbox', checked: k ? !!k.allowAlerts : false });
    const live = h('input', { type: 'checkbox', checked: k ? k.allowLive : false });
    const ext = h('input', { type: 'checkbox', checked: k ? k.allowExternal : false });
    const cap = h('input', { type: 'number', min: 0, value: k ? k.hourlyLimit : 3600, style: 'width:110px' });
    const liveCap = h('input', { type: 'number', min: 0, max: 5000, value: k ? k.liveHourlyLimit : 100, style: 'width:110px' });
    const el = h('div', null,
      h('div', { class: 'muted', style: 'font-size:13px;margin:4px 0' }, 'May read:'),
      h('div', { class: 'row', style: 'flex-wrap:wrap;gap:6px 14px' }, boxes),
      h('div', { class: 'row', style: 'flex-wrap:wrap;gap:8px 18px;margin-top:10px;font-size:13px' },
        h('label', { class: 'row', style: 'gap:4px' }, live, 'When the mirror can\'t answer, ask Autotask live'),
        h('label', { class: 'row', style: 'gap:4px' }, ext, 'Allow use from outside the private network'),
        h('label', { class: 'row', style: 'gap:4px' }, 'Requests / hour', cap),
        h('label', { class: 'row', style: 'gap:4px' }, 'Live calls / hour', liveCap)),
      h('div', { class: 'muted', style: 'font-size:13px;margin:14px 0 4px' }, 'May write (create / update through PSArelay — each write is an Autotask call):'),
      h('div', { class: 'row', style: 'flex-wrap:wrap;gap:6px 14px' }, wboxes),
      h('div', { class: 'row', style: 'flex-wrap:wrap;gap:8px 18px;margin-top:10px;font-size:13px' },
        h('label', { class: 'row', style: 'gap:4px' }, del, 'May also delete what it may write'),
        h('label', { class: 'row', style: 'gap:4px' }, 'Writes / hour', wcap)),
      h('div', { class: 'muted', style: 'font-size:13px;margin:14px 0 4px' }, 'Alerts:'),
      h('label', { class: 'row', style: 'gap:4px;font-size:13px' }, alerts, 'May post alerts (to the Discord / Teams / Slack channels under Notifications; fixed events only, e.g. the booking app\'s Outlook sync alerts)'));
    const checked = (list) => list.map((b) => b.querySelector('input')).filter((c) => c.checked).map((c) => c.value);
    const value = () => ({ entities: checked(boxes), allowLive: live.checked, allowExternal: ext.checked, hourlyLimit: cap.value, liveHourlyLimit: liveCap.value,
      writeEntities: checked(wboxes), allowDelete: del.checked, writeHourlyLimit: wcap.value, allowAlerts: alerts.checked });
    return { el, value };
  };
  const draw = async () => {
    const r = await api('GET', '/api/integrations');
    entities = r.entities;
    writable = r.writable || [];
    if (!r.available) { list.replaceChildren(h('p', { class: 'muted' }, 'API keys need the Postgres layer (MCP_PG_ENABLED) and migrations 0024–0025.')); writesBox.replaceChildren(); return r; }
    // replaceChildren() turns null into the text "null": pass only real nodes.
    list.replaceChildren(...[
      r.mirror ? null : h('div', { class: 'banner warn' }, 'The mirror is off (MCP_PG_SHADOW_ENABLED): every read would need live access, and mirror-only keys get HTTP 503.'),
      r.keys.length ? h('div', { class: 'table-wrap' }, h('table', null,
        h('thead', null, h('tr', null, ['Name', 'May read', 'May write', 'Live', 'This hour', 'Last 24 h', 'Last used', 'Status', ''].map((x) => h('th', null, x)))),
        h('tbody', null, r.keys.flatMap((k) => {
          const expired = k.expiresAt && Date.parse(k.expiresAt) < Date.now();
          const status = k.revokedAt ? h('span', { class: 'badge' }, `Revoked ${ago(k.revokedAt)}`) : expired ? h('span', { class: 'badge warn' }, 'Expired') : h('span', { class: 'badge ok' }, k.expiresAt ? `Active · until ${k.expiresAt.slice(0, 10)}` : 'Active');
          const u = k.last24h; const total = u.mirror + u.live;
          const editRow = h('tr', { style: 'display:none' });
          const edit = !k.revokedAt ? h('button', { class: 'small secondary', onclick: () => {
            if (editRow.style.display === '') { editRow.style.display = 'none'; return; }
            const f = policyForm(k);
            editRow.replaceChildren(h('td', { colspan: 9 }, f.el, h('div', { class: 'row', style: 'gap:8px;margin-top:8px' },
              h('button', { class: 'primary small', onclick: async () => { try { const x = await api('PATCH', `/api/integrations/keys/${k.id}`, f.value()); toast(x.message); draw(); } catch (x) { toast(x.message); } } }, 'Save'),
              h('button', { class: 'small secondary', onclick: () => { editRow.style.display = 'none'; } }, 'Cancel'))));
            editRow.style.display = '';
          } }, 'Edit') : null;
          const revoke = !k.revokedAt ? h('button', { class: 'small secondary', onclick: async () => {
            if (!confirm(`Revoke "${k.name}"?\n\nEvery call with this key is refused from now on.`)) return;
            try { const x = await api('POST', `/api/integrations/keys/${k.id}/revoke`, {}); toast(x.message); draw(); } catch (x) { toast(x.message); }
          } }, 'Revoke') : null;
          return [h('tr', null,
            h('td', null, k.name, h('div', { class: 'mono muted', style: 'font-size:12px' }, `${k.prefix}…`), k.allowExternal ? h('div', { class: 'muted', style: 'font-size:12px' }, 'outside use allowed') : null),
            h('td', { style: 'font-size:13px;max-width:280px' }, k.entities.length ? k.entities.join(', ') : h('span', { class: 'muted' }, 'nothing')),
            h('td', { style: 'font-size:13px;max-width:240px' }, (k.writeEntities || []).length ? [k.writeEntities.join(', '), h('div', { class: 'muted' }, `≤${fmt(k.writeHourlyLimit)}/h${k.allowDelete ? ' · may delete' : ''}`)] : h('span', { class: 'muted' }, 'Read-only'), k.allowAlerts ? h('div', { class: 'muted' }, 'may post alerts') : null),
            h('td', { style: 'font-size:13px' }, k.allowLive ? `Yes · ≤${fmt(k.liveHourlyLimit)}/h` : 'Mirror only'),
            h('td', { style: 'font-size:13px' }, `${fmt(k.thisHour.total)} / ${fmt(k.hourlyLimit)}`, k.thisHour.live ? h('div', { class: 'muted' }, `${fmt(k.thisHour.live)} live`) : null, k.thisHour.writes ? h('div', { class: 'muted' }, `${fmt(k.thisHour.writes)} writes`) : null),
            h('td', { style: 'font-size:13px' }, total ? `${fmt(total)} · ${Math.floor((u.mirror / total) * 100)}% mirror` : '—', u.writes ? h('div', { class: 'muted' }, `${fmt(u.writes)} writes`) : null, u.refused ? h('div', { class: 'muted' }, `${fmt(u.refused)} refused`) : null),
            h('td', { class: 'muted' }, k.lastUsedAt ? ago(k.lastUsedAt) : 'never'),
            h('td', null, status), h('td', null, h('div', { class: 'row', style: 'gap:6px' }, edit, revoke))), editRow];
        })))) : h('p', { class: 'muted' }, 'No keys yet.'),
    ].filter(Boolean));
    const ws = r.recentWrites || [];
    writesBox.replaceChildren(ws.length ? h('div', { class: 'table-wrap' }, h('table', null,
      h('thead', null, h('tr', null, ['When', 'Key', 'Call', 'Record', 'Result'].map((x) => h('th', null, x)))),
      h('tbody', null, ws.map((w) => h('tr', null,
        h('td', { class: 'muted' }, ago(w.at)),
        h('td', null, w.keyName || `#${w.keyId}`),
        h('td', { class: 'mono', style: 'font-size:12px' }, `${w.method} ${w.path}`),
        h('td', null, w.recordId != null ? String(w.recordId) : '—'),
        h('td', { style: 'font-size:13px' }, h('span', { class: `badge ${w.status === 'ok' ? 'ok' : w.status === 'running' ? '' : w.status === 'unknown' ? 'warn' : 'bad'}` },
          { ok: 'Written', failed: 'Refused by Autotask', unknown: 'Unclear — check', running: 'Running' }[w.status] || w.status),
          w.error ? h('div', { class: 'muted', style: 'font-size:12px;max-width:420px' }, w.error) : null)))))) : h('p', { class: 'muted' }, 'No writes yet.'));
    return r;
  };
  let r0;
  try { r0 = await draw(); } catch (x) { body.replaceChildren(h('div', { class: 'error' }, x.message)); return; }
  const name = h('input', { type: 'text', placeholder: 'The system that uses it, e.g. Time module', maxlength: 80, style: 'flex:1 1 260px' });
  const days = h('input', { type: 'number', min: 1, max: 3650, placeholder: 'Expires in days (empty = never)' });
  let form = policyForm(null);
  const formBox = h('div', null, form.el);
  const create = h('button', { class: 'primary', onclick: async () => {
    create.disabled = true;
    try {
      const r = await api('POST', '/api/integrations/keys', { name: name.value.trim(), expiresInDays: days.value, ...form.value() });
      name.value = ''; days.value = ''; form = policyForm(null); formBox.replaceChildren(form.el);
      shown.replaceChildren(h('div', { class: 'panel', style: 'border-style:dashed' },
        h('h3', { style: 'margin-top:0' }, `Key for "${r.item.name}"`),
        h('p', null, h('strong', null, 'Copy it now — it is shown only once.'), ' Only a fingerprint is stored; if it is lost, revoke it and create a new one.'),
        h('p', { class: 'mono', style: 'word-break:break-all' }, r.key),
        h('div', { class: 'row', style: 'gap:8px' },
          h('button', { class: 'primary small', onclick: async () => { try { await navigator.clipboard.writeText(r.key); toast('Copied.'); } catch { toast('Copy failed — select the text instead.'); } } }, 'Copy'),
          h('button', { class: 'small secondary', onclick: () => shown.replaceChildren() }, 'Done')),
        h('p', { class: 'muted', style: 'font-size:13px' }, 'The system sends it on every call as ', h('span', { class: 'mono' }, 'Authorization: Bearer <key>'), ' to ', h('span', { class: 'mono' }, r.apiUrl), '.')));
      draw();
    } catch (x) { toast(x.message); } finally { create.disabled = false; }
  } }, 'Create key');
  const code = (t) => h('div', { class: 'mono', style: 'font-size:12px;white-space:pre-wrap;background:var(--chip);padding:8px;border-radius:6px;margin:6px 0' }, t);
  body.replaceChildren(
    h('h1', null, 'Integrations'),
    h('p', { class: 'muted' }, 'Keys for other systems — a time module, a CRM module, a report — to work with Autotask data through PSArelay instead of calling Autotask directly. Reads come from the mirror and cost no Autotask call. Writes (only what a key is allowed) go through PSArelay\'s own Autotask connection, so they share its rate limits and wait when Autotask is under load. One key per system, so each can be narrowed or revoked on its own. A key opens only this API, never the MCP endpoint.'),
    shown,
    h('section', { class: 'panel' }, h('h2', null, 'New key'),
      h('div', { class: 'row', style: 'flex-wrap:wrap;gap:8px' }, name, days), formBox,
      h('div', { style: 'margin-top:10px' }, create)),
    h('section', { class: 'panel' }, h('h2', null, 'Keys'), list),
    h('section', { class: 'panel' }, h('h2', null, 'Recent writes'), writesBox),
    h('section', { class: 'panel' }, h('h2', null, 'How to call it'),
      h('p', { class: 'muted', style: 'font-size:13px' }, 'Same request shapes as Autotask\'s REST API, at ', h('span', { class: 'mono' }, r0.apiUrl), '. Rows come in id order; page with an "id gt last id" filter while hasMore is true. Each answer says where it came from in X-PSArelay-Source (mirror / live) and X-PSArelay-Age (seconds).'),
      code(`POST ${r0.apiUrl}/TimeEntries/query\nAuthorization: Bearer psk_…\n\n{ "filter": [ { "op": "gte", "field": "dateWorked", "value": "2026-11-01" },\n              { "op": "gt", "field": "id", "value": 0 } ],\n  "MaxRecords": 500 }`),
      code(`GET ${r0.apiUrl}/Companies/123          → { "item": { … } }\nGET ${r0.apiUrl}                        → what this key may read / write, and how fresh each copy is`),
      h('p', { class: 'muted', style: 'font-size:13px' }, 'Writes (keys with "May write") use Autotask\'s shapes too. PATCH sends only the fields to change; PUT is refused because Autotask blanks every field it leaves out. Send an Idempotency-Key header on creates so a retry never logs time twice.'),
      code(`POST ${r0.apiUrl}/TimeEntries\nAuthorization: Bearer psk_…\nIdempotency-Key: time-module-entry-8812\n\n{ "ticketID": 4567, "resourceID": 123, "roleID": 456,\n  "startDateTime": "2026-11-11T14:00:00Z", "endDateTime": "2026-11-11T15:00:00Z",\n  "hoursWorked": 1, "summaryNotes": "…" }                 → { "itemId": … }`),
      code(`PATCH ${r0.apiUrl}/TimeEntries     { "id": 12345, "summaryNotes": "…" }\nPOST  ${r0.apiUrl}/Tickets/4567/Notes     { "title": "…", "description": "…", "noteType": 1, "publish": 1 }\nDELETE ${r0.apiUrl}/TimeEntries/12345     (only when the key may delete)`)));
}

// ── bulk jobs: staged mass changes, pushed by the worker at a set pace ────
const BULK_STATUS = { preparing: ['Preparing', 'accent'], ready: ['Ready to approve', 'warn'], approved: ['Approved', 'accent'], running: ['Running', 'ok'], paused: ['Paused', 'warn'], done: ['Done', 'ok'], cancelled: ['Cancelled', ''], failed: ['Failed', 'bad'] };
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
async function bulk(body) {
  const isAdmin = me.role === 'admin';
  const open = new Map(); // job id → items tab shown
  let showArchived = false;
  const list = h('div');
  const act = async (j, action) => {
    const p = j.progress;
    const confirmText = {
      approve: `Approve "${j.title}"?\n\n${fmt(p.pending)} write(s) to Autotask (${Object.entries(j.counts).map(([e, c]) => `${e}: ${fmt(c.pending || 0)}`).join(', ')}), ${fmt(p.excluded)} excluded.\nHash ${j.hash}.\n\nNothing is written until you Start it.`,
      start: `Start "${j.title}"?\n\nIt writes to Autotask: the canary (${j.canary.size}) first, then it pauses for you to check.`,
      resume: `Resume "${j.title}"?\n\n${fmt(p.pending)} write(s) left, about ${j.etaDays} day(s) at the set pace.`,
      cancel: `Cancel "${j.title}"?\n\nRecords already written stay as they are; the rest are not touched.`,
    }[action];
    if (confirmText && !confirm(confirmText)) return;
    try { const r = await api('POST', `/api/bulk-jobs/${j.id}/${action}`, action === 'approve' ? { hash: j.hash } : {}); toast(r.message); await draw(); } catch (x) { toast(x.message); }
  };
  const itemsBox = (j, tab) => {
    const box = h('div', { class: 'muted' }, 'Loading…');
    api('GET', `/api/bulk-jobs/${j.id}/items?status=${tab}&limit=50`).then((r) => {
      box.replaceChildren(r.items.length ? h('table', null,
        h('thead', null, h('tr', null, h('th', { class: 'num' }, '#'), h('th', null, 'Record'), h('th', null, tab === 'excluded' ? 'Why' : tab === 'failed' ? 'Error' : 'When'), h('th', null, ''))),
        h('tbody', null, r.items.map((x) => h('tr', null,
          h('td', { class: 'num mono' }, String(x.seq)),
          h('td', null, `${x.entity === 'Companies' ? 'Company' : 'Contact'} #${x.recordId}`, x.before && (x.before.name || x.before.email) ? h('div', { style: 'font-size:13px' }, [x.before.name, x.before.email].filter(Boolean).join(' · ')) : null, x.parentId ? h('span', { class: 'muted' }, ` (company #${x.parentId})`) : null),
          h('td', { class: tab === 'failed' ? 'error' : 'muted', style: 'font-size:13px' }, tab === 'excluded' ? x.reason || '' : tab === 'failed' ? `${x.error || ''} (${x.attempts} tries)` : x.doneAt ? ago(x.doneAt) : ''),
          h('td', null, x.link ? h('a', { href: x.link, target: '_blank', rel: 'noopener noreferrer' }, 'Open ↗') : null)))))
        : h('p', { class: 'muted' }, 'None.'));
    }).catch((x) => box.replaceChildren(h('div', { class: 'error' }, x.message)));
    return box;
  };
  const card = (j) => {
    const [label, cls] = BULK_STATUS[j.status] || [j.status, ''];
    const p = j.progress;
    const live = !['done', 'cancelled', 'failed'].includes(j.status); // finished jobs show no pace / schedule
    const btn = (action, text, kind) => h('button', { class: `small ${kind || ''}`, onclick: () => act(j, action) }, text);
    const buttons = isAdmin ? [
      j.status === 'ready' ? btn('approve', 'Approve…', '') : null,
      j.status === 'approved' ? btn('start', 'Start (canary first)…', '') : null,
      j.status === 'running' ? btn('pause', 'Pause', 'secondary') : null,
      j.status === 'paused' ? btn('resume', 'Resume…', '') : null,
      p.failed ? btn('retry_failed', `Retry ${fmt(p.failed)} failed`, 'secondary') : null,
      !['done', 'cancelled', 'failed'].includes(j.status) ? btn('cancel', 'Cancel…', 'secondary') : null,
      !live && !j.archived ? btn('archive', 'Archive', 'secondary') : null,
      j.archived ? btn('unarchive', 'Restore', 'secondary') : null,
    ].filter(Boolean) : [];
    const tab = open.get(j.id);
    const tabs = ['done', 'failed', 'excluded', 'pending'].map((t) => h('button', { class: `small ${tab === t ? '' : 'secondary'}`, onclick: () => { open.set(j.id, tab === t ? null : t); draw(); } },
      { done: 'Recently done', failed: `Failed (${fmt(p.failed)})`, excluded: `Excluded (${fmt(p.excluded)})`, pending: 'Next up' }[t]));
    const sched = j.schedule;
    return h('section', { class: 'panel' },
      h('div', { class: 'row', style: 'justify-content:space-between;align-items:flex-start' },
        h('div', null, h('h2', { style: 'margin:0' }, j.title), h('div', { class: 'muted mono', style: 'font-size:12px' }, j.id)),
        h('div', { class: 'row', style: 'gap:6px' }, j.archived ? h('span', { class: 'badge' }, 'Archived') : null, h('span', { class: `badge ${cls}` }, label))),
      j.status === 'preparing' ? h('p', { class: 'muted' }, 'Reading the records and checking each for history (paced). This page updates by itself.') : null,
      j.pauseReason ? (live ? h('div', { class: `banner ${/canary/.test(j.pauseReason) ? '' : 'bad'}`, style: 'margin:8px 0' }, j.pauseReason) : h('p', { class: 'muted', style: 'margin:6px 0' }, j.pauseReason)) : null,
      // A throttling wait is not an error (the record stays queued); any error clears once a write goes through.
      j.lastError && j.status !== 'done' ? (/waiting out Autotask throttling/.test(j.lastError) ? h('div', { class: 'muted', style: 'font-size:13px' }, `Waiting: ${j.lastError}`) : h('div', { class: 'error', style: 'font-size:13px' }, `Last error: ${j.lastError}`)) : null,
      p.total ? h('div', { style: 'margin:10px 0' },
        h('div', { class: 'row', style: 'justify-content:space-between' }, h('strong', null, `${p.pct}%`), h('span', { class: 'muted' }, `${fmt(p.done + p.skipped)} of ${fmt(p.total)} writes · ${fmt(p.pending)} left${p.failed ? ` · ${fmt(p.failed)} failed` : ''}${p.excluded ? ` · ${fmt(p.excluded)} excluded` : ''}`)),
        h('div', { class: 'bar' }, h('span', { style: `width:${Math.min(100, p.pct)}%` }))) : null,
      h('div', { class: 'table-wrap' }, h('table', null, h('tbody', null,
        live && h('tr', null, h('th', null, 'Pace now'), h('td', null, j.rate.quietUntil != null ? `quiet hours — nothing written until ${String(j.rate.quietUntil % 24).padStart(2, '0')}:00 · ${fmt(j.rate.doneLastHour)} done in the last hour` : `${fmt(j.rate.now)}/hour ${j.rate.inBusinessHours ? '(business hours)' : '(off hours)'} · ${fmt(j.rate.doneLastHour)} done in the last hour`)),
        live && h('tr', null, h('th', null, 'Quiet hours'), h('td', null, j.quietHours && j.quietHours.length ? `${j.quietHours.map((w) => `${String(w.start).padStart(2, '0')}:00–${String(w.end).padStart(2, '0')}:00${w.days ? ` ${w.days.map((d) => DAY_NAMES[d]).join(' ')}` : ''}`).join(', ')} (${(sched || { tz: 'America/New_York' }).tz}) — no writes (another integration's busy window)` : h('span', { class: 'muted' }, 'none'))),
        live && h('tr', null, h('th', null, 'Schedule'), h('td', null, sched ? `${fmt(j.rate.businessHours)}/hour ${sched.days.map((d) => DAY_NAMES[d]).join(' ')} ${String(sched.start).padStart(2, '0')}:00–${String(sched.end).padStart(2, '0')}:00 (${sched.tz}); ${fmt(j.rate.offHours)}/hour otherwise` : `${fmt(j.rate.offHours)}/hour, all day`)),
        p.pending && ['running', 'paused', 'approved', 'ready'].includes(j.status) ? h('tr', null, h('th', null, 'Time left'), h('td', null, j.etaDays >= 1 ? `about ${j.etaDays} day(s) at this schedule` : `about ${Math.max(1, Math.round(j.etaDays * 24))} hour(s) at this schedule`)) : null,
        h('tr', null, h('th', null, 'Per entity'), h('td', null, Object.entries(j.counts).map(([e, c]) => h('div', null, h('strong', null, e), `: ${Object.entries(c).map(([k, v]) => `${k} ${fmt(v)}`).join(' · ')}`)))),
        j.stats.emailSummary ? h('tr', null, h('th', null, 'Email addresses'), h('td', null,
          h('div', { style: 'font-size:13px;margin-bottom:6px' }, `${fmt(j.stats.emailSummary.addresses)} address(es): `, h('strong', null, `${fmt(j.stats.emailSummary.kept)} kept`), ` (${fmt(j.stats.emailSummary.withTickets)} with tickets, ${fmt(j.stats.emailSummary.listed)} listed to keep${j.stats.emailSummary.junk ? `, ${fmt(j.stats.emailSummary.junk)} listed as junk` : ''}) · ${fmt(j.stats.emailSummary.duplicatesOfReal)} duplicate(s) of a contact on a real company · ${fmt(j.stats.emailSummary.onlyOnPlaceholders)} only on placeholders`),
          h('div', { class: 'table-wrap', style: 'max-height:320px;overflow:auto' }, h('table', null, h('thead', null, h('tr', null, h('th', null, 'Email'), h('th', { class: 'num' }, 'Copies'), h('th', null, 'Decision'), h('th', null, 'Why'))),
            h('tbody', null, (j.stats.emailReview || []).slice(0, 100).map((r) => h('tr', null, h('td', { class: 'mono', style: 'font-size:12px' }, r.email), h('td', { class: 'num' }, fmt(r.copies)), h('td', null, h('span', { class: `badge ${r.decision === 'excluded' ? 'ok' : r.realCompanies.length ? 'warn' : ''}` }, r.decision === 'excluded' ? 'Kept' : 'Inactivate')), h('td', { style: 'font-size:12px' }, r.why)))))),
          (j.stats.emailReview || []).length > 100 ? h('div', { class: 'muted', style: 'font-size:12px' }, `First 100 of ${fmt(j.stats.emailSummary.addresses)}: kept first, then duplicates, then the most-copied. ChatGPT can list the rest (autotask_bulk_inactivate action=status).`) : null,
          h('div', { class: 'muted', style: 'font-size:12px' }, 'Recognise an address as a real person? Prepare again with it under "Keep these email addresses".'))) : null,
        j.kind === 'inactivate_company_contacts' && j.stats.companyDomains ? h('tr', null, h('th', null, 'Kept as the company\'s own'), h('td', null, Object.keys(j.stats.companyDomains).length ? Object.entries(j.stats.companyDomains).map(([d, why]) => h('div', null, h('strong', null, d), h('span', { class: 'muted' }, ` — ${why}`))) : h('span', { class: 'muted' }, 'none (no web address, no contact with history)'))) : null,
        j.kind === 'inactivate_company_contacts' && j.stats.byDomain ? h('tr', null, h('th', null, 'By email domain'), h('td', null, h('table', null, h('thead', null, h('tr', null, h('th', null, 'Domain'), h('th', { class: 'num' }, 'Inactivate'), h('th', { class: 'num' }, 'Kept'), h('th', { class: 'num' }, 'Excluded'), h('th', { class: 'num' }, 'Already inactive'))),
          h('tbody', null, Object.entries(j.stats.byDomain).slice(0, 25).map(([d, c]) => h('tr', null, h('td', null, d), h('td', { class: 'num' }, fmt(c.inactivate)), h('td', { class: 'num' }, fmt(c.kept)), h('td', { class: 'num' }, fmt(c.excluded)), h('td', { class: 'num' }, fmt(c.alreadyInactive)))))),
          j.stats.domains > 25 ? h('div', { class: 'muted', style: 'font-size:12px' }, `${j.stats.domains - 25} more domain(s)`) : null)) : null,
        h('tr', null, h('th', null, 'Canary'), h('td', null, `${j.canary.size} write(s) first${j.canary.done ? ' — done' : ''}`)),
        h('tr', null, h('th', null, 'Who'), h('td', { class: 'muted' }, `prepared by ${j.createdBy || '?'} ${ago(j.createdAt)}${j.approvedBy ? ` · approved by ${j.approvedBy} ${ago(j.approvedAt)}` : ''}${j.startedAt ? ` · started ${ago(j.startedAt)}` : ''}${j.finishedAt ? ` · finished ${ago(j.finishedAt)}` : ''}`)),
        j.hash && j.status === 'ready' ? h('tr', null, h('th', null, 'Hash'), h('td', { class: 'mono' }, j.hash, h('span', { class: 'muted' }, ' — approval binds exactly these records'))) : null))),
      buttons.length ? h('div', { class: 'row', style: 'margin-top:10px' }, ...buttons) : null,
      p.total || p.excluded ? h('div', { style: 'margin-top:12px' }, h('div', { class: 'row' }, ...tabs), tab ? h('div', { style: 'margin-top:8px' }, itemsBox(j, tab)) : null) : null);
  };
  async function draw() {
    const r = await api('GET', `/api/bulk-jobs${showArchived ? '?archived=1' : ''}`);
    if (r.locked) { const p = await api('GET', '/api/plan'); const m = p.modules.find((x) => x.id === r.locked.module); list.replaceChildren(upgradeCard(m, p, draw)); return; }
    if (!r.available) { list.replaceChildren(h('p', { class: 'muted' }, 'Needs Postgres (MCP_PG_ENABLED) and migration 0015.')); return; }
    const toggle = r.archivedCount ? h('label', { style: 'font-weight:500;display:flex;gap:6px;align-items:center;margin:0 0 10px' }, h('input', { type: 'checkbox', checked: showArchived, onchange: (e) => { showArchived = e.target.checked; draw(); } }), `Show archived (${fmt(r.archivedCount)})`) : null;
    list.replaceChildren(...[toggle, ...(r.jobs.length ? r.jobs.map(card) : [h('p', { class: 'muted' }, showArchived ? 'No bulk jobs.' : 'No bulk jobs yet (or all archived).')])].filter(Boolean));
  }

  // New cleanup (admins): prepared in the background, approved here, then run by the worker.
  const v = (name) => form.querySelector(`[name="${name}"]`);
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    const days = [...form.querySelectorAll('[name="day"]:checked')].map((x) => Number(x.value));
    const body = {
      companyName: v('companyName').value.trim(), createdByResourceId: v('createdBy').value.trim() || null, excludeEmails: v('keepEmails').value.split(/[\s,;]+/).filter((e) => e.includes('@')), junkEmails: v('junkEmails').value.split(/[\s,;]+/).filter((e) => e.includes('@')), createdFrom: v('from').value || null, createdTo: v('to').value || null,
      includeContacts: v('contacts').checked, ratePerHour: Number(v('rate').value), canary: Number(v('canary').value),
      businessHours: v('bizOn').checked ? { tz: v('tz').value.trim(), days, start: Number(v('start').value), end: Number(v('end').value), businessRate: Number(v('bizRate').value) } : false,
      quietHours: v('quiet').value.trim() || 'none',
    };
    try { const r = await api('POST', '/api/bulk-jobs', body); toast(`Preparing job ${r.id.slice(0, 8)}… — it shows below.`); await draw(); } catch (x) { toast(x.message); }
  } },
    h('div', { class: 'row' },
      h('label', { style: 'display:flex;flex-direction:column;gap:4px;font-size:13px' }, 'Placeholder company name', h('input', { name: 'companyName', value: 'Gmail', required: true, style: 'max-width:180px' })),
      h('label', { style: 'display:flex;flex-direction:column;gap:4px;font-size:13px' }, 'Created by resource ID (optional)', h('input', { name: 'createdBy', inputmode: 'numeric', style: 'max-width:160px' })),
      h('label', { style: 'display:flex;flex-direction:column;gap:4px;font-size:13px' }, 'Created from', h('input', { name: 'from', type: 'date' })),
      h('label', { style: 'display:flex;flex-direction:column;gap:4px;font-size:13px' }, 'Created to', h('input', { name: 'to', type: 'date' }))),
    h('label', { style: 'font-weight:500;display:flex;gap:6px;align-items:center' }, h('input', { name: 'contacts', type: 'checkbox', checked: true }), 'Also inactivate their contacts'),
    h('label', { style: 'display:flex;flex-direction:column;gap:4px;font-size:13px' }, 'Keep these email addresses (optional — real people; their placeholder companies are left alone)', h('textarea', { name: 'keepEmails', rows: 2, placeholder: 'jane.doe@gmail.com, …' })),
    h('label', { style: 'display:flex;flex-direction:column;gap:4px;font-size:13px' }, 'Treat these addresses as junk (optional — spam senders whose tickets should not protect them)', h('textarea', { name: 'junkEmails', rows: 2, placeholder: 'spam.sender@outlook.com, …' })),
    h('div', { class: 'row' },
      h('label', { style: 'display:flex;flex-direction:column;gap:4px;font-size:13px' }, 'Off-hours rate (writes/hour)', h('input', { name: 'rate', type: 'number', value: '3000', min: '60', max: '6000', style: 'max-width:120px' })),
      h('label', { style: 'display:flex;flex-direction:column;gap:4px;font-size:13px' }, 'Canary (writes, then pause)', h('input', { name: 'canary', type: 'number', value: '50', min: '1', max: '1000', style: 'max-width:100px' }))),
    h('label', { style: 'font-weight:500;display:flex;gap:6px;align-items:center' }, h('input', { name: 'bizOn', type: 'checkbox', checked: true }), 'Slower during business hours'),
    h('div', { class: 'row' },
      h('label', { style: 'display:flex;flex-direction:column;gap:4px;font-size:13px' }, 'Business-hours rate', h('input', { name: 'bizRate', type: 'number', value: '1000', min: '60', max: '6000', style: 'max-width:110px' })),
      h('label', { style: 'display:flex;flex-direction:column;gap:4px;font-size:13px', title: 'Local hours with no writes at all — another integration\'s burst window. Empty = none.' }, 'Quiet hours (no writes)', h('input', { name: 'quiet', value: '0-4, 21-22', placeholder: '0-4, 21-22', style: 'max-width:140px' })),
      h('label', { style: 'display:flex;flex-direction:column;gap:4px;font-size:13px' }, 'From hour', h('input', { name: 'start', type: 'number', value: '7', min: '0', max: '23', style: 'max-width:80px' })),
      h('label', { style: 'display:flex;flex-direction:column;gap:4px;font-size:13px' }, 'To hour', h('input', { name: 'end', type: 'number', value: '19', min: '1', max: '24', style: 'max-width:80px' })),
      h('label', { style: 'display:flex;flex-direction:column;gap:4px;font-size:13px' }, 'Time zone', h('input', { name: 'tz', value: 'America/New_York', style: 'max-width:180px' })),
      h('div', null, h('div', { style: 'font-size:13px;margin-bottom:4px' }, 'Days'), h('div', { class: 'row' }, DAY_NAMES.map((d, i) => h('label', { style: 'font-weight:400;display:flex;gap:4px;align-items:center;margin:0' }, h('input', { type: 'checkbox', name: 'day', value: String(i), checked: i >= 1 && i <= 5 }), d))))),
    h('div', { class: 'row', style: 'margin-top:8px' }, h('button', { type: 'submit' }, 'Prepare (nothing is written)'), h('span', { class: 'muted' }, 'Only placeholder names (Gmail, Outlook, Unknown…). Records with history are excluded. You approve the exact list before anything runs.')));

  // Junk contacts on one real company (by the domain rule or a list of contact ids).
  const cv = (name) => cform.querySelector(`[name="${name}"]`);
  const ids = (s) => s.split(/[\s,;]+/).filter(Boolean);
  const cform = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    const days = [...form.querySelectorAll('[name="day"]:checked')].map((x) => Number(x.value));
    const body = {
      companyId: cv('companyId').value.trim(), contactIds: ids(cv('contactIds').value).map(Number), keepDomains: ids(cv('keep').value), onlyDomains: ids(cv('only').value),
      createdFrom: cv('from').value || null, createdTo: cv('to').value || null, includeNoEmail: cv('noEmail').checked, ticketsOk: cv('ticketsOk').checked,
      ratePerHour: Number(v('rate').value), canary: Number(cv('canary').value),
      businessHours: v('bizOn').checked ? { tz: v('tz').value.trim(), days, start: Number(v('start').value), end: Number(v('end').value), businessRate: Number(v('bizRate').value) } : false,
      quietHours: v('quiet').value.trim() || 'none',
    };
    try { const r = await api('POST', '/api/bulk-jobs', body); toast(`Preparing job ${r.id.slice(0, 8)}… — it shows above.`); await draw(); } catch (x) { toast(x.message); }
  } },
    h('div', { class: 'row' },
      h('label', { style: 'display:flex;flex-direction:column;gap:4px;font-size:13px' }, 'Company ID', h('input', { name: 'companyId', inputmode: 'numeric', required: true, style: 'max-width:140px' })),
      h('label', { style: 'display:flex;flex-direction:column;gap:4px;font-size:13px' }, 'Also the company\'s own domains (optional)', h('input', { name: 'keep', placeholder: 'example.com, example.net', style: 'max-width:260px' })),
      h('label', { style: 'display:flex;flex-direction:column;gap:4px;font-size:13px' }, 'Only these domains (optional)', h('input', { name: 'only', placeholder: 'gmail.com, hotmail.com', style: 'max-width:260px' }))),
    h('div', { class: 'row' },
      h('label', { style: 'display:flex;flex-direction:column;gap:4px;font-size:13px' }, 'Created from', h('input', { name: 'from', type: 'date' })),
      h('label', { style: 'display:flex;flex-direction:column;gap:4px;font-size:13px' }, 'Created to', h('input', { name: 'to', type: 'date' })),
      h('label', { style: 'display:flex;flex-direction:column;gap:4px;font-size:13px' }, 'Canary', h('input', { name: 'canary', type: 'number', value: '25', min: '1', max: '1000', style: 'max-width:100px' }))),
    h('label', { style: 'display:flex;flex-direction:column;gap:4px;font-size:13px' }, 'Or exactly these contact IDs (optional — replaces the domain rule)', h('textarea', { name: 'contactIds', rows: 2, placeholder: '30012345, 30012346 …' })),
    h('label', { style: 'font-weight:500;display:flex;gap:6px;align-items:center' }, h('input', { name: 'noEmail', type: 'checkbox' }), 'Include contacts with no email address'),
    h('label', { style: 'font-weight:500;display:flex;gap:6px;align-items:center' }, h('input', { name: 'ticketsOk', type: 'checkbox' }), 'Inactivate contacts that are on tickets too (spam senders; the tickets stay as they are)'),
    h('div', { class: 'row', style: 'margin-top:8px' }, h('button', { type: 'submit' }, 'Prepare (nothing is written)'), h('span', { class: 'muted' }, 'Rates and business hours from the form above. Contacts on the company\'s own domains are kept; the primary contact and contacts with projects, contracts, opportunities, quotes, CIs or to-dos are always excluded. Review "By email domain" before approving.')));

  // When does the team work? Stacked per resource; people / via this MCP / integrations apart.
  const KIND_LABEL = { person: 'Person', mcp: 'Via this MCP', integration: 'Integration', unknown: 'Unknown' };
  const PALETTE = {
    person: ['#4f8cff', '#2bb3a3', '#7c6cf0', '#3fa34d', '#1f6fd1', '#5ec8e5', '#9b8cff', '#68c08a', '#8aa4c8'],
    mcp: ['#f0a030', '#e07b20', '#f5c060', '#c86a10', '#f0b878', '#d89040', '#f8d090', '#b05810', '#e0a868'],
    integration: ['#d65c5c', '#b84a7a', '#e07a8a', '#a04040', '#c87aa0', '#e89090', '#903060', '#d0a0a0', '#a87070'],
    unknown: ['#8a8f98', '#a0a4ab', '#6f747c', '#b8bbc0', '#5a5e66', '#c8cace', '#7c8088', '#9498a0', '#686c74'],
  };
  const kindBadge = (k) => h('span', { class: `badge ${k === 'person' ? 'ok' : k === 'mcp' ? 'warn' : k === 'integration' ? 'bad' : ''}`, style: 'font-size:11px' }, KIND_LABEL[k] || k);
  const hh = (n) => String(n).padStart(2, '0');
  const activity = h('div', { class: 'muted' }, 'Loading…');
  const drillBox = h('div');
  const view = { show: 'person' }; // person | all | mcp | integration
  let profile = null;
  const drill = (hour) => {
    drillBox.replaceChildren(h('p', { class: 'muted' }, 'Loading…'));
    api('GET', `/api/bulk-jobs/activity?hour=${hour}`).then((d) => {
      const tbl = (head, rows, numLast = true) => h('table', null, h('thead', null, h('tr', null, head.map((x, i) => h('th', numLast && i === head.length - 1 ? { class: 'num' } : null, x)))), h('tbody', null, rows.map((r) => h('tr', null, r.map((c, i) => h('td', numLast && i === r.length - 1 ? { class: 'num' } : null, c))))));
      drillBox.replaceChildren(
        h('div', { class: 'row', style: 'justify-content:space-between;margin-top:10px' }, h('strong', null, `${hh(d.hour)}:00–${hh(d.hour)}:59 (${d.tz}), last ${d.days} days`), h('button', { class: 'small secondary', onclick: () => drillBox.replaceChildren() }, 'Close')),
        h('div', { class: 'row', style: 'align-items:flex-start;gap:24px' },
          h('div', null, h('h3', null, 'What'), tbl(['Kind', 'Count'], d.byKind.map((x) => [x.kind, fmt(x.n)]))),
          h('div', null, h('h3', null, 'Day of week'), tbl(['Day', 'Count'], d.byDay.map((x) => [DAY_NAMES[x.dow], fmt(x.n)]))),
          h('div', null, h('h3', null, 'Who'), tbl(['Resource', 'Type', 'Count'], d.byWho.map((x) => [x.name, kindBadge(x.kind), fmt(x.n)])))),
        h('h3', null, 'Latest in this hour'),
        d.latest.length ? h('div', { class: 'table-wrap' }, tbl(['When', 'Ticket Number', 'Ticket Title', 'Company Name', 'Kind', 'Who', 'Type'],
          d.latest.map((x) => [x.at, x.ticketNumber || (x.ticketId ? `#${x.ticketId}` : ''), x.title || '', x.company || '', x.type, x.name, kindBadge(x.kind)]), false)) : h('p', { class: 'muted' }, 'Nothing in this hour.'));
    }).catch((x) => drillBox.replaceChildren(h('div', { class: 'error' }, x.message)));
  };
  const drawActivity = () => {
    const a = profile;
    if (a.source !== 'team activity' || !a.series) {
      // No mirror: this MCP's own traffic, one colour.
      const wd = a.weekdayAvgPerHour || []; const max = Math.max(1, ...wd.map((x) => x || 0));
      activity.replaceChildren(h('div', { style: 'display:flex;align-items:flex-end;gap:2px;height:70px' }, wd.map((x, i) => h('div', { title: `${hh(i)}:00 — ${x == null ? 'no data' : `${fmt(x)} calls/hour`}`, style: `flex:1;background:var(--muted, #888);opacity:0.85;height:${Math.max(2, Math.round(((x || 0) / max) * 70))}px` }))),
        h('p', { class: 'muted', style: 'font-size:13px' }, `Tool-call traffic through this MCP (no Postgres mirror for team activity).`));
      return;
    }
    const shown = a.series.filter((s) => view.show === 'all' || s.kind === view.show || (view.show === 'integration' && s.kind === 'unknown'));
    const colour = new Map(); const used = {};
    for (const s of a.series) { const p = PALETTE[s.kind] || PALETTE.unknown; colour.set(s.key, p[(used[s.kind] = (used[s.kind] ?? -1) + 1) % p.length]); }
    const totals = new Array(24).fill(0).map((_, i) => shown.reduce((t, s) => t + (s.weekday[i] || 0), 0));
    const max = Math.max(0.01, ...totals);
    const inWin = (i) => a.suggested && i >= a.suggested.start && i < a.suggested.end;
    const bars = h('div', { style: 'display:flex;align-items:flex-end;gap:2px;height:110px' }, totals.map((tot, i) => {
      const parts = shown.filter((s) => s.weekday[i] > 0).map((s) => h('div', { style: `background:${colour.get(s.key)};height:${(s.weekday[i] / tot) * 100}%` }));
      const tip = [`${hh(i)}:00 — ${fmt(Math.round(tot * 10) / 10)} records on an average weekday${view.show === 'person' ? `, ${a.peopleActivePerHour[i]} people active` : ''}`, ...shown.filter((s) => s.weekday[i] > 0).sort((x, y) => y.weekday[i] - x.weekday[i]).slice(0, 8).map((s) => `  ${s.label}: ${s.weekday[i]}`)].join('\n');
      return h('div', { onclick: () => drill(i), title: tip, style: `flex:1;cursor:pointer;display:flex;flex-direction:column-reverse;height:${Math.max(2, Math.round((tot / max) * 110))}px;outline:${inWin(i) ? '2px solid var(--accent, #4f8cff)' : 'none'};outline-offset:1px` }, parts);
    }));
    const tabs = ['person', 'mcp', 'integration', 'all'].map((k) => h('button', { class: `small ${view.show === k ? '' : 'secondary'}`, onclick: () => { view.show = k; drawActivity(); } }, { person: 'People', mcp: 'Via this MCP', integration: 'Integrations', all: 'Everything' }[k]));
    const legend = h('div', { class: 'row', style: 'flex-wrap:wrap;gap:10px;font-size:12px;margin-top:6px' }, shown.map((s) => h('span', { style: 'display:inline-flex;align-items:center;gap:4px' }, h('span', { style: `display:inline-block;width:10px;height:10px;border-radius:2px;background:${colour.get(s.key)}` }), `${s.label} (${fmt(s.total)})`)));
    activity.replaceChildren(
      h('div', { class: 'row', style: 'margin-bottom:8px' }, ...tabs),
      bars,
      h('div', { class: 'row', style: 'justify-content:space-between;font-size:12px' }, h('span', null, '00:00'), h('span', null, '12:00'), h('span', null, '23:00')),
      legend,
      h('p', { style: 'font-size:13px' }, a.suggested ? `People work ${hh(a.suggested.start)}:00–${hh(a.suggested.end)}:00 on weekdays (${a.tz}), outlined — use that as the business hours (the slower rate).` : 'No clear working hours in the data yet.', ' ',
        h('span', { class: 'muted' }, `Time entries and ticket notes on an average weekday, last ${a.days} days, ${fmt(a.events)} records, from the mirror. "Via this MCP" = written through this MCP (n8n, Nexus, ChatGPT), even when Autotask credits a person. Only people set the business hours.`)));
  };
  api('GET', '/api/bulk-jobs/activity').then((a) => { profile = a; drawActivity(); }).catch((x) => activity.replaceChildren(h('div', { class: 'error' }, x.message)));

  body.replaceChildren(
    h('h1', null, 'Bulk jobs'),
    h('p', { class: 'muted' }, 'Mass changes (e.g. inactivating tens of thousands of "Gmail" placeholder companies and their contacts) are prepared from the mirror, approved here, and pushed to Autotask by the server at a set pace — slower in business hours, a canary first, pausing itself on trouble. The console\'s read-only switch stops them too.'),
    list,
    isAdmin ? h('section', { class: 'panel' }, h('h2', null, 'New placeholder cleanup'), form) : null,
    isAdmin ? h('section', { class: 'panel' }, h('h2', null, 'Junk contacts on one company'), cform) : null,
    h('section', { class: 'panel' }, h('h2', null, 'When does the team work?'), activity, h('p', { class: 'muted', style: 'font-size:12px' }, 'Click an hour to see what is in it.'), drillBox));
  await draw();
  refreshTimer = setInterval(() => { if (document.visibilityState === 'visible') draw().catch(() => undefined); }, 10_000);
}

// ── requests: what the MCP can't do yet ───────────────────────────────────
const GAP_STATUS_LABEL = { open: 'Open', planned: 'Planned', built: 'Built', declined: 'Declined', duplicate: 'Duplicate' };
const GAP_SOURCE_LABEL = { agent: 'AI agent', console: 'Person', auto: 'Captured' };
const SUGGESTION_KIND = { fix: ['Fix a tool', 'bad'], build: ['Build a tool', 'warn'], mirror: ['Mirror', 'accent'], switch: ['Switch the caller', ''] };
async function requests(body) {
  const isAdmin = me.role === 'admin';
  const state = { status: 'open,planned', q: '', days: 7 };
  const content = h('div');
  /** What went straight to Autotask, why and for whom, as requests to add (db/direct-call-store.ts). */
  function directSuggestions(d, redraw) {
    const period = h('select', { style: 'width:auto', 'aria-label': 'Period', onchange: (e) => { state.days = Number(e.target.value); redraw().catch((x) => toast(x.message)); } }, [1, 7, 30, 90].map((n) => h('option', { value: String(n) }, n === 1 ? 'Last 24 h' : `Last ${n} days`)));
    period.value = String(d.days);
    return [
      h('div', { class: 'row', style: 'justify-content:space-between;margin-top:22px' }, h('h3', { style: 'margin:0' }, 'Suggested from direct Autotask calls'), period),
      h('p', { class: 'muted' }, `${fmt(d.totals.raw)} raw request(s) and ${fmt(d.totals.live)} reads the mirror could not answer${d.recordingSince ? `, recorded since ${when(d.recordingSince)}` : ''}. Recorded: the kind of request, field names, the caller, the reason and Autotask's last error. Never the values sent or the answers.`),
      d.suggestions.length ? h('div', { class: 'table-wrap' }, h('table', null,
        h('thead', null, h('tr', null, h('th', null, 'Suggestion'), h('th', { class: 'num' }, 'Calls'), h('th', { class: 'num' }, 'Failed'), h('th', null, 'Who'), h('th', null, 'Last'), h('th', null, ''))),
        h('tbody', null, d.suggestions.map((u) => h('tr', null,
          h('td', null, h('span', { class: `badge ${SUGGESTION_KIND[u.kind][1]}`, style: 'margin-right:6px' }, SUGGESTION_KIND[u.kind][0]), h('strong', null, u.title),
            h('div', { class: 'muted', style: 'font-size:13px;margin-top:2px' }, u.detail),
            u.lastError ? h('div', { class: 'mono muted', style: 'font-size:12px;overflow-wrap:anywhere' }, u.lastError) : null),
          h('td', { class: 'num' }, fmt(u.calls)), h('td', { class: 'num' }, u.errors ? h('span', { class: 'badge bad' }, fmt(u.errors)) : '0'),
          h('td', { class: 'muted' }, u.apps.slice(0, 3).map((c) => h('div', null, `${c.app} × ${fmt(c.calls)}`))),
          h('td', { class: 'muted' }, ago(u.lastAt)),
          h('td', null, u.request ? h('span', { class: 'badge' }, `#${u.request.id} ${GAP_STATUS_LABEL[u.request.status] || u.request.status}`) : h('button', { class: 'small', onclick: async () => {
            try {
              const x = await api('POST', '/api/gaps', { title: u.title, detail: `${u.detail} ${u.calls} call(s), ${u.errors} failed, last ${d.days} day(s). From: ${u.apps.map((c) => `${c.app} (${c.calls})`).join(', ')}.${u.lastError ? ` Last error: ${u.lastError}` : ''}`, toolTried: u.toolTried || undefined, dedupeKey: u.key, priority: u.kind === 'fix' ? 'high' : 'normal' });
              toast(`Added request #${x.id}.`); await redraw();
            } catch (x) { toast(x.message); }
          } }, 'Add as request')))))))
        : h('p', { class: 'muted' }, 'Nothing to suggest in this period.'),
      d.reasons.length ? h('details', { style: 'margin-top:10px' }, h('summary', null, 'Why reads went to Autotask'),
        h('table', null, h('tbody', null, d.reasons.map((x) => h('tr', null, h('td', null, x.label), h('td', { class: 'num' }, fmt(x.calls))))))) : null,
    ];
  }
  async function draw() {
    const qs = new URLSearchParams({ days: String(state.days), ...(state.status ? { status: state.status } : {}), ...(state.q ? { q: state.q } : {}) });
    const r = await api('GET', `/api/gaps?${qs}`);
    if (!r.available) { content.replaceChildren(h('p', { class: 'muted' }, 'Needs Postgres (MCP_PG_ENABLED) — requests are stored there.')); return; }
    const statusBadgeOf = (s) => h('span', { class: `badge ${s === 'open' ? 'warn' : s === 'built' ? 'ok' : s === 'planned' ? 'accent' : ''}` }, GAP_STATUS_LABEL[s] || s);
    const edit = (g) => {
      if (!isAdmin) return statusBadgeOf(g.status);
      const sel = h('select', { 'aria-label': `Status of request ${g.id}`, onchange: async (e) => {
        try {
          const resolution = ['built', 'declined', 'duplicate'].includes(e.target.value) ? prompt(e.target.value === 'built' ? 'Which tool / release covers it?' : 'Why? (shown to whoever reported it)', g.resolution || '') : undefined;
          await api('PATCH', `/api/gaps/${g.id}`, { status: e.target.value, ...(resolution != null ? { resolution } : {}) }); toast('Saved.'); await draw();
        } catch (x) { toast(x.message); }
      } }, ...r.statuses.map((s) => h('option', { value: s }, GAP_STATUS_LABEL[s] || s)));
      sel.value = g.status;
      const pri = h('select', { 'aria-label': `Priority of request ${g.id}`, onchange: async (e) => { try { await api('PATCH', `/api/gaps/${g.id}`, { priority: e.target.value }); toast('Saved.'); await draw(); } catch (x) { toast(x.message); } } },
        ...r.priorities.map((p) => h('option', { value: p }, p)));
      pri.value = g.priority;
      return h('div', { class: 'row' }, sel, pri);
    };
    content.replaceChildren(
      h('div', { class: 'row', style: 'margin-bottom:10px' }, ...r.statuses.map((s) => h('span', { class: 'badge' }, `${GAP_STATUS_LABEL[s]}: ${r.counts[s] || 0}`))),
      r.gaps.length ? h('div', { class: 'table-wrap' }, h('table', null,
        h('thead', null, h('tr', null, h('th', null, 'Request'), h('th', null, 'From'), h('th', { class: 'num' }, 'Times'), h('th', null, 'Last'), h('th', null, isAdmin ? 'Status / priority' : 'Status'))),
        h('tbody', null, r.gaps.map((g) => h('tr', null,
          h('td', null, h('strong', null, `#${g.id} ${g.title}`), g.priority === 'high' ? h('span', { class: 'badge bad', style: 'margin-left:6px' }, 'high') : null,
            g.detail ? h('div', { class: 'muted', style: 'font-size:13px;margin-top:2px;white-space:pre-wrap' }, g.detail) : null,
            g.toolTried ? h('div', { class: 'mono muted', style: 'font-size:12px' }, `tried: ${g.toolTried}`) : null,
            g.resolution ? h('div', { style: 'font-size:13px;margin-top:2px' }, `→ ${g.resolution}`) : null),
          h('td', null, h('span', { class: 'badge' }, GAP_SOURCE_LABEL[g.source] || g.source), g.reporter ? h('div', { class: 'muted mono', style: 'font-size:12px' }, g.reporter) : null),
          h('td', { class: 'num' }, fmt(g.occurrences)),
          h('td', { class: 'muted' }, ago(g.lastSeen)),
          h('td', null, edit(g))))))) : h('p', { class: 'muted' }, 'Nothing here.'),
      ...(r.direct ? directSuggestions(r.direct, draw) : [
        h('h3', { style: 'margin-top:22px' }, 'Seen by the server, not reported yet'),
        h('p', { class: 'muted' }, 'raw_request calls in the last 7 days that no tool covers — clients doing it the hard way. Add one as a request to build a tool for it.'),
        r.uncovered.length ? h('table', null,
          h('thead', null, h('tr', null, h('th', null, 'Request'), h('th', { class: 'num' }, 'Calls'), h('th', { class: 'num' }, 'Failed'), h('th', null, 'Who'), h('th', null, ''))),
          h('tbody', null, r.uncovered.map((u) => h('tr', null,
            h('td', { class: 'mono' }, u.shape), h('td', { class: 'num' }, fmt(u.calls)), h('td', { class: 'num' }, u.errors ? h('span', { class: 'badge bad' }, fmt(u.errors)) : '0'),
            h('td', { class: 'muted' }, u.callers.slice(0, 3).map((c) => h('div', { class: 'mono' }, `${c.caller} × ${fmt(c.count)}`))),
            h('td', null, h('button', { class: 'small', onclick: async () => {
              try { await api('POST', '/api/gaps', { title: `Build a tool for ${u.shape}`, detail: `Clients call raw_request ${u.shape} (${u.calls} call(s), ${u.errors} failed, last 7 days) and no tool covers it.`, toolTried: 'autotask_raw_request', dedupeKey: `raw:${u.shape}` }); toast('Added to requests.'); await draw(); } catch (x) { toast(x.message); }
            } }, 'Add as request'))))))
          : h('p', { class: 'muted' }, 'None — every raw_request shape seen has a tool.')]));
  }
  const title = h('input', { type: 'text', placeholder: 'What is missing? e.g. "Delete a contract charge"', style: 'flex:1;min-width:240px' });
  const detail = h('textarea', { rows: 2, placeholder: 'What were you trying to do, and what happened? (optional)', style: 'width:100%;margin-top:6px' });
  const add = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    try { const x = await api('POST', '/api/gaps', { title: title.value, detail: detail.value || undefined }); toast(x.created ? `Added request #${x.id}.` : `Already requested (#${x.id}) — counted again.`); title.value = ''; detail.value = ''; await draw(); } catch (x) { toast(x.message); }
  } }, h('div', { class: 'row' }, title, h('button', { type: 'submit' }, 'Add request')), detail);
  const statusSel = h('select', { style: 'max-width:200px', onchange: (e) => { state.status = e.target.value; draw(); } },
    h('option', { value: 'open,planned' }, 'Open + planned'), h('option', { value: 'open' }, 'Open'), h('option', { value: 'planned' }, 'Planned'), h('option', { value: 'built' }, 'Built'), h('option', { value: 'declined,duplicate' }, 'Declined / duplicate'), h('option', { value: '' }, 'All'));
  const search = h('input', { type: 'text', placeholder: 'Search…', style: 'max-width:220px', oninput: (e) => { state.q = e.target.value.trim(); clearTimeout(search._t); search._t = setTimeout(draw, 250); } });
  body.replaceChildren(
    h('h1', null, 'Requests'),
    h('p', { class: 'muted' }, 'What the MCP can\'t do yet, so it can be built: reported by AI agents (autotask_report_gap — e.g. ChatGPT when no tool fits), added here by people, or captured by the server (a client called a tool that doesn\'t exist). The same request again counts another time instead of a new row.'),
    h('section', { class: 'panel' }, h('h2', null, 'Add a request'), add),
    h('section', { class: 'panel' }, h('div', { class: 'row', style: 'margin-bottom:10px' }, statusSel, search), content));
  await draw();
}

// ── settings ──────────────────────────────────────────────────────────────
async function settings(body) {
  const isAdmin = me.role === 'admin';
  const draw = (list) => {
    const groups = {};
    for (const s of list) (groups[s.group] = groups[s.group] || []).push(s);
    const save = async (key, payload) => {
      try { draw((await api('PUT', `/api/settings/${encodeURIComponent(key)}`, payload)).settings); toast('Saved.'); }
      catch (x) { toast(x.message); draw((await api('GET', '/api/settings')).settings); }
    };
    const control = (s) => {
      const off = !isAdmin || !s.available || !!s.lockedByPlan;
      if (s.type === 'boolean') {
        return h('label', { class: 'switch', title: s.value ? 'On' : 'Off' },
          h('input', { type: 'checkbox', checked: !!s.value, disabled: off, 'aria-label': s.label, onchange: (e) => {
            if (s.key === 'tools.writesEnabled' && !e.target.checked && !confirm('Switch every agent to read-only? Creates, updates and deletes will be refused until you switch this back on.')) { e.target.checked = true; return; }
            save(s.key, { value: e.target.checked });
          } }), h('span'));
      }
      if (s.type === 'lines') {
        const ta = h('textarea', { rows: '4', disabled: off, 'aria-label': s.label, placeholder: 'pattern=name, one per line' });
        ta.value = (s.value || []).join('\n');
        return [ta, isAdmin ? h('button', { class: 'small', disabled: off, onclick: () => save(s.key, { value: ta.value.split('\n') }) }, 'Save') : null];
      }
      if (s.type === 'integer') {
        const inp = h('input', { type: 'number', value: String(s.value), min: s.min, max: s.max, disabled: off, 'aria-label': s.label });
        return [inp, isAdmin ? h('button', { class: 'small', disabled: off, onclick: () => save(s.key, { value: Number(inp.value) }) }, 'Save') : null];
      }
      return null;
    };
    const checks = (s) => {
      if (s.type !== 'string[]') return null;
      const boxes = (s.choices || []).map((c) => h('label', null, h('input', { type: 'checkbox', value: c, checked: s.value.includes(c), disabled: !isAdmin }), (s.choiceLabels && s.choiceLabels[c]) || c.replace(/_/g, ' ')));
      return h('div', { class: 'checks' }, boxes, isAdmin ? h('div', null, h('button', { class: 'small', onclick: () => {
        const v = boxes.map((b) => b.querySelector('input')).filter((i) => i.checked).map((i) => i.value);
        save(s.key, { value: v });
      } }, s.choiceLabels ? 'Save' : 'Save groups')) : null);
    };
    body.replaceChildren(
      h('h1', null, 'Settings'),
      isAdmin ? h('p', { class: 'muted' }, 'Changes apply immediately, with no restart, and are recorded in the activity log. The default for each setting comes from the server’s environment file.')
        : h('div', { class: 'banner' }, 'You have read-only access. An administrator can change these.'),
      ...Object.entries(groups).map(([g, items]) => h('section', { class: 'panel' }, h('h2', null, g), items.map((s) =>
        h('div', { class: 'setting' },
          h('div', null,
            h('div', null, h('strong', null, s.label), ' ', !s.available ? h('span', { class: 'badge' }, 'Not running') : s.overridden ? h('span', { class: 'badge accent' }, 'Changed') : null),
            h('div', { class: 'desc' }, s.description),
            s.lockedByPlan ? h('div', { class: 'desc', style: 'color:var(--warn)' }, s.lockedByPlan, ' ', h('a', { href: '#/plan' }, 'Choose a plan')) : null,
            h('div', { class: 'meta' }, `Default: ${Array.isArray(s.default) ? (s.default.join(', ') || 'none') : String(s.default)}`,
              s.overridden && isAdmin ? [' · ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); save(s.key, { reset: true }); } }, 'reset to default')] : null)),
          h('div', { class: 'control' }, control(s)),
          checks(s))))));
  };
  draw((await api('GET', '/api/settings')).settings);
}

// ── users ─────────────────────────────────────────────────────────────────
function showPassword(title, username, password) {
  const dlg = h('dialog', null,
    h('h2', null, title),
    h('p', null, `Give this temporary password to `, h('strong', null, username), '. It is shown only once; they will choose their own at first sign-in.'),
    h('div', { class: 'secret' }, password),
    h('div', { class: 'row' },
      h('button', { class: 'primary', onclick: async () => { try { await navigator.clipboard.writeText(password); toast('Copied.'); } catch { toast('Copy failed — select the text instead.'); } } }, 'Copy'),
      h('button', { onclick: () => { dlg.close(); dlg.remove(); } }, 'Done')));
  document.body.append(dlg);
  dlg.showModal();
}

// ── notifications (Discord / Teams / Slack / JSON webhooks) ─────────────────
const SEVERITY_BADGE = { critical: 'bad', warning: 'warn', info: 'ok' };
async function notifications(body) {
  const isAdmin = me.role === 'admin';
  const act = async (fn, ok) => { try { const r = await fn(); toast((r && r.message) || ok); await draw(); } catch (x) { toast(x.message); } };
  async function draw() {
    const r = await api('GET', '/api/notifications');
    const kindLabel = Object.fromEntries(r.kinds.map((k) => [k.kind, k.label]));
    const eventBoxes = (selected, onchange, idPrefix) => h('div', { class: 'checks' }, r.events.map((ev) => {
      const id = `${idPrefix}-${ev.type}`;
      return h('label', { for: id, style: 'display:flex;gap:8px;align-items:center;font-weight:400;margin:2px 0' },
        h('input', { type: 'checkbox', id, value: ev.type, checked: selected.includes(ev.type), disabled: !isAdmin, onchange }),
        h('span', { class: `badge ${SEVERITY_BADGE[ev.severity] || ''}` }, ev.severity), ev.label);
    }));
    const picked = (box) => [...box.querySelectorAll('input[type=checkbox]:checked')].map((i) => i.value);

    // Add form (admins)
    let add = null;
    if (isAdmin) {
      const name = h('input', { type: 'text', id: 'nn', placeholder: 'e.g. #ops-alerts', maxlength: 60, required: true });
      const kind = h('select', { id: 'nk' }, r.kinds.map((k) => h('option', { value: k.kind }, k.label)));
      const help = h('p', { class: 'muted', style: 'margin:6px 0 0' });
      const url = h('input', { type: 'text', inputmode: 'url', id: 'nw', placeholder: 'https://…', autocomplete: 'off', spellcheck: 'false', required: true });
      const secret = h('input', { type: 'password', id: 'ns', placeholder: 'optional, 16+ characters', autocomplete: 'new-password' });
      const secretRow = h('div', { style: 'min-width:220px' }, h('label', { for: 'ns' }, 'Signing secret'), secret);
      const syncKind = () => { const k = r.kinds.find((x) => x.kind === kind.value); help.textContent = k ? `Where to get the URL: ${k.help}` : ''; secretRow.style.display = kind.value === 'generic' ? '' : 'none'; };
      kind.addEventListener('change', syncKind); syncKind();
      const evs = eventBoxes(['auth.held', 'auth.paused', 'backpressure.stop', 'operation.partial', 'shadow.verify_failed'], null, 'new');
      const err = h('p', { class: 'error', role: 'alert' });
      add = h('form', { class: 'panel', onsubmit: async (e) => {
        e.preventDefault(); err.textContent = '';
        try {
          await api('POST', '/api/notifications', { name: name.value.trim(), kind: kind.value, url: url.value.trim(), events: picked(evs), ...(kind.value === 'generic' && secret.value ? { secret: secret.value } : {}) });
          toast('Channel added — use "Send test" to check it.'); await draw();
        } catch (x) { err.textContent = x.message; }
      } },
        h('h2', null, 'Add a channel'),
        h('div', { class: 'row', style: 'align-items:flex-end' },
          h('div', { style: 'flex:1;min-width:180px' }, h('label', { for: 'nn' }, 'Name'), name),
          h('div', { style: 'min-width:200px' }, h('label', { for: 'nk' }, 'Type'), kind)),
        h('div', { style: 'margin-top:8px' }, h('label', { for: 'nw' }, 'Webhook URL'), url, help),
        h('div', { class: 'row', style: 'margin-top:8px' }, secretRow),
        h('h3', null, 'Send these events'), evs,
        h('div', { class: 'row', style: 'margin-top:8px' }, h('button', { class: 'primary', type: 'submit' }, 'Add channel')),
        h('p', { class: 'muted', style: 'margin-top:8px' }, 'The URL is stored on the server and never shown again in full. Each event is sent at most once per 15 minutes per channel.'), err);
    }

    const list = r.channels.map((c) => {
      const evs = eventBoxes(c.events, isAdmin ? () => act(() => api('PUT', `/api/notifications/${c.id}`, { events: picked(evs) }), 'Saved.') : null, `c${c.id.slice(0, 8)}`);
      const st = c.status || {};
      return h('section', { class: 'panel' },
        h('div', { class: 'row', style: 'justify-content:space-between;align-items:center' },
          h('div', null, h('h2', { style: 'margin:0' }, c.name, ' ', h('span', { class: 'badge' }, kindLabel[c.kind] || c.kind), ' ', c.enabled ? h('span', { class: 'badge ok' }, 'On') : h('span', { class: 'badge' }, 'Off')),
            h('div', { class: 'muted mono', style: 'margin-top:4px' }, c.url, c.hasSecret ? ' · signed' : '')),
          isAdmin ? h('div', { class: 'row' },
            h('button', { class: 'small primary', onclick: () => act(() => api('POST', `/api/notifications/${c.id}/test`, {})) }, 'Send test'),
            h('button', { class: 'small', onclick: () => act(() => api('PUT', `/api/notifications/${c.id}`, { enabled: !c.enabled }), c.enabled ? 'Turned off.' : 'Turned on.') }, c.enabled ? 'Turn off' : 'Turn on'),
            h('button', { class: 'small', onclick: () => { const u = prompt(`New webhook URL for "${c.name}"`); if (u) act(() => api('PUT', `/api/notifications/${c.id}`, { url: u.trim() }), 'URL changed.'); } }, 'Change URL'),
            h('button', { class: 'small danger', onclick: () => confirm(`Delete the channel "${c.name}"?`) && act(() => api('DELETE', `/api/notifications/${c.id}`), 'Deleted.') }, 'Delete')) : null),
        h('p', { class: 'muted', style: 'margin:8px 0' },
          `Sent ${st.sent || 0}${st.lastSentAt ? ` · last ${ago(st.lastSentAt)} (${st.lastEvent})` : ''}`,
          st.lastError ? h('span', { class: 'error' }, ` · last failure ${ago(st.lastErrorAt)}: ${st.lastError}`) : null),
        evs);
    });
    // replaceChildren doesn't skip null or flatten arrays (h() does) — filter first.
    body.replaceChildren(...[
      h('h1', null, 'Notifications'),
      h('p', { class: 'muted' }, 'Post an alert to Discord, Microsoft Teams, Slack or any JSON webhook when something trips: the Autotask login is paused or held, Autotask says stop (usage ≥ 90%, 429), the mirror fails a sync or its consistency check, an n8n write fails half-way, or tools start failing. Checked every 20 seconds; a condition that persists is reported once.'),
      isAdmin ? null : h('div', { class: 'banner' }, 'Read-only: an administrator manages the channels.'),
      add,
      ...(list.length ? list : [h('section', { class: 'panel' }, h('p', { class: 'muted' }, 'No channels yet.'))]),
    ].filter(Boolean));
  }
  await draw();
}

// Service changes: Kaseya's changes to the products we pay for (price, terms, limits, retention, features), logged by
// hand from wherever the notice showed up — or from new release notes — with what we did about each: acknowledged,
// objected, or submitted to the vendor (case number), and their answer. Reminders go out before the effective date.
async function serviceChanges(body) {
  const act = async (fn, ok) => { try { const r = await fn(); toast((r && r.message) || ok); await draw(); } catch (x) { toast(x.message); } };
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const plusDays = (day, n) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const daysLeft = (day) => Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today()}T00:00:00Z`)) / 86400000);
  const money = (n) => Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const SOURCE = { in_app: 'In-app notice', email: 'Email', release_notes: 'Release notes', teams: 'Teams message', other: 'Other' };
  const STATUS = { open: ['Open', 'warn'], acknowledged: ['Acknowledged', ''], objected: ['Objected', 'bad'], submitted: ['Submitted', 'ok'] };
  const OUTCOME = { kept: ['Vendor kept the change', ''], reversed: ['Reversed / exception for us', 'ok'], credited: ['Credited', 'ok'] };
  const PRODUCTS = ['IT Glue', 'Autotask', 'Datto RMM', 'Kaseya Quote Manager', 'ConnectBooster', 'myITprocess', 'KaseyaOne'];
  const box = (style = '') => ({ style: `margin:8px 0;padding:10px 12px;border:1px solid var(--border);border-radius:var(--radius);${style}` });
  const field = (label, el, style = '') => h('div', { style }, h('label', null, label), el);
  // Read a file (picked, dropped or pasted) and add it to a change.
  const readAsData = (file) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(new Error('Could not read the file.')); r.readAsDataURL(file); });
  const upload = async (id, file) => {
    if (file.size > 5 * 1024 * 1024) throw new Error(`${file.name || 'The file'} is over 5 MB.`);
    return api('POST', `/api/changes/${id}/files`, { name: file.name || 'screenshot.png', data: await readAsData(file) });
  };
  // A paste / drop / pick zone that collects files until the form is saved.
  const fileZone = (files) => {
    const list = h('div', { class: 'muted', style: 'font-size:12px;margin-top:4px' });
    const show = () => fill(list, files.length ? `To attach: ${files.map((f) => f.name || 'pasted screenshot').join(', ')}` : '');
    const add = (fl) => { for (const f of fl) if (/^image\/|^application\/pdf$/.test(f.type)) files.push(f); show(); };
    const pick = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp,application/pdf', multiple: true, onchange: (e) => add(e.target.files) });
    const zone = h('div', { tabindex: 0, style: 'padding:12px;border:1px dashed var(--border);border-radius:var(--radius);text-align:center;cursor:text',
      onpaste: (e) => { add([...(e.clipboardData?.files || [])]); e.preventDefault(); },
      ondragover: (e) => e.preventDefault(), ondrop: (e) => { e.preventDefault(); add(e.dataTransfer.files); } },
    'Click here and paste a screenshot (Ctrl+V / ⌘V), drop a file, or ', pick);
    return h('div', null, zone, list);
  };

  // The notice's details: a new change (x null) or an edit.
  const detailsForm = (slot, x, save) => {
    const product = h('input', { type: 'text', maxlength: 80, value: x?.product || '', list: 'chgproducts', placeholder: 'e.g. IT Glue', 'aria-label': 'Product' });
    const title = h('input', { type: 'text', maxlength: 200, value: x?.title || '', placeholder: 'e.g. Retention policy update', 'aria-label': 'Title' });
    const notice = h('input', { type: 'date', value: x?.noticeDate || today(), max: today(), 'aria-label': 'Notice date', style: 'width:auto' });
    const effective = h('input', { type: 'date', value: x ? (x.effectiveDate || '') : plusDays(today(), 30), 'aria-label': 'Effective date', style: 'width:auto' });
    let effTouched = !!x;
    effective.addEventListener('input', () => { effTouched = true; });
    notice.addEventListener('change', () => { if (!effTouched && notice.value) effective.value = plusDays(notice.value, 30); });
    const source = h('select', { 'aria-label': 'Source', style: 'width:auto' }, Object.entries(SOURCE).map(([v, t]) => h('option', { value: v, selected: (x?.source || 'in_app') === v ? true : null }, t)));
    const link = h('input', { type: 'text', inputmode: 'url', maxlength: 1000, value: x?.link || '', placeholder: 'https://… (optional)', 'aria-label': 'Link' });
    const summary = h('textarea', { rows: 4, maxlength: 8000, style: 'width:100%', 'aria-label': 'Summary', placeholder: 'What changes, in the vendor\'s words or yours' }); summary.value = x?.summary || '';
    const impact = h('textarea', { rows: 3, maxlength: 8000, style: 'width:100%', 'aria-label': 'Our impact', placeholder: 'What it means for us: which integrations, clients or contracts it touches' }); impact.value = x?.impact || '';
    const files = [];
    const err = h('p', { class: 'error', role: 'alert', style: 'margin:4px 0 0' });
    const submit = async (e) => {
      e.preventDefault();
      if (!product.value.trim() || !title.value.trim()) { err.textContent = 'Product and title are needed.'; return; }
      try {
        const r = await save({ product: product.value, title: title.value, noticeDate: notice.value, effectiveDate: effective.value, source: source.value, link: link.value, summary: summary.value, impact: impact.value });
        const id = r.change?.id ?? x?.id;
        for (const f of files) await upload(id, f);
        toast(r.message || 'Saved.');
        await draw();
      } catch (ex) { err.textContent = ex.message; }
    };
    fill(slot, h('form', { ...box(), onsubmit: submit },
      h('div', { class: 'row', style: 'gap:10px;flex-wrap:wrap;align-items:flex-end' },
        field('Product', product, 'min-width:200px'), field('Title', title, 'flex:1;min-width:260px')),
      h('div', { class: 'row', style: 'gap:10px;flex-wrap:wrap;align-items:flex-end;margin-top:6px' },
        field('Notice date', notice), field('Takes effect', effective), field('Where we saw it', source), field('Link', link, 'flex:1;min-width:240px')),
      h('label', { style: 'margin-top:6px' }, 'Summary'), summary,
      h('label', { style: 'margin-top:6px' }, 'Our impact'), impact,
      h('label', { style: 'margin-top:6px' }, x ? 'Add screenshots' : 'Screenshot of the notice'), fileZone(files),
      err,
      h('div', { class: 'row', style: 'margin-top:6px;gap:6px' },
        h('button', { class: 'small primary', type: 'submit' }, x ? 'Save' : 'Log change'),
        h('button', { class: 'small secondary', type: 'button', onclick: () => fill(slot) }, 'Cancel'))));
    (x ? summary : product).focus();
  };

  // What we did: acknowledged / objected / submitted (case number required) — and the vendor's answer.
  const actionForm = (slot, c, status) => {
    const needsRef = status === 'submitted';
    const ref = h('input', { type: 'text', maxlength: 120, value: c.caseRef || '', placeholder: needsRef ? 'required' : 'optional', 'aria-label': 'Case number', style: 'min-width:160px' });
    const on = h('input', { type: 'date', value: c.submittedOn || today(), max: today(), 'aria-label': 'Date', style: 'width:auto' });
    const note = h('input', { type: 'text', maxlength: 2000, value: c.actionNote || '', placeholder: 'optional', 'aria-label': 'Note', style: 'min-width:220px;flex:1' });
    const withRef = status === 'submitted' || status === 'objected';
    const outcome = withRef ? h('select', { 'aria-label': 'Outcome', style: 'width:auto' }, [['', 'Waiting for the vendor'], ...Object.entries(OUTCOME).map(([v, [t]]) => [v, t])].map(([v, t]) => h('option', { value: v, selected: (c.outcome || '') === v ? true : null }, t))) : null;
    const amount = withRef ? h('input', { type: 'number', min: 0, step: '0.01', value: c.creditAmount == null ? '' : String(c.creditAmount), placeholder: 'e.g. 125.00', 'aria-label': 'Credit amount', style: 'width:130px' }) : null;
    const amountBox = withRef ? field('Credit amount', amount) : null;
    const showAmount = () => { if (amountBox) amountBox.style.display = outcome.value === 'credited' ? '' : 'none'; };
    if (outcome) { outcome.addEventListener('change', showAmount); showAmount(); }
    const err = h('p', { class: 'error', role: 'alert', style: 'margin:4px 0 0' });
    const submit = async (e) => {
      e.preventDefault();
      if (needsRef && !ref.value.trim()) { err.textContent = 'Enter the case number the vendor gave it.'; ref.focus(); return; }
      try {
        const r = await api('POST', `/api/changes/${c.id}/action`, { status, caseRef: ref.value, submittedOn: on.value, note: note.value, outcome: outcome ? outcome.value : '', creditAmount: outcome && outcome.value === 'credited' ? amount.value : '' });
        toast(r.message); await draw();
      } catch (ex) { err.textContent = ex.message; }
    };
    fill(slot, h('form', { ...box(), onsubmit: submit },
      h('div', { class: 'row', style: 'gap:10px;align-items:flex-end;flex-wrap:wrap' },
        withRef ? field(needsRef ? 'Case number' : 'Case number / reference', ref) : null,
        withRef ? field(status === 'submitted' ? 'Submitted on' : 'Objected on', on) : null,
        outcome ? field('Outcome', outcome) : null, amountBox,
        field('Note', note, 'flex:1;min-width:220px')),
      err,
      h('div', { class: 'row', style: 'margin-top:6px;gap:6px' },
        h('button', { class: 'small primary', type: 'submit' }, { submitted: 'Mark as submitted', objected: 'Mark as objected', acknowledged: 'Acknowledge' }[status] || 'Save'),
        h('button', { class: 'small secondary', type: 'button', onclick: () => fill(slot) }, 'Cancel'))));
    (withRef ? ref : note).focus();
  };

  const changeCard = (c) => {
    const slot = h('div');
    const [st, stCls] = STATUS[c.status] || [c.status, ''];
    const left = c.effectiveDate ? daysLeft(c.effectiveDate) : null;
    const when = c.effectiveDate ? (left > 1 ? `takes effect in ${left} days (${c.effectiveDate})` : left === 1 ? `takes effect tomorrow (${c.effectiveDate})` : left === 0 ? 'takes effect today' : `in effect since ${c.effectiveDate}`) : 'no effective date';
    const urgent = c.status === 'open' && left != null && left <= 7;
    return h('section', { class: 'panel' },
      h('div', { class: 'row', style: 'gap:8px;align-items:center;flex-wrap:wrap' },
        h('h2', { style: 'margin:0' }, `${c.product}: ${c.title}`),
        h('span', { class: `badge ${stCls}` }, c.status === 'submitted' && c.caseRef ? `Submitted — case #${c.caseRef}, ${c.submittedOn}` : c.status === 'objected' ? `Objected${c.caseRef ? ` — case #${c.caseRef}` : ''}${c.submittedOn ? `, ${c.submittedOn}` : ''}` : st),
        c.outcome ? h('span', { class: `badge ${OUTCOME[c.outcome]?.[1] || ''}` }, c.outcome === 'credited' && c.creditAmount != null ? `Credited ${money(c.creditAmount)}` : OUTCOME[c.outcome]?.[0] || c.outcome) : null),
      h('p', { class: 'muted', style: 'margin:4px 0' },
        `Notice ${c.noticeDate} · `, h('span', { style: urgent ? 'color:var(--warn);font-weight:600' : '' }, when),
        ` · ${SOURCE[c.source] || c.source}`, c.link ? [' · ', h('a', { href: c.link, target: '_blank', rel: 'noopener noreferrer' }, 'link')] : null,
        ` · logged by ${c.createdBy} ${new Date(c.createdAt).toLocaleDateString()}`, c.actedBy ? ` · ${c.status} by ${c.actedBy} ${new Date(c.actedAt).toLocaleDateString()}` : ''),
      c.summary ? h('p', { style: 'white-space:pre-wrap;margin:6px 0' }, c.summary) : null,
      c.impact ? h('div', { style: 'margin:6px 0' }, h('strong', null, 'Our impact: '), h('span', { style: 'white-space:pre-wrap' }, c.impact)) : null,
      c.actionNote ? h('p', { class: 'muted', style: 'margin:4px 0' }, `Note: ${c.actionNote}`) : null,
      c.files.length ? h('div', { class: 'row', style: 'gap:8px;flex-wrap:wrap;margin:6px 0' }, c.files.map((f) => {
        const url = `/api/changes/${c.id}/files/${f.id}`;
        return h('div', { style: 'text-align:center;font-size:12px' },
          h('a', { href: url, target: '_blank', rel: 'noopener' }, f.mime.startsWith('image/') ? h('img', { src: url, alt: f.name, style: 'max-width:220px;max-height:140px;border:1px solid var(--border);border-radius:6px;display:block' }) : f.name),
          h('button', { class: 'small secondary', type: 'button', style: 'margin-top:2px', onclick: () => confirm(`Remove ${f.name}?`) && act(() => api('DELETE', url)) }, 'Remove'));
      })) : null,
      h('div', { class: 'row', style: 'gap:6px;margin-top:6px;flex-wrap:wrap' },
        c.status !== 'acknowledged' ? h('button', { class: 'small', type: 'button', onclick: () => actionForm(slot, c, 'acknowledged') }, 'Acknowledge') : null,
        h('button', { class: 'small', type: 'button', onclick: () => actionForm(slot, c, 'objected') }, c.status === 'objected' ? 'Edit objection' : 'Object'),
        h('button', { class: `small ${c.status === 'open' ? 'primary' : ''}`, type: 'button', onclick: () => actionForm(slot, c, 'submitted') }, c.status === 'submitted' ? 'Edit submission' : 'Submit to Kaseya'),
        c.status !== 'open' ? h('button', { class: 'small secondary', type: 'button', onclick: () => confirm('Back to open? The case number and outcome are cleared (the activity log keeps them).') && act(() => api('POST', `/api/changes/${c.id}/action`, { status: 'open' })) }, 'Reopen') : null,
        h('button', { class: 'small secondary', type: 'button', onclick: () => detailsForm(slot, c, (v) => api('PUT', `/api/changes/${c.id}`, v)) }, 'Edit details / add screenshot'),
        h('button', { class: 'small secondary', type: 'button', onclick: () => confirm(`Remove "${c.title}"? Logged by mistake only — the activity log keeps a record.`) && act(() => api('DELETE', `/api/changes/${c.id}`)) }, 'Remove')),
      slot);
  };

  async function draw() {
    const r = await api('GET', '/api/changes');
    const s = r.settings;
    const names = [...new Set([...PRODUCTS, ...Object.values(s.productNames || {}), ...r.changes.map((c) => c.product)])];
    const logSlot = h('div');
    const open = r.changes.filter((c) => c.status === 'open');

    // ── possible changes: new release notes for the ticked products ──
    const releasesPanel = h('section', { class: 'panel' },
      h('div', { class: 'row', style: 'gap:8px;align-items:center;flex-wrap:wrap' },
        h('h2', { style: 'margin:0' }, 'Possible changes', r.releases.length ? [' ', h('span', { class: 'badge warn' }, `${r.releases.length} to review`)] : null),
        s.products.length ? h('button', { class: 'small secondary', type: 'button', onclick: () => act(() => api('POST', '/api/changes/poll', {})) }, 'Read the calendar now') : null,
        r.releases.length > 1 ? h('button', { class: 'small secondary', type: 'button', onclick: () => confirm(`Dismiss all ${r.releases.length}?`) && act(() => api('POST', '/api/changes/releases/dismiss-all', {})) }, 'Dismiss all') : null),
      h('p', { class: 'muted' }, s.products.length
        ? `New entries on Kaseya's release calendar for the products you watch (read every 6 hours). Most are fixes; log the ones that change price, terms, limits, retention or features. Notices shown only in an app or sent by email never appear here — log those by hand.`
        : 'Tick products under "Release notes to watch" to get new release notes here.'),
      r.releases.length ? h('div', { class: 'table-wrap' }, h('table', null,
        h('thead', null, h('tr', null, h('th', null, 'Date'), h('th', null, 'Product'), h('th', null, 'Release'), h('th', null, ''))),
        h('tbody', null, r.releases.map((x) => h('tr', null,
          h('td', null, x.releaseDate || ''), h('td', null, x.productName),
          h('td', null, x.url ? h('a', { href: x.url, target: '_blank', rel: 'noopener noreferrer' }, x.name) : x.name),
          h('td', null, h('div', { class: 'row', style: 'gap:4px' },
            h('button', { class: 'small', type: 'button', onclick: () => act(() => api('POST', `/api/changes/releases/${encodeURIComponent(x.id)}/log`, {})) }, 'Log as change'),
            h('button', { class: 'small secondary', type: 'button', onclick: () => act(() => api('POST', `/api/changes/releases/${encodeURIComponent(x.id)}/dismiss`, {})) }, 'Dismiss')))))))) : null);

    // ── release notes to watch (the calendar's products; loaded on demand) ──
    const watchBox = h('div');
    const loadProducts = async () => {
      fill(watchBox, h('p', { class: 'muted' }, 'Reading the release calendar…'));
      try {
        const p = await api('GET', '/api/changes/products');
        const ticked = new Set(s.products.length ? s.products : r.defaultProducts);
        const boxes = p.products.map((x) => { const cb = h('input', { type: 'checkbox', value: x.slug, checked: ticked.has(x.slug), id: `chgp-${x.slug}` }); return { x, cb }; });
        fill(watchBox,
          s.products.length ? null : h('p', { class: 'muted' }, 'The usual ones are ticked — Save to start watching.'),
          h('div', { style: 'columns:3 220px;margin:6px 0' }, boxes.map(({ x, cb }) => h('label', { for: cb.id, style: 'display:flex;gap:6px;align-items:center;font-weight:400;break-inside:avoid' }, cb, `${x.name}`, h('span', { class: 'muted', style: 'font-size:12px' }, `(${x.entries})`)))),
          h('button', { class: 'small primary', type: 'button', onclick: () => act(() => api('PUT', '/api/changes/settings', { products: boxes.filter((b) => b.cb.checked).map((b) => b.x.slug) })) }, 'Save'));
      } catch (x) { fill(watchBox, h('p', { class: 'error' }, x.message)); }
    };
    const watchPanel = h('section', { class: 'panel' },
      h('h2', null, 'Release notes to watch'),
      h('p', { class: 'muted' }, `From Kaseya's unified release calendar (`, h('a', { href: r.calendarUrl, target: '_blank', rel: 'noopener noreferrer' }, 'help.one.kaseya.com'), `). Watching: ${s.products.length ? s.products.map((p) => s.productNames[p] || p).join(', ') : 'nothing yet'}. Entries already listed when you tick a product are the baseline; only later ones are offered.`),
      watchBox,
      h('button', { class: 'small', type: 'button', onclick: loadProducts }, 'Choose products'));

    fill(body,
      h('h1', null, 'Service changes'),
      h('p', { class: 'muted' }, 'Changes Kaseya makes to the products you pay for — price, terms, limits, retention, features, products retired. Notices usually come as an in-app banner someone dismisses or an email: log each one here (a screenshot is enough), record what you did — acknowledged, objected, or submitted to Kaseya with their case number — and their answer. Open changes are reminded 7 days and 1 day before they take effect, and on the day, through Notifications.'),
      h('datalist', { id: 'chgproducts' }, names.map((n) => h('option', { value: n }))),
      h('section', { class: 'panel' },
        h('div', { class: 'row', style: 'gap:8px;align-items:center' },
          h('h2', { style: 'margin:0' }, 'Changes', open.length ? [' ', h('span', { class: 'badge warn' }, `${open.length} open`)] : null),
          h('button', { class: 'small primary', type: 'button', onclick: () => detailsForm(logSlot, null, (v) => api('POST', '/api/changes', v)) }, 'Log a change')),
        logSlot,
        r.changes.length ? null : h('p', { class: 'muted', style: 'margin:6px 0 0' }, 'Nothing logged yet.')),
      r.changes.map(changeCard),
      releasesPanel,
      watchPanel);
  }
  await draw();
}

// SLA credits: Autotask outages this server logged, the monthly credit claim to Kaseya (review → Send),
// the claim settings, and the Microsoft 365 mailbox it is sent from.
async function slaCredits(body) {
  const act = async (fn, ok) => { try { const r = await fn(); toast((r && r.message) || ok); await draw(); } catch (x) { toast(x.message); } };
  const fmtDur = (s) => { s = Math.round(s || 0); if (s < 60) return `${s} s`; const m = Math.floor(s / 60), r = s % 60; if (m < 60) return r ? `${m} min ${r} s` : `${m} min`; const hr = Math.floor(m / 60), rm = m % 60; return rm ? `${hr} h ${rm} min` : `${hr} h`; };
  const monthName = (iso) => new Date(iso + 'T00:00:00Z').toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  // Copy a field: the clipboard API where allowed, else select it and use the older copy command, else leave it selected.
  const copyText = async (el, what) => {
    try { await navigator.clipboard.writeText(el.value); toast(`${what} copied.`); return; } catch { /* not allowed here: fall back */ }
    el.focus(); el.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch { ok = false; }
    toast(ok ? `${what} copied.` : `${what} selected — press Ctrl+C (⌘C) to copy.`);
  };
  let platforms = null; // the status page's platform list, loaded once per visit
  const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const money = (n) => Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  // "Submitted — case #123, 2026-12-05" (+ the vendor's answer, once recorded).
  const submissionLabel = (x) => `Submitted — ${x.ref ? `case #${x.ref}` : 'no case number'}, ${x.submittedOn || (x.sentAt || '').slice(0, 10)}`;
  const outcomeBadge = (x) => x.outcome === 'credited' ? h('span', { class: 'badge ok' }, `Credited${x.creditAmount != null ? ` ${money(x.creditAmount)}` : ''}`)
    : x.outcome === 'denied' ? h('span', { class: 'badge bad' }, 'Denied') : h('span', { class: 'badge' }, 'Waiting for the vendor');
  /**
   * The inline "Mark as submitted" / "Edit submission" form. `x`: the submission being edited (null = a new one).
   * `save(values)` posts it; the form closes on success.
   */
  const submissionForm = (slot, x, save, opts = {}) => {
    const refRequired = opts.refRequired !== false;
    const ref = h('input', { type: 'text', maxlength: 120, value: x?.ref || '', placeholder: refRequired ? 'required' : 'optional', 'aria-label': 'Case number', style: 'min-width:160px' });
    const day = h('input', { type: 'date', value: x?.submittedOn || localToday(), max: localToday(), 'aria-label': 'Submitted on', style: 'width:auto' });
    const note = h('input', { type: 'text', maxlength: 2000, value: x?.note || '', placeholder: 'optional', 'aria-label': 'Note', style: 'min-width:220px;flex:1' });
    const outcome = x ? h('select', { 'aria-label': 'Outcome', style: 'width:auto' }, [['', 'Waiting for the vendor'], ['credited', 'Credited'], ['denied', 'Denied']].map(([v, t]) => h('option', { value: v, selected: (x.outcome || '') === v ? true : null }, t))) : null;
    const amount = x ? h('input', { type: 'number', min: 0, step: '0.01', value: x.creditAmount == null ? '' : String(x.creditAmount), placeholder: 'e.g. 125.00', 'aria-label': 'Credit amount', style: 'width:130px' }) : null;
    const amountBox = x ? h('div', null, h('label', null, 'Credit amount'), amount) : null;
    const showAmount = () => { if (amountBox) amountBox.style.display = outcome.value === 'credited' ? '' : 'none'; };
    if (outcome) { outcome.addEventListener('change', showAmount); showAmount(); }
    const err = h('p', { class: 'error', role: 'alert', style: 'margin:4px 0 0' });
    const submit = async (e) => {
      e.preventDefault();
      if (refRequired && !ref.value.trim()) { err.textContent = 'Enter the case number the vendor gave the claim.'; ref.focus(); return; }
      try {
        const r = await save({ ref: ref.value.trim(), submittedOn: day.value, note: note.value.trim(), ...(x ? { outcome: outcome.value, creditAmount: outcome.value === 'credited' ? amount.value : '' } : {}) });
        toast((r && r.message) || 'Saved.');
        await draw();
      } catch (ex) { err.textContent = ex.message; }
    };
    fill(slot, h('form', { style: 'margin:8px 0;padding:10px 12px;border:1px solid var(--border);border-radius:var(--radius)', onsubmit: submit },
      h('div', { class: 'row', style: 'gap:10px;align-items:flex-end;flex-wrap:wrap' },
        h('div', null, h('label', null, refRequired ? 'Case number' : 'Case number / reference'), ref),
        h('div', null, h('label', null, 'Submitted on'), day),
        outcome ? h('div', null, h('label', null, 'Outcome'), outcome) : null,
        amountBox,
        h('div', { style: 'flex:1;min-width:220px' }, h('label', null, 'Note'), note)),
      err,
      h('div', { class: 'row', style: 'margin-top:6px;gap:6px' },
        h('button', { class: 'small primary', type: 'submit' }, x ? 'Save' : 'Mark as submitted'),
        h('button', { class: 'small secondary', type: 'button', onclick: () => fill(slot) }, 'Cancel'))));
    ref.focus();
  };
  // One submitted claim: its case number and date, the vendor's answer, who marked it, Edit / Undo. A claim sent by
  // email with no case number yet is "waiting"; after NO_CASE_WAIT_DAYS (server) Kaseya most likely made no ticket
  // from it, and the line says to open it in Kaseya's portal (the text with the routing steps) and record that number.
  const submissionLine = (x, refRequired, portalUrl) => {
    const slot = h('div');
    const w = x.caseWait;
    const sentOn = x.submittedOn || (x.sentAt || '').slice(0, 10);
    const edit = () => submissionForm(slot, x, (v) => api('PUT', `/api/sla/claims/${x.id}/submission`, v), { refRequired: refRequired && !x.sentFrom });
    const addCase = () => { edit(); };
    const forPortal = async () => {
      let v;
      try { v = await api('GET', `/api/sla/claims/${x.id}/portal`); } catch (ex) { toast(ex.message); return; }
      const subj = h('input', { type: 'text', readonly: true, value: v.subject, 'aria-label': 'Subject for the portal' });
      const txt = h('textarea', { rows: 14, readonly: true, 'aria-label': 'Text for the portal', style: 'width:100%;font-family:ui-monospace,monospace;font-size:13px' });
      txt.value = v.bodyText;
      const url = v.portalUrl || portalUrl;
      fill(slot, h('div', { style: 'margin:8px 0;padding:10px 12px;border:1px solid var(--border);border-radius:var(--radius)' },
        h('p', { class: 'muted', style: 'margin:0 0 6px;font-size:13px' }, 'The same claim for Kaseya\'s portal: it asks support to transfer it to Billing and not to close it. Open a ticket in the portal with this subject and text, then Add case number with the number the portal gives it.'),
        h('label', null, 'Subject'),
        h('div', { class: 'row', style: 'flex-wrap:nowrap' }, h('div', { style: 'flex:1' }, subj), h('button', { class: 'small secondary', type: 'button', onclick: () => copyText(subj, 'Subject') }, 'Copy')),
        h('label', { style: 'margin-top:8px' }, 'Text'), txt,
        h('div', { class: 'row', style: 'margin-top:8px;gap:6px' },
          h('button', { class: 'small primary', type: 'button', onclick: () => copyText(txt, 'Text') }, 'Copy text'),
          url ? h('a', { class: 'button-link', href: url, target: '_blank', rel: 'noopener noreferrer', style: 'padding:4px 10px;font-size:13px' }, 'Open Kaseya portal')
            : h('span', { class: 'muted', style: 'font-size:12px' }, 'Add the portal address under Claim settings for an Open Kaseya portal button.'),
          h('button', { class: 'small', type: 'button', onclick: addCase }, 'Add case number'),
          h('button', { class: 'small secondary', type: 'button', onclick: () => fill(slot) }, 'Close'))));
    };
    return h('div', { style: 'margin:4px 0 6px' },
      h('div', { class: 'row', style: 'gap:6px;align-items:center;flex-wrap:wrap' },
        w ? h('span', { class: `badge ${w.overdue ? 'bad' : 'warn'}` }, `Sent ${sentOn} — no case number ${w.overdue ? `after ${w.days} days` : 'yet'}`) : h('span', { class: 'badge ok' }, submissionLabel(x)),
        w ? null : outcomeBadge(x),
        h('span', { class: 'muted', style: 'font-size:12px' }, `marked by ${x.sentBy || '—'} ${when(x.sentAt)}${x.sentFrom ? ` · emailed from ${x.sentFrom}` : ''}`),
        w ? h('button', { class: 'small', type: 'button', title: 'The case number Kaseya gave the claim (from its reply, or from the portal)', onclick: addCase }, 'Add case number') : null,
        h('button', { class: 'small secondary', type: 'button', onclick: edit }, 'Edit'),
        x.sentFrom ? null : h('button', { class: 'small secondary', type: 'button', onclick: () => confirm(`Undo this submission (${x.ref ? `case #${x.ref}` : 'no case number'})? The claim goes back to a draft and its periods are offered for a claim again.`) && act(() => api('POST', `/api/sla/claims/${x.id}/unsubmit`, {})) }, 'Undo')),
      w && !w.overdue ? h('div', { class: 'muted', style: 'font-size:12px' }, 'Waiting for Kaseya\'s reply with a case number. With none after 3 days, open it in the portal instead (this line will say so).') : null,
      w && w.overdue ? h('div', { role: 'status', style: 'margin:6px 0;padding:8px 12px;border-radius:var(--radius);background:var(--warn-bg);color:var(--text)' },
        h('strong', null, 'No ticket from the email? '),
        `No case number has been recorded ${w.days} days after this claim was sent: Kaseya most likely made no ticket from it. Check the mailbox for Kaseya's reply first; if there is none, open it in Kaseya's portal and record the case number the portal gives.`,
        h('div', { class: 'row', style: 'margin-top:6px;gap:6px' },
          h('button', { class: 'small primary', type: 'button', onclick: forPortal }, 'Open in portal'),
          h('button', { class: 'small', type: 'button', onclick: addCase }, 'Add case number'))) : null,
      x.note ? h('div', { class: 'muted', style: 'font-size:12px' }, x.note) : null,
      slot);
  };

  // An earlier month (before last month) opened on purpose: kept across redraws until closed.
  let earlierMonth = '';
  // Earlier-months rows ticked for "Mark selected not applicable" ("YYYY-MM|platform"), kept across redraws.
  const naPicked = new Set();
  // What the page hides: submitted, not applicable, quiet (under the threshold / nothing logged). Kept in this browser.
  const slaFilter = { submitted: false, na: false, quiet: false };
  try { Object.assign(slaFilter, JSON.parse(localStorage.getItem('psarelay.sla.filter') || '{}')); } catch { /* keep defaults */ }
  const saveFilter = () => { try { localStorage.setItem('psarelay.sla.filter', JSON.stringify(slaFilter)); } catch { /* private mode */ } };
  const markNa = (month, platform) => {
    const reason = prompt(`Mark ${platform}, ${monthName(month.slice(0, 7) + '-01')} as not applicable — it won't be claimed.\n\nReason (optional), e.g. "outage didn't affect us":`, '');
    if (reason === null) return;
    act(() => api('POST', '/api/sla/not-applicable', { month: month.slice(0, 7), platform, reason }));
  };
  async function draw() {
    const [r, history] = await Promise.all([
      api('GET', `/api/sla${earlierMonth ? `?month=${earlierMonth}` : ''}`),
      api('GET', '/api/sla/history').then((x) => x.months).catch(() => null),
    ]);
    const s = r.settings;
    const watching = (s.monitor.measuredAutotask ? 1 : 0) + s.monitor.platforms.length + s.monitor.components.length + (s.apiChecks.autotask ? 1 : 0) + s.apiChecks.http.length;

    // ── claims: copy into an email, then mark sent ──
    // Drafts always show; submitted and not applicable (dismissed) ones follow the filters.
    const claimPanels = r.claims.filter((c) => (c.status === 'sent' ? slaFilter.submitted : c.status === 'dismissed' ? slaFilter.na && Date.now() - Date.parse(c.updatedAt) < 45 * 86400_000 : true)).map((c) => {
      const draft = c.status === 'draft';
      const subj = h('input', { type: 'text', value: c.subject, readonly: !draft, maxlength: 250, 'aria-label': 'Subject' });
      const txt = h('textarea', { rows: 16, readonly: !draft, 'aria-label': 'Email text', style: 'width:100%;font-family:ui-monospace,monospace;font-size:13px' });
      txt.value = c.bodyText;
      const mailto = () => `mailto:${c.to.map(encodeURIComponent).join(',')}?${[c.cc.length ? `cc=${c.cc.map(encodeURIComponent).join(',')}` : null, `subject=${encodeURIComponent(subj.value)}`, `body=${encodeURIComponent(txt.value.replace(/\r?\n/g, '\r\n'))}`].filter(Boolean).join('&')}`;
      const badge = { draft: 'warn', sending: 'warn', sent: 'ok', dismissed: '' }[c.status] || '';
      const byEmail = s.delivery === 'email';
      // Mark as submitted (portal: the case number is required) / sent (email: a reference is optional).
      const markSlot = h('div');
      const markSent = () => submissionForm(markSlot, null, (v) => api('POST', `/api/sla/claims/${c.id}/sent`, v), { refRequired: !byEmail });
      const sub = { id: c.id, ref: c.sentRef, submittedOn: c.submittedOn, sentAt: c.sentAt, sentBy: c.sentBy, sentFrom: c.sentFrom, note: c.note, outcome: c.outcome, creditAmount: c.creditAmount, caseWait: c.caseWait };
      return h('section', { class: 'panel' },
        h('h2', null, `${c.platform} — ${monthName(c.month)}${c.part > 1 ? ` (further claim ${c.part})` : ''} `, h('span', { class: `badge ${badge}` }, c.status === 'sent' && !c.sentFrom ? 'submitted' : c.status)),
        h('p', { class: 'muted' }, `${c.incidents} period(s), ${fmtDur(c.downtimeSeconds)} down, ${Number(c.uptimePct).toFixed(3)}% up`,
          byEmail ? (c.to.length ? ` · to ${c.to.join(', ')}${c.cc.length ? `, cc ${c.cc.join(', ')}` : ''}` : ' · no address yet — add it under Claim settings, then Build claim draft again') : c.status === 'draft' ? ' · submit it in Kaseya\'s portal' : '',
          c.dismissedBy ? ` · dismissed by ${c.dismissedBy}` : ''),
        c.status === 'sent' ? submissionLine(sub, !byEmail, s.portalUrl) : null,
        markSlot,
        h('label', null, 'Subject'),
        h('div', { class: 'row', style: 'flex-wrap:nowrap' }, h('div', { style: 'flex:1' }, subj), h('button', { class: 'small secondary', type: 'button', onclick: () => copyText(subj, 'Subject') }, 'Copy')),
        h('label', { style: 'margin-top:8px' }, 'Text'), txt,
        h('div', { class: 'row', style: 'margin-top:8px' },
          h('button', { class: `small ${byEmail ? 'secondary' : 'primary'}`, type: 'button', onclick: () => copyText(txt, 'Text') }, 'Copy text'),
          !byEmail && s.portalUrl ? h('a', { class: 'button-link', href: s.portalUrl, target: '_blank', rel: 'noopener noreferrer', style: 'padding:4px 10px;font-size:13px' }, 'Open Kaseya portal') : null,
          byEmail && draft ? h('button', { class: 'small primary', type: 'button', disabled: !r.mail || !c.to.length, title: !r.mail ? 'Set up the Microsoft 365 mailbox below first' : '',
            onclick: () => confirm(`Email this claim to ${c.to.join(', ')}${r.mail ? ` from ${r.mail.sender}` : ''}?\n\nSave your edits first — the saved text is what is sent.`) && act(() => api('POST', `/api/sla/claims/${c.id}/send`, {})) }, 'Send by email') : null,
          byEmail && c.to.length ? h('button', { class: 'small secondary', type: 'button', title: 'Very long claims can be cut short by some email apps — Copy text is the safe way', onclick: () => { location.href = mailto(); } }, 'Open in email app') : null,
          draft ? h('button', { class: 'small', type: 'button', onclick: () => act(() => api('PUT', `/api/sla/claims/${c.id}`, { subject: subj.value, bodyText: txt.value }), 'Draft saved.') }, 'Save changes') : null,
          draft ? h('button', { class: 'small', type: 'button', onclick: markSent }, byEmail ? 'Mark as sent' : 'Mark as submitted') : null,
          draft ? h('button', { class: 'small', type: 'button', title: 'Won\x27t be claimed (you can build it again later)', onclick: () => markNa(c.month, c.platform) }, 'Not applicable') : null));
    });

    // ── this month / last month, per platform ──
    // A platform's month: what qualifies, what was already submitted (case number, date, the vendor's answer), and
    // its periods. Periods in a submitted claim are marked as such and not offered again; a later one is claimable
    // on its own (a further claim).
    const platformBlock = (p) => {
      const subs = p.submissions || [];
      const last = subs[subs.length - 1];
      const submitSlot = h('div');
      const na = p.state === 'not_applicable' ? p.notApplicable : null;
      const badge = na ? h('span', { class: 'badge' }, 'Not applicable')
        : p.qualifies ? h('span', { class: 'badge warn' }, subs.length ? 'Further periods qualify for a claim' : 'Qualifies for a claim')
          : last?.caseWait ? h('span', { class: `badge ${last.caseWait.overdue ? 'bad' : 'warn'}` }, last.caseWait.overdue ? 'Sent — no ticket? Open it in the portal' : 'Sent — waiting for a case number')
          : last ? h('span', { class: 'badge ok' }, submissionLabel(last))
            : h('span', { class: 'badge ok' }, 'Under the threshold');
      const offer = !na && (p.downtimeSeconds > 0 || !subs.length); // downtime left to claim (or nothing claimed yet)
      return h('div', { style: 'margin-top:14px' },
      h('h3', { style: 'margin:0 0 4px' }, p.platform, ' ', badge),
      na ? h('div', { class: 'row', style: 'gap:6px;align-items:center;margin:0 0 6px' },
        h('span', { class: 'muted', style: 'font-size:12px' }, `${na.reason ? `${na.reason} · ` : ''}marked by ${na.by || '—'} ${when(na.at)}`),
        h('button', { class: 'small secondary', type: 'button', onclick: () => act(() => api('POST', '/api/sla/not-applicable/undo', { month: p.month.slice(0, 7), platform: p.platform })) }, 'Undo')) : null,
      h('p', { class: 'muted', style: 'margin:0 0 6px' }, subs.length
        ? `${p.countedIncidents} period(s) not yet claimed, ${fmtDur(p.downtimeSeconds)} down · ${fmtDur(p.monthDowntimeSeconds)} counted in the month — ${Number(p.uptimePct).toFixed(3)}% up`
        : `${p.countedIncidents} period(s) counted, ${fmtDur(p.downtimeSeconds)} down — ${Number(p.uptimePct).toFixed(3)}% up`),
      subs.map((x) => submissionLine(x, s.delivery !== 'email', s.portalUrl)),
      // Kaseya Billing's follow-up: "did you open a support case during the outage, and its number?" — an answer to paste.
      p.evidenceText && p.monthDowntimeSeconds > 0 ? (() => {
        const ev = h('textarea', { rows: 12, readonly: true, 'aria-label': 'Evidence for Billing', style: 'width:100%;font-family:ui-monospace,monospace;font-size:13px' });
        ev.value = p.evidenceText;
        return h('details', { style: 'margin:6px 0' },
          h('summary', { style: 'cursor:pointer' }, 'Reply to Billing: support cases and evidence', p.incidents.some((i) => (i.counted || i.claimedBy) && !i.supportCase) ? h('span', { class: 'muted', style: 'font-size:12px' }, ' — some periods have no support case recorded') : null),
          h('p', { class: 'muted', style: 'margin:4px 0;font-size:13px' }, 'Kaseya Billing asks whether a support case was opened during the outage, and its number. Record each case under Support case below; this text lists them with the evidence for every counted period of the month.'),
          ev,
          h('div', { class: 'row', style: 'margin-top:6px' }, h('button', { class: 'small secondary', type: 'button', onclick: () => copyText(ev, 'Reply') }, 'Copy reply')));
      })() : null,
      p.incidents.length ? h('div', { class: 'table-wrap' }, h('table', null,
        h('thead', null, h('tr', null, h('th', null, 'Started'), h('th', null, 'Ended'), h('th', null, 'Length'), h('th', { title: 'The case you opened with the vendor during the outage — Kaseya Billing asks for it' }, 'Support case'), h('th', null, 'What'), h('th', null, 'Counted'))),
        h('tbody', null, p.incidents.map((i) => h('tr', null,
          h('td', null, when(i.start)), h('td', null, when(i.end)), h('td', null, fmtDur(i.seconds)),
          h('td', null, i.supportCase ? h('span', null, i.supportCase) : h('span', { class: 'muted' }, 'none'),
            h('div', { style: 'margin-top:4px' }, h('button', { class: 'small secondary', type: 'button', title: 'The case number you opened with the vendor during this outage (empty to remove)',
              onclick: () => { const v = prompt(`Support case opened with the vendor during this outage (${when(i.start)}).\n\nCase number(s) — leave empty to remove:`, i.supportCase || ''); if (v !== null) act(() => api('POST', '/api/sla/support-case', { key: i.key, ref: v })); } }, i.supportCase ? 'Edit' : 'Add'))),
          h('td', null, i.link ? h('a', { href: i.link, target: '_blank', rel: 'noopener noreferrer' }, i.title) : i.title,
            h('div', { class: 'muted', style: 'font-size:12px' }, `${{ measured: 'Measured by PSArelay · ', api_check: 'PSArelay API check · ' }[i.source] || 'status.kaseya.com · '}${i.detail}`)),
          i.claimedBy ? h('td', null, 'claimed', h('div', { class: 'muted', style: 'font-size:12px' }, i.claimedBy.ref ? `case #${i.claimedBy.ref}` : 'in a submitted claim')) :
          h('td', null, i.counted ? 'yes' : h('span', { class: 'muted' }, 'no'), i.overridden ? h('div', { class: 'muted', style: 'font-size:12px' }, i.counted ? 'counted by an admin' : 'left out by an admin') : null, i.note ? h('div', { class: 'muted', style: 'font-size:12px' }, i.note) : null,
            h('div', { class: 'row', style: 'margin-top:4px;gap:4px' },
              h('button', { class: 'small secondary', type: 'button', onclick: () => act(() => api('POST', '/api/sla/override', { key: i.key, counted: !i.counted })) }, i.counted ? 'Don\x27t count' : 'Count'),
              i.overridden ? h('button', { class: 'small secondary', type: 'button', onclick: () => act(() => api('POST', '/api/sla/override', { key: i.key, counted: null })) }, 'Reset') : null))))))) : h('p', { class: 'muted', style: 'margin:0' }, 'Nothing logged.'),
      offer ? h('div', { class: 'row', style: 'margin-top:6px;gap:6px' },
        h('button', { class: 'small', type: 'button', onclick: () => act(() => api('POST', '/api/sla/claims/build', { month: p.month.slice(0, 7), platform: p.platform }), 'Draft built — it is at the top of the page.') }, subs.length ? 'Build further claim draft' : 'Build claim draft'),
        p.downtimeSeconds > 0 ? h('button', { class: 'small', type: 'button', title: 'After you submitted the claim to the vendor: record its case number. Its periods are then not offered again.',
          onclick: () => submissionForm(submitSlot, null, (v) => api('POST', '/api/sla/claims/submit', { month: p.month.slice(0, 7), platform: p.platform, ...v })) }, 'Mark as submitted') : null,
        p.monthDowntimeSeconds > 0 ? h('button', { class: 'small secondary', type: 'button', title: 'This month won\x27t be claimed for this platform (e.g. the outage didn\x27t affect us). Undo any time.', onclick: () => markNa(p.month, p.platform) }, 'Not applicable') : null) : null,
      submitSlot);
    };
    // ── filters: hide what needs nothing more (kept in this browser) ──
    // A claim still waiting for its case number is never hidden: it needs one (or opening in the portal).
    const show = (p) => (p.noCase ? true : p.state === 'submitted' ? slaFilter.submitted : p.state === 'not_applicable' ? slaFilter.na : p.state === 'under' || p.state === 'none' ? slaFilter.quiet : true);
    const monthPanels = r.months.map((m, i) => {
      // This month is never hidden whole (the live view); an earlier month you opened shows everything.
      const list = i >= 2 ? m.platforms : m.platforms.filter(show);
      const hidden = m.platforms.length - list.length;
      return h('section', { class: 'panel', id: i >= 2 ? 'slaopened' : null },
        h('h2', null, monthName(m.month), i >= 2 ? ' ' : null,
          i >= 2 ? h('button', { class: 'small secondary', type: 'button', onclick: () => { earlierMonth = ''; draw(); } }, 'Close') : null),
        !m.platforms.length ? h('p', { class: 'muted' }, 'Nothing is being watched — tick platforms under "What to watch".')
          : [...list.map(platformBlock), hidden ? h('p', { class: 'muted', style: 'margin:10px 0 0;font-size:13px' }, `${hidden} platform(s) hidden by the filters (submitted, not applicable or nothing to claim).`) : null]);
    });
    const filterBar = h('div', { class: 'row', style: 'gap:14px;align-items:center;flex-wrap:wrap;margin:0 0 10px' },
      h('strong', null, 'Show:'),
      [['submitted', 'Submitted'], ['na', 'Not applicable'], ['quiet', 'Under the threshold / nothing logged']].map(([k, label]) =>
        h('label', { style: 'display:flex;gap:6px;align-items:center;font-weight:400;margin:0' },
          h('input', { type: 'checkbox', checked: slaFilter[k], onchange: (e) => { slaFilter[k] = e.target.checked; saveFilter(); draw(); } }), label)));
    // Earlier months: the 24 before last month, every watched platform, filtered like the rest.
    const STATE_LABEL = { open: ['warn', 'Qualifies — not claimed'], draft: ['warn', 'Draft — not submitted'], submitted: ['ok', 'Submitted'], not_applicable: ['', 'Not applicable'], under: ['ok', 'Under the threshold'], none: ['', 'Nothing logged'] };
    const hist = (history || []).filter(show);
    // Flag rows Not applicable straight from the list — one at a time, or tick several and flag them together.
    const rowKey = (x) => `${x.month.slice(0, 7)}|${x.platform}`;
    const flaggable = (x) => x.monthDowntimeSeconds > 0 && x.state !== 'submitted' && x.state !== 'not_applicable';
    for (const k of [...naPicked]) if (!hist.some((x) => rowKey(x) === k && flaggable(x))) naPicked.delete(k);
    const flagRows = (rows) => {
      if (!rows.length) return;
      const what = rows.length === 1 ? `${rows[0].platform}, ${monthName(rows[0].month)}` : `${rows.length} platform-months`;
      const reason = prompt(`Mark ${what} as not applicable — won't be claimed. Undo any time.\n\nReason (optional), e.g. "outage didn't affect us":`, '');
      if (reason === null) return;
      act(async () => {
        const failed = [];
        for (const x of rows) {
          try { await api('POST', '/api/sla/not-applicable', { month: x.month.slice(0, 7), platform: x.platform, reason }); naPicked.delete(rowKey(x)); }
          catch (e) { failed.push(`${x.platform} ${x.month.slice(0, 7)}: ${e.message}`); }
        }
        if (failed.length) throw new Error(`Not marked — ${failed.join('; ')}`);
        return { message: rows.length === 1 ? 'Marked not applicable.' : `${rows.length} marked not applicable.` };
      });
    };
    const pickable = hist.filter(flaggable);
    const bulkBar = pickable.length ? h('div', { class: 'row', style: 'gap:8px;align-items:center;margin:0 0 8px' },
      h('button', { class: 'small secondary', type: 'button', disabled: !naPicked.size, onclick: () => flagRows(hist.filter((x) => naPicked.has(rowKey(x)))) },
        `Mark selected not applicable${naPicked.size ? ` (${naPicked.size})` : ''}`),
      naPicked.size ? h('button', { class: 'small secondary', type: 'button', onclick: () => { naPicked.clear(); draw(); } }, 'Clear selection') : null) : null;
    const allBox = pickable.length ? h('input', { type: 'checkbox', 'aria-label': 'Select every row that can be marked not applicable', checked: pickable.every((x) => naPicked.has(rowKey(x))),
      onchange: (e) => { for (const x of pickable) e.target.checked ? naPicked.add(rowKey(x)) : naPicked.delete(rowKey(x)); draw(); } }) : null;
    const earlierPanel = h('section', { class: 'panel' },
      h('h2', null, 'Earlier months'),
      h('p', { class: 'muted' }, 'The 24 months before last month. Open one to see its periods, build the claim or mark it submitted. Flag the ones you won\x27t claim Not applicable here — tick several to flag them together — and they drop out of the list (the Not applicable filter brings them back).'),
      bulkBar,
      hist.length ? h('div', { class: 'table-wrap' }, h('table', null,
        h('thead', null, h('tr', null, h('th', null, allBox), h('th', null, 'Month'), h('th', null, 'Platform'), h('th', null, 'Counted down'), h('th', null, 'Uptime'), h('th', null, 'Status'), h('th', null, ''))),
        h('tbody', null, hist.map((x) => {
          const [cls, label] = x.state === 'submitted' && x.noCase ? ['warn', 'Submitted — no case number yet'] : STATE_LABEL[x.state] || ['', x.state];
          const k = rowKey(x);
          return h('tr', null,
            h('td', null, flaggable(x) ? h('input', { type: 'checkbox', 'aria-label': `Select ${x.platform}, ${monthName(x.month)}`, checked: naPicked.has(k), onchange: (e) => { e.target.checked ? naPicked.add(k) : naPicked.delete(k); draw(); } }) : null),
            h('td', null, monthName(x.month)), h('td', null, x.platform), h('td', null, fmtDur(x.monthDowntimeSeconds)), h('td', null, `${Number(x.uptimePct).toFixed(3)}%`),
            h('td', null, h('span', { class: `badge ${cls}` }, label),
              x.refs.length ? h('div', { class: 'muted', style: 'font-size:12px' }, x.refs.map((r2) => `case #${r2}`).join(', ')) : null,
              x.notApplicable?.reason ? h('div', { class: 'muted', style: 'font-size:12px' }, x.notApplicable.reason) : null),
            h('td', null, h('div', { class: 'row', style: 'gap:4px;flex-wrap:nowrap' },
              h('button', { class: 'small', type: 'button', onclick: () => { earlierMonth = x.month.slice(0, 7); draw().then(() => document.getElementById('slaopened')?.scrollIntoView()); } }, x.month.slice(0, 7) === earlierMonth ? 'Opened' : 'Open'),
              flaggable(x) ? h('button', { class: 'small secondary', type: 'button', title: 'Won\x27t be claimed — drops out of the list. Undo any time.', onclick: () => flagRows([x]) }, 'Not applicable') : null,
              x.state === 'not_applicable' ? h('button', { class: 'small secondary', type: 'button', onclick: () => act(() => api('POST', '/api/sla/not-applicable/undo', { month: x.month.slice(0, 7), platform: x.platform }), 'Not applicable undone.') }, 'Undo') : null)));
        })))) : h('p', { class: 'muted', style: 'margin:0' }, (history || []).length ? 'Nothing to claim in these months — the rest is hidden by the filters above.' : 'Nothing is being watched yet.'));

    // ── API checks: PSArelay calls each platform's API itself (catches blips Kaseya never posts) ──
    const cerr = h('p', { class: 'error', role: 'alert' });
    const atChk = h('input', { type: 'checkbox', id: 'slaatchk', checked: s.apiChecks.autotask });
    const httpChecks = s.apiChecks.http.map((c) => ({ ...c }));
    const saveChecks = async (list, ok) => {
      cerr.textContent = '';
      try { await api('PUT', '/api/sla/settings', { apiChecks: { autotask: atChk.checked, http: list } }); toast(ok); await draw(); }
      catch (x) { cerr.textContent = x.message; }
    };
    const statusOf = (id) => (r.checks || []).find((c) => c.id === id);
    const statusCell = (id) => {
      const st = statusOf(id);
      if (!st) return h('span', { class: 'muted' }, 'not run yet');
      if (st.stoppedReason) return h('span', { class: 'badge bad', title: st.stoppedReason }, 'stopped');
      if (!st.outcome) return h('span', { class: 'muted' }, 'waiting');
      const b = { up: ['ok', 'up'], down: ['bad', 'DOWN'], skipped: ['', 'skipped'], auth: ['bad', 'login rejected'] }[st.outcome] || ['', st.outcome];
      return h('span', null, h('span', { class: `badge ${b[0]}` }, b[1]), ' ',
        h('span', { class: 'muted', style: 'font-size:12px' }, [st.reused ? 'answered by PSArelay’s own traffic (no extra call)' : st.status ? `HTTP ${st.status}` : st.error, !st.reused && st.ms != null ? `${st.ms} ms` : null, st.lastAt ? ago(st.lastAt) : null, st.failingSince ? `failing since ${when(st.failingSince)}` : null].filter(Boolean).join(' · ')));
    };
    const plat = h('input', { type: 'text', id: 'slacp', placeholder: 'Platform, e.g. IT Glue', list: 'slaplats', style: 'min-width:160px' });
    const cname = h('input', { type: 'text', id: 'slacn', placeholder: 'Name, e.g. IT Glue API (US)', style: 'min-width:200px' });
    const curl = h('input', { type: 'text', inputmode: 'url', spellcheck: 'false', id: 'slacu', placeholder: 'https://api.example.com', style: 'min-width:260px;flex:1' });
    const preset = h('select', { 'aria-label': 'Known API addresses', onchange: () => {
      const p = (r.checkPresets || [])[Number(preset.value)];
      if (p) { plat.value = p.platform; cname.value = p.name; curl.value = p.url; }
    } }, h('option', { value: '' }, 'Known API addresses…'), (r.checkPresets || []).map((p, i) => h('option', { value: String(i) }, `${p.name} — ${p.url}`)));
    const platNames = [...new Set(['Autotask PSA', ...s.monitor.platforms.map((p) => p.name), ...s.monitor.components.map((c) => c.platformName), ...(r.checkPresets || []).map((p) => p.platform)])];
    const checksForm = h('section', { class: 'panel' },
      h('h2', null, 'API checks'),
      h('p', { class: 'muted' }, 'This server calls each API itself: every minute, and every 15 seconds while it fails. A failed run becomes a period in that platform\'s claim, even when Kaseya posts nothing. For other platforms any HTTP answer below 500 (a 401 included) means the API is up; a 5xx, a timeout or no connection means down.'),
      h('div', { class: 'table-wrap' }, h('table', null,
        h('thead', null, h('tr', null, h('th', null, 'Check'), h('th', null, 'Platform'), h('th', null, 'Calls'), h('th', null, 'Last result'), h('th', null, ''))),
        h('tbody', null,
          h('tr', null,
            h('td', null, h('label', { for: 'slaatchk', style: 'display:flex;gap:8px;align-items:center;font-weight:400' }, atChk, 'Autotask API (signed in)')),
            h('td', null, 'Autotask PSA'), h('td', { class: 'muted' }, 'GET /ThresholdInformation, ~1,440 a day; never while the API login is paused'),
            h('td', null, statusCell('autotask')), h('td', null)),
          httpChecks.map((c, i) => h('tr', null,
            h('td', null, c.name), h('td', null, c.platform), h('td', { class: 'muted', style: 'word-break:break-all' }, c.url), h('td', null, statusCell(c.id)),
            h('td', null, h('button', { class: 'small danger', type: 'button', onclick: () => confirm(`Stop checking ${c.name}? Its logged failures are kept.`) && saveChecks(httpChecks.filter((_, j) => j !== i), 'Removed.') }, 'Remove'))))))),
      h('datalist', { id: 'slaplats' }, platNames.map((n) => h('option', { value: n }))),
      h('h3', { style: 'margin:12px 0 4px' }, 'Add a check'),
      h('div', { class: 'row' }, preset),
      h('div', { class: 'row', style: 'margin-top:6px' }, plat, cname, curl),
      h('div', { class: 'row', style: 'margin-top:8px' },
        h('button', { class: 'small', type: 'button', onclick: () => saveChecks([...httpChecks, { platform: plat.value, name: cname.value, url: curl.value }], 'Check added — first result within a minute.') }, 'Add check'),
        h('button', { class: 'primary', type: 'button', onclick: () => saveChecks(httpChecks, 'Saved.') }, 'Save')),
      cerr);

    // ── the database's API usage: other integrations' share of the shared limit, and a notice to their vendor ──
    const uerr = h('p', { class: 'error', role: 'alert' });
    const usageBox = h('div', null, h('p', { class: 'muted' }, 'Loading usage…'));
    const alertPct = h('input', { type: 'number', min: 0, max: 100, step: 5, value: s.usageAlertPct ?? 60, style: 'width:90px', 'aria-label': 'Spike alert at % of the limit' });
    const nVendor = h('input', { type: 'text', placeholder: 'Vendor (e.g. the connector\'s maker)', maxlength: 200, 'aria-label': 'Vendor' });
    const nInteg = h('input', { type: 'text', placeholder: 'Integration / API user, from Autotask\'s API Activity By Hour report', maxlength: 200, 'aria-label': 'Integration' });
    const nDays = h('select', { 'aria-label': 'Period', style: 'width:auto' }, [7, 30, 90].map((d) => h('option', { value: d, selected: d === 30 ? true : null }, `Last ${d} days`)));
    const nSubj = h('input', { type: 'text', readonly: true, 'aria-label': 'Notice subject' });
    const nText = h('textarea', { rows: 14, 'aria-label': 'Notice text', style: 'width:100%;font-family:ui-monospace,monospace;font-size:13px' });
    const noticeOut = h('div', { hidden: true }, h('label', null, 'Subject', nSubj), nText,
      h('div', { class: 'row', style: 'gap:8px;margin-top:6px' },
        h('button', { class: 'small', type: 'button', onclick: () => copyText(nSubj, 'Subject') }, 'Copy subject'),
        h('button', { class: 'small primary', type: 'button', onclick: () => copyText(nText, 'Notice') }, 'Copy text')));
    const usagePanel = h('section', { class: 'panel' },
      h('h2', null, 'API usage — other integrations'),
      h('p', { class: 'muted' }, 'Autotask allows 10,000 API calls an hour per database, shared by every integration. Autotask only reports the total, so PSArelay logs it about once a minute — from reads it already makes, no extra calls — next to its own count: the rest is other integrations. The log is evidence on Autotask claims (usage at the time of an outage: not a rate limit) and shows which hours other integrations spike. Which integration it was is in Autotask\'s API Activity By Hour report (Admin → Extensions & Integrations).'),
      usageBox,
      h('div', { class: 'row', style: 'gap:8px;align-items:center;margin-top:8px' },
        h('label', { style: 'margin:0' }, 'Alert when other integrations use ', alertPct, ' % of the limit (0 = off)'),
        h('button', { class: 'small', type: 'button', onclick: () => act(() => api('PUT', '/api/sla/settings', { usageAlertPct: Number(alertPct.value) }), 'Saved.') }, 'Save')),
      h('h3', null, 'Notice to an integration\'s vendor'),
      h('p', { class: 'muted' }, 'A draft asking the vendor to spread their load, with the burst hours from the log. Name the vendor and integration as Autotask\'s report shows them, then copy it into an email or their support portal.'),
      h('div', { class: 'row', style: 'gap:8px;flex-wrap:wrap' }, nVendor, nInteg, nDays,
        h('button', { class: 'small primary', type: 'button', onclick: async () => {
          try {
            const x = await api('POST', '/api/sla/usage/notice', { vendor: nVendor.value, integration: nInteg.value, days: Number(nDays.value) });
            nSubj.value = x.notice.subject; nText.value = x.notice.body; noticeOut.hidden = false;
            toast(x.bursts ? `Draft built from ${x.bursts} burst hour(s).` : 'No bursts in that period — the draft says so.');
          } catch (e) { toast(e.message); }
        } }, 'Draft notice')),
      noticeOut, uerr);
    const loadUsage = async () => {
      try {
        const u = await api('GET', '/api/sla/usage?days=30');
        const rep = u.report, n = u.now;
        const pct = (v) => (rep.limit ? ` (${Math.round((v / rep.limit) * 1000) / 10}%)` : '');
        const tz = rep.timeZone;
        const at = (iso) => new Date(iso).toLocaleString('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
        usageBox.replaceChildren(
          n ? h('p', null, h('strong', null, 'Now (last hour): '), `other integrations ${n.otherCalls.toLocaleString()} · PSArelay ${n.mcpCalls.toLocaleString()} · total ${n.tenantCalls.toLocaleString()}${n.partial ? ' (PSArelay restarted < 1 h ago — others read high)' : ''}`) : h('p', { class: 'muted' }, 'No usage reading yet since the server started.'),
          rep.samples
            ? h('p', null, `Last 30 days (${rep.samples.toLocaleString()} readings): other integrations typically ${rep.summary.typicalOthers.toLocaleString()} calls/hour, peak ${rep.summary.peakOthers.toLocaleString()}${pct(rep.summary.peakOthers)}. ${rep.summary.burstHours} hour(s) at ${rep.burstPct}%+ on ${rep.summary.daysWithBursts} day(s), ${rep.summary.afterHoursBursts} outside business hours (${tz}).`)
            : h('p', { class: 'muted' }, 'The log is empty — it fills from now on (migration 0028).'),
          rep.bursts.length ? h('div', { class: 'table-wrap' }, h('table', null,
            h('thead', null, h('tr', null, h('th', null, `Hour (${tz})`), h('th', { class: 'num' }, 'Other integrations'), h('th', { class: 'num' }, 'PSArelay'), h('th', null, ''))),
            h('tbody', null, rep.bursts.slice(0, 15).map((b) => h('tr', null,
              h('td', null, at(b.hour)), h('td', { class: 'num' }, `${b.peakOthers.toLocaleString()}${pct(b.peakOthers)}`), h('td', { class: 'num' }, b.peakPsarelay.toLocaleString()),
              h('td', null, b.businessHours ? '' : h('span', { class: 'badge warn' }, 'after hours'))))))) : null);
      } catch (e) { usageBox.replaceChildren(); uerr.textContent = e.message; }
    };

    // ── alerts & webhooks: which notification channels get each SLA event (the same channels as Notifications) ──
    const SLA_EVENTS = ['sla.incident', 'sla.incident_resolved', 'sla.check_down', 'sla.check_back', 'sla.monthly_review', 'sla.claim_ready', 'api.others_spike', 'api.others_back'];
    const aerr = h('p', { class: 'error', role: 'alert' });
    const alertsBox = h('div', null, h('p', { class: 'muted' }, 'Loading channels…'));
    const alertsPanel = h('section', { class: 'panel' },
      h('h2', null, 'Alerts and webhooks'),
      h('p', { class: 'muted' }, 'Send these to your Discord, Teams or Slack channels for internal alerts, or to any JSON webhook (your PSA, ticketing or automation): it gets the same message plus a "data" object with the details — platform, incident or check, times, link. The 1st-of-month review goes out every month at 06:00 UTC, even when nothing was down. Channels are added and tested under Notifications.'),
      alertsBox, aerr);
    const loadAlerts = async () => {
      try {
        const n = await api('GET', '/api/notifications');
        const labels = Object.fromEntries(n.events.map((e) => [e.type, e.label]));
        if (!n.channels.length) {
          alertsBox.replaceChildren(h('p', null, 'No channels yet. ', h('a', { href: '#/notifications' }, 'Add a webhook under Notifications'), ', then tick the SLA events here.'));
          return;
        }
        const ticks = new Map(n.channels.map((c) => [c.id, new Set(c.events)]));
        const kindName = { discord: 'Discord', teams: 'Teams', slack: 'Slack', generic: 'JSON webhook' };
        alertsBox.replaceChildren(
          h('div', { class: 'table-wrap' }, h('table', null,
            h('thead', null, h('tr', null, h('th', null, 'Event'), n.channels.map((c) => h('th', null, c.name, h('div', { class: 'muted', style: 'font-size:12px;font-weight:400' }, `${kindName[c.kind] || c.kind}${c.enabled ? '' : ' · off'}`))))),
            h('tbody', null, SLA_EVENTS.filter((t) => labels[t]).map((t) => h('tr', null,
              h('td', null, labels[t]),
              n.channels.map((c) => {
                const cb = h('input', { type: 'checkbox', checked: ticks.get(c.id).has(t), 'aria-label': `${labels[t]} → ${c.name}` });
                cb.onchange = () => { if (cb.checked) ticks.get(c.id).add(t); else ticks.get(c.id).delete(t); };
                return h('td', { style: 'text-align:center' }, cb);
              })))))),
          h('div', { class: 'row', style: 'margin-top:8px' },
            h('button', { class: 'primary', type: 'button', onclick: async () => {
              aerr.textContent = '';
              try {
                for (const c of n.channels) {
                  const want = [...ticks.get(c.id)];
                  if (want.length === c.events.length && want.every((e) => c.events.includes(e))) continue;
                  await api('PUT', `/api/notifications/${c.id}`, { events: want });
                }
                toast('Saved.'); await loadAlerts();
              } catch (x) { aerr.textContent = x.message; }
            } }, 'Save alerts'),
            h('a', { class: 'button-link', href: '#/notifications', style: 'padding:4px 10px;font-size:13px' }, 'Notifications (add / test a channel)')));
      } catch (x) { alertsBox.replaceChildren(h('p', { class: 'error' }, x.message)); }
    };

    // ── what to watch ──
    const werr = h('p', { class: 'error', role: 'alert' });
    const measured = h('input', { type: 'checkbox', id: 'slameas', checked: s.monitor.measuredAutotask });
    const pTicked = new Set(s.monitor.platforms.map((p) => p.id));
    const cTicked = new Set(s.monitor.components.map((c) => c.id));
    const listBox = h('div', { style: 'max-height:420px;overflow:auto;border:1px solid var(--border,#ddd);border-radius:6px;padding:6px 10px;margin-top:8px' }, h('p', { class: 'muted' }, 'Loading Kaseya\'s platforms…'));
    const filter = h('input', { type: 'search', placeholder: 'Filter, e.g. Autotask, RMM, IT Glue, AE01', 'aria-label': 'Filter platforms', style: 'max-width:340px' });
    const renderList = () => {
      const q = filter.value.trim().toLowerCase();
      const rows = platforms.filter((p) => !q || p.name.toLowerCase().includes(q) || p.components.some((c) => c.name.toLowerCase().includes(q))).map((p) => {
        const whole = h('input', { type: 'checkbox', checked: pTicked.has(p.id), 'aria-label': `All of ${p.name}` });
        const single = p.components.length === 1 && p.components[0].id === p.id;
        const label = () => { const n = p.components.filter((c) => cTicked.has(c.id)).length, t = p.components.length; return pTicked.has(p.id) ? `all ${t}` : n ? `${n} of ${t}` : `${t} component${t === 1 ? '' : 's'}`; };
        const count = h('span', { class: 'muted', style: 'font-size:12px' }, label());
        const kids = single ? [] : p.components.map((c) => {
          const cb = h('input', { type: 'checkbox', checked: pTicked.has(p.id) || cTicked.has(c.id), disabled: pTicked.has(p.id) });
          cb.onchange = () => { if (cb.checked) cTicked.add(c.id); else cTicked.delete(c.id); count.textContent = label(); };
          return { c, cb, el: h('label', { style: 'display:flex;gap:6px;align-items:center;font-weight:400;margin:2px 0 2px 26px' }, cb, c.name) };
        });
        whole.onchange = () => {
          if (whole.checked) pTicked.add(p.id); else pTicked.delete(p.id);
          for (const k of kids) { k.cb.disabled = whole.checked; k.cb.checked = whole.checked || cTicked.has(k.c.id); }
          count.textContent = label();
        };
        const head = h('span', { style: 'display:inline-flex;gap:6px;align-items:center' }, whole, h('strong', null, p.name), single ? null : count);
        if (single) return h('div', { style: 'margin:4px 0' }, h('label', { style: 'font-weight:400' }, head));
        return h('details', { style: 'margin:4px 0', open: !!q || (!pTicked.has(p.id) && p.components.some((c) => cTicked.has(c.id))) }, h('summary', null, head), kids.map((k) => k.el));
      });
      listBox.replaceChildren(...(rows.length ? rows : [h('p', { class: 'muted' }, 'No platform matches.')]));
    };
    filter.oninput = () => { if (platforms) renderList(); };
    const loadList = async () => {
      try { platforms = platforms || (await api('GET', '/api/sla/platforms')).platforms; renderList(); }
      catch (x) { listBox.replaceChildren(h('p', { class: 'error' }, x.message)); }
    };
    const watchForm = h('form', { class: 'panel', onsubmit: async (e) => {
      e.preventDefault(); werr.textContent = '';
      try {
        await api('PUT', '/api/sla/settings', { monitor: { measuredAutotask: measured.checked, platforms: [...pTicked], components: [...cTicked] } });
        toast('Saved — recent incidents on the ticked platforms are being read.'); await draw();
      } catch (x) { werr.textContent = x.message; }
    } },
      h('h2', null, 'What to watch'),
      h('label', { for: 'slameas', style: 'display:flex;gap:8px;align-items:center;font-weight:400' }, measured, 'Autotask API as this server sees it (outages PSArelay measures itself; filed under Autotask PSA)'),
      h('p', { class: 'muted', style: 'margin-top:10px' }, `Kaseya platforms from ${r.statusPage}. Tick a whole platform, or open it and tick only your zones / instances (e.g. your Autotask zone, your Datto RMM platform, your IT Glue region). Incidents on the ticked components are logged and become that platform's claim.`),
      filter, listBox,
      h('div', { class: 'row', style: 'margin-top:8px' },
        h('button', { class: 'primary', type: 'submit' }, 'Save what to watch'),
        h('button', { class: 'small secondary', type: 'button', onclick: () => act(() => api('POST', '/api/sla/refresh', {})) }, 'Read the status page now')),
      werr);

    // ── claim settings ──
    const err = h('p', { class: 'error', role: 'alert' });
    const en = h('input', { type: 'checkbox', id: 'slaen', checked: s.enabled });
    const to = h('input', { type: 'text', id: 'slato', value: s.to.join(', '), placeholder: 'Kaseya\'s SLA / billing address (optional)' });
    const cc = h('input', { type: 'text', id: 'slacc', value: s.cc.join(', '), placeholder: 'optional' });
    const th = h('input', { type: 'number', id: 'slath', min: 0, value: String(s.thresholdMinutes), style: 'width:110px' });
    const up = h('input', { type: 'number', id: 'slaup', min: 90, max: 100, step: '0.001', value: s.committedUptimePct == null ? '' : String(s.committedUptimePct), placeholder: 'e.g. 99.9', style: 'width:110px' });
    const minor = h('input', { type: 'checkbox', id: 'slaminor', checked: s.countMinor });
    const net = h('input', { type: 'checkbox', id: 'slanet', checked: s.includeNetworkOnly });
    const ref = h('textarea', { id: 'slaref', rows: 3, style: 'width:100%' }); ref.value = s.reference;
    const accName = h('input', { type: 'text', id: 'slaaccn', value: s.accountName || '', maxlength: 200, placeholder: 'Company name on the Kaseya account' });
    const accId = h('input', { type: 'text', id: 'slaacci', value: s.accountId || '', maxlength: 100, placeholder: 'Kaseya account / customer number' });
    const accMgr = h('input', { type: 'text', id: 'slaaccm', value: s.accountManager || '', maxlength: 200, placeholder: 'Name <email>' });
    const impact = h('textarea', { id: 'slaimpact', rows: 3, style: 'width:100%', placeholder: 'Datto RMM: we manage Mac endpoints for several clients and keep an Apple test lab to reproduce issues' }); impact.value = s.platformImpact || '';
    const viaPortal = h('input', { type: 'radio', name: 'sladeliv', id: 'sladp', value: 'portal', checked: s.delivery !== 'email' });
    const viaEmail = h('input', { type: 'radio', name: 'sladeliv', id: 'slade', value: 'email', checked: s.delivery === 'email' });
    const portal = h('input', { type: 'text', inputmode: 'url', spellcheck: 'false', id: 'slaportal', value: s.portalUrl || '', placeholder: 'https://… (the page where you open the claim)' });
    const settingsForm = h('form', { class: 'panel', onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      try {
        await api('PUT', '/api/sla/settings', { enabled: en.checked, delivery: viaEmail.checked ? 'email' : 'portal', portalUrl: portal.value, to: to.value, cc: cc.value, thresholdMinutes: Number(th.value), committedUptimePct: up.value === '' ? null : Number(up.value), countMinor: minor.checked, includeNetworkOnly: net.checked, reference: ref.value, accountName: accName.value, accountId: accId.value, accountManager: accMgr.value, platformImpact: impact.value });
        toast('Saved.'); await draw();
      } catch (x) { err.textContent = x.message; }
    } },
      h('h2', null, 'Claim settings'),
      h('label', { for: 'slaen', style: 'display:flex;gap:8px;align-items:center;font-weight:400' }, en, 'Draft last month\'s claims on the 1st (one per platform; you review and submit them)'),
      h('label', { style: 'margin-top:10px' }, 'Submit claims by'),
      h('label', { for: 'sladp', style: 'display:flex;gap:8px;align-items:center;font-weight:400' }, viaPortal, 'Kaseya\'s portal — copy the draft into it, then Mark as submitted (with the case number)'),
      h('label', { for: 'slade', style: 'display:flex;gap:8px;align-items:center;font-weight:400' }, viaEmail, 'Email from a Microsoft 365 mailbox — Send by email from here (set the mailbox up below)'),
      h('div', { style: 'margin-top:8px' }, h('label', { for: 'slaportal' }, 'Kaseya portal page (an "Open Kaseya portal" button on each draft; optional)'), portal),
      h('div', { class: 'row', style: 'margin-top:8px' },
        h('div', { style: 'flex:1;min-width:220px' }, h('label', { for: 'slato' }, 'Email to (for email; also shown with each draft)'), to),
        h('div', { style: 'flex:1;min-width:220px' }, h('label', { for: 'slacc' }, 'Cc (e.g. your Account Manager)'), cc)),
      h('div', { class: 'row', style: 'margin-top:6px;gap:8px;align-items:center' },
        h('button', { class: 'small secondary', type: 'button', onclick: () => { to.value = KASEYA_BILLING_EMAIL; viaEmail.checked = true; toast('Kaseya Billing\x27s address filled in, Email ticked — Save settings, then Build claim draft again.'); } }, 'Use Kaseya Billing\x27s address'),
        h('span', { class: 'muted', style: 'font-size:13px' }, `${KASEYA_BILLING_EMAIL} is Kaseya Billing\x27s email-to-case address: a claim sent there skips the product support team. Without the Microsoft 365 mailbox, use Open in email app or Copy text.`)),
      h('div', { class: 'row', style: 'margin-top:8px' },
        h('div', null, h('label', { for: 'slath' }, 'Claim from (minutes down)'), th),
        h('div', null, h('label', { for: 'slaup' }, 'Uptime in your agreement %'), up)),
      h('label', { for: 'slaminor', style: 'display:flex;gap:8px;align-items:center;font-weight:400;margin-top:8px' }, minor, 'Also count minor incidents (degraded performance) — major and critical always count'),
      h('label', { for: 'slanet', style: 'display:flex;gap:8px;align-items:center;font-weight:400;margin-top:4px' }, net, 'Also count measured Autotask outages with no HTTP answer (could be this server\'s own connection)'),
      h('p', { class: 'muted', style: 'margin:12px 0 4px' }, 'Kaseya\x27s portal sends every ticket to the product\x27s support team, which can\x27t handle credits. A claim for the portal starts with "transfer to Billing, do not close" and numbered steps for the support engineer (transfer it to Billing, copy your Account Manager, keep it open until Billing confirms); one emailed to Kaseya Billing\x27s address goes straight to Billing and just asks to keep the case open. Then these details.'),
      h('div', { class: 'row' },
        h('div', { style: 'flex:1;min-width:200px' }, h('label', { for: 'slaaccn' }, 'Account name'), accName),
        h('div', { style: 'flex:1;min-width:160px' }, h('label', { for: 'slaacci' }, 'Account number'), accId),
        h('div', { style: 'flex:1;min-width:200px' }, h('label', { for: 'slaaccm' }, 'Account Manager'), accMgr)),
      h('label', { for: 'slaimpact', style: 'margin-top:8px' }, 'Impact on us, per platform (one line each: "Platform: what an outage means for us")'), impact,
      h('label', { for: 'slaref', style: 'margin-top:8px' }, 'Other reference lines (agreement, PO…; put in each claim)'), ref,
      h('div', { class: 'row', style: 'margin-top:8px' }, h('button', { class: 'primary', type: 'submit' }, 'Save settings')), err);

    // ── Microsoft 365 mailbox (only for "Submit claims by: email") ──
    const merr = h('p', { class: 'error', role: 'alert' });
    const mt = h('input', { type: 'text', id: 'slamt', value: r.mail?.tenantId || '', placeholder: 'Directory (tenant) ID', autocomplete: 'off', spellcheck: 'false' });
    const mc = h('input', { type: 'text', id: 'slamc', value: r.mail?.clientId || '', placeholder: 'Application (client) ID', autocomplete: 'off', spellcheck: 'false' });
    const ms = h('input', { type: 'password', id: 'slams', placeholder: r.mail?.hasSecret ? 'stored — leave empty to keep' : 'client secret value', autocomplete: 'new-password' });
    const mf = h('input', { type: 'text', id: 'slamf', value: r.mail?.sender || '', placeholder: 'e.g. support@yourcompany.com', autocomplete: 'off' });
    const mailForm = s.delivery !== 'email' && !r.mail ? null : h('form', { class: 'panel', onsubmit: async (e) => {
      e.preventDefault(); merr.textContent = '';
      try { await api('PUT', '/api/sla/mail', { tenantId: mt.value, clientId: mc.value, clientSecret: ms.value, sender: mf.value }); toast('Saved — use "Send test".'); await draw(); }
      catch (x) { merr.textContent = x.message; }
    } },
      h('h2', null, 'Send by email (Microsoft 365)'),
      h('p', { class: 'muted' }, 'An Entra app registration with the Mail.Send APPLICATION permission (admin consent), limited to this one mailbox by an Exchange application access policy. The secret is stored encrypted. Claims are sent as plain text and saved to the mailbox\'s Sent Items.'),
      h('div', { class: 'row' },
        h('div', { style: 'flex:1;min-width:260px' }, h('label', { for: 'slamt' }, 'Tenant ID'), mt),
        h('div', { style: 'flex:1;min-width:260px' }, h('label', { for: 'slamc' }, 'Client ID'), mc)),
      h('div', { class: 'row', style: 'margin-top:8px' },
        h('div', { style: 'flex:1;min-width:260px' }, h('label', { for: 'slams' }, 'Client secret'), ms),
        h('div', { style: 'flex:1;min-width:260px' }, h('label', { for: 'slamf' }, 'Sender mailbox'), mf)),
      h('div', { class: 'row', style: 'margin-top:8px' },
        h('button', { class: 'primary', type: 'submit' }, 'Save mailbox'),
        r.mail ? h('button', { class: 'small', type: 'button', onclick: () => act(() => api('POST', '/api/sla/mail/test', {})) }, 'Send test (to itself)') : null,
        r.mail ? h('button', { class: 'small danger', type: 'button', onclick: () => confirm('Remove the mailbox settings and its stored secret?') && act(() => api('DELETE', '/api/sla/mail'), 'Removed.') }, 'Remove') : null),
      merr);

    fill(body,
      h('h1', null, 'SLA credits'),
      h('p', { class: 'muted' }, 'Downtime on the Kaseya platforms you watch is logged from three sources: incidents Kaseya publishes on its status page, this server\'s own API checks (every minute), and the Autotask outages it sees in its normal traffic. On the 1st, each platform whose downtime last month reaches the threshold gets a credit request drafted here — submit it in Kaseya\'s portal (copy and paste) or, if you chose email, send it from your Microsoft 365 mailbox. New incidents on the platforms you watch and failing API checks are sent to Notifications as they happen. Major and critical incidents count; minor ones and advisories are listed apart.'),
      watching ? null : h('div', { class: 'banner' }, 'Nothing is being watched yet — tick your platforms under "What to watch".'),
      filterBar,
      claimPanels,
      monthPanels,
      earlierPanel,
      checksForm,
      usagePanel,
      alertsPanel,
      watchForm,
      settingsForm,
      mailForm);
    void loadList();
    void loadAlerts();
    void loadUsage();
  }
  await draw();
}

// ── Deletes: everything deleted in Autotask, who did it (where Autotask records it) and the last copy ──
async function deletesPage(body) {
  const state = { days: 30, kind: '', open: null };
  async function draw() {
    const r = await api('GET', `/api/audit/deletes?days=${state.days}`);
    const rows = r.rows.filter((x) => !state.kind || x.label === state.kind);
    const days = h('select', { 'aria-label': 'Period', style: 'width:auto', onchange: (e) => { state.days = Number(e.target.value); void draw(); } },
      [7, 30, 90, 365].map((d) => h('option', { value: d, selected: d === state.days ? true : null }, `Last ${d} days`)));
    const kind = h('select', { 'aria-label': 'Kind', style: 'width:auto', onchange: (e) => { state.kind = e.target.value; void draw(); } },
      h('option', { value: '' }, 'Everything'), Object.keys(r.counts).sort().map((k) => h('option', { value: k, selected: k === state.kind ? true : null }, `${k} (${r.counts[k]})`)));
    const copy = (c) => h('pre', { style: 'white-space:pre-wrap;font-size:12px;max-height:260px;overflow:auto;margin:6px 0' }, JSON.stringify(c, null, 2));
    fill(body,
      h('h1', null, 'Deletes'),
      h('p', { class: 'muted' }, 'Everything PSArelay sees deleted in Autotask, kept for good. Autotask records who deleted a ticket, and time entries and notes on tickets and tasks. For service calls, to-dos, tasks, projects and contacts it records nothing, so PSArelay keeps the last copy it had and when it last saw it. Service calls and to-dos are checked every 15 minutes, everything else on each mirror sync or nightly. Each delete is sent to Notifications as "Something was deleted in Autotask".'),
      r.shadow ? null : h('div', { class: 'banner' }, 'The Postgres mirror is not running on this server, so only deletes recorded earlier are shown.'),
      h('section', { class: 'panel' },
        h('div', { class: 'row', style: 'justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap' },
          h('div', { class: 'row', style: 'gap:6px;flex-wrap:wrap' }, ...Object.entries(r.counts).map(([k, v]) => h('span', { class: 'badge' }, `${k}: ${v}`)), !rows.length ? h('span', { class: 'muted' }, 'Nothing deleted in this period.') : null),
          h('div', { class: 'row', style: 'gap:8px' }, kind, days, h('a', { class: 'button-link', href: `/api/audit/deletes/export?days=${state.days}`, download: '' }, 'Export CSV'))),
        r.byPerson.length ? h('p', { class: 'muted', style: 'font-size:12.5px' }, `Deleted by (where Autotask records it): ${r.byPerson.map((p) => `${p.name || `#${p.id}`} ${p.deletes}`).join(' · ')}`) : null,
        rows.length ? h('div', { class: 'table-wrap' }, h('table', null,
          h('thead', null, h('tr', null, h('th', null, 'Deleted'), h('th', null, 'What'), h('th', null, 'On'), h('th', null, 'By'), h('th', null, ''))),
          h('tbody', null, rows.slice(0, 500).flatMap((x) => {
            const key = `${x.type}|${x.id}`, open = state.open === key;
            const row = h('tr', null,
              h('td', null, when(x.at), x.lastSeenAt && x.whoUnknown ? h('div', { class: 'muted', style: 'font-size:12px' }, `last seen ${when(x.lastSeenAt)}`) : null),
              h('td', null, h('strong', null, `${x.label} #${x.id}`), x.reference ? ` ${x.reference}` : '', x.summary ? h('div', { class: 'muted', style: 'font-size:12.5px' }, x.summary) : null),
              h('td', null, [x.parent ? `${x.parent.type} ${x.parent.reference || `#${x.parent.id}`}` : null, x.company ? x.company.name || `company #${x.company.id}` : null].filter(Boolean).join(' · ') || '—'),
              h('td', null, x.deletedBy ? (x.deletedBy.name || `#${x.deletedBy.id}`) : h('span', { class: 'badge warn', title: 'Autotask does not record who deletes this kind of record' }, 'not recorded')),
              h('td', null, x.lastCopy ? h('button', { class: 'small', type: 'button', onclick: () => { state.open = open ? null : key; void draw(); } }, open ? 'Hide copy' : 'Last copy') : null));
            return open ? [row, h('tr', null, h('td', { colspan: 5 }, copy(x.lastCopy)))] : [row];
          })))) : null));
  }
  try { await draw(); } catch (e) { fill(body, h('h1', null, 'Deletes'), h('p', { class: 'error' }, e.message)); }
}

// ── Edits: who changed what — ticket history (with who), mirror diffs of time entries, notes, tasks and the calendar ──
async function editsPage(body) {
  const state = { days: 7, kind: '', person: '', q: '', system: false, settings: false };
  async function draw() {
    const r = await api('GET', `/api/audit/edits?days=${state.days}`);
    const q = state.q.trim().toLowerCase();
    const rows = r.rows.filter((x) => (state.system || !x.system) && (!state.kind || x.label === state.kind)
      && (!state.person || (state.person === 'unknown' ? !x.by : String(x.by?.id) === state.person))
      && (!q || [x.reference, x.field, x.apiField, x.historyField, x.from, x.to, x.parent?.reference, x.company?.name, String(x.id)].some((v) => v && String(v).toLowerCase().includes(q))));
    const sel = (label, value, opts, on) => h('select', { 'aria-label': label, style: 'width:auto', onchange: (e) => { on(e.target.value); void draw(); } },
      opts.map(([v, l]) => h('option', { value: v, selected: String(v) === String(value) ? true : null }, l)));
    const days = sel('Period', state.days, [1, 7, 30, 90, 365].map((d) => [d, d === 1 ? 'Last day' : `Last ${d} days`]), (v) => { state.days = Number(v); });
    const kind = sel('Kind', state.kind, [['', 'Everything'], ...Object.keys(r.counts).sort().map((k) => [k, `${k} (${r.counts[k]})`])], (v) => { state.kind = v; });
    const person = sel('Person', state.person, [['', 'Anyone'], ...r.byPerson.map((p) => [String(p.id), `${p.name || `#${p.id}`} (${p.edits})`]), ['unknown', 'Not recorded by Autotask']], (v) => { state.person = v; });
    const search = h('input', { type: 'search', value: state.q, placeholder: 'Ticket, field or value', 'aria-label': 'Search', style: 'width:200px',
      onchange: (e) => { state.q = e.target.value; void draw(); } });
    const sys = h('label', { style: 'margin:0;font-size:13px' }, h('input', { type: 'checkbox', checked: state.system ? true : null, onchange: (e) => { state.system = e.target.checked; void draw(); } }), ' Show workflow / system changes');
    const run = r.lastRun;
    const status = !r.shadow ? h('div', { class: 'banner' }, 'The Postgres mirror is not running on this server, so only edits recorded earlier are shown.')
      : !run ? h('p', { class: 'muted' }, 'The first check runs within 15 minutes of the server starting.')
      : h('p', { class: run.error ? 'error' : 'muted', style: 'font-size:12.5px' },
        `Last check ${when(run.at)}: `,
        run.error ? `failed — ${run.error}` : run.skipped ? run.skipped : `${run.ticketsRead} ticket histories read in ${run.calls} call(s)${run.alerted ? `, ${run.alerted} alert(s) sent` : ''}.`,
        run.waiting ? h('span', { class: 'badge warn', style: 'margin-left:6px', title: 'More tickets changed than the call cap allows per run; they are read on the next runs. Raise the cap under Settings if this stays high.' }, `${run.waiting} ticket(s) waiting`) : null);

    const c = r.config;
    const err = h('p', { class: 'error', role: 'alert' });
    const fields = h('input', { type: 'text', value: c.ticketFields.join(', '), 'aria-label': 'Ticket fields to alert on', style: 'width:100%' });
    const box = (k, label) => h('label', { style: 'display:block;margin:4px 0' }, h('input', { type: 'checkbox', checked: c[k] ? true : null, 'data-k': k }), ` ${label}`);
    const boxes = [box('timeByOthers', 'A time entry changed by someone other than the person it belongs to'), box('notes', 'A ticket note’s text or visibility changed after it was written'), box('calendar', 'A service call or to-do rescheduled or changed (many are routine)')];
    const maxCalls = h('input', { type: 'number', min: 5, max: 200, value: c.maxCalls, 'aria-label': 'Calls per 15 minutes', style: 'width:90px' });
    const settings = h('section', { class: 'panel' },
      h('h2', null, 'Alerts and cost'),
      h('p', { class: 'muted' }, 'Watched edits are sent to Notifications as "A watched edit in Autotask" (tick it there for a channel). Workflow and system changes never alert.'),
      h('label', null, 'Ticket fields (the whole field name: Company, Contract, Status… or the API name, e.g. companyID; comma-separated)', fields),
      ...boxes,
      h('label', { style: 'display:block;margin-top:8px' }, 'Ticket history reads per 15 minutes ', maxCalls, h('span', { class: 'muted', style: 'font-size:12.5px' }, ` One Autotask call per changed ticket. ${c.maxCalls} every 15 minutes is up to ${c.maxCalls * 4} calls an hour, ${Math.round(c.maxCalls * 4 / 100)}% of the 10,000-an-hour limit.`)),
      h('div', { class: 'row', style: 'gap:8px;margin-top:8px' }, h('button', { class: 'small primary', type: 'button', onclick: async () => {
        err.textContent = '';
        const b = { ticketFields: fields.value, maxCalls: Number(maxCalls.value) };
        for (const el of boxes) { const i = el.querySelector('input'); b[i.dataset.k] = i.checked; }
        try { const x = await api('PUT', '/api/audit/edits/config', b); toast(x.message); await draw(); } catch (e) { err.textContent = e.message; }
      } }, 'Save')),
      err);

    fill(body,
      h('h1', null, 'Edits'),
      h('p', { class: 'muted' }, 'Who changed what in Autotask, kept for good. Ticket changes come from Autotask’s ticket history, with who made them: every ticket that changes is read every 15 minutes. Time entries, ticket notes, tasks, service calls and to-dos are compared with the mirror’s last copy, so the old and new values are kept even where Autotask keeps none. Time entries record who changed them; for the others Autotask records nobody.'),
      status,
      h('section', { class: 'panel' },
        h('div', { class: 'row', style: 'justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap' },
          h('div', { class: 'row', style: 'gap:6px;flex-wrap:wrap' }, ...Object.entries(r.counts).map(([k, v]) => h('span', { class: 'badge' }, `${k}: ${v}`)), !r.rows.length ? h('span', { class: 'muted' }, 'No edits recorded in this period.') : null),
          h('div', { class: 'row', style: 'gap:8px;flex-wrap:wrap' }, search, kind, person, days, h('a', { class: 'button-link', href: `/api/audit/edits/export?days=${state.days}`, download: '' }, 'Export CSV'))),
        h('div', { class: 'row', style: 'justify-content:space-between;gap:8px;flex-wrap:wrap;margin-top:6px' }, sys,
          r.byField.length ? h('span', { class: 'muted', style: 'font-size:12.5px' }, `Most changed: ${r.byField.slice(0, 6).map((f) => `${f.field} ${f.edits}`).join(' · ')}`) : null),
        r.truncated ? h('p', { class: 'muted' }, 'Showing the latest 5,000 edits of this period; the export has the same rows. Pick a shorter period to see older ones.') : null,
        rows.length ? h('div', { class: 'table-wrap' }, h('table', null,
          h('thead', null, h('tr', null, h('th', null, 'Changed'), h('th', null, 'What'), h('th', null, 'Field'), h('th', null, 'From → to'), h('th', null, 'By'))),
          h('tbody', null, rows.slice(0, 1000).map((x) => h('tr', { style: x.system ? 'opacity:.6' : '' },
            h('td', null, when(x.at)),
            h('td', null, h('strong', null, `${x.label} ${x.reference || `#${x.id}`}`),
              [x.parent ? `on ${x.parent.type} ${x.parent.reference || `#${x.parent.id}`}` : null, x.company ? x.company.name || `company #${x.company.id}` : null].filter(Boolean).length
                ? h('div', { class: 'muted', style: 'font-size:12px' }, [x.parent ? `on ${x.parent.type} ${x.parent.reference || `#${x.parent.id}`}` : null, x.company ? x.company.name || `company #${x.company.id}` : null].filter(Boolean).join(' · ')) : null),
            h('td', null, x.field || '—'),
            h('td', { style: 'font-size:12.5px;max-width:420px;overflow-wrap:anywhere' }, h('span', { class: 'muted' }, x.from ?? '(empty)'), ' → ', x.to ?? '(empty)'),
            h('td', null, x.by ? (x.by.name || `#${x.by.id}`) : h('span', { class: 'badge warn', title: 'Autotask does not record who changes this kind of record' }, 'not recorded'),
              x.owner ? h('div', { class: 'badge warn', style: 'margin-top:2px', title: 'Changed by someone other than the person the entry belongs to' }, `${x.owner.name || `#${x.owner.id}`}’s entry`) : null,
              x.system ? h('div', { class: 'muted', style: 'font-size:12px' }, 'workflow / system') : null)))))) : null,
        rows.length > 1000 ? h('p', { class: 'muted' }, `Showing 1,000 of ${rows.length}; narrow the filters or export the CSV.`) : null),
      settings);
  }
  try { await draw(); } catch (e) { fill(body, h('h1', null, 'Edits'), h('p', { class: 'error' }, e.message)); }
}

// ── Staff activity: per person and business day — what they did in Autotask (mirror) and Microsoft sign-ins ──
async function staffActivity(body) {
  const state = { days: 30, open: null };
  const SOURCE = { activity: 'Activity in Autotask only', entra: 'Microsoft sign-ins only', both: 'Both: activity and Microsoft sign-ins' };
  async function draw() {
    const r = await api('GET', `/api/staff?days=${state.days}`);
    const rep = r.report, c = r.config;
    const tz = rep.timeZone;
    const t = (v) => (v ? new Date(v).toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' }) : '');
    const wd = (d) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
    const days = h('select', { 'aria-label': 'Period', style: 'width:auto', onchange: (e) => { state.days = Number(e.target.value); void draw(); } },
      [7, 14, 30, 60, 90].map((d) => h('option', { value: d, selected: d === state.days ? true : null }, `Last ${d} days`)));

    const dayGrid = (p) => h('div', { class: 'table-wrap' }, h('table', null,
      h('thead', null, h('tr', null, h('th', null, 'Day'), rep.usesSignIns ? h('th', null, 'Signed in') : null, h('th', null, 'First – last action'), h('th', { class: 'num' }, 'Actions'), h('th', null, 'What'))),
      h('tbody', null, p.days.slice().reverse().map((d) => h('tr', { style: d.business ? '' : 'opacity:.55' },
        h('td', null, wd(d.date), d.business && !d.actions && (!rep.usesSignIns || !d.signIns) ? h('span', { class: 'badge warn', style: 'margin-left:6px' }, 'idle') : null),
        rep.usesSignIns ? h('td', null, d.signIns ? `${t(d.firstSignIn)}${d.signIns > 1 ? ` (${d.signIns}×)` : ''}` : '—', d.failedSignIns ? h('span', { class: 'muted' }, ` · ${d.failedSignIns} failed`) : null) : null,
        h('td', null, d.actions ? `${t(d.firstAction)} – ${t(d.lastAction)}` : '—'),
        h('td', { class: 'num' }, String(d.actions)),
        h('td', { class: 'muted', style: 'font-size:12.5px' }, Object.entries(d.byKind).map(([k, n]) => `${n} ${k}${n === 1 ? '' : 's'}`).join(', ')))))));

    const people = h('div', { class: 'table-wrap' }, h('table', null,
      h('thead', null, h('tr', null, h('th', null, 'Person'), h('th', { class: 'num' }, 'Business days'), h('th', { class: 'num' }, 'Active'),
        rep.usesSignIns ? h('th', { class: 'num' }, 'Signed in') : null, h('th', { class: 'num' }, 'Idle'),
        rep.usesSignIns ? h('th', { class: 'num', title: 'Signed in but no recorded action' }, 'In, no action') : null,
        h('th', null, 'Last action'), rep.usesSignIns ? h('th', null, 'Last sign-in') : null, h('th', null, ''))),
      h('tbody', null, rep.people.flatMap((p) => {
        const open = state.open === p.resourceId;
        const row = h('tr', null,
          h('td', null, h('strong', null, p.name), p.email ? h('div', { class: 'muted', style: 'font-size:12px' }, p.email) : null),
          h('td', { class: 'num' }, String(p.businessDays)), h('td', { class: 'num' }, String(p.activeDays)),
          rep.usesSignIns ? h('td', { class: 'num' }, String(p.signedInDays)) : null,
          h('td', { class: 'num' }, p.idleDays ? h('span', { class: `badge ${p.idleDays >= 3 ? 'warn' : ''}` }, String(p.idleDays)) : '0'),
          rep.usesSignIns ? h('td', { class: 'num' }, String(p.signedInNoActionDays)) : null,
          h('td', null, p.lastAction ? when(p.lastAction) : 'none in period'),
          rep.usesSignIns ? h('td', null, p.lastSignIn ? when(p.lastSignIn) : 'none in period') : null,
          h('td', null, h('button', { class: 'small', type: 'button', onclick: () => { state.open = open ? null : p.resourceId; void draw(); } }, open ? 'Hide days' : 'Days')));
        const cols = rep.usesSignIns ? 9 : 6;
        return open ? [row, h('tr', null, h('td', { colspan: cols }, dayGrid(p)))] : [row];
      }))));

    // Sources: activity always works; Microsoft sign-ins need an Entra app.
    const err = h('p', { class: 'error', role: 'alert' });
    const src = h('select', { 'aria-label': 'Evidence source', style: 'width:auto' }, Object.entries(SOURCE).map(([v, l]) => h('option', { value: v, selected: c.source === v ? true : null, disabled: v !== 'activity' && !c.entra ? true : null }, l)));
    const tenantId = h('input', { type: 'text', value: c.entra?.tenantId || '', placeholder: 'Directory (tenant) ID', 'aria-label': 'Tenant ID' });
    const clientId = h('input', { type: 'text', value: c.entra?.clientId || '', placeholder: 'Application (client) ID', 'aria-label': 'Client ID' });
    const secret = h('input', { type: 'password', autocomplete: 'new-password', placeholder: c.entra?.hasSecret ? 'Stored — leave empty to keep it' : 'Client secret', 'aria-label': 'Client secret' });
    const appFilter = h('input', { type: 'text', value: c.entra?.appFilter || 'Autotask', placeholder: 'Autotask', 'aria-label': 'Autotask app name in Entra' });
    const save = async (b, ok) => { err.textContent = ''; try { const x = await api('PUT', '/api/staff/config', b); toast(x.message || ok); await draw(); } catch (e) { err.textContent = e.message; } };
    const sync = r.sync;
    const sourcesPanel = h('section', { class: 'panel' },
      h('h2', null, 'Sources'),
      h('p', { class: 'muted' }, 'Autotask has no login history for staff, so the evidence comes from two places. Activity in Autotask (from the mirror, no setup): time entries, ticket notes, tickets created, tasks completed and ticket changes, per person and day. Microsoft sign-ins: if your staff sign in to Autotask with Microsoft, Entra records every sign-in to the Autotask app; PSArelay copies them every 15 minutes (Microsoft keeps them about 30 days). Microsoft does not record sign-outs.'),
      h('div', { class: 'row', style: 'gap:8px;align-items:center' }, h('label', { style: 'margin:0' }, 'Use ', src), h('button', { class: 'small primary', type: 'button', onclick: () => save({ source: src.value }, 'Saved.') }, 'Save')),
      h('h3', null, 'Microsoft sign-ins (Entra)'),
      h('p', { class: 'muted' }, 'In Entra: App registrations → New registration → API permissions → Microsoft Graph → Application permissions: AuditLog.Read.All and Directory.Read.All → Grant admin consent → Certificates & secrets → New client secret. Reading the sign-in log needs Entra ID P1 (included in Microsoft 365 Business Premium). "Autotask app name" is how the Autotask enterprise app is named in Entra (sign-ins whose app name starts with it are copied).'),
      h('div', { class: 'grid2', style: 'display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:8px' }, tenantId, clientId, secret, appFilter),
      h('div', { class: 'row', style: 'gap:8px;margin-top:8px;flex-wrap:wrap' },
        h('button', { class: 'small primary', type: 'button', onclick: () => save({ entra: { tenantId: tenantId.value, clientId: clientId.value, clientSecret: secret.value, appFilter: appFilter.value }, ...(c.entra ? {} : { source: 'both' }) }, 'Saved.') }, c.entra ? 'Save app' : 'Save app and use both'),
        c.entra ? h('button', { class: 'small', type: 'button', onclick: async () => { err.textContent = ''; try { const x = await api('POST', '/api/staff/signins/sync', {}); toast(x.message); await draw(); } catch (e) { err.textContent = e.message; } } }, 'Read sign-ins now') : null,
        c.entra ? h('button', { class: 'small danger', type: 'button', onclick: () => confirm('Remove the Entra app and its stored secret? Sign-ins already copied stay.') && save({ entra: null }, 'Removed.') }, 'Remove app') : null),
      c.entra && sync.lastAt ? h('p', { class: sync.lastError ? 'error' : 'muted', style: 'font-size:12.5px' }, sync.lastError ? `Last read ${when(sync.lastAt)} failed: ${sync.lastError}` : `Last read ${when(sync.lastAt)}: ${sync.lastAdded} new sign-in(s).`) : null,
      err);

    fill(body,
      h('h1', null, 'Staff activity'),
      h('p', { class: 'muted' }, `Per person and business day (Mon–Fri, ${tz}): what each person did in Autotask${rep.usesSignIns ? ' and when they signed in with Microsoft' : ''}. ${rep.note}`),
      h('section', { class: 'panel' },
        h('div', { class: 'row', style: 'justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap' },
          h('h2', { style: 'margin:0' }, `${rep.from} to ${rep.to} · ${rep.businessDates.length} business days`),
          h('div', { class: 'row', style: 'gap:8px' }, days, h('a', { class: 'button-link', href: `/api/staff/export?days=${state.days}`, download: '' }, 'Export CSV'))),
        h('p', { class: 'muted', style: 'font-size:12.5px' }, `Source: ${SOURCE[rep.source]}. Idle = a business day with no recorded action${rep.usesSignIns ? ' and no Microsoft sign-in' : ''}. Click Days for the day-by-day record.`),
        rep.people.length ? people : h('p', { class: 'muted' }, 'No staff found in the mirror.'),
        rep.unmatchedSignIns.length ? h('p', { class: 'muted', style: 'font-size:12.5px' }, `Sign-ins that matched nobody (their address isn't an email or username on an Autotask resource): ${rep.unmatchedSignIns.slice(0, 10).map((u) => `${u.upn} (${u.signIns})`).join(', ')}`) : null),
      sourcesPanel);
  }
  try { await draw(); } catch (e) { fill(body, h('h1', null, 'Staff activity'), h('p', { class: 'error' }, e.message)); }
}

async function users(body) {
  const draw = async () => {
    const list = (await api('GET', '/api/users')).users;
    const act = async (fn, ok) => { try { await fn(); if (ok) toast(ok); await draw(); } catch (x) { toast(x.message); } };
    const name = h('input', { type: 'text', id: 'nu', placeholder: 'e.g. jsmith', autocomplete: 'off', required: true });
    const role = h('select', { id: 'nr' }, h('option', { value: 'viewer' }, 'Read-only (metrics)'), h('option', { value: 'admin' }, 'Administrator'));
    const err = h('p', { class: 'error', role: 'alert' });
    const add = h('form', { class: 'panel', onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      try { const r = await api('POST', '/api/users', { username: name.value.trim(), role: role.value }); showPassword('User created', r.user.username, r.password); await draw(); }
      catch (x) { err.textContent = x.message; }
    } },
      h('h2', null, 'Add a user'),
      h('div', { class: 'row', style: 'align-items:flex-end' },
        h('div', { style: 'flex:1;min-width:180px' }, h('label', { for: 'nu' }, 'Username'), name),
        h('div', { style: 'min-width:200px' }, h('label', { for: 'nr' }, 'Access'), role),
        h('button', { class: 'primary', type: 'submit' }, 'Create')),
      h('p', { class: 'muted', style: 'margin-top:8px' }, 'A temporary password is generated and shown once.'), err);

    const rows = list.map((u) => {
      const self = u.id === me.id;
      const roleSel = h('select', { 'aria-label': `Role of ${u.username}`, onchange: (e) => act(() => api('PATCH', `/api/users/${u.id}`, { role: e.target.value }), 'Role changed.') },
        h('option', { value: 'viewer' }, 'Read-only'), h('option', { value: 'admin' }, 'Administrator'));
      roleSel.value = u.role;
      return h('tr', null,
        h('td', null, h('strong', null, u.username), self ? h('span', { class: 'muted' }, ' (you)') : null),
        h('td', null, roleSel),
        h('td', null, u.disabled ? h('span', { class: 'badge bad' }, 'Disabled') : u.mustChangePassword ? h('span', { class: 'badge warn' }, 'Must set password') : h('span', { class: 'badge ok' }, 'Active')),
        h('td', { style: 'font-size:13px' }, u.autotaskResourceId ? h('span', null, u.autotaskResourceName || '', h('span', { class: 'muted' }, ` #${u.autotaskResourceId}`)) : h('span', { class: 'muted' }, 'Not linked'), ' ',
          h('button', { class: 'small secondary', onclick: () => {
            const v = prompt(`Link ${u.username} to their Autotask user.\n\nTheir Autotask email, or the resource id (a number). Leave empty to unlink.`, '');
            if (v === null) return;
            const t = v.trim();
            act(() => api('PUT', `/api/users/${u.id}/autotask`, !t ? { unlink: true } : /^\d+$/.test(t) ? { resourceId: Number(t) } : { email: t }), t ? 'Linked. Their own tokens now run as that Autotask user.' : 'Unlinked. Their own tokens stopped working.');
          } }, u.autotaskResourceId ? 'Change' : 'Link')),
        h('td', null, ago(u.lastLoginAt)),
        h('td', { class: 'muted' }, `${when(u.createdAt)}${u.createdBy ? ` by ${u.createdBy}` : ''}`),
        h('td', null, h('div', { class: 'row' },
          h('button', { class: 'small', onclick: () => confirm(`Reset the password of ${u.username}? They are signed out everywhere.`) && act(async () => { const r = await api('POST', `/api/users/${u.id}/reset-password`, {}); showPassword('Password reset', u.username, r.password); }) }, 'Reset password'),
          self ? null : h('button', { class: 'small', onclick: () => act(() => api('POST', `/api/users/${u.id}/sign-out`, {}), 'Signed out.') }, 'Sign out'),
          self ? null : h('button', { class: 'small', onclick: () => act(() => api('PATCH', `/api/users/${u.id}`, { disabled: !u.disabled }), u.disabled ? 'Enabled.' : 'Disabled.') }, u.disabled ? 'Enable' : 'Disable'),
          self ? null : h('button', { class: 'small danger', onclick: () => confirm(`Delete ${u.username}? This cannot be undone.`) && act(() => api('DELETE', `/api/users/${u.id}`), 'Deleted.') }, 'Delete'))));
    });
    body.replaceChildren(h('h1', null, 'Users'), add,
      h('section', { class: 'panel' }, h('div', { class: 'table-wrap' }, h('table', null,
        h('thead', null, h('tr', null, h('th', null, 'User'), h('th', null, 'Access'), h('th', null, 'Status'), h('th', null, 'Autotask user'), h('th', null, 'Last sign-in'), h('th', null, 'Created'), h('th', null, ''))),
        h('tbody', null, rows)))));
  };
  await draw();
}

// ── Microsoft 365: Copilot single sign-on — trusted tenants, links to Autotask, people waiting to be linked ──
async function m365(body) {
  const copy = (text) => h('button', { class: 'small secondary', onclick: async () => { try { await navigator.clipboard.writeText(text); toast('Copied.'); } catch { toast('Copy failed — select it instead.'); } } }, 'Copy');
  const val = (label, text) => h('div', { class: 'row', style: 'gap:8px;align-items:center;margin:4px 0' }, h('span', { style: 'min-width:190px;font-size:13px' }, label),
    h('code', { class: 'mono', style: 'flex:1;word-break:break-all;padding:4px 8px;border-radius:6px;background:var(--bg-soft, rgba(127,127,127,.12))' }, text), copy(text));
  const link = (href, text) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text);
  const draw = async () => {
    const r = await api('GET', '/api/m365');
    const act = async (fn, ok) => { try { await fn(); if (ok) toast(ok); await draw(); } catch (x) { toast(x.message); } };
    const linkTo = (who) => {
      const v = prompt(`Link ${who.upn} to their Autotask user.\n\nTheir Autotask email, or the resource id (a number).`, '');
      if (!v || !v.trim()) return;
      const t = v.trim();
      act(() => api('POST', '/api/m365/links', { tenantId: who.tenantId, upn: who.upn, oid: who.oid || null, ...(/^\d+$/.test(t) ? { resourceId: Number(t) } : { email: t }) }), 'Linked. Their next Copilot request runs as that Autotask user.');
    };
    const tenantName = (tid) => (r.tenants.find((t) => t.tenantId === tid) || {}).label || tid;

    // Setup: trusted tenants (a list — hosted customers' tenants are added the same way).
    const f = { tenantId: h('input', { placeholder: '00000000-0000-0000-0000-000000000000' }), label: h('input', { placeholder: 'e.g. Our company' }), clientId: h('input', { placeholder: 'Entra application (client) id' }),
      audiences: h('input', { placeholder: 'api://auth-… (Application ID URI from the SSO registration)' }), scope: h('input', { placeholder: 'e.g. access_as_user' }) };
    const err = h('p', { class: 'error', role: 'alert' });
    const edit = (t) => { f.tenantId.value = t.tenantId; f.label.value = t.label; f.clientId.value = t.clientId; f.audiences.value = t.audiences.join(' '); f.scope.value = t.scope; f.tenantId.focus(); };
    const tenantForm = h('form', { onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      try { await api('PUT', '/api/m365/tenants', { tenantId: f.tenantId.value, label: f.label.value, clientId: f.clientId.value, audiences: f.audiences.value, scope: f.scope.value, enabled: true }); toast('Saved. Copilot sign-ins from this tenant are accepted.'); await draw(); }
      catch (x) { err.textContent = x.message; }
    } },
      h('div', { class: 'row', style: 'flex-wrap:wrap;gap:8px;align-items:flex-end' },
        ...[['Tenant id', f.tenantId], ['Name', f.label], ['App (client) id', f.clientId], ['Audience(s)', f.audiences], ['Scope', f.scope]].map(([l, i]) => h('div', { style: 'flex:1 1 200px' }, h('label', null, l), i)),
        h('button', { class: 'primary', type: 'submit' }, 'Save tenant')), err);

    const preUpn = h('input', { placeholder: 'name@company.com' }), preAt = h('input', { placeholder: 'Autotask email or resource id' });
    const preTenant = h('select', null, r.tenants.map((t) => h('option', { value: t.tenantId }, t.label || t.tenantId)));
    const preload = h('form', { onsubmit: (e) => {
      e.preventDefault();
      const t = preAt.value.trim();
      act(() => api('POST', '/api/m365/links', { tenantId: preTenant.value, upn: preUpn.value.trim(), ...(/^\d+$/.test(t) ? { resourceId: Number(t) } : { email: t }) }), 'Linked ahead of time.');
    } }, h('div', { class: 'row', style: 'flex-wrap:wrap;gap:8px;align-items:flex-end' },
      h('div', { style: 'flex:0 1 200px' }, h('label', null, 'Tenant'), preTenant),
      h('div', { style: 'flex:1 1 220px' }, h('label', null, 'Microsoft 365 sign-in name'), preUpn),
      h('div', { style: 'flex:1 1 220px' }, h('label', null, 'Autotask user'), preAt),
      h('button', { class: 'primary', type: 'submit', disabled: !r.tenants.length }, 'Link')));

    const s = r.status || {};
    fill(body,
      h('h1', null, 'Microsoft 365'),
      h('p', { class: 'muted' }, 'Staff use PSArelay from Microsoft 365 Copilot with their Microsoft sign-in — no separate login. Each person is linked to their Autotask user automatically when exactly one active Autotask user has their email (email, email 2, email 3) or username; anyone else sees "ask your system administrator to link it" and appears under Waiting to be linked. No secret is stored: Copilot\'s tokens are checked against Microsoft\'s published keys.'),
      !r.copilotAllowed ? h('div', { class: 'banner warn' }, 'Microsoft 365 Copilot is switched off under Settings → Security → AI clients allowed to connect — its sign-ins are refused.') : null,
      h('section', { class: 'panel' }, h('h2', { style: 'margin-top:0' }, 'Status'),
        h('p', null, 'Last Copilot sign-in: ', s.lastOk ? `${s.lastOk.upn}, ${ago(s.lastOk.at)}` : 'none since the server started'),
        h('p', null, 'Last refusal: ', s.lastRefusal ? `${s.lastRefusal.reason}, ${ago(s.lastRefusal.at)}` : 'none')),
      h('section', { class: 'panel' }, h('h2', { style: 'margin-top:0' }, 'Set up (once per Microsoft 365 tenant)'),
        h('ol', { style: 'padding-left:18px' },
          h('li', null, link('https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade', 'Entra admin center → App registrations'), ' → New registration "PSArelay", single tenant. No client secret is needed. Note the Application (client) id and Directory (tenant) id.'),
          h('li', null, 'Expose an API → add a scope (e.g. ', h('span', { class: 'mono' }, 'access_as_user'), ', admins and users) → Add a client application:', val('Copilot token store client id', r.tokenStoreClientId)),
          h('li', null, 'Authentication → Add a platform → Web → redirect URI:', val('Consent redirect', r.consentRedirect)),
          h('li', null, link('https://dev.teams.microsoft.com/tools', 'Teams Developer Portal → Tools'), ' → Microsoft Entra SSO client ID registration → New: base URL', val('PSArelay MCP address', r.mcpUrl), 'your organisation, the client id above, the scope. It gives a registration ID and an Application ID URI.'),
          h('li', null, 'Back in Entra → the app → Manifest → add that Application ID URI to ', h('span', { class: 'mono' }, 'identifierUris'), '. Then API permissions → Grant admin consent, so staff are never asked.'),
          h('li', null, 'Save the tenant below with that Application ID URI as the audience and the scope.'),
          h('li', null, 'Create the Copilot agent: Microsoft 365 Agents Toolkit → Declarative Agent → Add an Action → Start with an MCP Server → the address above → ', h('strong', null, 'Microsoft Entra SSO'), ' → the client id. Provision, test, then Publish and assign it to staff in the Teams admin center.'))),
      h('section', { class: 'panel' }, h('h2', { style: 'margin-top:0' }, 'Trusted tenants'),
        r.tenants.length ? h('div', { class: 'table-wrap' }, h('table', null,
          h('thead', null, h('tr', null, ['Tenant', 'Audience(s)', 'Scope', 'App id', ''].map((x) => h('th', null, x)))),
          h('tbody', null, r.tenants.map((t) => h('tr', null,
            h('td', null, h('strong', null, t.label || '—'), h('div', { class: 'muted mono', style: 'font-size:12px' }, t.tenantId)),
            h('td', { class: 'mono', style: 'font-size:12px' }, t.audiences.join(', ')), h('td', null, t.scope || 'any'), h('td', { class: 'mono', style: 'font-size:12px' }, t.clientId || '—'),
            h('td', null, h('div', { class: 'row' }, h('button', { class: 'small secondary', onclick: () => edit(t) }, 'Edit'),
              h('button', { class: 'small danger', onclick: () => confirm(`Stop accepting Copilot sign-ins from ${t.label || t.tenantId}?`) && act(() => api('DELETE', `/api/m365/tenants/${t.tenantId}`), 'Removed.') }, 'Remove')))))))) : h('p', { class: 'muted' }, 'None yet — Copilot sign-ins are refused until a tenant is saved.'),
        tenantForm),
      h('section', { class: 'panel' }, h('h2', { style: 'margin-top:0' }, `Waiting to be linked (${r.waiting.length})`),
        r.waiting.length ? h('div', { class: 'table-wrap' }, h('table', null,
          h('thead', null, h('tr', null, ['Person', 'Why', 'Tries', 'Last try', ''].map((x) => h('th', null, x)))),
          h('tbody', null, r.waiting.map((w) => h('tr', null,
            h('td', null, h('strong', null, w.name || w.upn), h('div', { class: 'muted', style: 'font-size:12px' }, w.upn, r.tenants.length > 1 ? ` · ${tenantName(w.tenantId)}` : '')),
            h('td', { style: 'font-size:13px' }, w.reason === 'several' ? ['Several Autotask users match: ', ...w.candidates.map((c) => h('button', { class: 'small secondary', style: 'margin:2px', onclick: () => act(() => api('POST', '/api/m365/links', { tenantId: w.tenantId, upn: w.upn, oid: w.oid, resourceId: c.id }), `Linked to ${c.name}.`) }, `${c.name} #${c.id}`))] : 'No Autotask user has this email or username'),
            h('td', null, fmt(w.attempts)), h('td', null, ago(w.lastAt)),
            h('td', null, h('div', { class: 'row' }, h('button', { class: 'small', onclick: () => linkTo(w) }, 'Link…'),
              h('button', { class: 'small secondary', onclick: () => act(() => api('DELETE', `/api/m365/waiting/${w.tenantId}/${w.oid}`), 'Dismissed.') }, 'Dismiss')))))))) : h('p', { class: 'muted' }, 'Nobody is waiting.')),
      h('section', { class: 'panel' }, h('h2', { style: 'margin-top:0' }, `Linked (${r.links.length})`),
        h('p', { class: 'muted', style: 'font-size:13px' }, 'Link people ahead of time (before they ever use Copilot) when their Microsoft 365 sign-in name doesn\'t match their Autotask user:'), preload,
        r.links.length ? h('div', { class: 'table-wrap', style: 'margin-top:10px' }, h('table', null,
          h('thead', null, h('tr', null, ['Microsoft 365', 'Autotask user', 'How', 'Last used', ''].map((x) => h('th', null, x)))),
          h('tbody', null, r.links.map((l) => h('tr', null,
            h('td', null, l.upn, l.oid ? null : h('span', { class: 'badge', style: 'margin-left:6px' }, 'not signed in yet')),
            h('td', null, l.resourceName, h('span', { class: 'muted' }, ` #${l.resourceId}`)),
            h('td', { style: 'font-size:13px' }, l.matchedBy === 'admin' ? `By ${l.linkedBy || 'an admin'}` : l.matchedBy === 'auto:username' ? 'Automatic (username)' : 'Automatic (email)', h('div', { class: 'muted', style: 'font-size:12px' }, when(l.linkedAt))),
            h('td', null, ago(l.lastUsedAt)),
            h('td', null, h('div', { class: 'row' }, h('button', { class: 'small secondary', onclick: () => linkTo(l) }, 'Change'),
              h('button', { class: 'small danger', onclick: () => confirm(`Unlink ${l.upn}? Their Copilot requests stop until they are linked again (an automatic match may link them again).`) && act(() => api('DELETE', `/api/m365/links/${l.id}`), 'Unlinked.') }, 'Unlink')))))))) : null));
  };
  await draw();
}

// ── activity ──────────────────────────────────────────────────────────────
const ACTIONS = {
  'm365.tenant_saved': 'Saved Microsoft 365 tenant', 'm365.tenant_removed': 'Removed Microsoft 365 tenant', 'm365.linked': 'Linked Microsoft 365 person', 'm365.unlinked': 'Unlinked Microsoft 365 person',
  'm365.auto_linked': 'Linked Microsoft 365 person automatically', 'm365.waiting_dismissed': 'Dismissed Microsoft 365 person waiting',
  'login': 'Signed in', 'login.failed': 'Failed sign-in', 'password.changed': 'Changed own password',
  'setting.changed': 'Changed setting', 'setting.reset': 'Reset setting', 'action.shadow_sync': 'Started shadow sync',
  'user.created': 'Created user', 'user.updated': 'Updated user', 'user.deleted': 'Deleted user',
  'user.password_reset': 'Reset password', 'user.signed_out': 'Signed user out', 'action.shadow_verify': 'Started mirror check',
  'notify.channel_added': 'Added notification channel', 'notify.channel_changed': 'Changed notification channel', 'notify.channel_removed': 'Deleted notification channel', 'notify.channel_tested': 'Sent test notification',
  'access.token_created': 'Created access token', 'access.token_revoked': 'Revoked access token', 'access.own_token_created': 'Created own access token', 'access.own_token_revoked': 'Revoked own access token',
  'autotask.credentials_tested': 'Tested Autotask credentials', 'autotask.credentials_saved': 'Saved Autotask credentials', 'autotask.credentials_cleared': 'Removed saved Autotask credentials',
  'oauth.approved': 'Connected an AI client (sign-in)', 'oauth.disconnected': 'Disconnected an AI client',
  'user.autotask_linked': 'Linked user to Autotask', 'user.autotask_unlinked': 'Unlinked user from Autotask',
};
function describe(ev) {
  const d = ev.details || {};
  if (ev.action.startsWith('setting.')) return `${d.key}: ${JSON.stringify(d.from)} → ${JSON.stringify(d.to)}`;
  if (ev.action === 'login.failed') return d.reason || '';
  const parts = [];
  if (d.username) parts.push(d.username);
  if (d.role) parts.push(`role ${d.role}`);
  if (d.disabled !== undefined) parts.push(d.disabled ? 'disabled' : 'enabled');
  if (d.via) parts.push(`via ${d.via}`);
  if (ev.action.startsWith('notify.')) { if (d.name) parts.push(`${d.name}${d.kind ? ` (${d.kind})` : ''}`); if (d.ok === false) parts.push(`failed: ${d.error || ''}`); }
  return parts.join(' · ');
}
async function activity(body) {
  const events = [];
  const tbody = h('tbody');
  const more = h('button', { onclick: () => load() }, 'Load older');
  const load = async () => {
    const before = events.length ? events[events.length - 1].id : undefined;
    const r = await api('GET', `/api/events?limit=100${before ? `&before=${before}` : ''}`);
    events.push(...r.events);
    for (const ev of r.events) tbody.append(h('tr', null,
      h('td', null, when(ev.at)), h('td', null, ev.actor || '—'),
      h('td', null, ev.action === 'login.failed' ? h('span', { class: 'badge warn' }, ACTIONS[ev.action]) : (ACTIONS[ev.action] || ev.action)),
      h('td', null, describe(ev)), h('td', { class: 'mono muted' }, ev.ip || '')));
    more.hidden = r.events.length < 100;
  };
  body.replaceChildren(h('h1', null, 'Activity'), h('p', { class: 'muted' }, 'Sign-ins and every change made in this console or with the admin CLI.'),
    h('section', { class: 'panel' }, h('div', { class: 'table-wrap' }, h('table', null,
      h('thead', null, h('tr', null, h('th', null, 'When'), h('th', null, 'Who'), h('th', null, 'What'), h('th', null, 'Details'), h('th', null, 'IP'))), tbody)),
      h('div', { style: 'margin-top:10px' }, more)));
  await load();
}

// ── help: the guides of docs.psarelay.app. The server sends them as data; everything here is inserted as text ──
let helpMenu = null;
function helpInline(nodes, slug) {
  return nodes.map((n) => {
    if (typeof n === 'string') return n;
    if (n.c != null) return h('code', null, n.c);
    if (n.b) return h('strong', null, helpInline(n.b, slug));
    if (n.i) return h('em', null, helpInline(n.i, slug));
    const text = helpInline(n.a, slug);
    if (/^https:\/\//.test(n.href)) return h('a', { href: n.href, target: '_blank', rel: 'noopener noreferrer' }, text);
    const m = /^(?:\/([\w/-]+?)\/?)?(#[\w-]+)?$/.exec(n.href);
    return m ? h('a', { href: `#/help/${m[1] || slug}${m[2] || ''}` }, text) : h('span', null, text);
  });
}
function helpBlocks(blocks, slug) {
  return blocks.map((b) => {
    switch (b.t) {
      case 'h': return h(`h${Math.min(Math.max(b.level, 2), 4)}`, { id: `help-${b.id}`, tabindex: '-1' }, helpInline(b.x, slug));
      case 'p': return h('p', null, helpInline(b.x, slug));
      case 'ul': case 'ol': return h(b.t, null, b.items.map((it) => h('li', null, helpBlocks(it, slug))));
      case 'table': return h('div', { class: 'table-wrap' }, h('table', null, h('thead', null, h('tr', null, b.head.map((c) => h('th', null, helpInline(c, slug))))),
        h('tbody', null, b.rows.map((r) => h('tr', null, r.map((c) => h('td', null, helpInline(c, slug))))))));
      case 'code': return h('pre', null, h('code', null, b.text));
      case 'note': return h('div', { class: 'help-note' }, helpBlocks(b.blocks, slug));
      default: return h('hr');
    }
  });
}
async function helpPage(body) {
  const [slug, anchor] = location.hash.replace(/^#\/help\/?/, '').split('#');
  helpMenu = helpMenu || (await api('GET', '/api/help')).groups;
  const page = slug ? await api('GET', `/api/help/page?slug=${encodeURIComponent(slug)}`) : null;
  const main = h('article', { class: 'help-text' });
  const home = () => fill(main, h('h1', null, 'Help'),
    h('p', { class: 'muted' }, 'Search, or start with one of these. Every page of the console also has a "Help for this page" link.'),
    helpMenu.length ? null : h('div', { class: 'banner warn' }, 'The guides are not part of this installation. Read them on ', h('a', { href: 'https://docs.psarelay.app', target: '_blank', rel: 'noopener noreferrer' }, 'docs.psarelay.app'), '.'),
    h('div', { class: 'grid' }, [['getting-started/first-steps', 'First steps', 'New here? Start with this.'], ['guides/connect', 'Connect your AI', 'Claude, ChatGPT, Copilot and others.'],
      ['guides/troubleshooting', 'Troubleshooting', 'Signing in, missing data, refused changes.'], ['guides/console-pages', 'Console pages', 'What each page is for.'], ['examples/overview', 'What to ask', 'Example questions for your AI.'],
      ['reference/tools', 'All tools', 'The full list.']].map(([s, t, d]) => h('a', { class: 'panel help-card', href: `#/help/${s}` }, h('strong', null, t), h('span', { class: 'muted' }, d)))));
  const show = () => page ? fill(main, h('h1', null, page.title), page.description ? h('p', { class: 'muted' }, page.description) : null, helpBlocks(page.blocks, slug)) : home();
  let timer = null, seq = 0;
  const box = h('input', { type: 'search', placeholder: 'Search the help', 'aria-label': 'Search the help', oninput: () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const q = box.value.trim(), mine = ++seq;
      if (q.length < 2) { show(); return; }
      try {
        const { hits } = await api('GET', `/api/help?q=${encodeURIComponent(q)}`);
        if (mine !== seq) return; // a newer search is on its way
        fill(main, h('h1', null, 'Search results'), hits.length ? null : h('p', { class: 'muted' }, `Nothing found for "${q}". Try fewer or other words.`),
          hits.map((x) => h('a', { class: 'panel help-hit', href: `#/help/${x.slug}${x.id ? `#${x.id}` : ''}`, onclick: () => { if (location.hash === `#/help/${x.slug}${x.id ? `#${x.id}` : ''}`) render(); } },
            h('strong', null, x.heading ? `${x.title} › ${x.heading}` : x.title), h('span', { class: 'muted' }, x.snippet))));
      } catch (e) { toast(e.message); }
    }, 200);
  } });
  const menu = h('nav', { class: 'help-menu', 'aria-label': 'Help topics' }, helpMenu.map((g) => h('div', null, h('h3', null, g.label),
    g.pages.map((p) => h('a', { href: `#/help/${p.slug}`, class: p.slug === slug ? 'active' : null, 'aria-current': p.slug === slug ? 'page' : null }, p.title)))));
  const wide = window.matchMedia('(min-width: 861px)').matches;
  fill(body, h('div', { class: 'help' }, h('aside', null, box, h('details', { open: wide }, h('summary', null, 'Topics'), menu)), main));
  show();
  const target = anchor ? document.getElementById(`help-${anchor}`) : null;
  // The menu bar stays on top and wraps to several rows on small screens: stop below it.
  const top = document.querySelector('header.top');
  if (target) { target.style.scrollMarginTop = `${(top ? top.offsetHeight : 60) + 14}px`; target.scrollIntoView(); target.focus({ preventScroll: true }); } else window.scrollTo(0, 0);
}

// ── account ───────────────────────────────────────────────────────────────
async function account(body) {
  body.replaceChildren(h('h1', null, 'Account'),
    h('section', { class: 'panel', style: 'max-width:460px' },
      h('dl', { class: 'kv', style: 'margin-bottom:16px' },
        h('dt', null, 'Username'), h('dd', null, me.username),
        h('dt', null, 'Access'), h('dd', null, me.role === 'admin' ? 'Administrator' : 'Read-only'),
        h('dt', null, 'Password changed'), h('dd', null, when(me.passwordChangedAt))),
      h('h2', null, 'Change password'),
      passwordForm(() => { toast('Password changed. Other sessions were signed out.'); render(); }, false)),
    myConnections());
}

/** Account → Connect your AI: a user's own access tokens, always bound to the Autotask user an administrator linked. */
function myConnections() {
  const box = h('section', { class: 'panel' }, h('h2', null, 'Connect your AI'), h('p', { class: 'muted' }, 'Loading…'));
  const shown = h('div');
  const draw = async () => {
    const r = await api('GET', '/api/me/tokens');
    if (!r.available) { fill(box, h('h2', null, 'Connect your AI'), h('p', { class: 'muted' }, 'Needs the Postgres layer on this server.')); return; }
    if (!r.linked) { fill(box, h('h2', null, 'Connect your AI'), h('div', { class: 'banner warn' }, 'Your console user is not linked to an Autotask user yet. Ask an administrator to link it on the Users page — then you can connect your own AI client here, working with your own Autotask permissions.')); return; }
    const name = h('input', { placeholder: 'Which client, e.g. Codex on my laptop', maxlength: 80, style: 'flex:1 1 240px' });
    const days = h('select', null, h('option', { value: '30' }, '30 days'), h('option', { value: '90' }, '90 days'), h('option', { value: '180', selected: true }, '180 days'), h('option', { value: '365' }, '1 year'));
    const create = h('button', { class: 'primary', onclick: async () => {
      create.disabled = true;
      try {
        const x = await api('POST', '/api/me/tokens', { name: name.value.trim(), expiresInDays: days.value });
        const header = `Authorization: Bearer ${x.token}`;
        const copy = (text) => h('button', { class: 'small secondary', onclick: async () => { try { await navigator.clipboard.writeText(text); toast('Copied.'); } catch { toast('Copy failed — select it instead.'); } } }, 'Copy');
        shown.replaceChildren(h('div', { class: 'panel', style: 'border-style:dashed' },
          h('p', null, h('strong', null, 'Copy it now — it is shown only once.'), ' If it is lost, revoke it and create another.'),
          h('div', { class: 'table-wrap' }, h('table', null, h('tbody', null,
            h('tr', null, h('th', null, 'MCP address'), h('td', { class: 'mono' }, x.mcpUrl), h('td', null, copy(x.mcpUrl))),
            h('tr', null, h('th', null, 'Token'), h('td', { class: 'mono', style: 'word-break:break-all' }, x.token), h('td', null, copy(x.token))),
            h('tr', null, h('th', null, 'Header'), h('td', { class: 'mono', style: 'word-break:break-all' }, header), h('td', null, copy(header)))))),
          h('p', { class: 'muted', style: 'font-size:13px' }, 'Give your client the address and send the token as that header (n8n: Header Auth; Codex and other MCP clients: a bearer token). Calls run as ', h('strong', null, r.linked.name || `resource #${r.linked.id}`), ' — Autotask applies your own permissions to every change.'),
          h('button', { class: 'small secondary', onclick: () => shown.replaceChildren() }, 'Done')));
        await draw();
      } catch (x) { toast(x.message); } finally { create.disabled = false; }
    } }, 'Create my token');
    fill(box, h('h2', null, 'Connect your AI'),
      h('p', { class: 'muted', style: 'font-size:13px' }, 'Your own access to the MCP for a client you use (Codex, n8n, a script). It works as ', h('strong', null, r.linked.name || `resource #${r.linked.id}`), ' in Autotask, so you can only change what your Autotask account may change. A ChatGPT plugin or Claude connector signs in directly instead (Connect page).'),
      shown,
      h('div', { class: 'row', style: 'flex-wrap:wrap;gap:8px' }, name, days, create),
      r.tokens.length ? h('div', { class: 'table-wrap', style: 'margin-top:12px' }, h('table', null,
        h('thead', null, h('tr', null, ['Client', 'Token', 'Created', 'Last used', 'Status', ''].map((x) => h('th', null, x)))),
        h('tbody', null, r.tokens.map((t) => {
          const expired = t.expiresAt && Date.parse(t.expiresAt) < Date.now();
          return h('tr', null, h('td', null, t.name), h('td', { class: 'mono' }, `${t.prefix}…`), h('td', { class: 'muted' }, ago(t.createdAt)), h('td', { class: 'muted' }, t.lastUsedAt ? ago(t.lastUsedAt) : 'never'),
            h('td', null, t.revokedAt ? h('span', { class: 'badge' }, 'Revoked') : expired ? h('span', { class: 'badge warn' }, 'Expired') : h('span', { class: 'badge ok' }, `Until ${t.expiresAt.slice(0, 10)}`)),
            h('td', null, !t.revokedAt && !expired ? h('button', { class: 'small secondary', onclick: async () => { if (!confirm(`Revoke "${t.name}"?`)) return; try { await api('POST', `/api/me/tokens/${t.id}/revoke`, {}); toast('Revoked.'); draw(); } catch (x) { toast(x.message); } } }, 'Revoke') : null));
        })))) : null);
  };
  draw().catch((x) => fill(box, h('h2', null, 'Connect your AI'), h('div', { class: 'error' }, x.message)));
  return box;
}

// ── boot ──────────────────────────────────────────────────────────────────
window.addEventListener('hashchange', render);
(async () => {
  try { me = (await api('GET', '/api/me')).user; } catch { me = null; }
  render();
})();
