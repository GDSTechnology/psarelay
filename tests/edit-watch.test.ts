// Edit watch: ledger rows become page rows (names, someone else's time entry, system changes); only the edits an admin
// picked alert; the first run only sets the mark; usage at/above the pause skips the history read but not the alerts;
// the mirror's diffs carry the parent record and whose entry it is.

import { alertable, DEFAULT_EDIT_CONFIG, describeEdit, EDIT_PAUSE_AT_PCT, EditInputError, editRows, runEditWatch, saveEditConfig, type LedgerRow } from '../src/audit/edit-watch';
import { rowDiffEvents } from '../src/utils/audit-events';
import { ShadowStore } from '../src/db/shadow-store';
import * as notifier from '../src/services/notifier';

afterEach(() => jest.restoreAllMocks());

const names = new Map([[20, 'Alex Tech'], [21, 'Sam Desk']]);
const base: LedgerRow = {
  occurred_at: '2026-11-28T15:00:00Z', resource_id: 20, action: 'update', entity_type: 'ticket', entity_id: 900, entity_reference: 'T20261128.0001',
  parent_entity_type: null, parent_entity_id: null, company_id: 0, field: 'Account', old_value: 'Example Client', new_value: 'Other Client',
  source: 'ticket_history', system_generated: false, details: null,
};
const timeEdit: LedgerRow = { ...base, entity_type: 'timeEntry', entity_id: 4444, entity_reference: null, parent_entity_type: 'ticket', parent_entity_id: 900,
  field: 'hoursWorked', old_value: '2', new_value: '0.5', source: 'row_diff', resource_id: 21, details: { ownerResourceID: 20 } };

describe('page rows', () => {
  test('names, the ticket number of a parent, company 0 kept, someone else’s entry flagged', () => {
    const [t, te] = editRows([base, timeEdit], names, { ticketNumbers: new Map([[900, 'T20261128.0001']]), companyNames: new Map([[0, 'Our Company']]) });
    expect(t).toMatchObject({ label: 'ticket', reference: 'T20261128.0001', field: 'Company', apiField: 'companyID', historyField: 'Account', from: 'Example Client', to: 'Other Client', by: { id: 20, name: 'Alex Tech' }, company: { id: 0, name: 'Our Company' }, owner: null });
    expect(te).toMatchObject({ label: 'time entry', parent: { type: 'ticket', id: 900, reference: 'T20261128.0001' }, by: { id: 21, name: 'Sam Desk' }, owner: { id: 20, name: 'Alex Tech' } });
    expect(describeEdit(te!)).toBe('time entry #4444 on ticket T20261128.0001 — hoursWorked: 2 → 0.5 (by Sam Desk (Alex Tech\'s entry))');
  });

  test('own time entry is not someone else’s; editor unknown; person fields show names', () => {
    const [own, note, call] = editRows([
      { ...timeEdit, resource_id: 20 },
      { ...base, entity_type: 'ticketNote', entity_id: 5, resource_id: null, field: 'description', source: 'row_diff' },
      { ...base, entity_type: 'todo', entity_id: 6, resource_id: null, field: 'assignedToResourceID', old_value: '20', new_value: '99', source: 'row_diff' },
    ], names);
    expect(own!.owner).toBeNull();
    expect(note).toMatchObject({ by: null, byUnknown: true });
    expect(call).toMatchObject({ from: 'Alex Tech', to: '#99' });
  });
});

describe('canonical field names', () => {
  test('TicketHistory labels map to the shown name and API field; blanks are empty; unknown labels keep their name', () => {
    const [acct, contract, loc, udf] = editRows([
      { ...base, field: 'Account' },
      { ...base, field: 'Contract', old_value: '[none selected]', new_value: 'Managed 2026' },
      { ...base, field: 'Location', old_value: '[Blank]', new_value: 'Main office' },
      { ...base, field: 'Triage Analysis', old_value: 'a', new_value: 'b' },
    ], names);
    expect(acct).toMatchObject({ field: 'Company', apiField: 'companyID', historyField: 'Account' });
    expect(contract).toMatchObject({ field: 'Contract', apiField: 'contractID', from: null, to: 'Managed 2026' });
    expect(loc).toMatchObject({ field: 'Company location', apiField: 'companyLocationID', from: null });
    expect(udf).toMatchObject({ field: 'Triage Analysis', apiField: null, historyField: 'Triage Analysis' });
  });

  test('mirror rows keep their API field names', () => {
    const [te] = editRows([timeEdit], names);
    expect(te).toMatchObject({ field: 'hoursWorked', apiField: 'hoursWorked', historyField: null, from: '2' });
  });

  test('alert fields match the shown name, the API field or the history label — whole names only', () => {
    const rows = editRows([{ ...base, field: 'Account' }, { ...base, field: 'Location' }], names);
    for (const f of ['Company', 'companyid', 'ACCOUNT']) expect(alertable(rows, { ...DEFAULT_EDIT_CONFIG, ticketFields: [f] }).map((r) => r.field)).toEqual(['Company']);
  });
});

