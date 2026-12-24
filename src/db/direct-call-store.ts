// Keeps "what went straight to Autotask, why and for whom" (services/direct-calls.ts) in Postgres (direct_call_hour,
// migration 0037) and turns it into suggestions for the console's Requests page: a tool to build, a tool to fix, a
// caller to switch, something to add to the mirror. Never blocks a tool call: counts are added every minute, and wait
// in memory while the database is unavailable.

import type { Pool } from 'pg';
import type { Logger } from '../utils/logger.js';
import { returnDirectCalls, setDirectCallRecording, takeDirectCalls, type DirectCallRow, type LiveReason } from '../services/direct-calls.js';
import { resourceNames } from './usage-store.js';

type Queryable = Pick<Pool, 'query'>;
export const DIRECT_KEEP_DAYS = 90;

export async function saveDirectCalls(db: Queryable, rows: DirectCallRow[]): Promise<void> {
  for (let i = 0; i < rows.length; i += 500) {
    const p = rows.slice(i, i + 500);
    const col = <K extends keyof DirectCallRow>(k: K) => p.map((r) => r[k]);
    try {
      await db.query(
        `INSERT INTO direct_call_hour AS d (hour, route, target, reason, fields, tool, app, person, after_tool, calls, errors, last_at, last_error)
         SELECT to_timestamp(h / 1000.0), ro, ta, re, fi, tl, ap, pe, af, n, e, to_timestamp(la / 1000.0), le
           FROM unnest($1::float8[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[], $10::int[], $11::int[], $12::float8[], $13::text[])
             AS x(h, ro, ta, re, fi, tl, ap, pe, af, n, e, la, le)
         ON CONFLICT (hour, route, target, reason, fields, tool, app, person, after_tool) DO UPDATE SET
           calls = d.calls + EXCLUDED.calls, errors = d.errors + EXCLUDED.errors, last_at = greatest(d.last_at, EXCLUDED.last_at),
           last_error = CASE WHEN EXCLUDED.last_error <> '' THEN EXCLUDED.last_error ELSE d.last_error END`,
        [col('hour'), col('route'), col('target'), col('reason'), col('fields'), col('tool'), col('app'), col('person'), col('afterTool'), col('calls'), col('errors'), col('lastAt'), col('lastError')]);
    } catch (err) {
      returnDirectCalls(rows.slice(i)); // what is already saved must not be added twice
      throw err;
    }
  }
}

let activeFlush: (() => Promise<void>) | null = null;

/** Start recording. Returns a stop function; without the table nothing is recorded and the server runs on. */
export async function startDirectCallPersistence(db: Queryable, logger: Logger, intervalMs = 60_000): Promise<() => void> {
  try {
    const r = await db.query<{ t: string | null }>(`SELECT to_regclass('direct_call_hour')::text AS t`);
    if (!r.rows[0]?.t) { logger.warn('Direct Autotask calls: table missing — run the migrations (0037); not recorded until then'); return () => undefined; }
  } catch (err) {
    // The database may only be starting: record anyway, the counts wait in memory (bounded).
    logger.warn('Direct Autotask calls: could not check the table; will keep trying to save', err);
  }
  setDirectCallRecording(true);
  let lastPrune = 0, warned = false, running: Promise<void> | null = null;
  const run = async () => {
    try {
      const rows = takeDirectCalls();
      if (rows.length) await saveDirectCalls(db, rows);
      if (Date.now() - lastPrune > 6 * 3_600_000) { await db.query('DELETE FROM direct_call_hour WHERE hour < now() - make_interval(days => $1::int)', [DIRECT_KEEP_DAYS]); lastPrune = Date.now(); }
      warned = false;
    } catch (err) { if (!warned) logger.warn('Direct Autotask calls: save failed (will retry)', err); warned = true; }
  };
  const flush = async () => { if (running) await running; running = run().finally(() => { running = null; }); await running; };
  const t = setInterval(() => { void flush(); }, intervalMs);
  t.unref?.();
  activeFlush = flush;
  return () => { clearInterval(t); activeFlush = null; setDirectCallRecording(false); };
}
/** Save now: on shutdown, and before a report so it includes the last minute. */
export async function flushDirectCalls(): Promise<void> { if (activeFlush) await activeFlush(); }

// ── the report ──────────────────────────────────────────────────────────────
export const REASON_LABEL: Record<LiveReason, string> = {
  mirror_off: 'the mirror was off', not_mirrored: 'these records are not mirrored', not_ready: 'the first copy was not finished', stale: 'the mirrored copy was too old',
  recently_written: 'PSArelay had just changed these records', outside_window: 'it reached past the mirrored history', unknown_field: 'it filters on a field the mirror does not have',
  error: 'the mirror could not run the filter', not_in_mirror: 'the record was not in the mirror', other_tenant: 'another Autotask tenant',
  fresh_requested: 'fresh data was asked for', too_large: 'the result was too large for the mirror', as_person: 'it was read as a person', child_records: 'records under another record are always read live',
  count: 'counts are always read live', metadata: 'field and picklist definitions', system: 'API usage and zone checks', not_asked: 'the mirror is not used for this request',
  write: 'a change', not_sent: 'not sent to Autotask', answered_locally: 'the mirror or the cache answered it',
};

