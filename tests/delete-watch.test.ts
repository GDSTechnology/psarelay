// Delete watch: vanished records are confirmed by id before they count, stored with their last copy and alerted;
// Autotask's delete logs are stored with who, the first read without alerts; the page merges both; the fast
// calendar check marks only what Autotask no longer returns in the window.

import { alertDeletes, deleteLogEvent, goneEvent, handleGone, mergeDeletes, pollDeleteLogs } from '../src/audit/delete-watch';
import { ShadowSync } from '../src/db/shadow-sync';
import * as notifier from '../src/services/notifier';

afterEach(() => jest.restoreAllMocks());

const call = { id: 501, data: { id: 501, companyID: 0, startDateTime: '2026-11-30T14:00:00Z', endDateTime: '2026-11-30T16:00:00Z', description: 'Onsite: replace switch' }, lastSeenAt: '2026-11-28T15:00:00.000Z' };

describe('records the mirror sees vanish', () => {
  test('a service call → a delete with its last copy, when it was last seen, company 0 kept, nobody named', () => {
    const e = goneEvent('ServiceCalls', call, '2026-11-28T15:10:00.000Z')!;
    expect(e).toMatchObject({ eventId: 'gone:ServiceCalls:501', action: 'delete', entityType: 'serviceCall', entityId: 501, resourceId: null, companyId: 0, source: 'mirror_gone',
      details: { summary: '2026-11-30 14:00–16:00 · Onsite: replace switch', lastSeenAt: '2026-11-28T15:00:00.000Z', deletedBy: null } });
    expect((e.details!.lastCopy as Record<string, unknown>).description).toBe('Onsite: replace switch');
    expect(goneEvent('ContractServices', call, 'x')).toBeNull(); // not watched
  });

  test('only records Autotask confirms gone count; the rest are put back; one alert per batch', async () => {
    const spy = jest.spyOn(notifier, 'notify').mockImplementation(() => undefined);
    const undelete = jest.fn(async () => undefined), insert = jest.fn(async () => 1);
    const todo = { id: 77, data: { id: 77, ticketID: 900, activityDescription: 'Call back about quote', startDateTime: '2026-11-29T15:00:00Z' }, lastSeenAt: '2026-11-28T15:00:00.000Z' };
    const out = await handleGone('CompanyToDos', [todo, { ...todo, id: 78 }], { stillThere: async () => [78], undelete, insert, now: () => Date.parse('2026-11-28T15:10:00Z') });
    expect(out.map((e) => e.entityId)).toEqual([77]);
    expect(out[0]).toMatchObject({ entityType: 'todo', parentEntityType: 'ticket', parentEntityId: 900 });
    expect(undelete).toHaveBeenCalledWith('CompanyToDos', [78]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![0]).toMatchObject({ type: 'audit.deleted', severity: 'warning', title: 'A to-do was deleted in Autotask' });
    expect(String(spy.mock.calls[0]![0].detail)).toMatch(/Autotask doesn't record who/);
  });

  test('nothing confirmed, or not a watched entity → nothing recorded or sent', async () => {
    const spy = jest.spyOn(notifier, 'notify').mockImplementation(() => undefined);
    const insert = jest.fn(async () => 0);
    expect(await handleGone('ServiceCalls', [call], { stillThere: async () => [501], undelete: async () => undefined, insert })).toEqual([]);
    expect(await handleGone('Resources', [call], { stillThere: async () => [], undelete: async () => undefined, insert })).toEqual([]);
    expect(insert).not.toHaveBeenCalled();
    expect(spy).not.toHaveBeenCalled();
  });

  test('10 or more at once is critical', () => {
    const spy = jest.spyOn(notifier, 'notify').mockImplementation(() => undefined);
    alertDeletes(Array.from({ length: 12 }, (_, i) => goneEvent('ServiceCalls', { ...call, id: i + 1 }, '2026-11-28T15:10:00.000Z')!));
    expect(spy.mock.calls[0]![0]).toMatchObject({ severity: 'critical', title: '12 records deleted in Autotask (service call)' });
  });
});

describe('Autotask delete logs', () => {
  test('a deleted time entry: who, when, on which ticket', () => {
    const e = deleteLogEvent('DeletedTicketActivityLogs', { id: 3, ticketID: 900, timeEntryID: 4444, deletedByResourceID: 20, deletedDateTime: '2026-11-28T14:00:00Z' }, new Map([[20, 'Alex Tech']]))!;
    expect(e).toMatchObject({ eventId: 'del:DeletedTicketActivityLogs:3', entityType: 'timeEntry', entityId: 4444, parentEntityType: 'ticket', parentEntityId: 900, resourceId: 20, resourceName: 'Alex Tech', source: 'delete_log' });
    expect(deleteLogEvent('DeletedTicketLogs', { id: 9, ticketID: 900, ticketNumber: 'T20261128.0001', deletedByResourceID: 20, deletedDateTime: '2026-11-28T14:00:00Z' })).toMatchObject({ entityType: 'ticket', entityId: 900, parentEntityId: null, entityReference: 'T20261128.0001' });
  });

  const fakeDb = (checkpoint: string | null, known: string[] = []) => {
    const writes: unknown[][] = [];
    return { writes, db: { query: jest.fn(async (sql: string, p: unknown[] = []): Promise<any> => {
      if (/FROM admin_setting/.test(sql)) return { rows: checkpoint ? [{ value: { since: checkpoint } }] : [], rowCount: 0 };
      if (/FROM audit_event/.test(sql)) return { rows: known.map((k) => ({ event_key: k })), rowCount: 0 };
      if (/entity = 'Resources'/.test(sql)) return { rows: [{ data: { id: 20, firstName: 'Alex', lastName: 'Tech' } }], rowCount: 1 };
      if (/FROM shadow_record WHERE entity = \$1 AND id = \$2/.test(sql)) return { rows: p[0] === 'TimeEntries' ? [{ data: { id: 4444, hoursWorked: 2, summaryNotes: 'Replaced switch', dateWorked: '2026-11-27T00:00:00Z' } }] : [], rowCount: 1 };
      writes.push(p); return { rows: [], rowCount: 1 };
    }) } };
  };
  const logs = async (entity: string) => (entity === 'DeletedTicketActivityLogs' ? [{ id: 3, ticketID: 900, timeEntryID: 4444, deletedByResourceID: 20, deletedDateTime: '2026-11-28T14:00:00Z' }, { id: 2, ticketID: 900, noteID: 55, deletedByResourceID: 20, deletedDateTime: '2026-11-28T13:00:00Z' }] : []);

  test('the first read goes 30 days back and alerts nothing; later reads alert new ones only, with the last copy', async () => {
    const spy = jest.spyOn(notifier, 'notify').mockImplementation(() => undefined);
    const filters: unknown[] = [];
    const first = fakeDb(null);
    const insert = jest.fn(async () => 2);
    await pollDeleteLogs({ db: first.db, insert, query: async (e, f) => { filters.push(f); return logs(e); }, now: () => Date.parse('2026-11-28T15:00:00Z') });
    expect((filters[0] as Array<{ value: string }>)[0]!.value).toBe('2026-10-29T15:00:00.000Z');
    expect(insert).toHaveBeenCalledTimes(1);
    expect(spy).not.toHaveBeenCalled();

    const later = fakeDb('2026-11-28T15:00:00.000Z', ['del:DeletedTicketActivityLogs:2']);
    const ins2 = jest.fn(async () => 1);
    const fresh = await pollDeleteLogs({ db: later.db, insert: ins2, query: async (e) => logs(e), now: () => Date.parse('2026-11-28T15:15:00Z') });
    expect(fresh.map((e) => e.eventId)).toEqual(['del:DeletedTicketActivityLogs:3']);
    expect(fresh[0]!.details).toMatchObject({ summary: '2026-11-27 · 2 h · Replaced switch', lastCopy: { hoursWorked: 2 } });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(String(spy.mock.calls[0]![0].detail)).toMatch(/time entry #4444 — 2026-11-27 · 2 h · Replaced switch \(by Alex Tech\)/);
  });
});

describe('the Deletes page', () => {
  test('a delete seen in both places is one row: the log\'s who and time, the mirror\'s copy', () => {
    const rows = mergeDeletes([
      { occurred_at: '2026-11-28T15:10:00Z', resource_id: null, entity_type: 'timeEntry', entity_id: '4444', entity_reference: null, parent_entity_type: 'ticket', parent_entity_id: '900', company_id: null, source: 'mirror_gone', details: { lastSeenAt: '2026-11-28T13:55:00Z', lastCopy: { hoursWorked: 2 }, summary: '2 h' } },
      { occurred_at: '2026-11-28T14:00:00Z', resource_id: '20', entity_type: 'timeEntry', entity_id: '4444', entity_reference: null, parent_entity_type: 'ticket', parent_entity_id: '900', company_id: null, source: 'delete_log', details: {} },
      { occurred_at: '2026-11-28T16:00:00Z', resource_id: null, entity_type: 'serviceCall', entity_id: '501', entity_reference: null, parent_entity_type: null, parent_entity_id: null, company_id: '0', source: 'mirror_gone', details: { lastSeenAt: '2026-11-28T15:50:00Z', lastCopy: { id: 501 } } },
    ], new Map([[20, 'Alex Tech']]), { ticketNumbers: new Map([[900, 'T20261128.0001']]), companyNames: new Map([[0, 'Our company']]) });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ type: 'serviceCall', whoUnknown: true, deletedBy: null, company: { id: 0, name: 'Our company' }, lastSeenAt: '2026-11-28T15:50:00Z' });
    expect(rows[1]).toMatchObject({ type: 'timeEntry', at: '2026-11-28T14:00:00.000Z', deletedBy: { id: 20, name: 'Alex Tech' }, whoUnknown: false,
      parent: { type: 'ticket', id: 900, reference: 'T20261128.0001' }, lastCopy: { hoursWorked: 2 }, sources: ['mirror_gone', 'delete_log'] });
  });
});

