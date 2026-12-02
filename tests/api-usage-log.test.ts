// The database's API usage log (src/sla/api-usage.ts): rows from usage readings, the other-integrations spike alert,
// claim evidence, the burst report and the vendor notice; the free Autotask check; the API-user audit.

import { _clearUsageState, reportFromHours, rowFromSample, saveUsageSample, usageAlert, usageEvidence, vendorNotice, type UsageHour, type UsageRow } from '../src/sla/api-usage';
import { auditFromRows } from '../src/reports/api-user-audit';
import { AutotaskHttpClient } from '../src/services/autotask-http';
import { _resetCallLog, lastAutotaskAnswerAt, startApiCall } from '../src/services/call-log';
import * as notifier from '../src/services/notifier';

const TZ_SCHEDULE = { tz: 'America/New_York', days: [1, 2, 3, 4, 5], start: 7, end: 19, businessRate: 1000 };
const row = (others: number, o: Partial<UsageRow> = {}): UsageRow => ({ at: Date.parse('2026-11-04T02:00:00Z'), tenantUsed: others + 500, limit: 10_000, windowMinutes: 60, psarelay: 500, others, partial: false, ...o });

beforeEach(() => { _clearUsageState(); _resetCallLog(); });
afterEach(() => jest.restoreAllMocks());

describe('usage rows', () => {
  test('others = total − PSArelay (never negative); partial while PSArelay counted less than one window', () => {
    expect(rowFromSample({ at: 10_000_000, tenantUsed: 3000, limit: 10_000, windowMinutes: 60, mcp: 1200, mcpSince: 0 })).toMatchObject({ others: 1800, psarelay: 1200, partial: false });
    expect(rowFromSample({ at: 10_000_000, tenantUsed: 100, limit: 10_000, windowMinutes: 60, mcp: 300, mcpSince: 9_000_000 })).toMatchObject({ others: 0, partial: true });
  });

  test('saved at most once a minute', async () => {
    const q: unknown[][] = [];
    const db = { query: jest.fn(async (_s: string, p: unknown[] = []) => { q.push(p); return { rows: [], rowCount: 1 }; }) };
    const s = { at: Date.parse('2026-11-04T02:00:00Z'), tenantUsed: 4000, limit: 10_000, windowMinutes: 60, mcp: 1000, mcpSince: null };
    expect(await saveUsageSample(db, 't', s)).toMatchObject({ others: 3000 });
    expect(await saveUsageSample(db, 't', { ...s, at: s.at + 30_000 })).toBeNull();
    expect(await saveUsageSample(db, 't', { ...s, at: s.at + 60_000 })).not.toBeNull();
    expect(await saveUsageSample(db, 't', null)).toBeNull();
    const inserts = q.filter((p) => p[0] === 't');
    expect(inserts).toHaveLength(2);
    expect(inserts[0]!.slice(2)).toEqual([4000, 10_000, 60, 1000, 3000, false]);
  });
});

