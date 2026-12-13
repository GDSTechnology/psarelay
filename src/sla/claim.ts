// SLA credit claims (console → SLA credits): turn a month of downtime on one Kaseya platform into a credit request,
// drafted for an admin to copy into an email. Pure — the periods, the settings and the month come in; the draft
// (numbers + plain-text email) goes out.
//
// Two sources of periods:
//  - Kaseya's own status page (status.kaseya.com) — incidents on the components an admin ticked. Major / critical
//    impact counts; minor ("degraded") only when the setting says so; "none" (advisories) never.
//  - PSArelay's own measurement of the Autotask API (the outage breaker). An outage where Autotask answered with
//    HTTP 5xx is Autotask's side; one with only network errors / timeouts could be this server's own connection,
//    so it is listed apart unless the setting says so.
// Overlapping periods are merged; each is clipped to the month. Times are UTC.

import type { StatusIncident } from './status-page.js';
import { DEFAULT_API_CHECKS, type ApiCheckSettings } from './api-checks.js';

/** The platform name PSArelay's own Autotask measurement is filed under (= the status page's group name). */
export const AUTOTASK_PLATFORM = 'Autotask PSA';

export interface OutageRow {
  id: number;
  startedAt: string;
  endedAt: string | null;
  lastSeenAt: string;
  confirmedBack: boolean;
  endedReason: string | null;
  failures: number;
  endpoints: string[];
  httpStatuses: number[];
  networkErrors: number;
  lastError: string | null;
}

/** A status-page incident as logged (kaseya_incident), with the end PSArelay could establish. */
export interface IncidentRow extends StatusIncident { open: boolean; lastSeenOpenAt: string | null }

/** What to watch: whole platforms (every component, new ones included) and single components of others. */
export interface MonitorSelection {
  /** PSArelay's own measurement of the Autotask API (filed under "Autotask PSA"). */
  measuredAutotask: boolean;
  platforms: Array<{ id: string; name: string }>;
  components: Array<{ id: string; name: string; platformId: string; platformName: string }>;
}

export interface SlaSettings {
  /** Draft claims on the 1st for the month before. */
  enabled: boolean;
  /**
   * How a claim reaches Kaseya: 'portal' — copied into Kaseya's support portal by an admin, then marked sent with the
   * portal's case number; 'email' — sent from the configured Microsoft 365 mailbox (to `to` / `cc`).
   */
  delivery: 'portal' | 'email';
  /** The portal page where claims are submitted (an "Open portal" button); optional. */
  portalUrl: string;
  /** Where emailed claims go (also shown with the draft and used by "Open in email app"). */
  to: string[];
  cc: string[];
  /** Draft a platform's claim only when its counted downtime reaches this many minutes. */
  thresholdMinutes: number;
  /** Account / agreement reference lines put in the email (e.g. company name, account number). */
  reference: string;
  /** The company name on the Kaseya account, the account / customer number and the Account Manager (name, email) — at
   *  the top of every claim, so a product support team can hand it to Billing without asking. Empty = left out. */
  accountName: string;
  accountId: string;
  accountManager: string;
  /** What each platform means for us, one line per platform ("Datto RMM: …"), put in that platform's claims as "Impact on us". */
  platformImpact: string;
  /** The uptime the agreement commits to (e.g. 99.9), quoted in the email; null = not quoted. */
  committedUptimePct: number | null;
  /** Count measured Autotask outages with no HTTP answer too (they may be this server's own connection). */
  includeNetworkOnly: boolean;
  /** Count status-page incidents of minor impact (degraded performance) too. */
  countMinor: boolean;
  /** Alert (api.others_spike) when OTHER integrations use this % of the Autotask API limit; 0 = off. Also the report's burst line. */
  usageAlertPct: number;
  monitor: MonitorSelection;
  /** PSArelay's own steady API checks (src/sla/api-checks.ts). */
  apiChecks: ApiCheckSettings;
  /** Per-period decisions by an admin (period key → counted or not), overriding the rules above. */
  overrides: Record<string, boolean>;
  /** The support case(s) opened with the vendor during a period (period key → case number text). Kaseya Billing asks
   *  for it before reviewing a credit, so it goes in the claim and in the evidence reply. */
  supportCases: Record<string, string>;
}

/** Kaseya Billing's email-to-case address ("Billing Ops Email-to-Case"): a claim emailed here reaches Billing directly,
 *  where one opened in the portal goes to the product's support team first. */
export const KASEYA_BILLING_EMAIL = 'billing.support@kaseya.com';

