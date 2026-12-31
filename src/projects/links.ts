// The link between a contract milestone and the task that releases it, kept through the API.
//
// Autotask has a link of its own (the contract's milestone list, "Phase or Task"), but its API neither shows nor sets
// it. So PSArelay's link is the [MILESTONE-ID] mark on the task, and a completion made here is checked for milestones
// that Autotask's own link moved.

import type { AutotaskService } from '../services/autotask.service.js';
import { milestoneIds, milestoneTag, withoutMilestone } from './tags.js';

type Row = Record<string, any>;
export type LinkService = Pick<AutotaskService, 'httpClient' | 'getProject' | 'getTask' | 'resolveTaskStatusId' | 'updateTask'>;

const IN_PROGRESS = 1, READY = 2; // ContractMilestones.status
const MAX_DESCRIPTION = 8000;

export interface LinkResult {
  status: 'dry_run' | 'linked' | 'unchanged' | 'refused' | 'partial' | 'failed';
  project: { id: number; name: string };
  /** The task that releases the milestones from now on; null = none (link removed). */
  task: { id: number; title: string } | null;
  milestones: Array<{ id: number; title: string; amount: number; dateDue: string; from: string[] }>;
  problems: string[];
  failed: Array<{ taskID: number; task: string; error: string }>;
}

async function contractMilestones(s: Pick<AutotaskService, 'httpClient'>, contractID: number): Promise<Row[]> {
  const http = await s.httpClient();
  return http.query<Row>('ContractMilestones', [{ op: 'eq', field: 'contractID', value: contractID }], { maxRecords: 500, noCache: true });
}

/** Put milestones on one task of the project and take them off every other, or off all of them (taskID null). */
export async function linkMilestones(s: LinkService, a: { projectID: number; taskID: number | null; milestoneIDs: number[]; dryRun?: boolean }): Promise<LinkResult> {
  const project = await s.getProject(a.projectID) as Row | null;
  if (!project) throw new Error(`Project ${a.projectID} was not found.`);
  const http = await s.httpClient();
  const readTasks = () => http.query<Row>('Tasks', [{ op: 'eq', field: 'projectID', value: a.projectID }], { maxRecords: 5000, noCache: true, includeFields: ['id', 'title', 'description', 'status', 'projectID'] });
  const [tasks, milestones, complete] = await Promise.all([
    readTasks(), project.contractID == null ? Promise.resolve([] as Row[]) : contractMilestones(s, Number(project.contractID)), s.resolveTaskStatusId('Complete'),
  ]);
  const wanted = [...new Set(a.milestoneIDs.map(Number))];
  const target = a.taskID == null ? null : tasks.find((t) => Number(t.id) === a.taskID);
  const carriers = (id: number) => tasks.filter((t) => milestoneIds(t.description).includes(id));

  const problems: string[] = [];
  if (!wanted.length || wanted.some((id) => !Number.isInteger(id) || id <= 0)) problems.push('Give at least one contract milestone id.');
  if (project.contractID == null) problems.push('The project has no contract linked, so it has no milestones.');
  if (a.taskID != null && !target) problems.push(`Task ${a.taskID} is not on this project.`);
  if (complete == null) problems.push('The "Complete" task status could not be read. Try again.');
  else if (target && Number(target.status) === complete) problems.push(`"${target.title}" is already complete, so linking to it would release the billing at once. Pick an open task.`);
  if (project.contractID != null) for (const id of wanted) {
    const m = milestones.find((x) => Number(x.id) === id);
    if (!m) problems.push(`Milestone ${id} is not on the project's contract.`);
    else if (Number(m.status) !== IN_PROGRESS) problems.push(`Milestone "${m.title}" is ${Number(m.status) === READY ? 'already Ready to Bill' : 'no longer In Progress'}, so a link would do nothing.`);
  }

  // The target gets its marks first: if a later write fails, a milestone on two tasks is held back, never released early.
  const changes: Array<{ task: Row; description: string }> = [];
  if (target) {
    const add = wanted.filter((id) => !milestoneIds(target.description).includes(id));
    if (add.length) changes.push({ task: target, description: [String(target.description ?? '').trimEnd(), add.map(milestoneTag).join(' ')].filter(Boolean).join('\n\n') });
  }
  for (const t of tasks) {
    if (t === target || !milestoneIds(t.description).some((id) => wanted.includes(id))) continue;
    changes.push({ task: t, description: wanted.reduce((d, id) => withoutMilestone(d, id), String(t.description)) });
  }
  for (const c of changes) if (c.description.length > MAX_DESCRIPTION) problems.push(`The description of "${c.task.title}" is too long to add the link.`);

  const out: LinkResult = {
    status: 'refused', project: { id: a.projectID, name: String(project.projectName ?? '') },
    task: target ? { id: Number(target.id), title: String(target.title) } : null,
    milestones: wanted.map((id) => { const m = milestones.find((x) => Number(x.id) === id); return { id, title: String(m?.title ?? `Milestone ${id}`), amount: Number(m?.amount ?? 0), dateDue: String(m?.dateDue ?? '').slice(0, 10), from: carriers(id).filter((t) => t !== target).map((t) => String(t.title)) }; }),
    problems, failed: [],
  };
  if (problems.length) return out;
  if (!changes.length) return { ...out, status: 'unchanged' };
  if (a.dryRun !== false) return { ...out, status: 'dry_run' };

  let written = 0;
  for (const c of changes) {
    try { await s.updateTask(Number(c.task.id), { projectID: a.projectID, description: c.description } as any); written++; }
    catch (e) { out.failed.push({ taskID: Number(c.task.id), task: String(c.task.title), error: e instanceof Error ? e.message : String(e) }); break; }
  }
  // Read back what the tasks say now: a write Autotask ignored must not be reported as linked.
  if (!out.failed.length) {
    try {
      const now = await readTasks();
      for (const c of changes) {
        const has = milestoneIds(now.find((t) => Number(t.id) === Number(c.task.id))?.description).filter((id) => wanted.includes(id));
        if (c.task === target ? has.length !== wanted.length : has.length > 0) out.failed.push({ taskID: Number(c.task.id), task: String(c.task.title), error: 'the change does not show when read back' });
      }
    } catch (e) { out.failed.push({ taskID: Number(changes[0]!.task.id), task: String(changes[0]!.task.title), error: `could not be read back (${e instanceof Error ? e.message : String(e)})` }); }
  }
  out.status = !out.failed.length ? 'linked' : written ? 'partial' : 'failed';
  return out;
}

