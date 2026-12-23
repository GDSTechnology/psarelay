// /api/v1 — the integration API other systems (time / CRM modules) call instead of Autotask, so all of a tenant's
// Autotask traffic goes through one place that knows the limits. Reads are answered from the Postgres mirror; a read
// the mirror can't answer goes to Autotask only when the key allows it, inside its hourly live cap, and never while
// the tenant is under backpressure "stop". Writes (per key, migration 0025) go to Autotask through PSArelay's own
// connection — its per-endpoint thread gate and 429 cooldown — and are refused under "stop". Requests and responses
// use Autotask's REST shapes, so an Autotask client only changes its base URL and key:
//
//   GET    /api/v1                              what this key may read / write, and how fresh each entity's copy is
//   POST   /api/v1/{Entity}/query               { filter, MaxRecords?, IncludeFields? } → { items, pageDetails, hasMore }
//   GET    /api/v1/{Entity}/{id}                → { item }  (item null when the record is not there)
//   GET    /api/v1/{Entity}/entityInformation/fields   Autotask's field list, picklist values and labels included
//
// Picklist labels: a query with "PicklistLabels": true (or GET …/{id}?picklistLabels=true) adds to each row
// picklistLabels: { field: label } for its picklist fields (Companies.companyType 1 → "Customer"), so a CRM shows
// the tenant's own labels without keeping its own copy of every picklist.
//   POST   /api/v1/{Entity}                     create → Autotask's answer ({ itemId })
//   PATCH  /api/v1/{Entity}                     update { id, …only the fields to change } → { itemId }
//   DELETE /api/v1/{Entity}/{id}                delete (only when the key allows deletes)
//   POST | PATCH  /api/v1/{Parent}/{id}/{Child}      Autotask's child URLs (/Tickets/{id}/Notes …); DELETE …/{Child}/{id}
//   POST   /api/v1/alerts                       { event, key?, detail?, fields?, url? } → the alert channels (keys that may
//                                               post alerts; fixed events only, services/integration-alerts.ts). No Autotask call.
//
// PUT is refused: in Autotask it replaces the whole record and blanks every field left out. A write may carry an
// Idempotency-Key header: a repeat with the same key replays the first answer instead of writing again.
//
// Every answer carries X-PSArelay-Source (mirror | live) and, from the mirror, X-PSArelay-Age (seconds). Rows come
// in ascending id order; page with { op: "gt", field: "id", value: <last id> } while hasMore is true.

import type { IncomingMessage, ServerResponse } from 'node:http';
import { bearerToken } from '../security/tokens.js';
import { isExternalRequest } from '../security/http.js';
import { shadowEntity } from '../db/shadow-entities.js';
import type { MirrorGetResult, MirrorQueryResult } from '../db/shadow-runtime.js';
import type { ShadowFilter } from '../db/shadow-sql.js';
import { runJob } from '../services/call-log.js';
import type { Freshness } from '../db/shadow-store.js';
import { WAIT_REASONS, WRITE_CHILD, writableEntity, type ApiKeyAuth, type ApiKeyStore, type Refusal } from './api-keys.js';
import type { Logger } from '../utils/logger.js';
import { postIntegrationAlert } from '../services/integration-alerts.js';

export const API_BASE = '/api/v1';
const MAX_PAGE = 500;
const BODY_LIMIT = 64 * 1024;
const OPS = new Set(['eq', 'noteq', 'gt', 'gte', 'lt', 'lte', 'beginsWith', 'endsWith', 'contains', 'exist', 'notExist', 'in', 'notIn', 'and', 'or']);
const FIELD = /^[A-Za-z][A-Za-z0-9_]{0,99}$/;

