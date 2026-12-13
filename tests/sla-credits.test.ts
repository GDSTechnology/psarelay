// SLA credits: the claim built from a month of downtime on one platform (Kaseya status-page incidents + PSArelay's
// own Autotask measurement), the settings and platform selection, the status page client, the recorders and the
// monthly draft gate.

import {
  buildClaim, caseWait, claimedBy, DEFAULT_SLA_SETTINGS, NO_CASE_WAIT_DAYS, portalVersion, duration, impactFor, matchIncident, monthsToShow, periodsFromIncidents, periodsFromOutages, selectionFromInput, settingsFromInput, watchedPlatforms,
  type IncidentRow, type OutageRow, type SlaSettings, type Submission,
} from '../src/sla/claim';
import { _clearPlatformCache, fetchIncidents, fetchPlatforms, platformsFrom, type StatusIncident } from '../src/sla/status-page';
import { monthlyDraftTick, monthlyReviewTick, monthState, noCaseTick, notifyIncidentChanges, recordOutageTick, SlaStore, storeIncidents, submissionFromInput } from '../src/sla/store';
import * as notifier from '../src/services/notifier';
import { _clearGraphTokens, graphProblem, sendGraphMail } from '../src/sla/graph-mail';

const row = (o: Partial<OutageRow> & { startedAt: string }): OutageRow => ({
  id: 1, endedAt: null, lastSeenAt: o.startedAt, confirmedBack: true, endedReason: 'back', failures: 6,
  endpoints: ['Tickets', 'Companies', 'TimeEntries'], httpStatuses: [503], networkErrors: 0, lastError: 'HTTP 503', ...o,
});
const inc = (o: Partial<IncidentRow> & { id: string; startedAt: string }): IncidentRow => ({
  name: 'Autotask - AE01 - Login issues', impact: 'major', status: 'resolved', resolvedAt: null, shortlink: 'https://stspg.io/x',
  components: [{ id: 'c-ae01', name: 'America East 1 - AE01', groupId: 'g-at' }], open: false, lastSeenOpenAt: null, ...o,
});
const S: SlaSettings = {
  ...DEFAULT_SLA_SETTINGS, to: ['support@example.com'], thresholdMinutes: 5, reference: 'Example MSP — account 12345', committedUptimePct: 99.9,
  monitor: {
    measuredAutotask: true,
    platforms: [{ id: 'g-rmm', name: 'Datto RMM' }],
    components: [{ id: 'c-ae01', name: 'America East 1 - AE01', platformId: 'g-at', platformName: 'Autotask PSA' }],
  },
};
const DEC1 = Date.parse('2026-12-01T07:00:00Z');

describe('measured Autotask outages', () => {
  const rows = [
    row({ id: 1, startedAt: '2026-11-26T19:58:00Z', endedAt: '2026-11-26T19:59:12Z' }), // 72 s
    row({ id: 2, startedAt: '2026-11-26T20:17:00Z', endedAt: '2026-11-26T20:27:00Z' }), // 600 s
    row({ id: 3, startedAt: '2026-11-26T20:20:00Z', endedAt: '2026-11-26T20:30:00Z' }), // overlaps #2 → +180 s
    row({ id: 4, startedAt: '2026-11-27T03:00:00Z', endedAt: '2026-11-27T03:30:00Z', httpStatuses: [], networkErrors: 7, lastError: 'fetch failed' }), // not counted
    row({ id: 5, startedAt: '2026-10-31T23:58:00Z', endedAt: '2026-11-01T00:02:00Z' }), // clipped: 120 s in November
  ];
  const c = buildClaim('Autotask PSA', periodsFromOutages(rows, S, DEC1), '2026-11', S, DEC1);

  test('counts 5xx outages, merges overlaps, clips to the month, leaves no-answer ones out', () => {
    expect(c.downtimeSeconds).toBe(72 + 600 + 180 + 120);
    expect(c.countedIncidents).toBe(4);
    expect(c.incidents.find((i) => i.key === 'm4')).toMatchObject({ counted: false, note: expect.stringMatching(/our connection/) });
    expect(c.incidents.find((i) => i.key === 'm5')).toMatchObject({ start: '2026-11-01T00:00:00.000Z', seconds: 120 });
    expect(c.uptimePct).toBeCloseTo(100 * (1 - 972 / (30 * 86400)), 3);
    expect(c.qualifies).toBe(true);
  });

  test('the email: platform, month, reference, total, agreement uptime, a UTC line per period, the uncounted one apart', () => {
    expect(c.subject).toBe('[Billing — please transfer, do not close] SLA credit request — Autotask PSA downtime, November 2026');
    expect(c.bodyText).toMatch(/under our Autotask PSA service level agreement for November 2026\./);
    expect(c.bodyText).toMatch(/Example MSP — account 12345/);
    expect(c.bodyText).toMatch(/impaired for 16 min 12 s in November 2026, over 4 periods/);
    expect(c.bodyText).toMatch(/against the 99\.9% in our agreement/);
    expect(c.bodyText).toMatch(/2026-11-26 19:58:00 – 19:59:12 {2}1 min 12 s +\[our measurement\]/);
    expect(c.bodyText).toMatch(/HTTP 503 · Tickets, Companies, TimeEntries/);
    expect(c.bodyText).toMatch(/not counted above:[\s\S]*2026-11-27 03:00:00/);
    expect(c.bodyText).not.toMatch(/status\.kaseya\.com/);
  });

  test('under the threshold: no claim; counting no-answer outages is a setting', () => {
    expect(buildClaim('Autotask PSA', periodsFromOutages([rows[0]!], S, DEC1), '2026-11', S, DEC1).qualifies).toBe(false);
    expect(buildClaim('Autotask PSA', [], '2026-11', { ...S, thresholdMinutes: 0 }, DEC1).qualifies).toBe(false);
    const all = { ...S, includeNetworkOnly: true };
    expect(buildClaim('Autotask PSA', periodsFromOutages([rows[3]!], all, DEC1), '2026-11', all, DEC1).downtimeSeconds).toBe(1800);
  });

  test('a still-open outage runs to now; an outage cut by a restart says so', () => {
    const now = Date.parse('2026-11-28T10:10:00Z');
    const open = buildClaim('Autotask PSA', periodsFromOutages([row({ startedAt: '2026-11-28T10:00:00Z', endedAt: null, lastSeenAt: '2026-11-28T10:05:00Z' })], S, now), '2026-11', S, now);
    expect(open.downtimeSeconds).toBe(600);
    expect(open.incidents[0]!.note).toMatch(/still open/);
    const cut = periodsFromOutages([row({ startedAt: '2026-11-28T10:00:00Z', endedAt: '2026-11-28T10:05:00Z', endedReason: 'restart' })], S, now);
    expect(cut[0]!.note).toMatch(/restart/);
  });

  test('durations', () => {
    expect(duration(40)).toBe('40 s');
    expect(duration(3840)).toBe('1 h 4 min');
  });
});

describe('status-page incidents', () => {
  const incidents = [
    inc({ id: 'a', startedAt: '2026-11-10T14:00:00Z', resolvedAt: '2026-11-10T15:00:00Z' }), // AE01, major, 1 h
    inc({ id: 'b', startedAt: '2026-11-11T09:00:00Z', resolvedAt: '2026-11-11T09:30:00Z', impact: 'minor', name: 'AE01 slowness' }), // minor: listed only
    inc({ id: 'c', startedAt: '2026-11-12T09:00:00Z', resolvedAt: '2026-11-12T10:00:00Z', components: [{ id: 'c-uk01', name: 'United Kingdom 1 - UK01', groupId: 'g-at' }] }), // not our zone
    inc({ id: 'd', startedAt: '2026-11-13T02:00:00Z', resolvedAt: '2026-11-13T04:00:00Z', name: 'RMM Concord down', components: [{ id: 'c-concord', name: 'Concord (US East)', groupId: 'g-rmm' }] }),
    inc({ id: 'e', startedAt: '2026-11-14T02:00:00Z', resolvedAt: '2026-11-14T03:00:00Z', impact: 'none', name: 'Security advisory' }),
  ];

  test('an incident belongs to a platform by its components: whole platform or a ticked component', () => {
    expect([...matchIncident(incidents[0]!, S.monitor)]).toEqual([['Autotask PSA', ['America East 1 - AE01']]]);
    expect(matchIncident(incidents[2]!, S.monitor).size).toBe(0);
    expect([...matchIncident(incidents[3]!, S.monitor).keys()]).toEqual(['Datto RMM']);
    expect(watchedPlatforms(S.monitor)).toEqual(['Autotask PSA', 'Datto RMM']);
  });

  test('major counts, minor only by setting, advisories never; Kaseya\'s link and wording are in the email', () => {
    const at = buildClaim('Autotask PSA', periodsFromIncidents(incidents, 'Autotask PSA', S, DEC1), '2026-11', S, DEC1);
    expect(at.downtimeSeconds).toBe(3600);
    expect(at.incidents.map((i) => [i.key, i.counted])).toEqual([['ka', true], ['kb', false], ['ke', false]]);
    expect(at.bodyText).toMatch(/Autotask - AE01 - Login issues\n {6}Major outage · America East 1 - AE01 {2}https:\/\/stspg\.io\/x/);
    expect(at.bodyText).toMatch(/as published on status\.kaseya\.com/);
    const minor = { ...S, countMinor: true };
    expect(buildClaim('Autotask PSA', periodsFromIncidents(incidents, 'Autotask PSA', minor, DEC1), '2026-11', minor, DEC1).downtimeSeconds).toBe(5400);
    const rmm = buildClaim('Datto RMM', periodsFromIncidents(incidents, 'Datto RMM', S, DEC1), '2026-11', S, DEC1);
    expect(rmm).toMatchObject({ downtimeSeconds: 7200, subject: '[Billing — please transfer, do not close] SLA credit request — Datto RMM downtime, November 2026' });
  });

  test('Kaseya\'s incident and our own measurement of the same outage are counted once', () => {
    const both = [
      ...periodsFromIncidents([incidents[0]!], 'Autotask PSA', S, DEC1),
      ...periodsFromOutages([row({ id: 9, startedAt: '2026-11-10T14:10:00Z', endedAt: '2026-11-10T15:20:00Z' })], S, DEC1),
    ];
    expect(buildClaim('Autotask PSA', both, '2026-11', S, DEC1).downtimeSeconds).toBe(80 * 60);
  });

  test('an admin can count or leave out any period; the email never mentions it', () => {
    const s = { ...S, overrides: { kb: true, ka: false, m9: false } };
    const periods = [
      ...periodsFromIncidents(incidents, 'Autotask PSA', s, DEC1),
      ...periodsFromOutages([row({ id: 9, startedAt: '2026-11-20T10:00:00Z', endedAt: '2026-11-20T10:30:00Z' })], s, DEC1),
    ];
    expect(periods.map((p) => [p.key, p.counted, p.overridden])).toEqual([['ka', false, true], ['kb', true, true], ['ke', false, false], ['m9', false, true]]);
    const c = buildClaim('Autotask PSA', periods, '2026-11', s, DEC1);
    expect(c.downtimeSeconds).toBe(1800); // only the minor incident the admin chose to count
    expect(c.bodyText).not.toMatch(/admin/);
  });

  test('an open incident runs to now; one gone from the feed unresolved ends when last seen open', () => {
    const now = Date.parse('2026-11-20T12:00:00Z');
    const open = periodsFromIncidents([inc({ id: 'o', startedAt: '2026-11-20T11:00:00Z', open: true })], 'Autotask PSA', S, now);
    expect(open[0]).toMatchObject({ endMs: now, note: 'still open' });
    const gone = periodsFromIncidents([inc({ id: 'g', startedAt: '2026-11-20T11:00:00Z', lastSeenOpenAt: '2026-11-20T11:40:00Z' })], 'Autotask PSA', S, now);
    expect(gone[0]).toMatchObject({ end: '2026-11-20T11:40:00.000Z', note: expect.stringMatching(/not published/) });
  });
});

