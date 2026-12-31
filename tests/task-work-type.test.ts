// A project task with an assigned resource needs a work type: Autotask answers HTTP 500 "billingCodeID is a
// required field when a Resource is assigned to a Task" otherwise (seen from a project plan build). PSArelay
// fills it in — the caller's, else the project's most-used one, else the console default — and refuses
// (create_task) or leaves the task unassigned (plan builds) when there is none. Autotask is mocked.

import { AutotaskService } from '../src/services/autotask.service';
import { pickProjectWorkType, TaskWorkTypeRequiredError } from '../src/utils/task-work-type';
import { setOverride, _resetSettings } from '../src/admin/settings';
import { TOOL_DEFINITIONS } from '../src/handlers/tool.definitions';
import { Logger } from '../src/utils/logger';
import type { McpServerConfig } from '../src/types/mcp';
import type { ProjectBuildPlan } from '../src/utils/project-plan';

const config: McpServerConfig = { name: 't', version: '0', autotask: { username: 'u@e.com', secret: 's', integrationCode: 'ic', apiUrl: 'https://x/ATServicesRest/' } };
const mk = () => { const s = new AutotaskService(config, new Logger('error')); jest.spyOn(s, 'getPicklistValues').mockResolvedValue([{ value: '1', label: 'New' }]); return s; };
const body = (res: any) => JSON.parse(res.content[0].text) as { message: string; data: any };
afterEach(() => { jest.restoreAllMocks(); _resetSettings(); });

const WORK_TYPES = [
  { id: 30, name: 'Project Labor', active: true },
  { id: 31, name: 'Remote Support', active: true },
  { id: 32, name: 'Old Labor', active: false },
];

/** A service whose Autotask answers `projectTasks` for the project's tasks with a work type. */
function withHttp(projectTasks: Array<{ id: number; billingCodeID: number }>) {
  const s = mk();
  const http = {
    query: jest.fn(async (entity: string, ..._rest: any[]) => (entity === 'Tasks' ? projectTasks : [])),
    childCreate: jest.fn(async (..._a: any[]) => 900),
    childUpdate: jest.fn(async (..._a: any[]) => undefined),
  };
  jest.spyOn(s as any, 'ensureClient').mockResolvedValue(http);
  jest.spyOn(s, 'getWorkTypes').mockResolvedValue(WORK_TYPES);
  return { s, http };
}

describe('pickProjectWorkType', () => {
  test('the most-used active work type; inactive ones and blanks are skipped', () => {
    expect(pickProjectWorkType([{ billingCodeID: 31 }, { billingCodeID: 30 }, { billingCodeID: 30 }, { billingCodeID: null }], WORK_TYPES)).toEqual({ id: 30, name: 'Project Labor' });
    expect(pickProjectWorkType([{ billingCodeID: 32 }, { billingCodeID: 32 }, { billingCodeID: 31 }], WORK_TYPES)).toEqual({ id: 31, name: 'Remote Support' });
  });
  test('a tie goes to the one seen first; none → null', () => {
    expect(pickProjectWorkType([{ billingCodeID: 31 }, { billingCodeID: 30 }], WORK_TYPES)?.id).toBe(31);
    expect(pickProjectWorkType([{ billingCodeID: 32 }], WORK_TYPES)).toBeNull();
    expect(pickProjectWorkType([], WORK_TYPES)).toBeNull();
  });
});

describe('defaultTaskWorkType', () => {
  test("the project's tasks first, asking Autotask only for tasks that have one", async () => {
    const { s, http } = withHttp([{ id: 1, billingCodeID: 31 }]);
    setOverride('tasks.defaultWorkType', 30);
    expect(await s.defaultTaskWorkType(77)).toEqual({ id: 31, name: 'Remote Support', source: 'project' });
    expect(http.query.mock.calls[0]![1]).toEqual([{ op: 'eq', field: 'projectID', value: 77 }, { op: 'exist', field: 'billingCodeID' }]);
  });
  test('then the console setting, only when it is an active work type', async () => {
    const { s } = withHttp([]);
    expect(await s.defaultTaskWorkType(77)).toBeNull();
    setOverride('tasks.defaultWorkType', 30);
    expect(await s.defaultTaskWorkType(77)).toEqual({ id: 30, name: 'Project Labor', source: 'setting' });
    setOverride('tasks.defaultWorkType', 32);
    expect(await s.defaultTaskWorkType(77)).toBeNull();
  });
});

