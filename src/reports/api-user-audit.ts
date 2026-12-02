// Which Autotask API users are still in use? (console: Actors → API users)
//
// Every integration runs as an API user (Resources.licenseType 7), and each one is a login with access to the whole
// database. This lists them with the last WRITE the mirror has seen from each — records they created or last touched
// (tickets, notes, time entries, tasks, projects, to-dos, service calls, companies) and ticket-history changes in the
// audit ledger — from Postgres only, no Autotask calls.
//
// Writes only: the API does not say who READ what. An integration that only reads (a reporting tool, a sync that
// pulls) shows "no writes seen" while busy — check Autotask's API Activity By Hour report (Admin → Extensions &
// Integrations) before deactivating anything. The mirror's history window limits how far back "never" reaches.

import type { Queryable } from '../admin/store.js';
import { SYSTEM_RESOURCE_ID, parseRegistry } from '../utils/actor-classify.js';
import { settingValue } from '../admin/settings.js';

export const API_USER_LICENSE = 7;

/** Where a write is seen: entity, resource field, date field, label. */
const SOURCES: Array<[entity: string, who: string, when: string, label: string]> = [
  ['Tickets', 'creatorResourceID', 'createDate', 'created a ticket'],
  ['Tickets', 'lastActivityResourceID', 'lastActivityDate', 'updated a ticket'],
  ['TicketNotes', 'creatorResourceID', 'createDateTime', 'added a ticket note'],
  ['TimeEntries', 'creatorUserID', 'createDateTime', 'created a time entry'],
  ['TimeEntries', 'lastModifiedUserID', 'lastModifiedDateTime', 'changed a time entry'],
  ['Tasks', 'creatorResourceID', 'createDateTime', 'created a task'],
  ['Tasks', 'lastActivityResourceID', 'lastActivityDateTime', 'updated a task'],
  ['Projects', 'creatorResourceID', 'createDateTime', 'created a project'],
  ['CompanyToDos', 'creatorResourceID', 'createDateTime', 'created a to-do'],
  ['ServiceCalls', 'creatorResourceID', 'createDateTime', 'created a service call'],
  ['Companies', 'createdByResourceID', 'createDate', 'created a company'],
];

export interface ApiUserActivity {
  resourceId: number; name: string; userName: string | null; email: string | null; isActive: boolean;
  /** This PSArelay's own API user. */
  thisServer: boolean;
  /** Label from the console's actor registry (e.g. the integration's name). */
  label: string | null;
  lastSeen: string | null; lastSeenAs: string | null;
  writes30d: number; writes90d: number;
  verdict: 'active' | 'quiet' | 'no-writes-seen' | 'deactivated';
}

export interface ApiUserAudit {
  accounts: ApiUserActivity[];
  counts: Record<ApiUserActivity['verdict'], number>;
  quietDays: number;
  /** Oldest data the mirror holds (the earliest history window), null = everything. */
  mirrorFrom: string | null;
  note: string;
}

type Row = { who: string; kind: string; last: Date | null; n30: string; n90: string };

