// A completed review moves its milestones to Ready to Bill. Accounting still approves and posts.
//
// By hand: autotask_release_project_billing (a dry run first). By itself: startProjectBilling, off until switched on in
// the console. The background pass never releases the same milestone twice: if accounting puts one back, it stays back.

import type { Pool } from 'pg';
import type { Logger } from '../utils/logger.js';
import { notify as defaultNotify, type NotifyEvent } from '../services/notifier.js';
import { settingValue } from '../admin/settings.js';
import { checkReviews, type ProjectService, type Review } from './progress.js';
import { milestoneIds } from './tags.js';

export interface ReleaseResult {
  status: 'dry_run' | 'released' | 'nothing_to_release' | 'partial' | 'failed';
  project: { id: number; name: string };
  released: Array<{ milestoneID: number; title: string; amount: number; review: string; verified: boolean }>;
  held: Array<{ review: string; taskID: number; why: string[] }>;
  failed: Array<{ milestoneID: number; title: string; error: string }>;
}

const gapText = (r: Review): string[] => r.photoGaps.map((g) => `no photos on "${g.task}" for ${g.days.join(', ')}`);

export async function releaseProjectBilling(s: ProjectService, a: { projectID: number; taskID?: number | undefined; allowMissingPhotos?: boolean; dryRun?: boolean; skip?: (milestoneID: number) => boolean; /** A milestone that is past In Progress after this call: released now, or before it. */ onReleased?: (milestoneID: number, taskID: number) => Promise<void> }): Promise<ReleaseResult> {
  const { project, reviews } = await checkReviews(s, a.projectID, a.taskID);
  if (a.taskID != null && !reviews.length) throw new Error(`Task ${a.taskID} is not on project ${a.projectID} or releases no milestone. Nothing was changed.`);
  const dry = a.dryRun !== false;
  const out: ReleaseResult = { status: 'nothing_to_release', project: { id: a.projectID, name: String(project.projectName ?? '') }, released: [], held: [], failed: [] };
  for (const r of reviews) {
    const todo = r.milestones.filter((m) => m.status === 'in progress' && !a.skip?.(m.id));
    const why = [...r.holds, ...(a.allowMissingPhotos ? [] : gapText(r))];
    if (why.length) { if (r.milestones.some((m) => m.status !== 'billed' && m.status !== 'ready to bill')) out.held.push({ review: r.task, taskID: r.taskID, why }); continue; }
    if (!dry) for (const m of r.milestones) if ((m.status === 'ready to bill' || m.status === 'billed') && !a.skip?.(m.id)) await a.onReleased?.(m.id, r.taskID);
    for (const m of todo) {
      const row = { milestoneID: m.id, title: m.title, amount: m.amount, review: r.task };
      if (dry) { out.released.push({ ...row, verified: false }); continue; }
      try {
        const u = await s.updateContractMilestone(m.id, { statusName: 'Ready to Bill' });
        out.released.push({ ...row, verified: !!u.after && !u.notApplied.length });
        await a.onReleased?.(m.id, r.taskID);
      } catch (e) { out.failed.push({ milestoneID: m.id, title: m.title, error: e instanceof Error ? e.message : String(e) }); }
    }
  }
  out.status = out.failed.length ? (out.released.length ? 'partial' : 'failed') : !out.released.length ? 'nothing_to_release' : dry ? 'dry_run' : 'released';
  return out;
}

const STATE_KEY = 'audit.projectBilling';
interface State { released: Record<string, { taskID: number; at: string }>; told: Record<string, string> }
type Db = Pick<Pool, 'query'>;

/**
 * One pass: reviews completed in the last 30 days (from the mirror), checked live, released, and what is held back or
 * reopened is told once. A held review is looked at again every hour, not every pass.
 */
