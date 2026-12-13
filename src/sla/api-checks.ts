// SLA API checks: PSArelay's own steady check of each Kaseya platform's API — evidence that doesn't depend on Kaseya
// posting an incident (short API blips often never reach status.kaseya.com).
//
//  - Autotask: one signed-in GET /ThresholdInformation every minute (AutotaskHttpClient.healthProbe) — ~1,440 calls a
//    day. Never sent while the API login is paused; a 401 stops the check until the settings are saved again.
//  - Other platforms (IT Glue, Datto RMM, …): an unauthenticated GET of the platform's API address. Any HTTP answer
//    below 500 (401 included) means the API is up; 5xx, a timeout or no connection means down.
//
// While a check fails it is re-run every 15 s; a run of failures becomes one row in api_check_outage, from the first
// failure to the first success. As with the measured Autotask outages, an HTTP 5xx answer is the platform's side; a
// failure with no HTTP answer could be this server's own connection.

import { randomBytes } from 'crypto';
import type { Queryable } from '../admin/store.js';
import { notify } from '../services/notifier.js';

/** Kaseya Billing asks for the support case opened DURING the outage before it reviews a credit: every outage alert says so. */
export const SUPPORT_CASE_STEP = 'Open a support case with the vendor now and record its number against the period on the SLA credits page: Kaseya Billing asks for the case opened during the outage before it reviews a credit.';
export const SUPPORT_CASE_TODO = 'Open a support case now; record its number on the SLA credits page';

export interface HttpCheck { id: string; platform: string; name: string; url: string }
export interface ApiCheckSettings {
  /** Check the Autotask API every minute (signed in, ~1,440 calls a day). */
  autotask: boolean;
  http: HttpCheck[];
}
export const DEFAULT_API_CHECKS: ApiCheckSettings = { autotask: true, http: [] };
export const AUTOTASK_CHECK_ID = 'autotask';
export const MAX_HTTP_CHECKS = 20;

/**
 * Known public API addresses (a 401 answer means up). Shown as presets in the console. Platform names match the
 * status page's group names, so a check's failures and Kaseya's incidents land in the same claim.
 */
export const API_CHECK_PRESETS: Array<Omit<HttpCheck, 'id'>> = [
  { platform: 'Kaseya Quote Manager', name: 'Quote Manager API', url: 'https://api.kaseyaquotemanager.com' },
  { platform: 'myITprocess', name: 'myITprocess API', url: 'https://reporting.live.myitprocess.com/public-api/v1' },
  { platform: 'Connectbooster', name: 'ConnectBooster portal (use your own portal address)', url: 'https://api.connectboosterportal.com' },
  { platform: 'IT Glue', name: 'IT Glue API (US)', url: 'https://api.itglue.com' },
  { platform: 'IT Glue', name: 'IT Glue API (EU)', url: 'https://api.eu.itglue.com' },
  { platform: 'IT Glue', name: 'IT Glue API (AU)', url: 'https://api.au.itglue.com' },
  ...['Concord', 'Vidal', 'Zinfandel', 'Pinotage', 'Merlot', 'Syrah'].map((p) => ({ platform: 'Datto RMM', name: `Datto RMM API (${p})`, url: `https://${p.toLowerCase()}-api.centrastage.net/api/v2/account` })),
];

export interface ProbeResult { outcome: 'up' | 'down' | 'skipped' | 'auth'; status?: number; ms: number; error?: string; /** Answered from PSArelay's own recent traffic — no call made. */ reused?: boolean }

type Fetch = (url: string, init: { method: string; redirect: 'manual'; headers: Record<string, string>; signal: AbortSignal }) => Promise<{ status: number; arrayBuffer(): Promise<ArrayBuffer> }>;

/** One unauthenticated check of a platform's API address. */
export async function probeHttp(url: string, f: Fetch = fetch as unknown as Fetch, timeoutMs = 20_000): Promise<ProbeResult> {
  const t0 = Date.now();
  try {
    const r = await f(url, { method: 'GET', redirect: 'manual', headers: { accept: 'application/json', 'user-agent': 'PSArelay API check' }, signal: AbortSignal.timeout(timeoutMs) });
    await r.arrayBuffer().catch(() => undefined);
    const ms = Date.now() - t0;
    return r.status >= 500 ? { outcome: 'down', status: r.status, ms, error: `HTTP ${r.status}` } : { outcome: 'up', status: r.status, ms };
  } catch (e) {
    // fetch wraps the real reason: cause.code (ECONNREFUSED, ENOTFOUND, …), or an AggregateError's first error.
    const err = e as Error & { cause?: { code?: string; message?: string; errors?: Array<{ code?: string }> } };
    const why = err?.cause?.code ?? err?.cause?.errors?.[0]?.code ?? err?.cause?.message;
    return { outcome: 'down', ms: Date.now() - t0, error: err?.name === 'TimeoutError' ? `no answer in ${Math.round(timeoutMs / 1000)} s` : why ? `${err.message}: ${why}` : err?.message ?? String(e) };
  }
}

