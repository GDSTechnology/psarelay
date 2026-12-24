// What went straight to Autotask, why and for whom: recorded where the read is decided, saved per hour, and turned
// into suggestions for the console's Requests page.
import { AutotaskHttpClient, setReadInterceptor, _resetRateLimitCooldowns } from '../src/services/autotask-http';
import { runToolCall, runJob, noteToolAudit, noteRawRequest, startApiCall, toolGapStats, _resetCallLog } from '../src/services/call-log';
import { filterFieldNames, requestFieldNames, liveWhyFor, recordDirectCall, returnDirectCalls, setDirectCallRecording, takeDirectCalls, type DirectCallRow } from '../src/services/direct-calls';
import { directCallReport, saveDirectCalls, startDirectCallPersistence, flushDirectCalls, suggestionsFrom, type DirectDbRow } from '../src/db/direct-call-store';
import { coveringTool } from '../src/admin/server';
import { _resetHttpCache } from '../src/services/http-cache';
import { Logger } from '../src/utils/logger';

const who = (app: string, person = '') => ({ app, appHow: 'client' as const, person, personHow: '' as const, address: '172.19.0.1', client: 'Go-http-client/1.1' });
const audit = (app: string, outcome = 'ok', error?: string) => noteToolAudit({ outcome, durationMs: 1, source: 'unknown', ip: '172.19.0.1', userAgent: 'Go-http-client/1.1', error, who: who(app, 'r:5') });
const raw = (app: string, method: string, path: string, body?: unknown, outcome = 'ok', send = true) => runToolCall('autotask_raw_request', async () => {
  noteRawRequest(method, path, body);
  if (send) startApiCall(method, path)(outcome === 'ok' ? 200 : 500, outcome === 'ok' ? undefined : 'boom');
  audit(app, outcome, outcome === 'ok' ? undefined : 'boom');
  return { isError: outcome !== 'ok' };
});
const tool = (app: string, name: string, outcome = 'ok') => runToolCall(name, async () => { audit(app, outcome, outcome === 'ok' ? undefined : 'needs a billing code'); return { isError: outcome !== 'ok' }; });

beforeEach(() => { _resetCallLog(); setDirectCallRecording(false); setDirectCallRecording(true); _resetHttpCache(); _resetRateLimitCooldowns(); });
afterEach(() => { setReadInterceptor(null); jest.restoreAllMocks(); });
afterAll(() => setDirectCallRecording(false));

describe('names only', () => {
  test('filter fields, nested groups and user-defined fields; never a value or an odd "field"', () => {
    expect(filterFieldNames([{ op: 'eq', field: 'status', value: 'SECRET' }, { op: 'or', items: [{ op: 'eq', field: 'companyID', value: 7 }, { op: 'eq', field: 'Site Code', udf: true, value: 'SECRET' }] }, { op: 'eq', field: 'pat@example.com', value: 1 }]))
      .toBe('companyID,status,udf:Site Code');
    expect(requestFieldNames({ title: 'SECRET', companyID: 1, 'pat@example.com': 1 })).toBe('companyID,title');
    expect(requestFieldNames([1])).toBe('');
    expect(filterFieldNames(Array.from({ length: 20 }, (_, i) => ({ field: `f${String(i).padStart(2, '0')}` }))).split(',')).toHaveLength(13);
  });
  test('the path explains reads the mirror is never asked for', () => {
    expect(liveWhyFor('/Tickets/entityInformation/fields').reason).toBe('metadata');
    expect(liveWhyFor('/Tickets/5/Notes/query').reason).toBe('child_records');
    expect(liveWhyFor('/Tickets/query/count').reason).toBe('count');
    expect(liveWhyFor('/ThresholdInformation').reason).toBe('system');
    expect(liveWhyFor('/Tickets/query').reason).toBe('not_asked');
  });
});