export interface LiveClient {
  rawRequest<T = unknown>(method: string, path: string, body?: unknown): Promise<T>;
  get<T>(entity: string, id: number): Promise<T | null>;
  write<T = unknown>(method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T>;
  /** GET /{Entity}/entityInformation/fields (cached by the HTTP layer, 1 h by default). */
  fieldInfo?(entity: string): Promise<{ fields: Array<Record<string, unknown>> }>;
}
export interface ReadApiDeps {
  keys: Pick<ApiKeyStore, 'verify' | 'current' | 'record' | 'claimWrite' | 'finishWrite'> | null;
  mirror: {
    query(entity: string, filters: ShadowFilter[], limit: number): Promise<MirrorQueryResult<Record<string, unknown>>>;
    get(entity: string, id: number): Promise<MirrorGetResult>;
    freshness(entity: string): Promise<Freshness | null>;
  };
  live: () => Promise<LiveClient>;
  /** The tenant's backpressure verdict (services/backpressure). */
  pressure: () => { level: 'ok' | 'slow' | 'stop'; retryAfterSeconds: number | null };
  /** Why writes are off right now (the console's read-only switch, a read-only plan), or null. */
  writeLock?: () => string | null;
  logger?: Logger;
}

class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly extra: Record<string, unknown> = {}, readonly headers: Record<string, string> = {}) { super(message); }
}

const MISS_TEXT: Record<string, string> = {
  mirror_off: 'the mirror is not running', not_mirrored: 'this entity is not mirrored', not_ready: 'the mirror has not finished its first copy',
  stale: 'the mirror copy is older than its freshness limit', recently_written: 'PSArelay just changed this record; the mirror re-reads it on the next sync',
  outside_window: 'the filter reaches further back than the mirrored history', unknown_field: 'a filter field is not in the mirror',
  error: 'the mirror could not run this filter', not_in_mirror: 'the record is not in the mirror', live_cap: "this key's hourly live-call cap is used up", live_off: 'this key is mirror-only',
  pressure: 'Autotask is under load (backpressure: stop)',
};

/** Validate an Autotask filter: known ops, safe field names, bounded size and depth. */
export function validateFilter(f: unknown): ShadowFilter[] {
  if (f == null) return [];
  if (!Array.isArray(f)) throw new ApiError(400, '"filter" must be an array of Autotask filter objects.');
  let count = 0;
  const walk = (items: unknown[], depth: number): ShadowFilter[] => items.map((x) => {
    if (++count > 100) throw new ApiError(400, 'A filter may have at most 100 conditions.');
    if (depth > 4) throw new ApiError(400, 'Filters nest at most 4 levels deep.');
    if (!x || typeof x !== 'object' || Array.isArray(x)) throw new ApiError(400, 'Each filter is an object { op, field, value }.');
    const o = x as Record<string, unknown>;
    const op = String(o.op ?? '');
    if (!OPS.has(op)) throw new ApiError(400, `Unknown filter op "${op}".`);
    if (op === 'and' || op === 'or') {
      if (!Array.isArray(o.items) || !o.items.length) throw new ApiError(400, `"${op}" needs a non-empty "items" array.`);
      return { op, items: walk(o.items, depth + 1) };
    }
    if (typeof o.field !== 'string' || !FIELD.test(o.field)) throw new ApiError(400, 'Each condition needs a "field" (letters, digits, underscore).');
    const out: ShadowFilter = { op, field: o.field };
    if (o.value !== undefined) {
      const v = o.value;
      const scalar = (y: unknown) => y === null || ['string', 'number', 'boolean'].includes(typeof y);
      if (!(scalar(v) || (Array.isArray(v) && v.length <= 500 && v.every(scalar)))) throw new ApiError(400, `Filter value for "${o.field}" must be a string, number, boolean or a list of them.`);
      out.value = v;
    }
    if (o.udf === true) out.udf = true;
    return out;
  });
  return walk(f, 0);
}

function includeFields(v: unknown): string[] | undefined {
  if (v == null) return undefined;
  if (!Array.isArray(v) || v.length > 200 || !v.every((x) => typeof x === 'string' && FIELD.test(x))) throw new ApiError(400, '"IncludeFields" must be a list of field names.');
  return v.length ? (v as string[]) : undefined;
}
const project = (rows: Array<Record<string, unknown>>, fields?: string[]) => {
  if (!fields) return rows;
  const keep = new Set([...fields, 'id']);
  return rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => keep.has(k))));
};

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > BODY_LIMIT) throw new ApiError(413, `The request body is limited to ${BODY_LIMIT / 1024} KB.`);
    chunks.push(c as Buffer);
  }
  if (!size) return {};
  try {
    const b = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Error();
    return b as Record<string, unknown>;
  } catch { throw new ApiError(400, 'The body must be a JSON object.'); }
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(JSON.stringify(body));
}
const secondsToNextHour = () => 3600 - Math.floor((Date.now() % 3_600_000) / 1000);