/** Checks from console input. Throws a plain message on a bad value. */
export function apiChecksFromInput(b: { autotask?: unknown; http?: unknown }, prev: ApiCheckSettings): ApiCheckSettings {
  const out: ApiCheckSettings = { autotask: 'autotask' in b ? b.autotask === true : prev.autotask, http: prev.http };
  if ('http' in b) {
    if (!Array.isArray(b.http)) throw new Error('http checks must be a list');
    if (b.http.length > MAX_HTTP_CHECKS) throw new Error(`At most ${MAX_HTTP_CHECKS} API checks.`);
    const seen = new Set<string>();
    out.http = b.http.map((x: any) => {
      const platform = String(x?.platform ?? '').trim().slice(0, 80);
      const name = String(x?.name ?? '').trim().slice(0, 80) || platform;
      const raw = String(x?.url ?? '').trim();
      let u: URL;
      try { u = new URL(raw); } catch { throw new Error(`Not a web address: ${raw || '(empty)'}`); }
      if (u.protocol !== 'https:') throw new Error(`API checks must use https: ${raw}`);
      if (u.username || u.password) throw new Error('Put no user name or password in the address.');
      if (!platform) throw new Error(`Which platform is ${raw} for?`);
      const id = /^[a-f0-9]{8,32}$/.test(String(x?.id ?? '')) ? String(x.id) : randomBytes(6).toString('hex');
      if (seen.has(u.href)) throw new Error(`Listed twice: ${u.href}`);
      seen.add(u.href);
      return { id, platform, name, url: u.href };
    });
  }
  return out;
}

// ── live status (shown on the console page; this process only) ──

export interface CheckStatus {
  id: string; platform: string; name: string; target: string;
  lastAt: string | null; outcome: ProbeResult['outcome'] | null; status: number | null; ms: number | null; error: string | null; reused: boolean;
  failingSince: string | null; stoppedReason: string | null;
}
const live = new Map<string, CheckStatus>();
export const checkStatuses = (): CheckStatus[] => [...live.values()];
export const _clearCheckStatuses = (): void => live.clear();

/** One check's state between runs. */
export interface CheckState {
  openId: number | null; failingSince: number | null; nextAt: number; stopped: string | null;
  /** A "check down" alert went out for the current run (so its "back" follows). */
  alerted?: boolean;
}

/** Alert after this many failed checks in a row (one dropped request alone doesn't page anyone; it is still logged). */
export const ALERT_AFTER_FAILURES = 2;

export const CHECK_INTERVAL_MS = { ok: 60_000, failing: 15_000 };

/**
 * Record one check result: a failure opens / extends the check's outage row (keyed by its first failure); the next
 * success closes it. Returns the updated state.
 */
export async function recordCheck(
  db: Queryable, tenant: string, check: { id: string; platform: string; name: string }, st: CheckState, r: ProbeResult, now = Date.now(),
): Promise<CheckState> {
  const at = new Date(now).toISOString();
  if (r.outcome === 'down') {
    const since = st.failingSince ?? now;
    const res = await db.query<{ id: string }>(
      `INSERT INTO api_check_outage (tenant, check_id, platform, check_name, started_at, last_seen_at, failures, http_statuses, network_errors, last_error)
       VALUES ($1, $2, $3, $4, $5, $6, 1, $7, $8, $9)
       ON CONFLICT (tenant, check_id, started_at) DO UPDATE SET last_seen_at = EXCLUDED.last_seen_at, failures = api_check_outage.failures + 1,
         http_statuses = ARRAY(SELECT DISTINCT unnest(api_check_outage.http_statuses || EXCLUDED.http_statuses) ORDER BY 1),
         network_errors = api_check_outage.network_errors + EXCLUDED.network_errors, last_error = EXCLUDED.last_error
       RETURNING id`,
      [tenant, check.id, check.platform, check.name, new Date(since).toISOString(), at, r.status != null ? [r.status] : [], r.status != null ? 0 : 1, r.error ?? null],
    );
    return { ...st, openId: Number(res.rows[0]!.id), failingSince: since, nextAt: now + CHECK_INTERVAL_MS.failing };
  }
  if (r.outcome === 'up' && st.openId != null) {
    await db.query(`UPDATE api_check_outage SET ended_at = $2, ended_reason = 'back' WHERE id = $1 AND ended_at IS NULL`, [st.openId, at]);
  }
  // 'skipped' (login paused / 429 cooldown) proves nothing either way: keep any open row as it is.
  if (r.outcome === 'skipped') return { ...st, nextAt: now + CHECK_INTERVAL_MS.ok };
  return { ...st, openId: null, failingSince: null, nextAt: now + CHECK_INTERVAL_MS.ok };
}

const fails = new Map<string, number>(); // failed checks in a row, per check

