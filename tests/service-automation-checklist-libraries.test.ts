// Revenue-First Service Automation — PR C (issue #62): checklist library
// application. Field names verified live: ChecklistLibraries {id, name,
// description, isActive, entityType}; ChecklistLibraryChecklistItems {id,
// checklistLibraryID, itemName, isImportant, knowledgebaseArticleID, position}.

import { AutotaskService } from '../src/services/autotask.service';
import { TOOL_DEFINITIONS, TOOL_CATEGORIES } from '../src/handlers/tool.definitions';
import { Logger } from '../src/utils/logger';
import type { McpServerConfig } from '../src/types/mcp';

const logger = new Logger('error');
const config: McpServerConfig = { name: 't', version: '0', autotask: { username: 'u@e.com', secret: 's', integrationCode: 'ic', apiUrl: 'https://x/ATServicesRest/' } };

function withHttp(fake: any) {
  const service = new AutotaskService(config, logger);
  jest.spyOn(service as any, 'ensureClient').mockResolvedValue(fake);
  return service;
}
const findTool = (name: string) => TOOL_DEFINITIONS.find((t) => t.name === name);
afterEach(() => jest.restoreAllMocks());

describe('searchChecklistLibraries (§10)', () => {
  test('filters by isActive + entityType, name searchTerm uses contains', async () => {
    const query = jest.fn().mockResolvedValue([{ id: 4 }]);
    const svc = withHttp({ query });
    await svc.searchChecklistLibraries({ isActive: true, entityType: 0, searchTerm: 'Firmware' });
    const filters = query.mock.calls[0][1] as any[];
    expect(filters).toContainEqual({ op: 'eq', field: 'isActive', value: true });
    expect(filters).toContainEqual({ op: 'eq', field: 'entityType', value: 0 });
    expect(filters).toContainEqual({ op: 'contains', field: 'name', value: 'Firmware' });
  });

  test('no filter → MATCH_ALL', async () => {
    const query = jest.fn().mockResolvedValue([]);
    const svc = withHttp({ query });
    await svc.searchChecklistLibraries({});
    expect(query.mock.calls[0][1]).toEqual([{ op: 'gte', field: 'id', value: 0 }]);
  });
});

describe('getChecklistLibrary (§10)', () => {
  test('returns the library with its items sorted by position', async () => {
    const get = jest.fn().mockResolvedValue({ id: 4, name: 'Sample Onboarding Checklist' });
    const query = jest.fn().mockResolvedValue([
      { id: 2, itemName: 'B', position: 2 },
      { id: 1, itemName: 'A', position: 1 },
    ]);
    const svc = withHttp({ get, query });
    const lib = await svc.getChecklistLibrary(4);
    expect(get).toHaveBeenCalledWith('ChecklistLibraries', 4);
    expect(query).toHaveBeenCalledWith('ChecklistLibraryChecklistItems', [{ op: 'eq', field: 'checklistLibraryID', value: 4 }], expect.anything());
    expect(lib!.items.map((i: any) => i.itemName)).toEqual(['A', 'B']);
  });

  test('returns null when the library is missing', async () => {
    const svc = withHttp({ get: jest.fn().mockResolvedValue(null), query: jest.fn() });
    expect(await svc.getChecklistLibrary(999)).toBeNull();
  });
});

