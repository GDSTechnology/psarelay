// Tools: the price of one recurring contract line, the price of a service across customers, and the quantity of a line.
// The first writes itself (dry run, then confirm with the dry run's hash); the other two build a change plan, whose rows
// are approved with autotask_change_plan_review and run with autotask_change_plan_execute like every other plan.

import type { Pool } from 'pg';
import type { AutotaskService } from '../services/autotask.service.js';
import type { CallerContext } from '../types/context.js';
import { getShadowRuntime } from '../db/shadow-runtime.js';
import { PlanStore, type PlanRowInput } from '../change-plans/store.js';
import { TERM_CHARGES, buildChangePlan, isMonthToMonth, type Offering, type TermCharge } from '../commerce/model.js';
import { planView } from './catalog-tools.js';
import { adjustmentSnapshot, type QueryFn } from './contract-io.js';
import { materialCodes } from './material-code.js';
import { serviceCadence } from './offerings.js';
import {
  CORRECTION_UNPROVEN, applyPriceChange, changeFields, changeHash, changeRow, changeView, contractProblem, duplicateLines, isProblem, isRealDate, loadPriceLines, nameInvoices, nextOpen, onlyPostedLeft, planPriceChange, postedWhy, priceMeta, shareOf, unitPriceOf,
  type PostedMode, type PriceChange, type PriceLine, type PriceRequest,
} from './price-change.js';

type Result = { result: unknown; message: string };
type H = (a: Record<string, any>, ctx: CallerContext) => Promise<Result>;
const who = (ctx: CallerContext) => ctx.requestingUserEmail ?? (ctx.source !== 'unknown' ? ctx.source : null);
const invalid = (field: string, message: string): Result => ({ result: { status: 'invalid_value', field }, message });
const given = (v: unknown) => v != null && v !== '';
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const todayIso = () => new Date().toISOString().slice(0, 10);
const ids = (v: unknown): number[] => (Array.isArray(v) ? v : given(v) ? [v] : []).map(Number).filter((n) => Number.isInteger(n) && n > 0);

/** The price, date and posted-period part both price tools share; a string = what is wrong. */
function priceRequest(a: Record<string, any>, needPrice = true): PriceRequest | { field: string; why: string } {
  const has = [given(a.newUnitPrice), given(a.percent)].filter(Boolean).length;
  if (has > 1 || (needPrice && !has)) return { field: 'newUnitPrice', why: 'Give newUnitPrice or percent, one of the two.' };
  for (const f of ['newUnitPrice', 'percent', 'newUnitCost']) if (given(a[f]) && !Number.isFinite(Number(a[f]))) return { field: f, why: `${f}: a number.` };
  if (given(a.newUnitPrice) && Number(a.newUnitPrice) < 0) return { field: 'newUnitPrice', why: 'newUnitPrice: 0 or more.' };
  if (given(a.percent) && (Number(a.percent) === 0 || Number(a.percent) <= -100)) return { field: 'percent', why: 'percent: e.g. 5 for 5% more, -5 for 5% less.' };
  const effectiveDate = String(a.effectiveDate ?? '').trim();
  if (effectiveDate !== 'next_open' && !isRealDate(effectiveDate)) return { field: 'effectiveDate', why: 'effectiveDate: YYYY-MM-DD, or "next_open" for the first period that is not posted. Ask the user.' };
  const postedPeriods = String(a.postedPeriods ?? 'block');
  if (postedPeriods !== 'block' && postedPeriods !== 'correct') return { field: 'postedPeriods', why: 'postedPeriods: block | correct.' };
  return { ...(given(a.newUnitPrice) ? { newUnitPrice: Number(a.newUnitPrice) } : {}), ...(given(a.percent) ? { percent: Number(a.percent) } : {}), ...(given(a.newUnitCost) ? { newUnitCost: Number(a.newUnitCost) } : {}), effectiveDate, postedPeriods: postedPeriods as PostedMode };
}
const correctionText = (c: PriceChange) => (c.correction ? ` ${c.correction > 0 ? `${c.correction} more` : `${-c.correction} back`} for periods already posted; the posted invoice stays as it is, and ${CORRECTION_UNPROVEN}.` : '');

