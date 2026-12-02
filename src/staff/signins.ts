// Staff activity: where the evidence comes from, and the Microsoft Entra sign-in collector (migration 0029).
//
// Two sources, chosen per server in the console (Staff activity → Sources):
//   'activity' — what each person did in Autotask, per day, from the mirror (no setup, no Autotask calls);
//   'entra'    — sign-ins to the Autotask app from Microsoft Entra's sign-in log (needs staff to sign in to Autotask
//                with Microsoft, an Entra app with AuditLog.Read.All + Directory.Read.All application permissions and
//                admin consent, and Entra ID P1 — Graph refuses the sign-in log without it);
//   'both'     — the default once Entra is set up.
// Entra keeps sign-ins about 30 days, so they are copied here every 15 minutes. Entra records no sign-outs.

import type { Queryable } from '../admin/store.js';
import { decryptSecret, encryptSecret, secretKeyStatus } from '../security/secrets.js';
import { graphAppToken, graphProblem, validGuid } from '../sla/graph-mail.js';

export const STAFF_SETTING_KEY = 'staff.config';
export type StaffSource = 'activity' | 'entra' | 'both';
export const STAFF_SOURCES: StaffSource[] = ['activity', 'entra', 'both'];

export interface StoredEntra { tenantId: string; clientId: string; secretEnc: string | null; appFilter: string }
export interface StaffConfig { source: StaffSource; entra: StoredEntra | null }
export interface StaffConfigView { source: StaffSource; entra: { tenantId: string; clientId: string; appFilter: string; hasSecret: boolean } | null }

export class StaffInputError extends Error {}

export const DEFAULT_APP_FILTER = 'Autotask';
const SYNC_EVERY_MS = 15 * 60_000;
const OVERLAP_MS = 15 * 60_000;
const FIRST_DAYS = 30;
const MAX_PAGES = 40;
const KEEP_DAYS = 400;

export async function loadStaffConfig(db: Queryable): Promise<StaffConfig> {
  const r = await db.query<{ value: any }>('SELECT value FROM admin_setting WHERE key = $1', [STAFF_SETTING_KEY]);
  const v = r.rows[0]?.value ?? {};
  return { source: STAFF_SOURCES.includes(v.source) ? v.source : 'activity', entra: v.entra ?? null };
}

export function staffConfigView(c: StaffConfig): StaffConfigView {
  return { source: c.source, entra: c.entra ? { tenantId: c.entra.tenantId, clientId: c.entra.clientId, appFilter: c.entra.appFilter, hasSecret: !!c.entra.secretEnc } : null };
}

