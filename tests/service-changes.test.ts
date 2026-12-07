// Service changes: the release-calendar parser, the notice / action checks, reminders, files, and the store's
// release intake (baseline first, then new entries).

import { decodeHtml, fetchReleaseCalendar, parseReleaseCalendar, productsOf } from '../src/service-changes/release-calendar';
import {
  actionFromInput, changeFromInput, ChangeStore, dueReminders, notifyNewReleases, pollReleases, reminderTick, sniffFile, type ServiceChange,
} from '../src/service-changes/store';
import * as notifier from '../src/services/notifier';

const NOW = Date.parse('2026-12-07T15:00:00Z');

// A cut-down calendar in the page's markup (made up, not copied).
const li = (date: string, slug: string, name: string, version: string, href: string) =>
  `<li class="urc-release" id="urc-${date}-${slug}" data-product="${slug}" data-search="${slug}"><a href="${href}" target="_blank"><span class="urc-name">${name}</span>${version ? ` <span class="urc-ver">${version}</span>` : ''}<span class="urc-sr"> release notes, December 1, 2026 (opens in a new tab)</span></a>
  </li>`;
const CAL = `<html><body><h3>Monday, December 1</h3><ul class="urc-releases">
  ${li('2026-12-01', 'itglue', 'IT&#160;Glue', 'v1.118.140', 'https://help.example.com/itg/V1.118.140.html')}
  ${li('2026-11-24', 'kqm', 'Kaseya Quote Manager', '26.20', '/kqm/26.20.htm')}
  ${li('2026-11-20', 'saasalerts', 'SaaS Alerts', '', 'https://help.example.com/sa.htm')}
  <li class='urc-release' data-product='autotask' id='urc-2026-10-22-autotask'><a href='#'><span class='urc-name'>Autotask</span></a></li>
</ul></body></html>`;

describe('release calendar', () => {
  test('parses id, product, name, absolute link and date; strips the screen-reader suffix', () => {
    const e = parseReleaseCalendar(CAL, 'https://help.example.com/cal.htm');
    expect(e).toHaveLength(4);
    expect(e[0]).toEqual({ id: 'urc-2026-12-01-itglue', product: 'itglue', productName: 'IT Glue', name: 'IT Glue v1.118.140', url: 'https://help.example.com/itg/V1.118.140.html', date: '2026-12-01' });
    expect(e[1]!.url).toBe('https://help.example.com/kqm/26.20.htm'); // relative → absolute
    expect(e[3]).toMatchObject({ id: 'urc-2026-10-22-autotask', product: 'autotask', url: null, name: 'Autotask' }); // single quotes, '#' link
    expect(productsOf(e).map((p) => p.slug)).toEqual(['autotask', 'itglue', 'kqm', 'saasalerts']);
    expect(decodeHtml('a&amp;b&#160;c &lt;d&gt;')).toBe('a&b c <d>');
  });

  test('an empty or changed page is an error, never "nothing new"', async () => {
    const page = (status: number, html: string) => jest.fn(async () => ({ ok: status < 300, status, text: async () => html }));
    await expect(fetchReleaseCalendar('https://x.example/cal', page(200, '<html>moved</html>') as never)).rejects.toThrow(/layout may have changed/);
    await expect(fetchReleaseCalendar('https://x.example/cal', page(503, '') as never)).rejects.toThrow(/HTTP 503/);
    expect(await fetchReleaseCalendar('https://x.example/cal', page(200, CAL) as never)).toHaveLength(4);
  });
});

