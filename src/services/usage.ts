// Who uses PSArelay: names the application and the person behind each tool call and counts them per hour
// (admin console → Usage; kept in Postgres by db/usage-store.ts, migration 0034).
//
// Every name comes with how it is known, because most of it is what the client says about itself:
//   app     declared  the call's own `source` (chatgpt, n8n …)
//           rule      a "Caller names" rule in the console (one for an address only names apps nothing else identifies)
//           token     the access token it used (a service token's name, or the app a person signed in with)
//           client    the name it gave when it connected (MCP clientInfo) or its user agent
//           guess     nothing useful was sent: described by its user agent and address
//   person  verified  signed in, or a token issued to them
//           vouched   named by an app whose token is trusted to name people
//           said      named by the app, unchecked
// Never used to allow or refuse anything, and never records arguments or answers.

import type { CallerContext } from '../types/context.js';
import type { TokenAuth } from '../security/tokens.js';
import { callerName } from './call-log.js';

export type AppHow = 'declared' | 'rule' | 'token' | 'client' | 'guess';
export type PersonHow = 'verified' | 'vouched' | 'said';
export interface CallIdentity { app: string; appHow: AppHow; person: string; personHow: PersonHow | ''; address: string; client: string }

const DECLARED: Record<string, string> = { chatgpt: 'ChatGPT', 'hermes-teams': 'Hermes (Teams)', telegram: 'Telegram', n8n: 'n8n', cron: 'Scheduled jobs (cron)' };
/** Client names / user agents that identify a known app. First match wins. */
const KNOWN: Array<[RegExp, string]> = [
  [/openai-mcp.*codex/i, 'ChatGPT (Codex)'],
  [/openai-mcp|chatgpt/i, 'ChatGPT'],
  [/codex/i, 'Codex'],
  [/claude-code|claude code/i, 'Claude Code'],
  [/claude|anthropic/i, 'Claude'],
  [/copilot[ -]?studio/i, 'Copilot Studio'],
  [/visual studio code|vscode/i, 'VS Code'],
  [/copilot/i, 'Microsoft Copilot'],
  [/cursor/i, 'Cursor'],
  [/\bgrok\b|\bxai\b/i, 'Grok'],
  [/gemini/i, 'Gemini'],
  [/n8n/i, 'n8n'],
  [/mcp-?inspector/i, 'MCP Inspector'],
];
/** What an otherwise nameless client is built with. */
const FAMILY: Array<[RegExp, string]> = [
  [/^(node|undici|axios)\b/i, 'Node.js app'], [/python|httpx|aiohttp/i, 'Python app'], [/go-http-client/i, 'Go app'],
  [/^curl|^wget/i, 'Command line'], [/powershell/i, 'PowerShell'], [/mozilla/i, 'Web browser'], [/java|okhttp/i, 'Java app'], [/\.net|dotnet/i, '.NET app'],
];

/** Client-supplied text for a name: one line, no control characters, bounded. */
export const cleanName = (s: unknown, n = 80): string => (typeof s === 'string' ? Array.from(s, (c) => (c < ' ' || c === '\u007f' ? ' ' : c)).join('').replace(/\s+/g, ' ').trim().slice(0, n) : '');
const known = (s: string): string | null => (s ? KNOWN.find(([re]) => re.test(s))?.[1] ?? null : null);

// ── the name a client gives when it connects ────────────────────────────────
// Most clients send it only in `initialize`, and this server is stateless, so it is remembered per connection
// (address + user agent + token) for the tool calls that follow.
const MAX_CLIENTS = 500;
const clients = new Map<string, string>();
const clientKey = (address: string, client: string, tokenId?: number) => `${address}|${client}|${tokenId ?? ''}`;

export function rememberClient(info: { name?: unknown; title?: unknown } | undefined, o: { address?: string | undefined; userAgent?: string | undefined; tokenId?: number | undefined }): void {
  const name = cleanName(info?.title) || cleanName(info?.name);
  if (!name) return;
  const k = clientKey(o.address ?? '', cleanName(o.userAgent, 120), o.tokenId);
  clients.delete(k); clients.set(k, name);
  if (clients.size > MAX_CLIENTS) clients.delete(clients.keys().next().value!);
}

const SIGN_IN = / \(sign-in\)$/;

/** The name a connection gave when it connected, or ''. */
export const rememberedClient = (o: { address?: string | undefined; userAgent?: string | undefined; tokenId?: number | undefined }): string =>
  clients.get(clientKey(cleanName(o.address, 60), cleanName(o.userAgent, 120), o.tokenId)) ?? '';

