// autotask_get_briefing: one call for everything on a record; what needs attention first; a failed read is never "none".
import { briefingMessage, checklistSummary, daysOverdue, getBriefing } from '../src/briefing/briefing';

const NOW = new Date('2026-12-31T15:00:00Z');
type Rows = Record<string, any[]>;
const match = (r: any, f: any) => {
  const v = r[f.field];
  switch (f.op) {
    case 'eq': return f.field === 'isActive' ? Number(v) === Number(f.value) : v === f.value;
    case 'noteq': return v !== f.value; case 'in': return f.value.includes(v);
    case 'gte': return v != null && v >= f.value; case 'lte': return v != null && v <= f.value;
    default: throw new Error(f.op);
  }
};
const make = (db: Rows, broken: string[] = []) => {
  const query = jest.fn(async (e: string, fs: any[], _o?: any) => { if (broken.includes(e)) throw new Error('HTTP 500'); return (db[e] ?? []).filter((r) => fs.every((f) => match(r, f))).map((r) => ({ ...r })); });
  const http = {
    query, get: jest.fn(async (e: string, id: number) => { const r = (db[e] ?? []).find((x) => x.id === id); return r ? { ...r } : null; }),
    queryByIds: jest.fn(async (e: string, _f: string, ids: number[]) => ({ items: (db[e] ?? []).filter((r) => ids.includes(r.id)) })),
  };
  const s = {
    httpClient: async () => http, getTicketWebUrl: (id: number) => `https://x/${id}`, labelPicklistFields: async () => undefined,
    nameRefs: async (l: any[]) => { for (const r of l) { if (r.assignedResourceID) r.assignedTo = 'Sam Tech'; if (r.companyID != null) r.company = 'Acme'; if (r.resourceID) r.resourceName = 'Sam Tech'; } },
    getResourceNames: async (ids: number[]) => new Map(ids.map((i) => [Number(i), 'Sam Tech'])),
    getTicketHistoryEvents: async () => ({ events: [{ date: 'a', field: 'Status', from: 'New', to: 'Open' }, { date: 'b' }] }),
  } as any;
  return { s, http };
};
const ticket = (o: any = {}) => ({ id: 500, ticketNumber: 'T20261201.0001', title: 'Printer', status: 1, companyID: 0, contactID: 70, configurationItemID: 5, assignedResourceID: 9, createDate: '2026-12-01T00:00:00Z', dueDateTime: '2026-12-29T15:00:00Z', lastActivityDate: '2026-12-02T00:00:00Z', ...o });
const DB: Rows = {
  Tickets: [ticket()],
  Contacts: [{ id: 70, firstName: 'Pat', lastName: 'Example', emailAddress: 'pat@example.com', companyID: 0, isActive: 1, primaryContact: true }, { id: 71, firstName: 'Lee', companyID: 0, isActive: 0 }],
  TicketAdditionalContacts: [{ id: 1, ticketID: 500, contactID: 71 }],
  ConfigurationItems: [{ id: 5, referenceTitle: 'PC-5', companyID: 0, isActive: true, warrantyExpirationDate: '2026-01-31T00:00:00Z' }],
  TicketChecklistItems: [{ id: 1, ticketID: 500, itemName: 'Later', position: 2 }, { id: 2, ticketID: 500, itemName: 'Urgent', position: 3, isImportant: true }, { id: 3, ticketID: 500, itemName: 'Did', position: 1, isCompleted: true, completedByResourceID: 9 }],
  TimeEntries: [{ id: 1, ticketID: 500, resourceID: 9, hoursWorked: 1.1, hoursToBill: 1.25, dateWorked: '2026-12-02' }, { id: 2, ticketID: 500, resourceID: 9, hoursWorked: 0.2, hoursToBill: 0.25, isNonBillable: true, dateWorked: '2026-12-03' }],
  TicketNotes: [{ id: 1, ticketID: 500, noteType: 13, title: 'Workflow Rule "x" fired.' }, { id: 2, ticketID: 500, noteType: 1, creatorResourceID: 9, description: 'z'.repeat(900), createDateTime: '2026-12-02' }],
  Companies: [{ id: 0, companyName: 'Acme', isActive: true }],
  Contracts: [
    { id: 1, companyID: 0, status: 1, contractType: 7, contractName: 'Managed', startDate: '2026-01-01T00:00:00Z', endDate: '2026-12-31T00:00:00Z' },
    { id: 2, companyID: 0, status: 1, contractType: 7, contractName: 'Renewal', startDate: '2027-01-01T00:00:00Z', endDate: '2027-12-31T00:00:00Z' },
  ],
  ContractServices: [{ id: 10, contractID: 1, serviceID: 3, unitPrice: 987 }, { id: 11, contractID: 1, serviceID: 3, unitPrice: 987 }],
  ContractServiceUnits: [{ id: 1, contractID: 1, contractServiceID: 10, units: 12, startDate: '2026-12-01', endDate: '2026-12-31T00:00:00' }, { id: 2, contractID: 1, contractServiceID: 10, units: 99, startDate: '2026-11-01', endDate: '2026-11-30' }],
  Services: [{ id: 3, name: 'Workstation' }],
};

