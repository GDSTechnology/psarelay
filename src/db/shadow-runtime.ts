// Wires the Postgres shadow into the running MCP: the store, the sync engine,
// the scheduler (one instance at a time via a Postgres advisory lock), the
// write hook (re-read rows the MCP just wrote), and the read path the search
// methods use. Entirely inert unless MCP_PG_ENABLED + MCP_PG_SHADOW_ENABLED.
//
// Env (defaults):
//   MCP_PG_SHADOW_INTERVAL_SECONDS   300   how often a sync run starts
//   MCP_PG_SHADOW_MAX_CALLS_PER_RUN  100   Autotask calls one run may spend
//   MCP_PG_SHADOW_PAUSE_AT_PCT       85    skip a run when the tenant's hourly
//                                           usage is at/above this %. Kept HIGH on
//                                           purpose: a run costs ≤100 calls, while a
//                                           stale mirror sends every read live —
//                                           pausing at 50% turned busy hours into 429s.
//   MCP_PG_SHADOW_RECONCILE_HOUR_UTC 7     hour of the nightly deletion sweep
//   MCP_PG_SHADOW_SERVE_READS        false answer search_* from the shadow
//   MCP_PG_SHADOW_MAX_AGE_SECONDS    900   ...only while it is at most this old
//   MCP_PG_SHADOW_HISTORY_MONTHS     6     backfill only this much history of
//                                           Tickets (plus every open ticket) and
//                                           TimeEntries; 0 = everything. Reads
//                                           reaching further back go live.

import { Logger } from '../utils/logger.js';
import { getPool } from './pool.js';
import { loadPgFlags } from './config.js';
import { ShadowStore, Freshness } from './shadow-store.js';
import { DELETE_CHECK_MS, FAST_WINDOW_DAYS, handleGone, pollDeleteLogs } from '../audit/delete-watch.js';
import { EDIT_CHECK_MS, runEditWatch } from '../audit/edit-watch.js';
import { defaultTimeZone } from '../utils/timezone.js';
import { AuditLedger } from './audit-ledger.js';
import { ShadowSync, RunReport } from './shadow-sync.js';
import { SHADOW_ENTITIES, shadowEntity, slowPollMinutes } from './shadow-entities.js';
import type { ShadowFilter } from './shadow-sql.js';
import { setWriteListener, setReadInterceptor } from '../services/autotask-http.js';
import type { AutotaskService } from '../services/autotask.service.js';
import { runJob, noteShadowRead } from '../services/call-log.js';
import type { LiveReason } from '../services/direct-calls.js';
import { verifyEntity, overallStatus, type VerifyReport, type VerifyDeps } from './shadow-verify.js';

const ADVISORY_KEY = 727_210_455; // "shadow sync" — distinct from the migration lock

const intEnv = (v: string | undefined, d: number): number => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : d; };

export interface ShadowRuntime {
  store: ShadowStore;
  /** Normalized audit event ledger (ticket history cache, webhook + row-diff events). */
  ledger: AuditLedger;
  sync: ShadowSync;
  serveReads: boolean;
  maxAgeSeconds: number;
  /** False pauses the scheduled sync (admin console). runNow still works. */
  syncEnabled: boolean;
  /** Consistency check (under the lock): sampled rows + counts vs Autotask; repairs the mirror. Null if the lock is busy. */
  verify(opts?: { entities?: string[]; sample?: number; repair?: boolean; trigger?: string }): Promise<VerifyReport | null>;
  lastVerify(): VerifyReport | null;
  /** Run one sync now (under the lock). Returns null if another instance holds it. */
  runNow(): Promise<RunReport | null>;
  lastRun(): { at: string; report: RunReport } | null;
  stop(): void;
}

let runtime: ShadowRuntime | null = null;
export const getShadowRuntime = (): ShadowRuntime | null => runtime;

