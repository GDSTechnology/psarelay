// Admin console: a small web UI + JSON API on its OWN port (MCP_ADMIN_PORT,
// default 8090), separate from /mcp. Point a Cloudflare tunnel (or any reverse
// proxy) at this port only, so publishing the console never publishes the MCP
// endpoint or the webhook receiver.
//
// Requires the Postgres layer (users, sessions, settings and the change log
// live there — migration 0004). Off unless MCP_ADMIN_ENABLED=true.
//
// Security model:
//   - Local console users, scrypt-hashed; roles 'admin' and 'viewer'.
//   - Session cookie: random 256-bit token, HttpOnly, SameSite=Strict, Secure
//     behind HTTPS; only its SHA-256 is stored. 12 h idle / 7 day maximum.
//   - Every state-changing request must carry the `X-PSArelay: 1` header (a
//     cross-site page cannot set it without a CORS preflight this server never
//     approves) and, when the browser sends an Origin, it must be this host.
//   - Failed logins are throttled per IP and per username.
//   - Strict CSP: no inline script, nothing loaded from other origins.
//   - Secrets (API credentials, DB passwords, webhook secret) are never sent to
//     the browser — only whether each is set.

import { createServer, IncomingMessage, ServerResponse, Server as HttpServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import type { Pool } from 'pg';
import { Logger } from '../utils/logger.js';
import { getPool, pgHealthCheck } from '../db/pool.js';
import { isPgEnabled, loadPgFlags } from '../db/config.js';
import { getShadowRuntime } from '../db/shadow-runtime.js';
import { lastSetupReport, mcpUrl, runSetupCheck } from '../setup/run.js';
import { MODULES } from '../setup/check.js';
import { entitlements, entitlementView, lockedReason, MODULE_INFO, planWriteLock } from '../entitlements/index.js';
import { usageSnapshot } from '../services/http-cache.js';
import { TOOL_DEFINITIONS } from '../handlers/tool.definitions.js';
import type { AutotaskService } from '../services/autotask.service.js';
import { AdminStore, AdminUser, AdminRole } from './store.js';
import { USAGE_KEEP_DAYS, usageCsvRows, appUsageReport, resourceNames, type AppUsageReport } from '../db/usage-store.js';
import { dummyPasswordHash, generatePassword, passwordProblem, validUsername, verifyPassword } from './passwords.js';
import { SETTINGS, settingDef, settingValue, isOverridden, loadOverrides, setOverride, clearOverride, coerceSetting } from './settings.js';
import { toolAllowed, toolCategoryNames, isWriteTool } from './tool-gate.js';
import { callerSummary, recentToolCalls, recentApiCalls, runJob, entityReadStats, toolGapStats, outsideTraffic, type CallQuery } from '../services/call-log.js';
import { classify, ttlMs, cacheEnabled } from '../services/http-cache.js';
import { shadowEntity } from '../db/shadow-entities.js';
import { authBlockStatus, clearAuthBlock } from '../services/autotask-http.js';
import { recentLogs } from '../utils/logger.js';
import { getNotifier, notify, NOTIFY_EVENTS, type NotifyChannel } from '../services/notifier.js';
import { directCallReport, directCallCsvRows, DIRECT_CSV_COLUMNS, DIRECT_KEEP_DAYS } from '../db/direct-call-store.js';
import { GapStore, GAP_PRIORITIES, GAP_STATUSES, type GapPriority, type GapStatus } from '../gaps/store.js';
import { BulkStore, type ItemStatus } from '../bulk/store.js';
import { JOB_ACTIONS, jobAction, jobView, startPrepare, startPrepareCompanyContacts, type JobAction } from '../bulk/service.js';
import { activityProfile, DEFAULT_SCHEDULE } from '../bulk/schedule.js';
import { mirrorClassifier, teamActivityHour, teamActivityProfile } from '../bulk/activity.js';
import { hourlyActivity } from '../services/call-log.js';
import { clearTokenCache, tokenStore } from '../security/tokens.js';
import { securityPosture } from '../security/posture.js';
import { HelpLibrary, helpDir } from './help.js';
import { apiKeyStore, coercePolicy, mirroredEntityNames, ApiKeyInputError, WRITABLE_ENTITIES } from '../integrations/api-keys.js';
import { API_BASE } from '../integrations/read-api.js';
import { CredentialStore, credentialSource, credentialTester, lookupZone, setCredentialSource, type AutotaskCredentials } from '../setup/credentials.js';
import { secretKeyStatus } from '../security/secrets.js';
import { oauthBase } from '../oauth/server.js';
import { OAuthStore } from '../oauth/store.js';
import { M365Store, notAPerson, resourceName, validTenantId } from '../security/m365.js';
import { clearM365Cache, m365Status } from '../security/m365-auth.js';
import { COPILOT_TOKEN_STORE_CLIENT_ID } from '../security/entra.js';
import { CHANNEL_KINDS, ChannelInputError, NOTIFY_SETTING_KEY, channelFromInput, channelLogDetails, channelView, parseStoredChannels } from './notifications.js';
import { monthState, notifyIncidentChanges, pollStatusPage, SLA_SETTING_KEY, SlaInputError, SlaStore } from '../sla/store.js';
import { sendGraphMail } from '../sla/graph-mail.js';
import { CHANGE_SOURCES, ChangeInputError, ChangeStore, notifyChangeLogged, notifyNewReleases } from '../service-changes/store.js';
import { DEFAULT_WATCHED_PRODUCTS, fetchReleaseCalendar, productsOf, releaseCalendarUrl, type ReleaseEntry } from '../service-changes/release-calendar.js';
import { caseWait, monthStart, monthsToShow, portalVersion, selectionFromInput, settingsFromInput, watchedPlatforms } from '../sla/claim.js';
import { fetchPlatforms as fetchStatusPlatforms, statusPageUrl } from '../sla/status-page.js';
import { API_CHECK_PRESETS, apiChecksFromInput, checkStatuses } from '../sla/api-checks.js';
import { USAGE_ALERT_DEFAULT_PCT, usageReport, vendorNotice } from '../sla/api-usage.js';
import { auditApiUsers } from '../reports/api-user-audit.js';
import { loadStaffConfig, saveStaffConfig, StaffInputError, staffConfigView, syncSignIns, syncState, usesEntra } from '../staff/signins.js';
import { staffCsvRows, staffReport } from '../staff/activity.js';
import { deleteReport } from '../audit/delete-watch.js';
import { EditInputError, editReport, saveEditConfig } from '../audit/edit-watch.js';

export interface AdminConsoleOptions {
  logger: Logger;
  service: AutotaskService;
  version: string;
  apiUsername?: string | undefined;
  env?: NodeJS.ProcessEnv;
}

export interface AdminConsole { port: number; stop(): Promise<void> }

const boolEnv = (v: string | undefined): boolean => /^(true|1|yes|on)$/i.test(v ?? '');

export function isAdminEnabled(env: NodeJS.ProcessEnv = process.env): boolean { return boolEnv(env.MCP_ADMIN_ENABLED); }

/** Push the effective settings into the running subsystems. */
export function applySettings(): void {
  const rt = getShadowRuntime();
  if (rt) {
    rt.serveReads = settingValue<boolean>('shadow.serveReads');
    rt.maxAgeSeconds = settingValue<number>('shadow.maxAgeSeconds');
    rt.syncEnabled = settingValue<boolean>('shadow.syncEnabled');
    rt.sync.setPauseAtPct(settingValue<number>('shadow.pauseAtPct'));
  }
}

// ── login throttling ───────────────────────────────────────────────────────
const WINDOW_MS = 15 * 60_000;
const MAX_PER_IP = 20, MAX_PER_USER = 6;
const failures = new Map<string, number[]>();
function recentFailures(key: string, now = Date.now()): number[] {
  const list = (failures.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  if (list.length) failures.set(key, list); else failures.delete(key);
  return list;
}
export function loginThrottled(ip: string, username: string): number | null {
  const a = recentFailures(`ip:${ip}`), b = recentFailures(`user:${username.toLowerCase()}`);
  const blocked = a.length >= MAX_PER_IP ? a : b.length >= MAX_PER_USER ? b : null;
  return blocked ? Math.ceil((blocked[0]! + WINDOW_MS - Date.now()) / 1000) : null;
}
function noteFailure(ip: string, username: string): void {
  const now = Date.now();
  for (const k of [`ip:${ip}`, `user:${username.toLowerCase()}`]) failures.set(k, [...recentFailures(k, now), now]);
}
function clearFailures(username: string): void { failures.delete(`user:${username.toLowerCase()}`); }
export function _resetThrottle(): void { failures.clear(); }
/** Shared with the AI-client sign-in page, so both count toward the same limits. */
export { noteFailure as noteLoginFailure, clearFailures as clearLoginFailures };

// ── HTTP helpers ───────────────────────────────────────────────────────────
const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

/** Kaseya's release calendar, read at most once an hour for the console (the background watch reads it every 6 h). */
let calendarCache: { at: number; list: ReleaseEntry[] } | null = null;

class HttpError extends Error { constructor(public status: number, message: string, public code?: string) { super(message); } }

let serverVersion = '';
function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string | string[]> = {}): void {
  res.writeHead(status, { ...SECURITY_HEADERS, 'X-PSArelay-Version': serverVersion, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

function sendFile(res: ServerResponse, filename: string, type: string, body: string): void {
  res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': type, 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${filename}"` });
  res.end(body);
}

/** CSV with formula-injection guard (a cell starting with = + - @ is prefixed with '). */
const CSV_COLUMNS: Record<string, string[]> = {
  tools: ['id', 'at', 'tool', 'outcome', 'durationMs', 'source', 'named', 'user', 'ip', 'userAgent', 'error', 'apiCalls', 'cacheHits', 'shadowReads', 'raw'],
  api: ['id', 'at', 'method', 'path', 'status', 'durationMs', 'toolCallId', 'tool', 'job', 'error'],
  logs: ['at', 'level', 'message', 'meta'],
  direct: DIRECT_CSV_COLUMNS,
  gaps: ['shape', 'calls', 'errors', 'lastAt', 'lastError', 'callers', 'coveredBy'],
  entities: ['entity', 'upstream', 'cache', 'shadow', 'writes', 'localPct', 'topCallers', 'mirrored', 'servedFromShadow', 'cacheClass', 'cacheTtlSeconds', 'candidate'],
};

export function toCsv(rows: Array<Record<string, unknown>>, emptyColumns: string[] = []): string {
  // An empty export still gets its header row, so it reads as "no rows" rather than a broken file.
  if (!rows.length) return emptyColumns.length ? `${emptyColumns.join(',')}\r\n` : '';
  const cols = Object.keys(rows[0]!);
  const cell = (v: unknown): string => {
    let s = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\r\n') + '\r\n';
}

async function readJson(req: IncomingMessage, limit = 64 * 1024): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new HttpError(413, 'Request too large.');
    chunks.push(c as Buffer);
  }
  if (!size) return {};
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error();
    return v as Record<string, unknown>;
  } catch { throw new HttpError(400, 'Body must be a JSON object.'); }
}

function header(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
}

export function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const cf = header(req, 'cf-connecting-ip');
    if (cf) return cf.trim();
    const xff = header(req, 'x-forwarded-for');
    if (xff) return xff.split(',')[0]!.trim();
  }
  return req.socket.remoteAddress ?? 'unknown';
}

function isHttps(req: IncomingMessage, mode: string): boolean {
  if (mode === 'true') return true;
  if (mode === 'false') return false;
  return header(req, 'x-forwarded-proto')?.split(',')[0]?.trim() === 'https';
}

const COOKIE_SECURE = '__Host-psarelay_session';
const COOKIE_PLAIN = 'psarelay_session';

