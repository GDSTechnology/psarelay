// A contract change that reaches posted months tells accounting to run Approve & Post again. Names and ids are made up.
import { _resetSettings, setOverride } from '../src/admin/settings';
import { AutotaskToolHandler } from '../src/handlers/tool.handler';
import { AutotaskService } from '../src/services/autotask.service';
import { Notifier, _setNotifier } from '../src/services/notifier';
import { Logger } from '../src/utils/logger';
import { noteOperationWrite, runInOperation, type OperationScope } from '../src/utils/operation-context';

const T = 'T00:00:00.000Z';
const unit = (id: number, line: number, contract: number, start: string, end: string, posted: boolean) => ({ id, contractServiceID: line, contractID: contract, startDate: start + T, endDate: end + T, approveAndPostDate: posted ? `2026-12-14${T}` : null });

function setup() {
  const db: Record<string, any[]> = {
    Companies: [{ id: 0, companyName: 'Own company' }], Services: [{ id: 28, name: 'Phone line' }, { id: 29, name: 'Backup' }],
    Contracts: [{ id: 100, contractName: 'Phones', companyID: 0 }], ContractServices: [{ id: 1, contractID: 100, serviceID: 28 }],
    ContractServiceUnits: [unit(1, 1, 100, '2026-12-01', '2026-12-31', true), unit(2, 1, 100, '2027-01-01', '2027-01-31', true), unit(3, 1, 100, '2027-02-01', '2027-02-28', false)],
    BillingItems: [{ id: 1, contractServiceID: 1, contractID: 100, itemDate: `2027-01-01${T}`, billingItemType: 6 }], CompanyToDos: [],
  };
  const http = { query: jest.fn(async (entity: string, filters: any[]) => (db[entity] ?? []).filter((r) => filters.every((f) => (f.op === 'eq' ? r[f.field] === f.value : f.op === 'gte' ? String(r[f.field]).slice(0, 10) >= f.value : f.op === 'notExist' ? r[f.field] == null : true)))) };
  const s = new AutotaskService({ name: 't', version: '0', autotask: { username: 'u', secret: 's', integrationCode: 'i' } } as any, new Logger('error'));
  (s as any).httpClient = async () => http; (s as any).ensureClient = async () => http;
  const write = jest.spyOn(s, 'rawRequest').mockImplementation(async (m: any, p: any, b: any) => { noteOperationWrite(m, p, b, { itemId: null }); return { itemId: null } as any; });
  const todo = jest.spyOn(s, 'createCompanyToDo').mockImplementation(async (t: any) => { db.CompanyToDos!.push({ id: 900, ...t }); return 900; });
  const alerts: any[] = [];
  const n = new Notifier(); (n as any).emit = (e: any) => { alerts.push(e); }; _setNotifier(n);
  const handler = new AutotaskToolHandler(s, new Logger('error'));
  const adjust = async (fields: Record<string, unknown>, path = '/ContractServiceAdjustments') => {
    const text = (await handler.callTool('autotask_raw_request', { method: 'POST', path, body: { contractID: 100, contractServiceID: 1, serviceID: 28, unitChange: 2, adjustedUnitPrice: 10, ...fields }, confirm: true })).content[0]!.text as string;
    return JSON.parse(text) as Record<string, any>;
  };
  return { db, http, write, todo, alerts, adjust };
}
beforeEach(() => _resetSettings());
afterEach(() => { _setNotifier(null); _resetSettings(); });

test('a change from a posted month: To-Do for accounting on that customer, an alert, and the answer says it', async () => {
  setOverride('billing.accountingResourceId', 55);
  const t = setup(), r = await t.adjust({ effectiveDate: '2027-01-01' });
  expect(t.todo).toHaveBeenCalledTimes(1);
  expect(t.todo.mock.calls[0]![0]).toMatchObject({ companyID: 0, contractID: 100, assignedToResourceID: 55 });
  expect(t.todo.mock.calls[0]![0].activityDescription).toContain('Phone line: +2 unit(s), price 10 from 2027-01-01. Already posted: 2027-01-01 to 2027-01-31.');
  expect(t.alerts).toHaveLength(1);
  expect(t.alerts[0]).toMatchObject({ type: 'billing.repost_needed', fields: { customer: 'Own company', contract: 'Phones', posted: '2027-01-01 to 2027-01-31' } });
  expect(r.message).toContain('Approve & Post has to be run again. Accounting has a To-Do for: Own company / Phones');
  expect(r.data.accounting).toMatchObject([{ toDo: 'created', toDoID: 900 }]);
});