/** Which shadow row an Autotask write touched (path forms: /Tickets, /TimeEntries/123, /Companies/5/Contacts, /Projects/9/Tasks). */
export function writtenRow(path: string, body: unknown, response: unknown): { entity: string; id: number } | null {
  // raw_request writes arrive as ABSOLUTE zone URLs (https://…/ATServicesRest/v1.0/Tickets).
  // Missing that left the row un-dirtied, so n8n's read-back after a raw PATCH
  // was answered from the stale mirror ("update did not verify", 2026-10-09).
  let p = path.split('?')[0]!;
  if (/^https?:\/\//i.test(p)) { try { p = new URL(p).pathname; } catch { /* keep */ } }
  p = p.replace(/^.*?\/v1\.0(?=\/|$)/i, '');
  const segs = p.split('/').filter(Boolean);
  if (!segs.length || segs[segs.length - 1] === 'query' || segs.includes('query')) return null;
  // An adjustment changes the contract line it names (a new line is marked once it is found).
  const line = segs[0] === 'ContractServiceAdjustments' ? Number((body as { contractServiceID?: unknown } | undefined)?.contractServiceID) : NaN;
  if (line > 0) return { entity: 'ContractServices', id: line };
  const childMap: Record<string, string> = { Contacts: 'Contacts', Services: 'ContractServices', Blocks: 'ContractBlocks', Tasks: 'Tasks', ToDos: 'CompanyToDos' };
  // "Charges" is a child of several parents: /Tickets/1/Charges → TicketCharges, etc.
  const parentChild: Record<string, string> = { 'Tickets/Charges': 'TicketCharges', 'Projects/Charges': 'ProjectCharges', 'Contracts/Charges': 'ContractCharges', 'Tickets/Notes': 'TicketNotes' };
  const entityName = segs.length >= 3 ? (parentChild[`${segs[0]}/${segs[2]}`] ?? childMap[segs[2]!]) : segs[0];
  const e = entityName ? shadowEntity(entityName) : undefined;
  if (!e) return null;
  const idFromPath = segs.length === 2 ? Number(segs[1]) : segs.length === 4 ? Number(segs[3]) : NaN;
  const b = body as { id?: unknown } | undefined, r = response as { itemId?: unknown } | undefined;
  const rawId = b?.id ?? r?.itemId;
  // Number(null) is 0 — and 0 is a real company — so a missing id must stay missing.
  const id = Number.isFinite(idFromPath) ? idFromPath : rawId == null || rawId === '' ? NaN : Number(rawId);
  // id 0 is real for Companies (the tenant's own company).
  return Number.isInteger(id) && id >= 0 ? { entity: e.name, id } : null;
}

/** Start the shadow (no-op unless enabled). Safe to call once at server start. */
export function initShadow(service: AutotaskService, logger: Logger, env: NodeJS.ProcessEnv = process.env): ShadowRuntime | null {
  if (runtime) return runtime;
  if (!loadPgFlags(env).shadow) return null;
  const pool = getPool(logger, env);
  if (!pool) return null;
  const store = new ShadowStore(pool);
  const ledger = new AuditLedger(pool);
  store.onDiff = (events) => ledger.insert(events);
  // Delete watch (src/audit/delete-watch.ts): a record the mirror sees vanish is checked by id, then recorded + alerted.
  store.onGone = (entity, rows) => handleGone(entity, rows, {
    stillThere: async (ent, ids) => {
      const http = await service.httpClient();
      const out: number[] = [];
      for (let i = 0; i < ids.length; i += 200) {
        const found = await runJob('delete watch', () => http.query<{ id: number }>(ent, [{ op: 'in', field: 'id', value: ids.slice(i, i + 200) }] as never, { includeFields: ['id'], maxRecords: 500, noCache: true }));
        out.push(...found.map((r) => Number(r.id)));
      }
      return out;
    },
    undelete: (ent, ids) => store.undelete(ent, ids),
    insert: (events) => ledger.insert(events),
  }).catch((err) => logger.warn('delete watch: could not check vanished records (continuing)', err));
  let lastDeleteCheck = 0;
  let lastEditCheck = 0;
  const sync = new ShadowSync(() => service.httpClient(), store, logger, {
    maxCallsPerRun: intEnv(env.MCP_PG_SHADOW_MAX_CALLS_PER_RUN, 100),
    pauseAtPct: intEnv(env.MCP_PG_SHADOW_PAUSE_AT_PCT, 85),
    historyMonths: intEnv(env.MCP_PG_SHADOW_HISTORY_MONTHS, 6),
    refreshDays: intEnv(env.MCP_PG_SHADOW_REFRESH_DAYS, 30),
    usagePct: () => service.recentUsagePct(),
  });
  const reconcileHour = intEnv(env.MCP_PG_SHADOW_RECONCILE_HOUR_UTC, 7);
  const verifyHour = intEnv(env.MCP_PG_SHADOW_VERIFY_HOUR_UTC, 8);
  const verifySample = Math.min(Math.max(intEnv(env.MCP_PG_SHADOW_VERIFY_SAMPLE, 10), 1), 50);
  const intervalMs = Math.max(30, intEnv(env.MCP_PG_SHADOW_INTERVAL_SECONDS, 300)) * 1000;
  let lastVerify: VerifyReport | null = null;
  let last: { at: string; report: RunReport } | null = null;
  let running = false;
  const firstSweep = new Set<string>();

  const underLock = async <T>(fn: () => Promise<T>): Promise<T | null> => {
    const client = await pool.connect();
    try {
      const got = await client.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1) AS ok', [ADVISORY_KEY]);
      if (!got.rows[0]?.ok) return null;
      try { return await fn(); } finally { await client.query('SELECT pg_advisory_unlock($1)', [ADVISORY_KEY]).catch(() => undefined); }
    } finally { client.release(); }
  };

  const runVerify = async (o: { entities?: string[]; sample?: number; repair?: boolean; trigger?: string }, now = new Date()): Promise<VerifyReport> => {
    const http = await service.httpClient();
    const deps: VerifyDeps = {
      query: (entity, filter, q) => http.query<Record<string, unknown>>(entity, filter as never, q),
      count: (entity, filter) => http.count(entity, filter as never),
      sample: (entity, n) => store.sample(entity, n),
      countMatching: (entity, filter) => store.countMatching(entity, filter),
      upsert: (e, rows) => store.upsert(e, rows),
      markDeleted: (entity, ids) => store.markDeleted(entity, ids),
      effective: (e) => sync.effective(e),
      state: (entity) => store.getState(entity),
    };
    const report: VerifyReport = { at: now.toISOString(), trigger: o.trigger ?? 'manual', status: 'ok', calls: 0, sample: o.sample ?? verifySample, entities: [] };
    const pct = await service.recentUsagePct().catch(() => null);
    // The mirror check is optional extra reads: it keeps the old, lower threshold.
    if (pct != null && pct >= Math.min(sync.pauseAtPct, 50)) { report.status = 'skipped'; report.skipped = `Autotask API usage ${pct}% ≥ ${sync.pauseAtPct}% — check skipped`; }
    else {
      const wanted = o.entities?.length ? SHADOW_ENTITIES.filter((e) => o.entities!.some((n) => n.toLowerCase() === e.name.toLowerCase())) : SHADOW_ENTITIES;
      for (const e of wanted) {
        const r = await runJob('shadow verify', () => verifyEntity(e, deps, { sample: report.sample, repair: o.repair !== false, now }));
        report.calls += r.calls;
        report.entities.push(r);
      }
      report.status = overallStatus(report.entities);
    }
    lastVerify = report;
    try { await store.saveVerifyRun(report.trigger, report.status, report); } catch (err) { logger.warn('shadow verify: could not save the result (run migration 0005?)', err); }
    const bad = report.entities.filter((x) => x.differs || x.missing || x.countOk === false || x.error);
    logger[report.status === 'attention' ? 'warn' : 'info'](`shadow verify (${report.trigger}): ${report.skipped ?? `${report.status}, ${report.calls} call(s)${bad.length ? ` — attention: ${bad.map((x) => `${x.entity} ${x.differs} differ / ${x.missing} missing${x.countOk === false ? ` / count Δ${x.countDelta}` : ''}${x.error ? ` / error` : ''}`).join(', ')}` : ''}`}`);
    return report;
  };

  const tick = async (all = false): Promise<RunReport | null> => {
    if (running) return null;
    running = true;
    try {
      return await underLock(async () => {
        const now = new Date();
        const report = await runJob('shadow sync', () => sync.runOnce(now, { all }));
        // Delete watch, every 15 min: the calendar (service calls, To-Dos) checked for deletions, and Autotask's delete logs.
        if (!report.skipped && now.getTime() - lastDeleteCheck >= DELETE_CHECK_MS) {
          lastDeleteCheck = now.getTime();
          const from = new Date(now.getTime() - FAST_WINDOW_DAYS * 86_400_000).toISOString();
          for (const ent of ['ServiceCalls', 'CompanyToDos']) {
            const st = await store.getState(ent);
            if (!st?.backfill_done) continue;
            try { report.entities.push(await runJob('delete watch', () => sync.reconcileWindow(ent, [{ op: 'gte', field: 'startDateTime', value: from }], 20))); }
            catch (err) { logger.warn(`delete watch: ${ent} check failed (continuing)`, err); }
          }
          const http = await service.httpClient();
          await runJob('delete watch', () => pollDeleteLogs({
            db: pool, insert: (events) => ledger.insert(events),
            query: (entity, filter) => http.query<Record<string, unknown>>(entity, filter as never, { maxRecords: 500, noCache: true }),
          })).catch((err) => logger.warn('delete watch: delete logs could not be read (continuing)', err));
        }
        // Edit watch, every 15 min (src/audit/edit-watch.ts): history of the tickets that changed (capped), then alerts.
        if (!report.skipped && now.getTime() - lastEditCheck >= EDIT_CHECK_MS) {
          lastEditCheck = now.getTime();
          const http = await service.httpClient();
          const run = await runJob('edit watch', () => runEditWatch({
            db: pool, timeZone: defaultTimeZone(),
            feed: { ledger, store, http, service },
            usagePct: () => service.recentUsagePct(),
          }));
          if (run.error) logger.warn(`edit watch: ${run.error} (continuing)`);
          else if (!run.skipped) logger.info(`edit watch: ${run.calls} call(s), ${run.ticketsRead} ticket histories read${run.waiting ? `, ${run.waiting} waiting for the next run` : ''}${run.alerted ? `, ${run.alerted} alert(s)` : ''}`);
        }
        // Nightly deletion sweep for the big tables, once per day in the configured hour.
        // It takes longer than the mirror's trusted age (~45 min for ~900 calls), so the normal sync keeps running in
        // between: without that every read went to Autotask for half an hour each night.
        // Tables whose change stamp comes from the tenant's field list wait for no hour the first time: one count call each.
        const swept = (st: { last_reconcile_at: Date | null } | null) => !!st?.last_reconcile_at && now.getTime() - new Date(st.last_reconcile_at).getTime() <= 20 * 3600_000;
        const sweepHour = now.getUTCHours() === reconcileHour;
        if (!report.skipped) {
          let lastSync = Date.now();
          const keepFresh = async () => {
            if (Date.now() - lastSync < intervalMs) return;
            lastSync = Date.now();
            await sync.runOnce(new Date()).catch((err) => logger.warn('shadow sync during the nightly sweep failed (continuing)', err));
          };
          for (const e of SHADOW_ENTITIES) {
            if (e.watermarkField && !sweepHour) continue;
            const st = await store.getState(e.name);
            if (!st?.backfill_done || swept(st)) continue;
            if (e.watermarkField) { report.entities.push(await runJob('shadow sync', () => sync.reconcile(e.name, 600, now, keepFresh))); continue; }
            // Outside the hour only a table never swept, and once per process: a walk too big to finish waits for the night.
            if (!e.watermarkCandidates || (!sweepHour && (st.last_reconcile_at || firstSweep.has(e.name)))) continue;
            firstSweep.add(e.name);
            // One table's failure must not cost the others theirs.
            try {
              const r = await runJob('shadow sync', () => sync.reconcileResolved(e.name, 600, now, keepFresh));
              if (r) { report.entities.push(r); if (r.deleted) logger.info(`shadow: ${r.deleted} ${e.name} row(s) no longer in Autotask, removed from the mirror`); }
            } catch (err) { logger.warn(`shadow: deletion sweep of ${e.name} failed (continuing)`, err); }
          }
        }
        last = { at: now.toISOString(), report };
        if (!report.skipped && now.getUTCHours() === verifyHour && (!lastVerify || now.getTime() - Date.parse(lastVerify.at) > 20 * 3600_000)) {
          await runVerify({ trigger: 'nightly' }, now).catch((err) => logger.warn('shadow verify failed (continuing)', err));
        }
        logger.info(`shadow sync: ${report.skipped ?? `${report.calls} Autotask call(s); ${report.entities.filter((x) => x.rows).map((x) => `${x.entity} ${x.mode} ${x.rows}`).join(', ') || 'no changes'}`}`);
        return report;
      });
    } catch (err) {
      logger.error('shadow sync run failed (continuing)', err);
      return null;
    } finally { running = false; }
  };

  setWriteListener((method, path, body, response) => {
    if (method === 'GET') return;
    const w = writtenRow(path, body, response);
    if (w) sync.markDirty(w.entity, w.id);
  });

  const first = setTimeout(() => { if (runtime?.syncEnabled !== false) void tick(); }, 15_000);
  const timer = setInterval(() => { if (runtime?.syncEnabled !== false) void tick(); }, intervalMs);
  first.unref?.(); timer.unref?.();

  runtime = {
    store, ledger, sync,
    serveReads: String(env.MCP_PG_SHADOW_SERVE_READS).toLowerCase() === 'true',
    maxAgeSeconds: intEnv(env.MCP_PG_SHADOW_MAX_AGE_SECONDS, 900),
    syncEnabled: true,
    runNow: () => tick(true),
    verify: (o = {}) => underLock(() => runVerify(o)),
    lastVerify: () => lastVerify,
    lastRun: () => last,
    stop: () => { clearTimeout(first); clearInterval(timer); setWriteListener(null); setReadInterceptor(null); runtime = null; },
  };
  // Every Autotask query / by-id read of THIS tenant asks the shadow first.
  const tenant = (env.AUTOTASK_USERNAME ?? '').toLowerCase();
  setReadInterceptor({
    query: async (t, entity, filter, limit, miss) => {
      if (t !== tenant) { miss?.('other_tenant'); return null; }
      return (await shadowRead(entity, filter as ShadowFilter[], limit, miss))?.rows ?? null;
    },
    get: async (t, entity, id, miss) => {
      if (t !== tenant) { miss?.('other_tenant'); return undefined; }
      return shadowGet(entity, id, miss);
    },
  });
  logger.info(`Postgres shadow enabled: sync every ${intervalMs / 1000}s, ≤${intEnv(env.MCP_PG_SHADOW_MAX_CALLS_PER_RUN, 100)} calls/run, pause at ${intEnv(env.MCP_PG_SHADOW_PAUSE_AT_PCT, 85)}% usage, serve reads: ${runtime.serveReads}`);
  return runtime;
}

