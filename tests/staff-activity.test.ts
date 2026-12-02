// Staff activity: who counts as staff, the per-day report (actions + Microsoft sign-ins, idle business days), the
// CSV export, the Graph sign-in mapping and fetch, and the source / Entra settings.

import { datesBack, peopleFrom, staffCsvRows, staffReportFromRows, type ActionRow, type SignInDayRow } from '../src/staff/activity';
import { fetchSignIns, loadStaffConfig, saveStaffConfig, signInFromGraph, StaffInputError, staffConfigView, usesEntra } from '../src/staff/signins';
import { _clearGraphTokens } from '../src/sla/graph-mail';

const S = { tz: 'America/New_York', days: [1, 2, 3, 4, 5], start: 7, end: 19, businessRate: 1000 };
const NOW = Date.parse('2026-11-27T20:00:00Z'); // Friday afternoon in New York
const resources = [
  { id: 4, firstName: 'Autotask', lastName: 'Administrator', licenseType: 1, isActive: true },
  { id: 9, firstName: 'Some', lastName: 'Integration', licenseType: 7, isActive: true },
  { id: 20, firstName: 'Alex', lastName: 'Tech', email: 'alex@example.com', userName: 'atech', licenseType: 1, isActive: true },
  { id: 21, firstName: 'Sam', lastName: 'Quiet', email: 'sam@example.com', email2: 'Sam.Q@Example.com', licenseType: 1, isActive: true },
  { id: 22, firstName: 'Gone', lastName: 'Person', email: 'gone@example.com', licenseType: 1, isActive: false },
  { id: 23, firstName: 'Marked', lastName: 'Bot', email: 'bot@example.com', licenseType: 1, isActive: true },
];

describe('who counts as staff', () => {
  test('active, not API users, not the system account, not marked as automation; lowercased keys', () => {
    const p = peopleFrom(resources, new Set([23]));
    expect(p.map((x) => x.id)).toEqual([20, 21]);
    expect(p[1]!.keys).toEqual(['sam@example.com', 'sam.q@example.com']);
  });

  test('dates back: local days, business flag', () => {
    const d = datesBack(7, NOW, S);
    expect(d).toHaveLength(7);
    expect(d[d.length - 1]).toEqual({ date: '2026-11-27', business: true });
    expect(d.find((x) => x.date === '2026-11-22')).toEqual({ date: '2026-11-22', business: false }); // Sunday
  });
});

