// Fewer Autotask calls and smaller context: ticket lookups from the mirror, slow tables looked at every 30 minutes,
// the short tool list with its search, lean replies, and autotask_execute_tool running with the inner tool's own guards.
import { _setShadowRuntime, maxAgeFor, mirrorQuery, uniqueLookup } from '../src/db/shadow-runtime';
import { ShadowSync } from '../src/db/shadow-sync';
import { shadowEntity, slowPollMinutes } from '../src/db/shadow-entities';
import { TOOL_CATEGORIES, TOOL_DEFINITIONS, EVERYDAY_TOOLS, META_TOOLS } from '../src/handlers/tool.definitions';
import { AutotaskToolHandler } from '../src/handlers/tool.handler';
import { AutotaskService } from '../src/services/autotask.service';
import { setOverride, _resetSettings } from '../src/admin/settings';
import { noteTenantUsage } from '../src/services/call-log';
import { filterShape } from '../src/integrations/read-api';
import { isAutomation, leanReply, toolListMode, toolListParam, withoutEmpty } from '../src/utils/connection-mode';
import { getImpersonationResourceId, runWithRequestContext } from '../src/utils/request-context';
import { searchTools } from '../src/utils/tool-search';
import { rememberClient } from '../src/services/usage';
import { isLookupTool, isWriteTool } from '../src/admin/tool-gate';
import { Logger } from '../src/utils/logger';

const logger = new Logger('error');
const config = { name: 't', version: '1', autotask: { username: 'u', secret: 's', integrationCode: 'c' } } as any;
const setOverrides = (o: Record<string, unknown>) => { for (const [k, v] of Object.entries(o)) setOverride(k, v); };
const handler = () => new AutotaskToolHandler(new AutotaskService(config, logger), logger);

describe('ticket lookups answered from the mirror', () => {
  const OLD = { id: 5, ticketNumber: 'T20240101.0001', status: 5 };
  const rt = (over: { rows?: any[]; dirty?: number[]; justWritten?: boolean } = {}) => {
    const query = jest.fn(async (_e: string, _f: any, _o: any) => ({ rows: over.rows ?? [OLD], total: 1 }));
    _setShadowRuntime({
      maxAgeSeconds: 900, serveReads: true,
      store: { query, freshness: async () => ({ ready: true, ageSeconds: 60, windowFrom: '2026-06-01', rows: 1 }), fieldNames: async () => ['id', 'ticketNumber', 'status', 'title', 'createDate'] },
      sync: { writtenWithin: () => !!over.justWritten, isDirty: (_: string, id: number) => (over.dirty ?? []).includes(id) },
    } as any);
    return query;
  };
  afterEach(() => _setShadowRuntime(null));
  const byNumber = [{ op: 'eq', field: 'ticketNumber', value: 'T20240101.0001' }];

  test('found by number: served, also when PSArelay just wrote another ticket', async () => {
    rt(); expect(await mirrorQuery('Tickets', byNumber, 5)).toEqual({ ok: true, rows: [OLD], ageSeconds: 60 });
    rt({ justWritten: true }); expect(await mirrorQuery('Tickets', byNumber, 5)).toMatchObject({ ok: true });
  });
  test('not in the mirror, or waiting for a re-read: live', async () => {
    rt({ rows: [] }); expect(await mirrorQuery('Tickets', byNumber, 5)).toEqual({ ok: false, reason: 'outside_window' });
    rt({ dirty: [5] }); expect(await mirrorQuery('Tickets', byNumber, 5)).toEqual({ ok: false, reason: 'outside_window' });
    rt({ rows: [], justWritten: true }); expect(await mirrorQuery('Tickets', byNumber, 5)).toEqual({ ok: false, reason: 'recently_written' });
  });
  test('a list of ids needs every one of them', async () => {
    rt(); expect(await mirrorQuery('Tickets', [{ op: 'in', field: 'id', value: [5, 6] }], 500)).toMatchObject({ ok: false });
    rt(); expect(await mirrorQuery('Tickets', [{ op: 'in', field: 'id', value: [5, 5] }], 500)).toMatchObject({ ok: true });
  });
  test('a search that could match older tickets still goes live, without asking Postgres', async () => {
    const q = rt();
    for (const f of [[{ op: 'contains', field: 'title', value: 'x' }], [{ op: 'beginsWith', field: 'ticketNumber', value: 'T2024' }], [{ op: 'or', items: byNumber }]]) {
      expect(await mirrorQuery('Tickets', f as any, 50)).toEqual({ ok: false, reason: 'outside_window' });
    }
    expect(q).not.toHaveBeenCalled();
  });
  test('only real unique keys count', () => {
    expect(uniqueLookup('Tickets', [{ op: 'eq', field: 'ticketNumber', value: '' }])).toBeNull();
    expect(uniqueLookup('Tickets', [{ op: 'eq', field: 'id', value: '7', udf: true }])).toBeNull();
    expect(uniqueLookup('Invoices', [{ op: 'eq', field: 'ticketNumber', value: 'T1' }])).toBeNull();
  });
});

