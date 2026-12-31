// New plan tasks: status (own / plan / the tenant's "New", checked in the dry run) and dates (the project's).
// Also the field lookup for tasks, and opportunity attachments. No I/O.
import { AutotaskToolHandler } from '../src/handlers/tool.handler';
import { AutotaskService } from '../src/services/autotask.service';
import { PicklistCache } from '../src/services/picklist.cache';
import { Logger } from '../src/utils/logger';
import type { McpServerConfig } from '../src/types/mcp';
import type { ProjectBuildPlan } from '../src/utils/project-plan';

const logger = new Logger('error');
const config: McpServerConfig = { name: 't', version: '0', autotask: { username: 'u@e.com', secret: 's', integrationCode: 'ic', apiUrl: 'https://x/ATServicesRest/' } };
const STATUSES = [{ value: '7', label: 'New', isActive: true }, { value: '8', label: 'In Progress', isActive: true }, { value: '2', label: 'Old', isActive: false }];
const PROJECT = { id: 500, projectName: 'Site A', startDateTime: '2026-03-02T00:00:00.000Z', endDateTime: '2026-03-31T00:00:00.000Z' };

function setup(statuses: unknown = STATUSES) {
  const s = new AutotaskService(config, logger);
  jest.spyOn(s, 'getProject').mockResolvedValue(PROJECT as any);
  jest.spyOn(s, 'getCompany').mockResolvedValue({ id: 9 } as any);
  jest.spyOn(s, 'getProjectBuildState').mockResolvedValue({ phases: [], tasks: [{ id: 701, title: 'Survey' }], noteTitles: [] } as any);
  const picks = jest.spyOn(s, 'getPicklistValues');
  if (statuses instanceof Error) picks.mockRejectedValue(statuses); else picks.mockResolvedValue(statuses as any);
  let n = 800;
  const createTask = jest.spyOn(s, 'createTask').mockImplementation(async () => n++);
  return { s, createTask };
}
const plan = (extra: Partial<ProjectBuildPlan> = {}, task: Record<string, unknown> = {}): ProjectBuildPlan => ({ name: 'CO 1', phases: [], tasks: [{ ref: 't1', title: 'Install', estimatedHours: 2, ...task }], ...extra } as ProjectBuildPlan);
afterEach(() => jest.restoreAllMocks());

describe('status of new plan tasks', () => {
  test("defaults to the tenant's New, by name", async () => {
    const { s, createTask } = setup();
    expect((await s.extendProject({ projectID: 500, plan: plan() })).taskStatus).toEqual({ value: 7, label: 'New' });
    await s.extendProject({ projectID: 500, plan: plan(), dryRun: false });
    expect(createTask.mock.calls[0]![0]).toMatchObject({ status: 7, taskType: 1 });
  });
  test("the plan's status, and a task's own before it", async () => {
    const { s, createTask } = setup();
    const p = plan({ status: 8, tasks: [{ ref: 'a', title: 'A', estimatedHours: 1 }, { ref: 'b', title: 'B', estimatedHours: 1, status: 7 }] });
    await s.extendProject({ projectID: 500, plan: p, dryRun: false });
    expect(createTask.mock.calls.map((c) => (c[0] as any).status)).toEqual([8, 7]);
  });
  test.each([[{ status: 2 }, {}], [{}, { status: 99 }]])('an inactive or unknown status fails the dry run (%j %j)', async (p, t) => {
    const { s, createTask } = setup();
    for (const dryRun of [true, false]) {
      const r = await s.extendProject({ projectID: 500, plan: plan(p, t), dryRun });
      expect(r).toMatchObject({ status: 'validation_failed', step: 'task_status' });
      expect(JSON.stringify(r.detail)).toContain('8 = In Progress');
    }
    expect(createTask).not.toHaveBeenCalled();
  });
  test('statuses that cannot be read stop the build before anything is written', async () => {
    const { s } = setup(new Error('HTTP 500'));
    const createProject = jest.spyOn(s, 'createProject').mockResolvedValue(1);
    jest.spyOn(s as any, 'findProjectByBuildKey').mockResolvedValue(null);
    const r = await s.buildProjectFromPlan({ plan: plan(), companyID: 9, dryRun: false });
    expect(r).toMatchObject({ status: 'validation_failed', step: 'task_status' });
    expect(createProject).not.toHaveBeenCalled();
  });
  test('a plan that only reuses tasks needs no status lookup', async () => {
    const { s } = setup(new Error('HTTP 500'));
    expect((await s.extendProject({ projectID: 500, plan: plan({}, { title: 'Survey' }) })).status).toBe('dry_run');
  });
});