export type SuggestionKind = 'build' | 'fix' | 'switch' | 'mirror';
export interface Suggestion {
  kind: SuggestionKind;
  /** Also the dedupe key on the Requests board, so the same finding is never added twice. */
  key: string;
  title: string; detail: string; toolTried: string | null;
  calls: number; errors: number; lastAt: string; lastError: string | null;
  apps: Array<{ app: string; calls: number }>; fields: string[];
  /** The request already on the board for it. */
  request: { id: number; status: string } | null;
}
export interface DirectCallReport {
  days: number; recordingSince: string | null;
  totals: { raw: number; live: number };
  reasons: Array<{ reason: string; label: string; calls: number }>;
  suggestions: Suggestion[];
}
export interface DirectDbRow { route: 'raw' | 'tool'; target: string; reason: LiveReason; fields: string; tool: string; app: string; after_tool: string; calls: number; errors: number; last_at: string | Date; last_error: string | null }

/** Live reads worth a request; the other reasons are how PSArelay is meant to work. */
const MIRROR_FIX: Partial<Record<LiveReason, (what: string) => string>> = {
  not_mirrored: (w) => `Mirror ${w}`,
  unknown_field: (w) => `Let the mirror answer more ${w} filters`,
  error: (w) => `Let the mirror run these ${w} filters`,
  outside_window: (w) => `Keep a longer history of ${w} in the mirror`,
  too_large: (w) => `Answer large ${w} reads from the mirror`,
  stale: (w) => `Keep the ${w} mirror fresher`,
  child_records: (w) => `Answer ${w} from the mirror`,
};
/** Below this many Autotask calls in the period a live read isn't worth building for. */
export const MIN_LIVE_CALLS = 20;
const MAX_SUGGESTIONS = 50;

const iso = (d: string | Date) => new Date(d).toISOString();
/** "POST /Tickets/query" → "Tickets"; "POST /Tickets/{id}/Notes/query" → "Tickets → Notes". */
const recordsOf = (target: string) => { const s = (target.split(' ')[1] ?? '').split('/').filter(Boolean); return s[1] === '{id}' && s[2] ? `${s[0]} → ${s[2]}` : s[0] ?? target; };

export function suggestionsFrom(rows: DirectDbRow[], coveringTool: (shape: string) => string | null): Suggestion[] {
  type Acc = Omit<Suggestion, 'title' | 'detail' | 'apps' | 'fields' | 'request'> & { what: string; tool: string | null; reason: LiveReason; title: string; appCalls: Map<string, number>; fieldCalls: Map<string, number> };
  const groups = new Map<string, Acc>();
  for (const r of rows) {
    const calls = Number(r.calls) || 0;
    let g: Pick<Acc, 'kind' | 'key' | 'title' | 'what' | 'tool' | 'toolTried'>;
    if (r.route === 'raw') {
      if (r.reason === 'not_sent') continue; // refused or cancelled: nothing went around a tool
      const tool = coveringTool(r.target);
      g = r.after_tool ? { kind: 'fix', key: `fix:${r.after_tool}|${r.target}`, title: `Fix ${r.after_tool}: callers fall back to ${r.target}`, what: r.target, tool: r.after_tool, toolTried: r.after_tool }
        : tool ? { kind: 'switch', key: `switch:${r.target}`, title: `Use ${tool} instead of raw ${r.target}`, what: r.target, tool, toolTried: 'autotask_raw_request' }
        : { kind: 'build', key: `raw:${r.target}`, title: `Build a tool for ${r.target}`, what: r.target, tool: null, toolTried: 'autotask_raw_request' };
    } else {
      const fix = MIRROR_FIX[r.reason];
      if (!fix) continue;
      const what = recordsOf(r.target);
      g = { kind: 'mirror', key: `mirror:${what}|${r.reason}`, title: fix(what), what, tool: null, toolTried: r.tool || null };
    }
    const at = iso(r.last_at);
    const a: Acc = groups.get(g.key) ?? { ...g, reason: r.reason, calls: 0, errors: 0, lastAt: '', lastError: null, appCalls: new Map(), fieldCalls: new Map() };
    a.calls += calls; a.errors += Number(r.errors) || 0;
    if (at >= a.lastAt) { a.lastAt = at; a.lastError = r.last_error || a.lastError; } else a.lastError ??= r.last_error || null;
    const app = r.app || 'not identified';
    a.appCalls.set(app, (a.appCalls.get(app) ?? 0) + calls);
    for (const f of r.fields.split(',').filter((x) => x && x !== '…')) a.fieldCalls.set(f, (a.fieldCalls.get(f) ?? 0) + calls);
    groups.set(g.key, a);
  }
  const ORDER: Record<SuggestionKind, number> = { fix: 0, build: 1, mirror: 2, switch: 3 };
  const byCount = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1]);
  return [...groups.values()]
    .filter((a) => a.kind !== 'mirror' || a.calls >= MIN_LIVE_CALLS)
    .sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || b.calls - a.calls)
    .slice(0, MAX_SUGGESTIONS)
    .map(({ what, tool, reason, appCalls, fieldCalls, ...a }) => {
      const fields = byCount(fieldCalls).slice(0, 12).map(([f]) => f);
      const why = a.kind === 'fix' ? `${tool} failed, and the same caller then sent ${what} with raw_request.`
        : a.kind === 'build' ? `Callers send ${what} with raw_request and no tool covers it.`
        : a.kind === 'switch' ? `${tool} does the same, with the mirror, the cache and the safety checks.`
        : `Reads went to Autotask because ${REASON_LABEL[reason]}.`;
      return { ...a, detail: `${why}${fields.length ? ` Fields used: ${fields.join(', ')}.` : ''}`, apps: byCount(appCalls).slice(0, 5).map(([app, calls]) => ({ app, calls })), fields, request: null };
    });
}