describe('slow-changing tables are looked at every 30 minutes', () => {
  const T0 = new Date('2026-12-22T12:00:00Z');
  const at = (min: number) => new Date(T0.getTime() + min * 60_000);
  const setup = (entity: string) => {
    const full = { watermark: T0, window_from: new Date('2026-06-01'), last_backfill_at: T0, last_full_at: T0, last_reconcile_at: T0, last_incremental_at: T0, backfill_done: true };
    const states = new Map<string, any>();
    const store = {
      getState: async (e: string) => states.get(e) ?? { ...full, last_incremental_at: e === entity ? T0 : new Date('2100-01-01') },
      saveState: async (e: string, p: any) => { states.set(e, { ...(states.get(e) ?? full), ...p }); },
      upsert: async (_: any, rows: any[]) => rows.length, maxId: async () => 10, markDeleted: async () => 0, liveIdsMatching: async () => [], liveIds: async () => [],
    };
    const read: string[] = [];
    const http = async () => ({ query: async (e: string) => { read.push(e); return []; } });
    const sync = new ShadowSync(http as any, store as any, { info() {}, warn() {}, error() {}, debug() {} } as any, { maxCallsPerRun: 100, pauseAtPct: 85 });
    return { sync, looks: async (now: Date, o?: any) => { read.length = 0; await sync.runOnce(now, o); return read.filter((e) => e === entity).length; } };
  };

  test.each(['TicketCharges', 'BillingItems', 'Invoices', 'ExpenseItems', 'Projects', 'Tasks', 'Contracts'])('%s: skipped until 30 minutes have passed', async (e) => {
    const s = setup(e);
    expect(await s.looks(at(5))).toBe(0);
    expect(await s.looks(at(25))).toBe(0);
    expect(await s.looks(at(29.9))).toBe(1); // a run a few seconds early still counts
    expect(await s.looks(at(35))).toBe(0);
  });
  test('the hourly re-read for edits is not delayed', async () => {
    const s = setup('BillingItems');
    expect(await s.looks(at(45))).toBe(1);
    expect(await s.looks(at(60))).toBe(2); // new rows + the recent window
  });
  test('Tickets are still read on every run', async () => {
    expect(await setup('Tickets').looks(at(5))).toBe(1);
  });
  test('a manual sync, or a PSArelay write to the table, looks at once', async () => {
    expect(await setup('TicketCharges').looks(at(5), { all: true })).toBe(1);
    const s = setup('TicketCharges');
    s.sync.markDirty('TicketCharges', 77);
    expect(await s.looks(new Date(Date.now()))).toBeGreaterThanOrEqual(2); // the row itself, then the table
  });
  test('the copy is trusted for the longer gap, so reads do not go live in between', () => {
    expect(maxAgeFor({ maxAgeSeconds: 900 }, 'ConfigurationItems')).toBe(35 * 60);
    expect(maxAgeFor({ maxAgeSeconds: 900 }, 'BillingItems')).toBe(65 * 60);
    expect(maxAgeFor({ maxAgeSeconds: 900 }, 'Contracts')).toBe(35 * 60);
    expect(maxAgeFor({ maxAgeSeconds: 900, sync: { isFullRefresh: () => true } }, 'CompanyLocations')).toBe(1445 * 60);
    expect(maxAgeFor({ maxAgeSeconds: 900 }, 'Tickets')).toBe(900);
    const ci = shadowEntity('ConfigurationItems');
    expect([slowPollMinutes(ci, {}), slowPollMinutes(ci, { MCP_PG_SHADOW_SLOW_POLL_MINUTES: '0' }), slowPollMinutes(ci, { MCP_PG_SHADOW_SLOW_POLL_MINUTES: 'x' }), slowPollMinutes(shadowEntity('Tickets'), {})]).toEqual([30, 0, 30, 0]);
  });
});