/** "Check down" on the ALERT_AFTER_FAILURES-th failure in a row; "back" (paired, same run) on the next success. */
function alertOnChange(c: { id: string; platform: string; name: string; target: string }, before: CheckState, next: CheckState, r: ProbeResult, now: number): CheckState {
  if (r.outcome === 'down') {
    const n = (fails.get(c.id) ?? 0) + 1;
    fails.set(c.id, n);
    if (n >= ALERT_AFTER_FAILURES && !before.alerted && next.failingSince != null) {
      notify({
        type: 'sla.check_down', severity: 'warning', title: `${c.platform} API failing — ${c.name}`,
        detail: `${n} checks in a row failed (${r.error ?? 'no answer'}). Checking every 15 s; a message follows when it works again. Logged for the month's SLA claim. ${SUPPORT_CASE_STEP}`,
        fields: { platform: c.platform, check: c.target, error: r.error ?? '', since: new Date(next.failingSince).toISOString().replace('T', ' ').slice(0, 19) + ' UTC', 'to do': SUPPORT_CASE_TODO },
        dedupeKey: `sla.check_down:${c.id}:${next.failingSince}`, pairKey: `${c.id}:${next.failingSince}`,
        data: { checkId: c.id, platform: c.platform, name: c.name, target: c.target, failingSince: new Date(next.failingSince).toISOString(), failures: n, status: r.status ?? null, error: r.error ?? null },
      });
      return { ...next, alerted: true };
    }
    return { ...next, alerted: before.alerted ?? false };
  }
  if (r.outcome === 'skipped') return { ...next, alerted: before.alerted ?? false };
  fails.delete(c.id);
  if (before.alerted && before.failingSince != null) {
    const mins = Math.max(1, Math.round((now - before.failingSince) / 60_000));
    notify({
      type: 'sla.check_back', severity: 'info', title: `${c.platform} API working again — ${c.name}`,
      detail: `Down for about ${mins} min (from ${new Date(before.failingSince).toISOString().replace('T', ' ').slice(0, 19)} UTC). Logged for the month's SLA claim.`,
      fields: { platform: c.platform, check: c.target, 'down for': `${mins} min` },
      dedupeKey: `sla.check_back:${c.id}:${before.failingSince}`, clears: ['sla.check_down'], pairKey: `${c.id}:${before.failingSince}`,
      data: { checkId: c.id, platform: c.platform, name: c.name, target: c.target, failingSince: new Date(before.failingSince).toISOString(), backAt: new Date(now).toISOString(), downSeconds: Math.round((now - before.failingSince) / 1000) },
    });
  }
  return { ...next, alerted: false };
}
export const _clearCheckAlerts = (): void => fails.clear();

/** Run the due checks. `probeAutotask` is the signed-in Autotask check (null = no Autotask client). */
export async function runDueChecks(
  db: Queryable, tenant: string, settings: ApiCheckSettings, states: Map<string, CheckState>,
  probeAutotask: (() => Promise<ProbeResult>) | null, probe: typeof probeHttp = probeHttp, now = Date.now(),
): Promise<void> {
  const checks: Array<{ id: string; platform: string; name: string; target: string; run: () => Promise<ProbeResult> }> = [];
  if (settings.autotask && probeAutotask) checks.push({ id: AUTOTASK_CHECK_ID, platform: 'Autotask PSA', name: 'Autotask API (signed in)', target: 'GET /ThresholdInformation', run: probeAutotask });
  for (const c of settings.http) checks.push({ id: c.id, platform: c.platform, name: c.name, target: c.url, run: () => probe(c.url) });
  const ids = new Set(checks.map((c) => c.id));
  for (const id of [...live.keys()]) if (!ids.has(id)) live.delete(id);
  for (const [id, st] of [...states]) {
    if (ids.has(id)) continue;
    // A check removed (or turned off) while failing: end its run at the last failure seen, so it doesn't run on forever.
    if (st.openId != null) await db.query(`UPDATE api_check_outage SET ended_at = last_seen_at, ended_reason = 'removed' WHERE id = $1 AND ended_at IS NULL`, [st.openId]);
    states.delete(id);
  }
  await Promise.all(checks.map(async (c) => {
    const st = states.get(c.id) ?? { openId: null, failingSince: null, nextAt: 0, stopped: null };
    const view = (r: ProbeResult | null, s: CheckState): CheckStatus => ({
      id: c.id, platform: c.platform, name: c.name, target: c.target, lastAt: r ? new Date(now).toISOString() : live.get(c.id)?.lastAt ?? null,
      outcome: r?.outcome ?? live.get(c.id)?.outcome ?? null, status: r ? r.status ?? null : live.get(c.id)?.status ?? null, ms: r ? r.ms : live.get(c.id)?.ms ?? null,
      error: r ? r.error ?? null : live.get(c.id)?.error ?? null, reused: r ? r.reused === true : live.get(c.id)?.reused ?? false, failingSince: s.failingSince ? new Date(s.failingSince).toISOString() : null, stoppedReason: s.stopped,
    });
    if (st.stopped || now < st.nextAt) { states.set(c.id, st); live.set(c.id, view(null, st)); return; }
    const r = await c.run();
    let next = await recordCheck(db, tenant, c, st, r, now);
    if (r.outcome === 'auth') next = { ...next, stopped: `Autotask rejected the API login (${r.error}) — the check stopped so it can't add to a lockout. Save the settings again to restart it.` };
    next = alertOnChange(c, st, next, r, now);
    states.set(c.id, next);
    live.set(c.id, view(r, next));
  }));
}