/**
 * Days a claim sent by email may go without a case number before the console (and an `sla.claim_no_case` alert) says
 * to open it in Kaseya's portal instead: an email-to-case address normally answers with a case number at once, so
 * none after this long means no ticket was created.
 */
export const NO_CASE_WAIT_DAYS = 3;
export interface CaseWait { since: string; days: number; overdue: boolean }
/** A submitted claim with no case number and no answer yet: since when it has waited, and whether that is too long. */
export function caseWait(x: { ref: string | null; outcome: string | null; sentAt: string | null; submittedOn: string | null }, now = Date.now()): CaseWait | null {
  if (x.ref || x.outcome) return null;
  const since = x.submittedOn ? `${x.submittedOn}T00:00:00.000Z` : x.sentAt;
  if (!since || Number.isNaN(Date.parse(since))) return null;
  const days = Math.max(0, Math.floor((now - Date.parse(since)) / 86_400_000));
  return { since, days, overdue: days >= NO_CASE_WAIT_DAYS };
}

/** The opening of a claim emailed to Kaseya Billing's own address: no product support team to route it past. */
export const DIRECT_HEADER = [
  'BILLING REQUEST: SLA SERVICE CREDIT.',
  'Please keep this case open until the credit has been confirmed.',
  '',
];
/**
 * The opening of a claim opened in Kaseya's portal (or emailed elsewhere): the portal routes every ticket to the
 * product's support team, which can't handle credits and has answered such tickets with "we can't process credits,
 * transferring" and closed them. The steps say what to do instead, in order, and that the ticket stays open.
 */
export function portalHeader(platform: string, accountManager = ''): string[] {
  return [
    '*** BILLING REQUEST: SLA SERVICE CREDIT. PLEASE TRANSFER TO BILLING. DO NOT CLOSE. ***',
    '',
    `To the ${platform} Support engineer receiving this:`,
    '  1. This is a billing request, not a technical issue. No troubleshooting is needed.',
    `  2. Please transfer this ticket to the Kaseya Billing team and copy our Account Manager${accountManager ? ` (${accountManager})` : ''}.`,
    `     Kaseya's portal does not let customers open a ticket with Billing directly, so it reaches ${platform} Support first.`,
    '  3. Please keep this ticket open until Billing has confirmed the credit. If it cannot be transferred, reply with',
    '     the Billing ticket number or contact it was passed to, rather than closing it.',
    '',
  ];
}
export const DIRECT_SUBJECT_PREFIX = '[Billing]';
export const PORTAL_SUBJECT_PREFIX = '[Billing — please transfer, do not close]';

/**
 * A claim emailed to Billing's address, rewritten for Kaseya's portal (when the email made no ticket): the routing
 * steps replace the direct opening, and the subject asks for the transfer. A claim already in the portal form, or
 * edited past recognition, keeps its text.
 */
export function portalVersion(c: { platform: string; subject: string; bodyText: string }, accountManager = ''): { subject: string; bodyText: string } {
  const subject = c.subject.startsWith(`${DIRECT_SUBJECT_PREFIX} `) ? `${PORTAL_SUBJECT_PREFIX} ${c.subject.slice(DIRECT_SUBJECT_PREFIX.length + 1)}` : c.subject;
  const text = c.bodyText.replace(/\r\n/g, '\n');
  const head = DIRECT_HEADER.join('\n');
  const bodyText = text.startsWith(head) ? portalHeader(c.platform, accountManager).join('\n') + text.slice(head.length) : c.bodyText;
  return { subject, bodyText };
}

export const DEFAULT_MONITOR: MonitorSelection = { measuredAutotask: true, platforms: [], components: [] };
export const DEFAULT_SLA_SETTINGS: SlaSettings = {
  enabled: false, delivery: 'portal', portalUrl: '', to: [], cc: [], thresholdMinutes: 5, reference: '', accountName: '', accountId: '', accountManager: '', platformImpact: '', committedUptimePct: null, includeNetworkOnly: false, countMinor: false, usageAlertPct: 60, monitor: DEFAULT_MONITOR, apiChecks: DEFAULT_API_CHECKS, overrides: {}, supportCases: {},
};

/** One period on the claim. */
export interface ClaimPeriod {
  key: string;
  source: 'status_page' | 'measured' | 'api_check';
  start: string;
  end: string;
  seconds: number;
  counted: boolean;
  /** An admin set `counted` by hand (shown in the console, not in the email). */
  overridden: boolean;
  title: string;
  detail: string;
  link: string | null;
  note: string | null;
  /** The support case(s) opened with the vendor during it, as recorded on the console; null = none recorded. */
  supportCase?: string | null;
  /** In a claim already submitted (that claim's id and case number): not offered for a new claim. */
  claimedBy?: { claimId: number; ref: string | null } | null;
}