function readCookie(req: IncomingMessage): string | null {
  for (const part of (header(req, 'cookie') ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k === COOKIE_SECURE || k === COOKIE_PLAIN) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

function sessionCookie(token: string | null, secure: boolean): string {
  const name = secure ? COOKIE_SECURE : COOKIE_PLAIN;
  const base = `${name}=${token ? encodeURIComponent(token) : ''}; Path=/; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;
  return token ? base : `${base}; Max-Age=0`;
}

/** Reject cross-site state changes: custom header + same-origin Origin (when sent). */
export function csrfProblem(req: IncomingMessage): string | null {
  if (header(req, 'x-psarelay') !== '1') return 'Missing X-PSArelay header.';
  const origin = header(req, 'origin');
  if (origin && origin !== 'null') {
    const host = header(req, 'x-forwarded-host') ?? header(req, 'host');
    let originHost: string;
    try { originHost = new URL(origin).host; } catch { return 'Bad Origin.'; }
    if (!host || originHost.toLowerCase() !== host.split(',')[0]!.trim().toLowerCase()) return 'Cross-origin request refused.';
  }
  return null;
}

// ── static UI ──────────────────────────────────────────────────────────────
const STATIC: Record<string, string> = {
  '/': 'index.html', '/index.html': 'index.html', '/app.js': 'app.js', '/app.css': 'app.css', '/favicon.svg': 'favicon.svg',
};
const TYPES: Record<string, string> = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml' };

export function uiDir(): string {
  // dist/admin/server.js → repo root → admin-ui/
  return resolve(__dirname, '..', '..', 'admin-ui');
}

function loadStatic(dir: string): Map<string, { body: Buffer; type: string }> {
  const m = new Map<string, { body: Buffer; type: string }>();
  for (const [route, file] of Object.entries(STATIC)) {
    const p = join(dir, file);
    if (existsSync(p)) m.set(route, { body: readFileSync(p), type: TYPES[file.split('.').pop()!]! });
  }
  return m;
}

// ── the console ────────────────────────────────────────────────────────────
type Ctx = { req: IncomingMessage; res: ServerResponse; ip: string; secure: boolean; user: AdminUser | null; sessionHash: string | null };

export interface AdminDeps { store: AdminStore; pool: Pool | null; opts: AdminConsoleOptions; startedAt: number }

const publicUser = (u: AdminUser) => ({ id: u.id, username: u.username, role: u.role, mustChangePassword: u.mustChangePassword, disabled: u.disabled, createdAt: u.createdAt, createdBy: u.createdBy, passwordChangedAt: u.passwordChangedAt, lastLoginAt: u.lastLoginAt, autotaskResourceId: u.autotaskResourceId, autotaskResourceName: u.autotaskResourceName });

let thresholdCache: { at: number; value: unknown } | null = null;

/** Autotask reads at/above this per 24 h, mostly not answered locally, mark an entity as a mirroring candidate. */
const CANDIDATE_MIN_UPSTREAM = 50;

/**
 * Reads per entity with how each is kept locally: mirrored in the Postgres shadow
 * (and whether searches are served from it), the read-cache class + TTL, and a
 * "candidate" flag for heavy, mostly-uncached entities worth mirroring next.
 */
export function readSourceReport(hours = 24): Record<string, unknown> {
  const { since, entities } = entityReadStats(hours);
  const rt = getShadowRuntime();
  const h = Math.min(Math.max(Math.floor(hours), 1), 168);
  const scale = 24 / h; // the candidate rule is per 24 h
  return {
    since,
    hours: h,
    candidateRule: `≥ ${CANDIDATE_MIN_UPSTREAM} Autotask reads per 24 h, under 50% answered locally, not mirrored`,
    entities: entities.map((e) => {
      const mirrored = !!shadowEntity(e.entity);
      const cls = classify(`/${e.entity}`);
      const ttl = cacheEnabled() ? Math.round(ttlMs(cls) / 1000) : 0;
      return {
        ...e,
        mirrored,
        servedFromShadow: mirrored && !!rt?.serveReads,
        cacheClass: cls, cacheTtlSeconds: ttl,
        candidate: !mirrored && e.upstream * scale >= CANDIDATE_MIN_UPSTREAM && (e.localPct ?? 0) < 50,
      };
    }),
  };
}

// ── tool gaps: which existing tool covers a raw request ─────────────────────
const toolNames = new Map(TOOL_DEFINITIONS.map((t) => [t.name.replace(/_/g, '').toLowerCase(), t.name]));
const singular = (w: string) => w.replace(/ies$/i, 'y').replace(/(ch|sh|x|ss)es$/i, '$1').replace(/s$/i, '');

/**
 * The tool that already does what a raw request does, by naming convention:
 * POST /X/query → search_x, GET /X/{id} → get_<x>, POST /X → create_<x>,
 * PATCH|PUT /X → update_<x>, DELETE /X/{id} → delete_<x>; child routes
 * (/Tickets/{id}/Notes) use parent + child (search_ticket_notes,
 * create_ticket_note). Null = no tool covers it — a candidate to build.
 */
export function coveringTool(shape: string): string | null {
  const [method, path] = shape.split(' ');
  const seg = (path ?? '').split('/').filter(Boolean);
  if (!seg.length) return null;
  let entity = seg[0]!, rest = seg.slice(1);
  if (rest[0] === '{id}' && rest[1] && rest[1] !== 'query') { entity = singular(seg[0]!) + rest[1]; rest = rest.slice(2); } // child route
  const plural = entity.toLowerCase(), one = singular(entity).toLowerCase();
  const verbs: string[] = [];
  if (method === 'POST' && rest[0] === 'query') verbs.push(`search${plural}`, `list${plural}`);
  else if (method === 'GET' && rest[0] === '{id}') verbs.push(`get${one}`, `get${one}details`);
  else if (method === 'GET' && rest[0] === 'entityInformation') verbs.push('getfieldinfo', 'getpicklists');
  else if (method === 'POST' && !rest.length) verbs.push(`create${one}`, `add${one}`);
  else if ((method === 'PATCH' || method === 'PUT') && (!rest.length || rest[0] === '{id}')) verbs.push(`update${one}`);
  else if (method === 'DELETE') verbs.push(`delete${one}`, `remove${one}`);
  for (const v of verbs) { const t = toolNames.get(`autotask${v}`); if (t) return t; }
  return null;
}

/** raw_request use with the covering tool (or none), fallbacks, and outside-MCP traffic. */
export function toolGapReport(hours = 24): Record<string, unknown> {
  const g = toolGapStats(hours);
  return {
    since: g.since,
    raw: g.raw.map((r) => ({ ...r, coveredBy: coveringTool(r.shape) })),
    fallbacks: g.fallbacks,
    outside: outsideTraffic(),
  };
}

/**
 * The Overview's view of THIS MCP's traffic (not the tenant's other
 * integrations): reads Autotask answered live — what to cache or mirror next —
 * and raw_request calls no tool covers — what to build next.
 */
export function mcpTrafficSummary(hours = 24): Record<string, unknown> {
  const r = readSourceReport(hours) as { since: string; entities: Array<{ entity: string; upstream: number; cache: number; shadow: number; localPct: number | null; mirrored: boolean; servedFromShadow: boolean; cacheTtlSeconds: number; candidate: boolean; topCallers: Array<{ caller: string; count: number }> }> };
  const upstream = r.entities.reduce((s, e) => s + e.upstream, 0);
  const local = r.entities.reduce((s, e) => s + e.cache + e.shadow, 0);
  const g = toolGapReport(hours) as { raw: Array<{ shape: string; calls: number; errors: number; coveredBy: string | null; callers: Array<{ caller: string; count: number }> }> };
  const uncovered = g.raw.filter((x) => !x.coveredBy), covered = g.raw.filter((x) => x.coveredBy);
  return {
    since: r.since, hours: Math.min(Math.max(Math.floor(hours), 1), 168),
    reads: {
      live: upstream, local, localPct: upstream + local ? Math.round((local / (upstream + local)) * 1000) / 10 : null,
      top: r.entities.filter((e) => e.upstream > 0 && !e.servedFromShadow).slice(0, 4).map((e) => ({ entity: e.entity, live: e.upstream, localPct: e.localPct, candidate: e.candidate, cached: e.cacheTtlSeconds > 0, mirrored: e.mirrored, topCaller: e.topCallers[0]?.caller ?? null })),
    },
    gaps: {
      uncoveredShapes: uncovered.length, uncoveredCalls: uncovered.reduce((s, x) => s + x.calls, 0),
      coveredShapes: covered.length, coveredCalls: covered.reduce((s, x) => s + x.calls, 0),
      top: uncovered.slice(0, 4).map((x) => ({ shape: x.shape, calls: x.calls, errors: x.errors, caller: x.callers[0]?.caller ?? null })),
    },
  };
}

/** Build the request handler (exported for tests). */
export function adminHandler(deps: AdminDeps) {
  const { store, opts } = deps;
  const env = opts.env ?? process.env;
  const trustProxy = env.MCP_ADMIN_TRUST_PROXY == null ? true : boolEnv(env.MCP_ADMIN_TRUST_PROXY);
  const cookieMode = (env.MCP_ADMIN_COOKIE_SECURE ?? 'auto').toLowerCase();
  const statics = loadStatic(env.MCP_ADMIN_UI_DIR || uiDir());
  let library: HelpLibrary | null = null; // read on first use
  const help = () => (library ??= new HelpLibrary(helpDir(env)));
  serverVersion = opts.version;
  // Tie the page's scripts to this release: a deploy changes the URLs, so a
  // browser (or proxy) can never keep running the previous release's code.
  for (const route of ['/', '/index.html']) {
    const page = statics.get(route);
    if (page) {
      const v = encodeURIComponent(opts.version);
      const html = page.body.toString('utf8')
        .replace('src="/app.js"', `src="/app.js?v=${v}"`).replace('href="/app.css"', `href="/app.css?v=${v}"`)
        .replace('<head>', `<head>\n  <meta name="psarelay-version" content="${opts.version.replace(/[^\w.+-]/g, '')}">`);
      statics.set(route, { ...page, body: Buffer.from(html, 'utf8') });
    }
  }
  const log = (ctx: Ctx, action: string, details: Record<string, unknown> = {}) =>
    store.logEvent(ctx.user?.username ?? null, action, details, ctx.ip).catch((e) => opts.logger.warn('admin: change log write failed', e));

  const requireUser = (ctx: Ctx, role?: AdminRole): AdminUser => {
    if (!ctx.user) throw new HttpError(401, 'Sign in first.', 'unauthenticated');
    if (ctx.user.mustChangePassword) throw new HttpError(403, 'Choose a new password first.', 'password_change_required');
    if (role === 'admin' && ctx.user.role !== 'admin') throw new HttpError(403, 'Administrators only.', 'forbidden');
    return ctx.user;
  };

  const settingsView = () => {
    const shadowOn = !!getShadowRuntime();
    return SETTINGS.map((d) => ({
      key: d.key, group: d.group, label: d.label, description: d.description, type: d.type,
      ...(d.min != null ? { min: d.min } : {}), ...(d.max != null ? { max: d.max } : {}), ...(d.choices ? { choices: d.choices } : {}), ...(d.choiceLabels ? { choiceLabels: d.choiceLabels } : {}),
      value: settingValue(d.key, env), default: d.envDefault(env), overridden: isOverridden(d.key),
      available: d.requires === 'shadow' ? shadowOn : true,
      // A read-only plan or trial overrides "Allow write tools"; the console shows why the switch has no effect.
      ...(d.key === 'tools.writesEnabled' && planWriteLock() ? { lockedByPlan: planWriteLock() } : {}),
    }));
  };

  const status = async () => {
    const rt = getShadowRuntime();
    const tenant = opts.apiUsername?.toLowerCase();
    // Autotask's own counter costs an API call — refresh at most every 5 minutes.
    // Errors are kept only a minute, so a fixed account shows up quickly.
    const ttl = thresholdCache && (thresholdCache.value as { error?: unknown } | null)?.error ? 60_000 : 300_000;
    if (tenant && (!thresholdCache || Date.now() - thresholdCache.at > ttl)) {
      const u = await runJob('admin console', () => opts.service.getApiUsage()).catch((e) => ({ autotask: { error: String(e) } }));
      thresholdCache = { at: Date.now(), value: u.autotask };
    }
    const pg = await pgHealthCheck(opts.logger, env);
    const states = rt ? await rt.store.allStates().catch(() => []) : [];
    const last = rt?.lastRun() ?? null;
    let audit: unknown = null;
    if (deps.pool) {
      try {
        const has = await deps.pool.query<{ t: string | null }>(`SELECT to_regclass('audit_event')::text AS t`);
        if (has.rows[0]?.t) {
          const r = await deps.pool.query<{ source: string; n: string }>(`SELECT source, count(*) AS n FROM audit_event WHERE occurred_at > now() - interval '24 hours' GROUP BY source ORDER BY source`);
          audit = { last24h: Object.fromEntries(r.rows.map((x) => [x.source, Number(x.n)])) };
        }
      } catch { /* the ledger is optional */ }
    }
    const enabledTools = TOOL_DEFINITIONS.filter((t) => toolAllowed(t.name));
    return {
      version: opts.version,
      startedAt: new Date(deps.startedAt).toISOString(),
      uptimeSeconds: Math.round((Date.now() - deps.startedAt) / 1000),
      node: process.version,
      autotaskAuth: tenant ? authBlockStatus(tenant) : null,
      outsideTraffic: tenant ? outsideTraffic() : null,
      mcpTraffic: mcpTrafficSummary(24),
      api: tenant ? { server: usageSnapshot(tenant, 15), autotask: thresholdCache?.value ?? null, autotaskCheckedAt: thresholdCache ? new Date(thresholdCache.at).toISOString() : null } : null,
      postgres: { enabled: pg.enabled, ok: pg.ok, latencyMs: pg.latencyMs ?? null, error: pg.error ?? null },
      shadow: rt ? {
        verify: rt.lastVerify() ?? (await rt.store.verifyRuns(1).then((r) => (r[0]?.report as Record<string, unknown> | undefined) ?? null).catch(() => null)),
        enabled: true, serveReads: rt.serveReads, syncEnabled: rt.syncEnabled, maxAgeSeconds: rt.maxAgeSeconds, pauseAtPct: rt.sync.pauseAtPct, pendingRowRefreshes: rt.sync.dirtyCount(),
        lastRun: last ? { at: last.at, calls: last.report.calls, skipped: last.report.skipped ?? null, entities: last.report.entities } : null,
        entities: states.map((s) => {
          const times = [s.last_incremental_at, s.last_full_at, s.last_backfill_at].filter(Boolean).map((d) => new Date(d as Date).getTime());
          const at = times.length ? Math.max(...times) : null;
          return { entity: s.entity, rows: s.row_count, ready: s.backfill_done, lastSyncedAt: at ? new Date(at).toISOString() : null, ageSeconds: at ? Math.round((Date.now() - at) / 1000) : null,
            windowFrom: s.window_from ? new Date(s.window_from).toISOString().slice(0, 10) : null, apiCallsTotal: s.api_calls_total, lastError: s.last_error, lastErrorAt: s.last_error_at ? new Date(s.last_error_at).toISOString() : null };
        }),
      } : { enabled: false, flag: loadPgFlags(env).shadow },
      tools: {
        total: TOOL_DEFINITIONS.length, enabled: enabledTools.length,
        writeTools: TOOL_DEFINITIONS.filter((t) => isWriteTool(t.name)).length,
        writesEnabled: settingValue<boolean>('tools.writesEnabled', env) && !entitlements().readOnly, planReadOnly: entitlements().readOnly, disabledCategories: settingValue<string[]>('tools.disabledCategories', env),
      },
      secrets: {
        autotaskCredentials: !!(env.AUTOTASK_USERNAME && env.AUTOTASK_SECRET && env.AUTOTASK_INTEGRATION_CODE),
        webhookSecret: !!env.AUTOTASK_WEBHOOK_SECRET,
      },
      audit,
    };
  };

  const idParam = (s: string | undefined): number => { const n = Number(s); if (!Number.isInteger(n) || n <= 0) throw new HttpError(404, 'Not found.'); return n; };

  async function api(ctx: Ctx, method: string, path: string): Promise<void> {
    const { req, res } = ctx;
    if (method !== 'GET' && method !== 'HEAD') {
      const bad = csrfProblem(req);
      if (bad) throw new HttpError(403, bad, 'csrf');
    }

    // ── session ──
    if (path === '/api/login' && method === 'POST') {
      const b = await readJson(req, 8 * 1024);
      const username = String(b.username ?? '').trim(), password = String(b.password ?? '');
      const wait = loginThrottled(ctx.ip, username);
      if (wait) throw new HttpError(429, `Too many failed sign-ins. Try again in ${Math.ceil(wait / 60)} minute(s).`, 'throttled');
      const u = validUsername(username) ? await store.findForLogin(username) : null;
      const ok = await verifyPassword(password, u?.passwordHash ?? await dummyPasswordHash());
      if (!u || !ok || u.disabled) {
        noteFailure(ctx.ip, username);
        void store.logEvent(username || null, 'login.failed', { reason: !u ? 'unknown user' : u.disabled ? 'disabled' : 'wrong password' }, ctx.ip).catch(() => undefined);
        throw new HttpError(401, 'Wrong username or password.', 'bad_credentials');
      }
      clearFailures(username);
      const s = await store.createSession(u.id, ctx.ip, header(req, 'user-agent') ?? null);
      await store.recordLogin(u.id);
      ctx.user = u;
      void log(ctx, 'login');
      const { passwordHash: _h, ...user } = u;
      return send(res, 200, { user: publicUser(user) }, { 'Set-Cookie': sessionCookie(s.token, ctx.secure) });
    }
    if (path === '/api/logout' && method === 'POST') {
      if (ctx.sessionHash) await store.deleteSession(ctx.sessionHash);
      return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(null, ctx.secure) });
    }
    if (path === '/api/me' && method === 'GET') {
      if (!ctx.user) throw new HttpError(401, 'Sign in first.', 'unauthenticated');
      return send(res, 200, { user: publicUser(ctx.user) });
    }
    if (path === '/api/me/password' && method === 'POST') {
      if (!ctx.user) throw new HttpError(401, 'Sign in first.', 'unauthenticated');
      const b = await readJson(req, 8 * 1024);
      const current = String(b.currentPassword ?? ''), next = b.newPassword;
      const hash = await store.passwordHashOf(ctx.user.id);
      if (!hash || !(await verifyPassword(current, hash))) throw new HttpError(400, 'Your current password is wrong.', 'bad_credentials');
      const problem = passwordProblem(next, ctx.user.username);
      if (problem) throw new HttpError(400, problem, 'weak_password');
      if (next === current) throw new HttpError(400, 'Choose a password different from the current one.', 'weak_password');
      await store.setPassword(ctx.user.id, next as string, false, ctx.sessionHash ?? undefined);
      void log(ctx, 'password.changed');
      return send(res, 200, { user: publicUser({ ...ctx.user, mustChangePassword: false }) });
    }

    // ── read-only (viewer and admin) ──
    if (path === '/api/status' && method === 'GET') { requireUser(ctx); return send(res, 200, await status()); }
    if (path === '/api/settings' && method === 'GET') { requireUser(ctx); return send(res, 200, { settings: settingsView() }); }
    if (path.startsWith('/api/calls') && method === 'GET') {
      requireUser(ctx);
      const q = new URL(req.url ?? '/', 'http://x').searchParams;
      const num = (k: string) => { const n = Number(q.get(k)); return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined; };
      const query: CallQuery = {};
      const limit = num('limit'), before = num('before'), toolCallId = num('toolCallId');
      if (limit) query.limit = limit;
      if (before) query.beforeId = before;
      if (toolCallId) query.toolCallId = toolCallId;
      if (q.get('tool')) query.tool = q.get('tool')!.slice(0, 100);
      if (q.get('source')) query.source = q.get('source')!.slice(0, 40);
      if (q.get('errors') === '1') query.errorsOnly = true;
      // A signed-in person is logged by resource id; show their name when the mirror has it.
      const people = path === '/api/calls/summary' || path === '/api/calls/tools' ? deps.pool ? await resourceNames(deps.pool) : new Map<number, string>() : new Map<number, string>();
      const named = <T extends { user: string | null }>(r: T): T => { const id = /^resource #(\d+)$/.exec(r.user ?? '')?.[1]; const n = id ? people.get(Number(id)) : undefined; return n ? { ...r, user: n } : r; };
      if (path === '/api/calls/summary') { const s = callerSummary(Math.min(num('minutes') ?? 60, 24 * 60)); return send(res, 200, { ...s, callers: s.callers.map(named) }); }
      if (path === '/api/calls/entities') return send(res, 200, readSourceReport(num('hours') ?? 24));
      if (path === '/api/calls/gaps') return send(res, 200, toolGapReport(num('hours') ?? 24));
      if (path === '/api/calls/tools') return send(res, 200, { calls: recentToolCalls(query).map(named) });
      if (path === '/api/calls/api') return send(res, 200, { calls: recentApiCalls(query) });
    }

    // ── Usage (admins: it names people): which applications and people use PSArelay, from hourly counts (0034) ──
    if ((path === '/api/usage' || path === '/api/usage/export') && method === 'GET') {
      requireUser(ctx, 'admin');
      if (!deps.pool) throw new HttpError(503, 'Usage history needs the Postgres layer.', 'no_pg');
      const days = Math.min(USAGE_KEEP_DAYS, Math.max(1, Math.floor(Number(new URL(req.url ?? '/', 'http://x').searchParams.get('days')) || 7)));
      let rep: AppUsageReport;
      try { rep = await appUsageReport(deps.pool, days); } catch (e) {
        if (/mcp_usage_hour/.test(String(e))) throw new HttpError(503, 'Run the database migrations (0034) first.', 'migration');
        throw e;
      }
      if (path === '/api/usage') return send(res, 200, rep);
      void log(ctx, 'usage.export', { days });
      return sendFile(res, `psarelay-usage-last-${days}-days.csv`, 'text/csv; charset=utf-8', toCsv(usageCsvRows(rep), ['app', 'type', 'appKnownBy', 'person', 'personKnownBy', 'possiblePeople', 'calls', 'lastUsedByApp']));
    }

    if (path === '/api/shadow/verify' && method === 'GET') {
      requireUser(ctx);
      const rt = getShadowRuntime();
      return send(res, 200, { runs: rt ? await rt.store.verifyRuns(14).catch(() => []) : [] });
    }
    // ── Deletes (admins): everything deleted in Autotask, with who (where Autotask records it) and the last copy ──
    if ((path === '/api/audit/deletes' || path === '/api/audit/deletes/export') && method === 'GET') {
      requireUser(ctx, 'admin');
      if (!deps.pool) throw new HttpError(503, 'The delete watch needs Postgres and the mirror.', 'no_pg');
      const days = Math.min(400, Math.max(1, Number(new URL(req.url ?? '/', 'http://x').searchParams.get('days')) || 30));
      const rep = await deleteReport(deps.pool, days);
      if (path === '/api/audit/deletes') return send(res, 200, { ...rep, shadow: !!getShadowRuntime() });
      void log(ctx, 'audit.deletes_export', { days });
      const rows = rep.rows.map((x) => ({
        deletedAt: x.at, kind: x.label, id: x.id, reference: x.reference ?? '', what: x.summary ?? '',
        parent: x.parent ? `${x.parent.type} ${x.parent.reference ?? `#${x.parent.id}`}` : '', company: x.company ? x.company.name ?? `#${x.company.id}` : '',
        deletedBy: x.deletedBy ? x.deletedBy.name ?? `#${x.deletedBy.id}` : 'not recorded by Autotask', lastSeenBeforeDelete: x.lastSeenAt ?? '', source: x.sources.join(' + '),
        lastCopy: x.lastCopy ? JSON.stringify(x.lastCopy) : '',
      }));
      return sendFile(res, `psarelay-deletes-last-${days}-days.csv`, 'text/csv; charset=utf-8', toCsv(rows));
    }
    // ── Edits (admins): who changed what — ticket history, mirror diffs of time entries / notes / calendar ──
    if (path.startsWith('/api/audit/edits')) {
      requireUser(ctx, 'admin');
      if (!deps.pool) throw new HttpError(503, 'The edit watch needs Postgres and the mirror.', 'no_pg');
      if (path === '/api/audit/edits/config' && method === 'PUT') {
        const b = await readJson(req, 8 * 1024);
        try {
          const c = await saveEditConfig(deps.pool, b, ctx.user!.username);
          void log(ctx, 'audit.edits_config', { ticketFields: c.ticketFields.length, timeByOthers: c.timeByOthers, notes: c.notes, calendar: c.calendar, maxCalls: c.maxCalls });
          return send(res, 200, { ok: true, message: 'Saved.', config: c });
        } catch (e) { if (e instanceof EditInputError) throw new HttpError(400, e.message, 'invalid'); throw e; }
      }
      if ((path === '/api/audit/edits' || path === '/api/audit/edits/export') && method === 'GET') {
        const days = Math.min(400, Math.max(1, Number(new URL(req.url ?? '/', 'http://x').searchParams.get('days')) || 7));
        const rep = await editReport(deps.pool, days);
        if (path === '/api/audit/edits') return send(res, 200, { ...rep, shadow: !!getShadowRuntime() });
        void log(ctx, 'audit.edits_export', { days });
        const rows = rep.rows.map((x) => ({
          changedAt: x.at, kind: x.label, id: x.id, reference: x.reference ?? '',
          on: x.parent ? `${x.parent.type} ${x.parent.reference ?? `#${x.parent.id}`}` : '', company: x.company ? x.company.name ?? `#${x.company.id}` : '',
          field: x.field ?? '', apiField: x.apiField ?? '', historyLabel: x.historyField ?? '', from: x.from ?? '', to: x.to ?? '',
          changedBy: x.by ? x.by.name ?? `#${x.by.id}` : 'not recorded by Autotask', entryOf: x.owner ? x.owner.name ?? `#${x.owner.id}` : '',
          system: x.system ? 'yes' : '', source: x.source,
        }));
        return sendFile(res, `psarelay-edits-last-${days}-days.csv`, 'text/csv; charset=utf-8', toCsv(rows));
      }
    }
    // ── Staff activity (admins): per person and business day, actions from the mirror + Entra sign-ins (0029) ──
    if (path.startsWith('/api/staff')) {
      requireUser(ctx, 'admin');
      if (!deps.pool) throw new HttpError(503, 'Staff activity reads the Postgres mirror.', 'no_pg');
      const tenant = (opts.apiUsername ?? '').toLowerCase();
      const pool = deps.pool;
      const q = new URL(req.url ?? '/', 'http://x').searchParams;
      const wrapStaff = async <T>(f: () => Promise<T>): Promise<T> => {
        try { return await f(); } catch (e) {
          if (e instanceof StaffInputError) throw new HttpError(400, e.message, 'invalid');
          if (/staff_signin/.test(String(e))) throw new HttpError(503, 'Run the database migrations (0029) first.', 'migration');
          throw e;
        }
      };
      const report = async () => {
        const c = await loadStaffConfig(pool);
        const days = Math.min(180, Math.max(1, Number(q.get('days')) || 30));
        return { c, r: await staffReport(pool, tenant, { days, source: c.source, usesSignIns: usesEntra(c) }) };
      };
      if (path === '/api/staff' && method === 'GET') {
        return wrapStaff(async () => {
          const { c, r } = await report();
          void log(ctx, 'staff.view', { days: r.days });
          return send(res, 200, { config: staffConfigView(c), sync: syncState(), report: r });
        });
      }
      if (path === '/api/staff/export' && method === 'GET') {
        return wrapStaff(async () => {
          const { r } = await report();
          void log(ctx, 'staff.export', { days: r.days });
          return sendFile(res, `psarelay-staff-activity-${r.from}-to-${r.to}.csv`, 'text/csv; charset=utf-8', toCsv(staffCsvRows(r)));
        });
      }
      if (path === '/api/staff/config' && method === 'PUT') {
        return wrapStaff(async () => {
          const b = await readJson(req, 8 * 1024);
          const c = await saveStaffConfig(pool, b, ctx.user!.username);
          void log(ctx, 'staff.config', { source: c.source, entra: !!c.entra });
          return send(res, 200, { ok: true, message: 'Saved.', config: staffConfigView(c) });
        });
      }
      if (path === '/api/staff/signins/sync' && method === 'POST') {
        return wrapStaff(async () => {
          let added: number;
          try { added = await syncSignIns(pool, tenant); } catch (e) {
            if (e instanceof StaffInputError) throw e;
            throw new HttpError(502, e instanceof Error ? e.message : String(e), 'graph');
          }
          void log(ctx, 'staff.signins_sync', { added });
          return send(res, 200, { ok: true, message: `Read Microsoft's sign-in log: ${added} new sign-in(s).` });
        });
      }
      throw new HttpError(404, 'Not found.');
    }
    if (path === '/api/actors/api-users' && method === 'GET') {
      requireUser(ctx);
      if (!deps.pool) throw new HttpError(503, 'The API-user audit reads the Postgres mirror.', 'no_pg');
      const q = new URL(req.url ?? '/', 'http://x').searchParams;
      const quietDays = Math.min(365, Math.max(7, Number(q.get('days')) || 90));
      const mcpApiUserId = await opts.service.resolveApiUserResourceId().catch(() => null);
      try { return send(res, 200, await auditApiUsers(deps.pool, { mcpApiUserId, quietDays })); } catch (e) { throw new HttpError(503, e instanceof Error ? e.message : String(e)); }
    }
    if (path === '/api/actors' && method === 'GET') {
      requireUser(ctx);
      const q = new URL(req.url ?? '/', 'http://x').searchParams;
      try {
        return send(res, 200, await opts.service.getActorRoster({ includeInactive: q.get('inactive') === '1' }));
      } catch (e) { throw new HttpError(502, `Could not load the resource roster: ${e instanceof Error ? e.message : String(e)}`); }
    }
    if (path === '/api/logs' && method === 'GET') {
      requireUser(ctx);
      const n = Number(new URL(req.url ?? '/', 'http://x').searchParams.get('limit')) || 200;
      return send(res, 200, { logs: recentLogs(n) });
    }
    if (path === '/api/export' && method === 'GET') {
      const u = requireUser(ctx);
      const q = new URL(req.url ?? '/', 'http://x').searchParams;
      const kind = q.get('kind') ?? 'bundle', format = q.get('format') === 'csv' && kind !== 'bundle' ? 'csv' : 'json';
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      let rows: Array<Record<string, unknown>>;
      if (kind === 'tools') rows = recentToolCalls({ limit: 10_000 }) as unknown as Array<Record<string, unknown>>;
      else if (kind === 'api') rows = recentApiCalls({ limit: 10_000 }) as unknown as Array<Record<string, unknown>>;
      else if (kind === 'logs') rows = recentLogs() as unknown as Array<Record<string, unknown>>;
      else if (kind === 'gaps') rows = (toolGapReport(24).raw as Array<Record<string, unknown>>).map((r) => ({ ...r, callers: (r.callers as Array<{ caller: string; count: number }>).map((c) => `${c.caller} x${c.count}`).join('; ') }));
      else if (kind === 'direct') rows = deps.pool ? await directCallCsvRows(deps.pool, 30) : [];
      else if (kind === 'entities') rows = (readSourceReport(24).entities as Array<Record<string, unknown>>).map((e) => ({ ...e, topCallers: (e.topCallers as Array<{ caller: string; count: number }>).map((c) => `${c.caller} x${c.count}`).join('; ') }));
      else if (kind === 'bundle') {
        const bundle = {
          exportedAt: new Date().toISOString(), exportedBy: u.username,
          note: 'PSArelay diagnostics. Contains no credentials, tool arguments or response bodies.',
          status: await status(), settings: settingsView(), callers: callerSummary(24 * 60),
          readsByEntity: readSourceReport(24),
          toolGaps: toolGapReport(24),
          toolCalls: recentToolCalls({ limit: 10_000 }), apiCalls: recentApiCalls({ limit: 10_000 }), serverLog: recentLogs(),
          ...(u.role === 'admin' ? { consoleActivity: await store.listEvents(500) } : {}),
        };
        void log(ctx, 'export', { kind });
        return sendFile(res, `psarelay-diagnostics-${stamp}.json`, 'application/json; charset=utf-8', JSON.stringify(bundle, null, 2));
      } else throw new HttpError(400, 'kind must be tools, api, entities, gaps, direct, logs or bundle.');
      void log(ctx, 'export', { kind, format });
      return format === 'csv'
        ? sendFile(res, `psarelay-${kind}-${stamp}.csv`, 'text/csv; charset=utf-8', toCsv(rows, CSV_COLUMNS[kind] ?? []))
        : sendFile(res, `psarelay-${kind}-${stamp}.json`, 'application/json; charset=utf-8', JSON.stringify(rows, null, 2));
    }

    // ── admin ──
    const settingMatch = /^\/api\/settings\/([A-Za-z0-9_.]+)$/.exec(path);
    if (settingMatch && method === 'PUT') {
      requireUser(ctx, 'admin');
      const key = settingMatch[1]!;
      const def = settingDef(key);
      if (!def) throw new HttpError(404, `Unknown setting "${key}".`);
      const b = await readJson(req);
      const before = settingValue(key, env);
      if (b.reset === true) {
        await store.clearSetting(key);
        clearOverride(key);
      } else {
        let v: unknown;
        try { v = coerceSetting(key, b.value); } catch (e) { throw new HttpError(400, (e as Error).message, 'invalid'); }
        const planLock = key === 'tools.writesEnabled' && v === true ? planWriteLock() : null;
        if (planLock) throw new HttpError(409, planLock, 'plan_read_only');
        await store.saveSetting(key, v, ctx.user!.username);
        setOverride(key, v);
      }
      applySettings();
      const after = settingValue(key, env);
      void log(ctx, b.reset === true ? 'setting.reset' : 'setting.changed', { key, from: before, to: after });
      return send(res, 200, { settings: settingsView() });
    }

    if (path === '/api/actions/auth-retry' && method === 'POST') {
      requireUser(ctx, 'admin');
      const tenant = opts.apiUsername?.toLowerCase();
      const cleared = tenant ? clearAuthBlock(tenant) : false;
      thresholdCache = null; // re-check usage (the probe) on the next dashboard refresh
      void log(ctx, 'action.auth_retry', { cleared });
      return send(res, 200, { ok: true, message: cleared ? 'Pause cleared. The next Autotask call will test the credentials. Watch the Calls page for a 200.' : 'There was no pause to clear.' });
    }
    if (path === '/api/actions/shadow-verify' && method === 'POST') {
      requireUser(ctx, 'admin');
      const rt = getShadowRuntime();
      if (!rt) throw new HttpError(409, 'The Postgres shadow is not running on this server.');
      void log(ctx, 'action.shadow_verify');
      void rt.verify({ trigger: `manual (${ctx.user!.username})` }).catch((e) => opts.logger.error('admin: shadow verify failed', e));
      return send(res, 202, { ok: true, message: 'Mirror check started (about 2 Autotask calls per entity). The result appears on the dashboard in a minute.' });
    }
    if (path === '/api/actions/shadow-sync' && method === 'POST') {
      requireUser(ctx, 'admin');
      const rt = getShadowRuntime();
      if (!rt) throw new HttpError(409, 'The Postgres shadow is not running on this server.');
      void log(ctx, 'action.shadow_sync');
      void rt.runNow().catch((e) => opts.logger.error('admin: manual shadow sync failed', e));
      return send(res, 202, { ok: true, message: 'Sync started. Refresh the status in a minute to see the result.' });
    }

    // ── SLA credits (Kaseya platform downtime → monthly credit claims, copied into an email by an admin) ──
    if (path.startsWith('/api/sla')) {
      requireUser(ctx, 'admin');
      if (!deps.pool) throw new HttpError(503, 'SLA credits need Postgres.', 'no_pg');
      const tenant = (opts.apiUsername ?? '').toLowerCase();
      if (!tenant) throw new HttpError(503, 'No Autotask API user is configured.', 'no_tenant');
      const pool = deps.pool;
      const sla = new SlaStore(pool, tenant);
      const wrap = async <T>(f: () => Promise<T>): Promise<T> => {
        try { return await f(); } catch (e) {
          if (e instanceof SlaInputError) throw new HttpError(400, e.message, 'invalid');
          if (/column "(part|period_keys|submitted_on|note|outcome|credit_amount|outcome_at|outcome_by|updated_by)"|no unique or exclusion constraint/.test(String(e))) throw new HttpError(503, 'Run the database migrations (0030) first.', 'migration');
          if (/autotask_outage|kaseya_incident|sla_claim/.test(String(e))) throw new HttpError(503, 'Run the database migrations (0027) first.', 'migration');
          throw e;
        }
      };
      const platformList = async () => {
        try { return await fetchStatusPlatforms(); } catch (e) {
          throw new HttpError(502, `Couldn't read Kaseya's status page (${statusPageUrl()}): ${(e as Error).message}`, 'status_page');
        }
      };
      const claimMatch = /^\/api\/sla\/claims\/(\d+)(\/sent|\/send|\/dismiss|\/submission|\/unsubmit|\/portal)?$/.exec(path);
      if (path === '/api/sla/mail' && (method === 'PUT' || method === 'DELETE')) {
        return wrap(async () => {
          const b = method === 'DELETE' ? null : await readJson(req, 16 * 1024) as Record<string, unknown>;
          await sla.saveMail(b, ctx.user!.username);
          const v = await sla.mail();
          void log(ctx, method === 'DELETE' ? 'sla.mail_removed' : 'sla.mail_changed', v ? { tenantId: v.tenantId, clientId: v.clientId, sender: v.sender } : {});
          return send(res, 200, { ok: true, mail: v });
        });
      }
      if (path === '/api/sla/mail/test' && method === 'POST') {
        return wrap(async () => {
          const cfg = await sla.mailConfig();
          try {
            await sendGraphMail(cfg, { to: [cfg.sender], subject: 'PSArelay test — SLA credit mail', text: `Sent from the PSArelay console by ${ctx.user!.username}. If this arrived, SLA credit claims can be emailed from ${cfg.sender}.` });
          } catch (e) {
            void log(ctx, 'sla.mail_tested', { ok: false, error: (e as Error).message.slice(0, 300) });
            return send(res, 200, { ok: false, message: (e as Error).message });
          }
          void log(ctx, 'sla.mail_tested', { ok: true, sender: cfg.sender });
          return send(res, 200, { ok: true, message: `Test sent to ${cfg.sender} (to itself). Check that mailbox's inbox.` });
        });
      }
      if (path === '/api/sla' && method === 'GET') {
        return wrap(async () => {
          const settings = await sla.load();
          // ?month=YYYY-MM adds one earlier month (an outage before last month still gets its claim).
          let shown: Date[];
          try { shown = monthsToShow(new Date(), new URL(req.url ?? '/', 'http://x').searchParams.get('month')); }
          catch (e) { throw new HttpError(400, e instanceof Error && !/^not a month/.test(e.message) ? `${e.message[0].toUpperCase()}${e.message.slice(1)}.` : 'month must be YYYY-MM.', 'invalid'); }
          const months = [];
          for (const m of shown) {
            const [drafts, rows] = await Promise.all([sla.draftsFor(m), sla.claimRowsOf(m)]);
            months.push({ month: m.toISOString().slice(0, 10), platforms: drafts.map((d) => ({ ...d, ...monthState(d, rows.get(d.platform) ?? []) })) });
          }
          return send(res, 200, { settings, mail: await sla.mail(), statusPage: statusPageUrl(), months, claims: (await sla.claims()).map((c) => ({ ...c, caseWait: c.status === 'sent' ? caseWait({ ref: c.sentRef, outcome: c.outcome, sentAt: c.sentAt, submittedOn: c.submittedOn }) : null })), checks: checkStatuses(), checkPresets: API_CHECK_PRESETS });
        });
      }
      // Earlier months at a glance: every watched platform, the 24 months before last month, and where each claim stands.
      if (path === '/api/sla/history' && method === 'GET') {
        return wrap(async () => send(res, 200, { months: await sla.history() }));
      }
      // Not applicable: a platform's month that won't be claimed (with a reason); undo removes the mark.
      if ((path === '/api/sla/not-applicable' || path === '/api/sla/not-applicable/undo') && method === 'POST') {
        return wrap(async () => {
          const b = await readJson(req, 4 * 1024) as { month?: string; platform?: string; reason?: string };
          let month: Date;
          try { month = monthStart(String(b.month ?? '')); } catch { throw new HttpError(400, 'month must be YYYY-MM.', 'invalid'); }
          if (month.getTime() > monthStart(new Date()).getTime()) throw new HttpError(400, 'That month hasn\'t started.', 'invalid');
          const platform = String(b.platform ?? '');
          const iso = month.toISOString().slice(0, 7);
          if (path.endsWith('/undo')) {
            const n = await sla.clearNotApplicable(month, platform);
            void log(ctx, 'sla.not_applicable_cleared', { month: iso, platform, removed: n });
            return send(res, 200, { ok: true, message: n ? `${platform} ${iso} can be claimed again.` : 'It wasn\'t marked not applicable.' });
          }
          const row = await sla.markNotApplicable(month, platform, b.reason, ctx.user!.username);
          void log(ctx, 'sla.not_applicable', { id: row.id, month: iso, platform, reason: row.note });
          return send(res, 200, { ok: true, message: `${platform} ${iso} marked not applicable.`, claim: row });
        });
      }
      // The usage log (migration 0028): other integrations' share of the database's API limit, and a vendor notice.
      if ((path === '/api/sla/usage' && method === 'GET') || (path === '/api/sla/usage/notice' && method === 'POST')) {
        const q = new URL(req.url ?? '/', 'http://x').searchParams;
        const b: Record<string, unknown> = method === 'POST' ? await readJson(req, 8 * 1024) : {};
        const days = Math.min(400, Math.max(1, Math.round(Number(b.days ?? q.get('days') ?? 30)) || 30));
        try {
          const settings = await sla.load();
          const report = await usageReport(pool, tenant, days, settings.usageAlertPct || USAGE_ALERT_DEFAULT_PCT);
          if (method === 'GET') return send(res, 200, { report: { ...report, hours: undefined }, hours: report.hours.slice(-24 * 7), now: outsideTraffic(), alertPct: settings.usageAlertPct });
          const str = (k: string) => (typeof b[k] === 'string' ? (b[k] as string).slice(0, 200) : undefined);
          void log(ctx, 'sla.vendor_notice', { days });
          return send(res, 200, { notice: vendorNotice(report, { vendor: str('vendor'), integration: str('integration'), from: str('from') ?? (settings.reference || undefined) }), bursts: report.bursts.length });
        } catch (e) {
          if (/api_usage_sample/.test(String(e))) throw new HttpError(503, 'Run the database migrations (0028) first.', 'migration');
          throw e;
        }
      }
      if (path === '/api/sla/platforms' && method === 'GET') {
        return send(res, 200, { statusPage: statusPageUrl(), platforms: await platformList() });
      }
      if (path === '/api/sla/settings' && method === 'PUT') {
        return wrap(async () => {
          const b = await readJson(req, 64 * 1024) as Record<string, unknown>;
          const prev = await sla.load();
          let s;
          try {
            s = settingsFromInput(b, prev);
            if (b.monitor && typeof b.monitor === 'object') {
              const m = b.monitor as Record<string, unknown>;
              const ticked = (Array.isArray(m.platforms) ? m.platforms.length : 0) + (Array.isArray(m.components) ? m.components.length : 0);
              s.monitor = selectionFromInput(m, ticked ? await platformList() : [], prev.monitor);
            }
            if (b.apiChecks && typeof b.apiChecks === 'object') s.apiChecks = apiChecksFromInput(b.apiChecks as Record<string, unknown>, prev.apiChecks);
          } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(400, (e as Error).message, 'invalid'); }
          await sla.saveSettings(s, ctx.user!.username);
          // Pick up recent incidents for newly ticked platforms right away (the background poll does the rest).
          if (s.monitor.platforms.length + s.monitor.components.length > 0) {
            await pollStatusPage(pool, 'recent').then((p) => notifyIncidentChanges(p.changes, s), () => undefined);
          }
          void log(ctx, 'sla.settings_changed', {
            enabled: s.enabled, delivery: s.delivery, thresholdMinutes: s.thresholdMinutes, measuredAutotask: s.monitor.measuredAutotask,
            platforms: watchedPlatforms(s.monitor, s.apiChecks), apiChecks: { autotask: s.apiChecks.autotask, http: s.apiChecks.http.map((c) => c.url) },
          });
          return send(res, 200, { ok: true });
        });
      }
      if (path === '/api/sla/refresh' && method === 'POST') {
        return wrap(async () => {
          let n: number;
          try {
            const settings = await sla.load();
            const recent = await pollStatusPage(pool, 'recent');
            const open = await pollStatusPage(pool, 'unresolved');
            notifyIncidentChanges([...recent.changes, ...open.changes], settings);
            n = recent.count + open.count;
          } catch (e) {
            throw new HttpError(502, `Couldn't read Kaseya's status page: ${(e as Error).message}`, 'status_page');
          }
          return send(res, 200, { ok: true, message: `Read ${n} incident(s) from ${statusPageUrl()}.` });
        });
      }
      if (path === '/api/sla/override' && method === 'POST') {
        return wrap(async () => {
          const b = await readJson(req, 4 * 1024) as { key?: unknown; counted?: unknown };
          const counted = b.counted === true ? true : b.counted === false ? false : null;
          await sla.setOverride(String(b.key ?? ''), counted, ctx.user!.username);
          void log(ctx, 'sla.period_override', { key: String(b.key), counted });
          return send(res, 200, { ok: true, message: counted === null ? 'Back to the rules.' : counted ? 'Counted.' : 'Left out.' });
        });
      }
      if (path === '/api/sla/support-case' && method === 'POST') {
        return wrap(async () => {
          const b = await readJson(req, 4 * 1024) as { key?: unknown; ref?: unknown };
          const ref = await sla.setSupportCase(String(b.key ?? ''), b.ref, ctx.user!.username);
          void log(ctx, 'sla.support_case', { key: String(b.key), ref });
          return send(res, 200, { ok: true, message: ref ? `Support case ${ref} recorded — Build claim draft again to put it in the claim.` : 'Support case removed.' });
        });
      }
      if (path === '/api/sla/claims/build' && method === 'POST') {
        return wrap(async () => {
          const b = await readJson(req, 4 * 1024) as { month?: string; platform?: string };
          let month: Date;
          try { month = monthStart(String(b.month ?? '')); } catch { throw new HttpError(400, 'month must be YYYY-MM.', 'invalid'); }
          if (month.getTime() > monthStart(new Date()).getTime()) throw new HttpError(400, 'That month hasn\'t started.', 'invalid');
          const platform = String(b.platform ?? '');
          const [draft] = await sla.draftsFor(month, Date.now(), platform);
          if (!draft) throw new HttpError(400, `${platform || 'That platform'} isn't being watched.`, 'invalid');
          if (draft.submissions.length && !draft.downtimeSeconds) throw new HttpError(409, `Every counted ${draft.platform} period in ${draft.monthLabel} is already in a submitted claim.`, 'sent');
          const row = await sla.saveDraft(draft, { force: true });
          if (!row) throw new HttpError(409, `The ${draft.platform} claim for ${draft.monthLabel} is being sent — reload the page.`, 'sent');
          void log(ctx, 'sla.claim_built', { month: draft.month, platform: draft.platform, downtimeSeconds: draft.downtimeSeconds, incidents: draft.countedIncidents });
          return send(res, 200, { ok: true, claim: row, qualifies: draft.qualifies });
        });
      }
      // Mark a platform's month as submitted to the vendor (case number required): its open draft, or one built now
      // from the counted periods not yet claimed.
      if (path === '/api/sla/claims/submit' && method === 'POST') {
        return wrap(async () => {
          const b = await readJson(req, 8 * 1024) as { month?: string; platform?: string; ref?: unknown; submittedOn?: unknown; note?: unknown };
          let month: Date;
          try { month = monthStart(String(b.month ?? '')); } catch { throw new HttpError(400, 'month must be YYYY-MM.', 'invalid'); }
          if (month.getTime() > monthStart(new Date()).getTime()) throw new HttpError(400, 'That month hasn\'t started.', 'invalid');
          const row = await sla.submitFor(month, String(b.platform ?? ''), { ref: b.ref, submittedOn: b.submittedOn, note: b.note }, ctx.user!.username);
          void log(ctx, 'sla.claim_submitted', { id: row.id, month: row.month, platform: row.platform, part: row.part, ref: row.sentRef, submittedOn: row.submittedOn, periods: row.periodKeys });
          return send(res, 200, { ok: true, message: `Marked as submitted (case ${row.sentRef}).`, claim: row });
        });
      }
      if (claimMatch) {
        const id = idParam(claimMatch[1]);
        return wrap(async () => {
          if (!claimMatch[2] && method === 'PUT') {
            const b = await readJson(req, 64 * 1024) as Record<string, unknown>;
            const row = await sla.editDraft(id, { subject: b.subject, bodyText: b.bodyText });
            void log(ctx, 'sla.claim_edited', { id, month: row.month, platform: row.platform });
            return send(res, 200, { ok: true, claim: row });
          }
          // A claim sent by email that made no ticket: its text for Kaseya's portal (the routing steps in place of the
          // direct opening), to open it there and record that case number.
          if (claimMatch[2] === '/portal' && method === 'GET') {
            const c = await sla.claim(id);
            if (!c) throw new HttpError(404, 'No such claim.');
            const s = await sla.load();
            return send(res, 200, { ...portalVersion(c, s.accountManager), portalUrl: s.portalUrl || null });
          }
          if (claimMatch[2] === '/dismiss' && method === 'POST') {
            await sla.dismiss(id, ctx.user!.username);
            void log(ctx, 'sla.claim_dismissed', { id });
            return send(res, 200, { ok: true });
          }
          if (claimMatch[2] === '/sent' && method === 'POST') {
            const b = await readJson(req, 8 * 1024) as { ref?: unknown; submittedOn?: unknown; note?: unknown };
            // Through the portal the case number is what ties the claim to Kaseya's answer: required. By email, optional.
            const requireRef = (await sla.load()).delivery !== 'email';
            const row = await sla.markSent(id, ctx.user!.username, { ref: b.ref, submittedOn: b.submittedOn, note: b.note }, { requireRef });
            void log(ctx, 'sla.claim_marked_sent', { id, month: row.month, platform: row.platform, part: row.part, ref: row.sentRef, submittedOn: row.submittedOn });
            return send(res, 200, { ok: true, message: row.sentRef ? `Marked as submitted (case ${row.sentRef}).` : 'Marked as sent.', claim: row });
          }
          if (claimMatch[2] === '/submission' && method === 'PUT') {
            const b = await readJson(req, 8 * 1024) as Record<string, unknown>;
            const before = await sla.claim(id);
            const row = await sla.updateSubmission(id, { ref: b.ref, submittedOn: b.submittedOn, note: b.note, outcome: b.outcome, creditAmount: b.creditAmount }, ctx.user!.username);
            void log(ctx, 'sla.claim_submission_edited', {
              id, month: row.month, platform: row.platform, ref: row.sentRef, submittedOn: row.submittedOn, outcome: row.outcome, creditAmount: row.creditAmount,
              was: before ? { ref: before.sentRef, submittedOn: before.submittedOn, outcome: before.outcome, creditAmount: before.creditAmount } : null,
            });
            return send(res, 200, { ok: true, message: 'Submission updated.', claim: row });
          }
          if (claimMatch[2] === '/unsubmit' && method === 'POST') {
            const before = await sla.claim(id);
            const row = await sla.unsubmit(id, ctx.user!.username);
            void log(ctx, 'sla.claim_unsubmitted', { id, month: row.month, platform: row.platform, was: before ? { ref: before.sentRef, submittedOn: before.submittedOn, sentBy: before.sentBy, outcome: before.outcome } : null });
            return send(res, 200, { ok: true, message: 'Submission undone — the claim is a draft again and its periods are claimable.', claim: row });
          }
          if (claimMatch[2] === '/send' && method === 'POST') {
            let row;
            try { row = await sla.send(id, ctx.user!.username); } catch (e) {
              if (e instanceof SlaInputError) throw e;
              void log(ctx, 'sla.claim_send_failed', { id, error: (e as Error).message.slice(0, 300) });
              return send(res, 200, { ok: false, message: (e as Error).message });
            }
            void log(ctx, 'sla.claim_sent', { id, month: row.month, platform: row.platform, to: row.to, cc: row.cc, from: row.sentFrom });
            return send(res, 200, { ok: true, message: `Sent to ${row.to.join(', ')} from ${row.sentFrom}.`, claim: row });
          }
          throw new HttpError(404, 'Not found.');
        });
      }
      throw new HttpError(404, 'Not found.');
    }

    // ── Service changes (Kaseya's changes of service / contract: logged by hand or from release notes, followed up) ──
    if (path.startsWith('/api/changes')) {
      requireUser(ctx, 'admin');
      if (!deps.pool) throw new HttpError(503, 'Service changes need Postgres.', 'no_pg');
      const tenant = (opts.apiUsername ?? '').toLowerCase();
      if (!tenant) throw new HttpError(503, 'No Autotask API user is configured.', 'no_tenant');
      const chg = new ChangeStore(deps.pool, tenant);
      const wrap = async <T>(f: () => Promise<T>): Promise<T> => {
        try { return await f(); } catch (e) {
          if (e instanceof ChangeInputError) throw new HttpError(400, e.message, 'invalid');
          if (/service_change|kaseya_release/.test(String(e))) throw new HttpError(503, 'Run the database migrations (0031) first.', 'migration');
          throw e;
        }
      };
      const calendar = async () => {
        if (calendarCache && Date.now() - calendarCache.at < 3_600_000) return calendarCache.list;
        try { const list = await fetchReleaseCalendar(); calendarCache = { at: Date.now(), list }; return list; } catch (e) {
          throw new HttpError(502, `Couldn't read Kaseya's release calendar (${releaseCalendarUrl()}): ${(e as Error).message}`, 'release_calendar');
        }
      };
      const summary = (c: { id: number; product: string; title: string; noticeDate: string; effectiveDate: string | null; status: string; caseRef: string | null; outcome: string | null }) =>
        ({ id: c.id, product: c.product, title: c.title, noticeDate: c.noticeDate, effectiveDate: c.effectiveDate, status: c.status, caseRef: c.caseRef, outcome: c.outcome });
      const m = /^\/api\/changes\/(\d+)(?:\/(action|files)(?:\/(\d+))?)?$/.exec(path);
      const rel = /^\/api\/changes\/releases\/([A-Za-z0-9_.-]{1,120})\/(dismiss|log)$/.exec(path);
      return wrap(async () => {
        if (path === '/api/changes' && method === 'GET') {
          return send(res, 200, {
            settings: await chg.load(), changes: await chg.list(), releases: await chg.releases(['new']),
            calendarUrl: releaseCalendarUrl(), defaultProducts: DEFAULT_WATCHED_PRODUCTS, sources: CHANGE_SOURCES,
          });
        }
        if (path === '/api/changes/products' && method === 'GET') {
          return send(res, 200, { calendarUrl: releaseCalendarUrl(), products: productsOf(await calendar()) });
        }
        if (path === '/api/changes/settings' && method === 'PUT') {
          const b = await readJson(req, 8 * 1024);
          const list = Array.isArray(b.products) ? [...new Set(b.products.map(String))] : null;
          if (!list || list.length > 60 || list.some((p) => !/^[a-z0-9][a-z0-9-]{0,39}$/.test(p))) throw new HttpError(400, 'products: a list of the calendar\'s product ids.', 'invalid');
          const prev = await chg.load();
          await chg.saveSettings({ ...prev, products: list }, ctx.user!.username);
          void log(ctx, 'changes.settings_changed', { products: list });
          // Newly ticked products: read the calendar now, so their existing entries become the baseline.
          let message = list.length ? 'Saved.' : 'Saved — the release calendar is no longer read.';
          if (list.some((p) => !prev.baselined.includes(p))) {
            try { await chg.storeReleases(await calendar(), ctx.user!.username); message = 'Saved — release notes already listed are the baseline; new ones will show under Possible changes.'; } catch (e) {
              message = `Saved, but the release calendar couldn't be read yet: ${(e as Error).message}. It is retried every 6 hours.`;
            }
          }
          return send(res, 200, { ok: true, message });
        }
        if (path === '/api/changes/poll' && method === 'POST') {
          calendarCache = null;
          const fresh = await chg.storeReleases(await calendar(), ctx.user!.username);
          notifyNewReleases(fresh);
          return send(res, 200, { ok: true, message: fresh.length ? `${fresh.length} new release note(s) to review.` : 'Nothing new on the release calendar.' });
        }
        if (path === '/api/changes/releases/dismiss-all' && method === 'POST') {
          const n = await chg.dismissAllReleases(ctx.user!.username);
          void log(ctx, 'changes.releases_dismissed', { count: n });
          return send(res, 200, { ok: true, message: `Dismissed ${n}.` });
        }
        if (rel && method === 'POST') {
          if (rel[2] === 'dismiss') {
            await chg.dismissRelease(rel[1]!, ctx.user!.username);
            void log(ctx, 'changes.release_dismissed', { release: rel[1] });
            return send(res, 200, { ok: true, message: 'Dismissed.' });
          }
          const c = await chg.logRelease(rel[1]!, await readJson(req, 64 * 1024), ctx.user!.username);
          void log(ctx, 'changes.logged', { ...summary(c), release: rel[1] });
          notifyChangeLogged(c, ctx.user!.username);
          return send(res, 200, { ok: true, message: 'Logged — fill in the effective date and our impact.', change: c });
        }
        if (path === '/api/changes' && method === 'POST') {
          const c = await chg.create(await readJson(req, 64 * 1024), ctx.user!.username);
          void log(ctx, 'changes.logged', summary(c));
          notifyChangeLogged(c, ctx.user!.username);
          return send(res, 200, { ok: true, message: 'Logged.', change: c });
        }
        if (m) {
          const id = idParam(m[1]);
          if (!m[2] && method === 'PUT') {
            const before = await chg.get(id);
            const c = await chg.update(id, await readJson(req, 64 * 1024), ctx.user!.username);
            void log(ctx, 'changes.edited', { ...summary(c), was: before ? summary(before) : null });
            return send(res, 200, { ok: true, message: 'Saved.', change: c });
          }
          if (!m[2] && method === 'DELETE') {
            const c = await chg.remove(id);
            void log(ctx, 'changes.removed', { ...summary(c), summary: c.summary.slice(0, 500), files: c.files.map((f) => f.name) });
            return send(res, 200, { ok: true, message: 'Removed.' });
          }
          if (m[2] === 'action' && method === 'POST') {
            const before = await chg.get(id);
            const c = await chg.act(id, await readJson(req, 8 * 1024), ctx.user!.username);
            void log(ctx, 'changes.action', { ...summary(c), submittedOn: c.submittedOn, creditAmount: c.creditAmount, was: before ? summary(before) : null });
            return send(res, 200, { ok: true, message: c.status === 'submitted' ? `Marked as submitted (case ${c.caseRef}).` : c.status === 'open' ? 'Back to open.' : `Marked ${c.status}.`, change: c });
          }
          if (m[2] === 'files' && !m[3] && method === 'POST') {
            // Base64 in JSON: a 5 MB file is ~6.7 MB encoded.
            const f = await chg.addFile(id, await readJson(req, 7 * 1024 * 1024 + 4096) as { name?: unknown; data?: unknown }, ctx.user!.username);
            void log(ctx, 'changes.file_added', { id, file: f.name, size: f.size });
            return send(res, 200, { ok: true, message: 'Screenshot added.', file: f });
          }
          if (m[2] === 'files' && m[3] && method === 'GET') {
            const f = await chg.file(id, idParam(m[3]));
            if (!f) throw new HttpError(404, 'Not found.');
            res.writeHead(200, {
              ...SECURITY_HEADERS, 'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox", 'Content-Type': f.mime,
              'Content-Length': String(f.bytes.length), 'Cache-Control': 'private, no-store', 'Content-Disposition': `inline; filename="${f.name.replace(/"/g, '')}"`,
            });
            res.end(f.bytes);
            return;
          }
          if (m[2] === 'files' && m[3] && method === 'DELETE') {
            await chg.removeFile(id, idParam(m[3]));
            void log(ctx, 'changes.file_removed', { id, fileId: Number(m[3]) });
            return send(res, 200, { ok: true, message: 'Removed.' });
          }
        }
        throw new HttpError(404, 'Not found.');
      });
    }

    // ── notifications (Discord / Teams / Slack / JSON webhooks) ──
    if (path === '/api/notifications' && method === 'GET') {
      requireUser(ctx);
      const n = getNotifier();
      return send(res, 200, {
        channels: n.getChannels().map((c) => channelView(c, n.channelStatus(c.id))),
        events: NOTIFY_EVENTS, kinds: CHANNEL_KINDS,
      });
    }
    const saveChannels = async (list: NotifyChannel[]) => {
      await store.saveSetting(NOTIFY_SETTING_KEY, list, ctx.user!.username);
      getNotifier().setChannels(list);
    };
    if (path === '/api/notifications' && method === 'POST') {
      requireUser(ctx, 'admin');
      const list = getNotifier().getChannels();
      let c: NotifyChannel;
      try { c = channelFromInput(await readJson(req), null, list.length); } catch (e) { if (e instanceof ChannelInputError) throw new HttpError(400, e.message, 'invalid'); throw e; }
      await saveChannels([...list, c]);
      void log(ctx, 'notify.channel_added', channelLogDetails(c));
      return send(res, 200, { ok: true, id: c.id });
    }
    const chMatch = /^\/api\/notifications\/([0-9a-f-]{36})(\/test)?$/.exec(path);
    if (chMatch) {
      requireUser(ctx, 'admin');
      const list = getNotifier().getChannels();
      const existing = list.find((c) => c.id === chMatch[1]);
      if (!existing) throw new HttpError(404, 'No such channel.');
      if (chMatch[2] && method === 'POST') {
        const r = await getNotifier().send(existing, {
          type: 'test', severity: 'info', title: 'Test notification from the PSArelay',
          detail: `Sent from the admin console by ${ctx.user!.username}. If you can read this, "${existing.name}" is set up correctly.`,
          fields: { events: existing.events.length ? existing.events.join(', ') : 'none selected yet' },
        });
        void log(ctx, 'notify.channel_tested', { id: existing.id, name: existing.name, ok: r.ok, ...(r.error ? { error: r.error } : {}) });
        return send(res, 200, r.ok ? { ok: true, message: `Test sent to "${existing.name}".` } : { ok: false, message: `The test did not go through: ${r.error}` });
      }
      if (!chMatch[2] && method === 'PUT') {
        let c: NotifyChannel;
        try { c = channelFromInput(await readJson(req), existing, list.length); } catch (e) { if (e instanceof ChannelInputError) throw new HttpError(400, e.message, 'invalid'); throw e; }
        await saveChannels(list.map((x) => (x.id === c.id ? c : x)));
        void log(ctx, 'notify.channel_changed', channelLogDetails(c));
        return send(res, 200, { ok: true });
      }
      if (!chMatch[2] && method === 'DELETE') {
        await saveChannels(list.filter((x) => x.id !== existing.id));
        void log(ctx, 'notify.channel_removed', channelLogDetails(existing));
        return send(res, 200, { ok: true });
      }
    }

    // ── the Autotask API user: entered, tested (carefully — failed logins lock the user) and saved in the console ──
    if (path.startsWith('/api/autotask/credentials')) {
      requireUser(ctx, 'admin');
      const cstore = deps.pool ? new CredentialStore(deps.pool) : null;
      const stored = cstore ? await cstore.summary().catch(() => null) : null;
      if (path === '/api/autotask/credentials' && method === 'GET') {
        const src = credentialSource();
        return send(res, 200, { source: src.from, problem: src.problem, username: opts.service.apiUsername() || null, stored, key: secretKeyStatus(), pg: !!deps.pool });
      }
      const input = async () => {
        const b = await readJson(req, 4 * 1024);
        const c: AutotaskCredentials = { username: String(b.username ?? '').trim(), secret: String(b.secret ?? ''), integrationCode: String(b.integrationCode ?? '').trim(), apiUrl: String(b.apiUrl ?? '').trim() || undefined };
        return c;
      };
      // The database this server already mirrors: a different one is refused.
      const currentCi = async () => stored?.databaseCi ?? (opts.service.apiUsername() ? (await lookupZone(opts.service.apiUsername()).catch(() => null))?.ci ?? null : null);
      if (path === '/api/autotask/credentials/test' && method === 'POST') {
        const c = await input();
        let r;
        try { r = await credentialTester(opts.logger).test(c, { currentCi: await currentCi() }); } catch (e) { throw new HttpError(429, (e as Error).message, 'limited'); }
        void log(ctx, 'autotask.credentials_tested', { username: c.username, ok: r.ok });
        return send(res, 200, r);
      }
      if (path === '/api/autotask/credentials' && method === 'POST') {
        if (!cstore) throw new HttpError(409, 'Saving credentials needs the Postgres layer (MCP_PG_ENABLED).', 'unavailable');
        const key = secretKeyStatus();
        if (!key.ok) throw new HttpError(409, key.detail, 'no_key');
        const c = await input();
        const passed = credentialTester(opts.logger).passedFor(c);
        if (!passed) throw new HttpError(409, 'Test these exact values first (a passing test is valid for 10 minutes).', 'untested');
        const before = opts.service.apiUsername();
        await cstore.save(c, { databaseCi: passed.zone?.ci ?? null, verifiedAs: passed.apiUser?.name ?? null, by: ctx.user!.username });
        opts.service.reconfigure(c);
        setCredentialSource('console');
        thresholdCache = null;
        void log(ctx, 'autotask.credentials_saved', { username: c.username, changedUser: before !== c.username.toLowerCase() });
        const restart = before && before !== c.username.toLowerCase();
        return send(res, 200, { ok: true, message: restart ? 'Saved and in use. The API user changed: restart the server (update-psarelay --recreate) so background jobs move to the new user too.' : 'Saved and in use — the next Autotask call uses the new credentials.' });
      }
      if (path === '/api/autotask/credentials/clear' && method === 'POST') {
        if (!cstore) throw new HttpError(409, 'Nothing is stored (no Postgres layer).', 'unavailable');
        const had = await cstore.clear();
        const env = process.env;
        if (env.AUTOTASK_USERNAME && env.AUTOTASK_SECRET && env.AUTOTASK_INTEGRATION_CODE) opts.service.reconfigure({ username: env.AUTOTASK_USERNAME, secret: env.AUTOTASK_SECRET, integrationCode: env.AUTOTASK_INTEGRATION_CODE, apiUrl: env.AUTOTASK_API_URL });
        setCredentialSource('environment');
        void log(ctx, 'autotask.credentials_cleared', { had });
        return send(res, 200, { ok: true, message: had ? 'Removed. The server uses the AUTOTASK_* environment variables again.' : 'Nothing was stored.' });
      }
    }

    // ── help: the guides of docs.psarelay.app, for every signed-in user ──
    if (path === '/api/help' && method === 'GET') {
      requireUser(ctx);
      const q = (new URL(req.url ?? '/', 'http://x').searchParams.get('q') ?? '').trim();
      return send(res, 200, q ? { hits: help().search(q) } : { groups: help().groups });
    }
    if (path === '/api/help/page' && method === 'GET') {
      requireUser(ctx);
      const p = help().page(new URL(req.url ?? '/', 'http://x').searchParams.get('slug') ?? '');
      if (!p) throw new HttpError(404, 'This help page does not exist.', 'not_found');
      return send(res, 200, p);
    }
    // ── access: tokens for /mcp, and the security posture (zero trust) ──
    if (path === '/api/security' && method === 'GET') {
      requireUser(ctx);
      const store = tokenStore(deps.pool);
      const activeTokens = store ? await store.activeCount().catch(() => null) : null;
      return send(res, 200, { checks: securityPosture({ pgEnabled: !!deps.pool, activeTokens }) });
    }
    if (path === '/api/access-tokens' && method === 'GET') {
      requireUser(ctx, 'admin');
      const store = tokenStore(deps.pool);
      if (!store) return send(res, 200, { available: false, tokens: [], required: settingValue<boolean>('security.requireMcpToken') === true });
      return send(res, 200, { available: true, tokens: await store.list(), required: settingValue<boolean>('security.requireMcpToken') === true, requiredOutside: settingValue<boolean>('security.requireTokenOutside') !== false });
    }
    if (path === '/api/access-tokens' && method === 'POST') {
      requireUser(ctx, 'admin');
      const store = tokenStore(deps.pool);
      if (!store) throw new HttpError(409, 'Access tokens need the Postgres layer (MCP_PG_ENABLED).', 'unavailable');
      const b = await readJson(req, 4 * 1024);
      const name = String(b.name ?? '').trim().slice(0, 80);
      if (!name) throw new HttpError(400, 'Give the token a name (who or what uses it, e.g. "n8n").', 'invalid');
      const rid = b.resourceId == null || b.resourceId === '' ? null : Number(b.resourceId);
      if (rid != null && (!Number.isInteger(rid) || rid <= 0)) throw new HttpError(400, 'The Autotask resource id must be a whole number.', 'invalid');
      const delegate = b.delegate === true;
      if (rid != null && delegate) throw new HttpError(400, 'A token is either for one person or a delegate, not both.', 'invalid');
      const days = b.expiresInDays == null || b.expiresInDays === '' ? null : Number(b.expiresInDays);
      if (days != null && (!Number.isInteger(days) || days < 1 || days > 3650)) throw new HttpError(400, 'Expiry is 1–3650 days, or empty for none.', 'invalid');
      const r = await store.create({ name, resourceId: rid, delegate, expiresAt: days ? new Date(Date.now() + days * 86_400_000).toISOString() : null, by: ctx.user!.username });
      void log(ctx, 'access.token_created', { id: r.item.id, name, resourceId: rid, delegate, expiresInDays: days });
      return send(res, 200, { token: r.token, item: r.item });
    }
    // Self-service: every console user manages their OWN tokens — always bound to the Autotask resource an
    // administrator linked them to, so a token never carries more than that person's own Autotask rights.
    if (path === '/api/me/tokens' && method === 'GET') {
      const u = requireUser(ctx);
      const store = tokenStore(deps.pool);
      const full = await deps.store.getUser(u.id);
      return send(res, 200, { available: !!store, linked: full?.autotaskResourceId != null ? { id: full.autotaskResourceId, name: full.autotaskResourceName } : null, tokens: store ? await store.listOwned(u.id) : [], mcpUrl: mcpUrl() });
    }
    if (path === '/api/me/tokens' && method === 'POST') {
      const u = requireUser(ctx);
      const store = tokenStore(deps.pool);
      if (!store) throw new HttpError(409, 'Access tokens need the Postgres layer (MCP_PG_ENABLED).', 'unavailable');
      const full = await deps.store.getUser(u.id);
      if (full?.autotaskResourceId == null) throw new HttpError(409, 'Your console user is not linked to an Autotask user yet — ask an administrator to link it (Users page).', 'not_linked');
      const b = await readJson(req, 4 * 1024);
      const name = String(b.name ?? '').trim().slice(0, 80) || 'My AI';
      const days = b.expiresInDays == null || b.expiresInDays === '' ? 180 : Number(b.expiresInDays);
      if (!Number.isInteger(days) || days < 1 || days > 365) throw new HttpError(400, 'Your own tokens last 1–365 days.', 'invalid');
      const r = await store.create({ name, resourceId: full.autotaskResourceId, ownerUserId: u.id, expiresAt: new Date(Date.now() + days * 86_400_000).toISOString(), by: u.username });
      void log(ctx, 'access.own_token_created', { id: r.item.id, name, resourceId: full.autotaskResourceId, expiresInDays: days });
      return send(res, 200, { token: r.token, item: r.item, mcpUrl: mcpUrl() });
    }
    // Connect your AI: how each client connects, and the person's AI-client sign-ins (OAuth).
    if (path === '/api/connect' && method === 'GET') {
      const u = requireUser(ctx);
      const base = oauthBase();
      const full = await deps.store.getUser(u.id);
      const reasons = [!base ? 'MCP_PUBLIC_URL is not set to the https address AI clients use (e.g. https://mcp.example.com)' : null, !deps.pool ? 'the Postgres layer is off' : null].filter(Boolean);
      const os = deps.pool ? new OAuthStore(deps.pool) : null;
      return send(res, 200, {
        mcpUrl: base?.resource ?? mcpUrl(), signIn: { ready: !reasons.length, reasons }, allowedClients: settingValue<string[]>('security.aiClients', env),
        linked: full?.autotaskResourceId != null ? { id: full.autotaskResourceId, name: full.autotaskResourceName } : null,
        connections: os && base ? await os.connectionsOf(u.id).catch(() => []) : [],
      });
    }
    const connMatch = /^\/api\/me\/connections\/([A-Za-z0-9_-]{10,64})\/revoke$/.exec(path);
    if (connMatch && method === 'POST') {
      const u = requireUser(ctx);
      if (!deps.pool) throw new HttpError(409, 'Needs the Postgres layer.', 'unavailable');
      const os = new OAuthStore(deps.pool);
      if ((await os.familyOwner(connMatch[1]!)) !== u.id) throw new HttpError(404, 'Not one of your connections.');
      await os.revokeFamily(connMatch[1]!, u.username);
      clearTokenCache();
      void log(ctx, 'oauth.disconnected', { family: connMatch[1] });
      return send(res, 200, { ok: true, message: 'Disconnected. The client must sign in again to use PSArelay.' });
    }
    const ownTok = /^\/api\/me\/tokens\/(\d+)\/revoke$/.exec(path);
    if (ownTok && method === 'POST') {
      const u = requireUser(ctx);
      const store = tokenStore(deps.pool);
      if (!store) throw new HttpError(409, 'Access tokens need the Postgres layer (MCP_PG_ENABLED).', 'unavailable');
      const ok = await store.revoke(Number(ownTok[1]), u.username, u.id);
      void log(ctx, 'access.own_token_revoked', { id: Number(ownTok[1]), ok });
      return send(res, 200, { ok, message: ok ? 'Revoked.' : 'Not one of your active tokens.' });
    }
    const tokMatch = /^\/api\/access-tokens\/(\d+)\/revoke$/.exec(path);
    if (tokMatch && method === 'POST') {
      requireUser(ctx, 'admin');
      const store = tokenStore(deps.pool);
      if (!store) throw new HttpError(409, 'Access tokens need the Postgres layer (MCP_PG_ENABLED).', 'unavailable');
      const ok = await store.revoke(Number(tokMatch[1]), ctx.user!.username);
      void log(ctx, 'access.token_revoked', { id: Number(tokMatch[1]), ok });
      return send(res, 200, { ok, message: ok ? 'Revoked. Calls with this token are refused from now on.' : 'That token was already revoked.' });
    }

    // ── integrations: read API keys for other systems (time / CRM modules), served from the mirror ──
    if (path === '/api/integrations' && method === 'GET') {
      requireUser(ctx, 'admin');
      const keys = apiKeyStore(deps.pool);
      const rt = getShadowRuntime();
      const entities = await Promise.all(mirroredEntityNames().map(async (name) => {
        const f = rt ? await rt.store.freshness(name).catch(() => null) : null;
        return { name, ready: !!f?.ready, ageSeconds: f?.ageSeconds ?? null, rows: f?.rows ?? null };
      }));
      const base = mcpUrl().replace(/\/mcp$/, API_BASE);
      const writable = [...WRITABLE_ENTITIES];
      if (!keys) return send(res, 200, { available: false, mirror: !!rt, apiUrl: base, entities, writable, keys: [], recentWrites: [] });
      const usage = await keys.usage24h().catch(() => new Map());
      const list = (await keys.list()).map((k) => ({ ...k, thisHour: keys.current(k.id), last24h: usage.get(k.id) ?? { mirror: 0, live: 0, refused: 0, writes: 0 } }));
      const recentWrites = await keys.recentWrites(50).catch(() => []);
      return send(res, 200, { available: true, mirror: !!rt, apiUrl: base, entities, writable, keys: list, recentWrites });
    }
    if (path === '/api/integrations/keys' && method === 'POST') {
      requireUser(ctx, 'admin');
      const keys = apiKeyStore(deps.pool);
      if (!keys) throw new HttpError(409, 'API keys need the Postgres layer (MCP_PG_ENABLED).', 'unavailable');
      const b = await readJson(req, 8 * 1024);
      const name = String(b.name ?? '').trim().slice(0, 80);
      if (!name) throw new HttpError(400, 'Give the key a name (the system that uses it, e.g. "Time module").', 'invalid');
      const days = b.expiresInDays == null || b.expiresInDays === '' ? null : Number(b.expiresInDays);
      if (days != null && (!Number.isInteger(days) || days < 1 || days > 3650)) throw new HttpError(400, 'Expiry is 1–3650 days, or empty for none.', 'invalid');
      let policy;
      try { policy = coercePolicy(b); } catch (e) { if (e instanceof ApiKeyInputError) throw new HttpError(400, e.message, 'invalid'); throw e; }
      const r = await keys.create({ name, policy, expiresAt: days ? new Date(Date.now() + days * 86_400_000).toISOString() : null, by: ctx.user!.username });
      void log(ctx, 'integrations.key_created', { id: r.item.id, name, ...policy, expiresInDays: days });
      return send(res, 200, { key: r.key, item: r.item, apiUrl: mcpUrl().replace(/\/mcp$/, API_BASE) });
    }
    const keyMatch = /^\/api\/integrations\/keys\/(\d+)(\/revoke)?$/.exec(path);
    if (keyMatch && ((method === 'PATCH' && !keyMatch[2]) || (method === 'POST' && keyMatch[2]))) {
      requireUser(ctx, 'admin');
      const keys = apiKeyStore(deps.pool);
      if (!keys) throw new HttpError(409, 'API keys need the Postgres layer (MCP_PG_ENABLED).', 'unavailable');
      const id = Number(keyMatch[1]);
      if (keyMatch[2]) {
        const ok = await keys.revoke(id, ctx.user!.username);
        void log(ctx, 'integrations.key_revoked', { id, ok });
        return send(res, 200, { ok, message: ok ? 'Revoked. Calls with this key are refused from now on.' : 'That key was already revoked.' });
      }
      const cur = await keys.get(id);
      if (!cur || cur.revokedAt) throw new HttpError(404, 'No active key with that id.');
      const b = await readJson(req, 8 * 1024);
      let policy;
      try { policy = coercePolicy(b, cur); } catch (e) { if (e instanceof ApiKeyInputError) throw new HttpError(400, e.message, 'invalid'); throw e; }
      const item = await keys.update(id, policy, ctx.user!.username);
      void log(ctx, 'integrations.key_updated', { id, before: { entities: cur.entities, allowLive: cur.allowLive, allowExternal: cur.allowExternal, hourlyLimit: cur.hourlyLimit, liveHourlyLimit: cur.liveHourlyLimit, writeEntities: cur.writeEntities, allowDelete: cur.allowDelete, writeHourlyLimit: cur.writeHourlyLimit, allowAlerts: cur.allowAlerts }, after: policy });
      return send(res, 200, { ok: true, item, message: 'Saved. It applies to the next call.' });
    }

    // ── plan: modules on the account, and upgrade requests (to the control plane, via notifications) ──
    if (path === '/api/plan' && method === 'GET') {
      requireUser(ctx);
      return send(res, 200, entitlementView());
    }
    if (path === '/api/plan/request' && method === 'POST') {
      const u = requireUser(ctx);
      const b = await readJson(req, 4 * 1024);
      // "Choose a plan" (trial or read-only plan) — billed by the provider, so this only tells them.
      if (typeof b.plan === 'string' && b.plan.trim()) {
        const plan = b.plan.trim().slice(0, 40);
        const v = entitlementView();
        const note = String(b.note ?? '').slice(0, 500);
        notify({ type: 'platform.plan_requested', severity: 'info', title: `Plan requested: ${plan}`, detail: `${u.username} asked for the ${plan} plan${v.customer ? ` (${v.customer}, now ${v.trial ? 'on a free trial' : `plan ${v.planName}`})` : ''}.${note ? ` Note: ${note}` : ''}`, fields: { plan, customer: v.customer ?? '', current: v.plan ?? '', trial: String(v.trial), by: u.username }, dedupeKey: `plan:${plan}:${u.username}:${new Date().toISOString().slice(0, 10)}` });
        void log(ctx, 'plan.plan_requested', { plan, note: note ? 'yes' : 'no' });
        return send(res, 200, { ok: true, message: v.upgradeUrl ? `Request sent. We'll be in touch to set up billing; you can also see plans at ${v.upgradeUrl}.` : "Request sent. We'll be in touch to set up billing." });
      }
      const module = String(b.module ?? '');
      if (!MODULE_INFO[module]) throw new HttpError(400, 'Unknown module.', 'invalid');
      const v = entitlementView();
      if (v.modules.find((m) => m.id === module)?.included) throw new HttpError(409, 'That module is already on your plan.', 'included');
      const note = String(b.note ?? '').slice(0, 500);
      notify({ type: 'platform.upgrade_requested', severity: 'info', title: `Upgrade requested: ${MODULE_INFO[module]!.name}`, detail: `${u.username} asked for ${MODULE_INFO[module]!.name}${v.customer ? ` (${v.customer}, plan ${v.planName})` : ''}.${note ? ` Note: ${note}` : ''}`, fields: { module, customer: v.customer ?? '', plan: v.plan ?? '', by: u.username }, dedupeKey: `upgrade:${module}:${u.username}:${new Date().toISOString().slice(0, 10)}` });
      void log(ctx, 'plan.upgrade_requested', { module, note: note ? 'yes' : 'no' });
      return send(res, 200, { ok: true, message: v.upgradeUrl ? `Request sent. You can also see plans at ${v.upgradeUrl}.` : 'Request sent to your provider.' });
    }

    // ── setup check: connection, API-user permissions per module, mirror progress, how to connect clients ──
    if (path === '/api/setup' && method === 'GET') {
      requireUser(ctx);
      return send(res, 200, { report: lastSetupReport(), modules: MODULES.map((m) => ({ id: m.id, name: m.name })) });
    }
    if (path === '/api/setup/run' && method === 'POST') {
      const u = requireUser(ctx, 'admin');
      // Acting as people is probed as the admin running the check, when they're linked to an Autotask user.
      const full = await deps.store.getUser(u.id).catch(() => null);
      const report = await runSetupCheck(opts.service, { actAs: full?.autotaskResourceId != null ? { id: full.autotaskResourceId, name: full.autotaskResourceName ?? null } : null });
      void log(ctx, 'setup.check', { by: u.username, connected: report.connection.ok, blocked: report.modules.filter((m) => m.status === 'blocked').map((m) => m.id) });
      return send(res, 200, { report });
    }

    // ── bulk jobs: mass changes staged in Postgres, pushed by the worker at a set pace ──
    if (path === '/api/bulk-jobs' && method === 'GET') {
      requireUser(ctx);
      { const locked = lockedReason('cleanup'); if (locked) return send(res, 200, { jobs: [], available: true, locked: { module: 'cleanup', reason: locked } }); }
      if (!deps.pool) return send(res, 200, { jobs: [], available: false });
      const st = new BulkStore(deps.pool);
      const showArchived = new URL(req.url ?? '/', 'http://x').searchParams.get('archived') === '1';
      const jobs = await st.list(30, { archived: showArchived }).catch((e) => { if (/bulk_job/.test(String(e))) throw new HttpError(503, 'The bulk job tables are missing — run the migrations (0015).', 'migration'); throw e; });
      return send(res, 200, { jobs: await Promise.all(jobs.map((j) => jobView(st, j))), available: true, defaults: DEFAULT_SCHEDULE, archivedCount: await st.archivedCount() });
    }
    if (path === '/api/bulk-jobs/activity' && method === 'GET') {
      requireUser(ctx);
      const tz = new URL(req.url ?? '/', 'http://x').searchParams.get('tz') || DEFAULT_SCHEDULE.tz;
      // When the TEAM works (mirror: time entries + notes by people); this MCP's traffic only without Postgres.
      const hourParam = new URL(req.url ?? '/', 'http://x').searchParams.get('hour');
      if (hourParam != null && hourParam !== '') {
        if (!deps.pool) throw new HttpError(503, 'Needs the Postgres mirror.');
        return send(res, 200, await teamActivityHour(deps.pool, tz, Number(hourParam), await mirrorClassifier(deps.pool)));
      }
      if (deps.pool) { try { return send(res, 200, await teamActivityProfile(deps.pool, tz, await mirrorClassifier(deps.pool))); } catch { /* mirror tables missing — fall back */ } }
      return send(res, 200, activityProfile(hourlyActivity(), tz));
    }
    if (path === '/api/bulk-jobs' && method === 'POST') {
      const u = requireUser(ctx, 'admin');
      if (!deps.pool) throw new HttpError(503, 'Needs Postgres.');
      const b = await readJson(req, 256 * 1024);
      let job;
      const sched = b.businessHours === false ? { businessHours: false as const } : b.businessHours && typeof b.businessHours === 'object' ? { businessHours: b.businessHours as Record<string, unknown> } : {};
      try {
        if (b.companyId != null && b.companyId !== '') job = await startPrepareCompanyContacts(opts.service, new BulkStore(deps.pool), {
          companyId: Number(b.companyId), contactIds: (b.contactIds ?? null) as never, keepDomains: (b.keepDomains ?? null) as never, onlyDomains: (b.onlyDomains ?? null) as never,
          includeNoEmail: b.includeNoEmail === true, ticketsOk: b.ticketsOk === true, createdFrom: b.createdFrom ? String(b.createdFrom) : null, createdTo: b.createdTo ? String(b.createdTo) : null,
          ratePerHour: Number(b.ratePerHour) || 3000, canary: Number(b.canary) || 25, ...sched, quietHours: (b.quietHours ?? null) as never,
        }, u.username);
        else job = await startPrepare(opts.service, new BulkStore(deps.pool), {
          companyName: String(b.companyName ?? ''), createdByResourceId: b.createdByResourceId != null && b.createdByResourceId !== '' ? Number(b.createdByResourceId) : null,
          createdFrom: b.createdFrom ? String(b.createdFrom) : null, createdTo: b.createdTo ? String(b.createdTo) : null, includeContacts: b.includeContacts !== false,
          ratePerHour: Number(b.ratePerHour) || 3000, canary: Number(b.canary) || 50, quietHours: (b.quietHours ?? null) as never, excludeEmails: (b.excludeEmails ?? null) as never, junkEmails: (b.junkEmails ?? null) as never,
          ...(b.businessHours === false ? { businessHours: false as const } : b.businessHours && typeof b.businessHours === 'object' ? { businessHours: b.businessHours as Record<string, unknown> } : {}),
        }, u.username);
      } catch (e) { throw new HttpError(400, e instanceof Error ? e.message : String(e), 'invalid'); }
      void log(ctx, 'bulk.prepared', { id: job.id, title: job.title });
      return send(res, 200, { ok: true, id: job.id });
    }
    const bulkItems = /^\/api\/bulk-jobs\/([0-9a-f-]{36})\/items$/.exec(path);
    if (bulkItems && method === 'GET') {
      requireUser(ctx);
      if (!deps.pool) throw new HttpError(503, 'Needs Postgres.');
      const q = new URL(req.url ?? '/', 'http://x').searchParams;
      const status = (['done', 'pending', 'skipped', 'failed', 'excluded'].includes(q.get('status') ?? '') ? q.get('status') : 'done') as ItemStatus;
      const limit = Math.min(Math.max(Number(q.get('limit')) || 50, 1), 500);
      const st = new BulkStore(deps.pool);
      const items = status === 'done' || status === 'skipped' ? await st.recentItems(bulkItems[1]!, status, limit) : await st.items(bulkItems[1]!, status, limit);
      return send(res, 200, { status, items: items.map((x) => ({ ...x, link: opts.service.getRecordWebUrl(x.entity === 'Companies' ? 'company' : 'contact', x.recordId) })) });
    }
    const bulkAct = /^\/api\/bulk-jobs\/([0-9a-f-]{36})\/([a-z_]+)$/.exec(path);
    if (bulkAct && method === 'POST' && (JOB_ACTIONS as string[]).includes(bulkAct[2]!)) {
      const u = requireUser(ctx, 'admin');
      if (!deps.pool) throw new HttpError(503, 'Needs Postgres.');
      const st = new BulkStore(deps.pool);
      const j = await st.get(bulkAct[1]!);
      if (!j) throw new HttpError(404, 'No such job.');
      const b = await readJson(req, 4 * 1024);
      const r = await jobAction(st, j, bulkAct[2] as JobAction, { hash: b.hash != null ? String(b.hash) : undefined, by: u.username });
      void log(ctx, `bulk.${bulkAct[2]}`, { id: j.id, ok: r.ok, status: r.status });
      if (!r.ok) throw new HttpError(409, r.message, r.status);
      return send(res, 200, { ok: true, status: r.status, message: r.message });
    }

    // ── requests: capabilities the MCP is missing (agents, people, auto-captured) ──
    if (path === '/api/gaps' && method === 'GET') {
      requireUser(ctx);
      if (!deps.pool) return send(res, 200, { gaps: [], counts: {}, uncovered: [], available: false });
      const url = new URL(req.url ?? '/', 'http://x');
      const status = (url.searchParams.get('status') ?? '').split(',').filter((x) => (GAP_STATUSES as readonly string[]).includes(x));
      const st = new GapStore(deps.pool);
      const [gaps, counts] = await Promise.all([st.list({ ...(status.length ? { status } : {}), ...(url.searchParams.get('q') ? { search: url.searchParams.get('q')! } : {}) }), st.counts()]).catch((e) => {
        if (/capability_gap/.test(String(e))) throw new HttpError(503, 'The Requests table is missing — run the migrations (0014).', 'migration');
        throw e;
      });
      const days = Math.min(Math.max(Math.floor(Number(url.searchParams.get('days'))) || 7, 1), DIRECT_KEEP_DAYS);
      // Null while the table is missing (0037 not run): the page then falls back to `uncovered`.
      const direct = await directCallReport(deps.pool, days, coveringTool).catch((e) => { if (/direct_call_hour/.test(String(e))) return null; throw e; });
      // raw_request shapes no tool covers (last 7 days) — candidates the server saw but nobody reported.
      const g = toolGapReport(168) as { raw: Array<{ shape: string; calls: number; errors: number; coveredBy: string | null; lastAt: string; callers: Array<{ caller: string; count: number }> }> };
      return send(res, 200, { gaps, counts, uncovered: g.raw.filter((r) => !r.coveredBy).slice(0, 25), direct, statuses: GAP_STATUSES, priorities: GAP_PRIORITIES, available: true });
    }
    if (path === '/api/gaps' && method === 'POST') {
      const u = requireUser(ctx);
      if (!deps.pool) throw new HttpError(503, 'Needs Postgres.');
      const b = await readJson(req, 16 * 1024);
      const title = String(b.title ?? '').trim();
      if (title.length < 8) throw new HttpError(400, 'Say in one line what is missing (at least 8 characters).', 'invalid');
      const priority = (GAP_PRIORITIES as readonly string[]).includes(String(b.priority)) ? String(b.priority) as GapPriority : 'normal';
      const r = await new GapStore(deps.pool).report({ title, detail: b.detail ? String(b.detail) : null, source: 'console', reporter: u.username, toolTried: b.toolTried ? String(b.toolTried) : null, priority, ...(b.dedupeKey ? { dedupeKey: String(b.dedupeKey).slice(0, 200) } : {}) });
      void log(ctx, 'gap.reported', { id: r.gap.id, title: r.gap.title, created: r.created });
      return send(res, 200, { ok: true, id: r.gap.id, created: r.created });
    }
    const gapMatch = /^\/api\/gaps\/(\d+)$/.exec(path);
    if (gapMatch && method === 'PATCH') {
      requireUser(ctx, 'admin');
      if (!deps.pool) throw new HttpError(503, 'Needs Postgres.');
      const b = await readJson(req, 16 * 1024);
      if (b.status != null && !(GAP_STATUSES as readonly string[]).includes(String(b.status))) throw new HttpError(400, `status: ${GAP_STATUSES.join(' | ')}`, 'invalid');
      if (b.priority != null && !(GAP_PRIORITIES as readonly string[]).includes(String(b.priority))) throw new HttpError(400, `priority: ${GAP_PRIORITIES.join(' | ')}`, 'invalid');
      const g = await new GapStore(deps.pool).update(Number(gapMatch[1]), {
        ...(b.status != null ? { status: String(b.status) as GapStatus } : {}), ...(b.priority != null ? { priority: String(b.priority) as GapPriority } : {}),
        ...(b.resolution !== undefined ? { resolution: b.resolution == null ? null : String(b.resolution) } : {}), by: ctx.user!.username,
      });
      if (!g) throw new HttpError(404, 'No such request.');
      void log(ctx, 'gap.updated', { id: g.id, status: g.status, priority: g.priority });
      return send(res, 200, { ok: true, gap: g });
    }

    // ── Microsoft 365 Copilot single sign-on: trusted tenants, person → Autotask links, people waiting to be linked ──
    if (path.startsWith('/api/m365')) {
      requireUser(ctx, 'admin');
      if (!deps.pool) throw new HttpError(503, 'Microsoft 365 sign-in needs the Postgres layer.');
      const m = new M365Store(deps.pool);
      const changed = () => { clearM365Cache(); };
      if (path === '/api/m365' && method === 'GET') {
        const [tenants, links, waiting] = await Promise.all([m.listTenants(), m.listLinks(), m.listWaiting()]);
        return send(res, 200, { tenants, links, waiting, status: m365Status, mcpUrl: oauthBase()?.resource ?? mcpUrl(), tokenStoreClientId: COPILOT_TOKEN_STORE_CLIENT_ID,
          consentRedirect: 'https://teams.microsoft.com/api/platform/v1.0/oAuthConsentRedirect', copilotAllowed: settingValue<string[]>('security.aiClients', env).includes('copilot') });
      }
      if (path === '/api/m365/tenants' && method === 'PUT') {
        const b = await readJson(req, 8 * 1024);
        const tenantId = String(b.tenantId ?? '').trim().toLowerCase();
        if (!validTenantId(tenantId)) throw new HttpError(400, 'The tenant id is a GUID (Entra admin center → Overview → Tenant ID).', 'invalid');
        const list = (v: unknown) => (Array.isArray(v) ? v : String(v ?? '').split(/[\s,]+/)).map((x) => String(x).trim()).filter(Boolean);
        const audiences = list(b.audiences).slice(0, 10);
        if (!audiences.length) throw new HttpError(400, 'Give at least one audience: the Application ID URI from the Teams Developer Portal SSO registration (api://…).', 'invalid');
        const clientId = String(b.clientId ?? '').trim();
        if (clientId && !validTenantId(clientId)) throw new HttpError(400, 'The application (client) id is a GUID.', 'invalid');
        const scope = String(b.scope ?? '').trim();
        if (scope && !/^[\w.-]{1,100}$/.test(scope)) throw new HttpError(400, 'The scope is a single name, e.g. access_as_user.', 'invalid');
        const t = await m.upsertTenant({ tenantId, label: String(b.label ?? '').trim().slice(0, 80), clientId, audiences, scope, enabled: b.enabled !== false }, ctx.user!.username);
        changed(); void log(ctx, 'm365.tenant_saved', { tenantId, audiences, scope, enabled: t.enabled });
        return send(res, 200, { tenant: t });
      }
      const tenantMatch = /^\/api\/m365\/tenants\/([0-9a-fA-F-]{36})$/.exec(path);
      if (tenantMatch && method === 'DELETE') {
        if (!(await m.deleteTenant(tenantMatch[1]!))) throw new HttpError(404, 'No such tenant.');
        changed(); void log(ctx, 'm365.tenant_removed', { tenantId: tenantMatch[1] });
        return send(res, 200, { ok: true });
      }
      if (path === '/api/m365/links' && method === 'POST') {
        // Link a person (from "Waiting to be linked", or a preload by sign-in name before they ever sign in).
        const b = await readJson(req, 4 * 1024);
        const tenantId = String(b.tenantId ?? '').trim().toLowerCase(), upn = String(b.upn ?? '').trim(), oid = b.oid ? String(b.oid).trim().toLowerCase() : null;
        if (!validTenantId(tenantId)) throw new HttpError(400, 'Choose the Microsoft 365 tenant.', 'invalid');
        if (!/^[^\s@]+@[^\s@]+$/.test(upn)) throw new HttpError(400, 'The Microsoft 365 sign-in name looks like name@company.com.', 'invalid');
        if (oid && !validTenantId(oid)) throw new HttpError(400, 'Bad object id.', 'invalid');
        const email = String(b.email ?? '').trim(), rid = b.resourceId == null || b.resourceId === '' ? null : Number(b.resourceId);
        let link: { id: number; name: string };
        if (rid != null) {
          if (!Number.isInteger(rid) || rid <= 0) throw new HttpError(400, 'The Autotask resource id must be a whole number.', 'invalid');
          const r = await runJob('admin console', () => opts.service.getResource(rid));
          if (!r || (r as { isActive?: boolean }).isActive === false) throw new HttpError(404, `No active Autotask resource #${rid}.`, 'not_found');
          if (notAPerson(r as Record<string, any>)) throw new HttpError(400, `Resource #${rid} is an API user or the system account — link people to their own Autotask user.`, 'invalid');
          link = { id: rid, name: resourceName(r as Record<string, any>) };
        } else if (email) {
          const found = (await runJob('admin console', () => opts.service.searchResourcesByEmail(email))).filter((x) => !notAPerson(x as Record<string, any>));
          if (found.length !== 1) throw new HttpError(found.length ? 409 : 404, found.length ? `${found.length} active Autotask resources have that email — link by resource id.` : 'No active Autotask resource has that email.', found.length ? 'ambiguous' : 'not_found');
          link = { id: found[0]!.id, name: resourceName(found[0]!) };
        } else throw new HttpError(400, 'Give the Autotask user\'s email or resource id.', 'invalid');
        const l = await m.saveLink({ tenantId, oid, upn, resourceId: link.id, resourceName: link.name, matchedBy: 'admin', linkedBy: ctx.user!.username });
        changed(); void log(ctx, 'm365.linked', { upn, resourceId: link.id });
        return send(res, 200, { link: l });
      }
      const linkMatch = /^\/api\/m365\/links\/(\d+)$/.exec(path);
      if (linkMatch && method === 'DELETE') {
        const l = await m.deleteLink(Number(linkMatch[1]));
        if (!l) throw new HttpError(404, 'No such link.');
        changed(); void log(ctx, 'm365.unlinked', { upn: l.upn, resourceId: l.resourceId });
        return send(res, 200, { ok: true });
      }
      const waitMatch = /^\/api\/m365\/waiting\/([0-9a-fA-F-]{36})\/([0-9a-fA-F-]{36})$/.exec(path);
      if (waitMatch && method === 'DELETE') {
        if (!(await m.deleteWaiting(waitMatch[1]!.toLowerCase(), waitMatch[2]!.toLowerCase()))) throw new HttpError(404, 'Not waiting.');
        changed(); void log(ctx, 'm365.waiting_dismissed', { tenantId: waitMatch[1], oid: waitMatch[2] });
        return send(res, 200, { ok: true });
      }
      throw new HttpError(404, 'Not found.');
    }

    if (path === '/api/users' && method === 'GET') { requireUser(ctx, 'admin'); return send(res, 200, { users: (await store.listUsers()).map(publicUser) }); }
    if (path === '/api/users' && method === 'POST') {
      requireUser(ctx, 'admin');
      const b = await readJson(req, 8 * 1024);
      const username = String(b.username ?? '').trim(), role = b.role;
      if (!validUsername(username)) throw new HttpError(400, 'Usernames are 2–64 characters: letters, digits, dot, dash, underscore or @.', 'invalid');
      if (role !== 'admin' && role !== 'viewer') throw new HttpError(400, 'Role must be admin or viewer.', 'invalid');
      if (await store.findForLogin(username)) throw new HttpError(409, `User "${username}" already exists.`, 'exists');
      const password = generatePassword();
      const u = await store.createUser(username, password, role, ctx.user!.username, true);
      void log(ctx, 'user.created', { username, role });
      return send(res, 201, { user: publicUser(u), password });
    }
    const userMatch = /^\/api\/users\/(\d+)(\/reset-password|\/sign-out|\/autotask)?$/.exec(path);
    if (userMatch) {
      const me = requireUser(ctx, 'admin');
      const id = idParam(userMatch[1]);
      const target = await store.getUser(id);
      if (!target) throw new HttpError(404, 'No such user.');
      const action = userMatch[2];
      if (action === '/reset-password' && method === 'POST') {
        const password = generatePassword();
        await store.setPassword(id, password, true, id === me.id ? ctx.sessionHash ?? undefined : undefined);
        void log(ctx, 'user.password_reset', { username: target.username });
        return send(res, 200, { user: publicUser({ ...target, mustChangePassword: true }), password });
      }
      if (action === '/autotask' && method === 'PUT') {
        // Link the console user to the Autotask resource they are (by email or id), or unlink. Their own access tokens
        // follow the link: a token for the old resource stops working at once.
        const b = await readJson(req, 4 * 1024);
        let link: { id: number; name: string } | null = null;
        if (b.unlink !== true) {
          const email = String(b.email ?? '').trim(), rid = b.resourceId == null || b.resourceId === '' ? null : Number(b.resourceId);
          const nameOf = (r: { firstName?: string; lastName?: string; email?: string; id: number }) => [r.firstName, r.lastName].filter(Boolean).join(' ') || r.email || `Resource ${r.id}`;
          if (rid != null) {
            if (!Number.isInteger(rid) || rid <= 0) throw new HttpError(400, 'The Autotask resource id must be a whole number.', 'invalid');
            const r = await runJob('admin console', () => opts.service.getResource(rid));
            if (!r || (r as { isActive?: boolean }).isActive === false) throw new HttpError(404, `No active Autotask resource #${rid}.`, 'not_found');
            link = { id: rid, name: nameOf(r as never) };
          } else if (email) {
            const found = await runJob('admin console', () => opts.service.searchResourcesByEmail(email));
            if (found.length !== 1) throw new HttpError(found.length ? 409 : 404, found.length ? `${found.length} active Autotask resources have that email — link by resource id.` : 'No active Autotask resource has that email.', found.length ? 'ambiguous' : 'not_found');
            link = { id: found[0]!.id, name: nameOf(found[0]!) };
          } else throw new HttpError(400, 'Give the Autotask email or resource id (or unlink).', 'invalid');
        }
        const u = await store.setAutotaskLink(id, link);
        clearTokenCache();
        void log(ctx, link ? 'user.autotask_linked' : 'user.autotask_unlinked', { username: target.username, ...(link ? { resourceId: link.id } : {}) });
        return send(res, 200, { user: publicUser(u!) });
      }
      if (action === '/sign-out' && method === 'POST') {
        await store.deleteSessionsOf(id);
        void log(ctx, 'user.signed_out', { username: target.username });
        return send(res, 200, { ok: true });
      }
      if (!action && method === 'PATCH') {
        const b = await readJson(req, 8 * 1024);
        const patch: { role?: AdminRole; disabled?: boolean } = {};
        if (b.role !== undefined) { if (b.role !== 'admin' && b.role !== 'viewer') throw new HttpError(400, 'Role must be admin or viewer.', 'invalid'); patch.role = b.role; }
        if (b.disabled !== undefined) { if (typeof b.disabled !== 'boolean') throw new HttpError(400, 'disabled must be true or false.', 'invalid'); patch.disabled = b.disabled; }
        const losesAdmin = target.role === 'admin' && !target.disabled && ((patch.role && patch.role !== 'admin') || patch.disabled === true);
        if (losesAdmin && (await store.otherActiveAdmins(id)) === 0) throw new HttpError(409, 'This is the last active administrator. Make someone else an administrator first.', 'last_admin');
        if (id === me.id && patch.disabled) throw new HttpError(409, 'You cannot disable your own account.', 'self');
        const u = await store.updateUser(id, patch);
        if (patch.disabled !== undefined) clearTokenCache(); // a disabled user's own tokens stop at once
        void log(ctx, 'user.updated', { username: target.username, ...patch });
        return send(res, 200, { user: u ? publicUser(u) : null });
      }
      if (!action && method === 'DELETE') {
        if (id === me.id) throw new HttpError(409, 'You cannot delete your own account.', 'self');
        if (target.role === 'admin' && !target.disabled && (await store.otherActiveAdmins(id)) === 0) throw new HttpError(409, 'This is the last active administrator.', 'last_admin');
        await store.deleteUser(id);
        void log(ctx, 'user.deleted', { username: target.username });
        return send(res, 200, { ok: true });
      }
    }

    if (path === '/api/events' && method === 'GET') {
      requireUser(ctx, 'admin');
      const u = new URL(req.url ?? '/', 'http://x');
      const before = Number(u.searchParams.get('before')) || undefined;
      return send(res, 200, { events: await store.listEvents(Number(u.searchParams.get('limit')) || 200, before) });
    }

    throw new HttpError(404, 'Not found.');
  }

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://admin.local');
    const method = (req.method ?? 'GET').toUpperCase();
    const ctx: Ctx = { req, res, ip: clientIp(req, trustProxy), secure: isHttps(req, cookieMode), user: null, sessionHash: null };
    try {
      if (url.pathname === '/healthz') return send(res, 200, { ok: true });
      if (url.pathname.startsWith('/api/')) {
        const token = readCookie(req);
        if (token) {
          const s = await store.sessionUser(token);
          if (s) { ctx.user = s.user; ctx.sessionHash = s.tokenHash; }
        }
        return await api(ctx, method, url.pathname);
      }
      const file = statics.get(url.pathname);
      if (file && (method === 'GET' || method === 'HEAD')) {
        res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': file.type, 'Cache-Control': url.pathname === '/' || url.pathname.endsWith('.html') ? 'no-store' : 'no-cache' });
        res.end(method === 'HEAD' ? undefined : file.body);
        return;
      }
      if (!statics.size && url.pathname === '/') return send(res, 500, { error: 'Admin UI files are missing from this build (admin-ui/).' });
      send(res, 404, { error: 'Not found.' });
    } catch (err) {
      if (err instanceof HttpError) return send(res, err.status, { error: err.message, ...(err.code ? { code: err.code } : {}) });
      const msg = err instanceof Error ? err.message : String(err);
      // Most likely cause on a fresh install: migration 0004 not applied yet.
      if (/relation "admin_/.test(msg)) return send(res, 503, { error: 'The admin tables are missing — run the database migrations (node dist/db/migrate.js).', code: 'migrations' });
      opts.logger.error('admin console error', err);
      send(res, 500, { error: 'Internal error.' });
    }
  };
}

