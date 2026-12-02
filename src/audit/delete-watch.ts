// Delete watch: every record deleted in Autotask, kept for good, with the last copy PSArelay holds and, where Autotask
// records it, who deleted it. An alert goes out when it is noticed (notification `audit.deleted`).
//
// Autotask's audit trail is thin. It logs who deleted a ticket, and time entries / notes on tickets and tasks
// (DeletedTicketLogs, DeletedTicketActivityLogs, DeletedTaskActivityLogs). Service calls, To-Dos, tasks, projects and
// contacts vanish with NO record of who or what. So:
//   1. Autotask's delete logs are read every 15 minutes and stored (`source = 'delete_log'`, with who).
//   2. Every record the mirror sees vanish (ShadowStore.onGone) is checked by id against Autotask — a record that moved
//      out of a window is not a delete — and stored (`source = 'mirror_gone'`) with its last mirrored copy and when it
//      was last seen. Who deleted it is unknown unless a delete log names it.
//   3. Service calls and To-Dos (the calendar: start within the last 30 days or later) are checked for deletions every
//      15 minutes instead of nightly (ShadowSync.reconcileWindow), so the alert comes while people still remember.
// About 8 Autotask calls every 15 minutes. Nothing runs while the mirror's sync is skipped for high API usage.

import type { Queryable } from '../admin/store.js';
import type { AuditEntityType, AuditEvent } from '../utils/audit-events.js';
import { notify } from '../services/notifier.js';

export const DELETE_CHECK_MS = 15 * 60_000;
export const FAST_WINDOW_DAYS = 30;
const OVERLAP_MS = 15 * 60_000;
const FIRST_DAYS = 30;
const CHECKPOINT_KEY = 'audit.deletes';

type Data = Record<string, any>;
interface Watched { type: AuditEntityType; label: string; summary: (d: Data) => string; parent?: (d: Data) => { type: AuditEntityType; id: number } | null; reference?: (d: Data) => string | null }