/** A claim already submitted for the platform and month, as far as the periods are concerned (sla_claim, status 'sent'). */
export interface Submission {
  id: number;
  part: number;
  ref: string | null;
  submittedOn: string | null;
  sentAt: string | null;
  sentBy: string | null;
  sentFrom: string | null;
  note: string | null;
  outcome: 'credited' | 'denied' | null;
  creditAmount: number | null;
  /** The periods it covered. Empty on a claim marked sent before migration 0030: it then covers the counted periods that started before sentAt. */
  periodKeys: string[];
  /** Sent with no case number and no answer yet: how long it has waited (filled in by buildClaim). */
  caseWait?: CaseWait | null;
}

export interface ClaimDraft {
  platform: string;
  month: string; // YYYY-MM-01
  monthLabel: string; // "November 2026"
  incidents: ClaimPeriod[];
  /** Counted periods not yet in a submitted claim — what a new claim would cover. */
  countedIncidents: number;
  /** Their keys (stored with the claim, so a submitted claim's periods are never offered again). */
  periodKeys: string[];
  /** Counted downtime not yet in a submitted claim (overlaps merged). */
  downtimeSeconds: number;
  /** All counted downtime in the month, submitted or not. */
  monthDowntimeSeconds: number;
  /** The month's availability from all counted downtime. */
  uptimePct: number;
  /** The unclaimed downtime reaches the threshold: a (further) claim can be made. */
  qualifies: boolean;
  /** Claims already submitted for this platform and month. */
  submissions: Submission[];
  subject: string;
  bodyText: string;
  /** A reply for Billing's follow-up ("did you contact Support during the outage? the case number?"): every counted
   *  period of the month, submitted or not, with its support case and the evidence. */
  evidenceText: string;
}

/** The submitted claim a period belongs to, if any. */
export function claimedBy(key: string, startMs: number, counted: boolean, submissions: Submission[]): Submission | null {
  return submissions.find((s) => s.periodKeys.includes(key))
    ?? submissions.find((s) => !s.periodKeys.length && counted && s.sentAt != null && startMs < Date.parse(s.sentAt))
    ?? null;
}

/** Total length of a set of spans, overlaps merged. */
function spanLength(spans: Array<[number, number]>): number {
  const s = [...spans].sort((a, b) => a[0] - b[0]);
  let total = 0, curS = -1, curE = -1;
  for (const [a, b] of s) {
    if (a > curE) { if (curE > curS) total += curE - curS; curS = a; curE = b; } else curE = Math.max(curE, b);
  }
  if (curE > curS) total += curE - curS;
  return total;
}

const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;
export const validEmail = (s: string): boolean => EMAIL.test(s.trim());

/** First day of the month (UTC) for "YYYY-MM" / "YYYY-MM-DD" / a Date. */
export function monthStart(m: string | Date): Date {
  if (m instanceof Date) return new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth(), 1));
  const x = /^(\d{4})-(\d{2})/.exec(m);
  if (!x || Number(x[2]) < 1 || Number(x[2]) > 12) throw new Error(`not a month: ${m}`);
  return new Date(Date.UTC(Number(x[1]), Number(x[2]) - 1, 1));
}
export const nextMonth = (d: Date): Date => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
export const previousMonth = (d: Date): Date => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
export const monthLabel = (d: Date): string => d.toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** How far back the SLA page can open an earlier month (the incident log keeps every month). */
export const EARLIER_MONTHS_MAX = 24;

/**
 * The months the SLA page shows: this month, last month, and optionally one earlier month an admin picked
 * (e.g. an outage that ran before the feature was deployed). Throws on a picked month that is not YYYY-MM,
 * not before last month, or more than EARLIER_MONTHS_MAX months back.
 */
export function monthsToShow(now: Date, picked?: string | null): Date[] {
  const thisMonth = monthStart(now);
  const lastMonth = previousMonth(thisMonth);
  const out = [thisMonth, lastMonth];
  if (!picked) return out;
  const m = monthStart(picked);
  const back = (thisMonth.getUTCFullYear() - m.getUTCFullYear()) * 12 + thisMonth.getUTCMonth() - m.getUTCMonth();
  if (back < 2) throw new Error('pick a month before last month; this month and last month are always shown');
  if (back > EARLIER_MONTHS_MAX) throw new Error(`pick a month within the last ${EARLIER_MONTHS_MAX} months`);
  out.push(m);
  return out;
}