const freshCache = new Map<string, { at: number; f: Freshness }>();
const fieldCache = new Map<string, { at: number; names: Set<string>; udfLoaded?: boolean }>();

/** Every field a filter names (walking and/or groups); a UDF filter is "udf:<name>". */
function filterFields(filters: ShadowFilter[], out: string[] = []): string[] {
  for (const f of filters as Array<ShadowFilter & { items?: ShadowFilter[]; udf?: boolean }>) {
    if (f.items) filterFields(f.items, out);
    else if (f.udf) out.push(`udf:${String(f.field)}`);
    else if (f.field != null) out.push(String(f.field));
  }
  return out;
}

/**
 * Autotask matches field names case-insensitively; the jsonb mirror doesn't.
 * Serve only when every filtered field is a real key of the mirrored rows,
 * spelled exactly so — otherwise a "companyId" filter would silently match
 * nothing. Unknown → go live.
 */
async function fieldsKnown(rt: ShadowRuntime, name: string, filters: ShadowFilter[]): Promise<boolean> {
  const want = filterFields(filters);
  if (!want.length) return true;
  let c = fieldCache.get(name);
  if (!c || Date.now() - c.at > 600_000) { c = { at: Date.now(), names: new Set(await rt.store.fieldNames(name)) }; fieldCache.set(name, c); }
  // UDF filters (migration 0016): served when the mirror holds that UDF with values; an unknown name goes live.
  if (!c.udfLoaded && want.some((w) => w.startsWith('udf:'))) {
    for (const n of await rt.store.udfNames(name).catch(() => [] as string[])) c.names.add(`udf:${n}`);
    c.udfLoaded = true;
  }
  return c.names.size > 0 && want.every((f) => c!.names.has(f));
}
/**
 * How old a copy may be and still answer reads. An entity re-copied on a schedule (full or
 * window refresh, e.g. Resources every 60 min) is trusted for its whole interval plus 5 min:
 * with only the global limit (900 s) it went live for ~45 min of every hour — Resources made
 * hundreds of live reads although mirrored. Incremental entities keep the global limit. An entity whose change
 * stamp is looked up at runtime (watermarkCandidates) counts as full refresh once the sync found none on this tenant
 * (CompanyLocations: without it, the 6-hour copy was "stale" after 15 minutes).
 */