describe('applyChecklistLibraryToTicket', () => {
  const ITEMS = [{ id: 1, itemName: 'Step 1', isImportant: true, position: 1, knowledgebaseArticleID: 77 }, { id: 2, itemName: 'Step 2', isImportant: false, position: 2 }];
  /** A ticket's checklist in memory; `apply` stands for Autotask's own apply. */
  const fake = (o: { have?: string[]; library?: any; items?: any[]; apply?: (add: () => void) => void } = {}) => {
    const items = o.items ?? ITEMS; let id = 100;
    const rows = (o.have ?? []).map((itemName) => ({ id: id++, itemName }));
    const add = () => { for (const x of items) rows.push({ id: id++, itemName: x.itemName }); };
    const http = {
      get: jest.fn(async () => (o.library === undefined ? { id: 4, isActive: true } : o.library)),
      query: jest.fn(async (e: string) => (e === 'ChecklistLibraryChecklistItems' ? [...items] : [...rows])),
      createWithoutId: jest.fn(async () => { (o.apply ?? ((a) => a()))(add); return { id: null, response: null }; }),
      childCreate: jest.fn(async (_p: string, _t: number, _c: string, b: any) => { if (b.itemName === 'bad') throw new Error('nope'); return id++; }),
    };
    return { http, svc: withHttp(http) };
  };
  const refuse = (msg: string) => () => { throw new Error(msg); };

  test("uses Autotask's own apply once and reads back what it added", async () => {
    const { http, svc } = fake({ have: ['Own item'] });
    expect(await svc.applyChecklistLibraryToTicket(500, 4)).toMatchObject({ status: 'applied', method: 'library', created: [101, 102], itemErrors: [] });
    expect(http.createWithoutId.mock.calls).toEqual([['Tickets/500/ChecklistLibraries', { ticketID: 500, checklistLibraryID: 4 }]]);
    expect(http.childCreate).not.toHaveBeenCalled();
  });
  test.each([
    ['inactive', { library: { id: 4, isActive: false } }], ['not_found', { library: null }], ['empty', { items: [] }],
    ['limit', { have: Array.from({ length: 39 }, (_, n) => `x${n}`) }],
  ])('%s: refused, nothing written', async (reason, o) => {
    const { http, svc } = fake(o as any);
    expect(await svc.applyChecklistLibraryToTicket(500, 4)).toMatchObject({ status: 'refused', reason, created: [] });
    expect(http.createWithoutId).not.toHaveBeenCalled();
  });
  test('exactly 40 is allowed', async () => {
    expect((await fake({ have: Array.from({ length: 38 }, (_, n) => `x${n}`) }).svc.applyChecklistLibraryToTicket(500, 4)).status).toBe('applied');
  });
  test('already on the ticket: nothing written unless repeat', async () => {
    const { http, svc } = fake({ have: ['step 1', 'Step 2 '] });
    expect((await svc.applyChecklistLibraryToTicket(500, 4)).status).toBe('already_there');
    expect(http.createWithoutId).not.toHaveBeenCalled();
    expect((await svc.applyChecklistLibraryToTicket(500, 4, { repeat: true })).created).toHaveLength(2);
  });
  test('refused by Autotask with nothing added: items one by one, failures reported', async () => {
    const { http, svc } = fake({ items: [ITEMS[0], { id: 2, itemName: 'bad', position: 2 }], apply: refuse('HTTP 404') });
    expect(await svc.applyChecklistLibraryToTicket(500, 4)).toMatchObject({ status: 'applied', method: 'items', created: [100], itemErrors: [{ itemName: 'bad', error: 'nope' }] });
    expect(http.childCreate.mock.calls[0]).toEqual(['Tickets', 500, 'ChecklistItems', { itemName: 'Step 1', isImportant: true, position: 1, knowledgebaseArticleID: 77, ticketID: 500 }]);
  });
  test('an error that added the items anyway is not written again', async () => {
    const { http, svc } = fake({ apply: (add) => { add(); throw new Error('HTTP 500'); } });
    expect(await svc.applyChecklistLibraryToTicket(500, 4)).toMatchObject({ status: 'applied', method: 'library', created: [100, 101] });
    expect(http.childCreate).not.toHaveBeenCalled();
  });
  test.each([['socket hang up', 'unknown'], ['HTTP 401', 'refused'], ['HTTP 429', 'refused']])('%s: stops there', async (msg, status) => {
    const { http, svc } = fake({ apply: refuse(msg) });
    expect((await svc.applyChecklistLibraryToTicket(500, 4)).status).toBe(status);
    expect(http.childCreate).not.toHaveBeenCalled();
  });
});

describe('tool definitions (issue #62)', () => {
  test('all three checklist library tools exist with expected shapes', () => {
    expect((findTool('autotask_search_checklist_libraries') as any).annotations.readOnlyHint).toBe(true);
    expect(findTool('autotask_get_checklist_library')!.inputSchema.required).toEqual(['id']);
    expect(findTool('autotask_apply_checklist_library_to_ticket')!.inputSchema.required).toEqual(['ticketID', 'checklistLibraryID']);
  });

  test('registered in TOOL_CATEGORIES', () => {
    const categorized = new Set(Object.values(TOOL_CATEGORIES).flatMap((c: any) => c.tools));
    for (const n of ['autotask_search_checklist_libraries', 'autotask_get_checklist_library', 'autotask_apply_checklist_library_to_ticket']) {
      expect(categorized.has(n)).toBe(true);
    }
  });
});