describe('settings and platform selection', () => {
  test('addresses checked (optional now that claims are copied), uptime % in range', () => {
    expect(settingsFromInput({ to: 'a@example.com; b@example.com', enabled: true }, DEFAULT_SLA_SETTINGS)).toMatchObject({ to: ['a@example.com', 'b@example.com'], enabled: true });
    expect(settingsFromInput({ enabled: true }, DEFAULT_SLA_SETTINGS).enabled).toBe(true);
    expect(() => settingsFromInput({ to: 'not-an-address' }, DEFAULT_SLA_SETTINGS)).toThrow(/not an email/);
    expect(() => settingsFromInput({ committedUptimePct: 120 }, DEFAULT_SLA_SETTINGS)).toThrow(/between 90 and 100/);
    expect(settingsFromInput({ committedUptimePct: '' }, { ...DEFAULT_SLA_SETTINGS, committedUptimePct: 99.9 }).committedUptimePct).toBeNull();
    expect(settingsFromInput({ countMinor: true }, DEFAULT_SLA_SETTINGS).countMinor).toBe(true);
  });

  test('ticked ids are named from the status page; unknown ids and components of a whole platform are dropped', () => {
    const platforms = [
      { id: 'g-at', name: 'Autotask PSA', components: [{ id: 'c-ae01', name: 'AE01' }, { id: 'c-uk01', name: 'UK01' }] },
      { id: 'g-rmm', name: 'Datto RMM', components: [{ id: 'c-concord', name: 'Concord' }] },
    ];
    const sel = selectionFromInput({ measuredAutotask: false, platforms: ['g-rmm', 'gone'], components: ['c-ae01', 'c-concord', 'nope'] }, platforms, DEFAULT_SLA_SETTINGS.monitor);
    expect(sel).toEqual({
      measuredAutotask: false,
      platforms: [{ id: 'g-rmm', name: 'Datto RMM' }],
      components: [{ id: 'c-ae01', name: 'AE01', platformId: 'g-at', platformName: 'Autotask PSA' }],
    });
  });
});

describe('status page client', () => {
  const components = [
    { id: 'g-at', name: 'Autotask PSA', group: true, components: ['c-ae01', 'c-uk01'], position: 1 },
    { id: 'c-ae01', name: 'America East 1 - AE01', group: false, group_id: 'g-at', position: 1 },
    { id: 'c-uk01', name: 'United Kingdom 1 - UK01', group: false, group_id: 'g-at', position: 2 },
    { id: 'c-k1', name: 'KaseyaOne', group: false, group_id: null, position: 2 },
  ];
  test('groups become platforms; a component on its own is a platform of one', () => {
    expect(platformsFrom(components)).toEqual([
      { id: 'g-at', name: 'Autotask PSA', components: [{ id: 'c-ae01', name: 'America East 1 - AE01' }, { id: 'c-uk01', name: 'United Kingdom 1 - UK01' }] },
      { id: 'c-k1', name: 'KaseyaOne', components: [{ id: 'c-k1', name: 'KaseyaOne' }] },
    ]);
  });

  test('reads the public JSON feeds (platforms cached), and maps incidents', async () => {
    _clearPlatformCache();
    const urls: string[] = [];
    const f = jest.fn(async (url: string) => {
      urls.push(url);
      const body = url.endsWith('/components.json') ? { components }
        : { incidents: [{ id: 'i1', name: 'AE01 down', impact: 'major', status: 'resolved', started_at: '2026-11-10T09:00:00-05:00', resolved_at: '2026-11-10T10:00:00-05:00', shortlink: 'https://stspg.io/i1', components: [{ id: 'c-ae01', name: 'America East 1 - AE01', group_id: 'g-at' }] }] };
      return { ok: true, status: 200, json: async () => body };
    });
    await fetchPlatforms('https://status.example.com', f as never);
    await fetchPlatforms('https://status.example.com', f as never);
    expect(urls).toEqual(['https://status.example.com/api/v2/components.json']);
    const list = await fetchIncidents('unresolved', 'https://status.example.com', f as never);
    expect(urls[1]).toBe('https://status.example.com/api/v2/incidents/unresolved.json');
    expect(list[0]).toEqual({ id: 'i1', name: 'AE01 down', impact: 'major', status: 'resolved', startedAt: '2026-11-10T14:00:00.000Z', resolvedAt: '2026-11-10T15:00:00.000Z', shortlink: 'https://stspg.io/i1', components: [{ id: 'c-ae01', name: 'America East 1 - AE01', groupId: 'g-at' }] });
    const bad = jest.fn(async () => ({ ok: false, status: 503, json: async () => ({}) }));
    await expect(fetchIncidents('recent', 'https://status.example.com', bad as never)).rejects.toThrow(/HTTP 503/);
  });
});

