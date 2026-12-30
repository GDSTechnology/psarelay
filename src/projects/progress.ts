// Where a project stands: what can start, what is blocked and why, which reviews may release billing, and which
// payment draws were invoiced and paid. Reads only; releasing is in release.ts.
//
// The chain is all in Autotask: review task → [MILESTONE-ID] → ContractMilestones → BillingItems.milestoneID →
// Invoices.paidDate. Amounts are before tax: tax is settled in the accounting system.

import type { AutotaskService } from '../services/autotask.service.js';
import { defaultTimeZone } from '../utils/timezone.js';
import { isOnSite, milestoneIds, paymentIds } from './tags.js';

type Row = Record<string, any>;
export type ProjectService = Pick<AutotaskService, 'httpClient' | 'getProject' | 'resolveTaskStatusId' | 'searchTaskAttachments' | 'updateContractMilestone'>;

const IN_PROGRESS = 1, READY = 2, BILLED = 3; // ContractMilestones.status, read live 2026-12-30
const day = (v: unknown): string => String(v ?? '').slice(0, 10);
/** The day an instant falls on where the work is done. */
export const localDay = (v: unknown, tz = defaultTimeZone()): string => {
  const d = new Date(String(v ?? ''));
  return Number.isNaN(d.getTime()) ? '' : new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
};
export const isPhoto = (a: Row): boolean => /^image\//i.test(String(a.contentType ?? '')) || /\.(jpe?g|png|heic|heif|webp|gif)$/i.test(String(a.fullPath ?? a.title ?? ''));

export interface PhotoGap { taskID: number; task: string; days: string[] }
export interface Review {
  taskID: number; task: string; complete: boolean; completedBy: number | null;
  milestones: Array<{ id: number; title: string; amount: number; status: 'in progress' | 'ready to bill' | 'billed' | 'unknown' }>;
  /** True when completing (or having completed) this task may release its milestones. */
  releasable: boolean;
  /** Why not, in words. */
  holds: string[];
  photoGaps: PhotoGap[];
}
export interface Draw { milestoneID: number | null; name: string; amount: number; state: 'waiting for work' | 'ready to bill' | 'billed, no invoice yet' | 'invoiced' | 'overdue' | 'paid'; releasedBy: string | null; invoice: string | null; invoiceDate: string | null; dueDate: string | null; paidDate: string | null }
export interface ProjectProgress {
  project: { id: number; name: string; contractID: number | null };
  tasks: { total: number; complete: number };
  ready: Array<{ taskID: number; task: string; note?: string }>;
  blocked: Array<{ taskID: number; task: string; waitsFor: string[] }>;
  reviews: Review[]; draws: Draw[]; warnings: string[];
}

interface State { project: Row; tasks: Row[]; done: (t: Row) => boolean; preds: Map<number, number[]>; milestones: Map<number, Row> }

async function load(s: ProjectService, projectID: number): Promise<State> {
  const http = await s.httpClient();
  const project = await s.getProject(projectID) as Row | null;
  if (!project) throw new Error(`Project ${projectID} was not found.`);
  const [tasks, complete] = await Promise.all([
    http.query<Row>('Tasks', [{ op: 'eq', field: 'projectID', value: projectID }], { maxRecords: 5000, noCache: true, includeFields: ['id', 'title', 'description', 'status', 'projectID', 'completedByResourceID', 'completedDateTime'] }),
    s.resolveTaskStatusId('Complete'),
  ]);
  if (complete == null) throw new Error('The "Complete" task status could not be read, so progress is unknown.');
  const ids = tasks.map((t) => Number(t.id)), preds = new Map<number, number[]>();
  for (let i = 0; i < ids.length; i += 200) {
    const rows = await http.query<Row>('TaskPredecessors', [{ op: 'in', field: 'successorTaskID', value: ids.slice(i, i + 200) }], { maxRecords: 5000, noCache: true });
    for (const r of rows) preds.set(Number(r.successorTaskID), [...(preds.get(Number(r.successorTaskID)) ?? []), Number(r.predecessorTaskID)]);
  }
  const wanted = new Set(tasks.flatMap((t) => [...milestoneIds(t.description), ...paymentIds(t.description)]));
  const milestones = new Map<number, Row>();
  const keep = (rows: Row[]) => rows.forEach((m) => milestones.set(Number(m.id), m));
  if (project.contractID != null) keep(await http.query<Row>('ContractMilestones', [{ op: 'eq', field: 'contractID', value: Number(project.contractID) }], { maxRecords: 500, noCache: true }));
  const other = [...wanted].filter((id) => !milestones.has(id));
  if (other.length) keep(await http.query<Row>('ContractMilestones', [{ op: 'in', field: 'id', value: other }], { maxRecords: 500, noCache: true }));
  return { project, tasks, done: (t) => Number(t.status) === complete, preds, milestones };
}