describe('one usage reading for several jobs', () => {
  const service = () => new AutotaskService({ autotask: { username: 'usage@example.com', secret: 's', integrationCode: 'i' } } as any, new Logger('error'));
  const reading = (tenantUsed: number) => noteTenantUsage({ tenantUsed, limit: 10_000, windowMinutes: 60, mcpLastHour: 0 });
  test('a recent low reading answers; an old or high one is taken again; a failure says why', async () => {
    const s = service();
    const ask = jest.spyOn(s, 'getApiUsage').mockResolvedValue({ server: {}, autotask: { usedPct: 41 } } as any);
    reading(1200);
    expect(await s.recentUsagePct()).toBe(12);
    expect(ask).not.toHaveBeenCalled();
    expect(await s.recentUsagePct(-1)).toBe(41);
    reading(6000);
    expect(await s.recentUsagePct()).toBe(41);
    expect(ask).toHaveBeenCalledTimes(2);
    ask.mockResolvedValue({ server: {}, autotask: { error: 'HTTP 429 cooldown' } } as any);
    await expect(s.recentUsagePct()).rejects.toThrow('429');
  });
});

describe('who gets the ticket card', () => {
  const ctx = (o: any) => ({ source: 'unknown', ...o }) as any;
  afterEach(() => _resetSettings());
  test('scripts and n8n do not; chat clients and signed-in people do', () => {
    expect(isAutomation(ctx({ origin: { userAgent: 'node' } }))).toBe(true);
    expect(isAutomation(ctx({ source: 'n8n' }))).toBe(true);
    expect(isAutomation(ctx({ origin: { userAgent: 'node' }, autotaskResourceId: 7 }))).toBe(false);
    expect(isAutomation(ctx({ source: 'chatgpt', origin: { userAgent: 'node' } }))).toBe(false);
    for (const ua of ['Go-http-client/1.1', 'openai-mcp/1.0.0 (Codex)', 'nodemon-chat/1', undefined]) expect(isAutomation(ctx({ origin: { userAgent: ua } }))).toBe(false);
  });
  test('a caller name set in the console decides', () => {
    setOverrides({ 'callers.labels': ['Go-http-client=n8n', 'node=Claude'] });
    expect(isAutomation(ctx({ origin: { userAgent: 'Go-http-client/1.1' } }))).toBe(true);
    expect(isAutomation(ctx({ origin: { userAgent: 'node' } }))).toBe(false);
  });
  test('naming an app on the Usage page does not bring its card reads back', () => {
    setOverrides({ 'callers.labels': ['node=Dispatch board'] });
    expect(isAutomation(ctx({ origin: { userAgent: 'node' } }))).toBe(true);
    expect(isAutomation(ctx({ origin: { userAgent: 'node' }, autotaskResourceId: 7 }))).toBe(false);
  });
});