describe('the reason travels from the decision to the Autotask call', () => {
  const client = () => {
    const c = new AutotaskHttpClient('direct@example.com', 's', 'i', 'https://ws.example.test/ATServicesRest/', new Logger('error'));
    jest.spyOn(c as any, 'baseUrl').mockResolvedValue('https://ws.example.test/ATServicesRest/v1.0');
    return c;
  };
  const answer = (...bodies: unknown[]) => { const f = jest.spyOn(globalThis, 'fetch'); for (const b of bodies) f.mockResolvedValueOnce(new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } })); return f; };
  const run = (fn: () => Promise<unknown>) => runToolCall('autotask_search_tickets', async () => { await fn(); audit('ChatGPT'); return {}; });

  test('a mirror miss, in parallel with another read that has its own reason', async () => {
    setReadInterceptor({
      query: async (_t, entity, _f, _l, miss) => { miss?.(entity === 'Quotes' ? 'not_mirrored' : 'stale'); return null; },
      get: async (_t, _e, _i, miss) => { miss?.('not_in_mirror'); return undefined; },
    });
    const c = client();
    answer({ items: [], pageDetails: {} }, { items: [], pageDetails: {} }, { item: { id: 9 } });
    await run(() => Promise.all([c.query('Quotes', [{ op: 'eq', field: 'opportunityID', value: 1 }]), c.query('Tickets', [{ op: 'eq', field: 'status', value: 1 }]), c.get('Tickets', 9)]));
    const rows = takeDirectCalls();
    expect(rows).toHaveLength(3);
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ route: 'tool', target: 'POST /Quotes/query', reason: 'not_mirrored', fields: 'opportunityID', tool: 'autotask_search_tickets', app: 'ChatGPT', person: 'r:5', calls: 1, errors: 0 }),
      expect.objectContaining({ target: 'POST /Tickets/query', reason: 'stale', fields: 'status' }),
      expect.objectContaining({ target: 'GET /Tickets/{id}', reason: 'not_in_mirror', fields: 'id' }),
    ]));
  });

  test('pages of one search are one kind of request; too large and fresh reads say so', async () => {
    setReadInterceptor({ query: async () => { throw new Error('must not be asked'); }, get: async () => undefined });
    const c = client();
    answer({ items: [{ id: 1 }], pageDetails: { nextPageUrl: 'https://ws.example.test/ATServicesRest/v1.0/Tickets/query/next?paging=x' } }, { items: [{ id: 2 }], pageDetails: {} }, { items: [], pageDetails: {} });
    await run(async () => { await c.query('Tickets', [{ op: 'gte', field: 'id', value: 0 }], { maxRecords: 100_000 }); await c.query('Tickets', [{ op: 'gte', field: 'id', value: 0 }], { noCache: true }); });
    expect(takeDirectCalls().map((r) => [r.target, r.reason, r.calls]).sort()).toEqual([['POST /Tickets/query', 'fresh_requested', 1], ['POST /Tickets/query', 'too_large', 2]]);
  });

  test('answered by the mirror: nothing to record for a tool, but a raw request still counts', async () => {
    setReadInterceptor({ query: async () => [{ id: 1 }], get: async () => undefined });
    const c = client();
    const f = answer();
    await run(() => c.query('Tickets', [{ op: 'eq', field: 'status', value: 1 }]));
    expect(takeDirectCalls()).toEqual([]);
    const body = { filter: [{ op: 'eq', field: 'status', value: 1 }] };
    await runToolCall('autotask_raw_request', async () => { noteRawRequest('POST', '/Tickets/query', body); await c.rawRequest('POST', '/Tickets/query', body); audit('ChatGPT'); return {}; });
    expect(takeDirectCalls()).toEqual([expect.objectContaining({ route: 'raw', target: 'POST /Tickets/query', reason: 'answered_locally', fields: 'status', calls: 1 })]);
    expect(f).not.toHaveBeenCalled();
  });

  test('a raw request keeps the mirror\'s reason', async () => {
    setReadInterceptor({ query: async (_t, _e, _f, _l, miss) => { miss?.('unknown_field'); return null; }, get: async () => undefined });
    const c = client(); answer({ items: [], pageDetails: {} });
    const body = { filter: [{ op: 'eq', field: 'companyId', value: 1 }] };
    await runToolCall('autotask_raw_request', async () => { noteRawRequest('POST', '/Tickets/query', body); await c.rawRequest('POST', '/Tickets/query', body); audit('n8n'); return {}; });
    expect(takeDirectCalls()).toEqual([expect.objectContaining({ route: 'raw', reason: 'unknown_field', fields: 'companyId', app: 'n8n' })]);
  });
});