/** Every task a task waits for, directly or through others. */
function upstream(id: number, preds: Map<number, number[]>): number[] {
  const seen = new Set<number>(), todo = [...(preds.get(id) ?? [])];
  while (todo.length) { const x = todo.pop()!; if (x === id || seen.has(x)) continue; seen.add(x); todo.push(...(preds.get(x) ?? [])); }
  return [...seen];
}

/** Days with time on an on-site task and no photo from that day, on the task or on one of that day's time entries. */
async function photoGaps(s: ProjectService, tasks: Row[]): Promise<PhotoGap[]> {
  if (!tasks.length) return [];
  const http = await s.httpClient();
  const time = await http.query<Row>('TimeEntries', [{ op: 'in', field: 'taskID', value: tasks.map((t) => Number(t.id)) }], { maxRecords: 5000, noCache: true, includeFields: ['id', 'taskID', 'dateWorked', 'hoursWorked'] });
  const out: PhotoGap[] = [];
  for (const t of tasks) {
    const mine = time.filter((e) => Number(e.taskID) === Number(t.id) && Number(e.hoursWorked ?? 0) > 0);
    if (!mine.length) continue;
    const have = new Set((await s.searchTaskAttachments(Number(t.id))).filter(isPhoto).map((a) => localDay(a.attachDate)));
    const days: string[] = [];
    for (const d of [...new Set(mine.map((e) => day(e.dateWorked)))].sort()) {
      if (have.has(d)) continue;
      const onEntries = (await Promise.all(mine.filter((e) => day(e.dateWorked) === d).map((e) => http.childQuery<Row>('TimeEntries', Number(e.id), 'Attachments')))).flat();
      if (!onEntries.some(isPhoto)) days.push(d);
    }
    if (days.length) out.push({ taskID: Number(t.id), task: String(t.title), days });
  }
  return out;
}

const milestoneState = (m: Row | undefined): Review['milestones'][number]['status'] =>
  Number(m?.status) === IN_PROGRESS ? 'in progress' : Number(m?.status) === READY ? 'ready to bill' : Number(m?.status) === BILLED ? 'billed' : 'unknown';

async function reviewsOf(s: ProjectService, st: State, only?: number): Promise<Review[]> {
  const byId = new Map(st.tasks.map((t) => [Number(t.id), t]));
  const out: Review[] = [];
  for (const t of st.tasks) {
    const ids = milestoneIds(t.description), id = Number(t.id);
    if (!ids.length || (only != null && only !== id)) continue;
    const holds: string[] = [], before = upstream(id, st.preds);
    if (!st.done(t)) holds.push('the review itself is not complete');
    if (!before.length) holds.push('it is not linked to any work, so nothing shows the work was done');
    const open = before.map((x) => byId.get(x)).filter((x): x is Row => !!x && !st.done(x));
    if (open.length) holds.push(`still open: ${open.map((x) => `"${x.title}"`).join(', ')}`);
    if (before.some((x) => !byId.has(x))) holds.push('it waits for a task that could not be read');
    if (st.project.contractID == null) holds.push('the project has no contract linked');
    for (const mid of ids) {
      const m = st.milestones.get(mid);
      if (!m) holds.push(`milestone ${mid} does not exist`);
      else if (st.project.contractID != null && Number(m.contractID) !== Number(st.project.contractID)) holds.push(`milestone "${m.title}" belongs to another contract`);
      if (st.tasks.some((x) => Number(x.id) !== id && milestoneIds(x.description).includes(mid))) holds.push(`milestone ${mid} is on more than one task`);
    }
    // Photos are read only when they can matter: the work is done and something is left to release.
    let gaps: PhotoGap[] = [];
    if (!open.length && before.length && ids.some((mid) => milestoneState(st.milestones.get(mid)) === 'in progress')) {
      try { gaps = await photoGaps(s, before.map((x) => byId.get(x)).filter((x): x is Row => !!x && isOnSite(x.description))); }
      catch (e) { holds.push(`the photos could not be checked (${e instanceof Error ? e.message : String(e)})`); }
    }
    out.push({
      taskID: id, task: String(t.title), complete: st.done(t), completedBy: t.completedByResourceID ?? null,
      milestones: ids.map((mid) => { const m = st.milestones.get(mid); return { id: mid, title: String(m?.title ?? `Milestone ${mid}`), amount: Number(m?.amount ?? 0), status: milestoneState(m) }; }),
      releasable: !holds.length && !gaps.length, holds, photoGaps: gaps,
    });
  }
  return out;
}

/** The review tasks of a project (or one of them), checked live. */
export async function checkReviews(s: ProjectService, projectID: number, taskID?: number): Promise<{ project: Row; reviews: Review[] }> {
  const st = await load(s, projectID);
  return { project: st.project, reviews: await reviewsOf(s, st, taskID) };
}

