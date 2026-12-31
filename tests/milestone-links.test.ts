// The milestone ↔ task link through the API, and the check around a completion. Fake Autotask: asserts what is written.

import { AutotaskService } from '../src/services/autotask.service';
import { AutotaskToolHandler } from '../src/handlers/tool.handler';
import { Logger } from '../src/utils/logger';
import { linkMilestones, withMilestoneCheck } from '../src/projects/links';
import { milestoneIds } from '../src/projects/tags';

const DONE = 5;
function world(o: { contractID?: number | null; ignore?: boolean; failOn?: number; status?: number; web?: Record<number, number>; blind?: 'before' | 'after' } = {}) {
  const tasks = [
    { id: 1, title: 'Old review', description: 'Check it\n[ON-SITE] [MILESTONE-ID:11] [MILESTONE-ID:12]', status: 1, projectID: 9 },
    { id: 2, title: 'New review', description: 'Was it done?', status: 1, projectID: 9 },
    { id: 3, title: 'Finished', description: '', status: DONE, projectID: 9 },
  ];
  const milestones = [11, 12, 112].map((id) => ({ id, title: `Draw ${id}`, amount: 100, status: o.status ?? 1, contractID: 50, dateDue: '2027-01-10T00:00:00Z' }));
  let reads = 0;
  const http = { query: jest.fn(async (e: string) => {
    if (e === 'ContractMilestones' && ++reads && ((o.blind === 'before' && reads === 1) || (o.blind === 'after' && reads === 2))) throw new Error('down');
    return (e === 'Tasks' ? tasks : milestones).map((x) => ({ ...x }));
  }) };
  const s: any = {
    httpClient: async () => http, resolveTaskStatusId: async () => DONE,
    getProject: async (id: number) => (id === 9 ? { id: 9, projectName: 'Site', contractID: o.contractID === undefined ? 50 : o.contractID } : null),
    getTask: async (id: number) => tasks.find((t) => t.id === id) ?? null,
    updateTask: jest.fn(async (id: number, u: any) => {
      if (o.failOn === id) throw new Error('refused');
      if (!o.ignore) Object.assign(tasks.find((t) => t.id === id)!, u);
      // Autotask's own link: completing the task moves the milestone.
      if (u.status === DONE) for (const m of milestones) if (o.web?.[m.id] === id) m.status = 2;
    }),
    completeTask: async (id: number) => s.updateTask(id, { status: DONE }),
  };
  const on = (id: number) => milestoneIds(tasks.find((t) => t.id === id)!.description);
  return { s, tasks, milestones, on };
}

