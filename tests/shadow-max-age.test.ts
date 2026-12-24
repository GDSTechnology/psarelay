// Scheduled (full / window refresh) mirrors are trusted for their refresh interval;
// incremental ones keep the global serve limit.
import { maxAgeFor } from '../src/db/shadow-runtime';

test('Resources (full refresh every 60 min) serves for 65 min; Tickets (incremental) keeps the global limit', () => {
  const rt = { maxAgeSeconds: 900 };
  expect(maxAgeFor(rt, 'Resources')).toBe(65 * 60);
  expect(maxAgeFor(rt, 'ContractServices')).toBe(65 * 60);
  expect(maxAgeFor(rt, 'Tickets')).toBe(900);
  expect(maxAgeFor({ maxAgeSeconds: 7200 }, 'Resources')).toBe(7200); // a larger global limit wins
});

test('a mirror whose change stamp is looked up at runtime: full-refresh limit once none was found, global limit otherwise', () => {
  const none = { maxAgeSeconds: 900, sync: { isFullRefresh: () => true } };
  const stamp = { maxAgeSeconds: 900, sync: { isFullRefresh: () => false } };
  const unresolved = { maxAgeSeconds: 900, sync: { isFullRefresh: () => undefined } };
  expect(maxAgeFor(none, 'CompanyLocations')).toBe(1445 * 60);  // re-read whole once a day
  expect(maxAgeFor(none, 'Products')).toBe(1445 * 60);
  expect(maxAgeFor(stamp, 'CompanyLocations')).toBe(900);       // incremental on this tenant
  expect(maxAgeFor(unresolved, 'CompanyLocations')).toBe(900);  // not known yet (just restarted)
  expect(maxAgeFor({ maxAgeSeconds: 900 }, 'CompanyLocations')).toBe(900);
});