const clip = (s: unknown, n = 160) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, n) : '');
const num = (v: unknown) => (v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const when = (v: unknown) => (typeof v === 'string' && v ? v.replace('T', ' ').slice(0, 16) : '');
const ticketParent = (d: Data) => (num(d.ticketID) != null ? { type: 'ticket' as const, id: num(d.ticketID)! } : null);

/** Mirrored entities whose deletes are recorded, and how each is described. */
export const WATCHED: Record<string, Watched> = {
  ServiceCalls: { type: 'serviceCall', label: 'service call', summary: (d) => [`${when(d.startDateTime)}–${when(d.endDateTime).slice(11)}`, clip(d.description)].filter(Boolean).join(' · ') },
  CompanyToDos: { type: 'todo', label: 'to-do', summary: (d) => [when(d.startDateTime), clip(d.activityDescription)].filter(Boolean).join(' · '), parent: ticketParent },
  Tasks: { type: 'task', label: 'task', summary: (d) => clip(d.title), reference: (d) => d.taskNumber ?? null, parent: (d) => (num(d.projectID) != null ? { type: 'project', id: num(d.projectID)! } : null) },
  Projects: { type: 'project', label: 'project', summary: (d) => clip(d.projectName), reference: (d) => d.projectNumber ?? null },
  Tickets: { type: 'ticket', label: 'ticket', summary: (d) => clip(d.title), reference: (d) => d.ticketNumber ?? null },
  TimeEntries: { type: 'timeEntry', label: 'time entry', summary: (d) => [d.dateWorked ? String(d.dateWorked).slice(0, 10) : '', d.hoursWorked != null ? `${d.hoursWorked} h` : '', clip(d.summaryNotes)].filter(Boolean).join(' · '),
    parent: (d) => ticketParent(d) ?? (num(d.taskID) != null ? { type: 'task', id: num(d.taskID)! } : null) },
  TicketNotes: { type: 'ticketNote', label: 'ticket note', summary: (d) => [clip(d.title, 80), clip(d.description)].filter(Boolean).join(' · '), parent: ticketParent },
  Contacts: { type: 'contact', label: 'contact', summary: (d) => [`${d.firstName ?? ''} ${d.lastName ?? ''}`.trim(), d.emailAddress].filter(Boolean).join(' · ') },
};

/** The fields worth keeping from a deleted record's last copy (big text clipped). */
export function lastCopy(d: Data): Data {
  const out: Data = {};
  for (const [k, v] of Object.entries(d)) {
    if (v == null || k === 'userDefinedFields') continue;
    out[k] = typeof v === 'string' && v.length > 2000 ? `${v.slice(0, 2000)}…` : v;
  }
  return out;
}

/** A record the mirror saw vanish (and Autotask confirmed gone) → a ledger event (pure; tested). */
export function goneEvent(entity: string, row: { id: number; data: Data; lastSeenAt: string }, detectedAt: string): AuditEvent | null {
  const w = WATCHED[entity];
  if (!w) return null;
  const p = w.parent?.(row.data) ?? null;
  return {
    eventId: `gone:${entity}:${row.id}`, timestamp: detectedAt, resourceId: null, action: 'delete', entityType: w.type, entityId: row.id,
    entityReference: w.reference?.(row.data) ?? null, parentEntityType: p?.type ?? null, parentEntityId: p?.id ?? null, companyId: num(row.data.companyID),
    source: 'mirror_gone', systemGenerated: false,
    details: { summary: w.summary(row.data), lastSeenAt: row.lastSeenAt, detectedAt, deletedBy: null, lastCopy: lastCopy(row.data) },
  };
}

export interface GoneDeps {
  /** Ids from `ids` that Autotask still returns (a by-id query). */
  stillThere: (entity: string, ids: number[]) => Promise<number[]>;
  undelete: (entity: string, ids: number[]) => Promise<void>;
  insert: (events: AuditEvent[]) => Promise<number>;
  now?: () => number;
}

/** ShadowStore.onGone: confirm each vanished record, record the real deletes, alert. Returns the events recorded. */
export async function handleGone(entity: string, rows: Array<{ id: number; data: Data; lastSeenAt: string }>, d: GoneDeps): Promise<AuditEvent[]> {
  if (!WATCHED[entity] || !rows.length) return [];
  const there = new Set(await d.stillThere(entity, rows.map((r) => r.id)));
  if (there.size) await d.undelete(entity, [...there]);
  const at = new Date(d.now?.() ?? Date.now()).toISOString();
  const events = rows.filter((r) => !there.has(r.id)).map((r) => goneEvent(entity, r, at)).filter((e): e is AuditEvent => !!e);
  if (!events.length) return [];
  await d.insert(events);
  alertDeletes(events);
  return events;
}

// ── Autotask's own delete logs (who deleted what) ──────────────────────────
const LOGS: Array<{ entity: string; parentField: string; parentType: AuditEntityType }> = [
  { entity: 'DeletedTicketLogs', parentField: 'ticketID', parentType: 'ticket' },
  { entity: 'DeletedTicketActivityLogs', parentField: 'ticketID', parentType: 'ticket' },
  { entity: 'DeletedTaskActivityLogs', parentField: 'taskID', parentType: 'task' },
];

/** One delete-log row → a ledger event (pure; tested). Same key as the audit reports use. */
export function deleteLogEvent(logEntity: string, r: Data, names: Map<number, string> = new Map()): AuditEvent | null {
  const l = LOGS.find((x) => x.entity === logEntity);
  if (!l || r.id == null || !r.deletedDateTime) return null;
  const te = num(r.timeEntryID), note = num(r.noteID ?? r.ticketNoteID ?? r.taskNoteID);
  const type: AuditEntityType = te != null ? 'timeEntry' : note != null ? (l.parentType === 'task' ? 'taskNote' : 'ticketNote') : logEntity === 'DeletedTicketLogs' ? 'ticket' : l.parentType;
  const by = num(r.deletedByResourceID);
  return {
    eventId: `del:${logEntity}:${r.id}`, timestamp: new Date(String(r.deletedDateTime)).toISOString(), resourceId: by, resourceName: by != null ? names.get(by) ?? null : null,
    action: 'delete', entityType: type, entityId: te ?? note ?? num(r[l.parentField]) ?? Number(r.id), parentEntityType: type === l.parentType ? null : l.parentType,
    parentEntityId: type === l.parentType ? null : num(r[l.parentField]), entityReference: (r.ticketNumber as string) ?? null, source: 'delete_log', systemGenerated: false,
    details: { summary: clip(r.ticketTitle ?? r.title ?? r.summaryNotes ?? r.noteTitle ?? '') || null, log: lastCopy(r) },
  };
}

export interface LogDeps {
  db: Queryable;
  query: (entity: string, filter: Array<{ op: string; field: string; value: unknown }>) => Promise<Data[]>;
  insert: (events: AuditEvent[]) => Promise<number>;
  now?: () => number;
}

/** Read the delete logs since the last check (15 minutes of overlap); the first read goes 30 days back, without alerts. */
export async function pollDeleteLogs(d: LogDeps): Promise<AuditEvent[]> {
  const now = d.now?.() ?? Date.now();
  const cp = await d.db.query<{ value: any }>('SELECT value FROM admin_setting WHERE key = $1', [CHECKPOINT_KEY]);
  const prev = cp.rows[0]?.value?.since as string | undefined;
  const since = prev ? new Date(Date.parse(prev) - OVERLAP_MS) : new Date(now - FIRST_DAYS * 86_400_000);
  const names = await resourceNames(d.db);
  const found: AuditEvent[] = [];
  for (const l of LOGS) {
    const rows = await d.query(l.entity, [{ op: 'gte', field: 'deletedDateTime', value: since.toISOString() }]);
    for (const r of rows) { const e = deleteLogEvent(l.entity, r, names); if (e) found.push(e); }
  }
  // New ones only (the overlap re-reads some), each with the last copy of what was deleted when the mirror has it.
  const known = found.length ? new Set((await d.db.query<{ event_key: string }>('SELECT event_key FROM audit_event WHERE event_key = ANY($1::text[])', [found.map((e) => e.eventId)])).rows.map((x) => x.event_key)) : new Set<string>();
  const fresh = found.filter((e) => !known.has(e.eventId));
  for (const e of fresh) {
    const ent = e.entityType === 'timeEntry' ? 'TimeEntries' : e.entityType === 'ticketNote' ? 'TicketNotes' : e.entityType === 'ticket' ? 'Tickets' : null;
    if (!ent) continue;
    const m = await d.db.query<{ data: Data }>('SELECT data FROM shadow_record WHERE entity = $1 AND id = $2', [ent, e.entityId]).catch(() => ({ rows: [] as Array<{ data: Data }> }));
    if (m.rows[0]) e.details = { ...e.details, summary: (e.details?.summary as string) || WATCHED[ent]!.summary(m.rows[0].data), lastCopy: lastCopy(m.rows[0].data) };
  }
  if (fresh.length) await d.insert(fresh);
  await d.db.query(
    `INSERT INTO admin_setting (key, value, updated_by) VALUES ($1, $2::jsonb, 'system')
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [CHECKPOINT_KEY, JSON.stringify({ since: new Date(now).toISOString() })],
  );
  if (prev) alertDeletes(fresh); // the first read's 30-day backlog is stored, not announced
  return fresh;
}

export async function resourceNames(db: Queryable): Promise<Map<number, string>> {
  const r = await db.query<{ data: Data }>(`SELECT data FROM shadow_record WHERE entity = 'Resources'`).catch(() => ({ rows: [] as Array<{ data: Data }> }));
  return new Map(r.rows.map((x) => [Number(x.data.id), `${x.data.firstName ?? ''} ${x.data.lastName ?? ''}`.trim() || `#${x.data.id}`]));
}

// ── alerts ─────────────────────────────────────────────────────────────────
const LABEL: Partial<Record<AuditEntityType, string>> = { serviceCall: 'service call', todo: 'to-do', task: 'task', project: 'project', ticket: 'ticket', timeEntry: 'time entry', ticketNote: 'ticket note', taskNote: 'task note', contact: 'contact' };

/** One notification per batch: what, when, and who when Autotask says. 10+ at once is critical. */
export function alertDeletes(events: AuditEvent[]): void {
  if (!events.length) return;
  const one = (e: AuditEvent) => {
    const what = `${LABEL[e.entityType] ?? e.entityType} #${e.entityId}${e.entityReference ? ` (${e.entityReference})` : ''}`;
    const sum = (e.details?.summary as string) || '';
    const who = e.source === 'delete_log' ? `by ${e.resourceName ?? (e.resourceId != null ? `resource #${e.resourceId}` : 'unknown')}` : `last seen ${String(e.details?.lastSeenAt ?? '').replace('T', ' ').slice(0, 16)} UTC — Autotask doesn't record who`;
    return `${what}${sum ? ` — ${sum}` : ''} (${who})`;
  };
  const kinds = [...new Set(events.map((e) => LABEL[e.entityType] ?? e.entityType))];
  notify({
    type: 'audit.deleted', severity: events.length >= 10 ? 'critical' : 'warning',
    title: events.length === 1 ? `A ${kinds[0]} was deleted in Autotask` : `${events.length} records deleted in Autotask (${kinds.join(', ')})`,
    detail: `${events.slice(0, 8).map(one).join('; ')}${events.length > 8 ? `; and ${events.length - 8} more` : ''}. The console's Deletes page keeps each one with its last copy.`,
    data: { deletes: events.slice(0, 50).map((e) => ({ type: e.entityType, id: e.entityId, reference: e.entityReference ?? null, parentType: e.parentEntityType ?? null, parentId: e.parentEntityId ?? null,
      at: e.timestamp, deletedBy: e.resourceId, deletedByName: e.resourceName ?? null, source: e.source, summary: e.details?.summary ?? null })) },
    dedupeKey: `audit.deleted:${events.map((e) => e.eventId).sort().join(',').slice(0, 300)}`,
  });
}

// ── the console's Deletes page ─────────────────────────────────────────────
export interface DeleteRow {
  at: string; type: AuditEntityType; label: string; id: number; reference: string | null; summary: string | null;
  parent: { type: string; id: number; reference: string | null } | null; company: { id: number; name: string | null } | null;
  deletedBy: { id: number; name: string | null } | null;
  /** When the delete log names nobody: Autotask doesn't record it for this kind. */
  whoUnknown: boolean; lastSeenAt: string | null; lastCopy: Data | null; sources: string[];
}

/** Ledger rows (delete logs + mirror) → one row per deleted record (pure; tested): the log's who + the mirror's copy. */
export function mergeDeletes(rows: Array<{ occurred_at: Date | string; resource_id: string | number | null; entity_type: string; entity_id: string | number; entity_reference: string | null; parent_entity_type: string | null; parent_entity_id: string | number | null; company_id: string | number | null; source: string; details: Data | null }>,
  names: Map<number, string>, lookups: { ticketNumbers?: Map<number, string>; companyNames?: Map<number, string> } = {}): DeleteRow[] {
  const by = new Map<string, DeleteRow>();
  for (const r of rows) {
    const key = `${r.entity_type}|${r.entity_id}`;
    const det = r.details ?? {};
    const rid = r.resource_id == null ? null : Number(r.resource_id);
    const pid = r.parent_entity_id == null ? null : Number(r.parent_entity_id);
    const cur = by.get(key) ?? {
      at: new Date(r.occurred_at).toISOString(), type: r.entity_type as AuditEntityType, label: LABEL[r.entity_type as AuditEntityType] ?? r.entity_type, id: Number(r.entity_id),
      reference: null, summary: null, parent: null, company: null, deletedBy: null, whoUnknown: true, lastSeenAt: null, lastCopy: null, sources: [],
    };
    cur.sources = [...new Set([...cur.sources, r.source])];
    cur.reference ??= r.entity_reference;
    cur.summary ||= (det.summary as string) || null;
    if (pid != null && !cur.parent) cur.parent = { type: r.parent_entity_type ?? '', id: pid, reference: r.parent_entity_type === 'ticket' ? lookups.ticketNumbers?.get(pid) ?? null : null };
    if (r.company_id != null && !cur.company) cur.company = { id: Number(r.company_id), name: lookups.companyNames?.get(Number(r.company_id)) ?? null };
    if (r.source === 'delete_log') {
      cur.at = new Date(r.occurred_at).toISOString(); // the log's time is the real one
      if (rid != null) { cur.deletedBy = { id: rid, name: names.get(rid) ?? null }; cur.whoUnknown = false; }
    }
    if (r.source === 'mirror_gone') cur.lastSeenAt ??= (det.lastSeenAt as string) ?? null;
    cur.lastCopy ??= (det.lastCopy as Data) ?? null;
    by.set(key, cur);
  }
  return [...by.values()].sort((a, b) => b.at.localeCompare(a.at));
}

export async function deleteReport(db: Queryable, days = 30): Promise<{ rows: DeleteRow[]; counts: Record<string, number>; byPerson: Array<{ id: number; name: string | null; deletes: number }>; days: number }> {
  const r = await db.query<Parameters<typeof mergeDeletes>[0][number]>(
    `SELECT occurred_at, resource_id, entity_type, entity_id, entity_reference, parent_entity_type, parent_entity_id, company_id, source, details
       FROM audit_event WHERE action = 'delete' AND source IN ('delete_log', 'mirror_gone') AND occurred_at >= now() - make_interval(days => $1::int)
      ORDER BY occurred_at DESC LIMIT 5000`, [days]);
  const names = await resourceNames(db);
  const ids = (t: string) => [...new Set(r.rows.filter((x) => x.parent_entity_type === t && x.parent_entity_id != null).map((x) => String(x.parent_entity_id)))];
  const tn = await db.query<{ id: string; n: string }>(`SELECT id, data->>'ticketNumber' AS n FROM shadow_record WHERE entity = 'Tickets' AND id::text = ANY($1::text[])`, [ids('ticket')]).catch(() => ({ rows: [] }));
  const cids = [...new Set(r.rows.filter((x) => x.company_id != null).map((x) => String(x.company_id)))];
  const cn = await db.query<{ id: string; n: string }>(`SELECT id, data->>'companyName' AS n FROM shadow_record WHERE entity = 'Companies' AND id::text = ANY($1::text[])`, [cids]).catch(() => ({ rows: [] }));
  const rows = mergeDeletes(r.rows, names, { ticketNumbers: new Map(tn.rows.map((x) => [Number(x.id), x.n])), companyNames: new Map(cn.rows.map((x) => [Number(x.id), x.n])) });
  const counts: Record<string, number> = {};
  for (const x of rows) counts[x.label] = (counts[x.label] ?? 0) + 1;
  const people = new Map<number, { id: number; name: string | null; deletes: number }>();
  for (const x of rows) if (x.deletedBy) { const p = people.get(x.deletedBy.id) ?? { ...x.deletedBy, deletes: 0 }; p.deletes++; people.set(p.id, p); }
  return { rows, counts, byPerson: [...people.values()].sort((a, b) => b.deletes - a.deletes), days };
}
