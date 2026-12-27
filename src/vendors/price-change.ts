// Change the price of a recurring contract line from a date, through the end of its contract.
//
// The price on ContractServices is read-only: a new one is a ContractServiceAdjustment with unitChange 0. What it did is
// read from ContractServiceUnits, one record per billing period (its price is the total, so units × unit price, less for a
// part period). Live 2026-12-27: one adjustment sets the price of EVERY open period from its date on, also of ones that had
// another price, and periods added by extending the contract take it too. So a +1 at the new price followed by a -1 at the old
// one puts later months back to the old price. Every period is read back, and an open one that still has the old price is
// adjusted as well.
// A POSTED period: the adjustment is accepted, but its record keeps the old total (live). For a changed QUANTITY billing
// history shows one charge or credit per posted period. For a price alone no such item has been seen, so never say it bills.

import { createHash } from 'node:crypto';
import type { PlanRowInput } from '../change-plans/store.js';
import { updateContractLine, type LineHttp, type QueryFn } from './contract-io.js';

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const r4 = (n: number) => Math.round(n * 10000) / 10000;
const day = (d: unknown) => String(d ?? '').slice(0, 10);
const num = (v: unknown) => (v == null || v === '' ? null : Number(v));
const at = (d: string) => Date.parse(`${d}T00:00:00Z`);
const daysIncl = (a: string, b: string) => Math.round((at(b) - at(a)) / 86_400_000) + 1;
const addMonths = (d: string, n: number) => {
  const x = new Date(at(d)); const dom = x.getUTCDate();
  x.setUTCDate(1); x.setUTCMonth(x.getUTCMonth() + n);
  x.setUTCDate(Math.min(dom, new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).getUTCDate()));
  return x.toISOString().slice(0, 10);
};
export const isRealDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(at(d)) && new Date(at(d)).toISOString().slice(0, 10) === d;

/** Months in a billing period of a service (Services.periodType: 2 monthly, 3 quarterly, 4 half-yearly, 5 yearly). */
const PERIOD_MONTHS: Record<number, number> = { 2: 1, 3: 3, 4: 6, 5: 12 };

export interface LinePeriod { start: string; end: string; units: number; /** total of the period */ price: number; posted: boolean }
export interface PriceLine {
  lineId: number; contractId: number; contractName: string; companyId: number; customer: string; serviceId: number; service: string;
  unitPrice: number | null; unitCost: number | null; contractType: number | null; contractActive: boolean; contractStart: string | null; contractEnd: string | null;
  months: number | null; periodType: number | null; billingCodeId: number | null; periods: LinePeriod[];
}

