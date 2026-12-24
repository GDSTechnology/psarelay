// Holiday dates and names (pure: no Autotask calls).
//
// Autotask holidays are single days in a holiday set. Nothing carries over: each year needs its own entries, and every
// name must be unique. This works out next year's entries from the last year entered:
//   - each entry is recognised by its DATE (names are free text: "LDay-2026", "4th-day-2026"), including a weekend
//     holiday entered on its observed day (Saturday → Friday, Sunday → Monday);
//   - its new date comes from that holiday's rule (last Monday of May…), its new name from the old one with the new year;
//   - what no rule recognises (a company day, a moved date) is never guessed: it is listed for a person to decide.
// Dates are plain YYYY-MM-DD strings; arithmetic is in UTC so no time zone can shift a day.

import { createHash } from 'node:crypto';

export interface HolidayEntry { id: number; setId: number; date: string; name: string }

const DAY = 86_400_000;
const ymd = (t: number) => new Date(t).toISOString().slice(0, 10);
const at = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d);
const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
export const addDays = (date: string, n: number) => ymd(Date.parse(`${date}T00:00:00Z`) + n * DAY);
export const weekdayName = (date: string) => ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][weekday(date)]!;

/** A real calendar date in YYYY-MM-DD (a time part is dropped), else null. "2027-02-30" is null. */
export function asDate(v: unknown): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})(?:T.*)?$/.exec(String(v ?? '').trim());
  if (!m) return null;
  const t = Date.parse(`${m[1]}T00:00:00Z`);
  return Number.isFinite(t) && ymd(t) === m[1] ? m[1]! : null;
}

const nth = (y: number, m: number, dow: number, n: number) => ymd(at(y, m, 1 + ((dow - new Date(at(y, m, 1)).getUTCDay() + 7) % 7) + (n - 1) * 7));
const last = (y: number, m: number, dow: number) => { const e = at(y, m + 1, 0); return ymd(e - ((new Date(e).getUTCDay() - dow + 7) % 7) * DAY); };

/** Easter Sunday (Gregorian, Meeus/Jones/Butcher). */
function easter(y: number): string {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), n = h + l - 7 * m + 114;
  return ymd(at(y, Math.floor(n / 31), (n % 31) + 1));
}

export interface HolidayRule {
  key: string;
  label: string;
  /** Name of a new entry when there is no earlier one to follow: "<slug>-2027". */
  slug: string;
  date: (year: number) => string;
  /** A fixed date that moves off a weekend. The two "eves" don't: the day they would move to is often taken. */
  observed?: boolean;
}

/** US federal holidays plus the usual company days. */
export const HOLIDAY_RULES: HolidayRule[] = [
  { key: 'new-years-day', label: "New Year's Day", slug: 'New-Year-Day', date: (y) => ymd(at(y, 1, 1)), observed: true },
  { key: 'mlk-day', label: 'Martin Luther King Jr. Day', slug: 'MLK-Day', date: (y) => nth(y, 1, 1, 3) },
  { key: 'presidents-day', label: "Presidents' Day", slug: 'Presidents-Day', date: (y) => nth(y, 2, 1, 3) },
  { key: 'good-friday', label: 'Good Friday', slug: 'Good-Friday', date: (y) => addDays(easter(y), -2) },
  { key: 'memorial-day', label: 'Memorial Day', slug: 'Memorial-Day', date: (y) => last(y, 5, 1) },
  { key: 'juneteenth', label: 'Juneteenth', slug: 'Juneteenth-Day', date: (y) => ymd(at(y, 6, 19)), observed: true },
  { key: 'independence-day', label: 'Independence Day', slug: 'Independence-Day', date: (y) => ymd(at(y, 7, 4)), observed: true },
  { key: 'labor-day', label: 'Labor Day', slug: 'Labor-Day', date: (y) => nth(y, 9, 1, 1) },
  { key: 'columbus-day', label: "Columbus / Indigenous Peoples' Day", slug: 'Columbus-Day', date: (y) => nth(y, 10, 1, 2) },
  { key: 'veterans-day', label: 'Veterans Day', slug: 'Veterans-Day', date: (y) => ymd(at(y, 11, 11)), observed: true },
  { key: 'thanksgiving', label: 'Thanksgiving Day', slug: 'Thanksgiving-Day', date: (y) => nth(y, 11, 4, 4) },
  { key: 'day-after-thanksgiving', label: 'Day after Thanksgiving', slug: 'Thanksgiving-Friday', date: (y) => addDays(nth(y, 11, 4, 4), 1) },
  { key: 'christmas-eve', label: 'Christmas Eve', slug: 'Christmas-Eve', date: (y) => ymd(at(y, 12, 24)) },
  { key: 'christmas-day', label: 'Christmas Day', slug: 'Christmas-Day', date: (y) => ymd(at(y, 12, 25)), observed: true },
  { key: 'new-years-eve', label: "New Year's Eve", slug: 'New-Year-Eve', date: (y) => ymd(at(y, 12, 31)) },
];
const ruleOf = (key: string) => HOLIDAY_RULES.find((r) => r.key === key);

