// autotask_get_briefing: everything attached to one ticket, company, contact or device in one answer, with what needs
// attention first. Read-only. Mirrored records cost no Autotask call; checklist, linked people / devices and contract
// units are read live. The idea and several rules come from Kaseya's autotask-briefing skill (Apache-2.0,
// github.com/kaseya/mcp-servers); the code is our own.

import type { AutotaskService } from '../services/autotask.service.js';
import type { QueryFilter } from '../services/autotask-http.js';
import { CONTRACT_TYPE_LABELS } from '../utils/contract-terms.js';
import { dayIn } from '../utils/staff-tools.js';
import { TICKET_LIMITS } from '../utils/ticket-limits.js';
import { partitionTicketNotes } from '../utils/ticket-note-kind.js';
import { defaultTimeZone } from '../utils/timezone.js';

type Row = Record<string, any>;
export type BriefingPart = 'all' | 'checklist' | 'people_and_devices';
export interface BriefingRequest {
  ticketID?: number | undefined; ticketNumber?: string | undefined; companyID?: number | undefined; contactID?: number | undefined; configurationItemID?: number | undefined;
  part?: BriefingPart | undefined; notes?: number | undefined; includePrices?: boolean | undefined;
}

const COMPLETE = 5; // Tickets.status, a system value
const RECURRING = 7; // Contracts.contractType: the only type that holds services
const MAX_ROWS = 500;
const DAY_MS = 86_400_000;

const TICKET_FIELDS = ['id', 'ticketNumber', 'title', 'status', 'priority', 'queueID', 'companyID', 'contactID', 'assignedResourceID', 'createDate', 'dueDateTime', 'completedDate', 'lastActivityDate', 'configurationItemID'];
const day = (v: unknown): string | null => (v ? String(v).slice(0, 10) : null);
const on = (v: unknown): boolean => v === true || Number(v) === 1;
const cut = (v: unknown, max = 400): string | null => { const t = String(v ?? '').trim(); return !t ? null : t.length > max ? `${t.slice(0, max)}… (cut)` : t; };
const round = (n: number) => Math.round(n * 100) / 100;
const person = (c: Row | undefined) => (c ? [c.firstName, c.lastName].filter(Boolean).join(' ') || null : null);
const newest = (field: string) => (a: Row, b: Row) => String(b[field] ?? '').localeCompare(String(a[field] ?? ''));

/** Whole days past due, or null. A completed ticket is never overdue. */
export function daysOverdue(t: Row, now: Date): number | null {
  const due = t.dueDateTime ? Date.parse(t.dueDateTime) : NaN;
  return Number(t.status) === COMPLETE || !Number.isFinite(due) || due >= now.getTime() ? null : Math.floor((now.getTime() - due) / DAY_MS);
}
const overdueText = (n: number) => (n < 1 ? 'less than a day' : `${n} day${n === 1 ? '' : 's'}`);

/** In list order: open important, open, then what is done. */
export function checklistSummary(items: Row[]): Row {
  const sorted = [...items].sort((a, b) => Number(a.position ?? 0) - Number(b.position ?? 0) || Number(a.id) - Number(b.id));
  const show = (i: Row) => ({ id: i.id, position: i.position ?? null, name: i.itemName, ...(on(i.isImportant) ? { important: true } : {}) });
  const open = sorted.filter((i) => !on(i.isCompleted));
  return {
    total: items.length, done: items.length - open.length, limit: TICKET_LIMITS.checklistItems,
    open: [...open.filter((i) => on(i.isImportant)), ...open.filter((i) => !on(i.isImportant))].map(show),
    completed: sorted.filter((i) => on(i.isCompleted)).map((i) => ({ ...show(i), completedOn: i.completedDateTime ?? null, completedBy: i.resourceName ?? null })),
  };
}

