// Staff activity, per person and business day: what they did in Autotask (from the mirror — time entries, ticket
// notes, tickets created, tasks completed, ticket-history changes) and, when Entra sign-ins are in use, when they
// signed in to Autotask. Postgres only, no Autotask calls.
//
// People = active Autotask resources that are not API users (licenseType 7), not the system account (4), and not
// marked as automation in the actor registry. Sign-ins match a person by email / email2 / email3 / userName.
// An idle day = a business day (Mon–Fri in the business time zone; public holidays and leave are NOT known) with no
// recorded action — and, when sign-ins are used, no successful sign-in. Absence of activity in Autotask is not proof
// that nobody worked: phone calls, on-site work and other tools don't show here.

import type { Queryable } from '../admin/store.js';
import { DEFAULT_SCHEDULE, localDayHour, type BusinessSchedule } from '../bulk/schedule.js';
import { parseRegistry, SYSTEM_RESOURCE_ID } from '../utils/actor-classify.js';
import { settingValue } from '../admin/settings.js';
import type { StaffSource } from './signins.js';

const API_USER_LICENSE = 7;

export interface Person { id: number; name: string; email: string | null; keys: string[] }
export type ActionRow = { who: string; day: string; kind: string; n: number; first: Date | string; last: Date | string };
export type SignInDayRow = { upn: string; day: string; ok: number; failed: number; first: Date | string | null; last: Date | string | null };

export interface StaffDay {
  date: string; business: boolean;
  actions: number; byKind: Record<string, number>; firstAction: string | null; lastAction: string | null;
  signIns: number; failedSignIns: number; firstSignIn: string | null; lastSignIn: string | null;
}
export interface StaffPerson {
  resourceId: number; name: string; email: string | null;
  businessDays: number; activeDays: number; signedInDays: number;
  /** Business days with no action (and, with sign-ins, no successful sign-in). */
  idleDays: number; idleDates: string[];
  /** Business days signed in with no recorded action (sign-ins only). */
  signedInNoActionDays: number;
  lastAction: string | null; lastSignIn: string | null;
  days: StaffDay[];
}
export interface StaffReport {
  from: string; to: string; days: number; timeZone: string; source: StaffSource; usesSignIns: boolean;
  businessDates: string[]; people: StaffPerson[];
  /** Sign-ins whose account matched no person (fix their email in Autotask, or it's not staff). */
  unmatchedSignIns: Array<{ upn: string; signIns: number }>;
  note: string;
}

const iso = (v: Date | string | null | undefined) => (v == null ? null : new Date(v).toISOString());
const localDate = (t: number, tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(t));

/** The local dates of the last `days` days (today included), oldest first, with whether each is a business day. */
export function datesBack(days: number, now: number, s: BusinessSchedule): Array<{ date: string; business: boolean }> {
  const seen = new Map<string, boolean>();
  for (let i = days - 1; i >= 0; i--) {
    const t = now - i * 86_400_000;
    const d = localDate(t, s.tz);
    if (!seen.has(d)) seen.set(d, s.days.includes(localDayHour(new Date(t), s.tz).day));
  }
  return [...seen].map(([date, business]) => ({ date, business }));
}

/** People from the mirror's Resources (pure; tested). */
export function peopleFrom(resources: Array<Record<string, any>>, notPeople: Set<number> = new Set()): Person[] {
  return resources
    .filter((r) => Number(r.licenseType) !== API_USER_LICENSE && Number(r.id) !== SYSTEM_RESOURCE_ID && r.isActive !== false && r.isActive !== 0 && !notPeople.has(Number(r.id)))
    .map((r) => {
      const keys = [r.email, r.email2, r.email3, r.userName].filter((x) => typeof x === 'string' && x.trim()).map((x: string) => x.trim().toLowerCase());
      return { id: Number(r.id), name: `${r.firstName ?? ''} ${r.lastName ?? ''}`.trim() || `#${r.id}`, email: r.email ?? null, keys: [...new Set(keys)] };
    });
}