describe('what alerts', () => {
  const rows = editRows([
    base,
    { ...base, field: 'Status', old_value: 'New', new_value: 'In Progress' },
    { ...base, field: 'Contract', system_generated: true, resource_id: 4 },
    timeEdit,
    { ...timeEdit, resource_id: 20 },
    { ...base, entity_type: 'ticketNote', entity_id: 5, resource_id: null, field: 'description', source: 'row_diff' },
    { ...base, entity_type: 'serviceCall', entity_id: 7, resource_id: null, field: 'startDateTime', source: 'row_diff' },
  ], names);

  test('defaults: company / contract fields, someone else’s time, edited notes — never system, not the calendar', () => {
    expect(alertable(rows, DEFAULT_EDIT_CONFIG).map((r) => `${r.type}:${r.field}`)).toEqual(['ticket:Company', 'timeEntry:hoursWorked', 'ticketNote:description']);
  });

  test('admin choices: status field, calendar on, notes and time off', () => {
    const c = { ...DEFAULT_EDIT_CONFIG, ticketFields: ['status'], notes: false, timeByOthers: false, calendar: true };
    expect(alertable(rows, c).map((r) => `${r.type}:${r.field}`)).toEqual(['ticket:Status', 'serviceCall:startDateTime']);
  });
});

/** A tiny admin_setting + audit_event store answering the queries the watch makes. */
function fakeDb(events: Array<LedgerRow & { id: number }>) {
  const settings = new Map<string, unknown>();
  const db = {
    settings,
    query: jest.fn(async (sql: string, params: unknown[] = []): Promise<any> => {
      if (/SELECT value FROM admin_setting/.test(sql)) return { rows: settings.has(String(params[0])) ? [{ value: settings.get(String(params[0])) }] : [], rowCount: 0 };
      if (/INSERT INTO admin_setting/.test(sql)) { settings.set(String(params[0]), JSON.parse(String(params[1]))); return { rows: [], rowCount: 1 }; }
      if (/SELECT max\(id\)/.test(sql)) return { rows: [{ m: events.length ? String(Math.max(...events.map((e) => e.id))) : null }], rowCount: 1 };
      if (/FROM audit_event WHERE id > \$1/.test(sql)) return { rows: events.filter((e) => e.id > Number(params[0]) && e.id <= Number(params[1])), rowCount: 0 };
      if (/entity = 'Resources'/.test(sql)) return { rows: [...names].map(([id, n]) => ({ data: { id, firstName: n.split(' ')[0], lastName: n.split(' ')[1] } })), rowCount: 0 };
      return { rows: [], rowCount: 0 };
    }),
  };
  return db;
}