describe('fast calendar check', () => {
  test('ids only, within the window; marks deleted only mirrored rows in the window that Autotask no longer returns', async () => {
    const queries: unknown[] = [];
    const http = { query: jest.fn(async (_e: string, f: unknown, q: unknown) => { queries.push({ f, q }); return [{ id: 1 }, { id: 3 }]; }) };
    const store = { liveIdsMatching: jest.fn(async () => [1, 2, 3]), markDeleted: jest.fn(async (_e: string, ids: number[]) => ids.length) };
    const sync = new ShadowSync(async () => http as never, store as never, { info() {}, warn() {}, error() {}, debug() {} } as never, { maxCallsPerRun: 100, pauseAtPct: 85, historyMonths: 6, refreshDays: 30, usagePct: async () => 10 } as never);
    const r = await sync.reconcileWindow('ServiceCalls', [{ op: 'gte', field: 'startDateTime', value: '2026-10-29T00:00:00Z' }], 20);
    expect(r).toMatchObject({ calls: 1, rows: 2, done: true, deleted: 1 });
    expect(store.markDeleted).toHaveBeenCalledWith('ServiceCalls', [2]);
    expect(queries[0]).toMatchObject({ f: [{ op: 'gte', field: 'startDateTime' }, { op: 'gt', field: 'id', value: 0 }], q: { includeFields: ['id'] } });
  });
});
