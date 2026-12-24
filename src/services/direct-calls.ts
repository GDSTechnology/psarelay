// Why a request went straight to Autotask, and for whom (console → Requests; kept in Postgres by
// db/direct-call-store.ts, migration 0037). Two routes:
//   raw   autotask_raw_request: a client did it the hard way. One count per call, however it was answered.
//   tool  a read by a normal tool (or an integration key) that the mirror could not answer. One count per Autotask call.
// Records names only — request shape, reason, field names, tool, application, person. Never a filter value, a body
// value or an answer.

import { AsyncLocalStorage } from 'node:async_hooks';

export type LiveReason =
  // The mirror was asked and could not answer (db/shadow-runtime.ts: MirrorMiss) …
  | 'mirror_off' | 'not_mirrored' | 'not_ready' | 'stale' | 'recently_written' | 'outside_window' | 'unknown_field' | 'error'
  | 'not_in_mirror' | 'other_tenant'
  // … or was not asked at all.
  | 'fresh_requested' | 'too_large' | 'as_person' | 'child_records' | 'count' | 'metadata' | 'system' | 'not_asked'
  // raw_request only: a change, a request PSArelay refused, or one the mirror / cache answered after all.
  | 'write' | 'not_sent' | 'answered_locally';

export interface LiveWhy { reason: LiveReason; fields: string }

const why = new AsyncLocalStorage<LiveWhy>();
/** Run the Autotask calls of one read with the reason they are needed. */
export function withLiveReason<T>(w: LiveWhy, fn: () => Promise<T>): Promise<T> { return why.run(w, fn); }

/** The reason in scope, or what the path itself says about a read the mirror is never asked for. */
export function liveWhyFor(cleanedPath: string): LiveWhy {
  const seg = cleanedPath.split('/').filter(Boolean);
  if (/^(ThresholdInformation|ZoneInformation|Version)$/i.test(seg[0] ?? '')) return { reason: 'system', fields: '' };
  if (seg.some((s) => /^entityInformation$/i.test(s))) return { reason: 'metadata', fields: '' };
  if (/\/query\/count$/i.test(cleanedPath)) return { reason: 'count', fields: '' };
  if (/^\d+$/.test(seg[1] ?? '') && seg[2]) return { reason: 'child_records', fields: '' };
  return why.getStore() ?? { reason: 'not_asked', fields: '' };
}

const MAX_FIELDS = 12;
const FIELD = /^[A-Za-z][A-Za-z0-9_]{0,59}$/;
/** Names only, as Autotask spells fields; anything else a client sends as a "field" is dropped. */
function joinNames(names: Iterable<string>): string {
  const all = [...new Set(names)].sort();
  return all.slice(0, MAX_FIELDS).join(',') + (all.length > MAX_FIELDS ? ',…' : '');
}

/** Field names a filter uses (walking and / or groups); a user-defined field is "udf:<name>". */
export function filterFieldNames(filter: unknown): string {
  const out: string[] = [];
  const walk = (list: unknown, depth: number): void => {
    if (!Array.isArray(list) || depth > 5) return;
    for (const f of list as Array<{ field?: unknown; items?: unknown; udf?: unknown } | null>) {
      if (!f || typeof f !== 'object') continue;
      if (f.items) walk(f.items, depth + 1);
      else if (typeof f.field === 'string') {
        if (f.udf) { const n = f.field.replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 60); if (n) out.push(`udf:${n}`); }
        else if (FIELD.test(f.field)) out.push(f.field);
      }
    }
  };
  walk(filter, 0);
  return joinNames(out);
}

/** Field names a raw request uses: its filter's for a query, the body's own keys for a change. */
export function requestFieldNames(body: unknown): string {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return '';
  const b = body as Record<string, unknown>;
  return Array.isArray(b.filter) ? filterFieldNames(b.filter) : joinNames(Object.keys(b).filter((k) => FIELD.test(k)));
}

// ── hourly counts, waiting to be added to Postgres ──────────────────────────
export interface DirectCall {
  route: 'raw' | 'tool';
  /** Request shape, ids generalised: "POST /Tickets/query". */
  target: string;
  reason: LiveReason;
  fields: string;
  tool: string;
  app: string;
  /** As in services/usage.ts: r:<resource id> | e:<email> | t:<Teams id> | ''. */
  person: string;
  /** raw only: the tool that had just failed for the same caller. */
  afterTool: string;
  calls: number;
  errors: number;
  lastError: string;
}
export interface DirectCallRow extends DirectCall { hour: number; lastAt: number }

/** Bounded: a client that keeps changing what it sends can't fill memory or the table. */
const MAX_PENDING = 5000;
let pending = new Map<string, DirectCallRow>();
let enabled = false;
/** On only while something writes the counts down (db/direct-call-store.ts). */
export function setDirectCallRecording(on: boolean): void { enabled = on; if (!on) pending = new Map(); }

const keyOf = (r: DirectCallRow) => JSON.stringify([r.hour, r.route, r.target, r.reason, r.fields, r.tool, r.app, r.person, r.afterTool]);
const clip = (s: string, n: number) => s.slice(0, n);

function add(r: DirectCallRow): void {
  let row = r;
  if (!pending.has(keyOf(row)) && pending.size >= MAX_PENDING) row = { ...r, target: 'Other (too many kinds)', fields: '', app: '', person: '', afterTool: '', lastError: '' };
  const k = keyOf(row), p = pending.get(k);
  if (!p) { pending.set(k, { ...row }); return; }
  p.calls += r.calls; p.errors += r.errors;
  if (r.lastAt >= p.lastAt) { p.lastAt = r.lastAt; p.lastError = row.lastError || p.lastError; }
}

export function recordDirectCall(c: DirectCall, now = Date.now()): void {
  if (!enabled) return;
  add({ ...c, target: clip(c.target, 160), fields: clip(c.fields, 400), tool: clip(c.tool, 100), app: clip(c.app, 100), person: clip(c.person, 210), afterTool: clip(c.afterTool, 100), lastError: clip(c.lastError, 300), hour: Math.floor(now / 3_600_000) * 3_600_000, lastAt: now });
}
/** Take the waiting counts; give them back with returnDirectCalls if they could not be saved. */
export function takeDirectCalls(): DirectCallRow[] { const out = [...pending.values()]; pending = new Map(); return out; }
export function returnDirectCalls(rows: DirectCallRow[]): void { if (enabled) for (const r of rows) add(r); }