describe('link milestones to a task', () => {
  const link = (w: ReturnType<typeof world>, a: any = {}) => linkMilestones(w.s, { projectID: 9, taskID: 2, milestoneIDs: [11], dryRun: false, ...a });
  test('dry run writes nothing and says where it moves from', async () => {
    const w = world(), r = await link(w, { dryRun: undefined });
    expect(r).toMatchObject({ status: 'dry_run', milestones: [{ id: 11, from: ['Old review'] }] });
    expect(w.s.updateTask).not.toHaveBeenCalled();
  });
  test('moves one milestone; the other marks and the text stay', async () => {
    const w = world();
    expect((await link(w)).status).toBe('linked');
    expect([w.on(1), w.on(2)]).toEqual([[12], [11]]);
    expect(w.tasks[0]!.description).toBe('Check it\n[ON-SITE] [MILESTONE-ID:12]');
    expect(w.tasks[1]!.description).toBe('Was it done?\n\n[MILESTONE-ID:11]');
    expect((await link(w)).status).toBe('unchanged');
    expect(w.s.updateTask).toHaveBeenCalledTimes(2);
  });
  test('milestone 112 is not mistaken for 12; unlink takes marks off everywhere', async () => {
    const w = world();
    await link(w, { milestoneIDs: [112] });
    expect((await link(w, { taskID: null, milestoneIDs: [11, 12] })).status).toBe('linked');
    expect([w.on(1), w.on(2)]).toEqual([[], [112]]);
  });
  test('taking the first of two marks on a line leaves no stray space', async () => {
    const w = world(); w.tasks[1]!.description = 'Text\n\n[MILESTONE-ID:11] [MILESTONE-ID:12]\n  - indented';
    await link(w, { taskID: 1 });
    expect(w.tasks[1]!.description).toBe('Text\n\n[MILESTONE-ID:12]\n  - indented');
  });
  test.each([
    ['a completed task', {}, { taskID: 3 }, /already complete/], ['a task of another project', {}, { taskID: 8 }, /not on this project/],
    ['a milestone of another contract', {}, { milestoneIDs: [99] }, /not on the project's contract/], ['released already', { status: 2 }, {}, /already Ready to Bill/],
    ['no contract', { contractID: null }, {}, /no contract/], ['no milestone', {}, { milestoneIDs: [] }, /at least one/],
  ])('refused: %s', async (_n, o, a, why) => {
    const w = world(o), r = await link(w, a);
    expect(r.status).toBe('refused');
    expect(r.problems.join(' ')).toMatch(why);
    expect(w.s.updateTask).not.toHaveBeenCalled();
  });
  test('a failure halfway leaves the milestone on two tasks (held), and a second run finishes it', async () => {
    const w = world({ failOn: 1 });
    expect((await link(w)).status).toBe('partial');
    expect([w.on(1), w.on(2)]).toEqual([[11, 12], [11]]);
    w.s.updateTask.mockImplementation(async (id: number, u: any) => { Object.assign(w.tasks.find((t) => t.id === id)!, u); });
    expect((await link(w)).status).toBe('linked');
    expect([w.on(1), w.on(2)]).toEqual([[12], [11]]);
  });
  test('a write Autotask ignored is not reported as linked', async () => {
    expect((await link(world({ ignore: true }))).status).not.toBe('linked');
  });
});

describe('completing a task', () => {
  const done = async (o: any, id = 1) => { const w = world(o); return { w, r: await withMilestoneCheck(w.s, id, () => w.s.completeTask(id)) }; };
  test('warns about a milestone the task does not carry; names its own without a warning', async () => {
    expect((await done({ web: { 112: 1 } })).r.note).toMatch(/WARNING.*"Draw 112".*website/);
    expect((await done({ web: { 11: 1 } })).r.note).toBe(' Autotask moved "Draw 11" $100.00 (milestone 11) to Ready to Bill.');
  });
  test('silent when nothing moved or there is no contract', async () => {
    expect([(await done({})).r.note, (await done({ contractID: null })).r.note]).toEqual(['', '']);
  });
  test.each(['before', 'after'] as const)('milestones unreadable %s: still completed, and said', async (blind) => {
    const { w, r } = await done({ blind });
    expect(w.tasks[0]!.status).toBe(DONE);
    expect(r.note).toMatch(/could not be checked/);
  });
  test('a failed completion stays an error', async () => {
    await expect(done({ failOn: 1 })).rejects.toThrow('refused');
  });
});

describe('through the tools', () => {
  const logger = new Logger('error');
  const make = (o: any = {}) => {
    const service = new AutotaskService({ autotask: { username: 'u', secret: 's', integrationCode: 'i' } } as any, logger);
    const w = world(o); Object.assign(service, w.s);
    const handler = new AutotaskToolHandler(service, logger);
    return { w, text: async (name: string, args: any) => JSON.stringify(await handler.callTool(name, args)) };
  };
  test('link: dry run first, and a write needs confirm', async () => {
    const { w, text } = make(), a = { projectID: 9, taskID: 2, milestoneIDs: [11] };
    expect(await text('autotask_link_milestone_to_task', a)).toMatch(/DRY RUN/);
    await text('autotask_link_milestone_to_task', { ...a, dryRun: false });
    expect(w.s.updateTask).not.toHaveBeenCalled();
    expect(await text('autotask_link_milestone_to_task', { ...a, dryRun: false, confirm: true })).toMatch(/Linked on Site/);
    expect(await text('autotask_link_milestone_to_task', { projectID: 9, milestoneIDs: [11] })).toMatch(/unlink: true/);
  });
  test('unlinking says so', async () => {
    const { text } = make(), a = { projectID: 9, unlink: true, milestoneIDs: [11] };
    expect(await text('autotask_link_milestone_to_task', a)).toMatch(/no longer be released/);
    expect(await text('autotask_link_milestone_to_task', { ...a, dryRun: false, confirm: true })).toMatch(/Unlinked on Site/);
    expect(await text('autotask_link_milestone_to_task', { ...a, dryRun: true })).toMatch(/no task carries it/);
  });
  test('complete_task and update_task to Complete both warn; another update does not look', async () => {
    expect(await make({ web: { 112: 2 } }).text('autotask_complete_task', { id: 2, projectID: 9 })).toMatch(/complete\. WARNING/);
    expect(await make({ web: { 112: 2 } }).text('autotask_update_task', { id: 2, projectID: 9, status: DONE })).toMatch(/WARNING/);
    const { w, text } = make();
    expect(await text('autotask_update_task', { id: 2, projectID: 9, title: 'x' })).not.toMatch(/WARNING|could not/);
    expect(w.s.updateTask).toHaveBeenCalledTimes(1);
  });
});