async function writeStaffConfig(db: Queryable, c: StaffConfig, by: string): Promise<void> {
  await db.query(
    `INSERT INTO admin_setting (key, value, updated_by) VALUES ($1, $2::jsonb, $3)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [STAFF_SETTING_KEY, JSON.stringify(c), by],
  );
}

/**
 * Save the source and/or the Entra app. An empty clientSecret keeps the stored one; `entra: null` removes the app
 * (and falls back to 'activity'). 'entra' / 'both' need a complete Entra app.
 */
export async function saveStaffConfig(db: Queryable, b: Record<string, unknown>, by: string, env: NodeJS.ProcessEnv = process.env): Promise<StaffConfig> {
  const prev = await loadStaffConfig(db);
  let entra = prev.entra;
  if (b.entra === null) entra = null;
  else if (b.entra && typeof b.entra === 'object') {
    const e = b.entra as Record<string, unknown>;
    const str = (k: string) => String(e[k] ?? '').trim();
    const tenantId = str('tenantId'), clientId = str('clientId'), secret = str('clientSecret');
    const appFilter = str('appFilter') || DEFAULT_APP_FILTER;
    if (!validGuid(tenantId)) throw new StaffInputError('Tenant ID must be the directory (tenant) GUID from Entra.');
    if (!validGuid(clientId)) throw new StaffInputError('Client ID must be the application (client) GUID from Entra.');
    if (appFilter.length > 100 || /['"\\]/.test(appFilter)) throw new StaffInputError('App name: up to 100 characters, no quotes.');
    let secretEnc = prev.entra?.secretEnc ?? null;
    if (secret) {
      const k = secretKeyStatus(env);
      if (!k.ok) throw new StaffInputError(k.detail);
      secretEnc = encryptSecret(secret, env);
    }
    if (!secretEnc) throw new StaffInputError('Paste the app\'s client secret.');
    entra = { tenantId, clientId, secretEnc, appFilter };
  }
  let source: StaffSource = prev.source;
  if ('source' in b) {
    if (!STAFF_SOURCES.includes(b.source as StaffSource)) throw new StaffInputError('Source: activity, entra or both.');
    source = b.source as StaffSource;
  }
  if (!entra && source !== 'activity') {
    if ('source' in b) throw new StaffInputError('Set up the Microsoft Entra app first to use sign-ins.');
    source = 'activity';
  }
  const next = { source, entra };
  await writeStaffConfig(db, next, by);
  return next;
}

export const usesEntra = (c: StaffConfig): boolean => c.source !== 'activity' && !!c.entra?.secretEnc;

// ── Graph ──────────────────────────────────────────────────────────────────
export interface SignInRow { id: string; at: string; upn: string; displayName: string | null; app: string | null; ip: string | null; client: string | null; device: string | null; location: string | null; success: boolean; failureReason: string | null }

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/** One Graph sign-in record → a row (pure; tested). */
export function signInFromGraph(x: Record<string, any>): SignInRow | null {
  if (!x?.id || !x.createdDateTime || !x.userPrincipalName) return null;
  const dev = x.deviceDetail ?? {}, loc = x.location ?? {};
  const code = Number(x.status?.errorCode ?? 0);
  return {
    id: String(x.id), at: new Date(x.createdDateTime).toISOString(), upn: String(x.userPrincipalName).toLowerCase(),
    displayName: x.userDisplayName ?? null, app: x.appDisplayName ?? null, ip: x.ipAddress ?? null, client: x.clientAppUsed ?? null,
    device: [dev.operatingSystem, dev.browser].filter(Boolean).join(' · ') || null,
    location: [loc.city, loc.state, loc.countryOrRegion].filter(Boolean).join(', ') || null,
    success: code === 0, failureReason: code === 0 ? null : (x.status?.failureReason ?? `error ${code}`),
  };
}

/** Sign-ins to the Autotask app since `sinceIso` (Graph auditLogs/signIns, paged). */
export async function fetchSignIns(e: { tenantId: string; clientId: string; clientSecret: string; appFilter: string }, sinceIso: string, f: Fetch = globalThis.fetch as unknown as Fetch, now = Date.now()): Promise<SignInRow[]> {
  const token = await graphAppToken(e, f as never, now);
  const filter = `createdDateTime ge ${sinceIso} and startswith(appDisplayName,'${e.appFilter.replace(/'/g, "''")}')`;
  let url: string | null = `https://graph.microsoft.com/v1.0/auditLogs/signIns?$top=500&$filter=${encodeURIComponent(filter)}`;
  const out: SignInRow[] = [];
  for (let page = 0; url && page < MAX_PAGES; page++) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 30_000);
    let r;
    try { r = await f(url, { method: 'GET', headers: { Authorization: `Bearer ${token}` }, signal: ctl.signal }); } finally { clearTimeout(t); }
    const raw = await r.text();
    if (!r.ok) {
      const p = graphProblem(r.status, raw);
      const hint = /Authentication_RequestFromNonPremiumTenantOrB2CTenant|premium/i.test(raw) ? ' — reading the sign-in log needs an Entra ID P1 licence (in Microsoft 365 Business Premium).'
        : /Authorization_RequestDenied|Forbidden|403/i.test(p) ? ' — give the app the AuditLog.Read.All and Directory.Read.All APPLICATION permissions and grant admin consent.' : '';
      throw new Error(`Microsoft Graph refused the sign-in log: ${p}${hint}`);
    }
    const j = JSON.parse(raw) as { value?: Array<Record<string, any>>; '@odata.nextLink'?: string };
    for (const x of j.value ?? []) { const row = signInFromGraph(x); if (row) out.push(row); }
    url = j['@odata.nextLink'] ?? null;
  }
  return out;
}