/** Why a request was refused, for the usage counts. */
export function refusalReason(err: unknown): Refusal {
  if (!(err instanceof ApiError)) return 'internal';
  const live = err.extra.live;
  if (live === 'live_cap' || live === 'pressure') return live;
  if (live === 'live_off') return 'mirror_only';
  if (err.headers['X-PSArelay-Source'] === 'live') return err.status === 503 ? 'autotask_busy' : 'autotask_error';
  if (err.status === 429) return err.extra.cap === 'writes' ? 'write_cap' : 'hourly_cap';
  if (err.status === 401 || err.status === 403) return 'not_allowed';
  return err.status >= 500 ? 'unavailable' : 'bad_request';
}
/** The entity a path names, when it is one PSArelay knows (never free text: it becomes a counter's key). */
function entityOf(pathname: string): string {
  const name = /^\/api\/v1\/([A-Za-z]{1,60})(?:\/|$)/.exec(pathname)?.[1];
  return name ? shadowEntity(name)?.name ?? writableEntity(name) ?? '' : '';
}
/** A refusal the caller or Autotask caused, in the log once an hour per key, reason and entity (caps are only counted). */
function noteRefusal(key: ApiKeyAuth, reason: Refusal, entity: string, err: unknown, deps: ReadApiDeps): void {
  if (WAIT_REASONS.has(reason) || reason === 'internal') return;
  const line = `refused|${key.id}|${reason}|${entity}`, now = Date.now();
  if (now - (missesLogged.get(line) ?? 0) < 3_600_000) return;
  missesLogged.set(line, now);
  deps.logger?.warn(`Integration API: key "${key.name}" ${entity} refused (${reason}): ${(err as Error).message.slice(0, 300)}`);
}

export async function handleReadApi(req: IncomingMessage, res: ServerResponse, url: URL, deps: ReadApiDeps): Promise<void> {
  let key: ApiKeyAuth | null = null;
  try {
    if (!deps.keys) throw new ApiError(503, 'The integration API needs the Postgres layer (MCP_PG_ENABLED).');
    const presented = bearerToken(req.headers.authorization);
    key = presented ? await deps.keys.verify(presented) : null;
    if (!key) throw new ApiError(401, 'Send a valid API key: Authorization: Bearer psk_… (Admin console → Integrations).', {}, { 'WWW-Authenticate': 'Bearer realm="psarelay-api"' });
    if (!key.allowExternal && isExternalRequest(req)) throw new ApiError(403, 'This key is limited to the private network. Allow outside use on the Integrations page if that is intended.');
    if (deps.keys.current(key.id).total >= key.hourlyLimit) {
      const wait = secondsToNextHour();
      throw new ApiError(429, `This key's hourly cap (${key.hourlyLimit} requests) is used up.`, { retryAfterSeconds: wait }, { 'Retry-After': String(wait) });
    }

    // Named in the call log and the per-caller counts (it used to show up as "other background").
    const who = key;
    return await runJob(`integration: ${who.name}`, () => route(req, res, url, who, deps));
  } catch (err) {
    if (key) {
      const reason = refusalReason(err), entity = entityOf(url.pathname);
      deps.keys?.record(key.id, 'refused', { reason, entity });
      noteRefusal(key, reason, entity, err, deps);
    }
    if (err instanceof ApiError) return send(res, err.status, { error: err.message, ...err.extra }, err.headers);
    deps.logger?.error('Integration API request failed', err);
    return send(res, 500, { error: 'Internal error.' });
  }
}

