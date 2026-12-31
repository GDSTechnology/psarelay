// Postgres restarting must not end the process (#305): a checked-out connection has no pool listener of its own.
import { EventEmitter } from 'events';
const pools: EventEmitter[] = [];
jest.mock('pg', () => ({ Pool: class extends EventEmitter { constructor() { super(); pools.push(this); } async end() { /* nothing open */ } }, Client: class {} }));
import { closePool, getPool } from '../src/db/pool';
import { Logger } from '../src/utils/logger';

test('an error on any connection of the pool is logged, not thrown', async () => {
  const logger = new Logger('error'); const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
  getPool(logger, { MCP_PG_ENABLED: 'true', MCP_PG_HOST: 'h', MCP_PG_DATABASE: 'd', MCP_PG_USER: 'u', MCP_PG_PASSWORD: 'p' } as any);
  const client = new EventEmitter();
  pools[0]!.emit('connect', client);
  expect(() => client.emit('error', new Error('terminating connection due to administrator command'))).not.toThrow();
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('administrator command'));
  await closePool();
});
