// Alerts from another of our systems (the booking app): a problem only it can
// see, sent to the Discord / Teams / Slack channels that ticked that event,
// like PSArelay's own alerts. Two ways in, one code path (postIntegrationAlert):
//
//  - POST /api/v1/alerts with an integration key (psk_) that may post alerts
//    (integrations/read-api.ts). How systems connect: the usual way.
//  - The MCP tool autotask_integration_alert, from a service token: a person's
//    sign-in (ChatGPT, Claude, Copilot) is refused, so a chat can't post.
//
// Only fixed events are accepted (no free-form alert types).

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

export type AlertOutcome =
  | { ok: true; status: 'sent'; event: IntegrationAlert; type: NotifyEventType; message: string }
  | { ok: false; status: 'invalid_value'; field: 'event'; allowed: string[]; message: string };

/**
 * Checks an alert and hands it to the notifier. `source` is who sent it (the key's name for the
 * integration API), shown as "From" and part of the dedupe key.
 */
export function postIntegrationAlert(source: string, a: Record<string, unknown>): AlertOutcome {
  const event = String(a.event ?? '') as IntegrationAlert;
  const def = INTEGRATION_ALERTS[event];
  if (!def) return { ok: false, status: 'invalid_value', field: 'event', allowed: Object.keys(INTEGRATION_ALERTS), message: `event must be one of: ${Object.keys(INTEGRATION_ALERTS).join(', ')}.` };
  const from = clip(source, 60) || 'integration';
  const fields: Record<string, string> = { From: from };
  if (a.fields && typeof a.fields === 'object' && !Array.isArray(a.fields)) {
    for (const [k, v] of Object.entries(a.fields as Record<string, unknown>).slice(0, 10)) {
      const key = clip(k, 60); const val = clip(v, 500);
      if (key && val && key !== 'From' && key !== 'Open') fields[key] = val;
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
    dedupeKey: `${def.type}:${from}:${clip(a.key, 120) || event}`,
    ...(def.type === 'integration.outlook_sync_ok' ? { clears: ['integration.outlook_sync' as NotifyEventType] } : {}),
  });
  return { ok: true, status: 'sent', event, type: def.type, message: `Sent "${def.title}" to the channels that take it.` };
}

export function integrationAlertHandlers(): Array<[string, H]> {
  return [
    ['autotask_integration_alert', async (a) => {
      const no = refusal();
      if (no) return { result: { status: 'refused' }, message: no };
      const r = postIntegrationAlert(String(a.source ?? ''), a);
      if (!r.ok) return { result: { status: r.status, field: r.field, allowed: r.allowed }, message: r.message };
      return { result: { status: r.status, event: r.event, type: r.type }, message: r.message };
    }],
  ];
}