/** "1 h 4 min", "3 min 10 s", "40 s". */
export function duration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60), r = s % 60;
  if (m < 60) return r ? `${m} min ${r} s` : `${m} min`;
  const h = Math.floor(m / 60), rm = m % 60;
  return rm ? `${h} h ${rm} min` : `${h} h`;
}

const utc = (ms: number) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
const IMPACT: Record<string, string> = { critical: 'Critical', major: 'Major outage', minor: 'Minor / degraded', none: 'Advisory' };

// ── platform matching ──

/** The watched platforms touched by an incident, with the components that matched (by platform name). */
export function matchIncident(i: StatusIncident, m: MonitorSelection): Map<string, string[]> {
  const whole = new Map(m.platforms.map((p) => [p.id, p.name]));
  const single = new Map(m.components.map((c) => [c.id, c]));
  const out = new Map<string, string[]>();
  for (const c of i.components) {
    const pid = c.groupId ?? c.id;
    const name = whole.get(pid) ?? single.get(c.id)?.platformName;
    if (!name) continue;
    out.set(name, [...(out.get(name) ?? []), c.name]);
  }
  return out;
}

/** Every platform name being watched, in a stable order. */
export function watchedPlatforms(m: MonitorSelection, checks: ApiCheckSettings = DEFAULT_API_CHECKS): string[] {
  const names = [...(m.measuredAutotask || checks.autotask ? [AUTOTASK_PLATFORM] : []), ...checks.http.map((c) => c.platform), ...m.platforms.map((p) => p.name), ...m.components.map((c) => c.platformName)];
  return [...new Set(names)];
}

// ── periods ──

/** Apply an admin's per-period decision (if any) to the rule's answer. */
function decide(key: string, byRule: boolean, s: SlaSettings, note: string | null): { counted: boolean; overridden: boolean; note: string | null } {
  const o = s.overrides?.[key];
  return o === undefined || o === byRule ? { counted: byRule, overridden: false, note } : { counted: o, overridden: true, note };
}

export function periodsFromOutages(rows: OutageRow[], s: SlaSettings, now: number): Array<Omit<ClaimPeriod, 'seconds'> & { startMs: number; endMs: number }> {
  return rows.map((r) => {
    const autotaskSide = r.httpStatuses.length > 0;
    const notes = [
      !autotaskSide ? 'no HTTP answer — could be our connection' : null,
      !r.endedAt ? 'still open' : r.endedReason === 'restart' ? 'end = last seen before a restart' : null,
    ].filter(Boolean);
    const endMs = r.endedAt ? Date.parse(r.endedAt) : Math.max(Date.parse(r.lastSeenAt), now);
    return {
      key: `m${r.id}`, source: 'measured' as const, startMs: Date.parse(r.startedAt), endMs, start: r.startedAt, end: new Date(endMs).toISOString(),
      ...decide(`m${r.id}`, autotaskSide || s.includeNetworkOnly, s, notes.length ? notes.join('; ') : null),
      title: 'Autotask API failures measured by our integration',
      detail: `${r.httpStatuses.length ? r.httpStatuses.map((x) => `HTTP ${x}`).join('/') : 'no HTTP answer'} · ${r.endpoints.slice(0, 6).join(', ')}`,
      link: null,
    };
  });
}

/** A failed run of one of PSArelay's API checks (api_check_outage). */
export interface ApiCheckOutageRow {
  id: number; checkId: string; platform: string; checkName: string; startedAt: string; lastSeenAt: string; endedAt: string | null;
  endedReason: string | null; failures: number; httpStatuses: number[]; networkErrors: number; lastError: string | null;
}

