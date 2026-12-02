// Edit watch: who changed what in Autotask, kept for good, with an alert for the edits that matter.
//
// Autotask's own history is per ticket only (TicketHistory is not queryable by person or date), and for most other
// records it keeps nothing. PSArelay builds the record from three sources, all into audit_event:
//   1. Ticket field changes, with who: every ticket the mirror saw change is read from TicketHistory (1 call per
//      ticket; skipped when its history was read after its last change). This is the activity feed's ingest
//      (src/db/activity-feed.ts), run here every 15 minutes with a call cap. Whatever the cap cuts off waits for the
//      next run (the watermark holds) and is shown as "waiting".
//   2. Time entries, ticket notes, tasks, service calls and to-dos: the mirror compares each changed row with its
//      last copy (ShadowStore diffs, `source = 'row_diff'`, 0 calls). Time entries record who (lastModifiedUserID);
//      the others don't — Autotask keeps no editor for them.
//   3. Webhook callouts, where configured (`source = 'webhook'`).
// Alerts (notification `audit.edited`) go out for the edits an admin picks: ticket fields (default: the company and
// the contract), time entries changed by someone other than their owner, edited notes, and optionally the calendar.
// Nothing runs while API usage is at or above EDIT_PAUSE_AT_PCT or the mirror's sync is skipped.

import type { Queryable } from '../admin/store.js';
import type { AuditEntityType } from '../utils/audit-events.js';
import { FEED_SOURCES, ingestActivity, type FeedDeps, type IngestReport } from '../db/activity-feed.js';
import { notify } from '../services/notifier.js';
import { resourceNames } from './delete-watch.js';
import { canonicalHistoryField, historyBlank } from '../utils/ticket-audit.js';

export const EDIT_CHECK_MS = 15 * 60_000;
/** Background reads yield before the mirror (85%) and with the bulk jobs (wait at 65%). */
export const EDIT_PAUSE_AT_PCT = 65;
export const EDIT_MAX_CALLS_DEFAULT = 40;
const CONFIG_KEY = 'audit.edits';
const STATE_KEY = 'audit.edits.state';
/** The first run reads tickets changed in the last day; older history is the backfill job's (MCP-006). */
const FIRST_LOOKBACK_MS = 86_400_000;

type Data = Record<string, any>;

export interface EditConfig {
  /** Ticket fields to alert on (case-insensitive, whole name: the shown name 'Company', the API field 'companyID' or TicketHistory's own label 'Account'). */
  ticketFields: string[];
  /** A time entry changed by someone other than the person it belongs to. */
  timeByOthers: boolean;
  /** A ticket note's text or visibility changed after it was written. */
  notes: boolean;
  /** Service calls and to-dos rescheduled or changed (many are routine). */
  calendar: boolean;
  /** TicketHistory reads per 15-minute run. */
  maxCalls: number;
}
export const DEFAULT_EDIT_CONFIG: EditConfig = { ticketFields: ['Company', 'Contract'], timeByOthers: true, notes: true, calendar: false, maxCalls: EDIT_MAX_CALLS_DEFAULT };

export class EditInputError extends Error {}

export async function loadEditConfig(db: Queryable): Promise<EditConfig> {
  const r = await db.query<{ value: any }>('SELECT value FROM admin_setting WHERE key = $1', [CONFIG_KEY]).catch(() => ({ rows: [] as Array<{ value: any }> }));
  return { ...DEFAULT_EDIT_CONFIG, ...(r.rows[0]?.value ?? {}) };
}

/** Validate and store the admin's choices (unknown keys ignored). */
export async function saveEditConfig(db: Queryable, b: Record<string, unknown>, by: string): Promise<EditConfig> {
  const c = await loadEditConfig(db);
  if (b.ticketFields !== undefined) {
    const list = (Array.isArray(b.ticketFields) ? b.ticketFields : String(b.ticketFields).split(',')).map((x) => String(x).trim()).filter(Boolean);
    if (list.length > 30 || list.some((x) => x.length > 60)) throw new EditInputError('Ticket fields: up to 30 names, each up to 60 characters.');
    c.ticketFields = [...new Set(list)];
  }
  for (const k of ['timeByOthers', 'notes', 'calendar'] as const) if (b[k] !== undefined) c[k] = b[k] === true;
  if (b.maxCalls !== undefined) {
    const n = Number(b.maxCalls);
    if (!Number.isInteger(n) || n < 5 || n > 200) throw new EditInputError('Calls per 15 minutes: a whole number from 5 to 200.');
    c.maxCalls = n;
  }
  await db.query(
    `INSERT INTO admin_setting (key, value, updated_by) VALUES ($1, $2::jsonb, $3)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [CONFIG_KEY, JSON.stringify(c), by]);
  return c;
}

export interface EditRunState {
  at: string; skipped?: string; calls: number; ticketsRead: number; waiting: number; incomplete: string[]; alerted: number; error?: string;
}
interface StoredState { lastAlertId?: number; lastRun?: EditRunState }

async function loadState(db: Queryable): Promise<StoredState> {
  const r = await db.query<{ value: any }>('SELECT value FROM admin_setting WHERE key = $1', [STATE_KEY]).catch(() => ({ rows: [] as Array<{ value: any }> }));
  return r.rows[0]?.value ?? {};
}
async function saveState(db: Queryable, s: StoredState): Promise<void> {
  await db.query(
    `INSERT INTO admin_setting (key, value, updated_by) VALUES ($1, $2::jsonb, 'system')
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [STATE_KEY, JSON.stringify(s)]);
}

