// Links between a ticket and extra devices: written and deleted under the ticket (the top-level route only reads).
import { AutotaskService } from '../src/services/autotask.service';
import { AutotaskToolHandler } from '../src/handlers/tool.handler';
import { Logger } from '../src/utils/logger';
import type { McpServerConfig } from '../src/types/mcp';

const logger = new Logger('error');
const config: McpServerConfig = { name: 't', version: '0', autotask: { username: 'u@e.com', secret: 's', integrationCode: 'ic', apiUrl: 'https://x/ATServicesRest/' } };
afterEach(() => jest.restoreAllMocks());

const make = (o: { ticket?: any; ci?: any; links?: any[] } = {}) => {
  const links = o.links ?? [];
  const http = {
    get: jest.fn(async (e: string, id: number) => e === 'Tickets' ? { id, ticketNumber: 'T20261231.0001', companyID: 0, configurationItemID: 5, ...o.ticket }
      : e === 'ConfigurationItems' ? (o.ci === null ? null : { id, companyID: 0, isActive: true, referenceTitle: 'LAPTOP-1', ...o.ci }) : links.find((l) => l.id === id) ?? null),
    query: jest.fn(async () => links),
    childCreate: jest.fn(async () => 900), childDelete: jest.fn(async () => undefined),
  };
  const svc = new AutotaskService(config, logger);
  jest.spyOn(svc as any, 'ensureClient').mockResolvedValue(http);
  return { http, svc };
};

test('links under the ticket; company 0 is a company', async () => {
  const { http, svc } = make();
  expect(await svc.addTicketConfigurationItem(500, 7)).toMatchObject({ status: 'added', associationID: 900, deviceName: 'LAPTOP-1' });
  expect(http.childCreate).toHaveBeenCalledWith('Tickets', 500, 'AdditionalConfigurationItems', { ticketID: 500, configurationItemID: 7 });
});

test.each([
  ['another company', { ci: { companyID: 3 } }, 'refused'], ['no company', { ci: { companyID: null } }, 'refused'], ['inactive', { ci: { isActive: false } }, 'refused'],
  ['missing', { ci: null }, 'device_not_found'], ['the main device', { ticket: { configurationItemID: 7 } }, 'already_main_device'],
  ['linked already', { links: [{ id: 1, configurationItemID: 7 }] }, 'already_there'],
  ['a 101st', { links: Array.from({ length: 100 }, (_, n) => ({ id: n + 1, configurationItemID: 1000 + n })) }, 'refused'],
])('%s: nothing written', async (_n, o, status) => {
  const { http, svc } = make(o as any);
  expect((await svc.addTicketConfigurationItem(500, 7)).status).toBe(status);
  expect(http.childCreate).not.toHaveBeenCalled();
});

test('removes under the link\'s own ticket; a link on another ticket is refused', async () => {
  const { http, svc } = make({ links: [{ id: 900, ticketID: 500 }] });
  await expect(svc.removeTicketConfigurationItem(900, 501)).rejects.toThrow('is on ticket 500');
  await expect(svc.removeTicketConfigurationItem(901)).rejects.toThrow('not found');
  expect(http.childDelete).not.toHaveBeenCalled();
  await svc.removeTicketConfigurationItem(900);
  expect(http.childDelete).toHaveBeenCalledWith('Tickets', 500, 'AdditionalConfigurationItems', 900);
});

test('a new ticket reports a device that was refused; the tool says why', async () => {
  const { svc } = make({ ci: { isActive: false } });
  jest.spyOn(svc, 'createTicket').mockResolvedValue(500); jest.spyOn(svc, 'getTicket').mockResolvedValue({ id: 500 } as any);
  expect((await svc.createTicketWithConfigurationItems({}, [7])).linkErrors).toEqual([{ configurationItemID: 7, error: 'The device is inactive. Nothing written.' }]);
  const r = await new AutotaskToolHandler(svc, logger).callTool('autotask_add_ticket_configuration_item', { ticketID: 500, configurationItemID: 7 });
  expect(r.content[0]!.text).toContain('Not linked: The device is inactive');
});