/** The day a rule's holiday is taken: Saturday → Friday, Sunday → Monday for the ones that move. */
export function observedDate(rule: HolidayRule, year: number): string {
  const d = rule.date(year);
  if (!rule.observed) return d;
  const w = weekday(d);
  return w === 6 ? addDays(d, -1) : w === 0 ? addDays(d, 1) : d;
}

/**
 * Which holiday an entry is, and the holiday's own year (New Year's Day 2028 taken on 2027-12-31 is 2028).
 * Two dates are ambiguous when the holiday after them falls on a Saturday: Friday 24 December is Christmas Eve or
 * Christmas observed, Friday 31 December is New Year's Eve or New Year's Day observed. It is the eve when the name
 * says so or the set also has the day itself.
 */
export function identify(e: Pick<HolidayEntry, 'date' | 'name'>, sameSet: Array<Pick<HolidayEntry, 'date'>>): { key: string; year: number } | null {
  const y = Number(e.date.slice(0, 4));
  for (const [eve, day, dy] of [['christmas-eve', 'christmas-day', y], ['new-years-eve', 'new-years-day', y + 1]] as const) {
    const r = ruleOf(day)!;
    if (ruleOf(eve)!.date(y) !== e.date || observedDate(r, dy) !== e.date) continue;
    const isEve = /eve/i.test(e.name) || sameSet.some((x) => x.date === r.date(dy));
    return isEve ? { key: eve, year: y } : { key: day, year: dy };
  }
  for (const r of HOLIDAY_RULES) if (r.date(y) === e.date) return { key: r.key, year: y };
  for (const r of HOLIDAY_RULES) if (observedDate(r, y) === e.date) return { key: r.key, year: y };
  return null;
}

/** "Mem-Day-2026" → "Mem-Day-2027"; a name with no 4-digit year gets the year added. */
export function nameForYear(name: string, year: number): string {
  const m = [...name.matchAll(/(?<!\d)(?:19|20)\d{2}(?!\d)/g)].pop();
  if (!m) return `${name.trim()}-${year}`;
  return name.slice(0, m.index) + year + name.slice(m.index! + 4);
}

const norm = (s: string) => s.trim().toLowerCase();
/** The name, or the name with -2, -3… when it is taken (Autotask refuses a name used before). `taken` holds lower-case names. */
export function uniqueName(name: string, taken: Set<string>): string {
  let n = name.trim();
  for (let i = 2; taken.has(norm(n)); i++) n = `${name.trim()}-${i}`;
  return n;
}

export interface PlannedHoliday {
  holiday: string | null; name: string; date: string; weekday: string;
  /** Last year's entry this one follows. */
  from: { name: string; date: string } | null;
  note: string | null;
}
export interface YearPlan {
  year: number; setId: number; sourceYear: number | null;
  create: PlannedHoliday[];
  alreadyThere: Array<{ holiday: string | null; name: string; date: string; note: string | null }>;
  needsDecision: Array<{ name: string; date: string | null; why: string }>;
  leftOut: string[];
  problems: string[];
  hash: string;
}
export interface PlanOptions {
  year: number; setId: number;
  /** Year to follow. Default: the latest year before `year` with entries. */
  sourceYear?: number;
  /** keep = your own names with the new year; standard = "Memorial-Day-2027". */
  naming?: 'keep' | 'standard';
  /** Per holiday (key, label or last year's name): another date or name, or leave it out. */
  changes?: Array<{ holiday: string; date?: string; name?: string; skip?: boolean }>;
  /** Extra days. */
  add?: Array<{ name: string; date: string }>;
}