/** One line's quantity as plan rows. Reductions follow the billing rules: whole periods only, and the rest of a term is charged. */
export async function quantityRows(q: QueryFn, l: PriceLine, o: { units: number; effectiveDate: string; prorate?: boolean; termCharge?: TermCharge; billingCodeId?: number | null }, today: string): Promise<{ rows: PlanRowInput[]; text: string } | { why: string; termChoice?: unknown }> {
  const bad = contractProblem(l); if (bad) return { why: bad };
  const from = o.effectiveDate === 'next_open' ? nextOpen(l) : o.effectiveDate;
  if (!from) return { why: 'the line has no period left that is not posted' };
  if ((l.contractStart && from < l.contractStart) || (l.contractEnd && from > l.contractEnd)) return { why: `${from} is outside "${l.contractName}" (${l.contractStart} to ${l.contractEnd ?? 'open'})` };
  const on = l.periods.find((p) => p.start <= from && p.end >= from) ?? l.periods.find((p) => p.start >= from);
  if (!on) return { why: `the line bills nothing from ${from}` };
  if (l.periods.some((p) => p.end >= from && p.units !== on.units)) return { why: `the quantity already changes after ${from} (${[...new Set(l.periods.filter((p) => p.end >= from).map((p) => p.units))].join(' → ')}): pick a date from the last change on` };
  const price = unitPriceOf(l, on), delta = o.units - on.units;
  if (!delta) return { why: `it is ${o.units} already` };
  const name = `${l.customer} / ${l.contractName} / ${l.service}`;
  const row = async (r: PlanRowInput): Promise<PlanRowInput> => {
    const after = { ...r.after, serviceID: l.serviceId, contractServiceID: l.lineId };
    const snap = await adjustmentSnapshot(q, { entity: r.entity, after });
    return { ...r, after, before: snap ? { units: snap.units, unitPrice: snap.unitPrice } : null, meta: { ...(r.meta ?? {}), companyId: l.companyId, contractId: l.contractId, expect: { units: o.units } } };
  };
  if (delta > 0) {
    let part = '';
    if (from > on.start) {
      const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000) + 1;
      const amount = r2(delta * price * shareOf(l, on) * days(from, on.end) / days(on.start, on.end));
      const next = l.periods.find((p) => p.start > from)?.start;
      if (o.prorate !== true) return { why: `${from} is inside a billing period (${on.start} to ${on.end}), so Autotask bills a part: about ${amount} for ${delta} more. Ask the user: prorate:true to go ahead${next ? `, or effectiveDate ${next}` : ''}` };
      part = ` About ${amount} for the rest of the period.`;
    }
    const posted = l.periods.filter((p) => p.posted && p.end >= from).length;
    const label = `QUANTITY ${name}: ${on.units} → ${o.units} × ${price} from ${from}`;
    return { rows: [await row({ action: 'create', entity: 'ContractServiceAdjustments', targetId: null, label, before: null, blocked: null, meta: null,
      after: { contractID: l.contractId, unitChange: delta, adjustedUnitPrice: price, effectiveDate: from }, reason: `Same price, ${delta} more.${part}${posted ? ` ${posted} posted period(s) from that date: the extra units for them bill with the next Approve & Post.` : ''}` })], text: `${label}.${part}` };
  }
  // Fewer: from the start of a period that has not begun and is not posted, so nothing is credited back.
  const want = from > today ? from : today;
  const start = l.periods.find((p) => p.start >= want && !p.posted)?.start;
  if (!start) return { rows: [], text: `${name}: nothing to change. Every period left is posted or has begun, so it bills ${on.units} until the contract ends${l.contractEnd ? ` on ${l.contractEnd}` : ''}. Leave the ${-delta} off the renewal.` };
  const cadence = serviceCadence(l.service, l.periodType);
  const offering: Offering = { code: 'line', platform: null, name: l.service, kind: 'recurring', perUnit: true, unitLabel: 'unit', autotaskServiceId: l.serviceId, billingCodeId: null, unitPrice: price, delivery: null, contract: null, charge: null, modules: [], active: true };
  const code = o.termCharge === 'final_charge' ? (await materialCodes(q, new Map([[l.serviceId, l.billingCodeId]]), o.billingCodeId ?? null)).get(l.serviceId) ?? null : null;
  const plan = buildChangePlan({
    contractId: l.contractId, contractStart: l.contractStart ?? start, contractEnd: l.contractEnd, today, effectiveDate: start, current: [{ contractServiceId: l.lineId, serviceId: l.serviceId, units: on.units, unitPrice: price }],
    targets: [{ offering: 'line', quantity: o.units }], catalog: new Map([['line', offering]]), servicePrice: () => price, chargeCode: () => code, ...(o.termCharge ? { termCharge: o.termCharge } : {}),
    soldAs: () => ({ monthToMonth: isMonthToMonth(cadence), billedMonthly: cadence === 'AM' || l.periodType === 2 }),
  });
  if (plan.problems.length) return { why: plan.problems.join(' '), ...(plan.termChoices.length ? { termChoice: plan.termChoices } : {}) };
  if (!plan.rows.length) return { rows: [], text: `${name}: nothing to change in Autotask. ${-delta} of ${on.units} stay billed until ${plan.kept[0]?.until ?? 'the contract ends'}; leave them off the renewal.` };
  const label = `QUANTITY ${name}: ${on.units} → ${o.units} × ${price} from ${start}`;
  const rows = [];
  for (const r of plan.rows) rows.push(r.entity === 'ContractServiceAdjustments' ? await row({ ...r, label, after: { ...r.after, adjustedUnitPrice: price }, reason: start !== from ? `Starts ${start}, not ${from}: no part period and no posted one is credited.` : 'Starts with a whole period: nothing is credited.' }) : r);
  return { rows, text: `${label}.${plan.finalCharge ? ` Final charge for the rest of the term: ${plan.finalCharge}.` : ''}` };
}