describe('dates of new tasks', () => {
  const { s } = { s: new AutotaskService(config, logger) };
  test("without dates a plan task takes the project's", async () => {
    const x = setup();
    await x.s.extendProject({ projectID: 500, plan: plan(), dryRun: false });
    expect(x.createTask.mock.calls[0]![0]).toMatchObject({ startDateTime: '2026-03-02T00:00:00Z', endDateTime: '2026-03-31T00:00:00Z' });
  });
  test('given dates are kept, and a task never ends before it starts', () => {
    const both = { startDateTime: '2026-03-05T00:00:00Z', endDateTime: '2026-03-06T00:00:00Z' };
    expect(s.fillTaskDates({ ...both }, PROJECT)).toEqual([]);
    const late: Record<string, any> = { startDateTime: '2026-05-01T00:00:00Z' };
    expect(s.fillTaskDates(late, PROJECT)).toEqual([]);
    expect(late.endDateTime).toBeUndefined();
    const early: Record<string, any> = { endDateTime: '2026-01-01T00:00:00Z' };
    expect(s.fillTaskDates(early, PROJECT)).toEqual([]);
    const start: Record<string, any> = { startDateTime: '2026-03-10T00:00:00Z' };
    expect(s.fillTaskDates(start, PROJECT)).toEqual(['end 2026-03-31']);
    expect(s.fillTaskDates({}, null)).toEqual([]);
  });
});

describe('weekends (Autotask moves a weekend date to Monday)', () => {
  const s = new AutotaskService(config, logger);
  const end = (endDateTime: string, task: Record<string, any> = {}) => { s.fillTaskDates(task, { startDateTime: '2026-12-30T00:00:00Z', endDateTime }); return task.endDateTime; };
  test('a project that ends on a weekend gives its tasks the Friday before', () => {
    expect(end('2027-01-31T00:00:00.000Z')).toBe('2027-01-29T00:00:00Z'); // Sunday
    expect(end('2027-01-30T00:00:00.000Z')).toBe('2027-01-29T00:00:00Z'); // Saturday
    expect(end('2027-01-29T00:00:00.000Z')).toBe('2027-01-29T00:00:00Z');
    expect(end('2027-01-31T00:00:00.000Z', { startDateTime: '2027-01-30T00:00:00Z' })).toBe('2027-01-31T00:00:00Z'); // never before it starts
  });
  test('a given weekend date is kept and pointed out', async () => {
    const x = setup();
    expect(await x.s.extendProject({ projectID: 500, plan: plan({}, { startDate: '2026-03-06', endDate: '2026-03-07' }) })).toMatchObject({ weekendDates: expect.stringContaining('1 task(s)') });
    expect(await x.s.extendProject({ projectID: 500, plan: plan() })).not.toHaveProperty('weekendDates');
  });
});