export function maxAgeFor(rt: Pick<ShadowRuntime, 'maxAgeSeconds'> & { sync?: Pick<ShadowSync, 'isFullRefresh'> }, name: string): number {
  const def = shadowEntity(name);
  const full = !!def && !def.watermarkField && (!def.watermarkCandidates || rt.sync?.isFullRefresh?.(name) === true);
  const every = def ? (def.refreshEveryMinutes ?? (full ? def.fullEveryMinutes : undefined)) : undefined;
  const longest = Math.max(every ?? 0, slowPollMinutes(def));
  return longest ? Math.max(rt.maxAgeSeconds, longest * 60 + 300) : rt.maxAgeSeconds;
}

/** After an MCP write to an entity, its searches read live this long (until the next sync re-reads the row). */
const WRITE_BYPASS_MS = 90_000;

/**
 * One row by id from the shadow, or undefined to go live: serving reads on,
 * mirrored, fresh, the row present (a windowed mirror may not hold old rows)
 * and not written by the MCP since the last sync.
 */
export async function shadowGet(entity: string, id: number, miss?: (reason: LiveReason) => void): Promise<unknown | undefined> {
  if (!runtime?.serveReads) { miss?.('mirror_off'); return undefined; }
  const r = await mirrorGet(entity, id);
  if (r.ok && r.row != null) return r.row;
  miss?.(r.ok ? 'not_in_mirror' : r.reason);
  return undefined;
}