describe('recorders', () => {
  const fakeDb = () => {
    const q: Array<{ sql: string; params: unknown[] }> = [];
    return { q, db: { query: jest.fn(async (sql: string, params: unknown[] = []) => { q.push({ sql, params }); return { rows: [{ id: '42' }], rowCount: 1 }; }) } };
  };
  const status = { seconds: 20, awaitingTest: false, since: '2026-11-26T19:58:00.000Z', failures: 6, endpoints: ['Tickets', 'Companies'], lastError: 'HTTP 503', httpStatuses: [503], networkErrors: 0 };

  test('an open outage is upserted by its start; when the breaker closes the row is ended as confirmed back', async () => {
    const { q, db } = fakeDb();
    const now = Date.parse('2026-11-26T19:58:20Z');
    const id = await recordOutageTick(db as never, 't', null, now, status);
    expect(id).toBe(42);
    expect(q[0]!.sql).toMatch(/INSERT INTO autotask_outage[\s\S]*ON CONFLICT \(tenant, started_at\)/);
    expect(q[0]!.params).toEqual(['t', status.since, new Date(now).toISOString(), 6, ['Tickets', 'Companies'], [503], 0, 'HTTP 503']);
    expect(await recordOutageTick(db as never, 't', 42, now + 60_000, null)).toBeNull();
    expect(q[1]!.sql).toMatch(/SET ended_at = \$2, confirmed_back = true, ended_reason = 'back'/);
    expect(await recordOutageTick(db as never, 't', null, now, null)).toBeNull();
    expect(q).toHaveLength(2); // nothing open, nothing to do
  });

  // A db whose lookup of stored incidents answers `known`; every other query is recorded.
  const incidentDb = (known: Array<{ id: string; resolved_at: string | null; impact: string }> = []) => {
    const q: Array<{ sql: string; params: unknown[] }> = [];
    return { q, db: { query: jest.fn(async (sql: string, params: unknown[] = []) => { q.push({ sql, params }); return /^SELECT id, resolved_at/.test(sql) ? { rows: known, rowCount: known.length } : { rows: [], rowCount: 1 }; }) } };
  };
  const live = (o: Partial<StatusIncident> = {}): StatusIncident => ({ id: 'i1', name: 'n', impact: 'major', status: 'investigating', startedAt: '2026-11-20T11:00:00.000Z', resolvedAt: null, shortlink: null, components: [], ...o });

  test('the unresolved feed marks its incidents open and closes the ones no longer listed', async () => {
    const { q, db } = incidentDb();
    const now = Date.parse('2026-11-20T12:00:00Z');
    await storeIncidents(db as never, 'unresolved', [live()], now);
    expect(q[0]!.sql).toMatch(/^SELECT id, resolved_at, impact FROM kaseya_incident/);
    expect(q[1]!.sql).toMatch(/INSERT INTO kaseya_incident[\s\S]*ON CONFLICT \(id\)/);
    expect(q[1]!.params.slice(8)).toEqual([true, new Date(now).toISOString()]);
    expect(q[2]!.sql).toMatch(/SET open = false[\s\S]*NOT \(id = ANY\(\$1::text\[\]\)\)/);
    expect(q[2]!.params).toEqual([['i1']]);
    const r = incidentDb();
    await storeIncidents(r.db as never, 'recent', [live({ status: 'resolved', resolvedAt: '2026-11-20T11:50:00.000Z' })], now);
    expect(r.q).toHaveLength(2);
    expect(r.q[1]!.params.slice(8)).toEqual([false, null]);
  });

  test('what changed: new and open → opened; impact up → worse; stored open, now resolved → resolved; old resolved ones → nothing', async () => {
    expect((await storeIncidents(incidentDb().db as never, 'unresolved', [live()])).map((c) => c.kind)).toEqual(['opened']);
    expect(await storeIncidents(incidentDb().db as never, 'recent', [live({ resolvedAt: '2026-11-20T11:50:00.000Z' })])).toEqual([]); // first read: no flood
    expect((await storeIncidents(incidentDb([{ id: 'i1', resolved_at: null, impact: 'minor' }]).db as never, 'unresolved', [live({ impact: 'critical' })])).map((c) => c.kind)).toEqual(['worse']);
    expect(await storeIncidents(incidentDb([{ id: 'i1', resolved_at: null, impact: 'major' }]).db as never, 'unresolved', [live()])).toEqual([]);
    expect((await storeIncidents(incidentDb([{ id: 'i1', resolved_at: null, impact: 'major' }]).db as never, 'recent', [live({ resolvedAt: '2026-11-20T11:50:00.000Z' })])).map((c) => c.kind)).toEqual(['resolved']);
  });

  test('alerts only for incidents on watched components; the resolution is paired with its incident', () => {
    const spy = jest.spyOn(notifier, 'notify').mockImplementation(() => undefined);
    const mac = live({ id: 'mac', name: 'DattoRMM - All Platforms - MacOS Agent Connectivity Issues', impact: 'critical', shortlink: 'https://stspg.io/m',
      components: [{ id: 'c-concord', name: 'Concord (US East)', groupId: 'g-rmm' }] });
    const other = live({ id: 'x', components: [{ id: 'c-uk01', name: 'UK01', groupId: 'g-at' }] });
    expect(notifyIncidentChanges([{ kind: 'opened', incident: mac }, { kind: 'opened', incident: other }], S)).toBe(1);
    expect(spy.mock.calls[0]![0]).toMatchObject({
      type: 'sla.incident', severity: 'warning', title: 'Kaseya incident — Datto RMM: DattoRMM - All Platforms - MacOS Agent Connectivity Issues',
      fields: { platform: 'Datto RMM', components: 'Concord (US East)', impact: 'Critical', link: 'https://stspg.io/m' }, pairKey: 'mac',
    });
    notifyIncidentChanges([{ kind: 'resolved', incident: { ...mac, resolvedAt: '2026-10-21T18:13:38.000Z' } }], S);
    expect(spy.mock.calls[1]![0]).toMatchObject({ type: 'sla.incident_resolved', clears: ['sla.incident'], pairKey: 'mac', fields: { resolved: '2026-10-21 18:13 UTC' } });
    spy.mockRestore();
  });
});

describe('submitting: portal or Microsoft 365 email', () => {
  test('settings: portal by default; email needs an address once drafting is on; the portal link must be https', () => {
    expect(DEFAULT_SLA_SETTINGS.delivery).toBe('portal');
    expect(settingsFromInput({ portalUrl: 'https://portal.example.com/sla' }, DEFAULT_SLA_SETTINGS).portalUrl).toBe('https://portal.example.com/sla');
    expect(() => settingsFromInput({ portalUrl: 'http://portal.example.com' }, DEFAULT_SLA_SETTINGS)).toThrow(/https/);
    expect(() => settingsFromInput({ delivery: 'email', enabled: true }, DEFAULT_SLA_SETTINGS)).toThrow(/address/);
    expect(settingsFromInput({ delivery: 'email', enabled: true, to: 'k@example.com' }, DEFAULT_SLA_SETTINGS)).toMatchObject({ delivery: 'email', to: ['k@example.com'] });
    expect(() => settingsFromInput({ delivery: 'fax' }, DEFAULT_SLA_SETTINGS)).toThrow(/portal or email/);
  });

  test('Mark as submitted keeps the portal\'s case number, the date and a note', async () => {
    const q: Array<{ sql: string; params: unknown[] }> = [];
    const db = { query: jest.fn(async (sql: string, params: unknown[] = []) => { q.push({ sql, params }); return { rows: [{ id: 3, month: '2026-11-01', platform: 'Datto RMM', status: 'sent', sent_ref: params[3], submitted_on: params[4] }], rowCount: 1 }; }) };
    const store = new SlaStore(db as never, 't');
    const row = await store.markSent(3, 'admin', { ref: '  CS-12345 ', submittedOn: '2026-12-02', note: ' via portal ' }, { requireRef: true });
    expect(q[0]!.sql).toMatch(/SET status = 'sent', sent_at = now\(\), sent_by = \$3, sent_ref = \$4, submitted_on = \$5, note = \$6[\s\S]*status = 'draft'/);
    expect(q[0]!.params).toEqual(['t', 3, 'admin', 'CS-12345', '2026-12-02', 'via portal', []]);
    expect(row).toMatchObject({ sentRef: 'CS-12345', submittedOn: '2026-12-02' });
    await expect(store.markSent(3, 'admin', { ref: ' ' }, { requireRef: true })).rejects.toThrow(/case number/);
    expect(q).toHaveLength(1); // refused before writing
  });

  describe('Microsoft Graph sender', () => {
    const cfg = { tenantId: '11111111-1111-1111-1111-111111111111', clientId: '22222222-2222-2222-2222-222222222222', clientSecret: 'sek', sender: 'support@example.com' };
    beforeEach(() => _clearGraphTokens());

    test('client-credentials token, then sendMail from the sender as plain text, saved to Sent Items', async () => {
      const calls: Array<{ url: string; body: string; headers: Record<string, string> }> = [];
      const f = jest.fn(async (url: string, init: { body: string; headers: Record<string, string> }) => {
        calls.push({ url, body: init.body, headers: init.headers });
        return url.includes('/token') ? { ok: true, status: 200, text: async () => JSON.stringify({ access_token: 'tok', expires_in: 3599 }) } : { ok: true, status: 202, text: async () => '' };
      });
      await sendGraphMail(cfg, { to: ['kaseya@example.com'], cc: ['me@example.com'], subject: 'S', text: 'T' }, f as never);
      expect(calls[0]!.url).toBe(`https://login.microsoftonline.com/${cfg.tenantId}/oauth2/v2.0/token`);
      expect(calls[0]!.body).toMatch(/grant_type=client_credentials/);
      expect(calls[1]!.url).toBe('https://graph.microsoft.com/v1.0/users/support%40example.com/sendMail');
      expect(calls[1]!.headers.Authorization).toBe('Bearer tok');
      expect(JSON.parse(calls[1]!.body)).toEqual({ message: { subject: 'S', body: { contentType: 'Text', content: 'T' }, toRecipients: [{ emailAddress: { address: 'kaseya@example.com' } }], ccRecipients: [{ emailAddress: { address: 'me@example.com' } }] }, saveToSentItems: true });
      await sendGraphMail(cfg, { to: ['kaseya@example.com'], subject: 'S', text: 'T' }, f as never);
      expect(calls.filter((c) => c.url.includes('/token'))).toHaveLength(1); // token cached
    });

    test('errors say what to fix', async () => {
      const f = jest.fn(async (url: string) => url.includes('/token')
        ? { ok: true, status: 200, text: async () => JSON.stringify({ access_token: 'tok', expires_in: 3599 }) }
        : { ok: false, status: 403, text: async () => JSON.stringify({ error: { code: 'ErrorAccessDenied', message: 'Access is denied.' } }) });
      await expect(sendGraphMail(cfg, { to: ['k@example.com'], subject: 'S', text: 'T' }, f as never)).rejects.toThrow(/Mail\.Send APPLICATION permission/);
      expect(graphProblem(401, JSON.stringify({ error: 'invalid_client', error_description: 'AADSTS7000215: Invalid client secret provided.' }))).toMatch(/client secret is wrong or expired/);
    });

    test('Send by email: claimed as sending first, mailed, then sent with the mailbox; a failure goes back to draft', async () => {
      const env = { MCP_SECRET_KEY: Buffer.alloc(32, 7).toString('base64') };
      const { encryptSecret } = await import('../src/security/secrets');
      const mail = { tenantId: cfg.tenantId, clientId: cfg.clientId, sender: cfg.sender, secretEnc: encryptSecret('sek', env as never) };
      const q: string[] = [];
      const db = { query: jest.fn(async (sql: string) => {
        q.push(sql.replace(/\s+/g, ' ').slice(0, 60));
        if (/FROM admin_setting/.test(sql)) return { rows: [{ value: { mail } }], rowCount: 1 };
        if (/^SELECT \* FROM sla_claim/.test(sql)) return { rows: [{ id: 3, month: '2026-11-01', platform: 'Datto RMM', status: 'draft', to_addresses: ['k@example.com'], cc_addresses: [], subject: 'S', body_text: 'T' }], rowCount: 1 };
        return { rows: [{ id: 3, month: '2026-11-01', platform: 'Datto RMM', status: 'sent', sent_from: cfg.sender }], rowCount: 1 };
      }) };
      const store = new SlaStore(db as never, 't', env as never);
      const sent: unknown[] = [];
      const row = await store.send(3, 'admin', async (c, m) => { sent.push({ from: c.sender, secret: c.clientSecret, ...m }); });
      expect(sent).toEqual([{ from: cfg.sender, secret: 'sek', to: ['k@example.com'], cc: [], subject: 'S', text: 'T' }]);
      expect(row.sentFrom).toBe(cfg.sender);
      expect(q.some((x) => /SET status = 'sending'/.test(x))).toBe(true);
      q.length = 0;
      await expect(store.send(3, 'admin', async () => { throw new Error('graph down'); })).rejects.toThrow('graph down');
      expect(q.some((x) => /SET status = 'draft'/.test(x))).toBe(true);
    });
  });
});

