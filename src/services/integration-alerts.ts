// Alerts from our other systems (the booking app): a problem only that system can see, sent by PSArelay to the
// Discord / Teams / Slack channels that ticked that event, like its own alerts.
//
// Two ways in, one code path (postIntegrationAlert):
//   - POST /api/v1/alerts with an integration key (psk_…) that has "May post alerts" ticked — the normal way;
//   - the MCP tool autotask_integration_alert, from a service token (kept for anything already using it).
// Only fixed events are accepted (no free-form alert types). "From" is who PSArelay knows the caller to be (the key's
// name), so a system can't claim to be another one. A person's sign-in (ChatGPT, Claude, Copilot) is refused by the
// tool, so a chat can't post to the team's channels.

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

/** The outcome of one alert post: `ok` sent; otherwise `status` 400 (a bad field) and nothing was sent. */
export type AlertPostResult =
  | { ok: true; status: 202; event: IntegrationAlert; type: NotifyEventType; title: string; message: string }
  | { ok: false; status: 400; field: string; allowed?: string[]; message: string };

/**
 * Validate and send one alert. `source` is the caller as PSArelay knows it (a key's name, a token's name) and becomes
 * the post's "From"; anything named `source` in the body is ignored. Dedupe: the same event type, source and `key` go
 * out once per channel cooldown; `outlook_sync.ok` clears the stall alert.
 */
export function postIntegrationAlert(source: string, body: Record<string, unknown>): AlertPostResult {
  const bad = (field: string, message: string, allowed?: string[]): AlertPostResult => ({ ok: false, status: 400, field, ...(allowed ? { allowed } : {}), message });
  const allowed = Object.keys(INTEGRATION_ALERTS);
  const event = String(body.event ?? '') as IntegrationAlert;
  const def = INTEGRATION_ALERTS[event];
  if (!def) return bad('event', `event must be one of: ${allowed.join(', ')}. Nothing was sent.`, allowed);
  const strOk = (k: string) => body[k] == null || ['string', 'number'].includes(typeof body[k]);
  for (const k of ['key', 'detail', 'url']) if (!strOk(k)) return bad(k, `${k} must be text. Nothing was sent.`);
  const key = clip(body.key, 1000);
  if (key.length > 120) return bad('key', 'key is at most 120 characters. Nothing was sent.');
  const detail = clip(body.detail, 5000);
  if (detail.length > 1500) return bad('detail', 'detail is at most 1,500 characters. Nothing was sent.');
  const url = clip(body.url, 1000);
  if (url && !/^https:\/\/[^\s]+$/i.test(url)) return bad('url', 'url must be an https:// link. Nothing was sent.');
  if (url.length > 500) return bad('url', 'url is at most 500 characters. Nothing was sent.');
  const from = clip(source, 60) || 'integration';
  const fields: Record<string, string> = { From: from };
  if (body.fields != null) {
    if (typeof body.fields !== 'object' || Array.isArray(body.fields)) return bad('fields', 'fields must be an object of name → text. Nothing was sent.');
    const entries = Object.entries(body.fields as Record<string, unknown>);
    if (entries.length > 10) return bad('fields', 'fields has at most 10 entries. Nothing was sent.');
    for (const [k, v] of entries) {
      const name = clip(k, 1000);
      if (v != null && !['string', 'number', 'boolean'].includes(typeof v)) return bad('fields', `fields."${name.slice(0, 60)}" must be text. Nothing was sent.`);
      const val = clip(v, 5000);
      if (name.length > 60) return bad('fields', 'A field name is at most 60 characters. Nothing was sent.');
      if (val.length > 500) return bad('fields', `fields."${name}" is at most 500 characters. Nothing was sent.`);
      if (name && val && name !== 'From' && name !== 'Open') fields[name] = val;
    }
  }
  if (url) fields.Open = url;
  notify({
    type: def.type,
    severity: def.severity,
    title: def.title,
    detail: detail || def.title,
    fields,
    dedupeKey: `${def.type}:${from}:${key || event}`,
    ...(def.type === 'integration.outlook_sync_ok' ? { clears: ['integration.outlook_sync' as NotifyEventType] } : {}),
  });
  return { ok: true, status: 202, event, type: def.type, title: def.title, message: `Sent "${def.title}" to the channels that take it.` };
}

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
      // The tool has always taken `source` from the caller: a service token is one integration's own credential.
      const r = postIntegrationAlert(clip(a.source, 60) || getRequestAuth()?.tokenName || 'integration', a);
      if (!r.ok) return { result: { status: 'invalid_value', field: r.field, ...(r.allowed ? { allowed: r.allowed } : {}) }, message: r.message };
      return { result: { status: 'sent', event: r.event, type: r.type }, message: r.message };
    }],
  ];
}