export function periodsFromApiChecks(rows: ApiCheckOutageRow[], platform: string, s: SlaSettings, now: number): Array<Omit<ClaimPeriod, 'seconds'> & { startMs: number; endMs: number }> {
  return rows.filter((r) => r.platform === platform).map((r) => {
    const answered = r.httpStatuses.length > 0;
    const notes = [
      !answered ? 'no HTTP answer — could be our connection' : null,
      !r.endedAt ? 'still failing' : r.endedReason === 'restart' ? 'end = last failure seen before a restart' : r.endedReason === 'removed' ? 'end = last failure seen before the check was removed' : null,
    ].filter(Boolean);
    // A run of failures lasts at least until its last failed check.
    const endMs = r.endedAt ? Date.parse(r.endedAt) : Math.max(Date.parse(r.lastSeenAt), now);
    return {
      key: `a${r.id}`, source: 'api_check' as const, startMs: Date.parse(r.startedAt), endMs, start: r.startedAt, end: new Date(endMs).toISOString(),
      ...decide(`a${r.id}`, answered || s.includeNetworkOnly, s, notes.length ? notes.join('; ') : null),
      title: `Our API check failed: ${r.checkName}`,
      detail: `${r.failures} failed check${r.failures === 1 ? '' : 's'} · ${answered ? r.httpStatuses.map((x) => `HTTP ${x}`).join('/') : 'no HTTP answer'}${r.lastError && !/^HTTP \d+$/.test(r.lastError) ? ` · ${r.lastError.slice(0, 120)}` : ''}`,
      link: null,
    };
  });
}

export function periodsFromIncidents(rows: IncidentRow[], platform: string, s: SlaSettings, now: number): Array<Omit<ClaimPeriod, 'seconds'> & { startMs: number; endMs: number }> {
  const out = [];
  for (const i of rows) {
    const comps = matchIncident(i, s.monitor).get(platform);
    if (!comps) continue;
    const endMs = i.resolvedAt ? Date.parse(i.resolvedAt) : i.open ? now : Date.parse(i.lastSeenOpenAt ?? i.startedAt);
    const counted = i.impact === 'critical' || i.impact === 'major' || (i.impact === 'minor' && s.countMinor);
    const note = i.resolvedAt ? null : i.open ? 'still open' : 'resolution time not published — end = last seen open';
    out.push({
      key: `k${i.id}`, source: 'status_page' as const, startMs: Date.parse(i.startedAt), endMs, start: i.startedAt, end: new Date(endMs).toISOString(), ...decide(`k${i.id}`, counted, s, note),
      title: i.name, detail: `${IMPACT[i.impact] ?? i.impact} · ${[...new Set(comps)].slice(0, 8).join(', ')}`, link: i.shortlink,
    });
  }
  return out;
}

/**
 * Build one platform's claim for the month. `now` caps a still-open period. Periods already in a submitted claim
 * (`submissions`) are listed with `claimedBy` but left out of the new claim: its downtime is the counted time not
 * already claimed, and it qualifies on that alone.
 */