async function route(req: IncomingMessage, res: ServerResponse, url: URL, key: ApiKeyAuth, deps: ReadApiDeps): Promise<void> {
  const path = url.pathname.replace(/\/+$/, '');
  const method = req.method ?? 'GET';
  if (path === API_BASE && method === 'GET') return await info(res, key, deps);
  if (path.toLowerCase() === `${API_BASE}/alerts`) return await alert(req, res, key, method, deps);
  if (method === 'PUT') throw new ApiError(405, 'PUT is not accepted: in Autotask it replaces the whole record and blanks every field left out. Use PATCH with the id and only the fields to change.', {}, { Allow: 'GET, POST, PATCH, DELETE' });
  const fi = /^\/api\/v1\/([A-Za-z]+)\/entityInformation\/fields$/i.exec(path);
  if (fi) {
    if (method !== 'GET') throw new ApiError(405, 'Field information is read with GET.', {}, { Allow: 'GET' });
    const def = shadowEntity(fi[1]!);
    const name = def?.name ?? writableEntity(fi[1]!) ?? null;
    if (!name || !(key.entities.includes(name) || key.writeEntities.includes(name))) throw new ApiError(403, `This key may not read "${fi[1]}". It may read: ${key.entities.join(', ')}.`);
    return await fieldsInfo(res, key, name, deps);
  }
  const q = /^\/api\/v1\/([A-Za-z]+)\/query$/.exec(path);
  const g = /^\/api\/v1\/([A-Za-z]+)\/(\d{1,15})$/.exec(path);
  if (q && method !== 'POST') throw new ApiError(405, 'Queries are POST, with an Autotask filter body.', {}, { Allow: 'POST' });
  if (!q && !(g && method === 'GET')) {
    const w = writeRoute(path, method);
    if (w) return await write(req, res, key, w, deps);
    if (g) throw new ApiError(405, `A record is read with GET, and deleted with DELETE. To change it, PATCH ${API_BASE}/{Entity} with { id, …fields }.`, {}, { Allow: 'GET, DELETE' });
    throw new ApiError(404, `Not found. Endpoints: GET ${API_BASE}, POST ${API_BASE}/{Entity}/query, GET ${API_BASE}/{Entity}/{id}, POST / PATCH ${API_BASE}/{Entity}, DELETE ${API_BASE}/{Entity}/{id}, and Autotask's child URLs (${API_BASE}/Tickets/{id}/Notes …).`);
  }
  const def = shadowEntity((q ?? g)![1]!);
  if (!def || !key.entities.includes(def.name)) throw new ApiError(403, `This key may not read "${(q ?? g)![1]}". It may read: ${key.entities.join(', ')}.`);
  return q ? await query(req, res, key, def.name, deps) : await getOne(res, key, def.name, Number(g![2]), deps, /^(1|true|yes)$/i.test(url.searchParams.get('picklistLabels') ?? ''));
}

async function info(res: ServerResponse, key: ApiKeyAuth, deps: ReadApiDeps): Promise<void> {
  const entities = await Promise.all(key.entities.map(async (name) => {
    const f = await deps.mirror.freshness(name).catch(() => null);
    return { name, ready: !!f?.ready, ageSeconds: f?.ageSeconds ?? null, rows: f?.rows ?? null, historyFrom: f?.windowFrom ?? null };
  }));
  deps.keys!.record(key.id, 'mirror');
  send(res, 200, {
    key: { name: key.name, allowLive: key.allowLive, hourlyLimit: key.hourlyLimit, liveHourlyLimit: key.liveHourlyLimit,
      write: { entities: key.writeEntities, allowDelete: key.allowDelete, hourlyLimit: key.writeHourlyLimit }, alerts: key.allowAlerts, usedThisHour: deps.keys!.current(key.id) },
    entities,
  });
}

/** POST /api/v1/alerts: an alert for the alert channels, from a key that may post them. Never calls Autotask. */
async function alert(req: IncomingMessage, res: ServerResponse, key: ApiKeyAuth, method: string, deps: ReadApiDeps): Promise<void> {
  if (method !== 'POST') throw new ApiError(405, 'Alerts are sent with POST.', {}, { Allow: 'POST' });
  if (!key.allowAlerts) throw new ApiError(403, 'This key may not post alerts. Tick "May post alerts" for it on the Integrations page (admin console).');
  const body = await readBody(req);
  const r = postIntegrationAlert(key.name, body);
  if (!r.ok) throw new ApiError(400, r.message, { field: r.field, allowed: r.allowed });
  deps.keys!.record(key.id, 'mirror'); // answered by PSArelay itself: counts toward the key's requests, not live calls or writes
  deps.logger?.info(`Integration API alert: key "${key.name}" ${r.event}`);
  send(res, 202, { data: { status: r.status, event: r.event, type: r.type }, message: r.message });
}