describe('report', () => {
  const people = peopleFrom(resources, new Set([23]));
  const actions: ActionRow[] = [
    { who: '20', day: '2026-11-27', kind: 'time entry', n: 4, first: '2026-11-27T13:05:00Z', last: '2026-11-27T19:40:00Z' },
    { who: '20', day: '2026-11-27', kind: 'ticket change', n: 9, first: '2026-11-27T12:58:00Z', last: '2026-11-27T19:10:00Z' },
    { who: '20', day: '2026-11-26', kind: 'ticket note', n: 2, first: '2026-11-26T14:00:00Z', last: '2026-11-26T15:00:00Z' },
  ];
  const signIns: SignInDayRow[] = [
    { upn: 'sam.q@example.com', day: '2026-11-25', ok: 1, failed: 0, first: '2026-11-25T13:30:00Z', last: '2026-11-25T13:30:00Z' },
    { upn: 'atech@corp.example', day: '2026-11-27', ok: 2, failed: 1, first: '2026-11-27T12:50:00Z', last: '2026-11-27T17:00:00Z' }, // matched by username
    { upn: 'contractor@other.example', day: '2026-11-27', ok: 3, failed: 0, first: null, last: null },
  ];

  test('activity only: idle = business day with no action; the least active first', () => {
    const r = staffReportFromRows(people, actions, [], { days: 7, now: NOW, schedule: S, source: 'activity', usesSignIns: false });
    expect(r.businessDates).toEqual(['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27']);
    expect(r.people.map((p) => [p.resourceId, p.activeDays, p.idleDays])).toEqual([[21, 0, 5], [20, 2, 3]]);
    const alex = r.people[1]!;
    expect(alex.idleDates).toEqual(['2026-11-23', '2026-11-24', '2026-11-25']);
    const fri = alex.days.find((d) => d.date === '2026-11-27')!;
    expect(fri).toMatchObject({ actions: 13, byKind: { 'time entry': 4, 'ticket change': 9 }, firstAction: '2026-11-27T12:58:00.000Z', lastAction: '2026-11-27T19:40:00.000Z' });
    expect(r.note).not.toMatch(/sign-outs/);
  });

  test('with sign-ins: a sign-in day is not idle; signed in but no action is counted; unmatched sign-ins listed', () => {
    const r = staffReportFromRows(people, actions, signIns, { days: 7, now: NOW, schedule: S, source: 'both', usesSignIns: true });
    const sam = r.people.find((p) => p.resourceId === 21)!;
    expect(sam).toMatchObject({ signedInDays: 1, activeDays: 0, idleDays: 4, signedInNoActionDays: 1, lastSignIn: '2026-11-25T13:30:00.000Z' });
    const alex = r.people.find((p) => p.resourceId === 20)!;
    expect(alex.days.find((d) => d.date === '2026-11-27')).toMatchObject({ signIns: 2, failedSignIns: 1, firstSignIn: '2026-11-27T12:50:00.000Z' });
    expect(r.unmatchedSignIns).toEqual([{ upn: 'contractor@other.example', signIns: 3 }]);
    expect(r.note).toMatch(/not sign-outs/);
  });

  test('CSV: one row per person and day, local times, sign-in columns only when used', () => {
    const r = staffReportFromRows(people, actions, signIns, { days: 7, now: NOW, schedule: S, source: 'both', usesSignIns: true });
    const rows = staffCsvRows(r);
    expect(rows).toHaveLength(14);
    expect(rows.find((x) => x.person === 'Alex Tech' && x.date === '2026-11-27')).toMatchObject({ actions: 13, timeEntries: 4, ticketChanges: 9, firstAction: '07:58', lastAction: '14:40', signIns: 2, firstSignIn: '07:50' });
    const plain = staffCsvRows(staffReportFromRows(people, actions, [], { days: 7, now: NOW, schedule: S, source: 'activity', usesSignIns: false }));
    expect('signIns' in plain[0]!).toBe(false);
  });
});

