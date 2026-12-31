// Project tools: plan a project from blocks, show where one stands, release billing for completed reviews.

import type { AutotaskService } from '../services/autotask.service.js';
import type { CallerContext } from '../types/context.js';
import { planFromBlocks, type ItemInput, type ProjectBlocksInput } from './blocks.js';
import { linkMilestones } from './links.js';
import { projectProgress } from './progress.js';
import { billingReleaseOn, releaseProjectBilling } from './release.js';
import { milestoneIds } from './tags.js';

type H = (a: Record<string, any>, ctx: CallerContext) => Promise<{ result: unknown; message: string }>;
type Charge = Awaited<ReturnType<AutotaskService['getChargeFulfillment']>>['charges'][number];
const money = (n: number) => `$${n.toFixed(2)}`;

/** The equipment ticket's charges as items: what is free in stock, and what must still be ordered. */
export function itemsFromCharges(charges: Charge[], stage: string[] = []): ItemInput[] {
  const staged = (name: string) => stage.some((s) => s.trim() && name.toLowerCase().includes(s.trim().toLowerCase()));
  return charges.filter((c) => c.state !== 'non_stock').flatMap((c): ItemInput[] => {
    const name = String(c.charge.name ?? c.charge.sku ?? `charge ${c.charge.id}`), q = c.quantities;
    const free = c.stock.reduce((n, x) => n + Number(x.available ?? 0), 0);
    // Stock already held for this charge counts as in stock; stock held for other jobs never does.
    const left = Math.max(0, q.required - q.delivered - q.picked - q.reserved), fromStock = q.picked + q.reserved + Math.min(left, free), order = left - Math.min(left, free);
    const flag = staged(name) ? { stage: true } : {};
    return [...(fromStock > 0 ? [{ name, quantity: fromStock, source: 'stock' as const, ...flag }] : []), ...(order > 0 ? [{ name, quantity: order, source: 'order' as const, ...flag }] : [])];
  });
}

/** Added to "task complete" when that task releases billing. */
export async function reviewCompletedNote(s: Pick<AutotaskService, 'getTask'>, taskID: number): Promise<string> {
  const t = await s.getTask(taskID).catch(() => null) as Record<string, any> | null;
  if (!t || !milestoneIds(t.description).length) return '';
  return billingReleaseOn()
    ? '. Its billing is released within about 15 minutes if the work before it is complete and the photos are there; if not, an alert says why.'
    : `. This review releases billing: check it with autotask_release_project_billing (projectID ${t.projectID}, taskID ${taskID}).`;
}

