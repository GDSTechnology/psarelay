// Console → Usage: which application and person is behind each tool call, how sure PSArelay is, and the report.
import { identifyCall, rememberClient, recordUsage, takeUsage, returnUsage, setUsageRecording, cleanName, _resetUsage } from '../src/services/usage';
import { runToolCall, noteToolAudit, startApiCall, noteCacheHit, recentToolCalls, callerSummary, _resetCallLog } from '../src/services/call-log';
import { appUsageReport, saveUsage, startUsagePersistence, flushUsage, usageCsvRows, usageReportFrom, type UsageDbRow } from '../src/db/usage-store';
import { setOverride, _resetSettings } from '../src/admin/settings';

beforeEach(() => { _resetUsage(); _resetCallLog(); _resetSettings(); });
afterAll(() => { _resetUsage(); _resetSettings(); });

const ctx = (o: Record<string, unknown> = {}, userAgent = 'node', address = '192.0.2.10') => ({ source: 'unknown', origin: { remoteAddr: address, userAgent }, ...o }) as never;
const token = (o: Record<string, unknown> = {}) => ({ tokenId: 1, tokenName: 'Booking app', resourceId: null, delegate: false, ...o }) as never;

describe('the application', () => {
  test('best evidence first: declared, client-name rule, service token, recognised app, sign-in, address rule', () => {
    setOverride('callers.labels', ['192.0.2.77=Dispatch board']);
    expect(identifyCall(ctx({ source: 'n8n' }, 'node', '192.0.2.77'))).toMatchObject({ app: 'n8n', appHow: 'declared' });
    expect(identifyCall(ctx({}, 'node', '192.0.2.77'))).toMatchObject({ app: 'Dispatch board', appHow: 'rule' });
    // The address name never hides an app that is identified some other way.
    expect(identifyCall(ctx({}, 'node', '192.0.2.77'), token())).toMatchObject({ app: 'Booking app', appHow: 'token' });
    expect(identifyCall(ctx({}, 'claude-code/2.0', '192.0.2.77'))).toMatchObject({ app: 'Claude Code', appHow: 'client' });
    expect(identifyCall(ctx({}, 'claude-code/2.0'), token())).toMatchObject({ app: 'Booking app', appHow: 'token' });
    expect(identifyCall(ctx({}, 'claude-code/2.0'))).toMatchObject({ app: 'Claude Code', appHow: 'client' });
    expect(identifyCall(ctx({}, 'openai-mcp/1.0.0 (Codex)'), token({ tokenName: 'ChatGPT (sign-in)' }))).toMatchObject({ app: 'ChatGPT (Codex)', appHow: 'client' });
    expect(identifyCall(ctx({}, 'node'), token({ tokenName: 'ChatGPT (sign-in)' }))).toMatchObject({ app: 'ChatGPT', appHow: 'token' });
    expect(identifyCall(ctx())).toMatchObject({ app: 'Unnamed Node.js app at 192.0.2.10', appHow: 'guess' });
  });
  test('the name given in initialize is remembered for that connection only', () => {
    rememberClient({ name: 'acme-triage', title: 'Acme Triage' }, { address: '192.0.2.10', userAgent: 'node' });
    expect(identifyCall(ctx())).toMatchObject({ app: 'Acme Triage', appHow: 'client' });
    expect(identifyCall(ctx({}, 'node', '192.0.2.11')).appHow).toBe('guess');
    expect(identifyCall(ctx(), token({ tokenName: 'X (sign-in)' })).app).toBe('X'); // another connection: it has a token
  });
  test('client text is one bounded line', () => {
    expect(cleanName(`a\r\nb\u0000c${'x'.repeat(200)}`)).toHaveLength(80);
    expect(cleanName('a\r\nb')).toBe('a b');
    expect(cleanName({ evil: 1 })).toBe('');
  });
});

describe('the person', () => {
  test('verified by sign-in, vouched by a delegate token, or only said', () => {
    expect(identifyCall(ctx({ autotaskResourceId: 5, identityVerified: true }), token({ resourceId: 5 }))).toMatchObject({ person: 'r:5', personHow: 'verified' });
    expect(identifyCall(ctx({ requestingUserEmail: 'Pat@Example.com', identityVerified: true }), token({ delegate: true }))).toMatchObject({ person: 'e:pat@example.com', personHow: 'vouched' });
    expect(identifyCall(ctx({ requestingUserEmail: 'pat@example.com' }))).toMatchObject({ person: 'e:pat@example.com', personHow: 'said' });
    expect(identifyCall(ctx())).toMatchObject({ person: '', personHow: '' });
  });
  test('an unlinked Microsoft 365 person is that person, whatever resource the call claims', () => {
    const m365 = { tenantId: 't', oid: 'o', upn: 'New@Example.com' };
    expect(identifyCall(ctx({ autotaskResourceId: 5 }), token({ m365, tokenName: 'Microsoft 365: new@example.com' }))).toMatchObject({ app: 'Microsoft 365 Copilot', person: 'e:new@example.com', personHow: 'verified' });
  });
});

