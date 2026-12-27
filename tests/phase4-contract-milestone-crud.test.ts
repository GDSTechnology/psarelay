// ContractMilestone CRUD (plan §30). Semantics verified against the live
// Autotask ContractMilestone entity: canDelete=false (no delete tool),
// contractID required + readonly, status a tenant picklist. Financial mutations,
// so create/update are confirmation-gated. Mocked http / mocked service.

import { AutotaskService } from '../src/services/autotask.service';
import { AutotaskToolHandler } from '../src/handlers/tool.handler';
import { TOOL_DEFINITIONS } from '../src/handlers/tool.definitions';
import { AutotaskHttpClient } from '../src/services/autotask-http';
import { Logger } from '../src/utils/logger';
import type { McpServerConfig } from '../src/types/mcp';

const logger = new Logger('error');
const config: McpServerConfig = { name: 't', version: '0', autotask: { username: 'u@e.com', secret: 's', integrationCode: 'ic', apiUrl: 'https://x/ATServicesRest/' } };

function withHttp(fake: any) {
  const service = new AutotaskService(config, logger);
  jest.spyOn(service as any, 'ensureClient').mockResolvedValue(fake);
  return service;
}
function toolData(result: { content: Array<{ text: string }> }): any {
  return JSON.parse(result.content[0].text).data;
}
const fieldInfo = async () => ({ fields: [{ name: 'status', isPickList: true, picklistValues: [{ value: '1', label: 'In Progress', isActive: true }, { value: '2', label: 'Ready to Bill', isActive: true }, { value: '3', label: 'Billed', isActive: true }] }] });
afterEach(() => jest.restoreAllMocks());