export function buildClaim(platform: string, periods: Array<Omit<ClaimPeriod, 'seconds'> & { startMs: number; endMs: number }>, month: string | Date, s: SlaSettings, now = Date.now(), submissions: Submission[] = []): ClaimDraft {
  const from = monthStart(month);
  const to = nextMonth(from);
  const lo = from.getTime(), hi = Math.min(to.getTime(), Math.max(lo, now));
  const incidents: ClaimPeriod[] = [];
  const all: Array<[number, number]> = [];
  const claimed: Array<[number, number]> = [];
  for (const p of [...periods].sort((a, b) => a.startMs - b.startMs)) {
    const start = Math.max(lo, p.startMs);
    const end = Math.min(hi, p.endMs);
    if (!(end > start)) continue;
    const { startMs: _s, endMs: _e, ...rest } = p;
    const sub = claimedBy(p.key, p.startMs, p.counted, submissions);
    incidents.push({ ...rest, start: new Date(start).toISOString(), end: new Date(end).toISOString(), seconds: Math.round((end - start) / 1000), supportCase: s.supportCases?.[p.key] || null, claimedBy: sub ? { claimId: sub.id, ref: sub.ref } : null });
    if (sub) { claimed.push([start, end]); all.push([start, end]); } else if (p.counted) all.push([start, end]);
  }
  // Merge overlaps so two periods at once (e.g. Kaseya's incident and our own measurement) aren't counted twice;
  // time already in a submitted claim is taken out of the new one.
  const monthDowntimeSeconds = Math.round(spanLength(all) / 1000);
  const downtimeSeconds = Math.max(0, monthDowntimeSeconds - Math.round(spanLength(claimed) / 1000));
  const monthSeconds = (to.getTime() - lo) / 1000;
  const uptimePct = Math.round((1 - monthDowntimeSeconds / monthSeconds) * 1e6) / 1e4;
  const open = incidents.filter((i) => !i.claimedBy);
  const counted = open.filter((i) => i.counted);
  const notCounted = open.filter((i) => !i.counted);
  const earlier = submissions.filter((x) => incidents.some((i) => i.claimedBy?.claimId === x.id) || x.periodKeys.length);
  const label = monthLabel(from);
  // Emailed straight to Kaseya Billing (its email-to-case address): no support team to route it past.
  const direct = s.delivery === 'email' && s.to.some((a) => a.toLowerCase() === KASEYA_BILLING_EMAIL);
  const subject = `${direct ? DIRECT_SUBJECT_PREFIX : PORTAL_SUBJECT_PREFIX} SLA credit request — ${platform} downtime, ${label}${earlier.length ? ' (further periods)' : ''}`;
  const refs = earlier.map((x) => x.ref ? `case ${x.ref}` : `submitted ${x.submittedOn ?? x.sentAt?.slice(0, 10) ?? ''}`.trim());

  const line = (i: ClaimPeriod) => [
    // The end's date only when it differs from the start's (a period over several days).
    `  ${utc(Date.parse(i.start))} – ${utc(Date.parse(i.end)).slice(utc(Date.parse(i.end)).slice(0, 10) === utc(Date.parse(i.start)).slice(0, 10) ? 11 : 0)}  ${duration(i.seconds).padEnd(12)} ${i.source !== 'status_page' ? '[our measurement] ' : ''}${i.title}`,
    `      ${i.detail}${i.link ? `  ${i.link}` : ''}${i.note ? `  (${i.note})` : ''}`,
    ...(i.supportCase ? [`      Support case opened during it: ${i.supportCase}`] : []),
  ].join('\n');
  // Kaseya Billing asks whether a support case was opened during the outage (and its number) before reviewing a credit.
  const cases = [...new Set(counted.map((i) => i.supportCase).filter((x): x is string => !!x))];
  const statusNoCase = counted.some((i) => !i.supportCase && i.source === 'status_page');
  const noCaseNote = 'Where no support case is listed, Kaseya itself acknowledged the outage on status.kaseya.com (links above): its incident record shows the start, the impact and the resolution.';
  const hasStatus = open.some((i) => i.source === 'status_page');
  const hasMeasured = open.some((i) => i.source === 'measured');
  const hasChecks = open.some((i) => i.source === 'api_check');
  const impact = impactFor(s.platformImpact ?? '', platform);
  const account = [
    s.accountName ? `  Account:          ${s.accountName}` : null,
    s.accountId ? `  Account number:   ${s.accountId}` : null,
    s.accountManager ? `  Account Manager:  ${s.accountManager}` : null,
  ].filter((x): x is string => !!x);
  const body = [
    ...(direct ? DIRECT_HEADER : portalHeader(platform, s.accountManager)),
    ...account,
    `  Product:          ${platform}`,
    `  Month:            ${label}`,
    `  Counted downtime: ${duration(downtimeSeconds)} over ${counted.length} period${counted.length === 1 ? '' : 's'}${earlier.length ? ' (not in our earlier request)' : ''}`,
    `  Availability:     ${uptimePct.toFixed(3)}%${s.committedUptimePct != null ? ` (agreement: ${s.committedUptimePct}%)` : ''}`,
    '  Requested:        the service credit our agreement provides for this downtime',
    ...(earlier.length ? [`  Earlier request:  ${refs.join(', ')}`] : []),
    ...(cases.length ? [`  Support cases:    ${cases.join(', ')} (opened during the outage)`] : []),
    ...(s.reference.trim() ? ['', ...s.reference.trim().split(/\r?\n/)] : []),
    ...(impact ? ['', 'Impact on us:', ...impact.split(/\r?\n/).map((x) => `  ${x}`)] : []),
    '',
    'Hello Kaseya Billing,',
    '',
    `We are requesting a service credit under our ${platform} service level agreement for ${label}.`,
    '',
    ...(earlier.length
      ? [
        `This adds to our earlier request for ${label} (${refs.join(', ')}): the periods below are not in it. ` +
          `${platform} was unavailable or impaired for a further ${duration(downtimeSeconds)}, over ${counted.length} period${counted.length === 1 ? '' : 's'}. ` +
          `With the periods in the earlier request, availability for the month was ${uptimePct.toFixed(3)}%${s.committedUptimePct != null ? `, against the ${s.committedUptimePct}% in our agreement` : ''}.`,
      ]
      : [
        `${platform} was unavailable or impaired for ${duration(downtimeSeconds)} in ${label}, over ${counted.length} period${counted.length === 1 ? '' : 's'}. ` +
          `That is an availability of ${uptimePct.toFixed(3)}% for the month${s.committedUptimePct != null ? `, against the ${s.committedUptimePct}% in our agreement` : ''}.`,
      ]),
    '',
    'Periods (UTC):',
    ...(counted.length ? counted.map(line) : ['  none']),
    ...(notCounted.length ? ['', 'Also seen, not counted above:', ...notCounted.map(line)] : []),
    '',
    ...(hasStatus ? ['Incidents are as published on status.kaseya.com, from their start to their resolution.'] : []),
    ...(hasMeasured ? ['Our measured periods run from when our Autotask API integration detected failures across several modules to when a call next succeeded.'] : []),
    ...(statusNoCase ? [noCaseNote] : []),
    ...(hasChecks ? ['Our API check calls the service every minute (every 15 seconds while it fails); a period runs from the first failed check to the first successful one.'] : []),
    'Please confirm the credit, the amount and how it will be applied (which invoice), or let us know what else you need from us.',
    '',
    'Thank you.',
  ].join('\n');

  // Billing's follow-up asks for the support case and evidence for the whole month's claim, submitted periods included.
  const monthCounted = incidents.filter((i) => i.counted || i.claimedBy);
  const allRefs = [...new Set(submissions.map((x) => x.ref).filter((x): x is string => !!x))];
  const evLine = (i: ClaimPeriod) => [
    `  ${utc(Date.parse(i.start))} – ${utc(Date.parse(i.end)).slice(utc(Date.parse(i.end)).slice(0, 10) === utc(Date.parse(i.start)).slice(0, 10) ? 11 : 0)} UTC  (${duration(i.seconds)})  ${i.title}`,
    i.supportCase ? `      Support case opened during the outage: ${i.supportCase}`
      : i.source === 'status_page' ? `      No separate support case: Kaseya posted this incident on status.kaseya.com${i.link ? ` (${i.link})` : ''}.`
        : '      Support case: none recorded.',
    `      Evidence: ${i.source === 'status_page' ? `Kaseya's status page${i.link ? `, ${i.link}` : ''}` : i.source === 'measured' ? `our Autotask API integration's failed calls (${i.detail})` : `our API check (${i.detail})`}`,
  ].join('\n');
  const evidence = [
    'Hello,',
    '',
    `Thank you for reviewing our ${platform} SLA credit request for ${label}${allRefs.length ? ` (${allRefs.map((r) => `case ${r}`).join(', ')})` : ''}.`,
    '',
    'The support cases opened during the outage, and the evidence, per period:',
    ...(monthCounted.length ? monthCounted.map(evLine) : ['  none']),
    '',
    ...(monthCounted.some((i) => !i.supportCase && i.source === 'status_page')
      ? ['Kaseya acknowledged these outages itself on status.kaseya.com; its incident records show when each started, its impact and when it was resolved.', '']
      : []),
    ...(impact ? ['Impact on us:', ...impact.split(/\r?\n/).map((x) => `  ${x}`), ''] : []),
    `Availability for the month: ${uptimePct.toFixed(3)}%${s.committedUptimePct != null ? ` (agreement: ${s.committedUptimePct}%)` : ''}.`,
    'Please let us know if you need anything else to review the credit.',
    '',
    'Thank you.',
  ].join('\n');

  return {
    platform, month: from.toISOString().slice(0, 10), monthLabel: label, incidents, countedIncidents: counted.length, periodKeys: counted.map((i) => i.key),
    downtimeSeconds, monthDowntimeSeconds, uptimePct, qualifies: downtimeSeconds >= s.thresholdMinutes * 60 && downtimeSeconds > 0,
    submissions: submissions.map((x) => ({ ...x, caseWait: caseWait(x, now) })), subject, bodyText: body, evidenceText: evidence,
  };
}

