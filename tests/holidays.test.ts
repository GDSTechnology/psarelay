// Holidays: date rules, names, setting up a year (preview → approved hash → write), single edits, the reminder,
// and the project scheduler skipping them. Fake http — asserts what is (and is NOT) written.

import { AutotaskService } from '../src/services/autotask.service';
import { AutotaskToolHandler } from '../src/handlers/tool.handler';
import { TOOL_DEFINITIONS } from '../src/handlers/tool.definitions';
import { Logger } from '../src/utils/logger';
import { HOLIDAY_RULES, asDate, identify, nameForYear, observedDate, planYear, type HolidayEntry } from '../src/holidays/rules';
import { listHolidays, reminderDue, saveHoliday, setupYear } from '../src/holidays/service';
import { checkHolidays } from '../src/holidays/tools';

const NOW = new Date('2026-12-23T15:00:00Z');
const rule = (k: string) => HOLIDAY_RULES.find((r) => r.key === k)!;
const LIST_2026: Array<[string, string]> = [
  ['2026-01-01', 'NewDay-2026'], ['2026-05-25', 'Mem-Day-2026'], ['2026-07-03', '4th-day-2026'], ['2026-09-07', 'LDay-2026'],
  ['2026-11-26', 'Thanks1day-2026'], ['2026-11-27', 'Thanks2Day-2026'], ['2026-12-25', 'Xmas1day-2026'], ['2027-01-01', 'New-Year-Day-2027'],
];
const entries = (l: Array<[string, string]>, setId = 1, from = 100): HolidayEntry[] => l.map(([date, name], i) => ({ id: from + i, setId, date, name }));
const names = (p: { create: Array<{ date: string; name: string }> }) => p.create.map((r) => `${r.date} ${r.name}`);

function fakeHttp(rows: HolidayEntry[], opts: { failOn?: string; shift?: boolean } = {}) {
  const hol = rows.map((h) => ({ id: h.id, holidaySetID: h.setId, holidayDate: `${h.date}T00:00:00.000Z`, holidayName: h.name }));
  return {
    hol,
    query: jest.fn(async (entity: string, filter: any[]) => {
      if (entity === 'HolidaySets') return [{ id: 1, holidaySetName: 'Main', holidaySetDescription: '' }, { id: 2, holidaySetName: 'Old', holidaySetDescription: '' }];
      if (entity === 'InternalLocations') return [{ id: 1, name: 'Head office', holidaySetId: 1, isDefault: true }, { id: 2, name: 'Depot', holidaySetId: 0, isDefault: false }];
      return hol.filter((h) => h.id > filter[0].value).sort((a, b) => a.id - b.id).slice(0, 500);
    }),
    childCreate: jest.fn(async (_p: string, _s: number, _e: string, b: any) => {
      if (opts.failOn && b.holidayName === opts.failOn) throw new Error('HTTP 500: refused');
      const id = 9000 + hol.length; hol.push({ id, ...b, ...(opts.shift ? { holidayDate: '2027-01-02T00:00:00.000Z' } : {}) }); return id;
    }),
    childUpdate: jest.fn(async (_p: string, _s: number, _e: string, id: number, b: any) => { Object.assign(hol.find((h) => h.id === id)!, b); }),
    childDelete: jest.fn(async (_p: string, _s: number, _e: string, id: number) => { hol.splice(hol.findIndex((h) => h.id === id), 1); }),
  } as any;
}

