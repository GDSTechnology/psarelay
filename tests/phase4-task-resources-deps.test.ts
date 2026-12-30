// Task secondary resources + predecessors (Phase 4 §5.4/§5.5, #45). Mocked http.

import { AutotaskService } from '../src/services/autotask.service';
import { Logger } from '../src/utils/logger';
import type { McpServerConfig } from '../src/types/mcp';

const logger = new Logger('error');
const config: McpServerConfig = { name: 't', version: '0', autotask: { username: 'u@e.com', secret: 's', integrationCode: 'ic', apiUrl: 'https://x/ATServicesRest/' } };
function withHttp(fake: any) {
  const service = new AutotaskService(config, logger);
  jest.spyOn(service as any, 'ensureClient').mockResolvedValue(fake);
  return service;
}
afterEach(() => jest.restoreAllMocks());

describe('task secondary resources', () => {
  test('list queries by taskID', async () => {
    const query = jest.fn().mockResolvedValue([{ id: 1, resourceID: 5, roleID: 9 }]);
    const svc = withHttp({ query });
    const r = await svc.listTaskResources(42);
    expect(query).toHaveBeenCalledWith('TaskSecondaryResources', [{ op: 'eq', field: 'taskID', value: 42 }], expect.anything());
    expect(r).toHaveLength(1);
  });
  test('add creates the row under the task', async () => {
    const childCreate = jest.fn().mockResolvedValue(77);
    const svc = withHttp({ childCreate });
    expect(await svc.addTaskResource(42, 5, 9)).toBe(77);
    expect(childCreate).toHaveBeenCalledWith('Tasks', 42, 'SecondaryResources', { taskID: 42, resourceID: 5, roleID: 9 });
  });
  test('add without a role takes the default one; without any nothing is written', async () => {
    const childCreate = jest.fn().mockResolvedValue(77);
    const svc = withHttp({ childCreate });
    const role = jest.spyOn(svc as any, 'resolveResourceDefaultRole').mockResolvedValueOnce(12).mockResolvedValueOnce(null);
    await svc.addTaskResource(42, 5);
    expect(role).toHaveBeenCalledWith(5);
    expect(childCreate.mock.calls[0]![3]).toMatchObject({ roleID: 12 });
    await expect(svc.addTaskResource(42, 5)).rejects.toThrow('no default role');
    expect(childCreate).toHaveBeenCalledTimes(1);
  });
  test('remove deletes under the task the row belongs to', async () => {
    const childDelete = jest.fn().mockResolvedValue(undefined);
    const svc = withHttp({ childDelete, get: jest.fn().mockResolvedValueOnce({ id: 77, taskID: 42 }).mockResolvedValueOnce(null) });
    await svc.removeTaskResource(77);
    expect(childDelete).toHaveBeenCalledWith('Tasks', 42, 'SecondaryResources', 77);
    await expect(svc.removeTaskResource(78)).rejects.toThrow('78 not found');
    expect(childDelete).toHaveBeenCalledTimes(1);
  });
});

describe('task predecessors', () => {
  test('list queries by successorTaskID', async () => {
    const query = jest.fn().mockResolvedValue([{ id: 3, predecessorTaskID: 10, successorTaskID: 20, lagDays: 0 }]);
    const svc = withHttp({ query });
    await svc.listTaskPredecessors(20);
    expect(query).toHaveBeenCalledWith('TaskPredecessors', [{ op: 'eq', field: 'successorTaskID', value: 20 }], expect.anything());
  });
  test('add links predecessor → successor with lag, under the successor', async () => {
    const childCreate = jest.fn().mockResolvedValue(88);
    const svc = withHttp({ childCreate });
    expect(await svc.addTaskPredecessor(20, 10, 2)).toBe(88);
    expect(childCreate).toHaveBeenCalledWith('Tasks', 20, 'Predecessors', { successorTaskID: 20, predecessorTaskID: 10, lagDays: 2 });
  });
  test('remove deletes under the successor', async () => {
    const childDelete = jest.fn().mockResolvedValue(undefined);
    const svc = withHttp({ childDelete, get: jest.fn().mockResolvedValue({ id: 88, predecessorTaskID: 10, successorTaskID: 20 }) });
    await svc.removeTaskPredecessor(88);
    expect(childDelete).toHaveBeenCalledWith('Tasks', 20, 'Predecessors', 88);
  });
});