export async function saveSignIns(db: Queryable, tenant: string, rows: SignInRow[]): Promise<number> {
  let n = 0;
  for (const s of rows) {
    const r = await db.query(
      `INSERT INTO staff_signin (tenant, id, at, upn, display_name, app, ip, client, device, location, success, failure_reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) ON CONFLICT DO NOTHING`,
      [tenant, s.id, s.at, s.upn, s.displayName, s.app, s.ip, s.client, s.device, s.location, s.success, s.failureReason],
    );
    n += r.rowCount ?? 0;
  }
  return n;
}

export interface SyncState { lastAt: string | null; lastError: string | null; lastAdded: number | null; running: boolean }
const state: SyncState = { lastAt: null, lastError: null, lastAdded: null, running: false };
export const syncState = (): SyncState => ({ ...state });
export const _resetSyncState = (): void => { Object.assign(state, { lastAt: null, lastError: null, lastAdded: null, running: false }); };

/** Copy new sign-ins (from the newest stored one, 15 minutes back; the first time, 30 days). Returns rows added. */
export async function syncSignIns(db: Queryable, tenant: string, env: NodeJS.ProcessEnv = process.env, f?: Fetch, now = Date.now()): Promise<number> {
  const c = await loadStaffConfig(db);
  if (!c.entra?.secretEnc) throw new StaffInputError('Set up the Microsoft Entra app first.');
  if (state.running) throw new StaffInputError('A sign-in sync is already running.');
  state.running = true;
  try {
    const last = await db.query<{ at: Date | null }>('SELECT max(at) AS at FROM staff_signin WHERE tenant = $1', [tenant]);
    const since = last.rows[0]?.at ? new Date(new Date(last.rows[0].at).getTime() - OVERLAP_MS) : new Date(now - FIRST_DAYS * 86_400_000);
    const rows = await fetchSignIns({ ...c.entra, clientSecret: decryptSecret(c.entra.secretEnc, env) }, since.toISOString(), f, now);
    const added = await saveSignIns(db, tenant, rows);
    await db.query(`DELETE FROM staff_signin WHERE tenant = $1 AND at < now() - make_interval(days => $2::int)`, [tenant, KEEP_DAYS]);
    Object.assign(state, { lastAt: new Date(now).toISOString(), lastError: null, lastAdded: added });
    return added;
  } catch (e) {
    Object.assign(state, { lastAt: new Date(now).toISOString(), lastError: e instanceof Error ? e.message : String(e), lastAdded: null });
    throw e;
  } finally { state.running = false; }
}

/** Every 15 minutes while Entra sign-ins are in use. */
export function startStaffSignInSync(o: { tenant: string; getPool: () => Queryable | null; logger: { warn(m: string): void } }): () => void {
  const tenant = o.tenant.toLowerCase();
  let lastError = '';
  const tick = async () => {
    const db = o.getPool();
    if (!db) return;
    try {
      if (!usesEntra(await loadStaffConfig(db))) return;
      await syncSignIns(db, tenant);
      lastError = '';
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg !== lastError && !/staff_signin|already running/.test(msg)) o.logger.warn(`Staff sign-ins: ${msg}`);
      lastError = msg;
    }
  };
  const first = setTimeout(() => { void tick(); }, 60_000);
  const t = setInterval(() => { void tick(); }, SYNC_EVERY_MS);
  first.unref?.(); t.unref?.();
  return () => { clearTimeout(first); clearInterval(t); };
}