export async function directCallReport(db: Queryable, days: number, coveringTool: (shape: string) => string | null): Promise<DirectCallReport> {
  await flushDirectCalls().catch(() => undefined);
  const [rows, since] = await Promise.all([
    db.query<DirectDbRow>(`SELECT route, target, reason, fields, tool, app, after_tool, sum(calls)::int AS calls, sum(errors)::int AS errors, max(last_at) AS last_at,
                                  (array_agg(last_error ORDER BY last_at DESC) FILTER (WHERE last_error <> ''))[1] AS last_error
                             FROM direct_call_hour WHERE hour > now() - make_interval(days => $1::int) GROUP BY 1, 2, 3, 4, 5, 6, 7`, [days]).then((r) => r.rows),
    db.query<{ at: Date | null }>('SELECT min(hour) AS at FROM direct_call_hour').then((r) => r.rows[0]?.at ?? null),
  ]);
  const suggestions = suggestionsFrom(rows, coveringTool);
  if (suggestions.length) {
    const on = await db.query<{ id: string; dedupe_key: string; status: string }>('SELECT id, dedupe_key, status FROM capability_gap WHERE dedupe_key = ANY($1::text[])', [suggestions.map((s) => s.key)]);
    const byKey = new Map(on.rows.map((r) => [r.dedupe_key, { id: Number(r.id), status: r.status }]));
    for (const s of suggestions) s.request = byKey.get(s.key) ?? null;
  }
  const reasons = new Map<LiveReason, number>();
  const totals = { raw: 0, live: 0 };
  for (const r of rows) {
    if (r.route === 'raw') { totals.raw += Number(r.calls); continue; }
    totals.live += Number(r.calls);
    reasons.set(r.reason, (reasons.get(r.reason) ?? 0) + Number(r.calls));
  }
  return {
    days, recordingSince: since ? iso(since) : null, totals, suggestions,
    reasons: [...reasons].sort((a, b) => b[1] - a[1]).map(([reason, calls]) => ({ reason, label: REASON_LABEL[reason] ?? reason, calls })),
  };
}

export const DIRECT_CSV_COLUMNS = ['hour', 'route', 'target', 'reason', 'fields', 'tool', 'app', 'person', 'afterTool', 'calls', 'errors', 'lastAt', 'lastError'];
/** Every recorded hour of the last `days`, newest first, for a spreadsheet. */
export async function directCallCsvRows(db: Queryable, days: number): Promise<Array<Record<string, unknown>>> {
  await flushDirectCalls().catch(() => undefined);
  const [r, names] = await Promise.all([
    db.query(`SELECT * FROM direct_call_hour WHERE hour > now() - make_interval(days => $1::int) ORDER BY hour DESC, calls DESC LIMIT 50000`, [days]),
    resourceNames(db),
  ]);
  const person = (p: string) => (p.startsWith('r:') ? names.get(Number(p.slice(2))) ?? `Autotask resource #${p.slice(2)}` : p.replace(/^[et]:/, ''));
  return r.rows.map((x) => ({ hour: iso(x.hour), route: x.route, target: x.target, reason: x.reason, fields: x.fields, tool: x.tool, app: x.app, person: person(x.person), afterTool: x.after_tool, calls: x.calls, errors: x.errors, lastAt: iso(x.last_at), lastError: x.last_error }));
}