describe('the 15-minute run', () => {
  const ingest = jest.fn(async () => ({ ran: true, apiCallsUsed: 12, sources: { tickets: { read: 'shadow' as const, watermark: null, coveredFrom: null, ingested: 3, historyFetched: 11, pending: 4 } }, incomplete: ['tickets: budget'] }));

  test('first run sets the mark without alerting; the next run alerts only the new watched edits', async () => {
    const spy = jest.spyOn(notifier, 'notify').mockImplementation(() => undefined);
    const events = [{ ...base, id: 1 }];
    const db = fakeDb(events);
    const d = { db, feed: {} as never, usagePct: async () => 20, timeZone: 'America/New_York', ingest: ingest as never };
    const first = await runEditWatch(d);
    expect(first).toMatchObject({ calls: 12, ticketsRead: 11, waiting: 4, alerted: 0 });
    expect(spy).not.toHaveBeenCalled();
    expect((ingest.mock.calls[0] as unknown[])[1]).toMatchObject({ maxApiCalls: DEFAULT_EDIT_CONFIG.maxCalls });
    events.push({ ...timeEdit, id: 2 }, { ...base, id: 3, field: 'Status' });
    const second = await runEditWatch(d);
    expect(second.alerted).toBe(1);
    expect(spy.mock.calls[0]![0]).toMatchObject({ type: 'audit.edited', title: 'Watched edit in Autotask: time entry #4444' });
    expect((db.settings.get('audit.edits.state') as { lastAlertId: number }).lastAlertId).toBe(3);
    expect((await runEditWatch(d)).alerted).toBe(0); // nothing new
  });

  test('high usage skips the history read; stored edits still alert', async () => {
    jest.spyOn(notifier, 'notify').mockImplementation(() => undefined);
    const events = [{ ...base, id: 1 }];
    const db = fakeDb(events);
    db.settings.set('audit.edits.state', { lastAlertId: 0 });
    const read = jest.fn();
    const run = await runEditWatch({ db, feed: {} as never, usagePct: async () => EDIT_PAUSE_AT_PCT, timeZone: 'UTC', ingest: read as never });
    expect(read).not.toHaveBeenCalled();
    expect(run.skipped).toMatch(/65%/);
    expect(run.alerted).toBe(1);
  });

  test('a failing read is recorded, not thrown', async () => {
    const db = fakeDb([]);
    const run = await runEditWatch({ db, feed: {} as never, usagePct: async () => null, timeZone: 'UTC', ingest: (async () => { throw new Error('boom'); }) as never });
    expect(run.error).toBe('boom');
    expect((db.settings.get('audit.edits.state') as { lastRun: { error: string } }).lastRun.error).toBe('boom');
  });
});

describe('settings', () => {
  test('saved and validated', async () => {
    const db = fakeDb([]);
    const c = await saveEditConfig(db, { ticketFields: 'Contract, Status ,Contract', calendar: true, maxCalls: 80 }, 'admin');
    expect(c).toMatchObject({ ticketFields: ['Contract', 'Status'], calendar: true, notes: true, maxCalls: 80 });
    await expect(saveEditConfig(db, { maxCalls: 2 }, 'admin')).rejects.toBeInstanceOf(EditInputError);
    await expect(saveEditConfig(db, { maxCalls: 1.5 }, 'admin')).rejects.toBeInstanceOf(EditInputError);
  });
});

describe('mirror diffs', () => {
  test('a time entry diff carries its ticket, whose entry it is and who changed it', () => {
    const [e] = rowDiffEvents('timeEntry', 4444, { hoursWorked: 2 }, { hoursWorked: 0.5 }, ['hoursWorked'], '2026-11-28T15:00:00.000Z', 21,
      { parent: { type: 'ticket', id: 900 }, details: { ownerResourceID: 20 } });
    expect(e).toMatchObject({ entityType: 'timeEntry', parentEntityType: 'ticket', parentEntityId: 900, resourceId: 21, oldValue: '2', newValue: '0.5', details: { ownerResourceID: 20 } });
  });

  test('the store emits them for time entries (owner + parent) and notes (editor unknown)', async () => {
    const pool = { query: jest.fn(async (sql: string) => (/SELECT id, data FROM shadow_record/.test(sql)
      ? { rows: [{ id: '4444', data: { id: 4444, ticketID: 900, resourceID: 20, hoursWorked: 2, lastModifiedDateTime: '2026-11-28T14:00:00Z' } }] }
      : { rows: [], rowCount: 0 })) };
    const store = new ShadowStore(pool as never);
    const got: unknown[] = [];
    store.onDiff = async (evs) => { got.push(...evs); };
    const { shadowEntity } = await import('../src/db/shadow-entities');
    await (store as unknown as { emitDiffs: (e: unknown, rows: unknown[]) => Promise<void> }).emitDiffs(shadowEntity('TimeEntries'),
      [{ id: 4444, ticketID: 900, resourceID: 20, hoursWorked: 0.5, lastModifiedUserID: 21, lastModifiedDateTime: '2026-11-28T15:00:00Z' }]);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ entityType: 'timeEntry', field: 'hoursWorked', resourceId: 21, parentEntityId: 900, details: { ownerResourceID: 20 } });
  });
});