describe('rules', () => {
  test('dates', () => {
    const d = (k: string, y: number) => rule(k).date(y);
    expect([d('memorial-day', 2027), d('labor-day', 2027), d('thanksgiving', 2027), d('day-after-thanksgiving', 2024), d('mlk-day', 2027), d('presidents-day', 2027), d('columbus-day', 2027), d('good-friday', 2027), d('good-friday', 2024)])
      .toEqual(['2027-05-31', '2027-09-06', '2027-11-25', '2024-11-29', '2027-01-18', '2027-02-15', '2027-10-11', '2027-03-26', '2024-03-29']);
  });
  test('Saturday → Friday, Sunday → Monday; a weekday stays', () => {
    expect([observedDate(rule('independence-day'), 2026), observedDate(rule('independence-day'), 2027), observedDate(rule('christmas-day'), 2027), observedDate(rule('christmas-day'), 2025)])
      .toEqual(['2026-07-03', '2027-07-05', '2027-12-24', '2025-12-25']);
    expect(observedDate(rule('new-years-day'), 2028)).toBe('2027-12-31'); // taken in the year before
  });
  test('an entry is recognised by its date, whatever its name', () => {
    expect(identify({ date: '2026-07-03', name: '4th-day-2026' }, [])).toEqual({ key: 'independence-day', year: 2026 });
    expect(identify({ date: '2026-03-04', name: 'Founders' }, [])).toBeNull();
  });
  test('Friday 24 December: the eve when the 25th is there too or the name says so, else Christmas observed', () => {
    expect(identify({ date: '2027-12-24', name: 'Xmas-2027' }, [])).toEqual({ key: 'christmas-day', year: 2027 });
    expect(identify({ date: '2027-12-24', name: 'X-2027' }, [{ date: '2027-12-25' }])).toEqual({ key: 'christmas-eve', year: 2027 });
    expect(identify({ date: '2027-12-24', name: 'CEve2027' }, [])).toEqual({ key: 'christmas-eve', year: 2027 });
    expect(identify({ date: '2027-12-31', name: 'New-Year-Day-2028' }, [])).toEqual({ key: 'new-years-day', year: 2028 });
  });
  test('names keep their form with the new year', () => {
    expect(['Mem-Day-2026', 'CDay2026', 'J3 - 2026', '2026-Mem', 'Labor Day'].map((n) => nameForYear(n, 2027))).toEqual(['Mem-Day-2027', 'CDay2027', 'J3 - 2027', '2027-Mem', 'Labor Day-2027']);
  });
  test('only real dates', () => { expect([asDate('2027-02-30'), asDate('5/31/2027'), asDate('2027-05-31T00:00:00.000Z')]).toEqual([null, null, '2027-05-31']); });
});

