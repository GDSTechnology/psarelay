// Keeps "who uses PSArelay" (services/usage.ts) in Postgres (mcp_usage_hour, migration 0034) and builds the console's
// Usage report from it, together with the integration keys' own counts (api_key_usage). Never blocks a tool call:
// counts are added every minute, and wait in memory while the database is unavailable.

import type { Pool } from 'pg';
import type { Logger } from '../utils/logger.js';
import { returnUsage, ruleFor, setUsageRecording, takeUsage, type AppHow, type PersonHow, type UsageRow } from '../services/usage.js';
import { SENT_REASONS, WAIT_REASONS } from '../integrations/api-keys.js';
import { notAPerson } from '../security/m365.js';

type Queryable = Pick<Pool, 'query'>;
export const USAGE_KEEP_DAYS = 90;

export async function saveUsage(db: Queryable, rows: UsageRow[]): Promise<void> {
  for (let i = 0; i < rows.length; i += 500) {
    const p = rows.slice(i, i + 500);
    const col = <K extends keyof UsageRow>(k: K) => p.map((r) => r[k]);
    try {
      await db.query(
        `INSERT INTO mcp_usage_hour AS u (hour, app, app_how, person, person_how, address, client, tool, calls, errors, changes, live, local, last_at)
         SELECT to_timestamp(h / 1000.0), a, ah, pe, ph, ad, c, t, n, e, ch, li, lo, to_timestamp(la / 1000.0)
           FROM unnest($1::float8[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::int[], $10::int[], $11::int[], $12::int[], $13::int[], $14::float8[])
             AS x(h, a, ah, pe, ph, ad, c, t, n, e, ch, li, lo, la)
         ON CONFLICT (hour, app, app_how, person, person_how, address, client, tool) DO UPDATE SET
           calls = u.calls + EXCLUDED.calls, errors = u.errors + EXCLUDED.errors, changes = u.changes + EXCLUDED.changes,
           live = u.live + EXCLUDED.live, local = u.local + EXCLUDED.local, last_at = greatest(u.last_at, EXCLUDED.last_at)`,
        [col('hour'), col('app'), col('appHow'), col('person'), col('personHow'), col('address'), col('client'), col('tool'), col('calls'), col('errors'), col('changes'), col('live'), col('local'), col('lastAt')]);
    } catch (err) {
      returnUsage(rows.slice(i)); // what is already saved must not be added twice
      throw err;
    }
  }
}

let activeFlush: (() => Promise<void>) | null = null;

/** Start recording. Returns a stop function; without the table nothing is recorded and the server runs on. */
export async function startUsagePersistence(db: Queryable, logger: Logger, intervalMs = 60_000): Promise<() => void> {
  try {
    const r = await db.query<{ t: string | null }>(`SELECT to_regclass('mcp_usage_hour')::text AS t`);
    if (!r.rows[0]?.t) { logger.warn('Usage by app and person: table missing — run the migrations (0034); not recorded until then'); return () => undefined; }
  } catch (err) {
    // The database may only be starting: record anyway, the counts wait in memory (bounded).
    logger.warn('Usage by app and person: could not check the table; will keep trying to save', err);
  }
  setUsageRecording(true);
  let lastPrune = 0, warned = false, running: Promise<void> | null = null;
  const run = async () => {
    try {
      const rows = takeUsage();
      if (rows.length) await saveUsage(db, rows);
      if (Date.now() - lastPrune > 6 * 3_600_000) { await db.query(`DELETE FROM mcp_usage_hour WHERE hour < now() - make_interval(days => $1::int)`, [USAGE_KEEP_DAYS]); lastPrune = Date.now(); }
      warned = false;
    } catch (err) { if (!warned) logger.warn('Usage by app and person: save failed (will retry)', err); warned = true; }
  };
  const flush = async () => { if (running) await running; running = run().finally(() => { running = null; }); await running; };
  const t = setInterval(() => { void flush(); }, intervalMs);
  t.unref?.();
  activeFlush = flush;
  return () => { clearInterval(t); activeFlush = null; setUsageRecording(false); };
}
/** Save now: on shutdown, and before a report so it includes the last minute. */
export async function flushUsage(): Promise<void> { if (activeFlush) await activeFlush(); }

// ── the report ──────────────────────────────────────────────────────────────
export interface UsageDbRow { app: string; app_how: AppHow; person: string; person_how: PersonHow | ''; address: string; client: string; tool: string; calls: number; errors: number; changes: number; live: number; local: number; last_at: string | Date }
export interface KeyUsageRow { name: string; created_by: string; mirror: number; live: number; refused: number; writes: number; last_at: string | Date | null }
export interface TokenRow { name: string; created_by: string }
export interface KeyRefusalRow { name: string; reason: string; entity: string; count: number }
/** Refused requests of an integration key: "wait" answers, and those from before reasons were recorded (0035). */
export interface Refusals { waits: number; unexplained: number; reasons: Array<{ reason: string; wait: boolean; count: number; entities: string[] }> }