// What /health reports about the console, so a deploy can confirm it survived.
let state: { port: number; schemaReady: boolean; lastLoadError: string | null } | null = null;

/** Compact console status for /health: null when the console is not configured. */
export function adminHealth(env: NodeJS.ProcessEnv = process.env): Record<string, unknown> | null {
  if (!isAdminEnabled(env)) return null;
  if (!state) return { enabled: true, running: false };
  return { enabled: true, running: true, port: state.port, schemaReady: state.schemaReady, ...(state.lastLoadError ? { error: state.lastLoadError } : {}) };
}

/** Start the console listener (no-op unless MCP_ADMIN_ENABLED=true and Postgres is configured). */
export async function startAdminConsole(opts: AdminConsoleOptions): Promise<AdminConsole | null> {
  const env = opts.env ?? process.env;
  if (!isAdminEnabled(env)) return null;
  if (!isPgEnabled(env)) {
    opts.logger.error('MCP_ADMIN_ENABLED=true but the Postgres layer is off (MCP_PG_ENABLED) — the admin console needs it for users and settings. Console not started.');
    return null;
  }
  const pool = getPool(opts.logger, env);
  if (!pool) return null;
  const store = new AdminStore(pool);
  // The tool-group setting can only name groups that exist.
  const cats = settingDef('tools.disabledCategories');
  if (cats) cats.choices = toolCategoryNames();

  const reload = async () => {
    try {
      const saved = await store.loadSettings();
      // Notification channels live beside the settings but aren't one (their URLs are secrets).
      getNotifier().setChannels(parseStoredChannels(saved[NOTIFY_SETTING_KEY]));
      delete saved[NOTIFY_SETTING_KEY];
      delete saved[SLA_SETTING_KEY]; // SLA credit settings + the mail app's sealed secret: read by SlaStore
      // The delete and edit watches keep their own state in the same table; it is not a setting.
      for (const k of Object.keys(saved)) if (k.startsWith('audit.') && !settingDef(k)) delete saved[k];
      const dropped = loadOverrides(saved);
      if (dropped.length) opts.logger.warn(`admin: ignored invalid saved setting(s): ${dropped.join(', ')}`);
      applySettings();
      if (state) { state.schemaReady = true; state.lastLoadError = null; }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (state) { state.schemaReady = !/relation "admin_/.test(msg); state.lastLoadError = /relation "admin_/.test(msg) ? 'admin tables missing: run the migrations' : msg; }
      opts.logger.warn(/relation "admin_/.test(msg) ? 'admin: settings table missing — run the database migrations' : `admin: could not load settings (${msg})`);
    }
  };
  state = { port: Number(env.MCP_ADMIN_PORT) || 8090, schemaReady: false, lastLoadError: null };
  await reload();
  // Pick up changes made by the CLI or another instance.
  const timer = setInterval(() => { void reload(); }, 60_000);
  timer.unref?.();

  const handler = adminHandler({ store, pool, opts, startedAt: Date.now() });
  const server: HttpServer = createServer((req, res) => { void handler(req, res); });
  const port = Number(env.MCP_ADMIN_PORT) || 8090;
  const host = env.MCP_ADMIN_HOST || '0.0.0.0';
  await new Promise<void>((ok, fail) => { server.once('error', fail); server.listen(port, host, () => ok()); });
  const users = await store.countUsers().catch(() => null);
  opts.logger.info(`Admin console listening on http://${host}:${port}/` + (users === 0 ? ' — no users yet: run `node dist/admin/cli.js init` to create the first administrator' : ''));
  return {
    port,
    stop: () => new Promise<void>((ok) => { clearInterval(timer); state = null; server.close(() => ok()); }),
  };
}