describe('tools', () => {
  const call = async (svc: AutotaskService, name: string, args: Record<string, unknown>) => {
    const r = await (new AutotaskToolHandler(svc, logger) as any).callTool(name, args);
    return { isError: !!r.isError, text: r.content[0].text as string };
  };
  test('create_task fills in the project dates and says so', async () => {
    const { s, createTask } = setup();
    jest.spyOn(s, 'getTask').mockResolvedValue({ id: 800, title: 'Install' } as any);
    jest.spyOn(s, 'readEntityForVerification').mockResolvedValue(null);
    const r = await call(s, 'autotask_create_task', { projectID: 500, title: 'Install', status: 7 });
    expect(createTask.mock.calls[0]![0]).toMatchObject({ startDateTime: '2026-03-02T00:00:00Z', endDateTime: '2026-03-31T00:00:00Z' });
    expect(r.text).toContain("start 2026-03-02, end 2026-03-31 (the project's dates)");
  });
  test.each(['Tasks', 'ProjectTasks', 'task'])('get_field_info reads %s from Tasks', async (entityType) => {
    const { s } = setup();
    const info = jest.spyOn(s, 'getFieldInfo').mockResolvedValue([{ name: 'status', isPickList: true, picklistValues: [] }] as any);
    expect((await call(s, 'autotask_get_field_info', { entityType, fieldName: 'status' })).text).toContain('Field info for');
    expect(info).toHaveBeenCalledWith('Tasks');
  });
  test('get_field_info: no definitions is an error, not an empty answer', async () => {
    const { s } = setup();
    jest.spyOn(s, 'getFieldInfo').mockRejectedValue(new Error('HTTP 404'));
    const r = await call(s, 'autotask_get_field_info', { entityType: 'Tsks' });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('no field definitions for');
  });
  test('opportunity attachments: list, details, and text only on request', async () => {
    const { s } = setup();
    jest.spyOn(s, 'getOpportunity').mockResolvedValue({ id: 3, title: 'Deal' } as any);
    const childQuery = jest.fn().mockResolvedValue([{ id: 5, title: 'Signed quote', fullPath: 'q.txt', data: null }]);
    const childGet = jest.fn().mockResolvedValue({ id: 5, title: 'Signed quote', fullPath: 'q.txt', opportunityID: 3 });
    const get = jest.fn().mockResolvedValue({ id: 5, title: 'Signed quote', fullPath: 'q.txt', opportunityID: 3, data: Buffer.from('hello there').toString('base64') });
    jest.spyOn(s as any, 'ensureClient').mockResolvedValue({ childQuery, childGet, get });
    expect((await call(s, 'autotask_search_opportunity_attachments', { opportunityId: 3 })).text).toContain('Signed quote');
    expect(childQuery).toHaveBeenCalledWith('Opportunities', 3, 'Attachments');
    await call(s, 'autotask_get_opportunity_attachment', { opportunityId: 3, attachmentId: 5 });
    expect(get).not.toHaveBeenCalled();
    const t = await call(s, 'autotask_get_opportunity_attachment', { opportunityId: 3, attachmentId: 5, includeText: true });
    expect(get).toHaveBeenCalledWith('OpportunityAttachments', 5);
    expect(t.text).toContain('hello there');
    expect(t.text).not.toContain(Buffer.from('hello there').toString('base64'));
    expect((await call(s, 'autotask_get_opportunity_attachment', { opportunityId: 4, attachmentId: 5, includeText: true })).text).toContain('No opportunity attachment found');
  });
});

test('a failed field read is not remembered', async () => {
  const load = jest.fn().mockRejectedValueOnce(new Error('HTTP 500')).mockResolvedValue([{ name: 'status' }]);
  const c = new PicklistCache(logger, load as any);
  expect(await c.getFields('Tasks')).toEqual([]);
  expect(await c.getFields('Tasks')).toHaveLength(1);
});
test('updatePhase writes under the project it belongs to', async () => {
  const { s } = setup();
  const childUpdate = jest.fn().mockResolvedValue(undefined);
  jest.spyOn(s as any, 'ensureClient').mockResolvedValue({ childUpdate, get: jest.fn().mockResolvedValue({ id: 5, projectID: 77 }) });
  await s.updatePhase(5, { title: 'Renamed' } as any);
  expect(childUpdate).toHaveBeenCalledWith('Projects', 77, 'Phases', 5, { title: 'Renamed' });
});