/** The lines with their contract, customer, service and billing periods. Read from Autotask, not from the local copy. */
export async function loadPriceLines(q: QueryFn, by: { lineIds?: number[]; serviceIds?: number[]; activeOnly?: boolean }): Promise<PriceLine[]> {
  const many = async (entity: string, field: string, ids: number[], includeFields: string[], size = 200) => {
    const out: Array<Record<string, any>> = []; const uniq = [...new Set(ids)];
    for (let i = 0; i < uniq.length; i += size) out.push(...await q<Record<string, any>>(entity, [{ op: 'in', field, value: uniq.slice(i, i + size) }], { maxRecords: 20000, includeFields, noCache: true }));
    return out;
  };
  const lineFields = ['id', 'contractID', 'serviceID', 'unitPrice', 'unitCost'];
  let lines = by.lineIds ? await many('ContractServices', 'id', by.lineIds, lineFields) : await many('ContractServices', 'serviceID', by.serviceIds ?? [], lineFields);
  const contracts = new Map((await many('Contracts', 'id', lines.map((l) => Number(l.contractID)), ['id', 'contractName', 'companyID', 'contractType', 'status', 'startDate', 'endDate'])).map((c) => [Number(c.id), c]));
  if (by.activeOnly) lines = lines.filter((l) => Number(contracts.get(Number(l.contractID))?.status) === 1);
  const services = new Map((await many('Services', 'id', lines.map((l) => Number(l.serviceID)), ['id', 'name', 'periodType', 'billingCodeID'])).map((x) => [Number(x.id), x]));
  const companies = new Map((await many('Companies', 'id', lines.map((l) => Number(contracts.get(Number(l.contractID))?.companyID ?? NaN)).filter(Number.isFinite), ['id', 'companyName'])).map((c) => [Number(c.id), String(c.companyName)]));
  // A long contract has 60 and more periods per line, so few lines at a time.
  const periods = new Map<number, LinePeriod[]>();
  for (const u of await many('ContractServiceUnits', 'contractServiceID', lines.map((l) => Number(l.id)), ['id', 'contractServiceID', 'startDate', 'endDate', 'units', 'price', 'approveAndPostDate'], 50)) {
    const id = Number(u.contractServiceID);
    (periods.get(id) ?? periods.set(id, []).get(id)!).push({ start: day(u.startDate), end: day(u.endDate), units: Number(u.units ?? 0), price: Number(u.price ?? 0), posted: !!u.approveAndPostDate });
  }
  return lines.map((l) => {
    const c = contracts.get(Number(l.contractID)), v = services.get(Number(l.serviceID)); const companyId = Number(c?.companyID ?? NaN);
    return {
      lineId: Number(l.id), contractId: Number(l.contractID), contractName: String(c?.contractName ?? `contract ${l.contractID}`), companyId, customer: companies.get(companyId) ?? `company ${companyId}`,
      serviceId: Number(l.serviceID), service: String(v?.name ?? `service ${l.serviceID}`), unitPrice: num(l.unitPrice), unitCost: num(l.unitCost),
      contractType: num(c?.contractType), contractActive: Number(c?.status) === 1, contractStart: c?.startDate ? day(c.startDate) : null, contractEnd: c?.endDate ? day(c.endDate) : null,
      periodType: num(v?.periodType), months: PERIOD_MONTHS[Number(v?.periodType)] ?? null, billingCodeId: num(v?.billingCodeID),
      periods: (periods.get(Number(l.id)) ?? []).filter((p) => p.units !== 0).sort((a, b) => a.start.localeCompare(b.start)),
    };
  });
}

/** How much of a full billing period this one is (1 = all of it). Autotask prorates by days: the last weeks of a contract, or a change inside a month. */
export function shareOf(l: Pick<PriceLine, 'months' | 'unitPrice'>, p: Pick<LinePeriod, 'start' | 'end' | 'units' | 'price'>): number {
  if (l.months == null) return 1;
  const full = daysIncl(p.start, addMonths(p.start, l.months)) - 1;
  return Math.min(1, daysIncl(p.start, p.end) / full);
}
/** The unit price of a period as for a full one. A part period only gives it back rounded, so the line's own price is taken when it fits. */
export function unitPriceOf(l: PriceLine, p: LinePeriod): number {
  const share = shareOf(l, p), v = p.price / p.units / share;
  return share < 1 && l.unitPrice != null && Math.abs(v - l.unitPrice) <= Math.max(0.01, Math.abs(l.unitPrice) * 0.005) ? l.unitPrice : r4(v);
}
/** Does a period bill this unit price? Totals are stored rounded, and a part period more so. */
const bills = (l: PriceLine, p: LinePeriod, unitPrice: number) => { const share = shareOf(l, p); return Math.abs(p.price - p.units * unitPrice * share) <= (share < 1 ? Math.max(0.01, Math.abs(p.units * unitPrice * share) * 0.005) : 0.004); };