interface Totals { calls: number; errors: number; changes: number; live: number; local: number; lastAt: string }
export interface UsagePerson extends Totals { key: string; name: string; email: string | null; how: PersonHow;
  /** Calls where an app only said it was this person. */
  unverifiedCalls: number; apps: Array<{ app: string; calls: number }>; topTools: Array<{ tool: string; calls: number }> }
export interface UsageApp extends Totals {
  app: string; kind: 'mcp' | 'integration'; how: AppHow | 'key';
  people: Array<{ name: string; how: PersonHow; calls: number }>;
  /** Calls that named nobody. */
  unnamedCalls: number;
  /** Who might be behind the unnamed calls, and why. Never a fact. */
  possible: Array<{ name: string; why: string }>;
  addresses: string[]; clients: string[]; topTools: Array<{ tool: string; calls: number }>;
  /** Integration keys only: requests PSArelay did not answer, and why. */
  refused?: Refusals;
}
export interface AppUsageReport { days: number; recordingSince: string | null; totals: Totals; apps: UsageApp[]; people: UsagePerson[]; unnamedCalls: number }

const num = (v: unknown) => Number(v) || 0;
const isoOf = (d: string | Date | null) => (d ? new Date(d).toISOString() : '');
const zero = (): Totals => ({ calls: 0, errors: 0, changes: 0, live: 0, local: 0, lastAt: '' });
const addTo = (t: Totals, r: Totals) => { t.calls += r.calls; t.errors += r.errors; t.changes += r.changes; t.live += r.live; t.local += r.local; if (r.lastAt > t.lastAt) t.lastAt = r.lastAt; };
const bump = (m: Map<string, number>, k: string, n: number) => { m.set(k, (m.get(k) ?? 0) + n); };
const top = (m: Map<string, number>, n: number) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n);
const SURE: Record<PersonHow, number> = { verified: 3, vouched: 2, said: 1 };

/** Cloud AI services call from their own servers, so everyone who uses one shares its addresses. */
const HOSTED = /chatgpt|claude$|copilot|grok|gemini/i;
/** Loopback and Docker's own networks: every container and host service shows up there. */
const SHARED_ADDRESS = /^(::ffff:)?(127\.|172\.(1[6-9]|2\d|3[01])\.)|^::1$/;
const MAX_POSSIBLE = 3;

