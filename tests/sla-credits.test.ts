// SLA credits: the claim built from a month of downtime on one platform (Kaseya status-page incidents + PSArelay's
// own Autotask measurement), the settings and platform selection, the status page client, the recorders and the
// monthly draft gate.

import {
  buildClaim, DEFAULT_SLA_SETTINGS, duration, matchIncident, periodsFromIncidents, periodsFromOutages, selectionFromInput, settingsFromInput, watchedPlatforms,
  type IncidentRow, type OutageRow, type SlaSettings,
} from '../src/sla/claim';
import { _clearPlatformCache, fetchIncidents, fetchPlatforms, platformsFrom, type StatusIncident } from '../src/sla/status-page';
import { monthlyDraftTick, monthlyReviewTick, notifyIncidentChanges, recordOutageTick, SlaStore, storeIncidents } from '../src/sla/store';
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
    expect(c.subject).toBe('SLA credit request — Autotask PSA downtime, November 2026');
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
    expect(rmm).toMatchObject({ downtimeSeconds: 7200, subject: 'SLA credit request — Datto RMM downtime, November 2026' });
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

  test('Mark as submitted keeps the portal\'s case number', async () => {
    const q: Array<{ sql: string; params: unknown[] }> = [];
    const db = { query: jest.fn(async (sql: string, params: unknown[] = []) => { q.push({ sql, params }); return { rows: [{ id: 3, month: '2026-11-01', platform: 'Datto RMM', status: 'sent', sent_ref: params[3] }], rowCount: 1 }; }) };
    const row = await new SlaStore(db as never, 't').markSent(3, 'admin', '  CS-12345 ');
    expect(q[0]!.sql).toMatch(/SET status = 'sent', sent_at = now\(\), sent_by = \$3, sent_ref = \$4[\s\S]*status = 'draft'/);
    expect(q[0]!.params).toEqual(['t', 3, 'admin', 'CS-12345']);
    expect(row.sentRef).toBe('CS-12345');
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
