// Holidays in Autotask: read them, set up a year, change one, and remind when next year is missing.
// Entities (checked live, 2026-12-23): Holidays {holidayDate, holidayName ≤ 100, holidaySetID} and HolidaySets support
// create / update / delete, but only under their set (/HolidaySets/{id}/Holidays): POST /Holidays answers 404. InternalLocations.holidaySetId says which set a location uses (0 = none, read-only here).

import type { AutotaskHttpClient } from '../services/autotask-http.js';
import type { NotifyEvent } from '../services/notifier.js';
import { asDate, nameForYear, planYear, uniqueName, weekdayName, type HolidayEntry, type PlanOptions, type YearPlan } from './rules.js';

type Http = Pick<AutotaskHttpClient, 'query' | 'childCreate' | 'childUpdate' | 'childDelete'>;
type Row = Record<string, any>;
const ALL = [{ op: 'gte' as const, field: 'id', value: 0 }];
const MAX_YEARS_AHEAD = 5;

export interface HolidaySet { id: number; name: string; description: string | null; locations: string[]; isDefault: boolean }
export interface HolidayData { sets: HolidaySet[]; holidays: HolidayEntry[]; locationsWithoutSet: string[] }

/** Everything holiday-related, in three small reads. `fresh` skips the reference cache (before and after a write). */
export async function loadHolidays(http: Http, fresh = false): Promise<HolidayData> {
  const o = fresh ? { noCache: true } : {};
  const sets = await http.query<Row>('HolidaySets', ALL, { ...o, maxRecords: 500 });
  // Autotask returns at most 500 rows a call, by id.
  const rows: Row[] = [];
  for (let after = -1; ;) {
    const page = await http.query<Row>('Holidays', [{ op: 'gt', field: 'id', value: after }], { ...o, maxRecords: 500 });
    rows.push(...page);
    if (page.length < 500) break;
    after = Math.max(...page.map((x) => Number(x.id)));
  }
  const places = await http.query<Row>('InternalLocations', ALL, { ...o, maxRecords: 500 });
  const setOf = (l: Row) => Number(l.holidaySetId ?? l.holidaySetID ?? 0);
  return {
    sets: sets.map((s) => {
      const at = places.filter((l) => setOf(l) === Number(s.id));
      return { id: Number(s.id), name: String(s.holidaySetName ?? ''), description: s.holidaySetDescription || null, locations: at.map((l) => String(l.name)), isDefault: at.some((l) => l.isDefault === true) };
    }),
    holidays: rows.flatMap((h) => {
      const date = asDate(h.holidayDate);
      return date ? [{ id: Number(h.id), setId: Number(h.holidaySetID), date, name: String(h.holidayName ?? '') }] : [];
    }).sort((a, b) => a.date.localeCompare(b.date)),
    locationsWithoutSet: places.filter((l) => !setOf(l)).map((l) => String(l.name)),
  };
}

/** The set to use when none is named: the default location's, else the only one in use. */
export function defaultSet(d: HolidayData): HolidaySet | null {
  const used = d.sets.filter((s) => s.locations.length);
  return d.sets.find((s) => s.isDefault) ?? (used.length === 1 ? used[0]! : d.sets.length === 1 ? d.sets[0]! : null);
}

function pickSet(d: HolidayData, id: unknown): { set: HolidaySet } | { error: string } {
  const choices = d.sets.map((s) => `${s.id} "${s.name}"`).join(', ') || 'none';
  if (id != null) { const set = d.sets.find((s) => s.id === Number(id)); return set ? { set } : { error: `There is no holiday set ${id}. Sets: ${choices}.` }; }
  const set = defaultSet(d);
  return set ? { set } : { error: `Say which holiday set (holidaySetID). Sets: ${choices}.` };
}