/** Say in the log which filter the mirror couldn't answer (fields and operators, never values), once an hour per shape. */
const missesLogged = new Map<string, number>();
export function filterShape(filter: ShadowFilter[]): string {
  return filter.map((f) => (f.items ? `${f.op}(${filterShape(f.items)})` : `${f.field} ${f.op}`)).join(', ');
}
function noteMiss(key: ApiKeyAuth, entity: string, reason: string, filter: ShadowFilter[], deps: ReadApiDeps): void {
  const line = `key "${key.name}" ${entity} (${reason}): ${filterShape(filter).slice(0, 300) || 'no filter'}`;
  const now = Date.now();
  if (now - (missesLogged.get(line) ?? 0) < 3_600_000) return;
  if (missesLogged.size >= 1000) missesLogged.clear();
  missesLogged.set(line, now);
  deps.logger?.info(`Integration API: the mirror can't answer ${line}`);
}

/** Whether a mirror miss may go to Autotask; throws the 503 the caller gets when it may not. */
function mayGoLive(key: ApiKeyAuth, miss: string, deps: ReadApiDeps): void {
  const refuse = (why: string, wait: number) => {
    throw new ApiError(503, `The mirror can't answer this (${MISS_TEXT[miss] ?? miss}) and it was not sent to Autotask: ${MISS_TEXT[why]}.`, { reason: miss, live: why, retryAfterSeconds: wait }, { 'Retry-After': String(wait), 'X-PSArelay-Mirror-Miss': miss });
  };
  if (!key.allowLive) refuse('live_off', 60);
  if (deps.keys!.current(key.id).live >= key.liveHourlyLimit) refuse('live_cap', secondsToNextHour());
  const p = deps.pressure();
  if (p.level === 'stop') refuse('pressure', p.retryAfterSeconds ?? 60);
}

async function liveCall<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new ApiError(/429|rate.?limit|cooldown/i.test(msg) ? 503 : 502, `Autotask answered with an error: ${msg.slice(0, 300)}`, {}, { 'X-PSArelay-Source': 'live' });
  }
}

async function query(req: IncomingMessage, res: ServerResponse, key: ApiKeyAuth, entity: string, deps: ReadApiDeps): Promise<void> {
  const b = await readBody(req);
  const filter = validateFilter(b.filter);
  const fields = includeFields(b.IncludeFields ?? b.includeFields);
  const raw = b.MaxRecords ?? b.maxRecords;
  const limit = raw == null ? MAX_PAGE : Number(raw);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE) throw new ApiError(400, `MaxRecords is 1–${MAX_PAGE}.`);
  const labels = (b.PicklistLabels ?? b.picklistLabels) === true;

  const m = await deps.mirror.query(entity, filter, limit + 1);
  if (m.ok) {
    const hasMore = m.rows.length > limit;
    const items = project(m.rows.slice(0, limit), fields);
    deps.keys!.record(key.id, 'mirror');
    const lh = labels ? await withLabels(entity, items, deps) : {};
    return send(res, 200, { items, pageDetails: { count: items.length, requestCount: limit, prevPageUrl: null, nextPageUrl: null }, hasMore },
      { 'X-PSArelay-Source': 'mirror', 'X-PSArelay-Age': String(m.ageSeconds), ...lh });
  }
  noteMiss(key, entity, m.reason, filter, deps);
  mayGoLive(key, m.reason, deps);
  const http = await deps.live();
  deps.keys!.record(key.id, 'live'); // counted before the call: a failed Autotask call still spent the budget
  // "userDefinedFields" is part of every record but not a field Autotask lists, so a field list naming it is sent to the
  // mirror only: Autotask gets no list then, and the fields asked for are picked out of its answer below.
  const sendFields = fields && !fields.some((f) => f.toLowerCase() === 'userdefinedfields') ? fields : undefined;
  const r = await liveCall(() => http.rawRequest<{ items?: Array<Record<string, unknown>>; pageDetails?: { nextPageUrl?: string | null } }>('POST', `/${entity}/query`,
    { filter: filter.length ? filter : [{ op: 'gte', field: 'id', value: 0 }], MaxRecords: limit, ...(sendFields ? { IncludeFields: sendFields } : {}) }));
  const items = project(r?.items ?? [], fields);
  const lh = labels ? await withLabels(entity, items, deps) : {};
  send(res, 200, { items, pageDetails: { count: items.length, requestCount: limit, prevPageUrl: null, nextPageUrl: null }, hasMore: !!r?.pageDetails?.nextPageUrl },
    { 'X-PSArelay-Source': 'live', 'X-PSArelay-Mirror-Miss': m.reason, ...lh });
}