describe('Microsoft sign-ins', () => {
  test('a Graph record → a row (success, failure, device, location)', () => {
    expect(signInFromGraph({
      id: 'a1', createdDateTime: '2026-11-27T12:50:00Z', userPrincipalName: 'Alex@Example.com', userDisplayName: 'Alex Tech', appDisplayName: 'Autotask',
      ipAddress: '203.0.113.5', clientAppUsed: 'Browser', deviceDetail: { operatingSystem: 'Windows10', browser: 'Edge 131' }, location: { city: 'Boston', state: 'MA', countryOrRegion: 'US' }, status: { errorCode: 0 },
    })).toEqual({ id: 'a1', at: '2026-11-27T12:50:00.000Z', upn: 'alex@example.com', displayName: 'Alex Tech', app: 'Autotask', ip: '203.0.113.5', client: 'Browser', device: 'Windows10 · Edge 131', location: 'Boston, MA, US', success: true, failureReason: null });
    expect(signInFromGraph({ id: 'a2', createdDateTime: '2026-11-27T12:49:00Z', userPrincipalName: 'x@example.com', status: { errorCode: 50126, failureReason: 'Invalid username or password' } }))
      .toMatchObject({ success: false, failureReason: 'Invalid username or password' });
    expect(signInFromGraph({ id: 'a3' })).toBeNull();
  });

  test('fetch: token, filtered by time and app name, follows nextLink; a missing P1 licence is named', async () => {
    _clearGraphTokens();
    const urls: string[] = [];
    const page = (value: unknown[], next?: string) => ({ ok: true, status: 200, text: async () => JSON.stringify({ value, ...(next ? { '@odata.nextLink': next } : {}) }) });
    const f = jest.fn(async (url: string) => {
      urls.push(url);
      if (url.includes('/oauth2/')) return { ok: true, status: 200, text: async () => JSON.stringify({ access_token: 't', expires_in: 3600 }) };
      if (url.includes('page2')) return page([{ id: 'b', createdDateTime: '2026-11-27T13:00:00Z', userPrincipalName: 'b@example.com', status: { errorCode: 0 } }]);
      return page([{ id: 'a', createdDateTime: '2026-11-27T12:00:00Z', userPrincipalName: 'a@example.com', status: { errorCode: 0 } }], 'https://graph.microsoft.com/v1.0/auditLogs/signIns?page2');
    });
    const e = { tenantId: '11111111-1111-1111-1111-111111111111', clientId: '22222222-2222-2222-2222-222222222222', clientSecret: 's', appFilter: "Autotask" };
    const rows = await fetchSignIns(e, '2026-11-27T00:00:00.000Z', f as never, NOW);
    expect(rows.map((x) => x.id)).toEqual(['a', 'b']);
    expect(decodeURIComponent(urls[1]!)).toContain("$filter=createdDateTime ge 2026-11-27T00:00:00.000Z and startswith(appDisplayName,'Autotask')");
    _clearGraphTokens();
    const denied = jest.fn(async (url: string) => (url.includes('/oauth2/')
      ? { ok: true, status: 200, text: async () => JSON.stringify({ access_token: 't', expires_in: 3600 }) }
      : { ok: false, status: 403, text: async () => JSON.stringify({ error: { code: 'Authentication_RequestFromNonPremiumTenantOrB2CTenant', message: 'Neither tenant is B2C or tenant doesn\'t have premium license' } }) }));
    await expect(fetchSignIns(e, '2026-11-27T00:00:00.000Z', denied as never, NOW)).rejects.toThrow(/Entra ID P1/);
  });
});

describe('settings', () => {
  const env = { MCP_SECRET_KEY: Buffer.alloc(32, 7).toString('base64') } as NodeJS.ProcessEnv;
  const memDb = () => {
    let value: unknown = null;
    return { query: jest.fn(async (sql: string, p: unknown[] = []): Promise<any> => {
      if (/^SELECT/.test(sql.trim())) return { rows: value ? [{ value }] : [], rowCount: value ? 1 : 0 };
      value = JSON.parse(String(p[1])); return { rows: [], rowCount: 1 };
    }) };
  };
  const app = { tenantId: '11111111-1111-1111-1111-111111111111', clientId: '22222222-2222-2222-2222-222222222222', clientSecret: 'top-secret' };

  test('activity by default; sign-ins only with a complete Entra app; secret stored encrypted and kept when left empty', async () => {
    const db = memDb();
    expect((await loadStaffConfig(db)).source).toBe('activity');
    await expect(saveStaffConfig(db, { source: 'both' }, 'admin', env)).rejects.toThrow(StaffInputError);
    await expect(saveStaffConfig(db, { entra: { ...app, tenantId: 'nope' } }, 'admin', env)).rejects.toThrow(/Tenant ID/);
    const c = await saveStaffConfig(db, { entra: app, source: 'both' }, 'admin', env);
    expect(c.entra!.secretEnc).not.toContain('top-secret');
    expect(usesEntra(c)).toBe(true);
    expect(staffConfigView(c)).toEqual({ source: 'both', entra: { tenantId: app.tenantId, clientId: app.clientId, appFilter: 'Autotask', hasSecret: true } });
    const kept = await saveStaffConfig(db, { entra: { ...app, clientSecret: '', appFilter: 'Autotask PSA' } }, 'admin', env);
    expect(kept.entra!.secretEnc).toBe(c.entra!.secretEnc);
    const off = await saveStaffConfig(db, { entra: null }, 'admin', env);
    expect(off).toEqual({ source: 'activity', entra: null });
  });
});