export async function listHolidays(http: Http, a: { year?: number; from?: string; to?: string; holidaySetID?: number }, now = new Date()): Promise<Row> {
  const d = await loadHolidays(http);
  if (a.holidaySetID != null && !d.sets.some((s) => s.id === Number(a.holidaySetID))) return { status: 'not_found', ...pickSet(d, a.holidaySetID) };
  const from = a.from != null ? asDate(a.from) : `${a.year ?? now.getUTCFullYear()}-01-01`;
  const to = a.to != null ? asDate(a.to) : a.from != null && a.year == null ? '9999-12-31' : `${a.year ?? now.getUTCFullYear()}-12-31`;
  if (!from || !to || from > to) return { status: 'validation_failed', error: 'from and to must be dates (YYYY-MM-DD), from first.' };
  const main = defaultSet(d);
  const sets = d.sets.filter((s) => a.holidaySetID == null || s.id === Number(a.holidaySetID)).map((s) => {
    const mine = d.holidays.filter((h) => h.setId === s.id);
    const count: Record<string, number> = {};
    for (const h of mine) count[h.date.slice(0, 4)] = (count[h.date.slice(0, 4)] ?? 0) + 1;
    return {
      holidaySetID: s.id, name: s.name, inUse: s.locations.length > 0, isDefault: s.id === main?.id, usedBy: s.locations,
      holidays: mine.filter((h) => h.date >= from && h.date <= to).map((h) => ({ id: h.id, name: h.name, date: h.date, weekday: weekdayName(h.date) })),
      holidaysPerYear: count,
    };
  });
  return { status: 'ok', from, to, defaultHolidaySetID: main?.id ?? null, sets, locationsWithoutSet: d.locationsWithoutSet, missing: missingHolidays(d, [now.getUTCFullYear(), now.getUTCFullYear() + 1]) };
}

export interface Missing { year: number; holidaySetID: number; set: string; holidays: string[] }
/** Per set in use: the holidays of the last year entered that `years` don't have yet. */
export function missingHolidays(d: HolidayData, years: number[]): Missing[] {
  const out: Missing[] = [];
  for (const s of d.sets.filter((x) => x.locations.length)) for (const year of years) {
    const p = planYear(d.holidays, { year, setId: s.id });
    // Next year's New Year's Day is entered with this year, but this year isn't incomplete without it.
    const list = p.create.filter((r) => r.date.startsWith(`${year}-`) && r.holiday !== `New Year's Day ${year + 1}`).map((r) => `${r.holiday ?? r.name} (${r.date})`);
    if (list.length) out.push({ year, holidaySetID: s.id, set: s.name, holidays: list });
  }
  return out;
}

export interface SetupArgs extends Omit<PlanOptions, 'setId'> { holidaySetID?: number; dryRun?: boolean; planHash?: string }