export async function runProjectBilling(s: ProjectService, db: Db, o: { now?: Date; notify?: (e: NotifyEvent) => void; retryAt?: Map<number, number> } = {}): Promise<{ released: number; held: number; reopened: number; errors: string[] }> {
  const now = o.now ?? new Date(), send = o.notify ?? defaultNotify, retryAt = o.retryAt ?? new Map<number, number>();
  const complete = await s.resolveTaskStatusId('Complete');
  const res = { released: 0, held: 0, reopened: 0, errors: [] as string[] };
  if (complete == null) return res;
  const saved = (await db.query('SELECT value FROM admin_setting WHERE key = $1', [STATE_KEY])).rows[0]?.value as Partial<State> | undefined;
  const state: State = { released: saved?.released ?? {}, told: saved?.told ?? {} };
  const save = () => db.query(
    `INSERT INTO admin_setting (key, value, updated_by) VALUES ($1, $2::jsonb, 'system')
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [STATE_KEY, JSON.stringify(state)]);
  const rows = (await db.query(
    `SELECT data FROM shadow_record WHERE entity = 'Tasks' AND data->>'description' ILIKE '%[MILESTONE-ID:%'`)).rows.map((r: any) => r.data as Record<string, any>);

  for (const t of rows) {
    const id = Number(t.id), mine = milestoneIds(t.description);
    if (Number(t.status) !== complete) {
      const freed = mine.filter((m) => state.released[m]?.taskID === id);
      if (freed.length && state.told[`reopened:${id}`] == null) {
        state.told[`reopened:${id}`] = now.toISOString(); await save(); res.reopened++;
        send({ type: 'project.review_reopened', severity: 'warning', title: `Reopened after its billing was released: ${t.title}`, detail: 'The milestone stays as it is. Check with accounting whether it should still be billed.', dedupeKey: `project.reopened:${id}` });
      }
      continue;
    }
    delete state.told[`reopened:${id}`];
    const left = mine.filter((m) => !state.released[m]);
    if (!left.length || Date.parse(String(t.completedDateTime ?? '')) < now.getTime() - 30 * 86_400_000 || (retryAt.get(id) ?? 0) > now.getTime()) continue;
    retryAt.set(id, now.getTime() + 3_600_000);
    // One project that can't be read must not hold up the others: it is tried again in an hour.
    const r = await releaseProjectBilling(s, {
      projectID: Number(t.projectID), taskID: id, dryRun: false, skip: (m) => !!state.released[m],
      onReleased: async (m, taskID) => { state.released[m] = { taskID, at: now.toISOString() }; await save(); },
    }).catch((e) => { res.errors.push(`task ${id}: ${e instanceof Error ? e.message : String(e)}`); return null; });
    if (!r) continue;
    const sure = r.released.filter((m) => m.verified);
    if (sure.length) {
      res.released += sure.length;
      send({ type: 'project.billing_released', severity: 'info', title: `Ready to bill: ${sure.map((m) => m.title).join(', ')}`, detail: `"${t.title}" was completed on ${r.project.name}. Accounting can approve and post.`, dedupeKey: `project.released:${sure.map((m) => m.milestoneID).join(',')}` });
    }
    const why = [...r.held.flatMap((h) => h.why), ...r.failed.map((f) => `${f.title}: ${f.error}`), ...r.released.filter((m) => !m.verified).map((m) => `${m.title}: sent to Autotask but not confirmed, check it on the contract`)].join('; ');
    if (why) {
      res.held++;
      if (state.told[`held:${id}`] !== why) {
        state.told[`held:${id}`] = why; await save();
        send({ type: 'project.billing_held', severity: 'warning', title: `Billing not released: ${t.title}`, detail: `${r.project.name}: ${why}`, dedupeKey: `project.held:${id}:${why}` });
      }
    }
  }
  return res;
}

export const billingReleaseOn = (): boolean => settingValue<boolean>('projects.releaseBilling') === true;

/** Every 10 minutes while the setting is on. Returns a stop function. */
export function startProjectBilling(s: ProjectService, getPool: () => Pool | null, logger: Logger): () => void {
  const retryAt = new Map<number, number>();
  let busy = false;
  const tick = async () => {
    const pool = getPool();
    if (busy || !pool || !billingReleaseOn()) return;
    busy = true;
    try { const r = await runProjectBilling(s, pool, { retryAt }); if (r.released || r.held || r.reopened) logger.info(`Project billing: ${r.released} milestone(s) released, ${r.held} held, ${r.reopened} reopened`); if (r.errors.length) logger.warn(`Project billing: ${r.errors.length} review(s) could not be checked: ${r.errors.slice(0, 3).join('; ')}`); }
    catch (e) { logger.warn(`Project billing: pass failed (${e instanceof Error ? e.message : String(e)})`); }
    finally { busy = false; }
  };
  const t = setInterval(() => { void tick(); }, 10 * 60_000);
  t.unref?.();
  return () => clearInterval(t);
}
