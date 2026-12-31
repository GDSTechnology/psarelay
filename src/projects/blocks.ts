// Projects from blocks (docs/templates/low-voltage-project.md).
//
// A task exists only if it is a block of work someone logs time on, it holds up other work, or it releases billing.
// Everything smaller is a checklist line in the task's description. One Admin phase runs over the whole project.
// Pure: it answers a plan for autotask_build_project_from_plan / autotask_extend_project and writes nothing.

import { validateBuildPlan, type PlanTask, type ProjectBuildPlan } from '../utils/project-plan.js';
import { ON_SITE, milestoneTag, paymentTag } from './tags.js';

export const BLOCK_KEYS = ['staging', 'siteWalk', 'closet', 'cabling', 'panel', 'network', 'doors', 'cameras', 'speakers', 'tvs', 'systemTest', 'inspections'] as const;
export type BlockKey = (typeof BLOCK_KEYS)[number];
type Ref = BlockKey | 'deposit' | 'plan' | 'weekly' | 'closeOut' | 'payments' | `review${number}` | `paid${number}`;

interface Block { title: string; phase: keyof typeof PHASES; role: string; onSite?: boolean; after: Array<BlockKey | 'deposit' | 'plan'>; checklist: string[] }

const PHASES = { admin: 'Admin', prepare: 'Equipment and preparation', infrastructure: 'Cabling and infrastructure', devices: 'Doors and devices', testing: 'Testing' };

const BLOCKS: Record<BlockKey, Block> = {
  staging: { title: 'Receive and stage equipment', phase: 'prepare', role: 'Warehouse, network', after: ['deposit'], checklist: ['Everything counted and checked for damage, serials recorded', 'Packed and taken to site'] },
  siteWalk: { title: 'Site walk', phase: 'prepare', role: 'Technician', onSite: true, after: ['deposit'], checklist: ['Paths, boxes and work by others checked at every location', 'Pass or fail listed per location, with photos'] },
  closet: { title: 'Closet and rack', phase: 'infrastructure', role: 'Cabling', onSite: true, after: ['plan', 'staging'], checklist: ['Framing is sound; stop and call if it is not', 'Rack and equipment installed, powered through the UPS'] },
  cabling: { title: 'Cabling', phase: 'infrastructure', role: 'Cabling', onSite: true, after: ['plan', 'siteWalk'], checklist: ['Cable is on hand', 'New runs in before walls and ceilings close', 'Both ends labeled', 'Every run passes, results attached'] },
  panel: { title: 'Access control panel', phase: 'infrastructure', role: 'Access control', onSite: true, after: ['staging', 'cabling'], checklist: ['Mounted, batteries and data connected', 'Cables terminated and labeled, powered up'] },
  network: { title: 'Network and Wi-Fi online', phase: 'infrastructure', role: 'Network', onSite: true, after: ['closet', 'cabling'], checklist: ['Switch ports and PoE are enough', 'Every active port works, port list attached'] },
  doors: { title: 'Doors', phase: 'devices', role: 'Access control', onSite: true, after: ['staging', 'cabling'], checklist: ['Hardware checked before wiring, photo before anything is detached', 'Lock, contact and reader wired', 'Free exit always works', 'A lock stays out of service until its required approvals are in hand'] },
  cameras: { title: 'Cameras', phase: 'devices', role: 'Cabling, network', onSite: true, after: ['staging', 'cabling', 'network'], checklist: ['Mounted and aimed, locations recorded', 'Recording storage is enough, playback works', 'Customer approved the views'] },
  speakers: { title: 'Speakers', phase: 'devices', role: 'AV', onSite: true, after: ['staging', 'cabling', 'network'], checklist: ['In place and powered', 'Every speaker plays'] },
  tvs: { title: 'TVs', phase: 'devices', role: 'AV', onSite: true, after: ['staging', 'cabling'], checklist: ['Solid backing checked; stop and call if there is none', 'Mounted, level and working'] },
  systemTest: { title: 'System test', phase: 'testing', role: 'Technician', onSite: true, after: ['panel', 'doors'], checklist: ['Every door tested: valid and invalid badge, relock, contact, forced and held open, free exit', 'Loss of power tested'] },
  inspections: { title: 'Inspections', phase: 'testing', role: 'License holder, technician', onSite: true, after: ['systemTest', 'doors'], checklist: ['Fire alarm release, license holder and city inspections done, results attached'] },
};