export async function getBriefing(s: AutotaskService, o: BriefingRequest, now = new Date()): Promise<Row> {
  const http = await s.httpClient();
  const anchors = [o.ticketID ?? o.ticketNumber, o.companyID, o.contactID, o.configurationItemID].filter((v) => v != null && v !== '');
  if (anchors.length !== 1) throw new Error('Give exactly one of ticketID / ticketNumber, companyID, contactID or configurationItemID.');
  const today = dayIn(now, defaultTimeZone());
  const part = o.part ?? 'all';
  if (part !== 'all' && o.ticketID == null && !o.ticketNumber) throw new Error('part is for tickets only.');

  // A section that can't be read is null and named here, so it never looks like "there is none".
  const notRead: Array<{ section: string; error: string }> = [];
  const section = async <T>(name: string, fn: () => Promise<T>): Promise<T | null> => {
    try { return await fn(); } catch (e) { notRead.push({ section: name, error: e instanceof Error ? e.message : String(e) }); return null; }
  };
  const partial: string[] = [];
  const rows = async (name: string, entity: string, filter: QueryFilter[], includeFields?: string[]): Promise<Row[]> => {
    const r = await http.query<Row>(entity, filter, { maxRecords: MAX_ROWS, ...(includeFields ? { includeFields } : {}) });
    if (r.length >= MAX_ROWS) partial.push(`${name}: only the first ${MAX_ROWS} were read`);
    return r;
  };
  const by = async (entity: string, ids: unknown[], fields: string[]): Promise<Map<number, Row>> => {
    const list = [...new Set(ids.filter((x) => x != null).map(Number))];
    const found = list.length ? (await http.queryByIds<Row>(entity, 'id', list, { includeFields: ['id', ...fields] })).items : [];
    return new Map(found.map((r) => [Number(r.id), r]));
  };
  const dress = async (entity: string, list: Row[], picklists: string[]) => {
    try { await s.nameRefs(list); } catch { /* ids stay */ }
    try { await s.labelPicklistFields(entity, list, picklists); } catch { /* values stay */ }
  };
  const url = (id: unknown) => { try { return s.getTicketWebUrl(Number(id)); } catch { return null; } };
  const ticketLine = (t: Row) => {
    const late = daysOverdue(t, now);
    return {
      id: t.id, ticketNumber: t.ticketNumber, title: t.title, company: t.company ?? null, status: t.statusLabel ?? t.status, priority: t.priorityLabel ?? t.priority ?? null, assignedTo: t.assignedTo ?? null,
      created: t.createDate ?? null, due: t.dueDateTime ?? null, lastActivity: t.lastActivityDate ?? null, ...(t.completedDate ? { completed: t.completedDate } : {}), ...(late != null ? { daysOverdue: late } : {}), url: url(t.id),
    };
  };
  const tickets = async (name: string, filter: QueryFilter[]) => {
    const list = await rows(name, 'Tickets', filter, TICKET_FIELDS);
    return list.sort(newest('lastActivityDate'));
  };
  const show = async (list: Row[]) => { await dress('Tickets', list, ['status', 'priority']); return list.map(ticketLine); };
  const ticketFlags = (open: Row[]): string[] => {
    const late = open.filter((t) => daysOverdue(t, now) != null), nobody = open.filter((t) => t.assignedResourceID == null);
    const names = (l: Row[]) => `${l.slice(0, 5).map((t) => t.ticketNumber).join(', ')}${l.length > 5 ? ` and ${l.length - 5} more` : ''}`;
    return [...(late.length ? [`${late.length} open ticket(s) past due: ${names(late)}`] : []), ...(nobody.length ? [`${nobody.length} open ticket(s) with nobody assigned: ${names(nobody)}`] : [])];
  };

  /** Contracts in force today, with what each Recurring Service contract covers this period. */
  const contracts = async (companyID: number): Promise<Row[]> => {
    const all = await rows('contracts', 'Contracts', [{ op: 'eq', field: 'companyID', value: companyID }, { op: 'eq', field: 'status', value: 1 }]);
    const current = all.filter((c) => (day(c.startDate) ?? '') <= today && (!c.endDate || day(c.endDate)! >= today));
    const ids = current.filter((c) => Number(c.contractType) === RECURRING).map((c) => Number(c.id));
    const lines = new Map<number, Row[]>();
    if (ids.length) {
      const ofContract: QueryFilter = { op: 'in', field: 'contractID', value: ids };
      const inPeriod: QueryFilter[] = [ofContract, { op: 'lte', field: 'startDate', value: today }, { op: 'gte', field: 'endDate', value: today }];
      const read = async (kind: string, lineEntity: string, unitEntity: string, unitKey: string, nameEntity: string, nameKey: string) => {
        const [found, units] = await Promise.all([rows(kind, lineEntity, [ofContract]), rows(`${kind} units`, unitEntity, inPeriod)]);
        const names = await by(nameEntity, found.map((l) => l[nameKey]), ['name']);
        for (const l of found) {
          const u = units.filter((x) => Number(x[unitKey]) === Number(l.id)); // by line, not by service: one contract can hold a service twice
          const list = lines.get(Number(l.contractID)) ?? []; lines.set(Number(l.contractID), list);
          list.push({ name: names.get(Number(l[nameKey]))?.name ?? `${kind} ${l[nameKey]}`, units: u.length ? u.reduce((n, x) => n + Number(x.units ?? 0), 0) : null, ...(o.includePrices ? { unitPrice: l.unitPrice ?? null } : {}) });
        }
      };
      await Promise.all([
        section('contract services', () => read('service', 'ContractServices', 'ContractServiceUnits', 'contractServiceID', 'Services', 'serviceID')),
        section('contract bundles', () => read('bundle', 'ContractServiceBundles', 'ContractServiceBundleUnits', 'contractServiceBundleID', 'ServiceBundles', 'serviceBundleID')),
      ]);
    }
    return current.map((c) => ({
      id: c.id, name: c.contractName, type: CONTRACT_TYPE_LABELS[Number(c.contractType)] ?? c.contractType, start: day(c.startDate), end: day(c.endDate),
      ...(Number(c.contractType) === RECURRING ? { services: lines.get(Number(c.id)) ?? (notRead.some((n) => n.section.startsWith('contract ')) ? null : []) } : {}),
    }));
  };
  const done = (kind: string, needsAttention: string[], body: Row): Row => ({ kind, needsAttention, ...body, ...(partial.length ? { partial } : {}), ...(notRead.length ? { notRead } : {}) });
  const missing = (kind: string) => ({ kind, status: 'not_found' });

  // ── Ticket ────────────────────────────────────────────────────────────────
  if (o.ticketID != null || o.ticketNumber) {
    const t = o.ticketID != null ? await http.get<Row>('Tickets', Number(o.ticketID))
      : (await http.query<Row>('Tickets', [{ op: 'eq', field: 'ticketNumber', value: String(o.ticketNumber).trim().toUpperCase().replace(/^(?=\d)/, 'T') }], { maxRecords: 2 }))[0] ?? null;
    if (!t) return missing('ticket');
    const id = Number(t.id);
    const ofTicket: QueryFilter[] = [{ op: 'eq', field: 'ticketID', value: id }];
    const open = Number(t.status) !== COMPLETE;

    const readChecklist = async () => {
      const items = await http.query<Row>('TicketChecklistItems', ofTicket, { maxRecords: 100, noCache: true });
      const who = await s.getResourceNames(items.map((i) => i.completedByResourceID).filter((x) => x != null)).catch(() => new Map<number, string>());
      for (const i of items) if (i.completedByResourceID != null) i.resourceName = who.get(Number(i.completedByResourceID));
      return checklistSummary(items);
    };
    const readPeople = async () => {
      const links = await http.query<Row>('TicketAdditionalContacts', ofTicket, { maxRecords: 100, noCache: true });
      const people = await by('Contacts', [t.contactID, ...links.map((l) => l.contactID)], ['firstName', 'lastName', 'emailAddress', 'phone', 'mobilePhone', 'isActive']);
      const line = (cid: unknown) => { const c = people.get(Number(cid)); return { contactID: Number(cid), name: person(c), email: c?.emailAddress || null, phone: c?.phone || c?.mobilePhone || null, active: c ? on(c.isActive) : null }; };
      return { contact: t.contactID != null ? line(t.contactID) : null, additionalContacts: links.map((l) => line(l.contactID)), limit: TICKET_LIMITS.additionalContacts };
    };
    const readDevices = async () => {
      const links = await http.query<Row>('TicketAdditionalConfigurationItems', ofTicket, { maxRecords: 200, noCache: true });
      const cis = await by('ConfigurationItems', [t.configurationItemID, ...links.map((l) => l.configurationItemID)], ['referenceTitle', 'serialNumber', 'location', 'warrantyExpirationDate', 'isActive']);
      const line = (cid: unknown) => { const c = cis.get(Number(cid)); return { configurationItemID: Number(cid), name: c?.referenceTitle ?? null, serialNumber: c?.serialNumber || null, location: c?.location || null, warrantyExpires: day(c?.warrantyExpirationDate), active: c ? on(c.isActive) : null }; };
      return { device: t.configurationItemID != null ? line(t.configurationItemID) : null, additionalDevices: links.map((l) => ({ ...line(l.configurationItemID), associationID: l.id })), limit: TICKET_LIMITS.additionalDevices };
    };

    const all = part === 'all';
    const maxNotes = Math.min(Math.max(Number(o.notes ?? 10), 1), 50);
    const [, checklist, people, devices, time, notes, covered, history] = await Promise.all([
      dress('Tickets', [t], ['status', 'priority', 'queueID', 'issueType', 'subIssueType', 'ticketType']),
      all || part === 'checklist' ? section('checklist', readChecklist) : undefined,
      all || part === 'people_and_devices' ? section('people', readPeople) : undefined,
      all || part === 'people_and_devices' ? section('devices', readDevices) : undefined,
      all ? section('time', async () => {
        const e = await rows('time', 'TimeEntries', ofTicket);
        await dress('TimeEntries', e, []);
        e.sort(newest('dateWorked'));
        return {
          hoursWorked: round(e.reduce((n, x) => n + Number(x.hoursWorked ?? 0), 0)), hoursToBill: round(e.reduce((n, x) => n + (x.isNonBillable ? 0 : Number(x.hoursToBill ?? 0)), 0)), count: e.length,
          entries: e.slice(0, 15).map((x) => ({ date: day(x.dateWorked), who: x.resourceName ?? null, hours: x.hoursWorked, ...(x.isNonBillable ? { nonBillable: true } : {}), summary: cut(x.summaryNotes) })),
        };
      }) : undefined,
      all ? section('notes', async () => {
        const n = await rows('notes', 'TicketNotes', ofTicket);
        const { human, systemHidden } = partitionTicketNotes(n);
        const people2 = await s.getResourceNames(human.map((x) => x.creatorResourceID).filter((x) => x != null)).catch(() => new Map<number, string>());
        human.sort(newest('createDateTime'));
        return { count: human.length, automaticNotes: systemHidden, latest: human.slice(0, maxNotes).map((x) => ({ at: x.createDateTime, by: people2.get(Number(x.creatorResourceID)) ?? (x.createdByContactID != null ? 'a contact' : null), title: x.title ?? null, text: cut(x.description) })) };
      }) : undefined,
      all && t.companyID != null ? section('contracts', () => contracts(Number(t.companyID))) : undefined,
      all ? section('changes', async () => ((await s.getTicketHistoryEvents(id)).events as Row[]).filter((e) => e.field).slice(-10).reverse()) : undefined,
    ]);

    const late = daysOverdue(t, now);
    const next = (checklist as Row | null | undefined)?.open?.[0];
    const flags = open ? [
      ...(late != null ? [`Overdue by ${overdueText(late)} (due ${t.dueDateTime})`] : []),
      ...(t.assignedResourceID == null ? ['Nobody is assigned'] : []),
      ...(next ? [`${(checklist as Row).open.length} checklist item(s) open; next: ${next.name}`] : []),
      ...(people && !people.contact ? ['No contact on the ticket'] : []),
      ...(people?.contact?.active === false ? [`The contact, ${people.contact.name ?? 'on the ticket'}, is inactive`] : []),
      ...(devices?.device?.warrantyExpires && devices.device.warrantyExpires < today ? [`The device's warranty ended ${devices.device.warrantyExpires}`] : []),
      ...(covered && !covered.length ? ['The company has no contract in force today'] : []),
    ] : (checklist as Row | null | undefined)?.open?.length ? [`Complete, with ${(checklist as Row).open.length} checklist item(s) still open`] : [];
    return done('ticket', flags, {
      ticket: {
        ...ticketLine(t), queue: t.queueIDLabel ?? null, issue: [t.issueTypeLabel, t.subIssueTypeLabel].filter(Boolean).join(' / ') || null, companyID: t.companyID ?? null,
        ...(all ? { description: cut(t.description, 1500), resolution: cut(t.resolution, 1500), contract: t.contractName ?? null } : {}),
      },
      ...(checklist !== undefined ? { checklist } : {}), ...(people !== undefined ? { people } : {}), ...(devices !== undefined ? { devices } : {}),
      ...(all ? { time, notes, contractsInForce: covered ?? null, latestChanges: history } : {}),
    });
  }

  // ── Company ───────────────────────────────────────────────────────────────
  if (o.companyID != null) {
    const id = Number(o.companyID); // 0 is the tenant's own company
    const c = await http.get<Row>('Companies', id);
    if (!c) return missing('company');
    const ofCompany: QueryFilter = { op: 'eq', field: 'companyID', value: id };
    const [, owner, open, people, cis, covered] = await Promise.all([
      dress('Companies', [c], ['companyType', 'classification']),
      c.ownerResourceID != null ? s.getResourceNames([c.ownerResourceID]).then((m) => m.get(Number(c.ownerResourceID)) ?? null, () => null) : null,
      section('open tickets', async () => { const l = await tickets('open tickets', [ofCompany, { op: 'noteq', field: 'status', value: COMPLETE }]); await dress('Tickets', l, ['status', 'priority']); return l; }),
      section('contacts', () => rows('contacts', 'Contacts', [ofCompany, { op: 'eq', field: 'isActive', value: 1 }], ['id', 'firstName', 'lastName', 'title', 'emailAddress', 'phone', 'primaryContact'])),
      section('devices', async () => { const l = await rows('devices', 'ConfigurationItems', [ofCompany], ['id', 'isActive', 'configurationItemType']); await dress('ConfigurationItems', l, ['configurationItemType']); return l; }),
      section('contracts', () => contracts(id)),
    ]);
    const count = (l: Row[], k: (r: Row) => unknown) => l.reduce<Record<string, number>>((m, r) => { const n = String(k(r) ?? 'not set'); m[n] = (m[n] ?? 0) + 1; return m; }, {});
    const activeCis = cis?.filter((x) => on(x.isActive));
    return done('company', [
      ...(open ? ticketFlags(open) : []),
      ...(covered && !covered.length && open?.length ? [`No contract in force today, with ${open.length} open ticket(s)`] : []),
      ...(people && !people.length ? ['No active contacts'] : []),
      ...(c.ownerResourceID == null ? ['No account owner'] : []),
      ...(on(c.isActive) ? [] : ['The company is inactive']),
      ...(cis?.length && !activeCis!.length ? ['Every device is inactive'] : []),
    ], {
      company: { id: c.id, name: c.companyName, type: c.companyTypeLabel ?? null, classification: c.classificationLabel ?? null, owner, active: on(c.isActive), phone: c.phone || null, location: [c.city, c.state].filter(Boolean).join(', ') || null },
      openTickets: open && { count: open.length, byStatus: count(open, (t) => t.statusLabel ?? t.status), latest: open.slice(0, 10).map(ticketLine) },
      contacts: people && { count: people.length, list: [...people].sort((a, b) => Number(on(b.primaryContact)) - Number(on(a.primaryContact))).slice(0, 25).map((p) => ({ id: p.id, name: person(p), title: p.title || null, email: p.emailAddress || null, phone: p.phone || null, ...(on(p.primaryContact) ? { primary: true } : {}) })) },
      contractsInForce: covered,
      devices: cis && { active: activeCis!.length, inactive: cis.length - activeCis!.length, activeByType: count(activeCis!, (x) => x.configurationItemTypeLabel ?? x.configurationItemType) },
    });
  }

  // ── Contact, device ───────────────────────────────────────────────────────
  const since = new Date(now.getTime() - 90 * DAY_MS).toISOString();
  const work = async (of: QueryFilter) => {
    const [open, closed] = await Promise.all([
      section('open tickets', () => tickets('open tickets', [of, { op: 'noteq', field: 'status', value: COMPLETE }])),
      section('completed tickets', () => tickets('completed tickets', [of, { op: 'eq', field: 'status', value: COMPLETE }, { op: 'gte', field: 'lastActivityDate', value: since }, { op: 'gte', field: 'completedDate', value: since }])),
    ]);
    return { open, closed, body: { openTickets: open && { count: open.length, list: await show(open.slice(0, 20)) }, completedLast90Days: closed && { count: closed.length, list: await show(closed.slice(0, 10)) } } };
  };
  if (o.contactID != null) {
    const c = await http.get<Row>('Contacts', Number(o.contactID));
    if (!c) return missing('contact');
    const [w, company] = await Promise.all([work({ op: 'eq', field: 'contactID', value: Number(o.contactID) }), c.companyID != null ? section('company', () => http.get<Row>('Companies', Number(c.companyID))) : null]);
    return done('contact', [
      ...(w.open ? ticketFlags(w.open) : []),
      ...(!on(c.isActive) ? [`The contact is inactive${w.open?.length ? ` but has ${w.open.length} open ticket(s)` : ''}`] : []),
      ...(company && !on(company.isActive) ? ['The company is inactive'] : []),
    ], { contact: { id: c.id, name: person(c), title: c.title || null, email: c.emailAddress || null, phone: c.phone || null, mobile: c.mobilePhone || null, active: on(c.isActive), companyID: c.companyID ?? null, company: company?.companyName ?? null }, ...w.body });
  }
  const ci = await http.get<Row>('ConfigurationItems', Number(o.configurationItemID));
  if (!ci) return missing('device');
  const [w] = await Promise.all([work({ op: 'eq', field: 'configurationItemID', value: Number(o.configurationItemID) }), dress('ConfigurationItems', [ci], ['configurationItemType'])]);
  const recent = [...(w.open ?? []), ...(w.closed ?? [])].filter((t) => String(t.createDate ?? '') >= since).length;
  const warranty = day(ci.warrantyExpirationDate);
  return done('device', [
    ...(w.open && w.closed && recent >= 3 ? [`${recent} tickets opened in the last 90 days: look for a recurring fault`] : []),
    ...(w.open ? ticketFlags(w.open) : []),
    ...(!on(ci.isActive) && w.open?.length ? [`The device is inactive but has ${w.open.length} open ticket(s)`] : []),
    ...(warranty && warranty < today ? [`The warranty ended ${warranty}`] : []),
  ], { device: { id: ci.id, name: ci.referenceTitle ?? null, type: ci.configurationItemTypeLabel ?? null, serialNumber: ci.serialNumber || null, location: ci.location || null, company: ci.company ?? null, contact: ci.contactName ?? null, contract: ci.contractName ?? null, installed: day(ci.installDate), warrantyExpires: warranty, lastUser: ci.rmmDeviceAuditLastUser || null, active: on(ci.isActive) }, ...w.body });
}

/** One line for the reply. */
export function briefingMessage(r: Row): string {
  if (r.status === 'not_found') return `That ${r.kind} was not found.`;
  const x = r[r.kind];
  const name = r.kind === 'ticket' ? `${x.ticketNumber} — ${x.title}: ${x.status}${x.company ? `, ${x.company}` : ''}, ${x.assignedTo ? `assigned to ${x.assignedTo}` : 'unassigned'}` : `${x.name ?? r.kind}${x.company ? ` (${x.company})` : ''}`;
  return `${name}. ${r.needsAttention.length ? `Needs attention: ${r.needsAttention.join('; ')}.` : 'Nothing flagged.'}${r.notRead ? ` Could not be read: ${r.notRead.map((n: Row) => n.section).join(', ')}.` : ''}`;
}