export type PostedMode = 'block' | 'correct';
export interface PriceRequest { newUnitPrice?: number | null; percent?: number | null; newUnitCost?: number | null; effectiveDate: string; postedPeriods: PostedMode }
export interface PeriodChange { start: string; end: string; units: number; oldUnitPrice: number; newUnitPrice: number; oldTotal: number; newTotal: number; posted: boolean; invoices?: string[] }
export interface PriceChange { line: PriceLine; from: string; oldUnitPrice: number; newUnitPrice: number; newUnitCost: number | null; units: number; periods: PeriodChange[]; correction: number; upcoming: number; notes: string[]; digest: string }
export type PriceProblem = { why: string; code: 'refused' | 'posted' | 'unchanged' | 'nothing_billed'; change?: PriceChange };

/** What the line bills from a date on: when this differs, the line changed since it was looked at. */
export const lineDigest = (l: PriceLine, from: string) => createHash('sha256')
  .update(JSON.stringify([l.contractActive, l.contractEnd, l.unitPrice, l.periods.filter((p) => p.start >= from).map((p) => [p.start, p.end, p.units, r4(p.price), p.posted])])).digest('hex').slice(0, 16);

/** The first period that is not posted, and has no posted one after it. */
export const nextOpen = (l: PriceLine): string | null => { const last = l.periods.map((p) => p.posted).lastIndexOf(true); return l.periods[last + 1]?.start ?? null; };
/** Why nothing can be changed on this line's contract, or null. */
export const contractProblem = (l: PriceLine): string | null => (l.contractType != null && l.contractType !== 7 ? `"${l.contractName}" is not a Recurring Service contract` : !l.contractActive ? `"${l.contractName}" is inactive` : null);

/** Work out a price change: which periods it touches, what is posted, what it comes to. Reads and writes nothing. */
export function planPriceChange(l: PriceLine, r: PriceRequest): PriceChange | PriceProblem {
  const refuse = (why: string, code: PriceProblem['code'] = 'refused'): PriceProblem => ({ why, code });
  const bad = contractProblem(l); if (bad) return refuse(bad);
  const from = r.effectiveDate === 'next_open' ? nextOpen(l) : r.effectiveDate;
  if (!from) return refuse(l.periods.length ? `every period of this line is posted: there is no open one left` : 'the line has no billing periods', 'nothing_billed');
  if (l.contractStart && from < l.contractStart) return refuse(`${from} is before "${l.contractName}" starts (${l.contractStart})`);
  if (l.contractEnd && from > l.contractEnd) return refuse(`${from} is after "${l.contractName}" ends (${l.contractEnd})`);
  const affected = l.periods.filter((p) => p.start >= from);
  const inside = l.periods.find((p) => p.start < from && p.end >= from);
  if (inside) return refuse(`${from} is inside a billing period (${inside.start} to ${inside.end}), and Autotask would split it. Use ${inside.start}${affected[0] ? ` or ${affected[0].start}` : ''}`);
  if (!affected.length) return refuse(`the line bills nothing from ${from}`, 'nothing_billed');

  const base = unitPriceOf(l, affected[0]!);
  const price = r.newUnitPrice != null ? r4(r.newUnitPrice) : r2(base * (1 + Number(r.percent) / 100));
  if (!(price >= 0)) return refuse('the new price must be 0 or more');
  const first = affected.find((p) => !bills(l, p, price));
  if (!first) return refuse(`already at ${price} from ${from}`, 'unchanged');
  // Periods before the first one that differs are right already: adjusting them again could bill a correction twice.
  const periods: PeriodChange[] = affected.filter((p) => p.start >= first.start).map((p) => ({
    start: p.start, end: p.end, units: p.units, oldUnitPrice: unitPriceOf(l, p), newUnitPrice: price, oldTotal: r4(p.price), newTotal: bills(l, p, price) ? r4(p.price) : r4(p.units * price * shareOf(l, p)), posted: p.posted,
  }));
  const sum = (posted: boolean) => r2(periods.filter((p) => p.posted === posted).reduce((t, p) => t + p.newTotal - p.oldTotal, 0));
  const old = unitPriceOf(l, first), others = [...new Set(periods.map((p) => p.oldUnitPrice).filter((v) => Math.abs(v - old) > 0.004 && Math.abs(v - price) > 0.004))];
  const notes: string[] = [];
  if (first.start !== from) notes.push(`periods before ${first.start} already have the new price`);
  if (others.length) notes.push(`some later periods have another price now (${others.join(', ')}): they get ${price} as well`);
  const change: PriceChange = { line: l, from: first.start, oldUnitPrice: old, newUnitPrice: price, newUnitCost: r.newUnitCost ?? null, units: first.units, periods, correction: sum(true), upcoming: sum(false), notes, digest: lineDigest(l, first.start) };
  const posted = periods.filter((p) => p.posted && p.newTotal !== p.oldTotal);
  if (posted.length && r.postedPeriods === 'block') return { code: 'posted', change, why: '' };
  return change;
}
export const isProblem = (x: PriceChange | PriceProblem): x is PriceProblem => 'why' in x;

