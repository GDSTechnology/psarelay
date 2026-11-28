// SLA API checks: the platform API check, its settings, the failure-run recorder, the scheduler (Autotask login
// rejected → stop; skipped → no verdict) and the claim periods they become.

import {
  _clearCheckAlerts, _clearCheckStatuses, API_CHECK_PRESETS, apiChecksFromInput, checkStatuses, CHECK_INTERVAL_MS, DEFAULT_API_CHECKS, probeHttp, recordCheck, runDueChecks, type CheckState, type ProbeResult,
} from '../src/sla/api-checks';
import { buildClaim, DEFAULT_SLA_SETTINGS, periodsFromApiChecks, watchedPlatforms, type ApiCheckOutageRow } from '../src/sla/claim';
import { AutotaskHttpClient } from '../src/services/autotask-http';
import * as notifier from '../src/services/notifier';

const fakeDb = () => {
  const q: Array<{ sql: string; params: unknown[] }> = [];
  return { q, db: { query: jest.fn(async (sql: string, params: unknown[] = []) => { q.push({ sql, params }); return { rows: [{ id: '7' }], rowCount: 1 }; }) } };
};
const fresh = (): CheckState => ({ openId: null, failingSince: null, nextAt: 0, stopped: null });

describe('platform API check', () => {
  const res = (status: number) => async () => ({ status, arrayBuffer: async () => new ArrayBuffer(0) });
  test('any answer below 500 is up (401 included); 5xx and no answer are down', async () => {
    expect(await probeHttp('https://api.example.com', res(401) as never)).toMatchObject({ outcome: 'up', status: 401 });
    expect(await probeHttp('https://api.example.com', res(302) as never)).toMatchObject({ outcome: 'up', status: 302 });
    expect(await probeHttp('https://api.example.com', res(503) as never)).toMatchObject({ outcome: 'down', status: 503, error: 'HTTP 503' });
    const refused = async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); };
    expect(await probeHttp('https://api.example.com', refused as never)).toMatchObject({ outcome: 'down', error: 'fetch failed: ECONNREFUSED' });
  });

  test('settings: https only, a platform, no credentials in the address, no duplicates, ids kept', () => {
    const s = apiChecksFromInput({ http: [{ platform: 'IT Glue', name: 'US', url: 'https://api.example.com' }, { id: 'abcdef012345', platform: 'Datto RMM', url: 'https://rmm.example.com/api' }] }, DEFAULT_API_CHECKS);
    expect(s.autotask).toBe(true);
    expect(s.http[0]).toMatchObject({ platform: 'IT Glue', name: 'US', url: 'https://api.example.com/' });
    expect(s.http[0]!.id).toMatch(/^[a-f0-9]{12}$/);
    expect(s.http[1]).toMatchObject({ id: 'abcdef012345', name: 'Datto RMM' });
    expect(() => apiChecksFromInput({ http: [{ platform: 'X', url: 'http://api.example.com' }] }, DEFAULT_API_CHECKS)).toThrow(/https/);
    expect(() => apiChecksFromInput({ http: [{ platform: '', url: 'https://api.example.com' }] }, DEFAULT_API_CHECKS)).toThrow(/platform/);
    expect(() => apiChecksFromInput({ http: [{ platform: 'X', url: 'https://u:p@api.example.com' }] }, DEFAULT_API_CHECKS)).toThrow(/password/);
    expect(() => apiChecksFromInput({ http: [{ platform: 'X', url: 'https://a.example.com' }, { platform: 'Y', url: 'https://a.example.com/' }] }, DEFAULT_API_CHECKS)).toThrow(/twice/);
    expect(apiChecksFromInput({ autotask: false }, DEFAULT_API_CHECKS)).toEqual({ autotask: false, http: [] });
  });
});

