// Tell accounting when a contract change reaches months that are already posted.
//
// Autotask bills an adjustment of a posted period as a separate item, which waits in Approve & Post until someone posts it.
// The API can neither post it nor see it waiting, so without a word to accounting it is easily missed. Runs after every
// tool call that wrote a contract adjustment, whichever tool it was (also raw requests and change plans): an alert, plus a
// To-Do on the customer for the person set as accounting. Changes that only touch open periods tell nobody.

import type { NotifyEvent } from '../services/notifier.js';
import type { OperationAdjustment } from '../utils/operation-context.js';
import { resolveFollowupDue } from '../utils/sales-followup.js';
import { ADJUSTMENTS, type AdjustmentSpec, type QueryFn } from './contract-io.js';

const day = (d: unknown) => String(d ?? '').slice(0, 10);
const id = (v: unknown): number | null => { const n = v == null || v === '' ? NaN : Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
const uniq = <T>(xs: T[]) => [...new Set(xs)];

export interface PostedChange { contractId: number; what: string[]; posted: string[]; /** false: the periods could not be read, so they may be posted */ checked: boolean }

function describe(a: OperationAdjustment, service: string): string {
  const units = Number(a.fields.unitChange ?? 0), price = a.fields.adjustedUnitPrice;
  return `${service}: ${[units ? `${units > 0 ? '+' : ''}${units} unit(s)` : '', price != null ? `price ${price}` : ''].filter(Boolean).join(', ') || 'changed'} from ${day(a.fields.effectiveDate)}`;
}

/** The posted periods one adjustment reaches. */
async function postedPeriods(q: QueryFn, a: OperationAdjustment, spec: AdjustmentSpec, lineId: number | null, contractId: number): Promise<string[]> {
  // A new line has nothing posted itself; the months its contract was already billed for are the ones to run again.
  const scope = lineId ? { op: 'eq', field: spec.lineField, value: lineId } : { op: 'eq', field: 'contractID', value: contractId };
  const periods = (await q<Record<string, unknown>>(spec.units, [scope, { op: 'gte', field: 'endDate', value: day(a.fields.effectiveDate) }], { maxRecords: 2000, includeFields: ['id', 'startDate', 'endDate', 'approveAndPostDate'], noCache: true }))
    .map((p) => ({ start: day(p.startDate), end: day(p.endDate), posted: !!p.approveAndPostDate }));
  if (!periods.length) return [];
  // The adjustment may have opened the period again, so what was billed counts too.
  const billed = (await q<Record<string, unknown>>('BillingItems', [scope, { op: 'gte', field: 'itemDate', value: periods.map((p) => p.start).sort()[0]! }], { maxRecords: 2000, includeFields: ['id', 'itemDate', 'billingItemType'], noCache: true }))
    .filter((b) => Number(b.billingItemType) === 6).map((b) => day(b.itemDate));
  return uniq(periods.filter((p) => p.posted || billed.some((d) => d >= p.start && d <= p.end)).map((p) => `${p.start} to ${p.end}`)).sort();
}

/** The adjustments that reach posted periods, one entry per contract. A failed check counts as "may be posted". */
export async function findPostedChanges(q: QueryFn, adjustments: OperationAdjustment[]): Promise<PostedChange[]> {
  const byContract = new Map<number, PostedChange>();
  for (const a of adjustments) {
    const spec = ADJUSTMENTS[a.entity]; if (!spec) continue;
    const lineId = id(a.fields[spec.lineField]);
    let contractId = id(a.fields.contractID), posted: string[] = [], checked = true;
    try {
      if (!contractId && lineId) contractId = id((await q<Record<string, unknown>>(spec.line, [{ op: 'eq', field: 'id', value: lineId }], { maxRecords: 1, includeFields: ['id', 'contractID'] }))[0]?.contractID);
      if (!contractId) continue;
      posted = await postedPeriods(q, a, spec, lineId, contractId);
    } catch { checked = false; }
    if (!contractId || (checked && !posted.length)) continue;
    const refId = id(a.fields[spec.refField]);
    const ref = refId ? (await q<Record<string, unknown>>(spec.kind === 'bundle' ? 'ServiceBundles' : 'Services', [{ op: 'eq', field: 'id', value: refId }], { maxRecords: 1, includeFields: ['id', 'name'] }).catch(() => []))[0] : undefined;
    const c = byContract.get(contractId) ?? byContract.set(contractId, { contractId, what: [], posted: [], checked: true }).get(contractId)!;
    c.what = uniq([...c.what, describe(a, String(ref?.name ?? 'A service'))]); c.posted = uniq([...c.posted, ...posted]).sort(); c.checked &&= checked;
  }
  return [...byContract.values()];
}

export interface FlagDeps {
  q: QueryFn;
  notify: (e: NotifyEvent) => void;
  /** The person who posts billing; 0 = not set. */
  accountingResourceId: number;
  timeZone: string;
  createTodo: (t: { companyID: number; contractID: number; assignedToResourceID: number; activityDescription: string; startDateTime: string; endDateTime: string }) => Promise<number>;
}
export interface AccountingFlag { contractID: number; customer: string; contract: string; postedPeriods: string[]; toDo: 'created' | 'already_open' | 'failed' | 'no_person_set'; toDoID?: number }

/** Flag every posted-month change of a tool call. null = nothing posted was touched. Never throws: the write is already done. */
export async function flagPostedChanges(d: FlagDeps, adjustments: OperationAdjustment[]): Promise<{ flags: AccountingFlag[]; text: string } | null> {
  const found = await findPostedChanges(d.q, adjustments);
  if (!found.length) return null;
  const flags: AccountingFlag[] = [];
  for (const f of found) {
    const contract = (await d.q<Record<string, unknown>>('Contracts', [{ op: 'eq', field: 'id', value: f.contractId }], { maxRecords: 1, includeFields: ['id', 'contractName', 'companyID'] }).catch(() => []))[0];
    const companyId = contract?.companyID == null ? null : Number(contract.companyID); // 0 is the tenant's own company
    const company = companyId == null ? undefined : (await d.q<Record<string, unknown>>('Companies', [{ op: 'eq', field: 'id', value: companyId }], { maxRecords: 1, includeFields: ['id', 'companyName'] }).catch(() => []))[0];
    const customer = String(company?.companyName ?? 'Unknown customer'), name = String(contract?.contractName ?? `contract ${f.contractId}`);
    const months = f.checked ? `Already posted: ${f.posted.join('; ')}.` : `${f.posted.length ? `Already posted: ${f.posted.join('; ')}. ` : ''}Whether (more) months are already posted could not be checked.`;
    const text = `Run Approve & Post again for "${name}": it was changed after posting. ${f.what.join('; ')}. ${months} Look for the correction under recurring services and post it. If there is none, which can happen when only the price changed, bill or credit the difference separately.`;
    const flag: AccountingFlag = { contractID: f.contractId, customer, contract: name, postedPeriods: f.posted, toDo: 'no_person_set' };
    if (d.accountingResourceId > 0) {
      flag.toDo = 'failed';
      try {
        const open = (await d.q<Record<string, unknown>>('CompanyToDos', [{ op: 'eq', field: 'contractID', value: f.contractId }, { op: 'eq', field: 'assignedToResourceID', value: d.accountingResourceId }, { op: 'notExist', field: 'completedDate' } as never], { maxRecords: 100, includeFields: ['id', 'activityDescription'], noCache: true }))
          .find((t) => String(t.activityDescription ?? '').trim() === text);
        const due = resolveFollowupDue({ timeZone: d.timeZone });
        if (open) { flag.toDo = 'already_open'; flag.toDoID = Number(open.id); }
        else if (companyId != null && due.ok) {
          flag.toDoID = await d.createTodo({ companyID: companyId, contractID: f.contractId, assignedToResourceID: d.accountingResourceId, activityDescription: text, startDateTime: due.start, endDateTime: due.end });
          flag.toDo = 'created';
        }
      } catch { /* the alert and the answer still say it */ }
    }
    d.notify({
      type: 'billing.repost_needed', severity: 'warning', title: `Approve & Post again: ${customer}`.slice(0, 240), detail: text,
      fields: { customer, contract: name, posted: f.posted.join('; ') || 'could not be checked' }, dedupeKey: `billing.repost_needed:${f.contractId}:${text}`,
    });
    flags.push(flag);
  }
  const told = flags.filter((f) => f.toDo === 'created' || f.toDo === 'already_open'), not = flags.filter((f) => !told.includes(f));
  const names = (xs: AccountingFlag[]) => xs.map((f) => `${f.customer} / ${f.contract}${f.postedPeriods.length ? ` (${f.postedPeriods.join('; ')})` : ''}`).join(', ');
  return {
    flags,
    text: [
      'This reached months that are already posted, so Approve & Post has to be run again.',
      told.length ? `Accounting has a To-Do for: ${names(told)}.` : '',
      not.length ? `No To-Do was made for: ${names(not)}${not.some((f) => f.toDo === 'failed') ? ' (it could not be created)' : ' (no accounting person is set in the console under Settings)'}. Tell the user to let accounting know.` : '',
    ].filter(Boolean).join(' '),
  };
}