/** Put the invoice numbers on the posted periods of these changes. */
export async function nameInvoices(q: QueryFn, changes: PriceChange[]): Promise<void> {
  const want = changes.filter((c) => c.periods.some((p) => p.posted));
  if (!want.length) return;
  const since = want.map((c) => c.from).sort()[0]!;
  const items: Array<Record<string, any>> = []; const ids = [...new Set(want.map((c) => c.line.lineId))];
  for (let i = 0; i < ids.length; i += 200) items.push(...await q<Record<string, any>>('BillingItems', [{ op: 'in', field: 'contractServiceID', value: ids.slice(i, i + 200) }, { op: 'gte', field: 'itemDate', value: `${since}T00:00:00` }], { maxRecords: 5000, includeFields: ['id', 'contractServiceID', 'itemDate', 'invoiceID'] }));
  const invoiceIds = [...new Set(items.map((b) => Number(b.invoiceID)).filter((n) => n > 0))]; const numbers = new Map<number, string>();
  for (let i = 0; i < invoiceIds.length; i += 200) for (const v of await q<Record<string, any>>('Invoices', [{ op: 'in', field: 'id', value: invoiceIds.slice(i, i + 200) }], { maxRecords: 500, includeFields: ['id', 'invoiceNumber'] })) if (v.invoiceNumber) numbers.set(Number(v.id), String(v.invoiceNumber));
  for (const c of want) for (const p of c.periods) if (p.posted) {
    const on = [...new Set(items.filter((b) => Number(b.contractServiceID) === c.line.lineId && day(b.itemDate) >= p.start && day(b.itemDate) <= p.end && Number(b.invoiceID) > 0).map((b) => Number(b.invoiceID)))];
    p.invoices = on.map((n) => (numbers.has(n) ? `invoice ${numbers.get(n)}` : `invoice id ${n} (no number yet)`));
  }
}
/** "2027-01-01 to 2027-01-31 (invoice 12345)" */
const postedText = (c: PriceChange) => c.periods.filter((p) => p.posted && p.newTotal !== p.oldTotal).map((p) => `${p.start} to ${p.end} (${p.invoices?.length ? p.invoices.join(', ') : 'posted, invoice not found'})`).join('; ');
/** Said wherever a price change reaches posted periods. */
export const CORRECTION_UNPROVEN = 'it is not proven that Autotask bills it for a price change: check Approve & Post afterwards, and if it is not there, bill or credit it separately';
/** Why a change that hits posted periods is refused. */
export const postedWhy = (c: PriceChange): string => { const open = nextOpen(c.line); return `already posted: ${postedText(c)}. Use effectiveDate ${open ? `"next_open" (${open})` : 'after the last invoice'}, or postedPeriods "correct" to change it anyway: the difference is ${c.correction}, and ${CORRECTION_UNPROVEN}`; };

