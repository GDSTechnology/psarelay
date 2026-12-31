// How a connection is served: the full tool list or the short one with lean replies, and whether anyone is there to
// look at a ticket card.
//
// The full list (360+ tools) costs an AI client that loads it whole about 100,000 tokens before the first question.
// The short list is the everyday tools plus autotask_find_tools / autotask_run_lookup / autotask_execute_tool, which reach all the others.
// It is chosen per connection: automations call tools by name and must keep the full list.
//   1. The address: /mcp?tools=short (or ?tools=full).
//      Copilot and VS Code get it unless the address says full: they can't take the full list (VS Code: at most 128
//      tools in a request).
//   2. Console → Settings → Tools → "Clients that get the short tool list": a caller name, access-token name, or part of the client name (user agent).

import { settingValue } from '../admin/settings.js';
import { callerName } from '../services/call-log.js';
import { rememberedClient } from '../services/usage.js';
import { getRequestAuth, getRequestOrigin } from './request-context.js';
import type { CallerContext } from '../types/context.js';
import type { RequestOrigin } from './origin.js';

export type ToolListMode = 'full' | 'short';

/** ?tools=short / ?tools=full on the MCP address; anything else is ignored. */
export function toolListParam(url: URL): ToolListMode | undefined {
  const v = (url.searchParams.get('tools') ?? '').trim().toLowerCase();
  return v === 'short' || v === 'full' ? v : undefined;
}

/** Clients with a cap on tools: Microsoft 365 Copilot (a "Microsoft 365: name" sign-in), GitHub Copilot, Copilot Studio, VS Code. */
const TOOL_CAPPED = /^microsoft 365: |copilot|visual studio code|\bvscode\b/i;

export function toolListMode(origin: RequestOrigin | undefined = getRequestOrigin(), tokenName: string | undefined = getRequestAuth()?.tokenName, tokenId: number | undefined = getRequestAuth()?.tokenId): ToolListMode {
  if (origin?.toolList) return origin.toolList;
  const given = rememberedClient({ address: origin?.forwardedFor ?? origin?.remoteAddr, userAgent: origin?.userAgent, tokenId });
  if ([tokenName, origin?.userAgent, given].some((n) => n && TOOL_CAPPED.test(n))) return 'short';
  let rules: string[];
  try { rules = settingValue<string[]>('tools.shortListClients'); } catch { return 'full'; }
  if (!rules.length) return 'full';
  const ua = (origin?.userAgent ?? '').toLowerCase();
  const names = [callerName(origin?.forwardedFor ?? origin?.remoteAddr, origin?.userAgent), tokenName].filter(Boolean).map((n) => n!.toLowerCase());
  return rules.some((r) => { const p = r.toLowerCase(); return names.includes(p) || (ua !== '' && ua.includes(p)); }) ? 'short' : 'full';
}

/** Caller names that mean a person is reading: a chat client reached through a Node.js bridge keeps the card. */
const CHAT_NAME = /chat|gpt|claude|copilot|gemini|grok|cursor|codex|desktop|assistant/i;

/**
 * An automation, so nobody sees the visual ticket card (building it reads the ticket's notes and time entries).
 * Declared n8n / cron, or named so by a "Caller names" rule; otherwise an undeclared client whose user agent is
 * n8n's or a bare Node.js script's and that is not signed in as a person. A caller name that reads as a chat client
 * (CHAT_NAME) keeps the card; any other name only names the app and changes nothing here.
 */
export function isAutomation(ctx: Pick<CallerContext, 'source' | 'origin' | 'autotaskResourceId' | 'requestingUserEmail' | 'teamsObjectId'>): boolean {
  if (ctx.source !== 'unknown') return ctx.source === 'n8n' || ctx.source === 'cron';
  const named = callerName(ctx.origin?.forwardedFor ?? ctx.origin?.remoteAddr, ctx.origin?.userAgent);
  if (named && /^(n8n|cron)\b/i.test(named)) return true;
  if (named && CHAT_NAME.test(named)) return false;
  if (ctx.autotaskResourceId != null || ctx.requestingUserEmail || ctx.teamsObjectId) return false;
  return /^(node|n8n)(\/|$)/i.test(ctx.origin?.userAgent ?? '');
}

const isCustomField = (f: unknown): f is { name: string; value: unknown } =>
  !!f && typeof f === 'object' && typeof (f as { name?: unknown }).name === 'string' && 'value' in f && Object.keys(f).length === 2;

/**
 * A record without its empty fields (null, undefined, ''): a ticket is ~30% smaller, a configuration item ~60%.
 * false, 0 and empty lists stay (they are answers), and list positions are kept, except that custom fields without a
 * value go too.
 */
export function withoutEmpty(v: unknown): unknown {
  if (Array.isArray(v)) {
    // Custom fields come as {name, value}: one without a value says no more than a missing field, and an asset has dozens.
    const filled = v.length && v.every(isCustomField) ? v.filter((f) => f.value !== null && f.value !== undefined && f.value !== '') : v;
    return filled.map(withoutEmpty);
  }
  if (!v || typeof v !== 'object') return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) if (x !== null && x !== undefined && x !== '') out[k] = k === '_card' ? x : withoutEmpty(x); // the card's renderer gets it whole
  return out;
}

/** Said once per reply, so a missing field reads as "empty", not as "unknown". */
export const LEAN_NOTE = 'Fields with no value are left out.';

/** A read tool's JSON reply without its empty fields. Text that isn't a JSON object is returned as is. */
export function leanReply(text: string): string {
  let body: unknown;
  try { body = JSON.parse(text); } catch { return text; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return text;
  const lean = JSON.stringify({ ...(withoutEmpty(body) as Record<string, unknown>), note: (body as { note?: unknown }).note ?? LEAN_NOTE });
  return lean.length < text.length ? lean : text;
}