describe('planYear', () => {
  test('follows the last year: moved dates, own names, next New Year included, what is there skipped', () => {
    const p = planYear(entries(LIST_2026), { year: 2027, setId: 1 });
    expect(p.problems).toEqual([]);
    expect(names(p)).toEqual(['2027-05-31 Mem-Day-2027', '2027-07-05 4th-day-2027', '2027-09-06 LDay-2027', '2027-11-25 Thanks1day-2027', '2027-11-26 Thanks2Day-2027', '2027-12-24 Xmas1day-2027', '2027-12-31 New-Year-Day-2028']);
    expect(p.alreadyThere).toMatchObject([{ name: 'New-Year-Day-2027', date: '2027-01-01' }]);
    expect(p.create[1]!.note).toMatch(/2027-07-04 is a Sunday/);
  });
  test('the year after that follows on, New Year observed the day before included', () => {
    const all = [...entries(LIST_2026), ...planYear(entries(LIST_2026), { year: 2027, setId: 1 }).create.map((r, i) => ({ id: 500 + i, setId: 1, date: r.date, name: r.name }))];
    expect(planYear(all, { year: 2027, setId: 1 }).create).toEqual([]);
    const p = planYear(all, { year: 2028, setId: 1 });
    expect(names(p)).toEqual(['2028-05-29 Mem-Day-2028', '2028-07-04 4th-day-2028', '2028-09-04 LDay-2028', '2028-11-23 Thanks1day-2028', '2028-11-24 Thanks2Day-2028', '2028-12-25 Xmas1day-2028', '2029-01-01 New-Year-Day-2029']);
    expect(p.alreadyThere.map((x) => x.name)).toEqual(['New-Year-Day-2028']);
  });
  test('standard names; a name used in another set gets a number', () => {
    const other = entries([['2027-05-31', 'memorial-day-2027']], 2, 900);
    const p = planYear([...entries(LIST_2026), ...other], { year: 2027, setId: 1, naming: 'standard' });
    expect(p.create[0]).toMatchObject({ name: 'Memorial-Day-2027-2', date: '2027-05-31' });
    expect(p.create[6]).toMatchObject({ name: 'New-Year-Day-2028' });
  });
  test('never guesses: a company day and a clash go to needsDecision until given a date', () => {
    const l = entries([...LIST_2026, ['2026-03-04', 'Founders-Day-2026'], ['2026-12-24', 'CEve-2026']]);
    const p = planYear(l, { year: 2027, setId: 1 });
    expect(p.needsDecision.map((x) => x.name).sort()).toEqual(['CEve-2027', 'Founders-Day-2027']);
    expect(names(p)).toContain('2027-12-24 Xmas1day-2027');
    const q = planYear(l, { year: 2027, setId: 1, changes: [{ holiday: 'Founders-Day-2026', date: '2027-03-05' }, { holiday: 'christmas-eve', date: '2027-12-23' }] });
    expect(q.needsDecision).toEqual([]);
    expect(names(q)).toEqual(expect.arrayContaining(['2027-03-05 Founders-Day-2027', '2027-12-23 CEve-2027']));
  });
  test('skip, move, add; a mistyped holiday, date or used name is a problem', () => {
    const p = planYear(entries(LIST_2026), { year: 2027, setId: 1, changes: [{ holiday: 'Christmas Day', date: '2027-12-27' }, { holiday: 'labor-day', skip: true }], add: [{ name: 'Founders-Day-2027', date: '2027-03-05' }] });
    expect(names(p)).toEqual(expect.arrayContaining(['2027-12-27 Xmas1day-2027', '2027-03-05 Founders-Day-2027']));
    expect(p.leftOut).toEqual(['Labor Day']);
    const bad = planYear(entries(LIST_2026), { year: 2027, setId: 1, changes: [{ holiday: 'Boxing Day', skip: true }], add: [{ name: 'X', date: '2027-02-30' }, { name: 'LDay-2026', date: '2027-03-05' }] });
    expect(bad.problems).toHaveLength(3);
  });
  test('an empty set has nothing to follow', () => { expect(planYear([], { year: 2027, setId: 1 }).problems[0]).toMatch(/no holidays before 2027/); });
});

describe('setupYear', () => {
  test('preview writes nothing; only the approved hash writes, and it is read back', async () => {
    const http = fakeHttp(entries(LIST_2026));
    const pre = await setupYear(http, { year: 2027 } as any, NOW);
    expect(pre).toMatchObject({ status: 'dry_run', set: 'Main' });
    expect((await setupYear(http, { year: 2027, dryRun: false } as any, NOW)).status).toBe('plan_changed');
    expect((await setupYear(http, { year: 2027, dryRun: false, planHash: pre.planHash, changes: [{ holiday: 'labor-day', skip: true }] } as any, NOW)).status).toBe('plan_changed');
    expect(http.childCreate).not.toHaveBeenCalled();
    const r = await setupYear(http, { year: 2027, dryRun: false, planHash: pre.planHash } as any, NOW);
    expect(r).toMatchObject({ status: 'created', verified: true });
    expect(http.childCreate).toHaveBeenCalledTimes(7);
    expect(http.childCreate).toHaveBeenCalledWith('HolidaySets', 1, 'Holidays', { holidaySetID: 1, holidayName: 'Mem-Day-2027', holidayDate: '2027-05-31T00:00:00Z' });
    expect((await setupYear(http, { year: 2027 } as any, NOW)).status).toBe('nothing_to_add');
  });
  test('stops at the first refusal; the next run adds only the rest', async () => {
    const http = fakeHttp(entries(LIST_2026), { failOn: 'LDay-2027' });
    const { planHash } = await setupYear(http, { year: 2027 } as any, NOW);
    const r = await setupYear(http, { year: 2027, dryRun: false, planHash } as any, NOW);
    expect(r).toMatchObject({ status: 'partial', verified: true, failed: [{ name: 'LDay-2027' }] });
    expect(r.notWritten).toHaveLength(4);
    expect((await setupYear(http, { year: 2027 } as any, NOW)).create).toHaveLength(5);
  });
  test('a day Autotask stored differently is reported', async () => {
    const http = fakeHttp(entries(LIST_2026), { shift: true });
    const { planHash } = await setupYear(http, { year: 2027 } as any, NOW);
    expect(await setupYear(http, { year: 2027, dryRun: false, planHash } as any, NOW)).toMatchObject({ verified: false });
  });
  test('refuses a past year and an unknown set', async () => {
    const http = fakeHttp(entries(LIST_2026));
    expect((await setupYear(http, { year: 2025 } as any, NOW)).status).toBe('validation_failed');
    expect((await setupYear(http, { year: 2027, holidaySetID: 7 } as any, NOW)).detail).toMatch(/no holiday set 7/);
  });
});