/** Pure part (tested): rows → report. */
export function staffReportFromRows(people: Person[], actions: ActionRow[], signIns: SignInDayRow[], o: { days: number; now: number; schedule?: BusinessSchedule; source: StaffSource; usesSignIns: boolean }): StaffReport {
  const s = o.schedule ?? DEFAULT_SCHEDULE;
  const dates = datesBack(o.days, o.now, s);
  const byKey = new Map<string, number>();
  for (const p of people) for (const k of p.keys) if (!byKey.has(k)) byKey.set(k, p.id);
  const personOfUpn = (upn: string) => byKey.get(upn) ?? byKey.get(upn.split('@')[0]!);
  const act = new Map<string, ActionRow[]>();
  for (const a of actions) { const k = `${Number(a.who)}|${a.day}`; act.set(k, [...(act.get(k) ?? []), a]); }
  const sig = new Map<string, SignInDayRow[]>();
  const unmatched = new Map<string, number>();
  for (const x of signIns) {
    const id = personOfUpn(x.upn);
    if (id == null) { unmatched.set(x.upn, (unmatched.get(x.upn) ?? 0) + x.ok + x.failed); continue; }
    const k = `${id}|${x.day}`; sig.set(k, [...(sig.get(k) ?? []), x]);
  }
  const minIso = (vs: Array<string | null>) => vs.filter(Boolean).sort()[0] ?? null;
  const maxIso = (vs: Array<string | null>) => vs.filter(Boolean).sort().pop() ?? null;
  const out = people.map((p): StaffPerson => {
    const days = dates.map(({ date, business }): StaffDay => {
      const a = act.get(`${p.id}|${date}`) ?? [], g = sig.get(`${p.id}|${date}`) ?? [];
      const byKind: Record<string, number> = {};
      for (const x of a) byKind[x.kind] = (byKind[x.kind] ?? 0) + Number(x.n);
      return {
        date, business, actions: a.reduce((n, x) => n + Number(x.n), 0), byKind,
        firstAction: minIso(a.map((x) => iso(x.first))), lastAction: maxIso(a.map((x) => iso(x.last))),
        signIns: g.reduce((n, x) => n + Number(x.ok), 0), failedSignIns: g.reduce((n, x) => n + Number(x.failed), 0),
        firstSignIn: minIso(g.map((x) => iso(x.first))), lastSignIn: maxIso(g.map((x) => iso(x.last))),
      };
    });
    const biz = days.filter((d) => d.business);
    const idle = biz.filter((d) => !d.actions && (!o.usesSignIns || !d.signIns));
    return {
      resourceId: p.id, name: p.name, email: p.email,
      businessDays: biz.length, activeDays: biz.filter((d) => d.actions > 0).length, signedInDays: biz.filter((d) => d.signIns > 0).length,
      idleDays: idle.length, idleDates: idle.map((d) => d.date),
      signedInNoActionDays: o.usesSignIns ? biz.filter((d) => d.signIns > 0 && !d.actions).length : 0,
      lastAction: maxIso(days.map((d) => d.lastAction)), lastSignIn: maxIso(days.map((d) => d.lastSignIn)),
      days,
    };
  });
  out.sort((a, b) => b.idleDays - a.idleDays || a.activeDays - b.activeDays || a.name.localeCompare(b.name));
  return {
    from: dates[0]?.date ?? '', to: dates[dates.length - 1]?.date ?? '', days: o.days, timeZone: s.tz, source: o.source, usesSignIns: o.usesSignIns,
    businessDates: dates.filter((d) => d.business).map((d) => d.date), people: out,
    unmatchedSignIns: [...unmatched].map(([upn, n]) => ({ upn, signIns: n })).sort((a, b) => b.signIns - a.signIns),
    note: 'Business days are Monday–Friday; public holidays, leave and sick days are not known, so check idle days against them. Work outside Autotask (calls, on-site, other tools) does not show here.'
      + (o.usesSignIns ? ' Microsoft records sign-ins, not sign-outs.' : ''),
  };
}

const EVENTS = [
  ['TimeEntries', 'resourceID', 'createDateTime', 'time entry'],
  ['TicketNotes', 'creatorResourceID', 'createDateTime', 'ticket note'],
  ['Tickets', 'creatorResourceID', 'createDate', 'ticket created'],
  ['Tasks', 'completedByResourceID', 'completedDateTime', 'task completed'],
] as const;