describe('logging a change', () => {
  test('product and title needed; notice date defaults to today and can\'t be in the future; effective date after the notice', () => {
    const x = changeFromInput({ product: ' IT Glue ', title: 'Retention policy update', noticeDate: '2026-11-04', effectiveDate: '2026-12-04', source: 'in_app' }, null, NOW);
    expect(x).toMatchObject({ product: 'IT Glue', noticeDate: '2026-11-04', effectiveDate: '2026-12-04', source: 'in_app', link: null });
    expect(changeFromInput({ product: 'a', title: 'b' }, null, NOW)).toMatchObject({ noticeDate: '2026-12-07', effectiveDate: null, source: 'other' });
    expect(() => changeFromInput({ title: 'b' }, null, NOW)).toThrow(/product/);
    expect(() => changeFromInput({ product: 'a' }, null, NOW)).toThrow(/title/);
    expect(() => changeFromInput({ product: 'a', title: 'b', noticeDate: '2026-12-09' }, null, NOW)).toThrow(/future/);
    expect(() => changeFromInput({ product: 'a', title: 'b', noticeDate: '2026-11-04', effectiveDate: '2026-11-01' }, null, NOW)).toThrow(/before the notice/);
    expect(() => changeFromInput({ product: 'a', title: 'b', source: 'fax' }, null, NOW)).toThrow(/Source/);
    expect(() => changeFromInput({ product: 'a', title: 'b', link: 'javascript:alert(1)' }, null, NOW)).toThrow(/http/);
    // An edit keeps what it isn't given.
    const prev = { product: 'IT Glue', title: 'T', noticeDate: '2026-11-04', effectiveDate: '2026-12-04', summary: 's', impact: 'i', source: 'in_app', link: null } as unknown as ServiceChange;
    expect(changeFromInput({ impact: 'API writes keep no revisions' }, prev, NOW)).toMatchObject({ title: 'T', effectiveDate: '2026-12-04', impact: 'API writes keep no revisions' });
  });

  test('actions: submitted needs the case number; outcomes go with an objection or a submission; credited carries the amount', () => {
    expect(actionFromInput({ status: 'submitted', caseRef: ' CS-77 ' }, NOW)).toMatchObject({ status: 'submitted', caseRef: 'CS-77', submittedOn: '2026-12-07', outcome: null });
    expect(() => actionFromInput({ status: 'submitted' }, NOW)).toThrow(/case number/);
    expect(actionFromInput({ status: 'acknowledged', caseRef: 'x', note: 'no impact' }, NOW)).toMatchObject({ caseRef: null, submittedOn: null, note: 'no impact' });
    expect(actionFromInput({ status: 'objected' }, NOW)).toMatchObject({ status: 'objected', caseRef: null, submittedOn: '2026-12-07' });
    expect(actionFromInput({ status: 'submitted', caseRef: 'x', outcome: 'credited', creditAmount: '$1,200.5' }, NOW)).toMatchObject({ outcome: 'credited', creditAmount: 1200.5 });
    expect(() => actionFromInput({ status: 'acknowledged', outcome: 'reversed' }, NOW)).toThrow(/objection or a submission/);
    expect(() => actionFromInput({ status: 'submitted', caseRef: 'x', outcome: 'kept', creditAmount: 5 }, NOW)).toThrow(/credited/);
    expect(() => actionFromInput({ status: 'done' }, NOW)).toThrow(/Status/);
    expect(() => actionFromInput({ status: 'submitted', caseRef: 'x', submittedOn: '2026-12-20' }, NOW)).toThrow(/future/);
  });

  test('reminders: 7 days, 1 day, on the day — the most urgent first, never one already sent', () => {
    expect(dueReminders('2026-12-20', [], '2026-12-07')).toEqual([]);
    expect(dueReminders('2026-12-14', [], '2026-12-07')).toEqual(['7d']);
    expect(dueReminders('2026-12-08', ['7d'], '2026-12-07')).toEqual(['1d']);
    expect(dueReminders('2026-12-07', ['7d', '1d'], '2026-12-07')).toEqual(['due']);
    expect(dueReminders('2026-12-04', [], '2026-12-07')).toEqual(['due', '1d', '7d']);
    expect(dueReminders(null, [], '2026-12-07')).toEqual([]);
  });

  test('files: the bytes decide the type (a renamed file is refused)', () => {
    expect(sniffFile(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe('image/png');
    expect(sniffFile(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffFile(Buffer.from('%PDF-1.7'))).toBe('application/pdf');
    expect(sniffFile(Buffer.from('<svg onload=alert(1)>'))).toBeNull();
    expect(sniffFile(Buffer.from('<html>'))).toBeNull();
  });
});

// A db holding the change rows, the release rows and the settings, answering the store's queries.
const fakeDb = () => {
  const st: { settings: any; changes: any[]; releases: any[]; files: any[] } = { settings: null, changes: [], releases: [], files: [] };
  let nextId = 1;
  const db = { query: jest.fn(async (sql: string, p: any[] = []) => {
    const ok = (rows: any[]) => ({ rows, rowCount: rows.length });
    if (/^SELECT value FROM admin_setting/.test(sql)) return ok(st.settings ? [{ value: st.settings }] : []);
    if (/^INSERT INTO admin_setting/.test(sql)) { st.settings = JSON.parse(p[1]); return ok([]); }
    if (/^INSERT INTO kaseya_release/.test(sql)) {
      if (st.releases.some((r) => r.id === p[1])) return ok([]);
      const r = { tenant: p[0], id: p[1], product: p[2], product_name: p[3], name: p[4], url: p[5], release_date: p[6], state: p[7], first_seen_at: new Date().toISOString() };
      st.releases.push(r);
      return ok([r]);
    }
    if (/^INSERT INTO service_change \(/.test(sql)) {
      const c = { id: nextId++, tenant: p[0], product: p[1], title: p[2], notice_date: p[3], effective_date: p[4], summary: p[5], impact: p[6], source: p[7], link: p[8], status: 'open', reminders_sent: p[9], created_by: p[10], created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
      st.changes.push(c);
      return ok([c]);
    }
    if (/^SELECT \* FROM service_change WHERE tenant = \$1\s+ORDER BY/.test(sql)) return ok(st.changes);
    if (/^SELECT \* FROM service_change WHERE tenant = \$1 AND id = \$2/.test(sql)) return ok(st.changes.filter((c) => c.id === p[1]));
    if (/FROM service_change_file WHERE change_id = ANY/.test(sql)) return ok([]);
    if (/^SELECT \* FROM kaseya_release WHERE tenant = \$1 AND id = \$2/.test(sql)) return ok(st.releases.filter((r) => r.id === p[1]));
    if (/^UPDATE kaseya_release SET state = 'logged'/.test(sql)) { const r = st.releases.find((x) => x.id === p[1]); Object.assign(r, { state: 'logged', change_id: p[2] }); return ok([r]); }
    if (/^UPDATE service_change SET reminders_sent/.test(sql)) { const c = st.changes.find((x) => x.id === p[1]); c.reminders_sent = [...new Set([...c.reminders_sent, ...p[2]])]; return ok([c]); }
    throw new Error(`unexpected query: ${sql.slice(0, 60)}`);
  }) };
  return { db, st };
};

describe('store', () => {
  test('release intake: a newly watched product\'s entries are the baseline (no alert); later entries are new', async () => {
    const { db, st } = fakeDb();
    st.settings = { products: ['itglue', 'kqm'] };
    const store = new ChangeStore(db as never, 't');
    const entries = parseReleaseCalendar(CAL, 'https://help.example.com/cal.htm');
    expect(await store.storeReleases(entries.slice(1))).toEqual([]); // first read: kqm is the baseline (itglue not listed yet)
    expect(st.releases.map((r) => [r.id, r.state])).toEqual([['urc-2026-11-24-kqm', 'baseline']]); // saasalerts / autotask not watched
    expect(st.settings.baselined).toEqual(['kqm']);
    const fresh = await store.storeReleases(entries); // itglue appears for the first time → its baseline too
    expect(fresh).toEqual([]);
    const next = [...entries, { id: 'urc-2026-12-05-kqm', product: 'kqm', productName: 'Kaseya Quote Manager', name: 'Kaseya Quote Manager 26.21', url: null, date: '2026-12-05' }];
    const later = await store.storeReleases(next);
    expect(later.map((r) => [r.id, r.state])).toEqual([['urc-2026-12-05-kqm', 'new']]);
    expect(st.settings.productNames).toMatchObject({ itglue: 'IT Glue', kqm: 'Kaseya Quote Manager' });
  });

  test('poll: nothing ticked → the calendar is not read; new entries → one notification', async () => {
    const spy = jest.spyOn(notifier, 'notify').mockImplementation(() => undefined);
    const { db, st } = fakeDb();
    const store = new ChangeStore(db as never, 't');
    const read = jest.fn(async () => parseReleaseCalendar(CAL));
    expect(await pollReleases(store, 'https://x', read)).toEqual([]);
    expect(read).not.toHaveBeenCalled();
    st.settings = { products: ['itglue'], baselined: ['itglue'] };
    expect((await pollReleases(store, 'https://x', read)).map((r) => r.id)).toEqual(['urc-2026-12-01-itglue']);
    expect(spy.mock.calls[0]![0]).toMatchObject({ type: 'service_change.release_notes', title: '1 new Kaseya release note — IT Glue', data: { releases: [{ id: 'urc-2026-12-01-itglue' }] } });
    notifyNewReleases([]);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  test('a release note logged as a change: product, title, date, link and source filled in; marked logged', async () => {
    const { db, st } = fakeDb();
    st.releases.push({ id: 'urc-2026-12-01-itglue', product: 'itglue', product_name: 'IT Glue', name: 'IT Glue v1.118.140', url: 'https://help.example.com/n.html', release_date: '2026-12-01', state: 'new' });
    const c = await new ChangeStore(db as never, 't').logRelease('urc-2026-12-01-itglue', {}, 'admin', NOW);
    expect(c).toMatchObject({ product: 'IT Glue', title: 'IT Glue v1.118.140', noticeDate: '2026-12-01', source: 'release_notes', link: 'https://help.example.com/n.html', status: 'open', createdBy: 'admin' });
    expect(st.releases[0]).toMatchObject({ state: 'logged', change_id: c.id });
  });

  test('the IT Glue retention notice, logged after it took effect: no burst of reminders; one on the day for a later one', async () => {
    const spy = jest.spyOn(notifier, 'notify').mockImplementation(() => undefined);
    const { db } = fakeDb();
    const store = new ChangeStore(db as never, 't');
    const itg = await store.create({ product: 'IT Glue', title: 'Retention policy update', noticeDate: '2026-11-04', effectiveDate: '2026-12-04', source: 'in_app',
      summary: 'Flexible Asset updates made through integrations or the API no longer create revisions.' }, 'admin', NOW);
    expect(itg.remindersSent.sort()).toEqual(['1d', '7d', 'due']); // already in effect when logged
    expect(await reminderTick(store, NOW)).toBe(0);
    // Logged 5 days ahead: the "logged" alert says when; the 7-day reminder is already past, so the next is the 1-day one.
    expect((await new ChangeStore(fakeDb().db as never, 't').create({ product: 'IT Glue', title: 'Soon', effectiveDate: '2026-12-12' }, 'admin', NOW)).remindersSent).toEqual(['7d']);
    const later = await store.create({ product: 'Datto RMM', title: 'Price change', noticeDate: '2026-12-01', effectiveDate: '2026-12-20' }, 'admin', NOW);
    expect(later.remindersSent).toEqual([]);
    expect(await reminderTick(store, NOW)).toBe(0); // 13 days left
    const D13 = Date.parse('2026-12-15T09:00:00Z');
    expect(await reminderTick(store, D13)).toBe(1); // 5 days left → the 7-day reminder
    expect(spy.mock.calls[0]![0]).toMatchObject({ type: 'service_change.due', title: 'Takes effect in 5 days — Datto RMM: Price change', dedupeKey: `service_change.due:${later.id}:7d` });
    expect(await reminderTick(store, D13)).toBe(0); // sent once
    expect(await reminderTick(store, Date.parse('2026-12-19T09:00:00Z'))).toBe(1); // 1 day left
    expect(spy.mock.calls[1]![0]).toMatchObject({ title: 'Takes effect in 1 day — Datto RMM: Price change', severity: 'warning' });
    spy.mockRestore();
  });
});