const DAILY = ['Photos of all work installed today', 'Photos of any damage, found or caused, with a note (existing damage before work starts)', 'Photo of the area as it was left', 'Waiting time caused by others logged with cause and photo'];

export interface BlockInput { hours?: number; details?: string[]; title?: string }
export interface ItemInput { name: string; quantity?: number; source: 'stock' | 'order' | 'customer'; stage?: boolean }
export interface DrawInput { name: string; milestoneIDs?: number[]; releasedBy: BlockKey[] | 'signing' | 'closeOut'; holds?: BlockKey[] }
export interface ProjectBlocksInput {
  name: string;
  blocks: Partial<Record<BlockKey, BlockInput>>;
  plan?: BlockInput; weekly?: BlockInput; closeOut?: BlockInput;
  items?: ItemInput[];
  draws?: DrawInput[];
  /** Doors right after the closet, before the rest of the cabling. */
  doorsFirst?: boolean;
  /** Labor hours on the quote, to check the split against. */
  quotedHours?: number;
}
export interface TaskRow { ref: string; task: string; phase: string; hours: number; after: string[]; releases?: string[] }
export interface ProjectBlocksResult {
  status: 'ready' | 'needs_input' | 'refused';
  /** What a person must answer before this can be built. */
  questions: string[]; problems: string[]; warnings: string[];
  totalHours: number; tasks: TaskRow[]; plan?: ProjectBuildPlan;
}

const PRICE = /(?:\$|USD\s?)\s?\d/i;
const list = (a: string[]): string => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);
/** Autotask numbers tasks itself: a number typed into the title ("1.1 Order equipment") would clash with it. */
const unnumbered = (title: string): string => title.replace(/^\s*\d+(?:\.\d+)+[.):]?\s+/, '').trim();
const checks = (lines: string[]): string => lines.map((l) => `- [ ] ${l}`).join('\n');

/** The if/then rules for items, as checklist lines: one line per kind, never one task per item. */
export function itemLines(items: ItemInput[]): string[] {
  const of = (f: (i: ItemInput) => boolean) => items.filter(f).map((i) => (i.quantity != null ? `${i.quantity} x ${i.name}` : i.name)).join(', ');
  const stock = of((i) => i.source === 'stock'), order = of((i) => i.source === 'order'), customer = of((i) => i.source === 'customer'), stage = of((i) => i.stage === true);
  return [
    ...(stock ? [`In stock, set aside: ${stock}`] : []),
    ...(order ? [`Ordered, check in when it arrives: ${order}`] : []),
    ...(customer ? [`From the customer, count, photograph the boxes and report damage the same day: ${customer}`] : []),
    ...(stage ? [`Set up and test at our office before it goes to site: ${stage}`, 'Temporary remote access removed after staging'] : []),
  ];
}

/** Drop links that another link already implies (A→B→C needs no A→C). */
function reduceLinks(after: Map<string, string[]>): void {
  const reaches = (from: string, to: string, seen = new Set<string>()): boolean => {
    if (seen.has(from)) return false;
    seen.add(from);
    return (after.get(from) ?? []).some((p) => p === to || reaches(p, to, seen));
  };
  for (const [ref, preds] of after) after.set(ref, preds.filter((p) => !preds.some((q) => q !== p && reaches(q, p))));
}

