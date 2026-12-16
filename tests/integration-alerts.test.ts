import { integrationAlertHandlers } from '../src/services/integration-alerts';
import { _setNotifier, NOTIFY_EVENTS, type NotifyEvent } from '../src/services/notifier';
import { runWithRequestContext } from '../src/utils/request-context';
import { TOOL_DEFINITIONS } from '../src/handlers/tool.definitions';

const handler = new Map(integrationAlertHandlers()).get('autotask_integration_alert')!;
const service = { tokenId: 1, tokenName: 'booking', resourceId: null, delegate: false };

describe('autotask_integration_alert (booking app → alert channels)', () => {
  let sent: NotifyEvent[];
  beforeEach(() => { sent = []; _setNotifier({ emit: (e: NotifyEvent) => { sent.push(e); } } as never); });
  afterEach(() => _setNotifier(null));

  test('a stalled Outlook sync from a service token becomes the integration.outlook_sync event', async () => {
    const r = await runWithRequestContext({ auth: service }, () => handler({
      event: 'outlook_sync.stalled', source: 'booking', key: 'all', detail: '3 service calls are missing from Outlook.',
      fields: { 'Late since': '9:40 AM', People: 'A, B' }, url: 'https://booking.example.com/staff/integrations.html',
    }));
    expect((r.result as { status: string }).status).toBe('sent');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: 'integration.outlook_sync', severity: 'warning', title: 'Autotask’s Outlook sync has stalled',
      detail: '3 service calls are missing from Outlook.', dedupeKey: 'integration.outlook_sync:booking:all',
      fields: { From: 'booking', 'Late since': '9:40 AM', People: 'A, B', Open: 'https://booking.example.com/staff/integrations.html' },
    });
  });

  test('the all-clear clears the stall alert; partial uses its own title', async () => {
    await handler({ event: 'outlook_sync.partial', source: 'booking', key: '42' });
    await handler({ event: 'outlook_sync.ok', source: 'booking', key: 'all' });
    expect(sent[0]).toMatchObject({ type: 'integration.outlook_sync', title: 'Autotask’s Outlook sync isn’t reaching everyone' });
    expect(sent[1]).toMatchObject({ type: 'integration.outlook_sync_ok', severity: 'info', clears: ['integration.outlook_sync'] });
  });

  test('refuses a person’s token, an unknown event and a non-https link', async () => {
    const person = await runWithRequestContext({ auth: { ...service, resourceId: 30 } }, () => handler({ event: 'outlook_sync.stalled' }));
    expect((person.result as { status: string }).status).toBe('refused');
    const copilot = await runWithRequestContext({ auth: { ...service, m365: { tenantId: 't', oid: 'o', upn: 'u' } } }, () => handler({ event: 'outlook_sync.stalled' }));
    expect((copilot.result as { status: string }).status).toBe('refused');
    const bad = await handler({ event: 'anything.else' });
    expect((bad.result as { status: string }).status).toBe('invalid_value');
    expect(sent).toHaveLength(0);
    const link = await handler({ event: 'outlook_sync.stalled', url: 'javascript:alert(1)' });
    expect(link.result).toMatchObject({ status: 'invalid_value', field: 'url' });
    expect(sent).toHaveLength(0); // the same rules as POST /api/v1/alerts (one shared function)
  });

  test('the events are listed for channels and the tool is defined', () => {
    const types = NOTIFY_EVENTS.map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(['integration.outlook_sync', 'integration.outlook_sync_ok']));
    expect(TOOL_DEFINITIONS.some((t) => t.name === 'autotask_integration_alert')).toBe(true);
  });
});
