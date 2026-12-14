// The work type (billing code) a project task needs once a resource is assigned.
//
// Autotask refuses a task that has an assigned resource but no work type:
// HTTP 500 "billingCodeID is a required field when a Resource is assigned to a
// Task". A caller that only names the resource (an AI building a project plan,
// a quick "assign this to Pat") rarely knows the work type, so PSArelay fills
// one in, in this order:
//   1. the work type the caller gave (billingCodeID, or workType by name);
//   2. the work type most of the project's other tasks already use;
//   3. the console setting "Default task work type".
// With none of these the write is refused here, before Autotask, with the
// active work types to pick from. Never a guess across work types: the choice
// sets the default billing of time logged on the task.

export interface TaskWorkType {
  id: number;
  name: string | null;
  /** Where it came from: the project's other tasks, or the console default. */
  source: 'project' | 'setting';
}

export class TaskWorkTypeRequiredError extends Error {
  readonly code = 'task_work_type_required';
  constructor(readonly choices: Array<{ id: number; name: string }>) {
    super(
      'A task with an assigned resource needs a work type, and this project has none to copy and no default task work type is set (console → Settings → Defaults). '
      + 'Pass workType (by name) or billingCodeID'
      + (choices.length ? `. Work types: ${choices.slice(0, 8).map((w) => `${w.name} (${w.id})`).join('; ')}${choices.length > 8 ? `; and ${choices.length - 8} more (autotask_list_work_types)` : ''}` : '')
      + '. Nothing was written.',
    );
    this.name = 'TaskWorkTypeRequiredError';
  }
}

/**
 * The work type most of a project's tasks use, among ACTIVE work types. Ties go
 * to the one seen first (tasks come sorted by id, so the oldest choice wins).
 * null when no task has an active work type.
 */
export function pickProjectWorkType(
  tasks: Array<{ billingCodeID?: number | null }>,
  workTypes: Array<{ id: number; name: string; active: boolean }>,
): { id: number; name: string } | null {
  const active = new Map(workTypes.filter((w) => w.active).map((w) => [w.id, w.name]));
  const counts = new Map<number, number>();
  for (const t of tasks) {
    if (t.billingCodeID == null) continue;
    const id = Number(t.billingCodeID);
    if (!active.has(id)) continue;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  let best: number | null = null;
  for (const [id, n] of counts) if (best == null || n > counts.get(best)!) best = id;
  return best == null ? null : { id: best, name: active.get(best)! };
}
