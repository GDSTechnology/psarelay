// Contract milestones: what may be changed, and the checks before a write.
//
// Autotask writes milestones only under their contract: POST / PATCH /Contracts/{id}/Milestones. The top-level
// /ContractMilestones has no POST, PUT or PATCH (Autotask's Swagger, 2026-12-26; PUT answered 405 live).

import { formatChoices, matchPicklist } from './staff-tools.js';

/** The fields Autotask lets a caller change (contractID is set at creation only). */
export const MILESTONE_FIELDS = ['title', 'description', 'amount', 'dateDue', 'status', 'billingCodeID', 'isInitialPayment'] as const;

/** Used when the live status list can't be read. */
const STATUSES = [{ value: '1', label: 'In Progress' }, { value: '2', label: 'Ready to Bill' }, { value: '3', label: 'Billed' }];
type Statuses = Array<{ value: string; label: string; isActive?: boolean }>;
type Row = Record<string, any>;

/** A change that must not be made; nothing was written. */
export class MilestoneRefused extends Error {}

const isBilled = (label: string): boolean => label.trim().toLowerCase() === 'billed';
const labelOf = (all: Statuses, id: unknown): string => all.find((v) => Number(v.value) === Number(id))?.label ?? String(id);

/** The writable fields given, with the status resolved from its id or name. Refuses "Billed": posting sets that. */
export function milestoneFields(input: Row, live: Statuses | undefined): Row {
  const all = live?.length ? live : STATUSES;
  const out: Row = {};
  for (const k of MILESTONE_FIELDS) if (input[k] !== undefined) out[k] = input[k];
  const named = input.statusName != null && String(input.statusName).trim() !== '';
  if (named || out.status != null) {
    const pick = (v: string | number) => {
      const m = matchPicklist(all as Parameters<typeof matchPicklist>[0], v);
      if (!m.ok) throw new MilestoneRefused(`Unknown milestone status "${v}". Choices: ${formatChoices(m.choices)}. Nothing was changed.`);
      return m;
    };
    const m = pick(named ? String(input.statusName) : out.status);
    if (named && out.status != null && pick(out.status).value !== m.value) throw new MilestoneRefused(`status ${out.status} and statusName "${input.statusName}" are not the same status. Give one of them. Nothing was changed.`);
    if (isBilled(m.label)) throw new MilestoneRefused('A milestone can\'t be set to Billed by hand: Autotask sets that when it is posted. Use "Ready to Bill". Nothing was changed.');
    out.status = m.value;
  }
  return out;
}

export interface MilestoneChange { field: string; before: unknown; after: unknown }
export interface MilestoneView { id: number; contractID: number; title: string; amount: number; dateDue: string | null; status: string }

export const milestoneView = (r: Row, live: Statuses | undefined): MilestoneView => ({
  id: Number(r.id), contractID: Number(r.contractID), title: String(r.title ?? ''), amount: Number(r.amount ?? 0),
  dateDue: r.dateDue ? String(r.dateDue).slice(0, 10) : null, status: labelOf(live?.length ? live : STATUSES, r.status),
});

/** What an update would send and change. Refuses a milestone that is already billed, and an update of nothing. */
export function planMilestoneUpdate(before: Row, input: Row, live: Statuses | undefined): { fields: Row; milestone: MilestoneView; changes: MilestoneChange[] } {
  const all = live?.length ? live : STATUSES;
  const milestone = milestoneView(before, live);
  if (isBilled(milestone.status)) throw new MilestoneRefused(`Milestone "${milestone.title}" is already billed, so it can't be changed. Nothing was changed.`);
  const fields = milestoneFields(input, live);
  if (!Object.keys(fields).length) throw new MilestoneRefused('Nothing to update: give at least one field to change.');
  return { fields, milestone, changes: milestoneChanges(before, fields, all) };
}

const same = (field: string, a: unknown, b: unknown): boolean =>
  field === 'dateDue' ? String(a ?? '').slice(0, 10) === String(b ?? '').slice(0, 10)
    : typeof b === 'number' ? a != null && Number(a) === b
      : (a ?? '') === (b ?? '');

/** The given fields whose value differs from the record, statuses by name. */
export function milestoneChanges(before: Row, fields: Row, live?: Statuses): MilestoneChange[] {
  const all = live?.length ? live : STATUSES;
  const show = (f: string, v: unknown) => (f === 'status' ? labelOf(all, v) : f === 'dateDue' && v ? String(v).slice(0, 10) : v ?? null);
  return Object.keys(fields).filter((f) => !same(f, before[f], fields[f])).map((f) => ({ field: f, before: show(f, before[f]), after: show(f, fields[f]) }));
}

export const changesText = (c: MilestoneChange[]): string =>
  c.length ? c.map((x) => `${x.field} ${x.before ?? 'empty'} → ${x.after ?? 'empty'}`).join(', ') : 'nothing (it already has these values)';