describe('counting', () => {
  const call = (tool: string, who: ReturnType<typeof identifyCall>, body: () => void, outcome = 'ok') =>
    runToolCall(tool, async () => { body(); noteToolAudit({ outcome, durationMs: 1, source: 'unknown', user: 'Pat Example', ip: who.address, userAgent: who.client, who }); return {}; });

  test('Autotask calls, local reads, accepted changes and failures, per hour and tool', async () => {
    setUsageRecording(true);
    const who = identifyCall(ctx());
    await call('autotask_update_ticket', who, () => { startApiCall('GET', '/Tickets/5')(200); startApiCall('PATCH', '/Tickets')(200); startApiCall('PATCH', '/Contacts')(404); noteCacheHit('/Companies/1'); });
    await call('autotask_update_ticket', who, () => undefined, 'error');
    await call('autotask_search_tickets', who, () => startApiCall('POST', '/Tickets/query')(200), 'not-found');
    const rows = takeUsage();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ tool: 'autotask_update_ticket', calls: 2, errors: 1, changes: 1, live: 3, local: 1 });
    expect(rows[1]).toMatchObject({ tool: 'autotask_search_tickets', calls: 1, errors: 0, changes: 0, live: 1 });
    expect(rows[0]!.hour % 3_600_000).toBe(0);
    // The Calls page shows the same names.
    expect(recentToolCalls()[0]).toMatchObject({ app: who.app, appHow: 'guess', user: 'Pat Example' });
    expect(callerSummary(60).callers[0]).toMatchObject({ app: who.app, user: 'Pat Example', calls: 3 });
  });
  test('nothing piles up while recording is off, and new names are capped', () => {
    const zero = { errors: 0, changes: 0, live: 0, local: 0 };
    recordUsage(identifyCall(ctx()), 't', zero);
    expect(takeUsage()).toEqual([]);
    setUsageRecording(true);
    for (let i = 0; i < 5100; i++) recordUsage({ ...identifyCall(ctx()), app: `app ${i}` }, 't', zero);
    const rows = takeUsage();
    expect(rows).toHaveLength(5001);
    expect(rows.reduce((n, r) => n + r.calls, 0)).toBe(5100);
  });
  test('a failed save keeps the counts for the next one, and saved batches are not added twice', async () => {
    setUsageRecording(true);
    for (let i = 0; i < 700; i++) recordUsage({ ...identifyCall(ctx()), app: `app ${i}` }, 't', { errors: 0, changes: 0, live: 0, local: 0 });
    let n = 0;
    await expect(saveUsage({ query: async () => { if (++n === 2) throw new Error('down'); return { rows: [] }; } } as never, takeUsage())).rejects.toThrow('down');
    const left = takeUsage();
    expect(left).toHaveLength(200);
    returnUsage(left); returnUsage(left);
    expect(takeUsage()[0]!.calls).toBe(2);
  });
  test('without the table nothing is recorded and the server runs on', async () => {
    const warn = jest.fn();
    const stop = await startUsagePersistence({ query: async () => ({ rows: [{ t: null }] }) } as never, { warn } as never);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/run the migrations \(0034\)/));
    recordUsage(identifyCall(ctx()), 't', { errors: 0, changes: 0, live: 0, local: 0 });
    expect(takeUsage()).toEqual([]);
    stop();
    await flushUsage();
  });
});