describe('list and single holidays', () => {
  test('list: sets, who uses them, the range, and what is missing', async () => {
    const http = fakeHttp([...entries(LIST_2026), ...entries([['2023-10-09', 'Columbus Day']], 2, 900)]);
    const r = await listHolidays(http, { from: '2026-07-01', to: '2027-12-31' }, NOW);
    expect(r).toMatchObject({ status: 'ok', defaultHolidaySetID: 1, locationsWithoutSet: ['Depot'] });
    expect(r.sets[0]).toMatchObject({ inUse: true, isDefault: true, usedBy: ['Head office'] });
    expect(r.sets[0].holidays[0]).toEqual({ id: 102, name: '4th-day-2026', date: '2026-07-03', weekday: 'Friday' });
    expect(r.sets[0].holidays).toHaveLength(6);
    expect(r.sets[1]).toMatchObject({ inUse: false, isDefault: false });
    expect(r.missing).toHaveLength(1); // the unused set is not reported
    expect(r.missing[0]).toMatchObject({ year: 2027, holidaySetID: 1 });
    expect(r.missing[0].holidays).toHaveLength(6);
    expect((await listHolidays(http, { from: 'x' }, NOW)).status).toBe('validation_failed');
  });
  test('reads past 500 holidays', async () => {
    const http = fakeHttp(Array.from({ length: 501 }, (_, i) => ({ id: i + 1, setId: 1, date: '2020-03-04', name: `d${i}` })));
    expect((await listHolidays(http, { year: 2020 }, NOW)).sets[0].holidays).toHaveLength(501);
  });
  test('create: a used name or taken day is refused with a way out; repeating is safe', async () => {
    const http = fakeHttp(entries(LIST_2026));
    expect((await saveHoliday(http, { name: 'mem-day-2026', date: '2027-05-31' })).detail).toMatch(/"mem-day-2027"/);
    expect((await saveHoliday(http, { name: 'Other', date: '2026-05-25' })).detail).toMatch(/already "Mem-Day-2026"/);
    expect((await saveHoliday(http, { name: 'Mem-Day-2026', date: '2026-05-25' })).status).toBe('already_there');
    expect(http.childCreate).not.toHaveBeenCalled();
    expect(await saveHoliday(http, { name: 'Founders-Day-2027', date: '2027-03-05' })).toMatchObject({ status: 'created', verified: true, holiday: { weekday: 'Friday' } });
  });
  test('update sends only what changed', async () => {
    const http = fakeHttp(entries(LIST_2026));
    expect(await saveHoliday(http, { id: 101, date: '2026-05-26' })).toMatchObject({ status: 'updated', verified: true, before: { date: '2026-05-25' } });
    expect(http.childUpdate).toHaveBeenCalledWith('HolidaySets', 1, 'Holidays', 101, { holidayDate: '2026-05-26T00:00:00Z' });
    expect((await saveHoliday(http, { id: 101 })).status).toBe('no_change');
    expect((await saveHoliday(http, { id: 1, name: 'x' })).status).toBe('not_found');
  });
});