/**
 * Answer a search from the shadow, or null to go live. Only when serving reads
 * is on, the entity is mirrored, backfilled, and fresh enough, and every
 * filter translates to SQL. Rows come back in ascending id order, like Autotask.
 */
export async function shadowRead<T>(entity: string, filters: ShadowFilter[], limit: number, miss?: (reason: LiveReason) => void): Promise<{ rows: T[]; ageSeconds: number } | null> {
  if (!runtime?.serveReads) { miss?.('mirror_off'); return null; }
  const r = await mirrorQuery<T>(entity, filters, limit);
  if (r.ok) return { rows: r.rows, ageSeconds: r.ageSeconds };
  miss?.(r.reason);
  return null;
}

/** Why the mirror could not answer a read (the integration API reports it; MCP reads go live and it is counted, direct-calls.ts). */
export type MirrorMiss = 'mirror_off' | 'not_mirrored' | 'not_ready' | 'stale' | 'recently_written' | 'outside_window' | 'unknown_field' | 'error';
export type MirrorQueryResult<T> = { ok: true; rows: T[]; ageSeconds: number } | { ok: false; reason: MirrorMiss };
export type MirrorGetResult = { ok: true; row: unknown | null; ageSeconds: number } | { ok: false; reason: MirrorMiss };

async function freshness(rt: ShadowRuntime, name: string): Promise<{ f: Freshness; age: number } | MirrorMiss> {
  let c = freshCache.get(name);
  if (!c || Date.now() - c.at > 15_000) { c = { at: Date.now(), f: await rt.store.freshness(name) }; freshCache.set(name, c); }
  const f = c.f;
  if (!f.ready || f.ageSeconds == null) return 'not_ready';
  const age = f.ageSeconds + Math.round((Date.now() - c.at) / 1000);
  return age > maxAgeFor(rt, name) ? 'stale' : { f, age };
}