describe('recorder', () => {
  const check = { id: 'c1', platform: 'IT Glue', name: 'IT Glue API (US)' };
  test('a run of failures is one row from the first failure; the next success closes it; re-checked every 15 s while failing', async () => {
    const { q, db } = fakeDb();
    const t0 = Date.parse('2026-11-26T19:58:00Z');
    let st = await recordCheck(db as never, 't', check, fresh(), { outcome: 'down', status: 503, ms: 80, error: 'HTTP 503' }, t0);
    expect(st).toMatchObject({ openId: 7, failingSince: t0, nextAt: t0 + CHECK_INTERVAL_MS.failing });
    expect(q[0]!.sql).toMatch(/INSERT INTO api_check_outage[\s\S]*ON CONFLICT \(tenant, check_id, started_at\)/);
    expect(q[0]!.params).toEqual(['t', 'c1', 'IT Glue', 'IT Glue API (US)', new Date(t0).toISOString(), new Date(t0).toISOString(), [503], 0, 'HTTP 503']);
    st = await recordCheck(db as never, 't', check, st, { outcome: 'down', ms: 20000, error: 'no answer in 20 s' }, t0 + 15_000);
    expect(q[1]!.params.slice(4)).toEqual([new Date(t0).toISOString(), new Date(t0 + 15_000).toISOString(), [], 1, 'no answer in 20 s']); // same start
    st = await recordCheck(db as never, 't', check, st, { outcome: 'up', status: 401, ms: 90 }, t0 + 30_000);
    expect(q[2]!.sql).toMatch(/SET ended_at = \$2, ended_reason = 'back'/);
    expect(q[2]!.params).toEqual([7, new Date(t0 + 30_000).toISOString()]);
    expect(st).toMatchObject({ openId: null, failingSince: null, nextAt: t0 + 30_000 + CHECK_INTERVAL_MS.ok });
  });

  test('a skipped check (login paused / 429 cooldown) proves nothing: an open run stays open', async () => {
    const { q, db } = fakeDb();
    const st = await recordCheck(db as never, 't', check, { openId: 7, failingSince: 1, nextAt: 0, stopped: null }, { outcome: 'skipped', ms: 0 }, 1000);
    expect(q).toHaveLength(0);
    expect(st).toMatchObject({ openId: 7, failingSince: 1 });
  });
});

describe('scheduler', () => {
  beforeEach(() => _clearCheckStatuses());
  test('runs due checks only; Autotask login rejected → that check stops (no more logins) until settings change', async () => {
    const { db } = fakeDb();
    const states = new Map<string, CheckState>();
    const at = jest.fn(async (): Promise<ProbeResult> => ({ outcome: 'auth', status: 401, ms: 50, error: 'HTTP 401' }));
    const probe = jest.fn(async (): Promise<ProbeResult> => ({ outcome: 'up', status: 401, ms: 40 }));
    const settings = { autotask: true, http: [{ id: 'c1', platform: 'IT Glue', name: 'IT Glue API', url: 'https://api.example.com/' }] };
    const now = Date.parse('2026-11-28T10:00:00Z');
    await runDueChecks(db as never, 't', settings, states, at, probe, now);
    expect(at).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledWith('https://api.example.com/');
    expect(states.get('autotask')!.stopped).toMatch(/rejected the API login/);
    await runDueChecks(db as never, 't', settings, states, at, probe, now + 10 * 60_000);
    expect(at).toHaveBeenCalledTimes(1); // stopped
    expect(probe).toHaveBeenCalledTimes(2);
    await runDueChecks(db as never, 't', settings, states, at, probe, now + 10 * 60_000 + 5_000);
    expect(probe).toHaveBeenCalledTimes(2); // not due for a minute
    expect(checkStatuses().map((c) => [c.id, c.outcome, !!c.stoppedReason])).toEqual([['autotask', 'auth', true], ['c1', 'up', false]]);
    await runDueChecks(db as never, 't', { autotask: false, http: [] }, states, at, probe, now + 20 * 60_000);
    expect(checkStatuses()).toEqual([]);
  });

  test('a check removed while failing ends its run at the last failure (it must not run on forever)', async () => {
    const { q, db } = fakeDb();
    const states = new Map<string, CheckState>([['c9', { openId: 7, failingSince: 1, nextAt: 0, stopped: null }]]);
    await runDueChecks(db as never, 't', { autotask: false, http: [] }, states, null, probeHttp, 1000);
    expect(q[0]!.sql).toMatch(/SET ended_at = last_seen_at, ended_reason = 'removed' WHERE id = \$1 AND ended_at IS NULL/);
    expect(q[0]!.params).toEqual([7]);
    expect(states.size).toBe(0);
  });

  test('a connection failure names its reason', async () => {
    const f = async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { errors: [{ code: 'ECONNREFUSED' }] } }); };
    expect((await probeHttp('https://api.example.com', f as never)).error).toBe('fetch failed: ECONNREFUSED');
  });
});