describe('other-integrations spike alert', () => {
  test('two readings over the line → one alert; back 10 points under → the paired all-clear', () => {
    const spy = jest.spyOn(notifier, 'notify').mockImplementation(() => undefined);
    usageAlert(row(7000), 60, 't', TZ_SCHEDULE);
    expect(spy).not.toHaveBeenCalled();
    usageAlert(row(8000), 60, 't', TZ_SCHEDULE);
    usageAlert(row(8500), 60, 't', TZ_SCHEDULE);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![0]).toMatchObject({ type: 'api.others_spike', severity: 'warning', data: { others: 8000, othersPct: 80, businessHours: false } });
    expect(String(spy.mock.calls[0]![0].detail)).toMatch(/outside business hours/);
    usageAlert(row(5500), 60, 't', TZ_SCHEDULE); // between the lines: nothing
    expect(spy).toHaveBeenCalledTimes(1);
    usageAlert(row(3000), 60, 't', TZ_SCHEDULE);
    expect(spy).toHaveBeenCalledTimes(2);
    const back = spy.mock.calls[1]![0];
    expect(back).toMatchObject({ type: 'api.others_back', clears: ['api.others_spike'], data: { peak: 8500 } });
    expect(back.pairKey).toBe(spy.mock.calls[0]![0].pairKey);
  });

  test('off at 0, and silent while PSArelay\'s own count is incomplete', () => {
    const spy = jest.spyOn(notifier, 'notify').mockImplementation(() => undefined);
    for (let i = 0; i < 3; i++) usageAlert(row(9000), 0, 't');
    for (let i = 0; i < 3; i++) usageAlert(row(9000, { partial: true }), 60, 't');
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('claim evidence', () => {
  test('one line with the peak usage, or nothing without readings', () => {
    expect(usageEvidence({ samples: 12, peakPct: 13.2, peakTotal: 1320, limit: 10_000 })).toBe('Database API usage at the time: peak 13.2% of the 10,000 calls/hour limit (12 readings) — not a rate limit.');
    expect(usageEvidence({ samples: 0, peakPct: null, peakTotal: null, limit: null })).toBeNull();
    expect(usageEvidence({ samples: 5, peakPct: 92, peakTotal: 9200, limit: 10_000 })).toBeNull(); // near the limit: not evidence for the claim
  });
});

describe('burst report and vendor notice', () => {
  const hour = (iso: string, others: number, businessHours: boolean): UsageHour => ({ hour: iso, peakOthers: others, peakPsarelay: 400, peakTotal: others + 400, limit: 10_000, samples: 60, businessHours });
  const hours = [
    hour('2026-11-03T15:00:00.000Z', 900, true),
    hour('2026-11-04T02:00:00.000Z', 8200, false), // 21:00 New York
    hour('2026-11-04T05:00:00.000Z', 6400, false), // 00:00
    hour('2026-11-04T16:00:00.000Z', 1100, true),
    hour('2026-11-05T02:00:00.000Z', 7900, false),
  ];
  const rep = reportFromHours(hours, { from: '2026-11-01T00:00:00Z', to: '2026-11-08T00:00:00Z', days: 7, burstPct: 60, schedule: TZ_SCHEDULE });

  test('bursts at the line, biggest first, by local hour and day', () => {
    expect(rep.bursts.map((b) => b.peakOthers)).toEqual([8200, 7900, 6400]);
    expect(rep.summary).toMatchObject({ peakOthers: 8200, typicalOthers: 6400, burstHours: 3, afterHoursBursts: 3, daysWithBursts: 2 });
    expect(rep.summary.burstsByLocalHour[21]).toBe(2);
    expect(rep.summary.burstsByLocalHour[0]).toBe(1);
  });

  test('the notice names the vendor and integration, the limit, the bursts and the asks; placeholders when left out', () => {
    const n = vendorNotice(rep, { vendor: 'Example Connector Co', integration: 'Example Mail Connector', from: 'Ops team' });
    expect(n.subject).toBe('Autotask API usage from Example Mail Connector — please spread the load');
    expect(n.body).toMatch(/^Hello Example Connector Co team,/);
    expect(n.body).toMatch(/10,000 API requests an hour per database/);
    expect(n.body).toMatch(/in 3 hour\(s\) on 2 day\(s\) — 3 of them outside business hours/);
    expect(n.body).toMatch(/up to 8,200 calls in the hour \(82% of the limit\), outside business hours/);
    expect(n.body).toMatch(/cluster at 21:00 \(2×\), 00:00 \(1×\)/);
    expect(n.body).toMatch(/ThresholdInformation endpoint and back off/);
    expect(n.body.trim().endsWith('Ops team')).toBe(true);
    const blank = vendorNotice(reportFromHours([], { from: '2026-11-01T00:00:00Z', to: '2026-11-08T00:00:00Z', days: 7, burstPct: 60 }));
    expect(blank.body).toMatch(/\[vendor\] team/);
    expect(blank.body).toMatch(/did not reach 60% of that limit/);
  });
});

describe('free Autotask check', () => {
  const realFetch = global.fetch;
  afterEach(() => { global.fetch = realFetch; });

  test('an Autotask answer (below 500, 429 included) is remembered; a 5xx or no answer is not', () => {
    expect(lastAutotaskAnswerAt()).toBe(0);
    startApiCall('GET', '/Tickets/1')(503);
    expect(lastAutotaskAnswerAt()).toBe(0);
    startApiCall('GET', '/Tickets/1')(0, 'fetch failed');
    expect(lastAutotaskAnswerAt()).toBe(0);
    startApiCall('GET', '/Tickets/1')(429);
    expect(lastAutotaskAnswerAt()).toBeGreaterThan(0);
  });

  test('the probe hands back the usage counter it read', async () => {
    global.fetch = jest.fn(async () => new Response(JSON.stringify({ externalRequestThreshold: 10_000, requestThresholdTimeframe: 60, currentTimeframeRequestCount: 1234 }), { status: 200 })) as never;
    const c = new AutotaskHttpClient('probe-user@example.com', 's', 'i', 'https://webservices.example.com/atservicesrest', { debug() {}, info() {}, warn() {}, error() {} } as never);
    expect(await c.healthProbe()).toMatchObject({ outcome: 'up', usage: { currentTimeframeRequestCount: 1234, externalRequestThreshold: 10_000 } });
  });
});

describe('API-user audit', () => {
  const now = Date.parse('2026-11-28T12:00:00Z');
  const resources = [
    { id: 4, firstName: 'Autotask', lastName: 'Administrator', licenseType: 7, isActive: true },
    { id: 10, firstName: 'Mail', lastName: 'Connector', userName: 'abc123', licenseType: 7, isActive: true },
    { id: 11, firstName: 'Old', lastName: 'Sync', licenseType: 7, isActive: true },
    { id: 12, firstName: 'Never', lastName: 'Used', licenseType: 7, isActive: true },
    { id: 13, firstName: 'Gone', lastName: 'Tool', licenseType: 7, isActive: false },
    { id: 20, firstName: 'A', lastName: 'Person', licenseType: 1, isActive: true },
  ];
  const rows = [
    { who: '10', kind: 'added a ticket note', last: new Date('2026-11-27T10:00:00Z'), n30: '40', n90: '120' },
    { who: '10', kind: 'created a ticket', last: new Date('2026-11-28T09:00:00Z'), n30: '5', n90: '9' },
    { who: '11', kind: 'created a ticket', last: new Date('2026-05-01T09:00:00Z'), n30: '0', n90: '0' },
  ];
  const a = auditFromRows(resources, rows, { mcpApiUserId: 10, registry: new Map([[10, { label: 'PSArelay' }]]), quietDays: 90, now, mirrorFrom: null });

  test('API users only (not the system account or people), unused first, with the latest write', () => {
    expect(a.accounts.map((x) => [x.resourceId, x.verdict])).toEqual([[12, 'no-writes-seen'], [11, 'quiet'], [10, 'active'], [13, 'deactivated']]);
    expect(a.accounts.find((x) => x.resourceId === 10)).toMatchObject({ thisServer: true, label: 'PSArelay', lastSeenAs: 'created a ticket', writes30d: 45, writes90d: 129 });
    expect(a.counts).toEqual({ active: 1, quiet: 1, 'no-writes-seen': 1, deactivated: 1 });
    expect(a.note).toMatch(/Writes only/);
  });
});