/** Preview a year (default), or write exactly the previewed rows (dryRun false + the preview's planHash). */
export async function setupYear(http: Http, a: SetupArgs, now = new Date()): Promise<Row> {
  const thisYear = now.getUTCFullYear();
  const year = a.year == null ? thisYear + 1 : Number(a.year);
  if (!Number.isInteger(year) || year < thisYear || year > thisYear + MAX_YEARS_AHEAD) return { status: 'validation_failed', detail: `year must be ${thisYear}–${thisYear + MAX_YEARS_AHEAD}.` };
  const d = await loadHolidays(http, true);
  const picked = pickSet(d, a.holidaySetID);
  if ('error' in picked) return { status: 'validation_failed', detail: picked.error };
  const { set } = picked;
  const plan: YearPlan = planYear(d.holidays, {
    year, setId: set.id, ...(a.sourceYear != null ? { sourceYear: Number(a.sourceYear) } : {}), ...(a.naming ? { naming: a.naming } : {}),
    ...(Array.isArray(a.changes) ? { changes: a.changes } : {}), ...(Array.isArray(a.add) ? { add: a.add } : {}),
  });
  const { hash, setId: _s, ...shown } = plan;
  const base = { ...shown, holidaySetID: set.id, set: set.name, usedBy: set.locations, planHash: hash };
  if (plan.problems.length) return { status: 'validation_failed', detail: plan.problems.join(' '), ...base };
  if (!plan.create.length) return { status: 'nothing_to_add', ...base };
  if (a.dryRun !== false) return { status: 'dry_run', ...base };
  if (a.planHash !== hash) return { status: 'plan_changed', detail: a.planHash ? 'The list is not the one that was previewed (another list, or the holidays changed meanwhile). Nothing was written; show this one.' : 'Nothing was written: pass the planHash of the preview the user approved.', ...base };

  const created: Row[] = [], failed: Row[] = [];
  for (const r of plan.create) {
    try {
      const id = await http.childCreate('HolidaySets', set.id, 'Holidays', { holidaySetID: set.id, holidayName: r.name, holidayDate: `${r.date}T00:00:00Z` });
      created.push({ id, name: r.name, date: r.date });
    } catch (e) {
      // Stop at the first refusal: the next would most likely fail the same way. Running it again adds only what is missing.
      failed.push({ name: r.name, date: r.date, error: e instanceof Error ? e.message : String(e) });
      break;
    }
  }
  // Read back: Autotask must show the same day (a time zone shift would move it).
  let verified: boolean | null = null; const wrong: Row[] = [];
  if (created.length) try {
    const after = new Map((await loadHolidays(http, true)).holidays.map((h) => [h.id, h]));
    for (const c of created) { const h = after.get(Number(c.id)); if (!h || h.date !== c.date || h.setId !== set.id) wrong.push({ ...c, found: h ? h.date : null }); }
    verified = wrong.length === 0;
  } catch { /* the writes stand; verified stays null */ }
  return { ...base, status: failed.length ? (created.length ? 'partial' : 'failed') : 'created', created, failed, notWritten: plan.create.slice(created.length + failed.length).map((r) => r.name), verified, ...(wrong.length ? { wrong } : {}) };
}

/** Create, change or delete one holiday; checks what Autotask would refuse (name used, bad date) or silently double up. */
export async function saveHoliday(http: Http, a: { id?: number; name?: string; date?: string; holidaySetID?: number }): Promise<Row> {
  const d = await loadHolidays(http, true);
  const cur = a.id != null ? d.holidays.find((h) => h.id === Number(a.id)) : null;
  if (a.id != null && !cur) return { status: 'not_found', detail: `There is no holiday ${a.id}.` };
  const picked = cur && a.holidaySetID == null ? { set: d.sets.find((s) => s.id === cur.setId) ?? { id: cur.setId, name: String(cur.setId) } } : pickSet(d, a.holidaySetID);
  if ('error' in picked) return { status: 'validation_failed', detail: picked.error };
  const date = a.date === undefined && cur ? cur.date : asDate(a.date);
  if (!date) return { status: 'validation_failed', detail: `"${a.date ?? ''}" is not a date (YYYY-MM-DD).` };
  const name = a.name === undefined && cur ? cur.name : String(a.name ?? '').trim();
  if (!name || name.length > 100) return { status: 'validation_failed', detail: 'A holiday needs a name of 1–100 characters.' };
  const next = { holidaySetID: picked.set.id, holidayName: name, holidayDate: date };
  const others = d.holidays.filter((h) => h.id !== cur?.id);
  const sameDay = others.find((h) => h.setId === picked.set.id && h.date === date);
  if (!cur && sameDay && sameDay.name.toLowerCase() === name.toLowerCase()) return { status: 'already_there', holiday: sameDay };
  if (sameDay) return { status: 'validation_failed', detail: `${date} is already "${sameDay.name}" in the set "${picked.set.name}".` };
  if (others.some((h) => h.name.toLowerCase() === name.toLowerCase())) {
    const taken = new Set(others.map((h) => h.name.toLowerCase()));
    const y = date.slice(0, 4);
    return { status: 'validation_failed', detail: `The name "${name}" is already used; Autotask needs every holiday name to be unique. Try "${uniqueName(nameForYear(name, Number(y)), taken)}".` };
  }
  if (cur && cur.name === name && cur.date === date && cur.setId === picked.set.id) return { status: 'no_change', holiday: cur };
  const body = { ...next, holidayDate: `${date}T00:00:00Z` };
  let id: number;
  if (cur) {
    id = cur.id;
    const patch: Row = {};
    if (cur.name !== name) patch.holidayName = name;
    if (cur.date !== date) patch.holidayDate = body.holidayDate;
    if (cur.setId !== picked.set.id) patch.holidaySetID = picked.set.id;
    await http.childUpdate('HolidaySets', cur.setId, 'Holidays', id, patch);
  } else id = await http.childCreate('HolidaySets', picked.set.id, 'Holidays', body);
  let verified: boolean | null = null;
  try { const h = (await loadHolidays(http, true)).holidays.find((x) => x.id === id); verified = !!h && h.date === date && h.name === name && h.setId === picked.set.id; } catch { /* written; not read back */ }
  return { status: cur ? 'updated' : 'created', holiday: { id, name, date, weekday: weekdayName(date), holidaySetID: picked.set.id, set: picked.set.name }, ...(cur ? { before: { name: cur.name, date: cur.date, holidaySetID: cur.setId } } : {}), verified };
}