async function drawsOf(s: ProjectService, st: State, today: string): Promise<Draw[]> {
  if (st.project.contractID == null) return [];
  const http = await s.httpClient();
  const items = await http.query<Row>('BillingItems', [{ op: 'eq', field: 'contractID', value: Number(st.project.contractID) }], { maxRecords: 5000, includeFields: ['id', 'milestoneID', 'invoiceID', 'extendedPrice'] });
  const invIds = [...new Set(items.map((i) => i.invoiceID).filter((x) => x != null).map(Number))];
  const invoices = new Map<number, Row>();
  for (let i = 0; i < invIds.length; i += 200) {
    for (const r of await http.query<Row>('Invoices', [{ op: 'in', field: 'id', value: invIds.slice(i, i + 200) }], { maxRecords: 500, noCache: true })) if (r.isVoided !== true) invoices.set(Number(r.id), r);
  }
  // Some invoices carry a paid date that is still to come: not paid until then.
  const invoiceFields = (inv: Row | undefined) => {
    const paid = inv?.paidDate && day(inv.paidDate) <= today ? day(inv.paidDate) : null;
    const due = inv?.dueDate ? day(inv.dueDate) : null;
    return { state: (paid ? 'paid' : due && due < today ? 'overdue' : 'invoiced') as Draw['state'], invoice: inv?.invoiceNumber != null ? String(inv.invoiceNumber) : null, invoiceDate: inv?.invoiceDateTime ? day(inv.invoiceDateTime) : null, dueDate: due, paidDate: paid };
  };
  const none = { invoice: null, invoiceDate: null, dueDate: null, paidDate: null };
  const out: Draw[] = [];
  const loose = new Map<number, number>();
  for (const i of items) if (i.milestoneID == null && i.invoiceID != null && invoices.has(Number(i.invoiceID))) loose.set(Number(i.invoiceID), (loose.get(Number(i.invoiceID)) ?? 0) + Number(i.extendedPrice ?? 0));
  for (const [id, amount] of loose) { const inv = invoices.get(id)!; out.push({ milestoneID: null, name: `Invoice ${inv.invoiceNumber}`, amount: Math.round(amount * 100) / 100, releasedBy: null, ...invoiceFields(inv) }); }
  for (const m of [...st.milestones.values()].filter((x) => Number(x.contractID) === Number(st.project.contractID)).sort((a, b) => day(a.dateDue).localeCompare(day(b.dateDue)) || Number(a.id) - Number(b.id))) {
    const id = Number(m.id), item = items.find((i) => Number(i.milestoneID) === id && i.invoiceID != null && invoices.has(Number(i.invoiceID)));
    const by = st.tasks.find((t) => milestoneIds(t.description).includes(id));
    const base = { milestoneID: id, name: String(m.title), amount: Number(m.amount ?? 0), releasedBy: by ? String(by.title) : null };
    if (item) out.push({ ...base, ...invoiceFields(invoices.get(Number(item.invoiceID))) });
    else out.push({ ...base, ...none, state: Number(m.status) === BILLED ? 'billed, no invoice yet' : Number(m.status) === READY ? 'ready to bill' : 'waiting for work' });
  }
  return out;
}

export async function projectProgress(s: ProjectService, projectID: number, o: { today?: string } = {}): Promise<ProjectProgress> {
  const st = await load(s, projectID), warnings: string[] = [];
  const today = o.today ?? localDay(new Date().toISOString());
  const [reviews, draws] = await Promise.all([
    reviewsOf(s, st),
    drawsOf(s, st, today).catch((e) => { warnings.push(`Payments could not be read: ${e instanceof Error ? e.message : String(e)}`); return [] as Draw[]; }),
  ]);
  const byId = new Map(st.tasks.map((t) => [Number(t.id), t]));
  const ready: ProjectProgress['ready'] = [], blocked: ProjectProgress['blocked'] = [];
  for (const t of st.tasks.filter((x) => !st.done(x))) {
    const open = (st.preds.get(Number(t.id)) ?? []).filter((p) => !byId.has(p) || !st.done(byId.get(p)!)).map((p) => String(byId.get(p)?.title ?? `task ${p}`));
    if (open.length) { blocked.push({ taskID: Number(t.id), task: String(t.title), waitsFor: open }); continue; }
    const pays = paymentIds(t.description);
    const paid = pays.length > 0 && pays.every((id) => draws.find((d) => d.milestoneID === id)?.state === 'paid');
    ready.push({ taskID: Number(t.id), task: String(t.title), ...(pays.length ? { note: paid ? 'the payment is in: complete this task' : 'waiting for the payment' } : {}) });
  }
  if (st.tasks.length > 1 && !st.preds.size) warnings.push('The tasks have no dependency links, so everything looks ready.');
  if (st.project.contractID == null) warnings.push('The project has no contract linked, so billing and payments can\'t be followed.');
  for (const d of draws) if (d.milestoneID != null && !d.releasedBy && d.state === 'waiting for work') warnings.push(`No task releases milestone "${d.name}".`);
  return {
    project: { id: projectID, name: String(st.project.projectName ?? ''), contractID: st.project.contractID ?? null },
    tasks: { total: st.tasks.length, complete: st.tasks.filter(st.done).length }, ready, blocked, reviews, draws, warnings,
  };
}