/** The "Platform: text" lines of the impact setting that name this platform (case ignored), text only. */
export function impactFor(lines: string, platform: string): string {
  const want = platform.trim().toLowerCase();
  return lines.split(/\r?\n/).map((l) => /^\s*([^:]+):\s*(.+)$/.exec(l))
    .filter((m): m is RegExpExecArray => !!m && m[1]!.trim().toLowerCase() === want)
    .map((m) => m[2]!.trim()).join('\n');
}

/** Settings from console input (throws a plain message on a bad value). Unknown fields are ignored; `monitor` is resolved by the caller. */
export function settingsFromInput(b: Record<string, unknown>, prev: SlaSettings): SlaSettings {
  const list = (v: unknown, name: string): string[] => {
    if (v == null) return [];
    const arr = (Array.isArray(v) ? v : String(v).split(/[,;\s]+/)).map((x) => String(x).trim()).filter(Boolean);
    const bad = arr.filter((x) => !validEmail(x));
    if (bad.length) throw new Error(`${name}: not an email address: ${bad.join(', ')}`);
    if (arr.length > 10) throw new Error(`${name}: at most 10 addresses`);
    return [...new Set(arr)];
  };
  const n = (v: unknown, name: string, min: number, max: number): number => {
    const x = Number(v);
    if (!Number.isFinite(x) || x < min || x > max) throw new Error(`${name} must be between ${min} and ${max}`);
    return x;
  };
  const bool = (k: keyof SlaSettings) => (k in b ? b[k] === true : prev[k]) as boolean;
  const portalUrl = (v: unknown): string => {
    const raw = String(v ?? '').trim();
    if (!raw) return '';
    let u: URL;
    try { u = new URL(raw); } catch { throw new Error(`Portal: not a web address: ${raw}`); }
    if (u.protocol !== 'https:') throw new Error('Portal: use an https address.');
    return u.href;
  };
  const delivery = 'delivery' in b ? (b.delivery === 'email' ? 'email' : b.delivery === 'portal' ? 'portal' : (() => { throw new Error('Submit by: portal or email'); })()) : prev.delivery ?? 'portal';
  const out: SlaSettings = {
    enabled: bool('enabled'),
    delivery,
    portalUrl: 'portalUrl' in b ? portalUrl(b.portalUrl) : prev.portalUrl ?? '',
    to: 'to' in b ? list(b.to, 'To') : prev.to,
    cc: 'cc' in b ? list(b.cc, 'Cc') : prev.cc,
    thresholdMinutes: 'thresholdMinutes' in b ? Math.round(n(b.thresholdMinutes, 'Threshold (minutes)', 0, 10_000)) : prev.thresholdMinutes,
    reference: 'reference' in b ? String(b.reference ?? '').slice(0, 1000) : prev.reference,
    accountName: 'accountName' in b ? String(b.accountName ?? '').trim().slice(0, 200) : prev.accountName ?? '',
    accountId: 'accountId' in b ? String(b.accountId ?? '').trim().slice(0, 100) : prev.accountId ?? '',
    accountManager: 'accountManager' in b ? String(b.accountManager ?? '').trim().slice(0, 200) : prev.accountManager ?? '',
    platformImpact: 'platformImpact' in b ? String(b.platformImpact ?? '').slice(0, 4000) : prev.platformImpact ?? '',
    committedUptimePct: 'committedUptimePct' in b ? (b.committedUptimePct == null || b.committedUptimePct === '' ? null : n(b.committedUptimePct, 'Committed uptime %', 90, 100)) : prev.committedUptimePct,
    includeNetworkOnly: bool('includeNetworkOnly'),
    countMinor: bool('countMinor'),
    usageAlertPct: 'usageAlertPct' in b ? Math.round(n(b.usageAlertPct, 'Spike alert (% of the limit)', 0, 100)) : prev.usageAlertPct ?? 60,
    monitor: prev.monitor,
    apiChecks: prev.apiChecks ?? DEFAULT_API_CHECKS,
    overrides: prev.overrides ?? {},
    supportCases: prev.supportCases ?? {},
  };
  if (out.delivery === 'email' && out.enabled && !out.to.length) throw new Error('Add the address claims are emailed to (To), or submit through the portal.');
  return out;
}

/**
 * The monitor selection from the console's ticked ids, named from the status page's platform list.
 * Ids the page no longer lists are dropped. A component whose whole platform is ticked is dropped too.
 */
export function selectionFromInput(b: { measuredAutotask?: unknown; platforms?: unknown; components?: unknown }, platforms: Array<{ id: string; name: string; components: Array<{ id: string; name: string }> }>, prev: MonitorSelection): MonitorSelection {
  const ids = (v: unknown) => new Set((Array.isArray(v) ? v : []).map(String));
  const pIds = ids(b.platforms), cIds = ids(b.components);
  const sel: MonitorSelection = { measuredAutotask: 'measuredAutotask' in b ? b.measuredAutotask === true : prev.measuredAutotask, platforms: [], components: [] };
  for (const p of platforms) {
    if (pIds.has(p.id)) { sel.platforms.push({ id: p.id, name: p.name }); continue; }
    for (const c of p.components) if (cIds.has(c.id)) sel.components.push({ id: c.id, name: c.name, platformId: p.id, platformName: p.name });
  }
  if (sel.platforms.length + sel.components.length > 500) throw new Error('Too many components ticked (at most 500).');
  return sel;
}