/** What the caller sees of a change. */
export const changeView = (c: PriceChange) => ({
  customer: c.line.customer, contract: c.line.contractName, contractID: c.line.contractId, contractServiceID: c.line.lineId, service: c.line.service, units: c.units,
  oldUnitPrice: c.oldUnitPrice, newUnitPrice: c.newUnitPrice, ...(c.newUnitCost != null ? { oldUnitCost: c.line.unitCost, newUnitCost: c.newUnitCost } : {}), effectiveDate: c.from,
  posted: c.periods.some((p) => p.posted && p.newTotal !== p.oldTotal), correctionForPostedPeriods: c.correction, changeInOpenPeriods: c.upcoming,
  ...(c.notes.length ? { notes: c.notes } : {}),
});
export const changeFields = (c: PriceChange): Record<string, unknown> => ({
  contractID: c.line.contractId, contractServiceID: c.line.lineId, serviceID: c.line.serviceId, unitChange: 0, adjustedUnitPrice: c.newUnitPrice, ...(c.newUnitCost != null ? { adjustedUnitCost: c.newUnitCost } : {}), effectiveDate: c.from,
});
/** What was looked at and what will be written, as one value: a live run must name the one from its dry run. */
export const changeHash = (c: PriceChange) => createHash('sha256').update(JSON.stringify([c.digest, changeFields(c)])).digest('hex').slice(0, 16);

export interface PriceMeta { lineId: number; from: string; unitPrice: number; periods: Array<{ start: string; end: string; units: number; perUnit: number; posted: boolean }> }
export const priceMeta = (c: PriceChange): PriceMeta => ({ lineId: c.line.lineId, from: c.from, unitPrice: c.newUnitPrice, periods: c.periods.map((p) => ({ start: p.start, end: p.end, units: p.units, perUnit: r4(p.newTotal / p.units), posted: p.posted })) });
export const priceMetaOf = (r: { meta?: Record<string, unknown> | null } | undefined | null): PriceMeta | null => (r?.meta?.priceChange as PriceMeta | undefined) ?? null;

/** A change as a plan row (bulk). */
export function changeRow(c: PriceChange, blocked: string | null, duplicate: string | null): PlanRowInput {
  const l = c.line;
  return {
    action: 'create', entity: 'ContractServiceAdjustments', targetId: null, blocked,
    label: `PRICE ${l.customer} / ${l.contractName} / ${l.service}: ${c.units} × ${c.oldUnitPrice} → ${c.newUnitPrice} from ${c.from}${c.correction ? `, correction ${c.correction} for posted periods` : ''}${duplicate ? ' — POSSIBLE DUPLICATE' : ''}`,
    before: { units: c.units, unitPrice: c.oldUnitPrice, periods: c.digest }, after: changeFields(c),
    reason: [`Every period from ${c.from} to ${c.periods[c.periods.length - 1]!.end} (${c.periods.length}).`, c.correction && !blocked ? `Posted: ${postedText(c)}; the invoice stays as it is. The difference is ${c.correction}: ${CORRECTION_UNPROVEN}.` : '', duplicate ?? '', c.notes.length ? `Note: ${c.notes.join('; ')}.` : ''].filter(Boolean).join(' '),
    meta: { priceChange: priceMeta(c), companyId: l.companyId, contractId: l.contractId },
  };
}

/** The line now, in the shape of a price row's `before` — for the "changed since the plan" check. */
export async function priceSnapshot(q: QueryFn, m: PriceMeta): Promise<Record<string, unknown> | null> {
  const l = (await loadPriceLines(q, { lineIds: [m.lineId] }))[0]; const p = l?.periods.find((x) => x.start >= m.from);
  return l && p ? { units: p.units, unitPrice: unitPriceOf(l, p), periods: lineDigest(l, m.from) } : null;
}
export interface PeriodState { start: string; units: number; unitPrice: number; ok: boolean; posted: boolean }
/** Every period the change covers, as Autotask has it now. */
export async function pricePeriods(q: QueryFn, m: PriceMeta): Promise<PeriodState[]> {
  const l = (await loadPriceLines(q, { lineIds: [m.lineId] }))[0];
  return m.periods.map((w) => {
    const p = l?.periods.find((x) => x.start === w.start);
    return p ? { start: w.start, units: p.units, unitPrice: bills(l!, p, m.unitPrice) ? m.unitPrice : unitPriceOf(l!, p), ok: Math.abs(p.units - w.units) < 1e-4 && bills(l!, p, m.unitPrice), posted: w.posted } : { start: w.start, units: 0, unitPrice: 0, ok: false, posted: w.posted };
  });
}