describe('createTask / updateTask', () => {
  test('a resource with no work type gets the default before Autotask sees it', async () => {
    const { s, http } = withHttp([{ id: 1, billingCodeID: 30 }]);
    await s.createTask({ projectID: 77, title: 'Install', assignedResourceID: 5, assignedResourceRoleID: 29 });
    expect(http.childCreate.mock.calls[0]![3]).toMatchObject({ assignedResourceID: 5, billingCodeID: 30 });
  });
  test('no default anywhere → TaskWorkTypeRequiredError with the active choices; nothing sent', async () => {
    const { s, http } = withHttp([]);
    const err = await s.createTask({ projectID: 77, title: 'Install', assignedResourceID: 5 }).catch((e) => e);
    expect(err).toBeInstanceOf(TaskWorkTypeRequiredError);
    expect(err.choices).toEqual([{ id: 30, name: 'Project Labor' }, { id: 31, name: 'Remote Support' }]);
    expect(http.childCreate).not.toHaveBeenCalled();
  });
  test('no resource, or a work type given → no lookup', async () => {
    const { s, http } = withHttp([]);
    await s.createTask({ projectID: 77, title: 'Plan' });
    await s.createTask({ projectID: 77, title: 'Install', assignedResourceID: 5, billingCodeID: 31 });
    expect(http.query).not.toHaveBeenCalled();
    expect(http.childCreate.mock.calls[1]![3]).toMatchObject({ billingCodeID: 31 });
  });
  test('update: assigning a resource fills a work type only when the task has none', async () => {
    const { s, http } = withHttp([{ id: 1, billingCodeID: 30 }]);
    const getTask = jest.spyOn(s, 'getTask').mockResolvedValueOnce({ id: 8, billingCodeID: null } as any).mockResolvedValueOnce({ id: 9, billingCodeID: 31 } as any);
    await s.updateTask(8, { projectID: 77, assignedResourceID: 5 });
    await s.updateTask(9, { projectID: 77, assignedResourceID: 5 });
    expect(http.childUpdate.mock.calls[0]![4]).toMatchObject({ billingCodeID: 30 });
    expect(http.childUpdate.mock.calls[1]![4]).not.toHaveProperty('billingCodeID');
    await s.updateTask(10, { projectID: 77, title: 'x' });
    expect(getTask).toHaveBeenCalledTimes(2); // no resource in the update → no read
  });
});

describe('project plan builds', () => {
  const plan: ProjectBuildPlan = {
    name: 'ITIL migration', phases: [],
    tasks: [
      { ref: 't1', title: 'Discovery', estimatedHours: 2, assignedResourceID: 5 },
      { ref: 't2', title: 'Cutover', estimatedHours: 2, assignedResourceID: 5, billingCodeID: 31 },
    ],
  };
  function svc() {
    const s = mk();
    jest.spyOn(s, 'getCompany').mockResolvedValue({ id: 0 } as any);
    jest.spyOn(s, 'resolveResourceDefaultRole').mockResolvedValue(29);
    jest.spyOn(s as any, 'ensureClient').mockResolvedValue({ query: jest.fn(async () => ([])) });
    jest.spyOn(s, 'createProject').mockResolvedValue(500);
    const ids = [701, 702];
    const createTask = jest.spyOn(s, 'createTask').mockImplementation(async () => ids.shift()!);
    return { s, createTask };
  }
  test("no work type anywhere: that task is created unassigned and the error says why; a task's own work type is used", async () => {
    const { s, createTask } = svc();
    const lookup = jest.spyOn(s, 'defaultTaskWorkType').mockResolvedValue(null);
    const r = await s.buildProjectFromPlan({ plan, companyID: 0, dryRun: false });
    expect(r.status).toBe('built_with_errors');
    expect(createTask.mock.calls[0]![0]).not.toHaveProperty('assignedResourceID');
    expect(createTask.mock.calls[1]![0]).toMatchObject({ assignedResourceID: 5, billingCodeID: 31 });
    expect((r.errors as any[])).toEqual([expect.objectContaining({ step: 'resource', ref: 't1', detail: expect.stringContaining('work type') })]);
    expect(lookup).toHaveBeenCalledTimes(1);
  });
  test('the default is looked up once per build; plan.billingCodeID covers every task without one', async () => {
    const a = svc();
    const lookup = jest.spyOn(a.s, 'defaultTaskWorkType').mockResolvedValue({ id: 30, name: 'Project Labor', source: 'setting' });
    await a.s.buildProjectFromPlan({ plan: { ...plan, tasks: [plan.tasks[0]!, { ...plan.tasks[0]!, ref: 't3', title: 'Design' }] }, companyID: 0, dryRun: false });
    expect(a.createTask.mock.calls.map((c) => (c[0] as any).billingCodeID)).toEqual([30, 30]);
    expect(lookup).toHaveBeenCalledTimes(1);

    const b = svc();
    const none = jest.spyOn(b.s, 'defaultTaskWorkType');
    const r = await b.s.buildProjectFromPlan({ plan: { ...plan, billingCodeID: 30 }, companyID: 0, dryRun: false });
    expect(r.status).toBe('built');
    expect(b.createTask.mock.calls.map((c) => (c[0] as any).billingCodeID)).toEqual([30, 31]);
    expect(none).not.toHaveBeenCalled();
  });
});