describe('who and what', () => {
  test('an integration key is named; PSArelay\'s own jobs are not requests', async () => {
    await runJob('integration: Booking', async () => { startApiCall('POST', '/Quotes/query')(200); });
    await runJob('shadow sync', async () => { startApiCall('POST', '/Tickets/query')(200); });
    startApiCall('GET', '/Tickets/5')(200);
    expect(takeDirectCalls()).toEqual([expect.objectContaining({ app: 'Booking', tool: '', target: 'POST /Quotes/query', calls: 1 })]);
  });

  test('a tool failure explains a raw request for the same records, for that application only', async () => {
    await tool('ChatGPT', 'autotask_create_product', 'error');
    await tool('ChatGPT', 'autotask_search_companies');
    await raw('n8n', 'POST', '/Products', { name: 'x' });
    await raw('ChatGPT', 'POST', '/Products', { name: 'x', productBillingCodeID: 1 });
    await raw('ChatGPT', 'POST', '/Products', { name: 'y' });
    const rows = takeDirectCalls();
    expect(rows.map((r) => [r.app, r.reason, r.afterTool, r.fields])).toEqual([
      ['n8n', 'write', '', 'name'], ['ChatGPT', 'write', 'autotask_create_product', 'name,productBillingCodeID'], ['ChatGPT', 'write', '', 'name']]);
    expect(toolGapStats(24).fallbacks).toEqual([expect.objectContaining({ failedTool: 'autotask_create_product', thenRaw: 'POST /Products', count: 1 })]);
    expect(toolGapStats(24).raw[0]!.callers.map((c) => c.caller).sort()).toEqual(['ChatGPT · 172.19.0.1 · Go-http-client/1.1', 'n8n · 172.19.0.1 · Go-http-client/1.1']);
  });

  test('a refused raw request is "not sent"; a failure keeps the error', async () => {
    await raw('ChatGPT', 'POST', '/Companies', { companyName: 'x' }, 'ok', false);
    await raw('ChatGPT', 'PATCH', '/Tickets', { id: 1 }, 'error');
    expect(takeDirectCalls().map((r) => [r.reason, r.errors, r.lastError])).toEqual([['not_sent', 0, ''], ['write', 1, 'boom']]);
  });
});

const row = (o: Partial<DirectDbRow>): DirectDbRow => ({ route: 'raw', target: 'POST /Products/query', reason: 'not_mirrored', fields: '', tool: 'autotask_raw_request', app: 'ChatGPT', after_tool: '', calls: 1, errors: 0, last_at: '2026-12-24T08:00:00Z', last_error: null, ...o });

describe('suggestions', () => {
  test('fix, build, mirror, switch — in that order, with callers and fields', () => {
    const s = suggestionsFrom([
      row({ target: 'POST /Tickets/query', calls: 9 }),
      row({ route: 'tool', target: 'POST /Quotes/query', tool: 'autotask_search_quotes', calls: 15, fields: 'opportunityID' }),
      row({ route: 'tool', target: 'POST /Quotes/query', tool: 'autotask_get_quote', app: '', calls: 10, fields: 'id' }),
      row({ target: 'PATCH /Widgets', reason: 'write', calls: 3, fields: 'a,b', errors: 1, last_error: 'no' }),
      row({ target: 'POST /Products', reason: 'write', after_tool: 'autotask_create_product' }),
    ], coveringTool);
    expect(s.map((x) => [x.kind, x.key, x.calls])).toEqual([
      ['fix', 'fix:autotask_create_product|POST /Products', 1], ['build', 'raw:PATCH /Widgets', 3], ['mirror', 'mirror:Quotes|not_mirrored', 25], ['switch', 'switch:POST /Tickets/query', 9]]);
    expect(s[2]).toMatchObject({ title: 'Mirror Quotes', apps: [{ app: 'ChatGPT', calls: 15 }, { app: 'not identified', calls: 10 }], fields: ['opportunityID', 'id'] });
    expect(s[1]).toMatchObject({ errors: 1, lastError: 'no' });
  });
  test('normal live reads, rare ones and refused requests are not suggestions', () => {
    expect(suggestionsFrom([
      row({ route: 'tool', reason: 'recently_written', calls: 500 }), row({ route: 'tool', reason: 'metadata', calls: 500 }),
      row({ route: 'tool', reason: 'not_mirrored', calls: 19 }), row({ reason: 'not_sent' })], coveringTool)).toEqual([]);
  });
});