test('ticket: attention first, names, hours, people notes only, contracts in force, no prices', async () => {
  const r = await getBriefing(make(DB).s, { ticketNumber: '20261201.0001' }, NOW);
  expect(r.needsAttention).toEqual(['Overdue by 2 days (due 2026-12-29T15:00:00Z)', '2 checklist item(s) open; next: Urgent', "The device's warranty ended 2026-01-31"]);
  expect(r.people).toMatchObject({ contact: { name: 'Pat Example' }, additionalContacts: [{ name: 'Lee', active: false }], limit: 30 });
  expect(r.time).toMatchObject({ hoursWorked: 1.3, hoursToBill: 1.25, count: 2 });
  expect(r.notes).toMatchObject({ count: 1, automaticNotes: 1 });
  expect(r.notes.latest[0].text).toHaveLength(407);
  expect(r.latestChanges).toHaveLength(1);
  expect(r.contractsInForce).toEqual([expect.objectContaining({ name: 'Managed', services: [{ name: 'Workstation', units: 12 }, { name: 'Workstation', units: null }] })]);
  expect(JSON.stringify(r)).not.toContain('987');
  expect(JSON.stringify(await getBriefing(make(DB).s, { ticketID: 500, includePrices: true }, NOW))).toContain('987');
  expect(briefingMessage(r)).toMatch(/^T20261201\.0001 — Printer: 1, Acme, assigned to Sam Tech\. Needs attention: Overdue/);
});

test('one part reads only that part', async () => {
  const { s, http } = make(DB);
  const r = await getBriefing(s, { ticketID: 500, part: 'checklist' }, NOW);
  expect(http.query.mock.calls.map((c) => c[0])).toEqual(['TicketChecklistItems']);
  expect(r.checklist).toMatchObject({ total: 3, done: 1, open: [{ name: 'Urgent' }, { name: 'Later' }], completed: [{ name: 'Did', completedBy: 'Sam Tech' }] });
  expect(r).not.toHaveProperty('time');
  expect(Object.keys(await getBriefing(s, { ticketID: 500, part: 'people_and_devices' }, NOW))).toEqual(['kind', 'needsAttention', 'ticket', 'people', 'devices']);
});

test('a read that failed is named and raises no false flag', async () => {
  const r = await getBriefing(make(DB, ['TicketAdditionalContacts', 'Contracts', 'TimeEntries']).s, { ticketID: 500 }, NOW);
  expect(r).toMatchObject({ people: null, contractsInForce: null, time: null });
  expect(r.notRead.map((n: any) => n.section).sort()).toEqual(['contracts', 'people', 'time']);
  expect(r.needsAttention.join()).not.toMatch(/No contact|no contract/);
  const c = await getBriefing(make(DB, ['ContractServices']).s, { ticketID: 500 }, NOW);
  expect(c.contractsInForce[0].services).toBeNull();
});

test('company 0; no contract, nobody assigned, no owner', async () => {
  const r = await getBriefing(make({ ...DB, Contracts: [], Tickets: [ticket({ assignedResourceID: null })] }).s, { companyID: 0 }, NOW);
  expect(r.needsAttention).toEqual(['1 open ticket(s) past due: T20261201.0001', '1 open ticket(s) with nobody assigned: T20261201.0001', 'No contract in force today, with 1 open ticket(s)', 'No account owner']);
  expect(r.contacts).toMatchObject({ count: 1, list: [{ name: 'Pat Example', primary: true }] });
  expect(r.devices).toMatchObject({ active: 1, inactive: 0 });
});

test('device and contact: open and completed tickets, a recurring fault', async () => {
  const done = (id: number, at: string) => ticket({ id, status: 5, completedDate: at, lastActivityDate: at });
  const db = { ...DB, Tickets: [ticket(), done(501, '2026-12-05T00:00:00Z'), done(502, '2026-12-06T00:00:00Z'), done(503, '2026-01-06T00:00:00Z')] };
  const r = await getBriefing(make(db).s, { configurationItemID: 5 }, NOW);
  expect(r.needsAttention[0]).toBe('3 tickets opened in the last 90 days: look for a recurring fault');
  expect(r).toMatchObject({ device: { name: 'PC-5' }, openTickets: { count: 1 }, completedLast90Days: { count: 2 } });
  expect(await getBriefing(make(db).s, { contactID: 70 }, NOW)).toMatchObject({ contact: { name: 'Pat Example', company: 'Acme' }, openTickets: { count: 1 }, completedLast90Days: { count: 2 } });
});

test('exactly one record; a missing one says so; a completed ticket is never overdue', async () => {
  const { s } = make(DB);
  await expect(getBriefing(s, {})).rejects.toThrow('exactly one');
  await expect(getBriefing(s, { ticketID: 1, companyID: 0 })).rejects.toThrow('exactly one');
  await expect(getBriefing(s, { companyID: 0, part: 'checklist' })).rejects.toThrow('tickets only');
  expect(briefingMessage(await getBriefing(s, { ticketID: 1 }, NOW))).toBe('That ticket was not found.');
  expect(daysOverdue(ticket({ status: 5 }), NOW)).toBeNull();
  expect(checklistSummary([])).toMatchObject({ total: 0, open: [] });
});