// ── which ledger rows are edits ────────────────────────────────────────────
/** Field changes only: no creates, notes added or time logged (those are activity, not edits). */
export const EDIT_SQL = `((source = 'ticket_history' AND action IN ('update', 'assign', 'complete', 'reopen'))
  OR (source IN ('row_diff', 'webhook') AND entity_type <> 'ticket' AND action IN ('update', 'assign', 'complete', 'reopen', 'cancel')))`;

export type LedgerRow = {
  id?: string | number; occurred_at: Date | string; resource_id: string | number | null; action: string; entity_type: string; entity_id: string | number;
  entity_reference: string | null; parent_entity_type: string | null; parent_entity_id: string | number | null; company_id: string | number | null;
  field: string | null; old_value: string | null; new_value: string | null; source: string; system_generated: boolean; details: Data | null;
};

const LABEL: Partial<Record<AuditEntityType, string>> = { ticket: 'ticket', timeEntry: 'time entry', ticketNote: 'ticket note', task: 'task', serviceCall: 'service call', todo: 'to-do', company: 'company', contact: 'contact', configurationItem: 'asset' };
const n = (v: unknown): number | null => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const clip = (s: string | null, max = 200): string | null => (s == null ? null : s.length > max ? `${s.slice(0, max - 1)}…` : s);

export interface EditRow {
  at: string; type: string; label: string; id: number; reference: string | null;
  parent: { type: string; id: number; reference: string | null } | null; company: { id: number; name: string | null } | null;
  /** The field's name as PSArelay shows it (TicketHistory's 'Account' is shown as 'Company'). */
  field: string | null; from: string | null; to: string | null;
  /** The Tickets API field when known (companyID, contractID…); other records' fields already are API names. */
  apiField: string | null;
  /** The label TicketHistory itself wrote ('Account'), for ticket history rows. */
  historyField: string | null;
  by: { id: number; name: string | null } | null;
  /** Autotask doesn't record who changes this kind of record. */
  byUnknown: boolean;
  /** For time entries: whose entry it is, when someone else changed it. */
  owner: { id: number; name: string | null } | null;
  system: boolean; source: string;
}

/** Field names that hold a resource id: shown as the person's name. */
const PERSON_FIELD = /^(resourceID|assignedResourceID|assignedToResourceID|creatorResourceID|completedByResourceID)$/;

/** Ledger rows → page rows (pure; tested). */
export function editRows(rows: LedgerRow[], names: Map<number, string>, lookups: { ticketNumbers?: Map<number, string>; companyNames?: Map<number, string> } = {}): EditRow[] {
  const person = (id: number | null) => (id == null ? null : { id, name: names.get(id) ?? null });
  const val = (field: string | null, v: string | null) => {
    if (v == null || v === '') return v;
    if (field && PERSON_FIELD.test(field) && n(v) != null) return names.get(Number(v)) ?? `#${v}`;
    return clip(v);
  };
  return rows.map((r) => {
    const rid = n(r.resource_id), pid = n(r.parent_entity_id), cid = n(r.company_id), eid = Number(r.entity_id);
    const ownerId = n(r.details?.ownerResourceID);
    const type = r.entity_type;
    const canon = r.source === 'ticket_history' ? canonicalHistoryField(r.field) : null;
    const raw = (v: string | null) => (canon ? historyBlank(v) : v);
    return {
      at: new Date(r.occurred_at).toISOString(), type, label: LABEL[type as AuditEntityType] ?? type, id: eid,
      reference: r.entity_reference ?? (type === 'ticket' ? lookups.ticketNumbers?.get(eid) ?? null : null),
      parent: pid != null ? { type: r.parent_entity_type ?? '', id: pid, reference: r.parent_entity_type === 'ticket' ? lookups.ticketNumbers?.get(pid) ?? null : null } : null,
      company: cid != null ? { id: cid, name: lookups.companyNames?.get(cid) ?? null } : null,
      field: canon ? canon.label : r.field, from: val(r.field, raw(r.old_value)), to: val(r.field, raw(r.new_value)),
      apiField: canon ? canon.apiField : r.field, historyField: canon ? r.field : null,
      by: person(rid), byUnknown: rid == null,
      owner: ownerId != null && rid != null && ownerId !== rid ? person(ownerId) : null,
      system: r.system_generated, source: r.source,
    };
  });
}

