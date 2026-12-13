// autotask_integration_alert — another of our integrations (the booking app)
// reports a problem only it can see, and PSArelay sends it to the Discord /
// Teams / Slack channels that ticked that event, like its own alerts.
//
// Only fixed events are accepted (no free-form alert types), and only from an
// integration's service token: a person's sign-in (ChatGPT, Claude, Copilot)
// is refused, so a chat can't post to the team's channels.

import { notify, type NotifyEventType } from './notifier.js';
import { getRequestAuth } from '../utils/request-context.js';

type Result = { result: unknown; message: string };
type H = (a: Record<string, any>) => Promise<Result>;

/** What an integration may report → the notify event it becomes. */
export const INTEGRATION_ALERTS = {
  'outlook_sync.stalled': { type: 'integration.outlook_sync', severity: 'warning', title: 'Autotask’s Outlook sync has stalled' },
  'outlook_sync.partial': { type: 'integration.outlook_sync', severity: 'warning', title: 'Autotask’s Outlook sync isn’t reaching everyone' },
  'outlook_sync.ok': { type: 'integration.outlook_sync_ok', severity: 'info', title: 'Autotask’s Outlook sync is working again' },
} as const satisfies Record<string, { type: NotifyEventType; severity: 'info' | 'warning'; title: string }>;
export type IntegrationAlert = keyof typeof INTEGRATION_ALERTS;

const clip = (s: unknown, n: number) => String(s ?? '').trim().slice(0, n);

/** Refused for a person's token; allowed for a service token or no token (stdio / API-key mode). */
function refusal(): string | null {
  const auth = getRequestAuth();
  if (!auth) return null;
  if (auth.unlinkedMessage) return auth.unlinkedMessage;
  if (auth.resourceId != null || auth.m365 || auth.audience) return 'This tool is for integrations (a service token), not for chat: it posts to the team’s alert channels. Nothing was sent.';
  return null;
}

export function integrationAlertHandlers(): Array<[string, H]> {
  return [
    ['autotask_integration_alert', async (a) => {
      const no = refusal();
      if (no) return { result: { status: 'refused' }, message: no };
      const event = String(a.event ?? '') as IntegrationAlert;
      const def = INTEGRATION_ALERTS[event];
      if (!def) return { result: { status: 'invalid_value', field: 'event', allowed: Object.keys(INTEGRATION_ALERTS) }, message: `event must be one of: ${Object.keys(INTEGRATION_ALERTS).join(', ')}.` };
      const source = clip(a.source, 60) || 'integration';
      const fields: Record<string, string> = { From: source };
      if (a.fields && typeof a.fields === 'object') {
        for (const [k, v] of Object.entries(a.fields as Record<string, unknown>).slice(0, 10)) {
          const key = clip(k, 60); const val = clip(v, 500);
          if (key && val) fields[key] = val;
        }
      }
      const url = clip(a.url, 500);
      if (url && /^https:\/\//i.test(url)) fields.Open = url;
      notify({
        type: def.type,
        severity: def.severity,
        title: def.title,
        detail: clip(a.detail, 1500) || def.title,
        fields,
        dedupeKey: `${def.type}:${source}:${clip(a.key, 120) || event}`,
        ...(def.type === 'integration.outlook_sync_ok' ? { clears: ['integration.outlook_sync' as NotifyEventType] } : {}),
      });
      return { result: { status: 'sent', event, type: def.type }, message: `Sent "${def.title}" to the channels that take it.` };
    }],
  ];
}