describe('the report', () => {
  const row = (o: Partial<UsageDbRow>): UsageDbRow => ({ app: 'ChatGPT', app_how: 'client', person: '', person_how: '', address: '198.51.100.1', client: 'node', tool: 'autotask_search_tickets', calls: 1, errors: 0, changes: 0, live: 1, local: 1, last_at: '2026-12-22T10:00:00Z', ...o });
  const people = [{ id: 5, firstName: 'Pat', lastName: 'Example', email: 'pat@example.com', licenseType: 1 }, { id: 6, firstName: 'Api', lastName: 'User', email: 'shared@example.com', licenseType: 7 }];
  const opts = { days: 7, recordingSince: null, nameApp: () => null };

  test('one person, however they were named; the surest evidence wins', () => {
    const r = usageReportFrom([row({ person: 'e:pat@example.com', person_how: 'said', app: 'Bot' }), row({ person: 'r:5', person_how: 'verified', calls: 3 }), row({ person: 'e:shared@example.com', person_how: 'said' })], [], [], people, opts);
    expect(r.people.map((p) => [p.name, p.calls, p.how])).toEqual([['Pat Example', 4, 'verified'], ['shared@example.com', 1, 'said']]);
    expect(r.people.map((p) => p.unverifiedCalls)).toEqual([1, 1]);
    expect(r.people[0]!.apps).toEqual([{ app: 'ChatGPT', calls: 3 }, { app: 'Bot', calls: 1 }]);
  });
  test('possible people: signed in from the same address, never a shared or cloud one', () => {
    const at = (address: string, app = 'Script') => usageReportFrom([row({ app: 'Claude Code', person: 'r:5', person_how: 'verified', address }), row({ app, address })], [], [], people, opts).apps.find((a) => a.app === app)!.possible;
    expect(at('192.0.2.10')).toEqual([{ name: 'Pat Example', why: 'signed in from the same address (192.0.2.10)' }]);
    expect(at('172.19.0.1')).toEqual([]);
    expect(at('192.0.2.10', 'ChatGPT')).toEqual([]);
    const said = usageReportFrom([row({ app: 'Bot', person: 'r:5', person_how: 'said', address: '192.0.2.10' }), row({ app: 'Script', address: '192.0.2.10' })], [], [], people, opts);
    expect(said.apps.find((a) => a.app === 'Script')!.possible).toEqual([]);
  });
  test('service tokens and integration keys: who set them up is a lead', () => {
    const r = usageReportFrom([row({ app: 'Booking app', app_how: 'token' })], [{ name: 'CRM', created_by: 'jo', mirror: 90, live: 5, refused: 3, writes: 2, last_at: '2026-12-22T11:00:00Z' }], [{ name: 'Booking app', created_by: 'sam' }], people, opts);
    expect(r.apps[0]).toMatchObject({ app: 'CRM', kind: 'integration', how: 'key', calls: 100, errors: 0, changes: 2, live: 7, local: 90, refused: { waits: 0, unexplained: 3, reasons: [] }, possible: [{ name: 'jo', why: 'created its key' }] });
    expect(r.apps[1]!.possible).toEqual([{ name: 'sam', why: 'created its access token' }]);
    expect(r).toMatchObject({ unnamedCalls: 101, totals: { calls: 101 } });
  });
  test('refusals: told to wait is not a failure; one Autotask turned down is not counted twice', () => {
    const key = { name: 'CRM', created_by: 'jo', mirror: 90, live: 5, refused: 9, writes: 0, last_at: null };
    const refusals = [{ name: 'CRM', reason: 'live_cap', entity: 'Tickets', count: 4 }, { name: 'CRM', reason: 'live_cap', entity: 'Invoices', count: 1 }, { name: 'CRM', reason: 'autotask_error', entity: 'Contacts', count: 2 }, { name: 'Other', reason: 'internal', entity: '', count: 50 }];
    const a = usageReportFrom([], [key], [], people, { ...opts, refusals }).apps[0]!;
    expect(a).toMatchObject({ calls: 102, errors: 2 });
    expect(a.refused).toEqual({ waits: 5, unexplained: 2, reasons: [
      { reason: 'live_cap', wait: true, count: 5, entities: ['Tickets', 'Invoices'] }, { reason: 'autotask_error', wait: false, count: 2, entities: ['Contacts'] }] });
  });
  test('a caller name saved later applies to earlier calls, but never over an app that was identified', () => {
    setOverride('callers.labels', ['192.0.2.10=Dispatch board', 'python=Report job']);
    const at = { address: '192.0.2.10' };
    const r = usageReportFrom([row({ ...at, app: 'Unnamed Node.js app at 192.0.2.10', app_how: 'guess' }), row({ ...at, app: 'acme', app_how: 'client' }), row({ ...at, app: 'n8n', app_how: 'declared' }), row({ ...at, app: 'Claude Code', app_how: 'client' }),
      row({ ...at, app: 'Unnamed Python app at 192.0.2.10', app_how: 'guess', client: 'python-httpx/1' })], [], [], people, { days: 7, recordingSince: null });
    expect(r.apps.map((a) => [a.app, a.how, a.calls]).sort()).toEqual([['Claude Code', 'client', 1], ['Dispatch board', 'rule', 2], ['Report job', 'rule', 1], ['n8n', 'declared', 1]]);
  });
  test('CSV: one row per app and person, and one for calls that named nobody', () => {
    const rows = usageCsvRows(usageReportFrom([row({ person: 'r:5', person_how: 'verified', calls: 2 }), row({})], [], [], people, opts));
    expect(rows.map((x) => [x.app, x.person, x.calls])).toEqual([['ChatGPT', 'Pat Example', 2], ['ChatGPT', '', 1]]);
  });
  test('works without the mirror, tokens or integration keys', async () => {
    const db = { query: async (sql: string) => { if (/api_key|mcp_token|shadow_record/.test(sql)) throw new Error('missing'); return { rows: /min\(hour\)/.test(sql) ? [{ at: new Date(0) }] : [row({ person: 'r:5', person_how: 'verified' })] }; } };
    const r = await appUsageReport(db as never, 7);
    expect(r.people[0]!.name).toBe('Autotask resource #5');
  });
});