describe('ContractMilestone service CRUD', () => {
  test('getContractMilestone reads by id', async () => {
    const get = jest.fn().mockResolvedValue({ id: 913, title: '1105 - Installation Labor', amount: 3120, contractID: 29685498 });
    const svc = withHttp({ get });
    expect(await svc.getContractMilestone(913)).toMatchObject({ id: 913, amount: 3120 });
    expect(get).toHaveBeenCalledWith('ContractMilestones', 913);
  });

  test('searchContractMilestones filters by contractID', async () => {
    const query = jest.fn().mockResolvedValue([{ id: 913 }, { id: 914 }]);
    const svc = withHttp({ query });
    const rows = await svc.searchContractMilestones({ contractID: 29685498 });
    expect(rows).toHaveLength(2);
    expect(query).toHaveBeenCalledWith(
      'ContractMilestones',
      [{ op: 'eq', field: 'contractID', value: 29685498 }],
      expect.objectContaining({ maxRecords: 500 })
    );
  });

  test('searchContractMilestones combines contractID + status', async () => {
    const query = jest.fn().mockResolvedValue([]);
    const svc = withHttp({ query });
    await svc.searchContractMilestones({ contractID: 1, status: 1 });
    expect(query).toHaveBeenCalledWith(
      'ContractMilestones',
      [{ op: 'eq', field: 'contractID', value: 1 }, { op: 'eq', field: 'status', value: 1 }],
      expect.anything()
    );
  });

  test('searchContractMilestones returns [] unfiltered (no tenant scan)', async () => {
    const query = jest.fn();
    const svc = withHttp({ query });
    expect(await svc.searchContractMilestones({})).toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });

  test('createContractMilestone requires contractID', async () => {
    const svc = withHttp({ create: jest.fn() });
    await expect(svc.createContractMilestone({ title: 'x', amount: 1 })).rejects.toThrow(/contractID/);
  });

  test('createContractMilestone posts the body and returns the id', async () => {
    const childCreate = jest.fn().mockResolvedValue(913);
    const svc = withHttp({ childCreate, fieldInfo });
    const id = await svc.createContractMilestone({ contractID: 29685498, title: '1105', amount: 3120, dateDue: '2026-09-18', status: 1, isInitialPayment: false });
    expect(id).toBe(913);
    expect(childCreate).toHaveBeenCalledWith('Contracts', 29685498, 'Milestones', { contractID: 29685498, title: '1105', amount: 3120, dateDue: '2026-09-18', status: 1, isInitialPayment: false });
  });

  test('create: status by name; Billed, an unknown status and missing fields are refused before writing', async () => {
    const childCreate = jest.fn().mockResolvedValue(914);
    const svc = withHttp({ childCreate, fieldInfo });
    const m = { contractID: 5, title: 'Deposit', amount: 10, dateDue: '2026-09-18', isInitialPayment: true };
    await svc.createContractMilestone({ ...m, statusName: 'in progress' });
    expect(childCreate.mock.calls[0][3]).toMatchObject({ status: 1 });
    await expect(svc.createContractMilestone({ ...m, statusName: 'Billed' })).rejects.toThrow(/by hand/);
    await expect(svc.createContractMilestone({ ...m, statusName: 'Paid' })).rejects.toThrow(/Ready to Bill/);
    await expect(svc.createContractMilestone(m)).rejects.toThrow(/statusName/);
    expect(childCreate).toHaveBeenCalledTimes(1);
  });

  describe('update', () => {
    const ROW = { id: 913, contractID: 77, title: 'Install', amount: 3120, dateDue: '2026-09-18T00:00:00', status: 1, isInitialPayment: false, description: 'x', billingCodeID: 9 };
    const setup = (row: any = ROW) => {
      let now = row;
      const get = jest.fn(async () => now);
      const childUpdate = jest.fn(async (_p: string, _i: number, _c: string, _id: number, body: any) => { now = { ...now, ...body }; });
      return { svc: withHttp({ get, childUpdate, fieldInfo }), childUpdate, get };
    };

    test('sends only the given field under its contract, and answers before and after', async () => {
      const { svc, childUpdate } = setup();
      const r = await svc.updateContractMilestone(913, { contractID: 999, statusName: 'ready to bill' });
      expect(childUpdate.mock.calls).toEqual([['Contracts', 77, 'Milestones', 913, { status: 2 }]]);
      expect(r.changes).toEqual([{ field: 'status', before: 'In Progress', after: 'Ready to Bill' }]);
      expect(r.before).toEqual(ROW);
      expect(r.after).toEqual({ ...ROW, status: 2 });
      expect(r.notApplied).toEqual([]);
    });

    test('the request is PATCH /Contracts/{contractID}/Milestones', async () => {
      const http = new AutotaskHttpClient('u', 's', 'ic', 'https://x/ATServicesRest/', logger);
      const request = jest.spyOn(http as any, 'request').mockImplementation(async (method: any) => (method === 'GET' ? { item: ROW } : undefined));
      await withHttp(http).updateContractMilestone(913, { status: 2 });
      const writes = request.mock.calls.filter((c) => c[0] !== 'GET');
      expect(writes.map((c) => c.slice(0, 3))).toEqual([['PATCH', '/Contracts/77/Milestones', { id: 913, status: 2 }]]);
    });

    test.each([
      ['not found', null, { status: 2 }, /not found/],
      ['only an id', ROW, {}, /Nothing to update/],
      ['only the read-only contract', ROW, { contractID: 5 }, /Nothing to update/],
      ['already billed', { ...ROW, status: 3 }, { amount: 1 }, /already billed/],
      ['set to Billed by id', ROW, { status: 3 }, /by hand/],
      ['status and statusName disagree', ROW, { status: 1, statusName: 'Ready to Bill' }, /not the same/],
    ])('refused, nothing written: %s', async (_n, row, updates, msg) => {
      const { svc, childUpdate } = setup(row);
      await expect(svc.updateContractMilestone(913, updates as any)).rejects.toThrow(msg);
      expect(childUpdate).not.toHaveBeenCalled();
    });

    test('the known statuses are used when the live list can\'t be read', async () => {
      const { svc } = setup({ ...ROW, status: 3 });
      jest.spyOn(svc, 'getFieldInfo').mockRejectedValue(new Error('down'));
      await expect(svc.updateContractMilestone(913, { amount: 1 })).rejects.toThrow(/already billed/);
    });

    test('a value Autotask did not keep is named; a failed read-back is not a failed update', async () => {
      const get = jest.fn().mockResolvedValue(ROW);
      const svc = withHttp({ get, childUpdate: jest.fn().mockResolvedValue(undefined), fieldInfo });
      expect((await svc.updateContractMilestone(913, { amount: 5 })).notApplied).toEqual(['amount']);
      get.mockResolvedValueOnce(ROW).mockRejectedValueOnce(new Error('down'));
      expect((await svc.updateContractMilestone(913, { amount: 5 })).after).toBeNull();
    });

    test('through the tool: without confirm it shows the change; with confirm it writes', async () => {
      const { svc, childUpdate } = setup();
      jest.spyOn(svc, 'getContract').mockResolvedValue({ id: 77, contractName: 'Office fit-out' } as any);
      const h = new AutotaskToolHandler(svc, logger);
      const ask = JSON.parse((await h.callTool('autotask_update_contract_milestone', { id: 913, statusName: 'Ready to Bill' })).content[0].text);
      expect(ask.data).toMatchObject({ status: 'confirmation_required', preview: { milestone: { title: 'Install', amount: 3120, contract: 'Office fit-out' }, changes: [{ field: 'status', before: 'In Progress', after: 'Ready to Bill' }] } });
      expect(ask.message).toMatch(/"Install" \(\$3120\.00\) on contract "Office fit-out": status In Progress → Ready to Bill/);
      expect(childUpdate).not.toHaveBeenCalled();
      const done = JSON.parse((await h.callTool('autotask_update_contract_milestone', { id: 913, statusName: 'Ready to Bill', confirm: true })).content[0].text);
      expect(done.data).toMatchObject({ before: { status: 1 }, after: { status: 2 } });
      expect(childUpdate).toHaveBeenCalledTimes(1);
    });

    test('through the tool: a refused change says so instead of asking for approval', async () => {
      const { svc } = setup({ ...ROW, status: 3 });
      const r = await new AutotaskToolHandler(svc, logger).callTool('autotask_update_contract_milestone', { id: 913, amount: 1 });
      expect(r.isError).toBe(true);
      expect(r.content[0].text).toMatch(/already billed/);
    });
  });
});

