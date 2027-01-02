/**
 * Opportunity close (#20 §7): pure helpers for autotask_close_opportunity.
 *
 * Opportunity status, win reason and loss reason are tenant picklists, so values are resolved by LABEL from
 * live field info, never hard-coded. Autotask's stock statuses are Active / Lost / Closed / Implemented
 * ("Closed" = won, "Implemented" = won and delivered); a tenant may rename them, so a few common labels are
 * tried and an unknown one returns the choices.
 */
import type { PicklistValue } from '../services/picklist.cache';
import { activeChoices, matchPicklist, type PicklistChoice } from './staff-tools';

export type Outcome = 'won' | 'lost';

const WON_LABELS = ['closed', 'won', 'closed won', 'closed - won', 'closed/won'];
const LOST_LABELS = ['lost', 'closed lost', 'closed - lost', 'closed/lost'];
/** Statuses that already mean "won" — closing a won opportunity again writes nothing. */
const ALREADY_WON = [...WON_LABELS, 'implemented'];

export type StatusPick = { ok: true; value: number; label: string } | { ok: false; error: string; choices: PicklistChoice[] };

/** The status to set for an outcome: an explicit `override` (id or label), else the first stock label present. */
export function pickOutcomeStatus(values: PicklistValue[] | undefined, outcome: Outcome, override?: string | number): StatusPick {
  const choices = activeChoices(values);
  if (override != null && String(override).trim() !== '') {
    const m = matchPicklist(values, override);
    return m.ok ? { ok: true, value: m.value, label: m.label } : { ok: false, error: `Unknown opportunity status "${override}".`, choices };
  }
  for (const want of outcome === 'won' ? WON_LABELS : LOST_LABELS) {
    const hit = choices.find((c) => c.label.trim().toLowerCase() === want);
    if (hit) return { ok: true, ...hit };
  }
  return { ok: false, error: `No "${outcome === 'won' ? 'Closed' : 'Lost'}" opportunity status in this tenant — pass status with the label to use.`, choices };
}

/** Most specific first: a tenant with both "Closed" and "Closed Won" stages means the second one. */
const WON_STAGES = ['closed won', 'closed - won', 'closed/won', 'won', 'closed'];
const LOST_STAGES = ['closed lost', 'closed - lost', 'closed/lost', 'lost'];
/** "Stage 5 Closed", "Stage 5: Closed" and "5. Closed" all read as "closed". */
const stageName = (label: string) => label.trim().toLowerCase().replace(/^(?:stage\s*)?\d+\s*[-:.)]?\s*/, '').replace(/\s+/g, ' ');

/** The sales stage a closed deal belongs in, by label; null when the tenant has no such stage, or has two alike. */
export function pickOutcomeStage(values: PicklistValue[] | undefined, outcome: Outcome): { value: number; label: string } | null {
  const stages = activeChoices(values);
  for (const want of outcome === 'won' ? WON_STAGES : LOST_STAGES) {
    const hits = stages.filter((c) => stageName(c.label) === want);
    if (hits.length) return hits.length === 1 ? hits[0]! : null;
  }
  return null;
}

/** Is the opportunity's current status already the outcome? (Won also counts "Implemented".) */
export function alreadyAt(values: PicklistValue[] | undefined, current: unknown, outcome: Outcome, target: number): boolean {
  if (current == null || current === '') return false;
  if (Number(current) === target) return true;
  const label = (values ?? []).find((v) => Number(v.value) === Number(current))?.label?.trim().toLowerCase();
  return !!label && (outcome === 'won' ? ALREADY_WON : LOST_LABELS).includes(label);
}

/** YYYY-MM-DD → the datetime Autotask stores for a close date. Noon UTC keeps the same calendar day in every US/EU zone. */
export function closeDateTime(day: string): string {
  return `${day}T12:00:00Z`;
}

/** Projects.projectType and status (system values). */
const PROPOSAL = 2, TEMPLATE = 3, BASELINE = 8, COMPLETE = 5;
export interface LinkedProject { id: number; projectName?: string | null; projectType?: number | null; status?: number | null; startDateTime?: string | null; projectLeadResourceID?: number | null }
/** Planned before the deal was won and not live yet. A completed proposal was finished as it is. */
export const isOpenProposal = (p: { projectType?: number | null | undefined; status?: unknown }): boolean => Number(p.projectType) === PROPOSAL && Number(p.status) !== COMPLETE;

export type DeliveryPick =
  | { kind: 'none' } | { kind: 'exists'; project: LinkedProject } | { kind: 'go_live'; project: LinkedProject } | { kind: 'invalid'; error: string };

/** What a won deal does with the projects already linked to it: reuse the live one, take its proposal live, or ask. */
export function pickDeliveryProject(linked: LinkedProject[], projectID?: number | undefined): DeliveryPick {
  const own = linked.filter((p) => ![TEMPLATE, BASELINE].includes(Number(p.projectType)));
  const list = (ps: LinkedProject[]) => ps.map((p) => `${p.id} "${p.projectName ?? ''}"`).join(', ');
  if (projectID != null) {
    const p = own.find((x) => Number(x.id) === Number(projectID));
    if (!p) return { kind: 'invalid', error: `Project ${projectID} is not linked to this opportunity${own.length ? ` (linked: ${list(own)})` : ''}. Link it first with autotask_link_to_opportunity.` };
    return Number(p.projectType) === PROPOSAL ? { kind: 'go_live', project: p } : { kind: 'exists', project: p };
  }
  const live = own.find((p) => Number(p.projectType) !== PROPOSAL);
  if (live) return { kind: 'exists', project: live };
  const open = own.filter(isOpenProposal);
  if (open.length > 1) return { kind: 'invalid', error: `${open.length} proposal projects are linked to this opportunity: ${list(open)}. Pass projectID with the one to take live.` };
  if (open[0]) return { kind: 'go_live', project: open[0] };
  return own[0] ? { kind: 'exists', project: own[0] } : { kind: 'none' };
}