describe('storage', () => {
  const call = { route: 'raw' as const, target: 'POST /X', reason: 'write' as const, fields: '', tool: 't', app: 'a', person: '', afterTool: '', calls: 1, errors: 0, lastError: '' };
  const logger = { warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() } as never;

  test('same kind in the same hour is one row; a failed save is kept and retried', async () => {
    recordDirectCall(call); recordDirectCall({ ...call, errors: 1, lastError: 'e' });
    const rows = takeDirectCalls();
    expect(rows).toEqual([expect.objectContaining({ calls: 2, errors: 1, lastError: 'e' })]);
    await expect(saveDirectCalls({ query: jest.fn().mockRejectedValue(new Error('down')) } as never, rows)).rejects.toThrow('down');
    expect(takeDirectCalls()).toEqual(rows);
  });

  test('bounded: past the limit new kinds are counted together', () => {
    returnDirectCalls(Array.from({ length: 5000 }, (_, i): DirectCallRow => ({ ...call, target: `POST /X${i}`, hour: 0, lastAt: 1 })));
    recordDirectCall({ ...call, target: 'POST /New1' }); recordDirectCall({ ...call, target: 'POST /New2' });
    const rows = takeDirectCalls();
    expect(rows).toHaveLength(5001);
    expect(rows[5000]).toMatchObject({ target: 'Other (too many kinds)', calls: 2 });
  });

  test('without the table nothing is recorded', async () => {
    setDirectCallRecording(false);
    const stop = await startDirectCallPersistence({ query: jest.fn().mockResolvedValue({ rows: [{ t: null }] }) } as never, logger);
    recordDirectCall(call);
    expect(takeDirectCalls()).toEqual([]);
    stop();
  });

  test('the report saves what is waiting first and marks what is already on the board', async () => {
    const query = jest.fn(async (sql: string) => {
      if (/to_regclass/.test(sql)) return { rows: [{ t: 'direct_call_hour' }] };
      if (/GROUP BY/.test(sql)) return { rows: [row({ target: 'PATCH /Widgets', reason: 'write', calls: 3 }), row({ route: 'tool', reason: 'recently_written', calls: 7 })] };
      if (/min\(hour\)/.test(sql)) return { rows: [{ at: new Date('2026-12-24T00:00:00Z') }] };
      if (/capability_gap/.test(sql)) return { rows: [{ id: '4', dedupe_key: 'raw:PATCH /Widgets', status: 'planned' }] };
      return { rows: [] };
    });
    const stop = await startDirectCallPersistence({ query } as never, logger, 3_600_000);
    recordDirectCall(call);
    const r = await directCallReport({ query } as never, 7, coveringTool);
    expect(query.mock.calls.some(([sql]) => /INSERT INTO direct_call_hour/.test(sql))).toBe(true);
    expect(r).toMatchObject({ totals: { raw: 3, live: 7 }, recordingSince: '2026-12-24T00:00:00.000Z', reasons: [{ reason: 'recently_written', calls: 7 }] });
    expect(r.suggestions).toEqual([expect.objectContaining({ key: 'raw:PATCH /Widgets', request: { id: 4, status: 'planned' } })]);
    await flushDirectCalls(); stop();
  });
});