export interface PriceHttp extends LineHttp { createWithoutId(entity: string, body: Record<string, unknown>): Promise<unknown> }
/**
 * Write the change and read every period back. When the period it was written for took the price but a later one did not,
 * that one gets its own adjustment, and so on to the end of the contract. Never repeats one that did not take: Autotask
 * may just be slow to show it, and a second correction of a posted period would bill twice.
 */
export async function applyPriceChange(http: PriceHttp, q: QueryFn, fields: Record<string, unknown>, m: PriceMeta, delayMs = 1500): Promise<{ adjustments: number; periods: PeriodState[]; note?: string }> {
  const before = (await http.get('ContractServices', m.lineId)) as { unitCost?: unknown } | null;
  let from = m.from, written = 0, seen: PeriodState[] = [];
  for (;;) {
    try { await http.createWithoutId('ContractServiceAdjustments', { ...fields, effectiveDate: from }); } catch (e) {
      if (!written) throw e;
      throw new Error(`The price WAS changed for the periods before ${from}, but not from ${from} on: ${e instanceof Error ? e.message : String(e)}. Do a new dry run from ${from}`, { cause: e });
    }
    written++;
    for (let i = 0; i < 4; i++) {
      await new Promise((r) => setTimeout(r, i ? delayMs : Math.min(delayMs, 300)));
      seen = await pricePeriods(q, m).catch(() => seen);
      if (seen.length && seen.every((p) => p.ok)) break;
    }
    if (!seen.find((p) => p.start === from)?.ok) break;
    const left = seen.find((p) => p.start > from && !p.ok);
    if (!left || written > m.periods.length) break;
    from = left.start;
  }
  // The adjustment can set the line's cost too: it must be the one asked for, else the one it had.
  const want = num(fields.adjustedUnitCost) ?? num(before?.unitCost), now = num(((await http.get('ContractServices', m.lineId).catch(() => null)) as { unitCost?: unknown } | null)?.unitCost);
  let note: string | undefined;
  if (want != null && now != null && Math.abs(want - now) > 1e-4) {
    try { await updateContractLine(http, 'ContractServices', m.lineId, { unitCost: want }, Number(fields.contractID)); } catch (e) { note = `the line's cost is ${now} instead of ${want}: ${e instanceof Error ? e.message : String(e)}`; }
  }
  return { adjustments: written, periods: seen, ...(note ? { note } : {}) };
}

/** Only posted periods still show the old price: live, a price change leaves their record as it was. */
export const onlyPostedLeft = (ps: PeriodState[]): boolean => ps.some((p) => !p.ok) && ps.every((p) => p.ok || p.posted);

/** Lines of one customer and service on more than one active contract: { line id → what to check }. */
export function duplicateLines(lines: PriceLine[], from: string): Map<number, string> {
  const groups = new Map<string, PriceLine[]>(); const out = new Map<number, string>();
  for (const l of lines) if (l.contractActive && (!l.contractEnd || l.contractEnd >= from)) { const k = `${l.companyId}|${l.serviceId}`; (groups.get(k) ?? groups.set(k, []).get(k)!).push(l); }
  for (const g of groups.values()) if (new Set(g.map((l) => l.contractId)).size > 1) {
    for (const l of g) out.set(l.lineId, `${l.customer} also has ${l.service} on ${g.filter((x) => x.lineId !== l.lineId).map((x) => `"${x.contractName}" (contract ${x.contractId})`).join(', ')}: check that it is not billed twice.`);
  }
  return out;
}