describe('ContractMilestone tools are wired and gated', () => {
  test('all four milestone tools exist in the catalog (no delete tool)', () => {
    const names = new Set(TOOL_DEFINITIONS.map((t) => t.name));
    expect(names.has('autotask_get_contract_milestone')).toBe(true);
    expect(names.has('autotask_search_contract_milestones')).toBe(true);
    expect(names.has('autotask_create_contract_milestone')).toBe(true);
    expect(names.has('autotask_update_contract_milestone')).toBe(true);
    // REST canDelete=false — there must be no delete tool.
    expect(names.has('autotask_delete_contract_milestone')).toBe(false);
  });

  test('create without confirm → confirmation_required (financial), service not called', async () => {
    const service = new AutotaskService(config, logger);
    const spy = jest.spyOn(service, 'createContractMilestone').mockResolvedValue(913 as any);
    jest.spyOn(service, 'planContractMilestoneCreate').mockRejectedValue(new Error('Autotask is down')); // still asks
    const handler = new AutotaskToolHandler(service, logger);

    const result = await handler.callTool('autotask_create_contract_milestone', {
      contractID: 29685498, title: '1105', amount: 3120, dateDue: '2026-09-18', status: 1, isInitialPayment: false,
    });

    expect(toolData(result)).toMatchObject({ status: 'confirmation_required', riskLevel: 'financial' });
    expect(spy).not.toHaveBeenCalled();
  });

  test('update without confirm → confirmation_required', async () => {
    const service = new AutotaskService(config, logger);
    const spy = jest.spyOn(service, 'updateContractMilestone').mockResolvedValue(undefined as any);
    jest.spyOn(service, 'planContractMilestoneUpdate').mockRejectedValue(new Error('Autotask is down')); // still asks
    const handler = new AutotaskToolHandler(service, logger);

    const result = await handler.callTool('autotask_update_contract_milestone', { id: 913, amount: 3200 });
    expect(toolData(result)).toMatchObject({ status: 'confirmation_required', riskLevel: 'financial' });
    expect(spy).not.toHaveBeenCalled();
  });

  test('create with confirm:true proceeds and read-after-write attaches verified + item', async () => {
    const service = new AutotaskService(config, logger);
    jest.spyOn(service, 'createContractMilestone').mockResolvedValue(913 as any);
    jest.spyOn(service, 'readEntityForVerification').mockResolvedValue({ id: 913, title: '1105', contractID: 29685498 });
    const handler = new AutotaskToolHandler(service, logger);

    const result = await handler.callTool('autotask_create_contract_milestone', {
      contractID: 29685498, title: '1105', amount: 3120, dateDue: '2026-09-18', status: 1, isInitialPayment: false, confirm: true,
    });

    expect(toolData(result)).toMatchObject({
      id: 913, entityType: 'ContractMilestones', parentType: 'Contracts', parentId: 29685498,
      verified: true, item: { id: 913 },
    });
  });
});