async function getOne(res: ServerResponse, key: ApiKeyAuth, entity: string, id: number, deps: ReadApiDeps, labels = false): Promise<void> {
  const m = await deps.mirror.get(entity, id);
  // Not in the mirror: with live allowed, ask Autotask (the row may be newer than the last sync); otherwise say so.
  if (m.ok && (m.row != null || !key.allowLive)) {
    deps.keys!.record(key.id, 'mirror');
    const lh = labels && m.row ? await withLabels(entity, [m.row as Record<string, unknown>], deps) : {};
    return send(res, 200, { item: m.row }, { 'X-PSArelay-Source': 'mirror', 'X-PSArelay-Age': String(m.ageSeconds), ...lh });
  }
  const reason = m.ok ? 'not_in_mirror' : m.reason;
  mayGoLive(key, reason, deps);
  const http = await deps.live();
  deps.keys!.record(key.id, 'live');
  const item = await liveCall(() => http.get<Record<string, unknown>>(entity, id));
  const lh = labels && item ? await withLabels(entity, [item], deps) : {};
  send(res, 200, { item: item ?? null }, { 'X-PSArelay-Source': 'live', 'X-PSArelay-Mirror-Miss': reason, ...lh });
}

// ── field information / picklist labels ──

/** field → (value → label) for every picklist field in an Autotask field list. */
export function picklistLabelMap(fields: Array<Record<string, unknown>>): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  for (const f of fields ?? []) {
    if (!f?.isPickList || !Array.isArray(f.picklistValues) || typeof f.name !== 'string') continue;
    const m = new Map<string, string>();
    for (const v of f.picklistValues as Array<Record<string, unknown>>) {
      if (v?.value == null) continue;
      m.set(String(v.value), String(v.label ?? v.name ?? v.value));
    }
    out.set(f.name, m);
  }
  return out;
}

/** Adds picklistLabels { field: label } to each row (in place) for the picklist fields it carries. */
export function addPicklistLabels(rows: Array<Record<string, unknown>>, map: Map<string, Map<string, string>>): void {
  for (const r of rows) {
    const labels: Record<string, string | null> = {};
    for (const [field, values] of map) {
      const v = r[field];
      if (v === undefined) continue;
      labels[field] = v === null || v === '' ? null : values.get(String(v)) ?? null;
    }
    r.picklistLabels = labels;
  }
}

async function loadFields(entity: string, deps: ReadApiDeps): Promise<Array<Record<string, unknown>>> {
  const http = await deps.live();
  if (!http.fieldInfo) throw new ApiError(501, 'Field information is not available on this server.');
  return (await liveCall(() => http.fieldInfo!(entity)))?.fields ?? [];
}

/** Labels for rows; a failure to load the field list leaves the rows as they are and says so in a header. */
async function withLabels(entity: string, rows: Array<Record<string, unknown>>, deps: ReadApiDeps): Promise<Record<string, string>> {
  try {
    addPicklistLabels(rows, picklistLabelMap(await loadFields(entity, deps)));
    return { 'X-PSArelay-Labels': 'ok' };
  } catch (e) {
    deps.logger?.warn(`Integration API: picklist labels for ${entity} unavailable: ${e instanceof Error ? e.message : String(e)}`);
    return { 'X-PSArelay-Labels': 'unavailable' };
  }
}

