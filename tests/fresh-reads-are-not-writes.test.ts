// Regression (2026-12-24): autotask_create_holiday got a 404 and changed nothing, yet raised "failed after writing to
// Autotask": its fresh lookups (noCache) were counted as writes. The alert also carried a whole HTML error page.

import { AutotaskHttpClient, setWriteListener, _resetRateLimitCooldowns } from '../src/services/autotask-http';
import { runInOperation } from '../src/utils/operation-context';
import { saveHoliday } from '../src/holidays/service';
import { Logger } from '../src/utils/logger';

const PAGE = '<!DOCTYPE html PUBLIC "x">\r\n<html><head><title>404 - File or directory not found.</title><style>body{margin:0}</style></head></html>';
const answer = (status: number, text: string) => ({ ok: status < 300, status, headers: { get: () => null }, text: async () => text }) as unknown as Response;
const client = () => new AutotaskHttpClient('api@example.com', 's', 'ic', 'https://webservices3.autotask.net/ATServicesRest/', new Logger('error'));
const sent: string[] = [];
const wire = (create: () => Response) => {
  _resetRateLimitCooldowns(); sent.length = 0;
  global.fetch = jest.fn(async (url: string, init: RequestInit) => {
    const path = String(url).replace(/^.*\/v1\.0/i, '');
    if (!/\/query/i.test(path)) { sent.push(`${init.method} ${path}`); return create(); }
    return answer(200, JSON.stringify({ items: path.startsWith('/HolidaySets') ? [{ id: 1, holidaySetName: 'Main' }] : [], pageDetails: {} }));
  }) as unknown as typeof fetch;
};
afterEach(() => setWriteListener(null));

test('a refused holiday leaves no writes on the operation, and the error is one line', async () => {
  wire(() => answer(404, PAGE));
  const listener = jest.fn(); setWriteListener(listener);
  const op = { operationId: 'o', writes: [] };
  const err = await runInOperation(op, () => saveHoliday(client(), { name: 'X-2027', date: '2027-03-05', holidaySetID: 1 })).then(() => null, (e) => e);
  expect(err.message).toBe('Autotask POST /HolidaySets/1/Holidays failed: HTTP 404: 404 - File or directory not found. (Autotask answered with a web page)');
  expect(op.writes).toEqual([]);
  expect(listener).not.toHaveBeenCalled();
});

test('an accepted one records exactly that write, sent to its holiday set', async () => {
  wire(() => answer(200, JSON.stringify({ itemId: 77 })));
  const op = { operationId: 'o', writes: [] as any[] };
  await runInOperation(op, () => saveHoliday(client(), { name: 'X-2027', date: '2027-03-05', holidaySetID: 1 }));
  expect(sent).toEqual(['POST /HolidaySets/1/Holidays']);
  expect(op.writes).toHaveLength(1);
  expect(op.writes[0]).toMatchObject({ method: 'POST', path: '/HolidaySets/1/Holidays', entityId: 77 });
});