describe('short tool list', () => {
  afterEach(() => _resetSettings());
  const listed = (ctx: any) => runWithRequestContext(ctx, () => handler().listTools());

  test('off unless the connection asks or is named', async () => {
    expect(await listed({ origin: { userAgent: 'node' } })).toHaveLength(TOOL_DEFINITIONS.length);
    expect((await listed({ origin: { toolList: 'short' } })).map((t) => t.name).sort()).toEqual([...EVERYDAY_TOOLS].sort());
  });
  test('named by client, caller name or token; the address wins', () => {
    setOverrides({ 'tools.shortListClients': ['openai-mcp', 'Front desk'], 'callers.labels': ['10.0.0.9=Front desk'] });
    expect(toolListMode({ userAgent: 'openai-mcp/1.0.0' }, undefined)).toBe('short');
    expect(toolListMode({ remoteAddr: '10.0.0.9' }, undefined)).toBe('short');
    expect(toolListMode({ userAgent: 'x' }, 'front desk')).toBe('short');
    expect(toolListMode({ userAgent: 'node' }, 'n8n')).toBe('full');
    expect(toolListMode({ userAgent: 'openai-mcp/1.0.0', toolList: 'full' }, undefined)).toBe('full');
  });
  test('Copilot and VS Code get it by themselves (they cap the number of tools); ?tools=full turns that off', () => {
    expect(toolListMode({ userAgent: 'Mozilla/5.0' }, 'Microsoft 365: ann@example.com')).toBe('short');
    expect(toolListMode({ userAgent: 'node' }, 'Visual Studio Code (sign-in)')).toBe('short');
    expect(toolListMode({ userAgent: 'GitHubCopilotChat/1.0' }, undefined)).toBe('short');
    rememberClient({ name: 'Visual Studio Code' }, { address: '10.0.0.7', userAgent: 'node', tokenId: 4 });
    expect(toolListMode({ remoteAddr: '10.0.0.7', userAgent: 'node' }, 'my token', 4)).toBe('short');
    expect(toolListMode({ remoteAddr: '10.0.0.7', userAgent: 'node' }, 'n8n', 5)).toBe('full');
    expect(toolListMode({ toolList: 'full' }, 'Microsoft 365: ann@example.com')).toBe('full');
    expect(EVERYDAY_TOOLS.length).toBeLessThan(100);
  });
  test('?tools= accepts short and full only', () => {
    const p = (q: string) => toolListParam(new URL(`http://x/mcp${q}`));
    expect([p('?tools=short'), p('?tools=FULL'), p('?tools=1'), p('')]).toEqual(['short', 'full', undefined, undefined]);
  });
  test('every tool on it exists, and it stays under 60,000 characters (about 15,000 tokens)', () => {
    const defs = EVERYDAY_TOOLS.map((n) => TOOL_DEFINITIONS.find((t) => t.name === n));
    expect(defs.every(Boolean)).toBe(true);
    expect(JSON.stringify(defs).length).toBeLessThan(60_000);
  });
});

describe('autotask_find_tools', () => {
  const group = (n: string) => Object.entries(TOOL_CATEGORIES).find(([, c]) => c.tools.includes(n))?.[0] ?? '';
  const top = (q: string, n = 5) => searchTools(TOOL_DEFINITIONS.filter((t) => !META_TOOLS.includes(t.name)) as any[], q, n, group).map((t) => t.name);
  test.each([
    ['move a ticket to another customer', 'autotask_move_ticket_to_company'],
    ['contract milestones', 'autotask_search_contract_milestones'],
    ['unbilled time', 'autotask_report_unbilled_time'],
    ['ticket attachments', 'autotask_search_ticket_attachments'],
    ['delete a quote item', 'autotask_delete_quote_item'],
    ['duplicate contacts', 'autotask_find_duplicate_contacts'],
    ['get_ticket_history', 'autotask_get_ticket_history'],
    ['expense report', 'autotask_create_expense_report'],
  ])('%s', (q, want) => { expect(top(q)).toContain(want); });
  test('nothing for nonsense', () => { expect(top('zzqx')).toEqual([]); expect(top('the of')).toEqual([]); });
  test('answers full schemas, capped', async () => {
    const r = JSON.parse((await handler().callTool('autotask_find_tools', { query: 'ticket', limit: 99 })).content[0].text);
    expect(r.data).toHaveLength(15);
    expect(r.data[0]).toEqual(expect.objectContaining({ name: expect.any(String), group: expect.any(String), inputSchema: expect.any(Object) }));
    expect((await handler().callTool('autotask_find_tools', { query: ' ' })).isError).toBe(true);
  });
});