/** The edits that raise an alert under this config (pure; tested). System changes never do. */
export function alertable(rows: EditRow[], c: EditConfig): EditRow[] {
  const fields = c.ticketFields.map((f) => f.toLowerCase());
  return rows.filter((r) => {
    if (r.system) return false;
    if (r.type === 'ticket') {
      const names = [r.field, r.apiField, r.historyField].filter((x): x is string => !!x).map((x) => x.toLowerCase());
      return names.length > 0 && fields.some((f) => names.includes(f));
    }
    if (r.type === 'timeEntry') return c.timeByOthers && !!r.owner;
    if (r.type === 'ticketNote') return c.notes;
    if (r.type === 'serviceCall' || r.type === 'todo') return c.calendar;
    return false;
  });
}

export function describeEdit(r: EditRow): string {
  const what = `${r.label} ${r.reference ?? `#${r.id}`}${r.parent ? ` on ${r.parent.type} ${r.parent.reference ?? `#${r.parent.id}`}` : ''}`;
  const change = r.field ? `${r.field}: ${r.from ?? '(empty)'} → ${r.to ?? '(empty)'}` : 'changed';
  const who = r.by ? `by ${r.by.name ?? `#${r.by.id}`}${r.owner ? ` (${r.owner.name ?? `#${r.owner.id}`}'s entry)` : ''}` : 'editor not recorded by Autotask';
  return `${what} — ${change} (${who})`;
}

export function alertEdits(rows: EditRow[]): void {
  if (!rows.length) return;
  notify({
    type: 'audit.edited', severity: 'warning',
    title: rows.length === 1 ? `Watched edit in Autotask: ${rows[0]!.label} ${rows[0]!.reference ?? `#${rows[0]!.id}`}` : `${rows.length} watched edits in Autotask`,
    detail: `${rows.slice(0, 8).map(describeEdit).join('; ')}${rows.length > 8 ? `; and ${rows.length - 8} more` : ''}. The console's Edits page has the full list.`,
    data: { edits: rows.slice(0, 50) },
    dedupeKey: `audit.edited:${rows.map((r) => `${r.type}:${r.id}:${r.field}:${r.at}`).join(',').slice(0, 300)}`,
  });
}

/** Ticket numbers, and company names — a time entry's or note's company is its ticket's (changes `rows` in place). */
async function lookups(db: Queryable, rows: LedgerRow[]): Promise<{ ticketNumbers: Map<number, string>; companyNames: Map<number, string> }> {
  const tids = [...new Set(rows.flatMap((x) => [x.parent_entity_type === 'ticket' ? x.parent_entity_id : null, x.entity_type === 'ticket' && !x.entity_reference ? x.entity_id : null]).filter((v) => v != null).map(String))];
  type T = { id: string; n: string; c: string | null };
  const tn = tids.length ? await db.query<T>(`SELECT id, data->>'ticketNumber' AS n, data->>'companyID' AS c FROM shadow_record WHERE entity = 'Tickets' AND id::text = ANY($1::text[])`, [tids]).catch(() => ({ rows: [] as T[] })) : { rows: [] as T[] };
  const ticketCompany = new Map(tn.rows.filter((x) => x.c != null && x.c !== '').map((x) => [String(x.id), x.c!]));
  for (const r of rows) if (r.company_id == null && r.parent_entity_type === 'ticket' && r.parent_entity_id != null) r.company_id = ticketCompany.get(String(r.parent_entity_id)) ?? null;
  const cids = [...new Set(rows.map((x) => x.company_id).filter((v) => v != null).map(String))];
  const cn = cids.length ? await db.query<{ id: string; n: string }>(`SELECT id, data->>'companyName' AS n FROM shadow_record WHERE entity = 'Companies' AND id::text = ANY($1::text[])`, [cids]).catch(() => ({ rows: [] as Array<{ id: string; n: string }> })) : { rows: [] };
  return { ticketNumbers: new Map(tn.rows.map((x) => [Number(x.id), x.n])), companyNames: new Map(cn.rows.map((x) => [Number(x.id), x.n])) };
}

const COLS = 'id, occurred_at, resource_id, action, entity_type, entity_id, entity_reference, parent_entity_type, parent_entity_id, company_id, field, old_value, new_value, source, system_generated, details';