export function planFromBlocks(input: ProjectBlocksInput): ProjectBlocksResult {
  const questions: string[] = [], problems: string[] = [], warnings: string[] = [];
  const given = (input.blocks ?? {}) as Record<string, BlockInput>;
  const unknown = Object.keys(given).filter((k) => !(BLOCK_KEYS as readonly string[]).includes(k));
  if (unknown.length) problems.push(`Unknown block(s): ${unknown.join(', ')}. Use: ${BLOCK_KEYS.join(', ')}.`);
  const has = new Set<string>(BLOCK_KEYS.filter((k) => given[k] != null || (k === 'staging' && !!input.items?.length)));
  if (!String(input.name ?? '').trim()) problems.push('name is required.');
  if (!has.size) problems.push('Give at least one work block.');

  const tasks: PlanTask[] = [], after = new Map<string, string[]>(), releases = new Map<string, string[]>();
  const add = (ref: Ref, phase: keyof typeof PHASES, rawTitle: string, role: string, lines: string[], preds: string[], o: { hours?: number | undefined; needHours?: boolean; onSite?: boolean | undefined; tags?: string[] } = {}) => {
    const title = unnumbered(rawTitle);
    const bad = o.hours != null && !(Number.isFinite(Number(o.hours)) && Number(o.hours) >= 0);
    if (bad) problems.push(`Hours for "${title}" must be 0 or more.`);
    else if (o.needHours && o.hours == null) questions.push(`How many hours does the quote give for "${title}"?`);
    if (PRICE.test([title, ...lines].join('\n'))) problems.push(`"${title}" contains a price. Technicians read these tasks, so prices don't belong in them.`);
    const description = [`Role: ${role}`, checks(lines), ...(o.onSite ? [`End of each day on site:\n${checks(DAILY)}`] : []), [...(o.onSite ? [ON_SITE] : []), ...(o.tags ?? [])].join(' ')].filter(Boolean).join('\n\n');
    if (description.length > 8000) problems.push(`The checklist of "${title}" is too long for Autotask (${description.length} of 8000 characters).`);
    tasks.push({ ref, title, phaseRef: phase, estimatedHours: bad ? 0 : Number(o.hours ?? 0), description });
    after.set(ref, [...new Set(preds)]);
  };
  // A block that isn't in the job passes on what it was waiting for.
  const resolve = (keys: string[]): string[] => keys.flatMap((k) => (!(k in BLOCKS) || has.has(k) ? [k] : resolve(BLOCKS[k as BlockKey].after)));

  // Draws released by the same work share one review.
  const draws = input.draws ?? [];
  const reviews = new Map<string, { ref: Ref; blocks: BlockKey[]; draws: DrawInput[] }>();
  const holds = new Map<string, string[]>();
  for (const d of draws) {
    const named = [...(Array.isArray(d.releasedBy) ? d.releasedBy : []), ...(d.holds ?? [])];
    const missing = named.filter((k) => !has.has(k));
    if (missing.length) problems.push(`Draw "${d.name}" names work that isn't in this job: ${missing.join(', ')}.`);
    if (!Array.isArray(d.releasedBy) && d.releasedBy !== 'signing' && d.releasedBy !== 'closeOut') { problems.push(`Draw "${d.name}": releasedBy is a list of blocks, "signing" or "closeOut".`); continue; }
    if (Array.isArray(d.releasedBy) && !d.releasedBy.length) { problems.push(`Draw "${d.name}": name the work that releases it.`); continue; }
    if (d.releasedBy !== 'signing' && !d.milestoneIDs?.length) questions.push(`Which contract milestone is draw "${d.name}"? Without its id, finishing the work can't release the billing.`);
    if (Array.isArray(d.releasedBy)) {
      const key = [...d.releasedBy].sort().join('+');
      const r = reviews.get(key) ?? { ref: `review${reviews.size + 1}` as Ref, blocks: d.releasedBy, draws: [] };
      r.draws.push(d); reviews.set(key, r);
    }
  }
  const seenIds = draws.flatMap((d) => d.milestoneIDs ?? []);
  const twice = [...new Set(seenIds.filter((x, i) => seenIds.indexOf(x) !== i))];
  if (twice.length) problems.push(`Milestone ${twice.join(', ')} is on more than one draw.`);
  if (!draws.length) warnings.push('No payment draws given, so no review releases billing. Fine for a small job billed at the end; otherwise add them.');

  const tagsOf = (ds: DrawInput[]) => ds.flatMap((d) => (d.milestoneIDs ?? []).map(milestoneTag));

  add('deposit', 'admin', 'Signed and deposit received', 'Accounting', ['Signed quote is attached', 'Deposit is paid', 'Project lead is told'], []);
  add('plan', 'admin', input.plan?.title ?? 'Plan and get site ready', 'Project lead', input.plan?.details ?? ['Plans approved by the customer', 'Permit issued, or confirmed not needed', 'Access, power and work by others confirmed', 'Install dates confirmed'], ['deposit'], { hours: input.plan?.hours, needHours: true });
  if (input.weekly) add('weekly', 'admin', input.weekly.title ?? 'Weekly coordination', 'Project lead', input.weekly.details ?? ['One update each week: done, next, open items'], ['deposit'], { hours: input.weekly.hours, needHours: true });

  let n = 0;
  for (const r of reviews.values()) {
    const names = r.blocks.filter((k) => has.has(k)).map((k) => unnumbered(given[k]?.title ?? BLOCKS[k].title).toLowerCase());
    add(r.ref, 'admin', `Review: ${list(names)}`, 'Reviewer', ['Is the work done?', 'Are there photos for every day on site?', 'Is any damage noted, and does someone own it?', `Yes to all: complete this task. That releases ${list(r.draws.map((d) => `"${d.name}"`))} for billing`], resolve(r.blocks), { tags: tagsOf(r.draws) });
    releases.set(r.ref, r.draws.map((d) => d.name));
  }
  for (const d of draws.filter((x) => x.holds?.length && (!Array.isArray(x.releasedBy) || x.releasedBy.length))) {
    const ref = `paid${++n}` as Ref;
    const by = Array.isArray(d.releasedBy) ? reviews.get([...d.releasedBy].sort().join('+'))!.ref : d.releasedBy === 'signing' ? 'deposit' : 'closeOut';
    add(ref, 'admin', `Payment received: ${d.name}`, 'Accounting', [`"${d.name}" is paid`, 'Project lead is told: the next work can start'], [by], { tags: (d.milestoneIDs ?? []).map(paymentTag) });
    for (const k of d.holds!) holds.set(k, [...(holds.get(k) ?? []), ref]);
  }

  for (const k of BLOCK_KEYS.filter((x) => has.has(x))) {
    const b = BLOCKS[k], g = given[k] ?? {};
    const base = k === 'doors' && input.doorsFirst ? ['staging', 'closet', 'plan'] : b.after;
    const lines = [...(k === 'staging' ? itemLines(input.items ?? []) : []), ...(g.details?.length ? g.details : []), ...b.checklist];
    add(k, b.phase, g.title ?? b.title, b.role, lines, [...resolve([...base]), ...(holds.get(k) ?? [])], { hours: g.hours, needHours: true, onSite: b.onSite });
  }

  // Close out waits for every review and for work no one else waits for. Inspections by others never hold it up.
  const waitedFor = new Set([...after.values()].flat());
  const loose = tasks.map((t) => t.ref).filter((r) => !waitedFor.has(r) && r !== 'weekly' && !r.startsWith('paid'));
  const ends = loose.flatMap((r) => (r === 'inspections' ? after.get(r) ?? [] : [r]));
  const closing = draws.filter((d) => d.releasedBy === 'closeOut');
  add('closeOut', 'admin', input.closeOut?.title ?? 'Test, walkthrough and close out', 'Project lead', [...(input.closeOut?.details ?? ['Final test done, photos and serials saved', 'Walkthrough done, punch list fixed', 'Open items by others listed', 'Customer accepted in writing', 'Service desk told, warranty start recorded']), ...(closing.length ? [`All done: complete this task. That releases ${list(closing.map((d) => `"${d.name}"`))} for billing`] : [])], ends.length ? ends : ['plan'], { hours: input.closeOut?.hours, needHours: true, tags: tagsOf(closing) });
  if (closing.length) releases.set('closeOut', closing.map((d) => d.name));
  if (draws.length) add('payments', 'admin', 'Payment draws', 'Accounting', draws.map((d) => `${d.name}: invoiced, paid`), ['deposit']);

  reduceLinks(after);
  for (const t of tasks) { const p = after.get(t.ref) ?? []; if (p.length) t.predecessors = p; }

  const used = new Set(tasks.map((t) => t.phaseRef));
  const plan: ProjectBuildPlan = { name: input.name, phases: (Object.keys(PHASES) as Array<keyof typeof PHASES>).filter((p) => used.has(p)).map((p) => ({ ref: p, title: PHASES[p] })), tasks };
  const v = validateBuildPlan(plan);
  if (!problems.length) problems.push(...v.errors);
  const totalHours = Math.round(tasks.reduce((a, t) => a + t.estimatedHours, 0) * 100) / 100;
  if (input.quotedHours != null && !questions.length && Math.abs(totalHours - input.quotedHours) > 0.01) questions.push(`The blocks add up to ${totalHours} hours, but the quote says ${input.quotedHours}. Which block is off?`);
  if (tasks.length > 15) warnings.push(`${tasks.length} tasks is a lot. Consider merging reviews.`);
  const title = new Map(tasks.map((t) => [t.ref, t.title]));
  const rows = tasks.map((t): TaskRow => ({ ref: t.ref, task: t.title, phase: PHASES[t.phaseRef as keyof typeof PHASES], hours: t.estimatedHours, after: (t.predecessors ?? []).map((p) => title.get(p) ?? p), ...(releases.has(t.ref) ? { releases: releases.get(t.ref)! } : {}) }));
  const status = problems.length ? 'refused' : questions.length ? 'needs_input' : 'ready';
  return { status, questions, problems, warnings, totalHours, tasks: rows, ...(status === 'refused' ? {} : { plan }) };
}