export function usageReportFrom(rows: UsageDbRow[], keys: KeyUsageRow[], tokens: TokenRow[], resources: Array<Record<string, any>>, o: { days: number; recordingSince: string | null; nameApp?: typeof ruleFor; refusals?: KeyRefusalRow[] }): AppUsageReport {
  const refusals = o.refusals ?? [];
  const nameApp = o.nameApp ?? ruleFor;
  const byId = new Map(resources.map((r) => [Number(r.id), r]));
  const byMail = new Map<string, number>();
  for (const r of resources) if (!notAPerson(r)) for (const k of [r.email, r.email2, r.email3, r.userName]) if (typeof k === 'string' && k.trim() && !byMail.has(k.trim().toLowerCase())) byMail.set(k.trim().toLowerCase(), Number(r.id));
  /** The same person signed in here and named by email there is one person. */
  const who = (key: string): { key: string; name: string; email: string | null } => {
    const v = key.slice(2);
    const id = key.startsWith('r:') ? Number(v) : key.startsWith('e:') ? byMail.get(v) : undefined;
    if (id != null) { const r = byId.get(id); return { key: `r:${id}`, name: `${r?.firstName ?? ''} ${r?.lastName ?? ''}`.trim() || `Autotask resource #${id}`, email: r?.email ?? null }; }
    return key.startsWith('e:') ? { key, name: v, email: v } : { key, name: `Teams user ${v}`, email: null };
  };

  type A = Totals & { how: AppHow; people: Map<string, { name: string; how: PersonHow; calls: number }>; unnamed: number; unnamedAt: Set<string>; addresses: Map<string, number>; clients: Map<string, number>; tools: Map<string, number> };
  type P = Totals & { name: string; email: string | null; how: PersonHow; said: number; apps: Map<string, number>; tools: Map<string, number> };
  const apps = new Map<string, A>(), people = new Map<string, P>(), atAddress = new Map<string, Map<string, string>>();
  const totals = zero();
  for (const r of rows) {
    const t: Totals = { calls: num(r.calls), errors: num(r.errors), changes: num(r.changes), live: num(r.live), local: num(r.local), lastAt: isoOf(r.last_at) };
    // A caller name saved after these calls were made applies to them too.
    const rule = nameApp({ app: r.app, appHow: r.app_how, address: r.address, client: r.client });
    const app = rule ?? r.app, how: AppHow = rule ? 'rule' : r.app_how;
    const a: A = apps.get(app) ?? { ...zero(), how, people: new Map(), unnamed: 0, unnamedAt: new Set<string>(), addresses: new Map(), clients: new Map(), tools: new Map() };
    addTo(a, t); addTo(totals, t);
    if (r.address) bump(a.addresses, r.address, t.calls);
    if (r.client) bump(a.clients, r.client, t.calls);
    bump(a.tools, r.tool, t.calls);
    if (r.person && r.person_how) {
      const w = who(r.person);
      const ap: { name: string; how: PersonHow; calls: number } = a.people.get(w.key) ?? { name: w.name, how: r.person_how, calls: 0 };
      ap.calls += t.calls; if (SURE[r.person_how] > SURE[ap.how]) ap.how = r.person_how;
      a.people.set(w.key, ap);
      const p: P = people.get(w.key) ?? { ...zero(), name: w.name, email: w.email, how: r.person_how, said: 0, apps: new Map(), tools: new Map() };
      addTo(p, t); if (r.person_how === 'said') p.said += t.calls; bump(p.apps, app, t.calls); bump(p.tools, r.tool, t.calls); if (SURE[r.person_how] > SURE[p.how]) p.how = r.person_how;
      people.set(w.key, p);
      if (r.address && r.person_how !== 'said' && !HOSTED.test(app) && !SHARED_ADDRESS.test(r.address)) atAddress.set(r.address, (atAddress.get(r.address) ?? new Map<string, string>()).set(w.key, w.name));
    } else {
      a.unnamed += t.calls;
      if (r.address) a.unnamedAt.add(r.address);
    }
    apps.set(app, a);
  }

  const outApps: UsageApp[] = [...apps].map(([app, a]) => {
    const possible = new Map<string, string>();
    if (a.unnamed) {
      if (!HOSTED.test(app)) for (const ad of a.unnamedAt) {
        const here = atAddress.get(ad);
        if (here && here.size <= MAX_POSSIBLE) for (const n of here.values()) possible.set(n, `signed in from the same address (${ad})`);
      }
      if (a.how === 'token') for (const t of tokens) if (t.name === app && !possible.has(t.created_by)) possible.set(t.created_by, 'created its access token');
    }
    return {
      app, kind: 'mcp', how: a.how, calls: a.calls, errors: a.errors, changes: a.changes, live: a.live, local: a.local, lastAt: a.lastAt,
      people: [...a.people.values()].sort((x, y) => y.calls - x.calls), unnamedCalls: a.unnamed,
      possible: [...possible].slice(0, MAX_POSSIBLE).map(([name, why]) => ({ name, why })),
      addresses: top(a.addresses, 5).map(([k]) => k), clients: top(a.clients, 5).map(([k]) => k), topTools: top(a.tools, 8).map(([tool, calls]) => ({ tool, calls })),
    };
  });
  for (const k of keys) {
    const why = refusals.filter((r) => r.name === k.name);
    const sum = (f: (r: KeyRefusalRow) => boolean) => why.filter(f).reduce((n, r) => n + num(r.count), 0);
    const waits = sum((r) => WAIT_REASONS.has(r.reason)), known = sum(() => true);
    const byReason = new Map<string, KeyRefusalRow[]>();
    for (const r of why) byReason.set(r.reason, [...(byReason.get(r.reason) ?? []), r]);
    const refused: Refusals = {
      waits, unexplained: Math.max(0, num(k.refused) - known),
      reasons: [...byReason].map(([reason, l]) => ({ reason, wait: WAIT_REASONS.has(reason), count: l.reduce((n, r) => n + num(r.count), 0), entities: l.filter((r) => r.entity).sort((x, y) => num(y.count) - num(x.count)).slice(0, 12).map((r) => r.entity) })).sort((x, y) => y.count - x.count),
    };
    // A request Autotask itself turned down is already counted as live / a write.
    const t: Totals = { calls: num(k.mirror) + num(k.live) + num(k.refused) + num(k.writes) - sum((r) => SENT_REASONS.has(r.reason)), errors: known - waits, changes: num(k.writes), live: num(k.live) + num(k.writes), local: num(k.mirror), lastAt: isoOf(k.last_at) };
    if (!t.calls) continue;
    addTo(totals, t);
    outApps.push({ app: k.name, kind: 'integration', how: 'key', ...t, people: [], unnamedCalls: t.calls, possible: [{ name: k.created_by, why: 'created its key' }], addresses: [], clients: [], topTools: [], refused });
  }
  outApps.sort((x, y) => y.calls - x.calls);
  return {
    days: o.days, recordingSince: o.recordingSince, totals, apps: outApps, unnamedCalls: outApps.reduce((n, a) => n + a.unnamedCalls, 0),
    people: [...people].map(([key, p]) => ({ key, name: p.name, email: p.email, how: p.how, unverifiedCalls: p.said, calls: p.calls, errors: p.errors, changes: p.changes, live: p.live, local: p.local, lastAt: p.lastAt,
      apps: top(p.apps, 5).map(([app, calls]) => ({ app, calls })), topTools: top(p.tools, 5).map(([tool, calls]) => ({ tool, calls })) })).sort((x, y) => y.calls - x.calls),
  };
}