export function projectModuleHandlers(s: AutotaskService): Array<[string, H]> {
  return [
    ['autotask_plan_project', async (a) => {
      const { ticketID, stageItems, ...input } = a;
      const items: ItemInput[] = [...(input.items ?? [])];
      if (ticketID != null) items.push(...itemsFromCharges((await s.getChargeFulfillment({ ticketId: Number(ticketID) })).charges, stageItems));
      const r = planFromBlocks({ ...input, items } as ProjectBlocksInput);
      const table = r.tasks.map((t) => `- [${t.phase}] ${t.task}: ${t.hours} h${t.after.length ? `, after ${t.after.join(' + ')}` : ''}${t.releases ? `, releases ${t.releases.join(' + ')}` : ''}`).join('\n');
      const warn = r.warnings.length ? `\nNote: ${r.warnings.join(' ')}` : '';
      const head = r.status === 'refused' ? `Not planned: ${r.problems.join(' ')}`
        : r.status === 'needs_input' ? `Ask before building:\n${r.questions.map((q) => `- ${q}`).join('\n')}\nDraft so far, ${r.tasks.length} task(s), ${r.totalHours} h:\n${table}`
        : `${r.tasks.length} task(s), ${r.totalHours} h. Nothing was written.\n${table}\nShow this to the user. To create it, pass "plan" to autotask_build_project_from_plan (new project) or autotask_extend_project (existing one), a dry run first.`;
      return { result: r, message: head + warn };
    }],
    ['autotask_get_project_progress', async (a) => {
      const r = await projectProgress(s, Number(a.projectID));
      const can = r.reviews.flatMap((v) => (v.releasable ? v.milestones.filter((m) => m.status === 'in progress').map((m) => m.title) : []));
      const gaps = r.reviews.flatMap((v) => v.photoGaps.map((g) => `${g.task} (${g.days.join(', ')})`));
      const late = r.draws.filter((d) => d.state === 'overdue');
      const parts = [
        `${r.project.name}: ${r.tasks.complete} of ${r.tasks.total} task(s) complete.`,
        `Can start now: ${r.ready.map((t) => t.task + (t.note ? ` (${t.note})` : '')).join(', ') || 'nothing'}.`,
        r.blocked.length ? `Blocked: ${r.blocked.map((b) => `${b.task} (waits for ${b.waitsFor.join(', ')})`).join('; ')}.` : '',
        can.length ? `Ready to release for billing: ${can.join(', ')}.` : '',
        gaps.length ? `Missing photos: ${[...new Set(gaps)].join('; ')}.` : '',
        r.draws.length ? `Payments (before tax): ${r.draws.map((d) => `${d.name} ${money(d.amount)} ${d.state}${d.paidDate ? ` ${d.paidDate}` : ''}`).join('; ')}.` : '',
        late.length ? `OVERDUE: ${late.map((d) => `${d.name}, invoice ${d.invoice}, due ${d.dueDate}`).join('; ')}.` : '',
        ...r.warnings,
      ];
      return { result: r, message: parts.filter(Boolean).join('\n') };
    }],
    ['autotask_link_milestone_to_task', async (a) => {
      if (a.taskID == null && a.unlink !== true) return { result: { status: 'refused' }, message: 'Give the task that releases the milestone, or unlink: true to remove the link. Nothing was changed.' };
      if (a.taskID != null && a.unlink === true) return { result: { status: 'refused' }, message: 'Give a task or unlink: true, not both. Nothing was changed.' };
      const r = await linkMilestones(s, { projectID: Number(a.projectID), taskID: a.unlink === true ? null : Number(a.taskID), milestoneIDs: a.milestoneIDs ?? [], dryRun: a.dryRun !== false });
      const to = r.task ? `"${r.task.title}"` : 'no task';
      const rows = r.milestones.map((m) => `- "${m.title}" ${money(m.amount)}${m.dateDue ? `, due ${m.dateDue}` : ''}: ${m.from.length ? `${m.from.map((t) => `"${t}"`).join(', ')} → ` : ''}${to}`).join('\n');
      const off = a.unlink === true;
      const web = '\nAutotask\'s own link ("Phase or Task" on the contract\'s milestone list) is separate: the API can\'t read or change it. If one is set there, it still releases billing when that task is completed.';
      const head = r.status === 'refused' ? `Not linked: ${r.problems.join(' ')} Nothing was changed.`
        : r.status === 'unchanged' ? `No change on ${r.project.name}: ${off ? 'no task carries it' : 'already linked like this'}.\n${rows}`
        : r.status === 'dry_run' ? `DRY RUN (nothing written). On ${r.project.name}, ${off ? 'these would no longer be released by a task' : 'completing the task on the right would release'}:\n${rows}${web}\nShow this to the user; after they approve, call again with dryRun:false and confirm:true.`
        : r.status === 'linked' ? `${off ? 'Unlinked' : 'Linked'} on ${r.project.name}:\n${rows}${web}`
        : `${r.status === 'partial' ? `Only partly ${off ? 'unlinked' : 'linked'}` : `Not ${off ? 'unlinked' : 'linked'}`} on ${r.project.name}: ${r.failed.map((f) => `"${f.task}": ${f.error}`).join('; ')}. Run it again: it finishes what is left.`;
      return { result: r, message: head };
    }],
    ['autotask_release_project_billing', async (a) => {
      const r = await releaseProjectBilling(s, { projectID: Number(a.projectID), taskID: a.taskID != null ? Number(a.taskID) : undefined, allowMissingPhotos: a.allowMissingPhotos === true, dryRun: a.dryRun !== false });
      const rows = r.released.map((m) => `- "${m.title}" ${money(m.amount)} (${m.review})${r.status !== 'dry_run' && !m.verified ? ' (WARNING: not confirmed on read-back, check it on the contract)' : ''}`).join('\n');
      const held = r.held.length ? `\nHeld back:\n${r.held.map((h) => `- ${h.review}: ${h.why.join('; ')}`).join('\n')}` : '';
      const failed = r.failed.length ? `\nAutotask refused:\n${r.failed.map((f) => `- "${f.title}": ${f.error}`).join('\n')}` : '';
      const head = r.status === 'dry_run' ? `DRY RUN (nothing written). Would move to Ready to Bill on ${r.project.name}:\n${rows}${held}\nShow this to the user; after they approve, call again with dryRun:false and confirm:true.`
        : r.released.length ? `Moved to Ready to Bill on ${r.project.name}:\n${rows}${held}${failed}\nAccounting still approves and posts.`
        : `Nothing released on ${r.project.name}.${held}${failed}`;
      return { result: r, message: head };
    }],
  ];
}