describe('autotask_execute_tool runs the tool with its own guards', () => {
  const exec = (h: any, toolName: string, args: any, extra: any = {}) => h.callTool('autotask_execute_tool', { toolName, arguments: args, ...extra });
  test('a destructive tool still needs confirm', async () => {
    const h = handler();
    const del = jest.spyOn((h as any).autotaskService, 'deleteQuoteItem').mockResolvedValue(undefined);
    const direct = await h.callTool('autotask_delete_quote_item', { quoteId: 1, quoteItemId: 2 });
    const via = await exec(h, 'autotask_delete_quote_item', { quoteId: 1, quoteItemId: 2 });
    expect(via.content[0].text).toBe(direct.content[0].text);
    expect(del).not.toHaveBeenCalled();
  });
  test("a signed-in person's write goes out as that person", async () => {
    const h = handler();
    let as: number | undefined;
    jest.spyOn((h as any).autotaskService, 'createCompanyNote').mockImplementation(async () => { as = getImpersonationResourceId(); return 9; });
    await runWithRequestContext({ auth: { tokenId: 1, tokenName: 'p', resourceId: 42, delegate: false } }, () => exec(h, 'autotask_create_company_note', { companyId: 1, title: 'a', description: 'b' }));
    expect(as).toBe(42);
  });
  test('arguments sent as text work; unusable requests explain themselves', async () => {
    const h = handler();
    expect(JSON.parse((await exec(h, 'autotask_list_category_tools', '{"category":"contacts"}')).content[0].text).data.length).toBeGreaterThan(0);
    for (const [t, a] of [['autotask_execute_tool', {}], ['', {}], ['autotask_whoami', '{bad']] as const) expect((await exec(h, t, a)).isError).toBe(true);
    expect((await exec(h, 'autotask_nope', {})).content[0].text).toContain('Unknown tool: autotask_nope');
  });
});

describe('autotask_run_lookup runs lookups only', () => {
  const REVIEWED = ['backfill_history', 'bulk_adjust_service_price', 'change_plan_revert', 'contract_plan_move_lines', 'delete_task', 'get_complete_project_context', 'merge_dependency_inventory', 'merge_discover', 'merge_verify', 'pricing_build_change_plan', 'reconcile_check_sync_drift'].map((n) => `autotask_${n}`);
  const run = (h: any, toolName: any, args: any = {}) => h.callTool('autotask_run_lookup', { toolName, arguments: args });
  test('is marked read-only; a lookup answers as a direct call does', async () => {
    expect(TOOL_DEFINITIONS.find((t) => t.name === 'autotask_run_lookup')?.annotations).toMatchObject({ readOnlyHint: true });
    const h = handler();
    const direct = await h.callTool('autotask_list_category_tools', { category: 'contacts' });
    expect((await run(h, 'autotask_list_category_tools', { category: 'contacts' })).content[0].text).toBe(direct.content[0].text);
  });
  test('no tool that can write gets through, confirm or not', async () => {
    const h = handler();
    const dispatch = jest.spyOn(h as any, 'dispatchToolCall');
    const writers = TOOL_DEFINITIONS.filter((t) => isWriteTool(t.name) || (t.annotations as any)?.readOnlyHint !== true).map((t) => t.name);
    expect(writers).toEqual(expect.arrayContaining(['autotask_raw_request', 'autotask_find_or_create_contact', 'autotask_update_ticket', 'autotask_bulk_inactivate', 'autotask_execute_tool', 'autotask_change_plan_execute']));
    for (const w of [...writers, 'autotask_run_lookup']) {
      expect(isLookupTool(w)).toBe(false);
      const r = await run(h, w, { confirm: true, toolName: 'autotask_update_ticket' });
      expect([w, r.isError, /is not a lookup/.test(r.content[0].text)]).toEqual([w, true, true]);
    }
    expect(dispatch.mock.calls.every((c) => c[0] === 'autotask_run_lookup')).toBe(true); // the named tool never ran
  });
  // Named like a change, marked read-only: each was checked by hand to write nothing to Autotask. Check a new one before adding it.
  test('write-sounding names among the lookups are the reviewed ones', () => {
    const verb = /_(create|update|delete|add|remove|set|log|complete|apply|move|start|close|build|extend|link|assign|approve|post|execute|merge|sync|bulk|revert|import|backfill)(_|$)/;
    expect(TOOL_DEFINITIONS.filter((t) => isLookupTool(t.name) && verb.test(t.name)).map((t) => t.name).sort()).toEqual(REVIEWED);
  });
  test('unusable requests explain themselves', async () => {
    const h = handler();
    expect((await run(h, 'autotask_nope')).content[0].text).toContain('Unknown tool: autotask_nope');
    for (const [t, a] of [[undefined, {}], ['autotask_whoami', '{bad'], ['autotask_whoami', [1]]] as const) expect((await run(h, t, a)).isError).toBe(true);
  });
  test('find_tools says which one to use', async () => {
    const r = JSON.parse((await handler().callTool('autotask_find_tools', { query: 'company holidays', limit: 15 })).content[0].text);
    const by = new Map(r.data.map((t: any) => [t.name, t.runWith]));
    expect(by.get('autotask_list_holidays')).toBe('autotask_run_lookup');
    expect(by.get('autotask_create_holiday')).toBe('autotask_execute_tool');
  });
});