/** Autotask resource names from the mirror, for the Calls page. Empty without a mirror. */
let names: { at: number; map: Map<number, string> } | null = null;
export async function resourceNames(db: Queryable): Promise<Map<number, string>> {
  if (names && Date.now() - names.at < 10 * 60_000) return names.map;
  const r = await db.query<{ id: string; n: string }>(`SELECT data->>'id' AS id, trim(concat_ws(' ', data->>'firstName', data->>'lastName')) AS n FROM shadow_record WHERE entity = 'Resources' AND deleted_at IS NULL`).catch(() => ({ rows: [] }));
  names = { at: Date.now(), map: new Map(r.rows.filter((x) => x.n).map((x) => [Number(x.id), x.n])) };
  return names.map;
}

export async function appUsageReport(db: Queryable, days: number): Promise<AppUsageReport> {
  await flushUsage().catch(() => undefined);
  const q = <T extends Record<string, any>>(sql: string, p: unknown[] = []) => db.query<T>(sql, p).then((r) => r.rows);
  const [rows, since, keys, tokens, resources, refusals] = await Promise.all([
    q<UsageDbRow>(`SELECT app, app_how, person, person_how, address, client, tool, sum(calls)::int AS calls, sum(errors)::int AS errors, sum(changes)::int AS changes,
                          sum(live)::int AS live, sum(local)::int AS local, max(last_at) AS last_at
                     FROM mcp_usage_hour WHERE hour > now() - make_interval(days => $1::int) GROUP BY 1, 2, 3, 4, 5, 6, 7`, [days]),
    q<{ at: Date | null }>('SELECT min(hour) AS at FROM mcp_usage_hour'),
    // The table is optional context: a missing one must not hide the rest.
    q<KeyUsageRow>(`SELECT k.name, k.created_by, sum(u.mirror)::int AS mirror, sum(u.live)::int AS live, sum(u.refused)::int AS refused, sum(u.writes)::int AS writes,
                           coalesce(k.last_used_at, max(u.hour)) AS last_at
                      FROM api_key_usage u JOIN api_key k ON k.id = u.key_id WHERE u.hour > now() - make_interval(days => $1::int) GROUP BY k.id, k.name, k.created_by, k.last_used_at`, [days]).catch(() => []),
    q<TokenRow>('SELECT DISTINCT name, created_by FROM mcp_token WHERE oauth_client_id IS NULL').catch(() => []),
    q<{ data: Record<string, any> }>(`SELECT data FROM shadow_record WHERE entity = 'Resources' AND deleted_at IS NULL`).catch(() => []),
    q<KeyRefusalRow>(`SELECT k.name, r.reason, r.entity, sum(r.count)::int AS count FROM api_key_refusal r JOIN api_key k ON k.id = r.key_id
                       WHERE r.hour > now() - make_interval(days => $1::int) GROUP BY 1, 2, 3`, [days]).catch(() => []),
  ]);
  return usageReportFrom(rows, keys, tokens, resources.map((r) => r.data), { days, recordingSince: since[0]?.at ? new Date(since[0].at).toISOString() : null, refusals });
}

/** One CSV row per application and person (calls that named nobody have an empty person). */
export function usageCsvRows(r: AppUsageReport): Array<Record<string, unknown>> {
  return r.apps.flatMap((a) => {
    const base = { app: a.app, type: a.kind === 'integration' ? 'integration key' : 'AI client / automation', appKnownBy: a.how };
    const rows: Array<Record<string, unknown>> = a.people.map((p) => ({ ...base, person: p.name, personKnownBy: p.how, possiblePeople: '', calls: p.calls, lastUsedByApp: a.lastAt }));
    if (a.unnamedCalls) rows.push({ ...base, person: '', personKnownBy: '', possiblePeople: a.possible.map((p) => `${p.name} (${p.why})`).join('; '), calls: a.unnamedCalls, lastUsedByApp: a.lastAt });
    return rows;
  });
}