/** Pure part (tested). */
export function auditFromRows(
  resources: Array<Record<string, any>>, rows: Row[], o: { mcpApiUserId: number | null; registry: Map<number, { label: string | null }>; quietDays: number; now?: number; mirrorFrom: string | null },
): ApiUserAudit {
  const now = o.now ?? Date.now();
  const by = new Map<number, Row[]>();
  for (const r of rows) { const id = Number(r.who); by.set(id, [...(by.get(id) ?? []), r]); }
  const accounts = resources
    .filter((r) => Number(r.licenseType) === API_USER_LICENSE && Number(r.id) !== SYSTEM_RESOURCE_ID)
    .map((r): ApiUserActivity => {
      const id = Number(r.id);
      const mine = (by.get(id) ?? []).filter((x) => x.last);
      const latest = mine.sort((a, b) => +b.last! - +a.last!)[0];
      const isActive = r.isActive !== false && r.isActive !== 0;
      const last = latest?.last ? new Date(latest.last).toISOString() : null;
      const verdict: ApiUserActivity['verdict'] = !isActive ? 'deactivated' : !last ? 'no-writes-seen' : now - Date.parse(last) > o.quietDays * 86_400_000 ? 'quiet' : 'active';
      return {
        resourceId: id, name: `${r.firstName ?? ''} ${r.lastName ?? ''}`.trim() || r.userName || `#${id}`, userName: r.userName ?? null, email: r.email ?? null, isActive,
        thisServer: id === o.mcpApiUserId, label: o.registry.get(id)?.label ?? null,
        lastSeen: last, lastSeenAs: latest?.kind ?? null,
        writes30d: mine.reduce((n, x) => n + Number(x.n30), 0), writes90d: mine.reduce((n, x) => n + Number(x.n90), 0), verdict,
      };
    });
  const order = { 'no-writes-seen': 0, quiet: 1, active: 2, deactivated: 3 } as const;
  accounts.sort((a, b) => order[a.verdict] - order[b.verdict] || String(a.lastSeen ?? '').localeCompare(String(b.lastSeen ?? '')) || a.name.localeCompare(b.name));
  const counts = { active: 0, quiet: 0, 'no-writes-seen': 0, deactivated: 0 };
  for (const a of accounts) counts[a.verdict]++;
  return {
    accounts, counts, quietDays: o.quietDays, mirrorFrom: o.mirrorFrom,
    note: 'Writes only — Autotask does not say who READ what. An integration that only reads shows "no writes seen" while busy: check Autotask\'s API Activity By Hour report (Admin → Extensions & Integrations) before deactivating an API user.',
  };
}

export async function auditApiUsers(db: Queryable, o: { mcpApiUserId: number | null; quietDays?: number }): Promise<ApiUserAudit> {
  const res = await db.query<{ data: Record<string, any> }>(`SELECT data FROM shadow_record WHERE entity = 'Resources' AND deleted_at IS NULL`);
  if (!res.rows.length) throw new Error('The mirror has no Resources yet — the Postgres shadow must sync Resources first.');
  const resources = res.rows.map((r) => r.data);
  const ids = resources.filter((r) => Number(r.licenseType) === API_USER_LICENSE).map((r) => String(r.id));
  const union = SOURCES.map((_, i) => `
      SELECT data->>($${i * 3 + 2}::text) AS who, (data->>($${i * 3 + 3}::text))::timestamptz AS ts, $${i * 3 + 4}::text AS kind
        FROM shadow_record
       WHERE entity = '${SOURCES[i]![0]}' AND deleted_at IS NULL AND data->>($${i * 3 + 2}::text) = ANY($1::text[])
         AND data->>($${i * 3 + 3}::text) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'`).join('\n      UNION ALL');
  const params: unknown[] = [ids, ...SOURCES.flatMap(([, who, when, label]) => [who, when, label])];
  const sql = `
    WITH ev AS (${union}
      UNION ALL
      SELECT resource_id::text, occurred_at, 'changed a ticket (history)' FROM audit_event WHERE resource_id::text = ANY($1::text[])
    )
    SELECT who, kind, max(ts) AS last,
           count(*) FILTER (WHERE ts > now() - interval '30 days') AS n30,
           count(*) FILTER (WHERE ts > now() - interval '90 days') AS n90
      FROM ev WHERE ts <= now() + interval '1 day' GROUP BY who, kind`;
  const rows = ids.length ? (await db.query<Row>(sql, params)).rows : [];
  const win = await db.query<{ f: Date | null; all: boolean }>(`SELECT min(window_from) AS f, bool_or(window_from IS NULL) AS all FROM shadow_sync_state`).catch(() => ({ rows: [] as Array<{ f: Date | null; all: boolean }> }));
  const mirrorFrom = win.rows[0] && !win.rows[0].all && win.rows[0].f ? new Date(win.rows[0].f).toISOString() : null;
  let registry = new Map<number, { label: string | null }>();
  try { registry = parseRegistry(settingValue<string[]>('actors.registry')); } catch { /* no registry */ }
  return auditFromRows(resources, rows, { mcpApiUserId: o.mcpApiUserId, registry, quietDays: o.quietDays ?? 90, mirrorFrom });
}