// ── the 15-minute run ──────────────────────────────────────────────────────
export interface EditWatchDeps {
  db: Queryable;
  feed: FeedDeps;
  usagePct: () => Promise<number | null>;
  timeZone: string;
  now?: () => Date;
  /** For tests. */
  ingest?: typeof ingestActivity;
}

/** One run: read the history of changed tickets (capped), then alert on new watched edits. Never throws. */
export async function runEditWatch(d: EditWatchDeps): Promise<EditRunState> {
  const now = d.now?.() ?? new Date();
  const state = await loadState(d.db);
  const cfg = await loadEditConfig(d.db);
  const run: EditRunState = { at: now.toISOString(), calls: 0, ticketsRead: 0, waiting: 0, incomplete: [], alerted: 0 };
  try {
    const pct = await d.usagePct().catch(() => null);
    if (pct != null && pct >= EDIT_PAUSE_AT_PCT) run.skipped = `Autotask API usage ${pct}% ≥ ${EDIT_PAUSE_AT_PCT}% — ticket history not read this time`;
    else {
      const rep: IngestReport = await (d.ingest ?? ingestActivity)(d.feed, { since: new Date(now.getTime() - FIRST_LOOKBACK_MS), sources: FEED_SOURCES, maxApiCalls: cfg.maxCalls, timeZone: d.timeZone });
      run.calls = rep.apiCallsUsed;
      run.ticketsRead = rep.sources.tickets?.historyFetched ?? 0;
      run.waiting = rep.sources.tickets?.pending ?? 0;
      run.incomplete = rep.incomplete;
    }
    // Alerts: every edit stored since the last run, whatever wrote it (history, mirror diffs, webhooks).
    const top = Number((await d.db.query<{ m: string | null }>('SELECT max(id) AS m FROM audit_event')).rows[0]?.m ?? 0);
    if (state.lastAlertId != null && top > state.lastAlertId) {
      const r = await d.db.query<LedgerRow>(`SELECT ${COLS} FROM audit_event WHERE id > $1 AND id <= $2 AND ${EDIT_SQL} ORDER BY id LIMIT 2000`, [state.lastAlertId, top]);
      const rows = editRows(r.rows, await resourceNames(d.db), await lookups(d.db, r.rows));
      const hits = alertable(rows, cfg);
      alertEdits(hits);
      run.alerted = hits.length;
    }
    // The first run only sets the mark: edits already stored are not announced.
    state.lastAlertId = Math.max(state.lastAlertId ?? 0, top);
  } catch (e) {
    run.error = (e instanceof Error ? e.message : String(e)).slice(0, 300);
  }
  state.lastRun = run;
  await saveState(d.db, state).catch(() => undefined);
  return run;
}

// ── the console's Edits page ───────────────────────────────────────────────
export interface EditReport {
  rows: EditRow[]; days: number; truncated: boolean;
  counts: Record<string, number>;
  byPerson: Array<{ id: number; name: string | null; edits: number }>;
  byField: Array<{ field: string; edits: number }>;
  config: EditConfig; lastRun: EditRunState | null;
}

export async function editReport(db: Queryable, days = 7): Promise<EditReport> {
  const LIMIT = 5000;
  const r = await db.query<LedgerRow>(
    `SELECT ${COLS} FROM audit_event WHERE occurred_at >= now() - make_interval(days => $1::int) AND ${EDIT_SQL} ORDER BY occurred_at DESC, id DESC LIMIT ${LIMIT + 1}`, [days]);
  const truncated = r.rows.length > LIMIT;
  const src = r.rows.slice(0, LIMIT);
  const rows = editRows(src, await resourceNames(db), await lookups(db, src));
  const counts: Record<string, number> = {};
  const people = new Map<number, { id: number; name: string | null; edits: number }>();
  const fields = new Map<string, number>();
  for (const x of rows) {
    if (x.system) continue;
    counts[x.label] = (counts[x.label] ?? 0) + 1;
    if (x.by) { const p = people.get(x.by.id) ?? { ...x.by, edits: 0 }; p.edits++; people.set(p.id, p); }
    if (x.field) fields.set(`${x.label}: ${x.field}`, (fields.get(`${x.label}: ${x.field}`) ?? 0) + 1);
  }
  return {
    rows, days, truncated, counts,
    byPerson: [...people.values()].sort((a, b) => b.edits - a.edits),
    byField: [...fields.entries()].map(([field, edits]) => ({ field, edits })).sort((a, b) => b.edits - a.edits).slice(0, 15),
    config: await loadEditConfig(db), lastRun: (await loadState(db)).lastRun ?? null,
  };
}