export function priceToolHandlers(s: AutotaskService, getPool: () => Pool | null): Array<[string, H]> {
  const plans = () => { const p = getPool(); return p ? new PlanStore(p) : null; };
  const noStore: Result = { result: { status: 'unavailable' }, message: 'Needs the Postgres store (MCP_PG_ENABLED=true).' };
  const reader = async () => { const http = await s.httpClient(); return { http, q: ((e, f, o) => http.query(e, f as never, o)) as QueryFn }; };

  return [
    ['autotask_adjust_contract_service_price', async (a) => {
      const lineId = ids(a.contractServiceID)[0];
      if (!lineId) return invalid('contractServiceID', 'contractServiceID: the contract line (autotask_search_contract_services lists them).');
      const req = priceRequest(a); if ('why' in req) return invalid(req.field, req.why);
      const { http, q } = await reader();
      const line = (await loadPriceLines(q, { lineIds: [lineId] }))[0];
      if (!line) return { result: { status: 'not_found' }, message: `No contract line ${lineId}. Nothing was changed.` };
      const name = `${line.customer} / ${line.contractName} / ${line.service}`;
      const p = planPriceChange(line, req);
      const c = isProblem(p) ? p.change : p;
      if (c) await nameInvoices(q, [c]);
      if (isProblem(p)) {
        const why = p.code === 'posted' ? postedWhy(p.change!) : p.why;
        return { result: { status: p.code, line: { contractServiceID: lineId, contractID: line.contractId, unitPrice: line.unitPrice }, ...(p.change ? { periods: p.change.periods } : {}) }, message: `${p.code === 'unchanged' ? 'Nothing to change' : 'Refused, nothing was written'}: ${name}: ${why}.` };
      }
      const hash = changeHash(p), summary = `${p.units} × ${p.oldUnitPrice} → ${p.newUnitPrice} from ${p.from} to ${p.periods[p.periods.length - 1]!.end} (${p.periods.length} period${p.periods.length === 1 ? '' : 's'})`;
      const notes = p.notes.length ? ` Note: ${p.notes.join('; ')}.` : '';
      if (a.dryRun !== false) return { result: { status: 'dry_run', dryRunHash: hash, change: changeView(p), periods: p.periods }, message: `DRY RUN (nothing written): ${name}: ${summary}.${correctionText(p)}${p.correction ? ' Accounting is told afterwards to run Approve & Post again.' : ''}${notes} Show this to the user; after they approve, call again with the same input plus dryRun:false, confirm:true and dryRunHash "${hash}".` };
      if (a.dryRunHash !== hash) return { result: { status: a.dryRunHash ? 'stale' : 'dry_run_needed', change: changeView(p) }, message: `Nothing was written: ${a.dryRunHash ? `${name} or the request changed since the dry run` : 'pass the dryRunHash of the dry run the user approved'}. Do a new dry run and show it to the user.` };

      const done = await applyPriceChange(http, q, changeFields(p), priceMeta(p), s.lineReadDelayMs);
      getShadowRuntime()?.sync.markDirty('ContractServices', lineId);
      const readBack = done.periods.map((x) => { const was = p.periods.find((y) => y.start === x.start)!; return { start: x.start, end: was.end, units: x.units, oldUnitPrice: was.oldUnitPrice, unitPriceNow: x.unitPrice, asPlanned: x.ok, posted: was.posted }; });
      const left = readBack.filter((x) => !x.asPlanned), extra = done.note ? ` But ${done.note}.` : '';
      const base = { change: changeView(p), adjustments: done.adjustments, periods: readBack };
      if (!done.periods.length || (left.length && !onlyPostedLeft(done.periods))) return { result: { status: 'written_not_confirmed', ...base }, message: `Autotask accepted the change for ${name}, but ${left.length ? `these periods don't show ${p.newUnitPrice}: ${left.map((x) => `${x.start} (${x.unitPriceNow})`).join(', ')}` : 'the periods could not be read back'}. Check the contract in Autotask before doing anything else; do not repeat the call.${extra}` };
      if (left.length) return { result: { status: 'written_check_correction', ...base }, message: `${name}: every open period now has ${p.newUnitPrice}. The posted ones (${left.map((x) => x.start).join(', ')}) still show the old price, as expected. Their difference is ${p.correction}, and ${CORRECTION_UNPROVEN}. Do not repeat the call.${extra}` };
      return { result: { status: 'done', ...base }, message: `Changed ${name}: ${summary}. Read back: all ${readBack.length} period(s) have ${p.newUnitPrice}.${correctionText(p)}${extra}` };
    }],

    ['autotask_bulk_adjust_service_price', async (a, ctx) => {
      const st = plans(); if (!st) return noStore;
      const serviceIds = ids(a.serviceIDs); if (!serviceIds.length) return invalid('serviceIDs', 'serviceIDs: one or more service catalog ids.');
      const own = new Map<number, number>();
      for (const x of Array.isArray(a.linePrices) ? a.linePrices : []) {
        const id = ids(x?.contractServiceID)[0], price = given(x?.newUnitPrice) ? Number(x.newUnitPrice) : NaN;
        if (!id || !(price >= 0)) return invalid('linePrices', 'linePrices: [{ contractServiceID, newUnitPrice }].');
        own.set(id, price);
      }
      const req = priceRequest(a, own.size === 0); if ('why' in req) return invalid(req.field, req.why);
      const { q } = await reader();
      const all = await loadPriceLines(q, { serviceIds, activeOnly: true });
      const skip = new Set(ids(a.excludeContractIDs)), dup = duplicateLines(all, req.effectiveDate === 'next_open' ? todayIso() : req.effectiveDate);
      const found: Array<{ c: PriceChange; posted: boolean }> = [], left: Array<Record<string, unknown>> = [];
      const leave = (l: PriceLine, why: string) => left.push({ customer: l.customer, contract: l.contractName, contractID: l.contractId, contractServiceID: l.lineId, why, ...(dup.has(l.lineId) ? { possibleDuplicate: dup.get(l.lineId) } : {}) });
      for (const l of [...all].sort((x, y) => x.customer.localeCompare(y.customer) || x.lineId - y.lineId)) {
        if (skip.has(l.contractId)) { leave(l, 'excluded'); continue; }
        const mine = own.get(l.lineId);
        if (mine == null && req.newUnitPrice == null && req.percent == null) { leave(l, 'no price given for it'); continue; }
        const p = planPriceChange(l, mine != null ? { ...req, newUnitPrice: mine, percent: null } : req);
        if (isProblem(p) && !p.change) leave(l, p.why); else found.push({ c: (isProblem(p) ? p.change! : p), posted: isProblem(p) });
      }
      const missing = [...own.keys()].filter((id) => !all.some((l) => l.lineId === id));
      if (missing.length) return invalid('linePrices', `Not a line of these services on an active contract: ${missing.join(', ')}. No plan was made.`);
      if (!found.length) return { result: { status: 'nothing_to_change', left }, message: `Nothing to change: ${all.length} line(s) on active contracts, none that can take the price${left.length ? ` (${left.slice(0, 5).map((x) => `${x.customer}: ${x.why}`).join('; ')})` : ''}.` };
      await nameInvoices(q, found.map((f) => f.c));
      const rows = found.map((f) => changeRow(f.c, f.posted ? postedWhy(f.c) : null, dup.get(f.c.line.lineId) ?? null));
      const what = req.percent != null ? `${req.percent > 0 ? '+' : ''}${req.percent}%` : req.newUnitPrice != null ? `to ${req.newUnitPrice}` : 'per line';
      const plan = await st.create({ kind: 'contract_price_change', title: `Price ${what}: ${[...new Set(found.map((f) => f.c.line.service))].join(', ')} (${req.effectiveDate})`.slice(0, 200), params: { serviceIds, ...req, excludeContractIDs: [...skip] }, rows, by: who(ctx), supersedeKind: false });
      const table = found.map((f, i) => ({ row: i + 1, ...changeView(f.c), ...(f.posted ? { blocked: rows[i]!.blocked } : {}), ...(dup.has(f.c.line.lineId) ? { possibleDuplicate: dup.get(f.c.line.lineId) } : {}) }));
      const ready = found.filter((f) => !f.posted), net = r2(ready.reduce((t, f) => t + f.c.correction, 0)), dups = table.filter((x) => 'possibleDuplicate' in x).length + left.filter((x) => 'possibleDuplicate' in x).length;
      return { result: { status: 'planned', planId: plan.id, hash: plan.hash, rows: table, left, correctionTotal: net }, message: `Plan ${plan.id} (hash ${plan.hash}), nothing written: ${found.length} line(s), ${ready.length} ready${found.length - ready.length ? `, ${found.length - ready.length} blocked by posted periods` : ''}${net ? `, ${net} in corrections for posted periods` : ''}${left.length ? `, ${left.length} left out` : ''}${dups ? `. ${dups} line(s) may be duplicates: check them before approving` : ''}. Show the user the numbered rows. Then autotask_change_plan_review action=approve for all rows or some, and autotask_change_plan_execute with rows="1" first as a pilot.` };
    }],

    ['autotask_contract_plan_quantity', async (a, ctx) => {
      const st = plans(); if (!st) return noStore;
      const lineId = ids(a.contractServiceID)[0], units = given(a.newUnits) ? Number(a.newUnits) : NaN, effectiveDate = String(a.effectiveDate ?? '').trim();
      if (!lineId) return invalid('contractServiceID', 'contractServiceID: the contract line (autotask_search_contract_services lists them).');
      if (!Number.isInteger(units) || units < 0 || units > 10_000) return invalid('newUnits', 'newUnits: the new total quantity, a whole number (0 ends the line).');
      if (effectiveDate !== 'next_open' && !isRealDate(effectiveDate)) return invalid('effectiveDate', 'effectiveDate: YYYY-MM-DD, or "next_open" for the first period that is not posted. Ask the user.');
      if (given(a.termCharge) && !(TERM_CHARGES as string[]).includes(String(a.termCharge))) return invalid('termCharge', `termCharge: ${TERM_CHARGES.join(' | ')}.`);
      const { q } = await reader();
      const line = (await loadPriceLines(q, { lineIds: [lineId] }))[0];
      if (!line) return { result: { status: 'not_found' }, message: `No contract line ${lineId}.` };
      const r = await quantityRows(q, line, { units, effectiveDate, prorate: a.prorate === true, ...(given(a.termCharge) ? { termCharge: a.termCharge as TermCharge } : {}), billingCodeId: ids(a.billingCodeId)[0] ?? null }, todayIso());
      if ('why' in r) return { result: { status: r.termChoice ? 'term_choice_needed' : 'refused', ...(r.termChoice ? { termChoice: r.termChoice } : {}) }, message: `No plan was made: ${line.customer} / ${line.contractName} / ${line.service}: ${r.why}.` };
      if (!r.rows.length) return { result: { status: 'nothing_to_change' }, message: r.text };
      const plan = await st.create({ kind: 'contract_quantity', title: r.text.slice(0, 200), params: { contractServiceID: lineId, newUnits: units, effectiveDate }, rows: r.rows, by: who(ctx), supersedeKind: false });
      return { result: planView(plan), message: `Plan ${plan.id} (hash ${plan.hash}), nothing written: ${r.text} After the user approves: autotask_change_plan_review action=approve, then autotask_change_plan_execute.` };
    }],
  ];
}