/**
 * How many records a filter names by a unique key (id, or a ticket's number), or null when it isn't such a lookup.
 * Each key matches at most one record, so when the mirror returns that many the answer is complete, however old the
 * records are. Before this every lookup by ticket number went live: the mirror holds six months of tickets, and a
 * number says nothing about the date.
 */
export function uniqueLookup(entity: string, filters: ShadowFilter[]): number | null {
  for (const f of filters) {
    if ((f as { udf?: boolean }).udf) continue;
    const key = f.field === 'id' || (entity === 'Tickets' && f.field === 'ticketNumber');
    if (!key) continue;
    if (f.op === 'eq' && f.value != null && f.value !== '') return 1;
    if (f.op === 'in' && Array.isArray(f.value) && f.value.length) return new Set(f.value.map(String)).size;
  }
  return null;
}

/**
 * A search answered from the mirror whether or not the MCP's own reads use it (`serveReads`): the integration
 * API (src/integrations) is a mirror client by design. Same rules otherwise — mirrored, backfilled, fresh, inside
 * the history window, every filter field known, nothing just written by the MCP.
 */
export async function mirrorQuery<T>(entity: string, filters: ShadowFilter[], limit: number): Promise<MirrorQueryResult<T>> {
  const rt = runtime;
  if (!rt) return { ok: false, reason: 'mirror_off' };
  const def = shadowEntity(entity);
  if (!def) return { ok: false, reason: 'not_mirrored' };
  try {
    // Reasons a LIST can't be trusted: the MCP just wrote this entity (a created / edited row isn't mirrored yet), or
    // the filter reaches past the mirrored history. A lookup of named records still can: see uniqueLookup.
    const wanted = uniqueLookup(def.name, filters);
    let doubt: MirrorMiss | null = rt.sync?.writtenWithin(def.name, WRITE_BYPASS_MS) ? 'recently_written' : null;
    if (doubt && !wanted) return { ok: false, reason: doubt };
    const fr = await freshness(rt, def.name);
    if (typeof fr === 'string') return { ok: false, reason: fr };
    // A windowed mirror only holds recent history: serve only queries whose
    // filters stay inside it (e.g. open tickets, dateWorked ≥ window start).
    if (fr.f.windowFrom && def.windowCovers && !def.windowCovers(filters, fr.f.windowFrom)) doubt ??= 'outside_window';
    if (doubt && !wanted) return { ok: false, reason: doubt };
    if (!(await fieldsKnown(rt, def.name, filters))) return { ok: false, reason: 'unknown_field' };
    const r = await rt.store.query(def.name, filters, { limit, order: 'id_asc', count: false });
    // Every named record found and none waiting for a re-read: nothing outside the mirror could add to the answer.
    // One missing (older than the mirrored history, or brand new) → live.
    if (doubt && (r.rows.length !== wanted || r.rows.some((x) => rt.sync?.isDirty(def.name, Number(x.id))))) return { ok: false, reason: doubt };
    noteShadowRead(def.name);
    return { ok: true, rows: r.rows as T[], ageSeconds: fr.age };
  } catch {
    return { ok: false, reason: 'error' }; // unsupported filter, PG hiccup — the live API answers instead
  }
}

/**
 * One row by id from the mirror (row null = not in the mirror). A row the MCP wrote since the last sync is a miss.
 */
export async function mirrorGet(entity: string, id: number): Promise<MirrorGetResult> {
  const rt = runtime;
  if (!rt) return { ok: false, reason: 'mirror_off' };
  const def = shadowEntity(entity);
  if (!def) return { ok: false, reason: 'not_mirrored' };
  if (!Number.isFinite(id)) return { ok: false, reason: 'error' };
  try {
    if (rt.sync?.isDirty(def.name, id)) return { ok: false, reason: 'recently_written' };
    const fr = await freshness(rt, def.name);
    if (typeof fr === 'string') return { ok: false, reason: fr };
    const r = await rt.store.query(def.name, [{ op: 'eq', field: 'id', value: id }], { limit: 1, count: false });
    if (r.rows[0]) noteShadowRead(def.name);
    return { ok: true, row: r.rows[0] ?? null, ageSeconds: fr.age };
  } catch {
    return { ok: false, reason: 'error' };
  }
}

/** Test hook. */
export function _setShadowRuntime(rt: ShadowRuntime | null): void { runtime = rt; freshCache.clear(); fieldCache.clear(); }