describe('reminder', () => {
  const db = () => { let v: any; return { query: jest.fn(async (sql: string, p: any[]) => { if (sql.startsWith('SELECT')) return { rows: v ? [{ value: v }] : [] }; v = JSON.parse(p[1]); return { rows: [] }; }) } as any; };
  test('season: monthly from October, weekly in December and January, else off', () => {
    const p = (d: string) => reminderDue(new Date(`${d}T15:00:00Z`));
    expect([p('2026-09-30'), p('2026-10-01'), p('2026-12-23'), p('2027-01-02'), p('2027-02-01')])
      .toEqual([null, { year: 2027, period: '2026-10' }, { year: 2027, period: '2026-12-w3' }, { year: 2027, period: '2027-01-w0' }, null]);
  });
  test('sent once per period; silent when complete; no Autotask call out of season', async () => {
    const http = fakeHttp(entries(LIST_2026)), s = { httpClient: jest.fn(async () => http) } as any, d = db(), sent: any[] = [];
    const run = (now: Date) => checkHolidays(s, d, { now, notify: (e) => sent.push(e) });
    expect([await run(NOW), await run(NOW), await run(new Date('2026-12-30T15:00:00Z'))]).toEqual(['sent', 'told', 'sent']);
    expect(sent[0]).toMatchObject({ type: 'holidays.missing', title: '2027 holidays are not all in Autotask' });
    const { planHash } = await setupYear(http, { year: 2027 } as any, NOW);
    await setupYear(http, { year: 2027, dryRun: false, planHash } as any, NOW);
    expect(await run(new Date('2027-01-04T15:00:00Z'))).toBe('complete');
    s.httpClient.mockClear();
    expect(await run(new Date('2027-06-01T15:00:00Z'))).toBe('off');
    expect(s.httpClient).not.toHaveBeenCalled();
  });
});

describe('through the tool handler', () => {
  const make = (http: any) => {
    const logger = new Logger('error');
    const svc = new AutotaskService({ name: 't', version: '0', autotask: { username: 'u@e.com', secret: 's', integrationCode: 'ic', apiUrl: 'https://x/ATServicesRest/' } } as any, logger);
    if (http) jest.spyOn(svc as any, 'ensureClient').mockResolvedValue(http); else jest.spyOn(svc as any, 'ensureClient').mockRejectedValue(new Error('offline'));
    const h = new AutotaskToolHandler(svc, logger);
    return async (n: string, a: any) => JSON.parse((await h.callTool(n, a) as any).content[0].text);
  };
  const plan = { name: 'P', tasks: [{ ref: 'a', title: 'A', estimatedHours: 16 }] };
  afterEach(() => jest.restoreAllMocks());

  test('delete needs confirm:true', async () => {
    const http = fakeHttp(entries(LIST_2026)), call = make(http);
    await call('autotask_delete_holiday', { id: 101 });
    expect(http.childDelete).not.toHaveBeenCalled();
    expect((await call('autotask_delete_holiday', { id: 101, confirm: true })).data).toMatchObject({ status: 'deleted', verified: true });
  });
  test('the scheduler skips Autotask holidays, own dates win, and a year not entered is a warning', async () => {
    const call = make(fakeHttp(entries(LIST_2026)));
    const s = async (a: any) => (await call('autotask_calculate_project_schedule', { plan, ...a })).data;
    expect(await s({ startDate: '2026-11-25' })).toMatchObject({ targetCompletionDate: '2026-11-30', holidaySet: 'Main', holidaysSkipped: ['2026-11-26', '2026-11-27'], warnings: [] });
    expect(await s({ startDate: '2026-11-25', holidays: [] })).toMatchObject({ targetCompletionDate: '2026-11-26' });
    expect((await s({ startDate: '2027-05-28' })).warnings[0]).toMatch(/2027 holidays are not in Autotask yet/);
  });
  test('holidays unreadable: still schedules, and says so', async () => {
    const r = (await make(null)('autotask_calculate_project_schedule', { plan, startDate: '2026-11-25' })).data;
    expect(r.targetCompletionDate).toBe('2026-11-26');
    expect(r.warnings[0]).toMatch(/could not be read/);
  });
  test('only the list tool is read-only', () => {
    const f = (n: string) => (TOOL_DEFINITIONS.find((t) => t.name === n) as any).annotations;
    expect(f('autotask_list_holidays').readOnlyHint).toBe(true);
    expect([f('autotask_setup_holiday_year').readOnlyHint, f('autotask_delete_holiday').destructiveHint]).toEqual([false, true]);
  });
});