export function identifyCall(ctx: Pick<CallerContext, 'source' | 'origin' | 'requestingUserEmail' | 'teamsObjectId' | 'autotaskResourceId' | 'identityVerified'>, auth?: TokenAuth): CallIdentity {
  const address = cleanName(ctx.origin?.forwardedFor ?? ctx.origin?.remoteAddr, 60);
  const client = cleanName(ctx.origin?.userAgent, 120);
  const given = clients.get(clientKey(address, client, auth?.tokenId)) ?? '';
  const token = cleanName(auth?.tokenName);
  const signIn = SIGN_IN.test(token);
  const app = ((): [string, AppHow] => {
    if (ctx.source !== 'unknown') return [DECLARED[ctx.source] ?? ctx.source, 'declared'];
    const rule = callerName(undefined, client);
    if (rule) return [cleanName(rule), 'rule'];
    if (auth?.m365) return ['Microsoft 365 Copilot', 'token'];
    if (token && !signIn) return [token, 'token'];
    const k = known(given) ?? known(client);
    if (k) return [k, 'client'];
    if (signIn) return [token.replace(SIGN_IN, ''), 'token'];
    // An address can be shared, so its name only fills in for an app PSArelay doesn't recognise.
    const here = callerName(address);
    if (here) return [cleanName(here), 'rule'];
    if (given) return [given, 'client'];
    return [unnamedApp(client, address), 'guess'];
  })();
  const [person, personHow] = ((): [string, PersonHow | ''] => {
    const vouchedFor: PersonHow = auth?.resourceId != null ? 'verified' : ctx.identityVerified ? 'vouched' : 'said';
    if (auth?.m365 && auth.resourceId == null) return [`e:${cleanName(auth.m365.upn, 200).toLowerCase()}`, 'verified']; // signed in, not linked to a resource
    if (ctx.autotaskResourceId != null) return [`r:${ctx.autotaskResourceId}`, vouchedFor];
    if (ctx.requestingUserEmail) return [`e:${cleanName(ctx.requestingUserEmail, 200).toLowerCase()}`, vouchedFor];
    if (ctx.teamsObjectId) return [`t:${cleanName(ctx.teamsObjectId, 100)}`, vouchedFor];
    return ['', ''];
  })();
  return { app: app[0], appHow: app[1], person, personHow, address, client };
}

/** The "Caller names" rule for calls already counted, with the same precedence as identifyCall; null = keep the name. */
export function ruleFor(r: { app: string; appHow: AppHow; address: string; client: string }): string | null {
  if (r.appHow === 'declared') return null;
  const byClient = callerName(undefined, r.client);
  if (byClient) return cleanName(byClient);
  const unrecognised = r.appHow === 'guess' || r.appHow === 'rule' || (r.appHow === 'client' && !KNOWN.some(([, name]) => name === r.app));
  const byAddress = unrecognised ? callerName(r.address) : null;
  return byAddress ? cleanName(byAddress) : null;
}

export function unnamedApp(client: string, address: string): string {
  const what = FAMILY.find(([re]) => re.test(client))?.[1] ?? (client ? client.split(/[/ ]/)[0]!.slice(0, 40) : 'app');
  return `Unnamed ${what}${address ? ` at ${address}` : ''}`;
}

// ── hourly counts, waiting to be added to Postgres ──────────────────────────
export interface UsageRow extends CallIdentity { hour: number; tool: string; calls: number; errors: number; changes: number; live: number; local: number; lastAt: number }
export interface UsageCounts { errors: number; changes: number; live: number; local: number }

/** Bounded: a client that changes its name on every call can't fill memory or the table. */
const MAX_PENDING = 5000;
let pending = new Map<string, UsageRow>();
let enabled = false;
/** On only while something writes the counts down (db/usage-store.ts); otherwise they would pile up. */
export function setUsageRecording(on: boolean): void { enabled = on; if (!on) pending = new Map(); }

const keyOf = (r: CallIdentity & { hour: number; tool: string }) => JSON.stringify([r.hour, r.app, r.appHow, r.person, r.personHow, r.address, r.client, r.tool]);

function add(r: UsageRow): void {
  let row = r;
  if (!pending.has(keyOf(row)) && pending.size >= MAX_PENDING) row = { ...r, app: 'Other (too many names)', appHow: 'guess', person: '', personHow: '', address: '', client: '' };
  const k = keyOf(row), p = pending.get(k);
  if (!p) { pending.set(k, { ...row }); return; }
  p.calls += r.calls; p.errors += r.errors; p.changes += r.changes; p.live += r.live; p.local += r.local; p.lastAt = Math.max(p.lastAt, r.lastAt);
}

export function recordUsage(who: CallIdentity, tool: string, c: UsageCounts, now = Date.now()): void {
  if (!enabled) return;
  add({ ...who, hour: Math.floor(now / 3_600_000) * 3_600_000, tool: cleanName(tool, 100), calls: 1, ...c, lastAt: now });
}
/** Take the waiting counts; give them back with returnUsage if they could not be saved. */
export function takeUsage(): UsageRow[] { const out = [...pending.values()]; pending = new Map(); return out; }
export function returnUsage(rows: UsageRow[]): void { if (enabled) for (const r of rows) add(r); }

/** Tests only. */
export function _resetUsage(): void { clients.clear(); pending = new Map(); enabled = false; }
