// Projects from blocks: the plan, what is ready, releasing billing for completed reviews, and following payments.
// Fake Autotask: asserts what is (and is NOT) written.

import { AutotaskService } from '../src/services/autotask.service';
import { AutotaskToolHandler } from '../src/handlers/tool.handler';
import { Logger } from '../src/utils/logger';
import { BLOCK_KEYS, planFromBlocks, type ProjectBlocksInput } from '../src/projects/blocks';
import { isOnSite, milestoneIds, paymentIds } from '../src/projects/tags';
import { localDay, projectProgress } from '../src/projects/progress';
import { releaseProjectBilling, runProjectBilling } from '../src/projects/release';
import { itemsFromCharges, reviewCompletedNote } from '../src/projects/tools';
import { SETTINGS } from '../src/admin/settings';

const office = (): ProjectBlocksInput => ({
  name: 'Office', doorsFirst: true, quotedHours: 92,
  plan: { hours: 4.5 }, closeOut: { hours: 3.5 },
  blocks: { staging: { hours: 10 }, closet: { hours: 8 }, doors: { hours: 5 }, cabling: { hours: 24 }, network: { hours: 5 }, cameras: { hours: 12 }, speakers: { hours: 6 }, tvs: { hours: 14 } },
  draws: [
    { name: 'Deposit', releasedBy: 'signing' }, { name: 'Draw 1', milestoneIDs: [11], releasedBy: ['doors'] },
    { name: 'Draw 2', milestoneIDs: [12], releasedBy: ['network'] }, { name: 'Draw 3', milestoneIDs: [13], releasedBy: ['cameras', 'speakers', 'tvs'] },
    { name: 'Final', milestoneIDs: [14, 15], releasedBy: 'closeOut' },
  ],
});
const access = (): ProjectBlocksInput => ({
  name: 'Access', quotedHours: 155, plan: { hours: 8 }, weekly: { hours: 8 }, closeOut: { hours: 6 },
  blocks: { staging: { hours: 3 }, siteWalk: { hours: 4.75 }, cabling: { hours: 62.5 }, panel: { hours: 19.75 }, doors: { hours: 29 }, systemTest: { hours: 11 }, inspections: { hours: 3 } },
  draws: [{ name: 'Draw 1', releasedBy: 'signing' }, { name: 'Draw 2', milestoneIDs: [21], releasedBy: ['cabling', 'panel'], holds: ['doors'] }, { name: 'Draw 3', milestoneIDs: [22], releasedBy: ['systemTest'] }],
});
const preds = (r: ReturnType<typeof planFromBlocks>) => Object.fromEntries(r.plan!.tasks.map((t) => [t.ref, [...(t.predecessors ?? [])].sort()]));