export async function staffReport(db: Queryable, tenant: string, o: { days?: number; source: StaffSource; usesSignIns: boolean; schedule?: BusinessSchedule; now?: number }): Promise<StaffReport> {
  const s = o.schedule ?? DEFAULT_SCHEDULE, now = o.now ?? Date.now(), days = o.days ?? 30;
  const res = await db.query<{ data: Record<string, any> }>(`SELECT data FROM shadow_record WHERE entity = 'Resources' AND deleted_at IS NULL`);
  if (!res.rows.length) throw new Error('The mirror has no Resources yet — the Postgres shadow must sync Resources first.');
  let notPeople = new Set<number>();
  try { notPeople = new Set([...parseRegistry(settingValue<string[]>('actors.registry'))].filter(([, e]) => e.type !== 'human').map(([id]) => id)); } catch { /* no registry */ }
  const people = peopleFrom(res.rows.map((r) => r.data), notPeople);
  const ids = people.map((p) => String(p.id));
  const from = new Date(now - (days + 1) * 86_400_000).toISOString(), to = new Date(now + 60_000).toISOString();
  const union = EVENTS.map(([entity, who, when, kind]) => `
      SELECT data->>'${who}' AS who, (data->>'${when}')::timestamptz AS ts, '${kind}' AS kind FROM shadow_record
       WHERE entity = '${entity}' AND deleted_at IS NULL AND data->>'${who}' = ANY($4::text[]) AND data->>'${when}' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'`).join('\n      UNION ALL');
  const actions = ids.length ? (await db.query<ActionRow>(`
    WITH ev AS (${union}
      UNION ALL
      SELECT resource_id::text, occurred_at, 'ticket change' FROM audit_event WHERE resource_id::text = ANY($4::text[]) AND NOT system_generated
    )
    SELECT who, to_char(ts AT TIME ZONE $1, 'YYYY-MM-DD') AS day, kind, count(*)::int AS n, min(ts) AS first, max(ts) AS last
      FROM ev WHERE ts >= $2 AND ts < $3 GROUP BY 1, 2, 3`, [s.tz, from, to, ids])).rows : [];
  const signIns = o.usesSignIns ? (await db.query<SignInDayRow>(`
    SELECT upn, to_char(at AT TIME ZONE $2, 'YYYY-MM-DD') AS day, count(*) FILTER (WHERE success)::int AS ok, count(*) FILTER (WHERE NOT success)::int AS failed,
           min(at) FILTER (WHERE success) AS first, max(at) FILTER (WHERE success) AS last
      FROM staff_signin WHERE tenant = $1 AND at >= $3 AND at < $4 GROUP BY 1, 2`, [tenant, s.tz, from, to])).rows : [];
  return staffReportFromRows(people, actions, signIns, { days, now, schedule: s, source: o.source, usesSignIns: o.usesSignIns });
}

/** One CSV row per person and day (the evidence export). */
export function staffCsvRows(r: StaffReport): Array<Record<string, unknown>> {
  const local = (v: string | null) => (v ? new Intl.DateTimeFormat('en-GB', { timeZone: r.timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(v)) : '');
  return r.people.flatMap((p) => p.days.map((d) => ({
    person: p.name, resourceId: p.resourceId, date: d.date, businessDay: d.business ? 'yes' : 'no',
    actions: d.actions, timeEntries: d.byKind['time entry'] ?? 0, ticketNotes: d.byKind['ticket note'] ?? 0, ticketChanges: d.byKind['ticket change'] ?? 0,
    ticketsCreated: d.byKind['ticket created'] ?? 0, tasksCompleted: d.byKind['task completed'] ?? 0,
    firstAction: local(d.firstAction), lastAction: local(d.lastAction),
    ...(r.usesSignIns ? { signIns: d.signIns, failedSignIns: d.failedSignIns, firstSignIn: local(d.firstSignIn), lastSignIn: local(d.lastSignIn) } : {}),
    timeZone: r.timeZone,
  })));
}