describe('submitted claims: case number, periods no longer offered, further claims', () => {
  const NOV = (d: string, h: number, m = 0) => `2026-11-${d}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`;
  const rows = [
    row({ id: 1, startedAt: NOV('10', 10), endedAt: NOV('10', 11) }), // 60 min — in the submitted claim
    row({ id: 2, startedAt: NOV('20', 10), endedAt: NOV('20', 10, 20) }), // 20 min — arrived later
  ];
  const sub = (o: Partial<Submission> = {}): Submission => ({
    id: 7, part: 1, ref: 'CS-1', submittedOn: '2026-11-15', sentAt: '2026-11-15T09:00:00.000Z', sentBy: 'admin', sentFrom: null, note: null,
    outcome: null, creditAmount: null, periodKeys: ['m1'], ...o,
  });

  test('a submitted claim\'s periods are marked claimed and left out; a later period qualifies on its own', () => {
    const c = buildClaim('Autotask PSA', periodsFromOutages(rows, S, DEC1), '2026-11', S, DEC1, [sub()]);
    expect(c.incidents.find((i) => i.key === 'm1')!.claimedBy).toEqual({ claimId: 7, ref: 'CS-1' });
    expect(c.incidents.find((i) => i.key === 'm2')!.claimedBy).toBeNull();
    expect(c).toMatchObject({ countedIncidents: 1, periodKeys: ['m2'], downtimeSeconds: 1200, monthDowntimeSeconds: 4800, qualifies: true });
    expect(c.uptimePct).toBeCloseTo(100 * (1 - 4800 / (30 * 86400)), 3); // the month's availability, both periods
    expect(c.subject).toMatch(/\(further periods\)$/);
    expect(c.bodyText).toMatch(/adds to our earlier request for November 2026 \(case CS-1\)/);
    expect(c.bodyText).toMatch(/a further 20 min, over 1 period/);
    expect(c.bodyText).not.toMatch(/2026-11-10 10:00:00/); // the claimed period isn't in the new email
  });

  test('everything claimed: nothing qualifies; under the threshold the remainder does not qualify', () => {
    const all = buildClaim('Autotask PSA', periodsFromOutages(rows, S, DEC1), '2026-11', S, DEC1, [sub({ periodKeys: ['m1', 'm2'] })]);
    expect(all).toMatchObject({ countedIncidents: 0, downtimeSeconds: 0, monthDowntimeSeconds: 4800, qualifies: false });
    const high = { ...S, thresholdMinutes: 30 };
    expect(buildClaim('Autotask PSA', periodsFromOutages(rows, high, DEC1), '2026-11', high, DEC1, [sub()]).qualifies).toBe(false);
  });

  test('time overlapping a claimed period is not claimed twice', () => {
    const overlap = [...rows, row({ id: 3, startedAt: NOV('10', 10, 30), endedAt: NOV('10', 11, 30) })]; // 30 min inside m1, 30 after
    const c = buildClaim('Autotask PSA', periodsFromOutages(overlap, S, DEC1), '2026-11', S, DEC1, [sub()]);
    expect(c.downtimeSeconds).toBe(1200 + 1800);
  });

  test('a claim marked sent before migration 0030 (no period list) covers the counted periods that started before it was sent', () => {
    const c = buildClaim('Autotask PSA', periodsFromOutages(rows, S, DEC1), '2026-11', S, DEC1, [sub({ periodKeys: [] })]);
    expect(c.incidents.map((i) => !!i.claimedBy)).toEqual([true, false]);
    expect(claimedBy('m9', Date.parse(NOV('01', 1)), false, [sub({ periodKeys: [] })])).toBeNull(); // not counted: not claimed
  });

  test('no submissions: the draft is as before', () => {
    const c = buildClaim('Autotask PSA', periodsFromOutages(rows, S, DEC1), '2026-11', S, DEC1);
    expect(c).toMatchObject({ countedIncidents: 2, periodKeys: ['m1', 'm2'], downtimeSeconds: 4800, monthDowntimeSeconds: 4800, submissions: [] });
    expect(c.subject).toBe('[Billing — please transfer, do not close] SLA credit request — Autotask PSA downtime, November 2026');
  });

  test('submission input: case number, date (not in the future), outcome and credit amount', () => {
    const today = '2026-12-07';
    expect(submissionFromInput({ ref: ' CS-9 ' }, { requireRef: true, today })).toEqual({ ref: 'CS-9', submittedOn: today, note: null, outcome: null, creditAmount: null });
    expect(() => submissionFromInput({}, { requireRef: true, today })).toThrow(/case number/);
    expect(submissionFromInput({}, { requireRef: false, today }).ref).toBeNull();
    expect(() => submissionFromInput({ ref: 'x', submittedOn: '2026-02-30' }, { requireRef: true, today })).toThrow(/YYYY-MM-DD/);
    expect(submissionFromInput({ ref: 'x', submittedOn: '2026-12-08' }, { requireRef: true, today }).submittedOn).toBe('2026-12-08'); // a day ahead (east of UTC)
    expect(() => submissionFromInput({ ref: 'x', submittedOn: '2026-12-09' }, { requireRef: true, today })).toThrow(/future/);
    expect(submissionFromInput({ ref: 'x', outcome: 'credited', creditAmount: '$1,250.505' }, { requireRef: true, today })).toMatchObject({ outcome: 'credited', creditAmount: 1250.51 });
    expect(submissionFromInput({ ref: 'x', outcome: 'submitted' }, { requireRef: true, today }).outcome).toBeNull();
    expect(() => submissionFromInput({ ref: 'x', outcome: 'won' }, { requireRef: true, today })).toThrow(/Outcome/);
    expect(() => submissionFromInput({ ref: 'x', outcome: 'denied', creditAmount: 5 }, { requireRef: true, today })).toThrow(/credited/);
    expect(() => submissionFromInput({ ref: 'x', outcome: 'credited', creditAmount: 'lots' }, { requireRef: true, today })).toThrow(/number/);
  });

  // A db holding sla_claim rows for one platform and month; it answers the store's queries the way Postgres would.
  const claimDb = (initial: Array<Record<string, unknown>>) => {
    const claims: any[] = initial.map((r) => ({ month: '2026-11-01', platform: 'Autotask PSA', part: 1, period_keys: [], to_addresses: [], cc_addresses: [], subject: 's', body_text: 'b', ...r }));
    const q: Array<{ sql: string; params: any[] }> = [];
    let nextId = 100;
    const db = { query: jest.fn(async (sql: string, p: any[] = []) => {
      q.push({ sql, params: p });
      const one = (r: any) => ({ rows: r ? [r] : [], rowCount: r ? 1 : 0 });
      if (/FROM admin_setting/.test(sql)) return { rows: [{ value: { settings: S } }], rowCount: 1 };
      if (/^SELECT \* FROM sla_claim WHERE tenant = \$1 AND id = \$2/.test(sql)) return one(claims.find((c) => c.id === p[1]));
      if (/^SELECT \* FROM sla_claim WHERE tenant = \$1 AND month = \$2 AND platform = \$3/.test(sql)) return { rows: claims.filter((c) => c.month === p[1] && c.platform === p[2]).sort((a, b) => a.part - b.part), rowCount: 1 };
      if (/^SELECT \* FROM sla_claim WHERE tenant = \$1 AND month = \$2 AND status = 'sent'/.test(sql)) return { rows: claims.filter((c) => c.month === p[1] && c.status === 'sent'), rowCount: 1 };
      if (/^INSERT INTO sla_claim/.test(sql)) {
        if (claims.some((c) => c.month === p[1] && c.platform === p[2] && c.part === p[3])) return one(null);
        const r = { id: nextId++, month: p[1], platform: p[2], part: p[3], status: 'draft', downtime_seconds: p[4], incidents: p[5], uptime_pct: p[6], subject: p[9], body_text: p[10], period_keys: p[11] };
        claims.push(r as never);
        return one(r);
      }
      if (/^UPDATE sla_claim SET status = 'draft', downtime_seconds/.test(sql)) {
        const c = claims.find((x) => x.id === p[1] && ['draft', 'dismissed'].includes(x.status as string));
        if (c) Object.assign(c, { status: 'draft', downtime_seconds: p[2], period_keys: p[9], subject: p[7] });
        return one(c);
      }
      if (/^UPDATE sla_claim SET status = 'sent'/.test(sql)) {
        const c = claims.find((x) => x.id === p[1] && x.status === 'draft');
        if (c) Object.assign(c, { status: 'sent', sent_at: '2026-12-07T10:00:00Z', sent_by: p[2], sent_ref: p[3], submitted_on: p[4], note: p[5], period_keys: (c.period_keys as string[]).length ? c.period_keys : p[6] });
        return one(c);
      }
      if (/^UPDATE sla_claim SET sent_ref/.test(sql)) {
        const c = claims.find((x) => x.id === p[1] && x.status === 'sent');
        if (c) Object.assign(c, { sent_ref: p[2], submitted_on: p[3], note: p[4], outcome: p[5], credit_amount: p[6], updated_by: p[7], outcome_by: p[5] ? p[7] : null });
        return one(c);
      }
      if (/^UPDATE sla_claim SET status = 'draft', sent_at = NULL/.test(sql)) {
        const c = claims.find((x) => x.id === p[1] && x.status === 'sent' && !x.sent_from);
        if (c) Object.assign(c, { status: 'draft', sent_at: null, sent_by: null, sent_ref: null, submitted_on: null, updated_by: p[2] });
        return one(c);
      }
      if (/^UPDATE sla_claim SET status = 'dismissed', dismissed_by = \$3, note = \$4/.test(sql)) {
        const c = claims.find((x) => x.id === p[1] && ['draft', 'dismissed'].includes(x.status as string));
        if (c) Object.assign(c, { status: 'dismissed', dismissed_by: p[2], note: p[3], updated_by: p[2], updated_at: '2026-12-07T10:00:00Z' });
        return one(c);
      }
      if (/^DELETE FROM sla_claim WHERE tenant = \$1 AND month = \$2 AND platform = \$3 AND status = 'dismissed'/.test(sql)) {
        const before = claims.length;
        for (let i = claims.length - 1; i >= 0; i--) if (claims[i].month === p[1] && claims[i].platform === p[2] && claims[i].status === 'dismissed') claims.splice(i, 1);
        return { rows: [], rowCount: before - claims.length };
      }
      if (/^SELECT \* FROM sla_claim WHERE tenant = \$1 AND month = \$2 ORDER BY platform, part/.test(sql)) return { rows: claims.filter((c) => c.month === p[1]), rowCount: 1 };
      if (/^SELECT \* FROM sla_claim WHERE tenant = \$1 AND month >= \$2 AND month < \$3/.test(sql)) return { rows: claims.filter((c) => c.month >= p[1] && c.month < p[2]), rowCount: 1 };
      if (/^UPDATE sla_claim SET status = 'dismissed', dismissed_by = \$5/.test(sql)) {
        const hit = claims.filter((c) => c.month === p[1] && c.platform === p[2] && c.id !== p[3] && c.status === 'draft');
        for (const c of hit) Object.assign(c, { status: 'dismissed', dismissed_by: p[4] });
        return { rows: [], rowCount: hit.length };
      }
      return { rows: [], rowCount: 0 };
    }) };
    return { db, q, claims };
  };
  const storeOn = (db: unknown) => {
    const s = new SlaStore(db as never, 't');
    // The month's periods: the two outages above (draftsFor reads the submissions from the db).
    jest.spyOn(s, 'outages').mockResolvedValue(rows);
    jest.spyOn(s, 'incidents').mockResolvedValue([]);
    jest.spyOn(s, 'checkOutages').mockResolvedValue([]);
    return s;
  };

  test('Mark as submitted on a platform\'s month: builds the draft from the unclaimed periods and records the case number', async () => {
    const { db, claims } = claimDb([]);
    const s = storeOn(db);
    const row = await s.submitFor('2026-11', 'Autotask PSA', { ref: 'CS-1', submittedOn: '2026-12-01', note: 'portal' }, 'admin', DEC1);
    expect(row).toMatchObject({ part: 1, status: 'sent', sentRef: 'CS-1', submittedOn: '2026-12-01', note: 'portal', sentBy: 'admin', periodKeys: ['m1', 'm2'] });
    expect(claims).toHaveLength(1);
    // Now nothing is left to claim: the platform no longer qualifies, and a second submit is refused.
    const [d] = await s.draftsFor('2026-11', DEC1, 'Autotask PSA');
    expect(d).toMatchObject({ qualifies: false, countedIncidents: 0, submissions: [expect.objectContaining({ id: row.id, ref: 'CS-1' })] });
    await expect(s.submitFor('2026-11', 'Autotask PSA', { ref: 'CS-2' }, 'admin', DEC1)).rejects.toThrow(/already in a submitted claim/);
    await expect(s.submitFor('2026-11', 'Autotask PSA', {}, 'admin', DEC1)).rejects.toThrow(/case number/);
  });

  test('Not applicable: stored as a dismissed claim with the reason, shown as such, kept from auto-drafts, undone', async () => {
    const { db, claims } = claimDb([]);
    const s = storeOn(db);
    const row = await s.markNotApplicable('2026-11', 'Autotask PSA', '  outage did not affect us ', 'admin', DEC1);
    expect(row).toMatchObject({ status: 'dismissed', dismissedBy: 'admin', note: 'outage did not affect us' });
    expect(claims).toHaveLength(1);
    const [d] = await s.draftsFor('2026-11', DEC1, 'Autotask PSA');
    const st = monthState(d!, (await s.claimRowsOf('2026-11')).get('Autotask PSA') ?? []);
    expect(st).toMatchObject({ state: 'not_applicable', notApplicable: { by: 'admin', reason: 'outage did not affect us' } });
    // The 1st-of-month draft doesn't bring it back; marking again reuses the row.
    expect(await s.saveDraft(d!)).toBeNull();
    await s.markNotApplicable('2026-11', 'Autotask PSA', 'changed my mind on wording', 'admin', DEC1);
    expect(claims).toHaveLength(1);
    expect(await s.clearNotApplicable('2026-11', 'Autotask PSA')).toBe(1);
    expect(claims).toHaveLength(0);
  });

  test('Not applicable is refused once every period is in a submitted claim', async () => {
    const { db } = claimDb([]);
    const s = storeOn(db);
    await s.submitFor('2026-11', 'Autotask PSA', { ref: 'CS-1' }, 'admin', DEC1);
    await expect(s.markNotApplicable('2026-11', 'Autotask PSA', '', 'admin', DEC1)).rejects.toThrow(/already in a submitted claim/);
  });

  test('history: the months before last month, each platform with its state, from one read of each log', async () => {
    const { db } = claimDb([{ id: 7, month: '2026-11-01', status: 'sent', sent_ref: 'CS-9', period_keys: ['m1', 'm2'] }]);
    const s = storeOn(db);
    const h = (await s.history(Date.parse('2027-01-10T00:00:00Z'), 3)).filter((x) => x.platform === 'Autotask PSA');
    expect(h.map((x) => x.month)).toEqual(['2026-11-01', '2026-10-01']); // Dec 2026 is "last month"; Jan the current one
    expect(h[0]).toMatchObject({ platform: 'Autotask PSA', state: 'submitted', refs: ['CS-9'] });
    expect(h[1]).toMatchObject({ state: 'none', monthDowntimeSeconds: 0 });
    expect(s.outages).toHaveBeenCalledTimes(1);
  });

  test('a period arriving after the submission becomes a further claim (part 2) on its own', async () => {
    const { db, claims } = claimDb([{ id: 7, status: 'sent', sent_ref: 'CS-1', sent_at: '2026-11-15T09:00:00Z', period_keys: ['m1'] }]);
    const s = storeOn(db);
    const [d] = await s.draftsFor('2026-11', DEC1, 'Autotask PSA');
    expect(d).toMatchObject({ qualifies: true, periodKeys: ['m2'], downtimeSeconds: 1200 });
    const draft = await s.saveDraft(d!);
    expect(draft).toMatchObject({ part: 2, status: 'draft', periodKeys: ['m2'] });
    expect(claims.find((c) => c.id === 7)!.status).toBe('sent'); // the submitted claim is untouched
    const again = await s.saveDraft(d!); // refreshing updates part 2, no part 3
    expect(again!.id).toBe(draft!.id);
    expect(claims).toHaveLength(2);
  });

  test('a dismissed draft is not rebuilt by the monthly run, only by hand', async () => {
    const { db } = claimDb([{ id: 8, status: 'dismissed' }]);
    const s = storeOn(db);
    const [d] = await s.draftsFor('2026-11', DEC1, 'Autotask PSA');
    expect(await s.saveDraft(d!)).toBeNull();
    expect(await s.saveDraft(d!, { force: true })).toMatchObject({ id: 8, status: 'draft' });
  });

  test('edit a submission: case number, the vendor\'s answer (credited with the amount); an emailed claim needs no case number', async () => {
    const { db, claims } = claimDb([{ id: 7, status: 'sent', sent_ref: 'CS-1', submitted_on: '2026-11-15', sent_at: '2026-11-15T09:00:00Z' }, { id: 9, status: 'sent', sent_from: 'support@example.com', sent_at: '2026-11-16T09:00:00Z' }]);
    const s = new SlaStore(db as never, 't');
    const r = await s.updateSubmission(7, { outcome: 'credited', creditAmount: '125.5' }, 'boss');
    expect(r).toMatchObject({ sentRef: 'CS-1', submittedOn: '2026-11-15', outcome: 'credited', creditAmount: 125.5, outcomeBy: 'boss', updatedBy: 'boss' });
    await expect(s.updateSubmission(7, { ref: '' }, 'boss')).rejects.toThrow(/case number/);
    expect((await s.updateSubmission(9, { outcome: 'denied', note: 'out of scope' }, 'boss'))).toMatchObject({ sentRef: null, outcome: 'denied', note: 'out of scope' });
    claims.push({ ...claims[0], id: 10, status: 'draft' });
    await expect(s.updateSubmission(10, { ref: 'x' }, 'boss')).rejects.toThrow(/only a submitted claim/);
  });

  test('undo a mistaken submission: back to a draft, periods claimable again, a further draft dismissed; an emailed claim can\'t be undone', async () => {
    const { db, claims } = claimDb([
      { id: 7, status: 'sent', sent_ref: 'CS-1', sent_at: '2026-11-15T09:00:00Z', period_keys: ['m1'] },
      { id: 8, part: 2, status: 'draft', period_keys: ['m2'] },
      { id: 9, platform: 'Datto RMM', status: 'sent', sent_from: 'support@example.com', sent_at: '2026-11-16T09:00:00Z' },
    ]);
    const s = storeOn(db);
    expect(await s.unsubmit(7, 'admin')).toMatchObject({ status: 'draft', sentRef: null, updatedBy: 'admin' });
    expect(claims.find((c) => c.id === 8)).toMatchObject({ status: 'dismissed', dismissed_by: 'admin' });
    const [d] = await s.draftsFor('2026-11', DEC1, 'Autotask PSA');
    expect(d).toMatchObject({ qualifies: true, periodKeys: ['m1', 'm2'], submissions: [] });
    await expect(s.unsubmit(9, 'admin')).rejects.toThrow(/really went out/);
    await expect(s.unsubmit(7, 'admin')).rejects.toThrow(/not submitted/);
  });
});