describe('lean replies', () => {
  const contact = { id: 3, firstName: 'A', faxNumber: null, note: '', isActive: 0, tags: [], addressLine: null, additionalAddressInformation: null, alternatePhone: null };
  const get = async (toolList?: 'short') => {
    const h = handler();
    jest.spyOn((h as any).autotaskService, 'getContactFull').mockResolvedValue({ contact, names: {} } as any);
    jest.spyOn(h as any, 'enhanceItems').mockImplementation(async (x: any) => x);
    return JSON.parse((await runWithRequestContext({ origin: toolList ? { toolList } : {} }, () => h.callTool('autotask_get_contact', { id: 3, contactId: 3, contactID: 3 }))).content[0].text);
  };
  test('only on the short list; zero, false and empty lists stay', async () => {
    const lean = await get('short');
    expect(lean.data.contact).toEqual({ id: 3, firstName: 'A', isActive: 0, tags: [] });
    expect((await get()).data.contact).toMatchObject({ faxNumber: null, note: '' });
    expect(withoutEmpty([null, { a: false, b: null }])).toEqual([null, { a: false }]);
    expect(withoutEmpty({ userDefinedFields: [{ name: 'Rack', value: null }, { name: 'Port', value: '0' }, { name: 'Note', value: '' }] })).toEqual({ userDefinedFields: [{ name: 'Port', value: '0' }] });
    expect(withoutEmpty([{ name: 'a', value: null, id: 1 }])).toEqual([{ name: 'a', id: 1 }]); // a record, not a custom field
  });
  test('says fields were left out, never grows a reply, leaves other text alone', () => {
    const big = JSON.stringify({ message: 'm', data: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`field${i}`, null])) });
    expect(JSON.parse(leanReply(big))).toEqual({ message: 'm', data: {}, note: 'Fields with no value are left out.' });
    expect(leanReply('{"a":1}')).toBe('{"a":1}');
    expect(leanReply('plain')).toBe('plain');
  });
});

test('the mirror-miss log names fields and operators, never values', () => {
  expect(filterShape([{ op: 'gte', field: 'lastModifiedDateTime', value: 'SECRET' }, { op: 'or', items: [{ op: 'eq', field: 'companyID', value: 77 }] }])).toBe('lastModifiedDateTime gte, or(companyID eq)');
});