describe('autotask_create_task / autotask_update_task', () => {
  const { AutotaskToolHandler } = require('../src/handlers/tool.handler');
  test('the reply says which work type was filled in', async () => {
    const s = mk();
    jest.spyOn(s, 'defaultTaskWorkType').mockResolvedValue({ id: 30, name: 'Project Labor', source: 'project' });
    const create = jest.spyOn(s, 'createTask').mockResolvedValue(900);
    jest.spyOn(s, 'getTask').mockResolvedValue({ id: 900, title: 'Install', taskNumber: 'T1' } as any);
    const res = await new AutotaskToolHandler(s, new Logger('error')).callTool('autotask_create_task', { projectID: 77, title: 'Install', assignedResourceID: 5 });
    expect(create.mock.calls[0]![0]).toMatchObject({ billingCodeID: 30 });
    expect(body(res).message).toContain("work type Project Labor (the project's usual one)");
  });
  test('no work type anywhere → needs_work_type with the choices; nothing written', async () => {
    const s = mk();
    jest.spyOn(s, 'defaultTaskWorkType').mockResolvedValue(null);
    jest.spyOn(s, 'getWorkTypes').mockResolvedValue(WORK_TYPES);
    const create = jest.spyOn(s, 'createTask').mockResolvedValue(900);
    const res = await new AutotaskToolHandler(s, new Logger('error')).callTool('autotask_create_task', { projectID: 77, title: 'Install', assignedResourceID: 5 });
    expect(create).not.toHaveBeenCalled();
    expect(body(res).data).toMatchObject({ status: 'needs_work_type', choices: [{ id: 30, name: 'Project Labor' }, { id: 31, name: 'Remote Support' }] });
    expect(body(res).message).toMatch(/Nothing was written/);
  });
  test('a work type by name is resolved to its id', async () => {
    const s = mk();
    jest.spyOn(s, 'getWorkTypes').mockResolvedValue(WORK_TYPES);
    jest.spyOn(s, 'validateWorkType').mockResolvedValue({ ok: true, name: 'Remote Support' });
    const lookup = jest.spyOn(s, 'defaultTaskWorkType');
    const update = jest.spyOn(s, 'updateTask').mockResolvedValue();
    jest.spyOn(s, 'getTask').mockResolvedValue({ id: 8, title: 'Install', taskNumber: 'T8' } as any);
    const res = await new AutotaskToolHandler(s, new Logger('error')).callTool('autotask_update_task', { id: 8, projectID: 77, assignedResourceID: 5, workType: 'remote support' });
    expect(update).toHaveBeenCalledWith(8, expect.objectContaining({ billingCodeID: 31 }));
    expect(update.mock.calls[0]![1]).not.toHaveProperty('workType');
    expect(lookup).not.toHaveBeenCalled();
    expect(body(res).message).toContain('work type Remote Support');
  });
  test('both tools and the build plan advertise the work type', () => {
    const props = (n: string) => TOOL_DEFINITIONS.find((t) => t.name === n)!.inputSchema.properties as any;
    expect(props('autotask_create_task').workType).toBeDefined();
    expect(props('autotask_update_task').workType).toBeDefined();
    expect(props('autotask_build_project_from_plan').plan.properties.billingCodeID).toBeDefined();
    expect(props('autotask_build_project_from_plan').plan.properties.tasks.items.properties.billingCodeID).toBeDefined();
  });
});