describe('monthly draft', () => {
  const store = (o: { enabled?: boolean; existing?: string[] } = {}) => {
    const s = Object.create(SlaStore.prototype) as SlaStore;
    const draft = (platform: string) => buildClaim(platform, periodsFromOutages([row({ startedAt: '2026-11-26T20:17:00Z', endedAt: '2026-11-26T20:27:00Z' })], S, DEC1), '2026-11', S, DEC1);
    Object.assign(s, {
      load: async () => ({ ...S, enabled: o.enabled ?? true }),
      claims: async () => (o.existing ?? []).map((platform) => ({ month: '2026-11-01', platform })),
      draftsFor: jest.fn(async () => [draft('Autotask PSA'), draft('Datto RMM')]),
      saveDraft: jest.fn(async (d: { month: string; platform: string }) => ({ id: 1, month: d.month, platform: d.platform })),
    });
    return s;
  };

  test('only on the 1st from 06:00 UTC, when on, once per platform and month', async () => {
    expect(await monthlyDraftTick(store(), Date.parse('2026-11-30T12:00:00Z'))).toEqual([]);
    expect(await monthlyDraftTick(store(), Date.parse('2026-12-01T05:00:00Z'))).toEqual([]);
    expect(await monthlyDraftTick(store({ enabled: false }), DEC1)).toEqual([]);
    expect((await monthlyDraftTick(store({ existing: ['Autotask PSA'] }), DEC1)).map((r) => r.platform)).toEqual(['Datto RMM']);
    // Only submitted claims for a platform: the periods not yet claimed may still make a further draft.
    const sentOnly = store();
    (sentOnly as unknown as { claims: () => Promise<unknown[]> }).claims = async () => [{ month: '2026-11-01', platform: 'Autotask PSA', status: 'sent' }];
    expect((await monthlyDraftTick(sentOnly, DEC1)).map((r) => r.platform)).toEqual(['Autotask PSA', 'Datto RMM']);
    const s = store();
    expect((await monthlyDraftTick(s, DEC1)).map((r) => r.platform)).toEqual(['Autotask PSA', 'Datto RMM']);
    expect((s as unknown as { draftsFor: jest.Mock }).draftsFor.mock.calls[0]![0]).toEqual(new Date('2026-11-01T00:00:00Z'));
  });
});