test('a change that only touches open months tells nobody', async () => {
  setOverride('billing.accountingResourceId', 55);
  const t = setup(), r = await t.adjust({ effectiveDate: '2027-02-01' });
  expect(t.todo).not.toHaveBeenCalled(); expect(t.alerts).toHaveLength(0);
  expect(r.message).not.toContain('Approve & Post'); expect(r.data.accounting).toBeUndefined();
});

test('a month the adjustment opened again still counts: it was billed', async () => {
  const t = setup(); t.db.ContractServiceUnits![1].approveAndPostDate = null;
  await t.adjust({ effectiveDate: '2027-01-01' });
  expect(t.alerts[0].fields.posted).toBe('2027-01-01 to 2027-01-31');
});

test('a new line is checked against the months its contract was billed for; also through the contract route', async () => {
  const t = setup();
  await t.adjust({ contractServiceID: undefined, contractID: undefined, serviceID: 29, effectiveDate: '2027-01-01' }, '/Contracts/100/ServiceAdjustments');
  expect(t.alerts[0].detail).toContain('Backup: +2 unit(s)');
});

test('no accounting person set: the alert goes out and the user is told to pass it on', async () => {
  const t = setup(), r = await t.adjust({ effectiveDate: '2026-12-15' });
  expect(t.todo).not.toHaveBeenCalled(); expect(t.alerts).toHaveLength(1);
  expect(r.message).toContain('no accounting person is set'); expect(r.message).toContain('Tell the user to let accounting know');
});

test('the same open To-Do is not made twice; a To-Do that fails does not fail the change', async () => {
  setOverride('billing.accountingResourceId', 55);
  const t = setup(); await t.adjust({ effectiveDate: '2027-01-01' });
  const again = await t.adjust({ effectiveDate: '2027-01-01', note: 'x' });
  expect(t.todo).toHaveBeenCalledTimes(1); expect(again.data.accounting[0].toDo).toBe('already_open');
  t.todo.mockRejectedValueOnce(new Error('no permission'));
  const r = await t.adjust({ effectiveDate: '2027-01-01', unitChange: 3 });
  expect(r.data.accounting[0].toDo).toBe('failed'); expect(r.message).toContain('could not be created');
});

test('periods that cannot be read are flagged, not passed over', async () => {
  const t = setup(), real = t.http.query.getMockImplementation()!;
  t.http.query.mockImplementation(async (e: string, f: any[]) => { if (e === 'ContractServiceUnits') throw new Error('timeout'); return real(e, f); });
  await t.adjust({ effectiveDate: '2027-01-01' });
  expect(t.alerts[0].detail).toContain('could not be checked');
});

test('a tool that fails after writing still tells accounting', async () => {
  const t = setup();
  t.write.mockImplementationOnce(async (m: any, p: any, b: any) => { noteOperationWrite(m, p, b, {}); throw new Error('read-back failed'); });
  const r = await t.adjust({ effectiveDate: '2027-01-01' });
  expect(t.alerts.map((a) => a.type)).toEqual(['billing.repost_needed', 'operation.partial']); expect(JSON.stringify(r)).toContain('Approve & Post has to be run again');
});

test('only adjustments are kept, with their contract from the route', async () => {
  const scope: OperationScope = { operationId: 'x', writes: [] };
  await runInOperation(scope, async () => { noteOperationWrite('PATCH', '/Contracts', { id: 1 }, {}); noteOperationWrite('POST', 'https://z/ATServicesRest/v1.0/Contracts/5/ServiceBundleAdjustments', { serviceBundleID: 2 }, {}); });
  expect(scope.adjustments).toEqual([{ entity: 'ContractServiceBundleAdjustments', fields: { contractID: 5, serviceBundleID: 2 } }]);
});