async function fieldsInfo(res: ServerResponse, key: ApiKeyAuth, entity: string, deps: ReadApiDeps): Promise<void> {
  const fields = await loadFields(entity, deps);
  deps.keys!.record(key.id, 'live'); // metadata: one Autotask call per entity per cache period (1 h by default)
  send(res, 200, { fields }, { 'X-PSArelay-Source': 'live' });
}

// ── writes ──

interface WriteRoute { method: 'POST' | 'PATCH' | 'DELETE'; entity: string | null; asked: string; path: string; recordId: number | null }
const ID = /^\d{1,15}$/;
const childEntity = (parent: string, child: string): { entity: string; parent: string; child: string } | null => {
  const k = Object.keys(WRITE_CHILD).find((x) => x.toLowerCase() === `${parent}/${child}`.toLowerCase());
  if (!k) return null;
  const [p, c] = k.split('/') as [string, string];
  return { entity: WRITE_CHILD[k]!, parent: p, child: c };
};

/** The Autotask path and entity of a write URL, or null when the URL is not a write. Entity null = not writable. */
export function writeRoute(path: string, method: string): WriteRoute | null {
  if (method !== 'POST' && method !== 'PATCH' && method !== 'DELETE') return null;
  const segs = path.slice(API_BASE.length).split('/').filter(Boolean);
  if (!segs.every((x) => /^[A-Za-z0-9]{1,60}$/.test(x))) return null;
  const top = (name: string) => writableEntity(name) ?? null;
  if (method !== 'DELETE' && segs.length === 1) { const e = top(segs[0]!); return { method, entity: e, asked: segs[0]!, path: `/${e ?? segs[0]}`, recordId: null }; }
  if (method === 'DELETE' && segs.length === 2 && ID.test(segs[1]!)) { const e = top(segs[0]!); return { method, entity: e, asked: segs[0]!, path: `/${e ?? segs[0]}/${Number(segs[1])}`, recordId: Number(segs[1]) }; }
  const childLen = method === 'DELETE' ? 4 : 3;
  if (segs.length === childLen && ID.test(segs[1]!) && (method !== 'DELETE' || ID.test(segs[3]!))) {
    const c = childEntity(segs[0]!, segs[2]!);
    const asked = `${segs[0]}/{id}/${segs[2]}`;
    if (!c) return { method, entity: null, asked, path: '', recordId: null };
    const id = method === 'DELETE' ? Number(segs[3]) : null;
    return { method, entity: c.entity, asked, path: `/${c.parent}/${Number(segs[1])}/${c.child}${id != null ? `/${id}` : ''}`, recordId: id };
  }
  return null;
}

const IDEM = /^[\x21-\x7e]{1,200}$/;
const recordIdOf = (v: unknown): number | null => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

