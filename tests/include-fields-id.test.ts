// Log check 2026-12-27: a field list without `id` made Autotask answer page 1 again and again (block hours counted 10
// times), and lookups under a parent first tried a /query route Autotask doesn't have.
import { AutotaskHttpClient } from '../src/services/autotask-http';
import { AutotaskService } from '../src/services/autotask.service';
import { AutotaskToolHandler } from '../src/handlers/tool.handler';
import { Logger } from '../src/utils/logger';

const BASE = 'https://webservices2.autotask.net/ATServicesRest';
const logger = new Logger('error');
const client = () => new AutotaskHttpClient('u@example.com', 's', 'i', `${BASE}/`, logger);
afterEach(() => jest.restoreAllMocks());

/** Pages like Autotask: the next page starts after the last id of this one, and at 0 when the rows carry no id. */
function autotask(rows: Array<Record<string, unknown>>) {
  const calls: Array<{ method: string; path: string; body: any }> = [];
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input)); const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ method: init?.method ?? 'GET', path: url.pathname.replace(/^.*\/v1\.0/i, ''), body });
    if ((init?.method ?? 'GET') === 'GET') return new Response(JSON.stringify({ items: rows }), { status: 200 });
    const after = Number(url.searchParams.get('after') ?? 0);
    const page = rows.filter((r) => Number(r.id) > after).slice(0, 500);
    const shown = page.map((r) => (body.IncludeFields ? Object.fromEntries(Object.entries(r).filter(([k]) => body.IncludeFields.includes(k))) : r)) as any[];
    const next = page.length === 500 ? `${url.origin}${url.pathname}?after=${shown[499].id ?? 0}` : null;
    return new Response(JSON.stringify({ items: shown, pageDetails: { nextPageUrl: next } }), { status: 200 });
  });
  return calls;
}

test('a field list always carries id, so more than 500 records are each read once', async () => {
  const calls = autotask(Array.from({ length: 1200 }, (_, i) => ({ id: i + 1, hoursWorked: 1, extra: 'x' })));
  const got = await client().query<any>('TimeEntries', [{ op: 'gte', field: 'id', value: 0 }] as never, { includeFields: ['hoursWorked'], maxRecords: 5000 });
  expect(got).toHaveLength(1200);
  expect(new Set(got.map((r) => r.id)).size).toBe(1200);
  expect(calls).toHaveLength(3);
  expect(calls[0]!.body.IncludeFields).toEqual(['id', 'hoursWorked']);
});
test('a field list that has id is sent as it is', async () => {
  const calls = autotask([]);
  await client().query('TimeEntries', [{ op: 'gte', field: 'id', value: 0 }] as never, { includeFields: ['hoursWorked', 'id'] });
  expect(calls[0]!.body.IncludeFields).toEqual(['hoursWorked', 'id']);
});
test('records under a parent take one GET, with no /query attempt first', async () => {
  const calls = autotask([{ id: 1 }]);
  expect(await client().childQuery('Tickets', 5, 'Notes')).toEqual([{ id: 1 }]);
  expect(calls.map((c) => [c.method, c.path.replace(/^.*(?=\/Tickets)/, '')])).toEqual([['GET', '/Tickets/5/Notes']]);
});

test('repeating a dry run in one conversation reads again instead of replaying the first answer', async () => {
  const s = new AutotaskService({ name: 't', version: '1', autotask: { username: 'u', secret: 's', integrationCode: 'i' } } as any, logger), h = new AutotaskToolHandler(s, logger);
  const reads = jest.spyOn(s, 'httpClient').mockResolvedValue({ query: async () => [] } as never);
  const call = () => h.callTool('autotask_adjust_contract_service_price', { contractServiceID: 1, newUnitPrice: 5, effectiveDate: 'next_open' }, { source: 'test', conversationId: 'conv-1' });
  await call(); await call();
  expect(reads).toHaveBeenCalledTimes(2);
});