export async function deleteHoliday(http: Http, id: number): Promise<Row> {
  const cur = (await loadHolidays(http, true)).holidays.find((h) => h.id === Number(id));
  if (!cur) return { status: 'not_there', detail: `There is no holiday ${id}; nothing deleted.` };
  await http.childDelete('HolidaySets', cur.setId, 'Holidays', cur.id);
  let verified: boolean | null = null;
  try { verified = !(await loadHolidays(http, true)).holidays.some((h) => h.id === cur.id); } catch { /* deleted; not read back */ }
  return { status: 'deleted', holiday: { ...cur, weekday: weekdayName(cur.date) }, verified };
}

/** The dates people are off, for the project scheduler: one set, from a day onward, and the last year it has entries for. */
export async function holidayDates(http: Http, from: string, holidaySetID?: number): Promise<{ set: string; dates: string[]; enteredThrough: number | null }> {
  const d = await loadHolidays(http);
  const picked = pickSet(d, holidaySetID);
  if ('error' in picked) throw new Error(picked.error);
  const mine = d.holidays.filter((h) => h.setId === picked.set.id);
  // A year counts as entered once it has more than New Year's Day, which is added with the year before it.
  const years = mine.filter((h) => h.date.slice(5) > '01-03').map((h) => Number(h.date.slice(0, 4)));
  return { set: picked.set.name, dates: mine.filter((h) => h.date >= from).map((h) => h.date), enteredThrough: years.length ? Math.max(...years) : null };
}

// ── reminder ────────────────────────────────────────────────────────────────

/**
 * What to look for today, and the reminder's period (one message per period): next year from October, monthly, then
 * weekly in December; this year in January, weekly. Otherwise nothing, so no Autotask calls.
 */
export function reminderDue(now: Date): { year: number; period: string } | null {
  const y = now.getUTCFullYear(), m = now.getUTCMonth() + 1, week = Math.floor((now.getUTCDate() - 1) / 7);
  if (m === 1) return { year: y, period: `${y}-01-w${week}` };
  if (m === 12) return { year: y + 1, period: `${y}-12-w${week}` };
  return m >= 10 ? { year: y + 1, period: `${y}-${m}` } : null;
}

export function reminderEvent(m: Missing[], period: string, now: Date): NotifyEvent {
  const year = m[0]!.year;
  return {
    type: 'holidays.missing', severity: 'warning', title: `${year} holidays are not all in Autotask`,
    detail: m.map((x) => `${x.set}: ${x.holidays.join(', ')}`).join('\n') + `\nAutotask doesn't carry holidays over. Ask your AI client to "set up the ${year} holidays" (autotask_setup_holiday_year), check the list, and approve it.`,
    fields: { year: String(year), missing: String(m.reduce((n, x) => n + x.holidays.length, 0)) }, at: now.toISOString(), dedupeKey: `holidays.missing:${period}`,
  };
}