async function write(req: IncomingMessage, res: ServerResponse, key: ApiKeyAuth, w: WriteRoute, deps: ReadApiDeps): Promise<void> {
  if (!w.entity) throw new ApiError(403, `"${w.asked}" can't be written through this API.`);
  if (!key.writeEntities.includes(w.entity)) {
    throw new ApiError(403, key.writeEntities.length
      ? `This key may not write ${w.entity}. It may write: ${key.writeEntities.join(', ')}.`
      : `This key is read-only. Allow writes to ${w.entity} on the Integrations page (admin console) if this system should write.`);
  }
  if (w.method === 'DELETE' && !key.allowDelete) throw new ApiError(403, 'This key may not delete. Allow deletes on the Integrations page if this system should.');
  const lock = deps.writeLock?.();
  if (lock) throw new ApiError(503, `Writes are off: ${lock}`, { live: 'write_lock' });

  let body: Record<string, unknown> | undefined;
  let recordId = w.recordId;
  if (w.method !== 'DELETE') {
    body = await readBody(req);
    if (!Object.keys(body).length) throw new ApiError(400, 'Send the record as a JSON object (Autotask field names).');
    if (w.method === 'PATCH') {
      const id = body.id;
      if (typeof id !== 'number' || !Number.isInteger(id) || id < 0) throw new ApiError(400, 'PATCH needs the record\'s "id" in the body (a whole number) and only the fields to change.');
      if (Object.keys(body).length < 2) throw new ApiError(400, 'PATCH needs at least one field to change besides "id".');
      recordId = id;
    } else if (body.id != null && body.id !== 0) {
      throw new ApiError(400, 'A create (POST) must not carry an "id". To change an existing record, PATCH it.');
    }
  }
  const idemRaw = req.headers['idempotency-key'];
  const idem = Array.isArray(idemRaw) ? idemRaw[0] : idemRaw;
  if (idem !== undefined && !IDEM.test(idem)) throw new ApiError(400, 'Idempotency-Key is 1–200 printable characters, no spaces.');

  if (deps.keys!.current(key.id).writes >= key.writeHourlyLimit) {
    const wait = secondsToNextHour();
    throw new ApiError(429, `This key's hourly write cap (${key.writeHourlyLimit}) is used up.`, { retryAfterSeconds: wait, cap: 'writes' }, { 'Retry-After': String(wait) });
  }
  const p = deps.pressure();
  if (p.level === 'stop') {
    const wait = p.retryAfterSeconds ?? 60;
    throw new ApiError(503, 'Autotask is under load (backpressure: stop) — the write was not sent. Retry after the wait.', { retryAfterSeconds: wait, live: 'pressure' }, { 'Retry-After': String(wait) });
  }

  const claim = await deps.keys!.claimWrite({ keyId: key.id, method: w.method, path: w.path, entity: w.entity, recordId, idempotencyKey: idem ?? null });
  if (claim.kind === 'replay') {
    deps.keys!.record(key.id, 'mirror'); // answered here: no Autotask call
    return send(res, claim.httpStatus, claim.response ?? {}, { 'X-PSArelay-Source': 'replay' });
  }
  if (claim.kind === 'busy') throw new ApiError(409, 'A request with this Idempotency-Key is still running, or the key was used for a different call.');
  if (claim.kind === 'unknown') throw new ApiError(409, 'An earlier request with this Idempotency-Key reached Autotask without a clear answer, so it is not sent again. Check the record, then use a new key.');

  deps.keys!.record(key.id, 'writes'); // counted before the call: a failed Autotask call still spent the budget
  const http = await deps.live();
  let r: unknown;
  try {
    r = await http.write(w.method, w.path, body);
  } catch (e) {
    const status = (e as { status?: number }).status;
    const msg = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    // Autotask answered with a refusal (or the local 429 cooldown / auth pause stopped it): nothing was written.
    // No status, or a 2xx with an unusable body: it may have been written — never replayed or re-sent under this key.
    const answered = typeof status === 'number' && !(e as { retryable?: boolean }).retryable;
    const busy = status === 429;
    const httpStatus = busy ? 503 : 502;
    await deps.keys!.finishWrite(claim.id, { status: answered ? 'failed' : 'unknown', httpStatus, error: msg }).catch(() => undefined);
    deps.logger?.warn(`Integration API write failed: key "${key.name}" ${w.method} ${w.path}: ${msg}`);
    const wait = (e as { retryAfterSeconds?: number }).retryAfterSeconds;
    throw new ApiError(httpStatus, answered ? `Autotask refused the write: ${msg}` : `The write reached Autotask without a clear answer — it may have been applied. Check the record before retrying. ${msg}`,
      { outcome: answered ? 'not_written' : 'unknown', ...(typeof status === 'number' ? { autotaskStatus: status } : {}) },
      { 'X-PSArelay-Source': 'live', ...(busy && wait ? { 'Retry-After': String(wait) } : {}) });
  }
  const itemId = recordIdOf((r as { itemId?: unknown } | null)?.itemId) ?? recordId;
  const answer = r && typeof r === 'object' ? r : { itemId };
  await deps.keys!.finishWrite(claim.id, { status: 'ok', httpStatus: 200, recordId: itemId, response: answer }).catch((err) => deps.logger?.warn('Integration API: could not log a write', err));
  deps.logger?.info(`Integration API write: key "${key.name}" ${w.method} ${w.path}${itemId != null ? ` → ${itemId}` : ''}`);
  send(res, 200, answer, { 'X-PSArelay-Source': 'live' });
}