/** Next year's entries for one set, from what is entered now. `all` = every holiday of every set (names are unique across sets). */
export function planYear(all: HolidayEntry[], o: PlanOptions): YearPlan {
  const mine = all.filter((h) => h.setId === o.setId).sort((a, b) => a.date.localeCompare(b.date));
  const yearOf = (d: string) => Number(d.slice(0, 4));
  const years = [...new Set(mine.map((h) => yearOf(h.date)))].filter((y) => y < o.year);
  const sourceYear = o.sourceYear ?? (years.length ? Math.max(...years) : null);
  const p: YearPlan = { year: o.year, setId: o.setId, sourceYear, create: [], alreadyThere: [], needsDecision: [], leftOut: [], problems: [], hash: '' };

  // What the set already has, by holiday: "independence-day:2027" → entry.
  const known = new Map<string, HolidayEntry>();
  for (const h of mine) { const id = identify(h, mine); if (id) known.set(`${id.key}:${id.year}`, h); }

  const changes = (o.changes ?? []).map((c) => ({ ...c, used: false }));
  const changeFor = (...names: Array<string | undefined>) => {
    const c = changes.find((x) => names.some((n) => n && norm(n) === norm(String(x.holiday ?? ''))));
    if (c) c.used = true;
    return c;
  };
  const taken = new Set(all.map((h) => norm(h.name)));
  const dates = new Map<string, string>(mine.map((h) => [h.date, h.name]));
  const put = (row: PlannedHoliday, explicitName: boolean) => {
    if (row.name.length > 100) { p.problems.push(`"${row.name}" is ${row.name.length} characters; Autotask allows 100.`); return; }
    const there = dates.get(row.date);
    if (there) { p.needsDecision.push({ name: row.name, date: row.date, why: `${row.date} (${row.weekday}) is already "${there}" in this set. Give it another date, or leave it out.` }); return; }
    if (taken.has(norm(row.name))) {
      if (explicitName) { p.problems.push(`The name "${row.name}" is already used; Autotask needs every holiday name to be unique.`); return; }
      const n = uniqueName(row.name, taken);
      row.note = [row.note, `"${row.name}" is already used, so "${n}"`].filter(Boolean).join('; ');
      row.name = n;
    }
    taken.add(norm(row.name)); dates.set(row.date, row.name);
    p.create.push(row);
  };

  const source = sourceYear == null ? [] : mine.filter((h) => yearOf(h.date) === sourceYear);
  const wanted = new Map<string, HolidayEntry>(); // "<key>:<holiday's year>" → the entry it follows
  const unknown: HolidayEntry[] = [];
  for (const h of source) {
    const id = identify(h, mine);
    if (!id) { unknown.push(h); continue; }
    if (id.key === 'new-years-day') continue;
    wanted.set(`${id.key}:${o.year}`, h);
  }
  // New Year's Day is entered with the year before it: a year's list has its own and the next one.
  const newYear = [...known.entries()].filter(([k, h]) => k.startsWith('new-years-day:') && h.date < `${o.year + 1}-01-01` && sourceYear != null && yearOf(h.date) >= sourceYear).map(([, h]) => h).pop();
  if (newYear) { wanted.set(`new-years-day:${o.year}`, newYear); wanted.set(`new-years-day:${o.year + 1}`, newYear); }

  const rows = [...wanted.entries()].map(([k, from]) => {
    const [key, y] = k.split(':') as [string, string];
    const rule = ruleOf(key)!;
    return { k, rule, y: Number(y), from, actual: rule.date(Number(y)), day: observedDate(rule, Number(y)) };
  // A day that can't move goes last, so it is the one to give way when two land on the same date.
  }).sort((a, b) => Number(!a.rule.observed && a.rule.key.endsWith('-eve')) - Number(!b.rule.observed && b.rule.key.endsWith('-eve')) || a.day.localeCompare(b.day));

  for (const r of rows) {
    const label = r.rule.key === 'new-years-day' ? `${r.rule.label} ${r.y}` : r.rule.label;
    const have = known.get(r.k);
    const base = o.naming === 'standard' ? `${r.rule.slug}-${r.y}` : nameForYear(r.from.name, r.y);
    const c = changeFor(r.rule.key === 'new-years-day' ? `new-years-day-${r.y}` : undefined, label, r.rule.key, r.rule.label, r.from.name, base);
    if (have) { p.alreadyThere.push({ holiday: label, name: have.name, date: have.date, note: null }); continue; }
    if (c?.skip) { p.leftOut.push(label); continue; }
    const date = c?.date !== undefined ? asDate(c.date) : r.day;
    if (!date) { p.problems.push(`${label}: "${c?.date}" is not a date (YYYY-MM-DD).`); continue; }
    if (c?.date === undefined && !r.rule.observed && [0, 6].includes(weekday(date))) {
      p.needsDecision.push({ name: base, date, why: `${label} is on a ${weekdayName(date)} in ${r.y}. Give it a date, or leave it out.` });
      continue;
    }
    const moved = c?.date === undefined && date !== r.actual ? `${r.actual} is a ${weekdayName(r.actual)}, so it is taken on ${weekdayName(date)}` : null;
    put({ holiday: label, name: c?.name?.trim() || base, date, weekday: weekdayName(date), from: { name: r.from.name, date: r.from.date }, note: moved }, !!c?.name);
  }
  for (const h of unknown) {
    const c = changeFor(h.name);
    const name = c?.name?.trim() || nameForYear(h.name, o.year);
    if (c?.skip) { p.leftOut.push(h.name); continue; }
    if (c?.date !== undefined) {
      const date = asDate(c.date);
      if (!date) { p.problems.push(`${h.name}: "${c.date}" is not a date (YYYY-MM-DD).`); continue; }
      put({ holiday: null, name, date, weekday: weekdayName(date), from: { name: h.name, date: h.date }, note: null }, !!c.name);
      continue;
    }
    if (taken.has(norm(name))) { const e = all.find((x) => norm(x.name) === norm(name)); if (e && e.setId === o.setId) { p.alreadyThere.push({ holiday: null, name: e.name, date: e.date, note: null }); continue; } }
    p.needsDecision.push({ name, date: null, why: `"${h.name}" (${h.date}, ${weekdayName(h.date)}) is not a holiday with a known rule. Give its ${o.year} date, or leave it out.` });
  }
  for (const a of o.add ?? []) {
    const date = asDate(a?.date), name = String(a?.name ?? '').trim();
    if (!date || !name) { p.problems.push(`Extra day ${JSON.stringify(a)}: needs a name and a date (YYYY-MM-DD).`); continue; }
    if (dates.get(date) && norm(dates.get(date)!) === norm(name)) { p.alreadyThere.push({ holiday: null, name, date, note: null }); continue; }
    put({ holiday: null, name, date, weekday: weekdayName(date), from: null, note: null }, true);
  }
  for (const c of changes) if (!c.used) p.problems.push(`No holiday "${c.holiday}" in the ${sourceYear ?? 'earlier'} list. Use "add" for a new day.`);
  for (const r of p.create) if (r.date < `${o.year}-01-01` || r.date > `${o.year + 1}-01-02`) p.problems.push(`"${r.name}" is on ${r.date}, outside ${o.year}.`);
  if (sourceYear == null && !(o.add ?? []).length) p.problems.push(`This set has no holidays before ${o.year} to follow. List the days with "add".`);

  p.create.sort((a, b) => a.date.localeCompare(b.date));
  p.alreadyThere.sort((a, b) => a.date.localeCompare(b.date));
  p.hash = createHash('sha256').update(JSON.stringify([o.year, o.setId, p.create.map((r) => [r.name, r.date])])).digest('hex').slice(0, 12);
  return p;
}