describe('plan from blocks', () => {
  test('office build-out: 15 tasks, 92 hours, the template’s order', () => {
    const r = planFromBlocks(office());
    expect([r.status, r.problems, r.questions, r.tasks.length, r.totalHours]).toEqual(['ready', [], [], 15, 92]);
    expect(preds(r)).toEqual({
      deposit: [], plan: ['deposit'], staging: ['deposit'], closet: ['plan', 'staging'], doors: ['closet'], cabling: ['plan'], network: ['cabling', 'closet'],
      cameras: ['network'], speakers: ['network'], tvs: ['cabling', 'staging'],
      review1: ['doors'], review2: ['network'], review3: ['cameras', 'speakers', 'tvs'], closeOut: ['review1', 'review2', 'review3'], payments: ['deposit'],
    });
    const d = (ref: string) => r.plan!.tasks.find((t) => t.ref === ref)!.description;
    expect(milestoneIds(d('review3'))).toEqual([13]);
    expect(milestoneIds(d('closeOut'))).toEqual([14, 15]);
    expect([isOnSite(d('cameras')), isOnSite(d('staging')), isOnSite(d('review1'))]).toEqual([true, false, false]);
  });
  test('access control: a draw that holds the doors, and close out not waiting for inspections', () => {
    const r = planFromBlocks(access()), p = preds(r);
    expect([r.status, r.tasks.length, r.totalHours]).toEqual(['ready', 15, 155]);
    expect([p.doors, p.paid1, p.review1, p.review2, p.closeOut, p.inspections]).toEqual([['paid1'], ['review1'], ['panel'], ['systemTest'], ['review2'], ['systemTest']]);
    expect(paymentIds(r.plan!.tasks.find((t) => t.ref === 'paid1')!.description)).toEqual([21]);
  });
  test('without a review, close out waits for the system test the inspections follow', () => {
    const p = preds(planFromBlocks({ ...access(), draws: [] }));
    expect(p.closeOut).toEqual(['systemTest']);
  });
  test('a block that is not in the job passes on what it waited for', () => {
    const p = preds(planFromBlocks({ name: 'x', plan: { hours: 1 }, closeOut: { hours: 1 }, blocks: { cameras: { hours: 4 } } }));
    expect(p.cameras).toEqual(['plan']);
  });
  test('every single block, and all of them, give a valid plan in which everything waits for the deposit', () => {
    const base = { name: 'x', plan: { hours: 1 }, closeOut: { hours: 1 } };
    for (const keys of [...BLOCK_KEYS.map((k) => [k]), [...BLOCK_KEYS]]) for (const doorsFirst of [false, true]) {
      const r = planFromBlocks({ ...base, doorsFirst, blocks: Object.fromEntries(keys.map((k) => [k, { hours: 1 }])) });
      expect([keys, r.problems]).toEqual([keys, []]);
      const p = preds(r), up = (x: string): boolean => x === 'deposit' || p[x]!.some(up);
      expect(Object.keys(p).filter((x) => !up(x))).toEqual([]);
    }
  });
  test('numbers typed into a title are dropped; quantities stay', () => {
    const r = planFromBlocks({ ...office(), blocks: { ...office().blocks, cabling: { hours: 24, title: '3.1 Cable rough-in' }, cameras: { hours: 12, title: '6 cameras' } } });
    expect(r.tasks.map((t) => t.task)).toEqual(expect.arrayContaining(['Cable rough-in', '6 cameras']));
    expect(r.tasks.filter((t) => /^\d+\./.test(t.task))).toEqual([]);
  });
  test('missing facts become questions, never guesses', () => {
    const r = planFromBlocks({ name: 'x', blocks: { cabling: {} }, draws: [{ name: 'Draw 1', releasedBy: ['cabling'] }] });
    expect(r.status).toBe('needs_input');
    expect(r.questions.join(' ')).toMatch(/"Cabling".*Draw 1|Draw 1.*"Cabling"/);
    expect(r.questions).toHaveLength(4); // draw id, plan, cabling, close out hours
    expect(planFromBlocks({ ...office(), quotedHours: 100 }).questions[0]).toMatch(/92 hours, but the quote says 100/);
  });
  test('refused: prices, unknown blocks, a draw for work not in the job, one milestone twice', () => {
    const no = (o: any) => { const r = planFromBlocks({ ...office(), ...o }); expect(r.plan).toBeUndefined(); return r.problems.join(' '); };
    expect(no({ plan: { hours: 1, details: ['Lift rental $450'] } })).toMatch(/contains a price/);
    expect(no({ blocks: { ...office().blocks, lasers: { hours: 1 } } })).toMatch(/Unknown block/);
    expect(no({ draws: [{ name: 'D', milestoneIDs: [1], releasedBy: ['panel'] }] })).toMatch(/isn't in this job: panel/);
    expect(no({ draws: [{ name: 'D', milestoneIDs: [1], releasedBy: ['doors'] }, { name: 'E', milestoneIDs: [1], releasedBy: 'closeOut' }] })).toMatch(/more than one draw/);
    expect(no({ draws: [{ name: 'D', milestoneIDs: [1], releasedBy: [], holds: ['doors'] }] })).toMatch(/name the work/);
    expect(no({ draws: [{ name: 'D', milestoneIDs: [1] }] })).toMatch(/releasedBy/);
  });
  test('items: stock, order, customer and staging become lines on one task', () => {
    const r = planFromBlocks({ ...office(), items: [{ name: 'Cable box', quantity: 5, source: 'stock' }, { name: 'Switch', source: 'order', stage: true }, { name: 'TV', quantity: 6, source: 'customer' }] });
    const d = r.plan!.tasks.find((t) => t.ref === 'staging')!.description!;
    for (const x of [/In stock, set aside: 5 x Cable box/, /Ordered.*Switch/, /From the customer.*6 x TV/, /Set up and test at our office.*Switch/]) expect(d).toMatch(x);
    expect(r.tasks).toHaveLength(15);
  });
  test('ticket charges: only stock that is free or held for this charge counts as in stock', () => {
    const c = (name: string, q: any, available: number, state = 'open') => ({ state, charge: { id: 1, name }, quantities: { required: 5, delivered: 0, picked: 0, reserved: 0, ...q }, stock: [{ available }] }) as any;
    expect(itemsFromCharges([c('Cable', {}, 2), c('Switch', { reserved: 5 }, 0), c('Labor', {}, 0, 'non_stock'), c('Done', { delivered: 5 }, 9)], ['switch']))
      .toEqual([{ name: 'Cable', quantity: 2, source: 'stock' }, { name: 'Cable', quantity: 3, source: 'order' }, { name: 'Switch', quantity: 5, source: 'stock', stage: true }]);
  });
});

const DONE = 5;
const NOW = new Date('2026-12-30T18:00:00Z');
/** Cabling (on site) → review (milestone 11) → payment 11 → doors. */
function world(o: { photos?: boolean; entryPhoto?: boolean; cabling?: number; review?: number; milestone?: any; invoice?: any; contractID?: number | null; refuse?: boolean; ignore?: boolean; links?: any[] } = {}) {
  const tasks = [
    { id: 1, title: 'Cabling', description: '[ON-SITE]', status: o.cabling ?? DONE },
    { id: 2, title: 'Review: cabling', description: 'x [MILESTONE-ID:11]', status: o.review ?? DONE, completedByResourceID: 7, completedDateTime: '2026-12-29T20:00:00Z' },
    { id: 3, title: 'Payment received', description: '[WAITS-FOR-PAYMENT:11]', status: 1 },
    { id: 4, title: 'Doors', description: '', status: 1 },
  ].map((t) => ({ ...t, projectID: 9 }));
  const milestone = { id: 11, title: 'Draw 1', amount: 100, status: 1, contractID: 50, dateDue: '2027-01-10', ...o.milestone };
  const tables: Record<string, any[]> = {
    Tasks: tasks, ContractMilestones: [milestone],
    TaskPredecessors: o.links ?? [{ predecessorTaskID: 1, successorTaskID: 2 }, { predecessorTaskID: 2, successorTaskID: 3 }, { predecessorTaskID: 3, successorTaskID: 4 }],
    TimeEntries: [{ id: 70, taskID: 1, dateWorked: '2026-12-28T00:00:00Z', hoursWorked: 8 }],
    BillingItems: o.invoice ? [{ id: 80, contractID: 50, milestoneID: 11, invoiceID: 90, extendedPrice: 100 }] : [],
    Invoices: o.invoice ? [{ id: 90, invoiceNumber: 'INV1', isVoided: false, ...o.invoice }] : [],
  };
  const http = {
    query: jest.fn(async (e: string, f: any[]) => tables[e]!.filter((r) => f.every((c) => (c.op === 'in' ? c.value.includes(r[c.field]) : r[c.field] === c.value)))),
    childQuery: jest.fn(async () => (o.entryPhoto ? [{ contentType: 'image/jpeg' }] : [])),
  };
  const s: any = {
    httpClient: async () => http, resolveTaskStatusId: async () => DONE,
    getProject: async (id: number) => (id === 9 ? { id: 9, projectName: 'Site', contractID: o.contractID === undefined ? 50 : o.contractID } : null),
    searchTaskAttachments: async () => (o.photos === false ? [{ title: 'test-results.pdf', attachDate: '2026-12-28T21:00:00Z' }] : [{ title: 'a.jpg', attachDate: '2026-12-29T02:00:00Z' }]), // 9 pm on the 28th in New York
    updateContractMilestone: jest.fn(async () => { if (o.refuse) throw new Error('refused'); if (!o.ignore) milestone.status = 2; return { after: milestone, notApplied: o.ignore ? ['status'] : [] }; }),
  };
  return { s, tasks, milestone, tables };
}

describe('progress and payments', () => {
  const draw = async (o: any) => (await projectProgress(world(o).s, 9, { today: '2026-12-30' })).draws[0]!.state;
  test('what can start, what is blocked, and by what', async () => {
    const r = await projectProgress(world({ review: 1 }).s, 9, { today: '2026-12-30' });
    expect(r.ready.map((t) => t.task)).toEqual(['Review: cabling']);
    expect(r.blocked).toEqual([{ taskID: 3, task: 'Payment received', waitsFor: ['Review: cabling'] }, { taskID: 4, task: 'Doors', waitsFor: ['Payment received'] }]);
  });
  test('each state of a draw; a paid date still to come is not paid', async () => {
    expect(await draw({})).toBe('waiting for work');
    expect(await draw({ milestone: { status: 2 } })).toBe('ready to bill');
    expect(await draw({ milestone: { status: 3 } })).toBe('billed, no invoice yet');
    expect(await draw({ milestone: { status: 3 }, invoice: { dueDate: '2027-01-15' } })).toBe('invoiced');
    expect(await draw({ milestone: { status: 3 }, invoice: { dueDate: '2026-12-29' } })).toBe('overdue');
    expect(await draw({ milestone: { status: 3 }, invoice: { dueDate: '2027-01-15', paidDate: '2026-12-30T00:00:00Z' } })).toBe('paid');
    expect(await draw({ milestone: { status: 3 }, invoice: { dueDate: '2027-01-15', paidDate: '2027-01-05T00:00:00Z' } })).toBe('invoiced');
    expect(await draw({ milestone: { status: 3 }, invoice: { isVoided: true, paidDate: '2026-12-01' } })).toBe('billed, no invoice yet');
  });
  test('the payment task says when the money is in', async () => {
    const note = async (o: any) => (await projectProgress(world({ milestone: { status: 3 }, ...o }).s, 9, { today: '2026-12-30' })).ready[0];
    expect(await note({ invoice: { paidDate: '2026-12-30' } })).toMatchObject({ task: 'Payment received', note: expect.stringMatching(/is in/) });
    expect(await note({ invoice: {} })).toMatchObject({ note: 'waiting for the payment' });
  });
  test('an evening photo counts for the local day', () => { expect(localDay('2026-12-29T02:00:00Z', 'America/New_York')).toBe('2026-12-28'); });
});

describe('release billing', () => {
  const run = async (o: any = {}, a: any = {}) => { const w = world(o); const r = await releaseProjectBilling(w.s, { projectID: 9, dryRun: false, ...a }); return { r, w }; };
  test('a dry run writes nothing; a real one sets Ready to Bill once', async () => {
    const dry = await run({}, { dryRun: undefined });
    expect([dry.r.status, dry.r.released.length, dry.w.s.updateContractMilestone.mock.calls.length]).toEqual(['dry_run', 1, 0]);
    const { r, w } = await run();
    expect(r).toMatchObject({ status: 'released', released: [{ milestoneID: 11, verified: true }] });
    expect(w.s.updateContractMilestone).toHaveBeenCalledWith(11, { statusName: 'Ready to Bill' });
    expect((await releaseProjectBilling(w.s, { projectID: 9, dryRun: false })).status).toBe('nothing_to_release');
    expect(w.s.updateContractMilestone).toHaveBeenCalledTimes(1);
  });
  test.each([
    ['work still open', { cabling: 1 }, /still open: "Cabling"/], ['the review is open', { review: 1 }, /not complete/],
    ['no photos that day', { photos: false }, /no photos on "Cabling" for 2026-12-28/], ['a milestone of another contract', { milestone: { contractID: 51 } }, /does not exist|another contract/],
    ['no contract', { contractID: null }, /no contract linked/], ['a review linked to nothing', { links: [] }, /not linked to any work/],
  ])('held back: %s', async (_n, o, why) => {
    const { r, w } = await run(o);
    expect(r.held[0]!.why.join('; ')).toMatch(why);
    expect(w.s.updateContractMilestone).not.toHaveBeenCalled();
  });
  test('photos on the time entry count; missing ones can be waived by a person', async () => {
    expect((await run({ photos: false, entryPhoto: true })).r.status).toBe('released');
    expect((await run({ photos: false }, { allowMissingPhotos: true })).r.status).toBe('released');
    expect((await run({ cabling: 1 }, { allowMissingPhotos: true })).r.status).toBe('nothing_to_release');
  });
  test('Autotask refusing is reported; a wrong task is an error', async () => {
    expect((await run({ refuse: true })).r).toMatchObject({ status: 'failed', failed: [{ error: 'refused' }] });
    await expect(run({}, { taskID: 4 })).rejects.toThrow(/releases no milestone/);
  });
});

describe('background release', () => {
  const setup = (o: any = {}) => {
    const w = world(o); let state: any; const sent: any[] = [];
    const db: any = { query: jest.fn(async (sql: string, p: any[]) => {
      if (sql.startsWith('SELECT value')) return { rows: state ? [{ value: state }] : [] };
      if (sql.startsWith('INSERT')) { state = JSON.parse(p[1]); return { rows: [] }; }
      return { rows: w.tables.Tasks!.filter((t) => t.description.includes('[MILESTONE-ID:')).map((data) => ({ data })) };
    }) };
    return { w, sent, pass: () => runProjectBilling(w.s, db, { now: NOW, notify: (e) => sent.push(e) }) };
  };
  test('releases once, and leaves it alone when accounting puts it back', async () => {
    const { w, sent, pass } = setup();
    expect(await pass()).toMatchObject({ released: 1, held: 0 });
    w.milestone.status = 1;
    expect(await pass()).toMatchObject({ released: 0 });
    expect(w.s.updateContractMilestone).toHaveBeenCalledTimes(1);
    expect(sent.map((e) => e.type)).toEqual(['project.billing_released']);
  });
  test('held: told once; released when the photos arrive', async () => {
    const { w, sent, pass } = setup({ photos: false });
    await pass(); await pass();
    expect(sent.map((e) => e.type)).toEqual(['project.billing_held']);
    w.s.searchTaskAttachments = async () => [{ contentType: 'image/png', attachDate: '2026-12-28T20:00:00Z' }];
    expect(await pass()).toMatchObject({ released: 1 });
  });
  test('reopened after release: told once, the milestone is not touched', async () => {
    const { w, sent, pass } = setup();
    await pass(); w.tasks[1]!.status = 1; await pass(); await pass();
    expect(sent.map((e) => e.type)).toEqual(['project.billing_released', 'project.review_reopened']);
    expect(w.s.updateContractMilestone).toHaveBeenCalledTimes(1);
  });
  test('a write Autotask ignored is never announced as released', async () => {
    const { sent, pass } = setup({ ignore: true });
    expect(await pass()).toMatchObject({ released: 0, held: 1 });
    expect(sent).toEqual([expect.objectContaining({ type: 'project.billing_held', detail: expect.stringMatching(/not confirmed/) })]);
  });
  test('a project that can’t be read doesn’t stop the others; old reviews are left alone', async () => {
    const { w, pass } = setup();
    w.tables.Tasks!.unshift({ ...w.tasks[1]!, id: 20, projectID: 404 });
    expect(await pass()).toMatchObject({ released: 1, errors: [expect.stringMatching(/404/)] });
    const old = setup(); old.w.tasks[1]!.completedDateTime = '2026-10-01T00:00:00Z';
    expect(await old.pass()).toMatchObject({ released: 0, held: 0 });
  });
  test('off by default', () => { expect(SETTINGS.find((x) => x.key === 'projects.releaseBilling')!.envDefault({})).toBe(false); });
});

test('completing a review says what happens to its billing; other tasks say nothing', async () => {
  const s = (description: string) => ({ getTask: async () => ({ projectID: 9, description }) }) as any;
  expect(await reviewCompletedNote(s('[MILESTONE-ID:11]'), 2)).toMatch(/autotask_release_project_billing \(projectID 9, taskID 2\)/);
  expect(await reviewCompletedNote(s('Cabling'), 1)).toBe('');
  expect(await reviewCompletedNote({ getTask: async () => { throw new Error('down'); } } as any, 1)).toBe('');
});

describe('through the tools', () => {
  const logger = new Logger('error');
  const service = new AutotaskService({ autotask: { username: 'u', secret: 's', integrationCode: 'i' } } as any, logger);
  const handler = new AutotaskToolHandler(service, logger);
  const text = async (name: string, args: any) => JSON.stringify(await handler.callTool(name, args));
  test('plan answers a plan and writes nothing', async () => {
    const t = await text('autotask_plan_project', office());
    expect(t).toMatch(/15 task\(s\), 92 h\. Nothing was written/);
  });
  test('release: dry run first, and a write needs confirm', async () => {
    const w = world(); Object.assign(service, w.s);
    expect(await text('autotask_release_project_billing', { projectID: 9 })).toMatch(/DRY RUN/);
    await text('autotask_release_project_billing', { projectID: 9, dryRun: false });
    expect(w.s.updateContractMilestone).not.toHaveBeenCalled();
    expect(await text('autotask_release_project_billing', { projectID: 9, dryRun: false, confirm: true })).toMatch(/Moved to Ready to Bill/);
    expect(w.s.updateContractMilestone).toHaveBeenCalledTimes(1);
  });
});