describe('alerts', () => {
  beforeEach(() => { _clearCheckStatuses(); _clearCheckAlerts(); });
  test('one failure is logged quietly; the second in a row alerts; the next success says it is back (same pair)', async () => {
    const spy = jest.spyOn(notifier, 'notify').mockImplementation(() => undefined);
    const { db } = fakeDb();
    const states = new Map<string, CheckState>();
    const settings = { autotask: false, http: [{ id: 'c1', platform: 'Datto RMM', name: 'Datto RMM API (Concord)', url: 'https://rmm.example.com/' }] };
    let result: ProbeResult = { outcome: 'down', status: 503, ms: 50, error: 'HTTP 503' };
    const probe = jest.fn(async () => result);
    const t0 = Date.parse('2026-11-28T10:00:00Z');
    await runDueChecks(db as never, 't', settings, states, null, probe, t0);
    expect(spy).not.toHaveBeenCalled();
    await runDueChecks(db as never, 't', settings, states, null, probe, t0 + 15_000);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![0]).toMatchObject({ type: 'sla.check_down', title: 'Datto RMM API failing — Datto RMM API (Concord)', pairKey: `c1:${t0}` });
    await runDueChecks(db as never, 't', settings, states, null, probe, t0 + 30_000);
    expect(spy).toHaveBeenCalledTimes(1); // still down: no repeat
    result = { outcome: 'up', status: 401, ms: 40 };
    await runDueChecks(db as never, 't', settings, states, null, probe, t0 + 45_000);
    expect(spy.mock.calls[1]![0]).toMatchObject({ type: 'sla.check_back', clears: ['sla.check_down'], pairKey: `c1:${t0}`, fields: { 'down for': '1 min' } });
    // A single blip: logged, no alert, no "back".
    result = { outcome: 'down', ms: 20000, error: 'no answer in 20 s' };
    await runDueChecks(db as never, 't', settings, states, null, probe, t0 + 10 * 60_000);
    result = { outcome: 'up', status: 401, ms: 40 };
    await runDueChecks(db as never, 't', settings, states, null, probe, t0 + 10 * 60_000 + 15_000);
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockRestore();
  });

  test('presets for the products: names match the status page, addresses are https', () => {
    expect([...new Set(API_CHECK_PRESETS.map((p) => p.platform))]).toEqual(['Kaseya Quote Manager', 'myITprocess', 'Connectbooster', 'IT Glue', 'Datto RMM']);
    expect(API_CHECK_PRESETS.every((p) => p.url.startsWith('https://'))).toBe(true);
    expect(() => apiChecksFromInput({ http: API_CHECK_PRESETS }, DEFAULT_API_CHECKS)).not.toThrow();
  });
});

describe('claim periods', () => {
  const row = (o: Partial<ApiCheckOutageRow>): ApiCheckOutageRow => ({
    id: 1, checkId: 'autotask', platform: 'Autotask PSA', checkName: 'Autotask API (signed in)', startedAt: '2026-11-26T19:58:00.000Z',
    lastSeenAt: '2026-11-26T19:58:30.000Z', endedAt: '2026-11-26T19:59:00.000Z', endedReason: 'back', failures: 3, httpStatuses: [503], networkErrors: 0, lastError: 'HTTP 503', ...o,
  });
  const S = { ...DEFAULT_SLA_SETTINGS, thresholdMinutes: 0, apiChecks: { autotask: true, http: [{ id: 'c1', platform: 'IT Glue', name: 'x', url: 'https://x.example.com/' }] } };
  const DEC1 = Date.parse('2026-12-01T07:00:00Z');

  test('a failed run is a period of its platform: 5xx counts, no answer only by setting; the email explains the check', () => {
    const rows = [row({}), row({ id: 2, startedAt: '2026-11-27T03:00:00.000Z', endedAt: '2026-11-27T03:02:00.000Z', httpStatuses: [], networkErrors: 8, lastError: 'ETIMEDOUT' }), row({ id: 3, platform: 'IT Glue' })];
    const c = buildClaim('Autotask PSA', periodsFromApiChecks(rows, 'Autotask PSA', S, DEC1), '2026-11', S, DEC1);
    expect(c.incidents.map((i) => [i.key, i.counted])).toEqual([['a1', true], ['a2', false]]);
    expect(c.downtimeSeconds).toBe(60);
    expect(c.bodyText).toMatch(/\[our measurement\] Our API check failed: Autotask API \(signed in\)\n {6}3 failed checks · HTTP 503\n/);
    expect(c.bodyText).toMatch(/ETIMEDOUT/);
    expect(c.bodyText).toMatch(/Our API check calls the service every minute/);
    expect(watchedPlatforms({ measuredAutotask: false, platforms: [], components: [] }, S.apiChecks)).toEqual(['Autotask PSA', 'IT Glue']);
  });
});

describe('Autotask signed-in check', () => {
  const realFetch = global.fetch;
  afterEach(() => { global.fetch = realFetch; });
  const client = () => new AutotaskHttpClient('probe-user@example.com', 's', 'i', 'https://webservices.example.com/atservicesrest', { debug() {}, info() {}, warn() {}, error() {} } as never);

  test('GET /ThresholdInformation signed in; 5xx down, 401 a login problem (not an outage), 200 up', async () => {
    const calls: string[] = [];
    for (const [status, outcome] of [[200, 'up'], [503, 'down'], [401, 'auth']] as const) {
      global.fetch = jest.fn(async (url: string, init: { headers: Record<string, string> }) => {
        calls.push(`${url} ${init.headers.UserName}`);
        return new Response('{}', { status });
      }) as never;
      expect(await client().healthProbe()).toMatchObject({ outcome, status });
    }
    expect(calls[0]).toBe('https://webservices.example.com/atservicesrest/v1.0/ThresholdInformation probe-user@example.com');
  });
});