describe('1st-of-month review', () => {
  const draft = (platform: string, minutes: number) => buildClaim(platform, minutes ? periodsFromOutages([row({ startedAt: '2026-11-26T20:00:00Z', endedAt: new Date(Date.parse('2026-11-26T20:00:00Z') + minutes * 60_000).toISOString() })], S, DEC1) : [], '2026-11', S, DEC1);
  const setup = (sentFor: string | null, watched = true) => {
    const q: Array<{ sql: string; params: unknown[] }> = [];
    const db = { query: jest.fn(async (sql: string, params: unknown[] = []) => { q.push({ sql, params }); return /^SELECT value FROM admin_setting/.test(sql) ? { rows: sentFor ? [{ value: { review: { month: sentFor } } }] : [], rowCount: 1 } : { rows: [], rowCount: 1 }; }) };
    const store = Object.create(SlaStore.prototype) as SlaStore;
    Object.assign(store, {
      draftsFor: async () => (watched ? [draft('Autotask PSA', 11), draft('Datto RMM', 0)] : []),
      claims: async () => [{ id: 4, month: '2026-11-01', platform: 'Autotask PSA', status: 'draft' }, { id: 2, month: '2026-10-01', platform: 'IT Glue', status: 'draft' }],
    });
    return { q, db, store };
  };

  test('sent once a month from 06:00 UTC on the 1st — even for a clean platform — with data for JSON webhooks', async () => {
    const spy = jest.spyOn(notifier, 'notify').mockImplementation(() => undefined);
    const { q, db, store } = setup(null);
    expect(await monthlyReviewTick(db as never, store, Date.parse('2026-12-01T05:00:00Z'))).toBe(false);
    expect(await monthlyReviewTick(db as never, store, DEC1)).toBe(true);
    const e = spy.mock.calls[0]![0];
    expect(e).toMatchObject({ type: 'sla.monthly_review', title: 'SLA review — November 2026: 1 of 2 platform(s) had counted downtime', dedupeKey: 'sla.monthly_review:2026-11-01' });
    expect(e.detail).toMatch(/Autotask PSA: 11 min down \(99\.975% up\) — claim draft; Datto RMM: no counted downtime \(100\.000% up\)\. 2 claim\(s\) waiting/);
    expect(e.fields).toMatchObject({ 'older drafts': 'IT Glue 2026-10' });
    expect(e.data).toMatchObject({ month: '2026-11-01', platforms: [{ platform: 'Autotask PSA', downtimeSeconds: 660, claim: { id: 4, status: 'draft' } }, { platform: 'Datto RMM', downtimeSeconds: 0, claim: null }], olderDrafts: [{ id: 2, platform: 'IT Glue' }] });
    expect(q[q.length - 1]!.sql).toMatch(/jsonb_set\(admin_setting\.value, '\{review\}'/);
    expect(q[q.length - 1]!.params).toEqual(['sla.config', '2026-11-01']);
    expect(await monthlyReviewTick(setup('2026-11-01').db as never, store, DEC1 + 3_600_000)).toBe(false); // already sent (survives a restart)
    expect(await monthlyReviewTick(setup(null, false).db as never, setup(null, false).store, DEC1)).toBe(false); // nothing watched
    spy.mockRestore();
  });

  test('a JSON webhook gets the data object; chat channels do not', () => {
    const e = { type: 'sla.check_down' as const, severity: 'warning' as const, title: 't', detail: 'd', fields: { a: 'b' }, data: { checkId: 'c1', failures: 2 } };
    expect(notifier.formatPayload('generic', e, 'S')).toMatchObject({ event: 'sla.check_down', fields: { a: 'b' }, data: { checkId: 'c1', failures: 2 } });
    expect(JSON.stringify(notifier.formatPayload('discord', e, 'S'))).not.toMatch(/checkId/);
    expect(JSON.stringify(notifier.formatPayload('slack', e, 'S'))).not.toMatch(/checkId/);
  });
});

describe('earlier months on the SLA page (an outage before last month)', () => {
  const now = new Date('2026-12-07T15:00:00Z');
  const iso = (ds: Date[]) => ds.map((d) => d.toISOString().slice(0, 7));

  it('shows this month and last month by default', () => {
    expect(iso(monthsToShow(now))).toEqual(['2026-12', '2026-11']);
    expect(iso(monthsToShow(now, ''))).toEqual(['2026-12', '2026-11']);
  });

  it('adds a picked earlier month, across a year boundary too', () => {
    expect(iso(monthsToShow(now, '2026-10'))).toEqual(['2026-12', '2026-11', '2026-10']);
    expect(iso(monthsToShow(new Date('2027-01-03T00:00:00Z'), '2026-10'))).toEqual(['2027-01', '2026-12', '2026-10']);
  });

  it('refuses this month, last month, a future month, a month too far back and a malformed one', () => {
    expect(() => monthsToShow(now, '2026-12')).toThrow(/before last month/);
    expect(() => monthsToShow(now, '2026-11')).toThrow(/before last month/);
    expect(() => monthsToShow(now, '2027-02')).toThrow(/before last month/);
    expect(() => monthsToShow(now, '2024-11')).toThrow(/last 24 months/);
    expect(iso(monthsToShow(now, '2024-12'))).toContain('2024-12');
    expect(() => monthsToShow(now, 'October')).toThrow(/not a month/);
  });

  it('counts a 19-day critical incident in October in full for the October claim', () => {
    const s: SlaSettings = { ...DEFAULT_SLA_SETTINGS, monitor: { ...DEFAULT_SLA_SETTINGS.monitor, platforms: [{ id: 'grp', name: 'Datto RMM' }] } };
    const row: IncidentRow = {
      id: 'mac', name: 'DattoRMM - All Platforms - MacOS Agent Connectivity Issues', impact: 'critical', status: 'postmortem',
      startedAt: '2026-10-02T18:15:59Z', resolvedAt: '2026-10-21T18:13:38Z', shortlink: null, open: false, lastSeenOpenAt: null,
      components: [{ id: 'c1', name: 'Concord (US East)', groupId: 'grp' }],
    };
    const d = buildClaim('Datto RMM', periodsFromIncidents([row], 'Datto RMM', s, now.getTime()), '2026-10', s, now.getTime());
    expect(d.countedIncidents).toBe(1);
    expect(d.downtimeSeconds).toBe(Math.round((Date.parse(row.resolvedAt!) - Date.parse(row.startedAt)) / 1000));
  });
});

describe('claim text for Kaseya routing (the portal sends every ticket to product support first)', () => {
  const s: SlaSettings = {
    ...DEFAULT_SLA_SETTINGS, committedUptimePct: 99.9, accountName: 'Example MSP', accountId: 'K-1234', accountManager: 'Alex Manager <am@example.com>',
    platformImpact: 'datto rmm: Mac endpoints for several clients went dark\nDatto RMM: our Apple test lab reproduced it\nIT Glue: not this one',
    monitor: { ...DEFAULT_SLA_SETTINGS.monitor, platforms: [{ id: 'grp', name: 'Datto RMM' }] },
  };
  const row: IncidentRow = {
    id: 'mac', name: 'DattoRMM - All Platforms - MacOS Agent Connectivity Issues', impact: 'critical', status: 'postmortem',
    startedAt: '2026-10-02T18:15:59Z', resolvedAt: '2026-10-21T18:13:38Z', shortlink: 'https://stspg.io/x', open: false, lastSeenOpenAt: null,
    components: [{ id: 'c1', name: 'Concord (US East)', groupId: 'grp' }],
  };
  const d = buildClaim('Datto RMM', periodsFromIncidents([row], 'Datto RMM', s, Date.now()), '2026-10', s);

  it('opens with a route-to-Billing note, the account, the request summary and our impact', () => {
    expect(d.subject).toBe('[Billing — please transfer, do not close] SLA credit request — Datto RMM downtime, October 2026');
    const lines = d.bodyText.split('\n');
    expect(lines[0]).toBe('*** BILLING REQUEST: SLA SERVICE CREDIT. PLEASE TRANSFER TO BILLING. DO NOT CLOSE. ***');
    expect(lines[2]).toBe('To the Datto RMM Support engineer receiving this:');
    expect(d.bodyText).toContain('2. Please transfer this ticket to the Kaseya Billing team and copy our Account Manager (Alex Manager <am@example.com>).');
    expect(d.bodyText).toContain('reaches Datto RMM Support first.');
    expect(d.bodyText).toMatch(/3\. Please keep this ticket open until Billing has confirmed the credit\. If it cannot be transferred, reply with\n +the Billing ticket number or contact it was passed to, rather than closing it\./);
    expect(d.bodyText).toMatch(/Account: {10}Example MSP\n {2}Account number: {3}K-1234\n {2}Account Manager: {2}Alex Manager <am@example.com>/);
    expect(d.bodyText).toMatch(/Counted downtime: 455 h 57 min 39 s over 1 period|Counted downtime: .* over 1 period/);
    expect(d.bodyText).toMatch(/Availability: {5}38\.\d{3}% \(agreement: 99\.9%\)/);
    expect(d.bodyText).toMatch(/Impact on us:\n {2}Mac endpoints for several clients went dark\n {2}our Apple test lab reproduced it\n/);
    expect(d.bodyText).not.toMatch(/not this one/);
    expect(d.bodyText).toMatch(/Hello Kaseya Billing,/);
    expect(d.bodyText).toMatch(/https:\/\/stspg\.io\/x/);
    // A period over several days shows the end's date too.
    expect(d.bodyText).toMatch(/2026-10-02 18:15:59 – 2026-10-21 18:13:38/);
  });

  it('leaves out what is not set', () => {
    const bare = buildClaim('Datto RMM', periodsFromIncidents([row], 'Datto RMM', { ...s, accountName: '', accountId: '', accountManager: '', platformImpact: '' }, Date.now()), '2026-10', { ...s, accountName: '', accountId: '', accountManager: '', platformImpact: '' });
    expect(bare.bodyText).not.toMatch(/Account:|Account number|Account Manager:|Account Manager \(|Impact on us/);
    expect(bare.bodyText).toContain('Billing team and copy our Account Manager.');
    expect(bare.bodyText).toContain('DO NOT CLOSE');
  });

  it('impactFor matches the platform name, case ignored', () => {
    expect(impactFor('Datto RMM: a\nAutotask PSA: b\nnot a line', 'DATTO RMM')).toBe('a');
    expect(impactFor('', 'Datto RMM')).toBe('');
  });

  it('the settings keep and trim the new fields', () => {
    const out = settingsFromInput({ accountName: ' Example MSP ', accountId: 'K-1', accountManager: 'AM', platformImpact: 'Datto RMM: x' }, DEFAULT_SLA_SETTINGS);
    expect(out).toMatchObject({ accountName: 'Example MSP', accountId: 'K-1', accountManager: 'AM', platformImpact: 'Datto RMM: x' });
    expect(settingsFromInput({}, out).accountName).toBe('Example MSP');
  });
});

describe('support cases (Kaseya Billing asks for the case opened during the outage) and emailing Billing directly', () => {
  const base: SlaSettings = {
    ...DEFAULT_SLA_SETTINGS, committedUptimePct: 99.9, platformImpact: 'IT Glue: documentation for every client',
    monitor: { ...DEFAULT_SLA_SETTINGS.monitor, platforms: [{ id: 'itg', name: 'IT Glue' }] },
  };
  const inc = (id: string, a: string, b: string): IncidentRow => ({
    id, name: `IT Glue - US - ${id}`, impact: 'major', status: 'resolved', startedAt: a, resolvedAt: b, shortlink: `https://stspg.io/${id}`, open: false, lastSeenOpenAt: null,
    components: [{ id: 'us', name: 'US', groupId: 'itg' }],
  });
  const rows = [inc('login', '2026-11-12T14:00:00Z', '2026-11-12T16:00:00Z'), inc('search', '2026-11-20T10:00:00Z', '2026-11-20T10:30:00Z')];
  const build = (s: SlaSettings, subs: Submission[] = []) => buildClaim('IT Glue', periodsFromIncidents(rows, 'IT Glue', s, Date.now()), '2026-11', s, Date.now(), subs);

  it('puts a recorded support case in the claim, and says Kaseya posted the ones without one', () => {
    const d = build({ ...base, supportCases: { klogin: 'IT Glue case 01234567' } });
    const login = d.incidents.find((i) => i.title.endsWith('login'))!;
    expect(login.key).toBe('klogin');
    expect(login.supportCase).toBe('IT Glue case 01234567');
    expect(d.bodyText).toContain('  Support cases:    IT Glue case 01234567 (opened during the outage)');
    expect(d.bodyText).toContain('      Support case opened during it: IT Glue case 01234567');
    expect(d.bodyText).toMatch(/Where no support case is listed, Kaseya itself acknowledged the outage on status\.kaseya\.com/);
    // With every period's case recorded, the "acknowledged instead" note goes.
    const all = build({ ...base, supportCases: { klogin: 'A-1', ksearch: 'A-2' } });
    expect(all.bodyText).toContain('Support cases:    A-1, A-2');
    expect(all.bodyText).not.toMatch(/Where no support case is listed/);
  });

  it('writes a reply for Billing\'s follow-up: every counted period with its case and evidence, submitted ones too', () => {
    const sub: Submission = { id: 9, part: 1, ref: 'CS-1', submittedOn: '2026-12-02', sentAt: null, sentBy: null, sentFrom: null, note: null, outcome: null, creditAmount: null, periodKeys: ['klogin', 'ksearch'] };
    const d = build({ ...base, supportCases: { klogin: 'A-1' } }, [sub]);
    expect(d.evidenceText).toContain('Thank you for reviewing our IT Glue SLA credit request for November 2026 (case CS-1).');
    expect(d.evidenceText).toContain('  2026-11-12 14:00:00 – 16:00:00 UTC  (2 h)  IT Glue - US - login\n      Support case opened during the outage: A-1\n      Evidence: Kaseya\'s status page, https://stspg.io/login');
    expect(d.evidenceText).toContain('      No separate support case: Kaseya posted this incident on status.kaseya.com (https://stspg.io/search).');
    expect(d.evidenceText).toContain('Impact on us:\n  documentation for every client');
    expect(d.evidenceText).toMatch(/Availability for the month: \d+\.\d{3}% \(agreement: 99\.9%\)\./);
  });

  it('a claim emailed to Kaseya Billing\'s own address skips the "transfer to Billing" steps', () => {
    const viaBilling = build({ ...base, delivery: 'email', to: ['Billing.Support@kaseya.com'] });
    expect(viaBilling.subject).toBe('[Billing] SLA credit request — IT Glue downtime, November 2026');
    expect(viaBilling.bodyText.split('\n').slice(0, 2)).toEqual(['BILLING REQUEST: SLA SERVICE CREDIT.', 'Please keep this case open until the credit has been confirmed.']);
    expect(viaBilling.bodyText).not.toMatch(/Support engineer|PLEASE TRANSFER/);
    // Another address, or the portal, keeps the routing steps.
    for (const s of [{ ...base, delivery: 'email' as const, to: ['sla@example.com'] }, base]) {
      expect(build(s).bodyText).toMatch(/^\*\*\* BILLING REQUEST: SLA SERVICE CREDIT\. PLEASE TRANSFER TO BILLING\. DO NOT CLOSE\. \*\*\*/);
    }
  });

  it('records and removes a support case in the settings; outage alerts say to open one', async () => {
    let stored: any = { settings: base };
    const db = { query: jest.fn(async (sql: string, params: unknown[] = []) => {
      if (/^SELECT value FROM admin_setting/.test(sql)) return { rows: [{ value: stored }], rowCount: 1 };
      if (/^INSERT INTO admin_setting/.test(sql)) { stored = JSON.parse(params[1] as string); return { rows: [], rowCount: 1 }; }
      return { rows: [], rowCount: 0 };
    }) };
    const store = new SlaStore(db as never, 't');
    expect(await store.setSupportCase('klogin', '  IT Glue   case 1 ', 'admin')).toBe('IT Glue case 1');
    expect((await store.load()).supportCases).toEqual({ klogin: 'IT Glue case 1' });
    expect(await store.setSupportCase('klogin', '', 'admin')).toBeNull();
    expect((await store.load()).supportCases).toEqual({});
    await expect(store.setSupportCase('not a key!', 'x', 'admin')).rejects.toThrow(/period key/);
    await expect(store.setSupportCase('klogin', 'x'.repeat(201), 'admin')).rejects.toThrow(/200/);

    const spy = jest.spyOn(notifier, 'notify').mockImplementation(() => undefined);
    notifyIncidentChanges([{ kind: 'opened', incident: { id: 'n', name: 'IT Glue - US - login', impact: 'major', status: 'investigating', startedAt: '2026-11-12T14:00:00Z', resolvedAt: null, shortlink: null, components: [{ id: 'us', name: 'US', groupId: 'itg' }] } as never }], base);
    expect(spy.mock.calls[0]![0]).toMatchObject({ type: 'sla.incident', fields: { 'to do': 'Open a support case now; record its number on the SLA credits page' } });
    expect((spy.mock.calls[0]![0] as { detail: string }).detail).toMatch(/Kaseya Billing asks for the case opened during the outage/);
    spy.mockRestore();
  });
});

describe('a claim emailed to Billing with no case number back: tracked, then opened in the portal', () => {
  const DAY = 86_400_000;
  const sent = { ref: null, outcome: null, sentAt: '2026-12-01T15:00:00.000Z', submittedOn: '2026-12-01' };

  it('waits NO_CASE_WAIT_DAYS, then is overdue; a case number or an answer ends the wait', () => {
    expect(NO_CASE_WAIT_DAYS).toBe(3);
    const t0 = Date.parse('2026-12-01T00:00:00Z');
    expect(caseWait(sent, t0 + 2 * DAY + 3_600_000)).toEqual({ since: '2026-12-01T00:00:00.000Z', days: 2, overdue: false });
    expect(caseWait(sent, t0 + 3 * DAY)).toMatchObject({ days: 3, overdue: true });
    expect(caseWait({ ...sent, submittedOn: null }, Date.parse('2026-12-04T16:00:00Z'))).toMatchObject({ since: sent.sentAt, days: 3, overdue: true });
    expect(caseWait({ ...sent, ref: 'CS-1' }, t0 + 9 * DAY)).toBeNull();
    expect(caseWait({ ...sent, outcome: 'credited' }, t0 + 9 * DAY)).toBeNull();
    expect(caseWait({ ...sent, sentAt: null, submittedOn: null })).toBeNull();
  });

  it('the portal version swaps the direct opening and subject for the transfer steps; the rest is unchanged', () => {
    const s: SlaSettings = { ...DEFAULT_SLA_SETTINGS, delivery: 'email', to: ['billing.support@kaseya.com'], accountManager: 'Account Manager A' };
    const d = buildClaim('IT Glue', periodsFromOutages([row({ startedAt: '2026-11-26T20:00:00Z', endedAt: '2026-11-26T21:00:00Z' })], s, DEC1), '2026-11', s, DEC1);
    const p = portalVersion({ platform: 'IT Glue', subject: d.subject, bodyText: d.bodyText.replace(/\n/g, '\r\n') }, s.accountManager);
    expect(p.subject).toBe('[Billing — please transfer, do not close] SLA credit request — IT Glue downtime, November 2026');
    expect(p.bodyText).toMatch(/^\*\*\* BILLING REQUEST: SLA SERVICE CREDIT\. PLEASE TRANSFER TO BILLING\. DO NOT CLOSE\. \*\*\*\n\nTo the IT Glue Support engineer/);
    expect(p.bodyText).toContain('copy our Account Manager (Account Manager A).');
    // Same as a claim built for the portal in the first place.
    const portal = buildClaim('IT Glue', periodsFromOutages([row({ startedAt: '2026-11-26T20:00:00Z', endedAt: '2026-11-26T21:00:00Z' })], s, DEC1), '2026-11', { ...s, delivery: 'portal' }, DEC1);
    expect(p).toEqual({ subject: portal.subject, bodyText: portal.bodyText });
    // Already in portal form, or edited past recognition: kept.
    expect(portalVersion({ platform: 'IT Glue', subject: portal.subject, bodyText: portal.bodyText })).toEqual({ subject: portal.subject, bodyText: portal.bodyText });
    expect(portalVersion({ platform: 'IT Glue', subject: 'Credit please', bodyText: 'Hello' })).toEqual({ subject: 'Credit please', bodyText: 'Hello' });
  });

  it('buildClaim marks a submission still waiting for its case number', () => {
    const sub: Submission = { id: 3, part: 1, ref: null, submittedOn: '2026-12-01', sentAt: '2026-12-01T15:00:00.000Z', sentBy: 'admin', sentFrom: 'sla@example.com', note: null, outcome: null, creditAmount: null, periodKeys: [] };
    const d = buildClaim('IT Glue', [], '2026-11', S, Date.parse('2026-12-05T12:00:00Z'), [sub]);
    expect(d.submissions[0]!.caseWait).toMatchObject({ days: 4, overdue: true });
    // The month counts it, so the page's filters never hide it.
    const sentRow = { status: 'sent', sentRef: null, outcome: null } as never;
    expect(monthState({ qualifies: false, monthDowntimeSeconds: 60 }, [sentRow])).toMatchObject({ state: 'submitted', noCase: 1 });
    expect(monthState({ qualifies: false, monthDowntimeSeconds: 60 }, [{ status: 'sent', sentRef: 'CS-1', outcome: null } as never])).toMatchObject({ noCase: 0 });
  });

  it('alerts once per claim after the wait (kept across restarts) and forgets claims that got a case number', async () => {
    const spy = jest.spyOn(notifier, 'notify').mockImplementation(() => undefined);
    let stored: any = { settings: { ...DEFAULT_SLA_SETTINGS, portalUrl: 'https://portal.example.com' } };
    const db = { query: jest.fn(async (sql: string, params: unknown[] = []) => {
      if (/^SELECT value FROM admin_setting/.test(sql)) return { rows: [{ value: stored }], rowCount: 1 };
      if (/^INSERT INTO admin_setting/.test(sql) && /noCaseAlerted/.test(sql)) { stored = { ...stored, noCaseAlerted: JSON.parse(params[1] as string) }; return { rows: [], rowCount: 1 }; }
      return { rows: [], rowCount: 0 };
    }) };
    const claim = (id: number, over: Record<string, unknown> = {}) => ({ id, month: '2026-11-01', platform: 'IT Glue', status: 'sent', sentRef: null, outcome: null, sentAt: '2026-12-01T15:00:00.000Z', submittedOn: '2026-12-01', sentFrom: 'sla@example.com', to: ['billing.support@kaseya.com'], ...over });
    let claims = [claim(1), claim(2, { sentRef: 'CS-9' }), claim(3, { status: 'draft' }), claim(4, { submittedOn: '2026-12-04' })];
    const store = new SlaStore(db as never, 't');
    (store as unknown as { claims: () => Promise<unknown[]> }).claims = async () => claims;
    const at = Date.parse('2026-12-05T12:00:00Z');

    expect((await noCaseTick(db as never, store, at)).map((c) => c.id)).toEqual([1]);
    const e = spy.mock.calls[0]![0];
    expect(e).toMatchObject({ type: 'sla.claim_no_case', severity: 'warning', title: 'No case number for the IT Glue SLA claim — November 2026', dedupeKey: 'sla.claim_no_case:1' });
    expect(e.detail).toMatch(/emailed from sla@example\.com to billing\.support@kaseya\.com on 2026-12-01, and no case number has been recorded in 4 days/);
    expect(e.detail).toMatch(/open the claim in Kaseya's portal .*portal: https:\/\/portal\.example\.com/);
    expect(stored.noCaseAlerted).toEqual([1]);

    expect(await noCaseTick(db as never, store, at + 3_600_000)).toEqual([]); // already alerted
    expect(spy).toHaveBeenCalledTimes(1);
    claims = [claim(1, { sentRef: 'CS-10' })]; // the portal's case number recorded
    expect(await noCaseTick(db as never, store, at + 2 * 3_600_000)).toEqual([]);
    expect(stored.noCaseAlerted).toEqual([]);
    spy.mockRestore();
  });
});