/**
 * Complete a task (`run`) and say which milestones left In Progress with it. Autotask does that by itself for a
 * milestone linked to the task or its phase on the website. The check never stops or fails the completion.
 */
export async function withMilestoneCheck<T>(s: Pick<AutotaskService, 'httpClient' | 'getProject' | 'getTask'>, taskID: number, run: () => Promise<T>): Promise<{ result: T; note: string }> {
  let before: Row[] | null = null, contractID: number | null = null, mine: number[] = [], failed = false;
  try {
    const task = await s.getTask(taskID) as Row | null;
    mine = milestoneIds(task?.description);
    const project = task?.projectID != null ? await s.getProject(Number(task.projectID)) as Row | null : null;
    contractID = project?.contractID ?? null;
    if (contractID != null) before = await contractMilestones(s, contractID);
  } catch { failed = true; }
  const result = await run();
  const unknown = ' The contract\'s milestones could not be checked: see whether one moved to Ready to Bill.';
  if (failed) return { result, note: unknown };
  const open = (before ?? []).filter((m) => Number(m.status) === IN_PROGRESS);
  if (contractID == null || !open.length) return { result, note: '' };
  try {
    const after = new Map((await contractMilestones(s, contractID)).map((m) => [Number(m.id), m]));
    const moved = open.filter((m) => { const n = after.get(Number(m.id)); return n && Number(n.status) !== IN_PROGRESS; });
    if (!moved.length) return { result, note: '' };
    const say = (rows: Row[]) => rows.map((m) => `"${m.title}" $${Number(m.amount ?? 0).toFixed(2)} (milestone ${m.id})`).join(', ');
    const own = moved.filter((m) => mine.includes(Number(m.id))), other = moved.filter((m) => !mine.includes(Number(m.id)));
    return { result, note: [
      own.length ? ` Autotask moved ${say(own)} to Ready to Bill.` : '',
      other.length ? ` WARNING: Autotask also moved ${say(other)} to Ready to Bill, and this task doesn't carry that milestone. It is probably linked to this task or its phase on Autotask's website. Tell the user. If the work isn't done, set it back with autotask_update_contract_milestone (statusName "In Progress") and change "Phase or Task" on the contract's milestone list.` : '',
    ].join('') };
  } catch { return { result, note: unknown }; }
}
