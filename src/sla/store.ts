// SLA credits: the downtime logs (Kaseya's status page incidents, PSArelay's own API checks and Autotask measurement),
// the monthly claim drafts per platform, the settings and the optional Microsoft 365 mailbox — all in Postgres
// (migrations 0027 / 0030 + admin_setting 'sla.config'). A claim is submitted either by copying it into Kaseya's portal
// (then "Mark as submitted", with the portal's case number) or, when the admin chose email, sent from the Microsoft 365
// mailbox. A submitted claim keeps the periods it covered: they are not offered again, and a later period for the same
// platform and month becomes a further claim (the next part).

import type { Queryable } from '../admin/store.js';
import { decryptSecret, encryptSecret, secretKeyStatus } from '../security/secrets.js';
import { outageStatus } from '../services/upstream-guard.js';
import { notify } from '../services/notifier.js';
import { runJob } from '../services/call-log.js';
import {
  AUTOTASK_PLATFORM, buildClaim, caseWait, monthLabel, NO_CASE_WAIT_DAYS, EARLIER_MONTHS_MAX, matchIncident, periodsFromApiChecks, type ApiCheckOutageRow, DEFAULT_MONITOR, DEFAULT_SLA_SETTINGS, monthStart, nextMonth, periodsFromIncidents, periodsFromOutages, previousMonth,
  validEmail, watchedPlatforms, type ClaimDraft, type ClaimPeriod, type IncidentRow, type OutageRow, type SlaSettings, type Submission,
} from './claim.js';
import { DEFAULT_API_CHECKS, runDueChecks, SUPPORT_CASE_STEP, SUPPORT_CASE_TODO, type CheckState, type ProbeResult } from './api-checks.js';
import { saveUsageSample, usageAlert, usageDuring, usageEvidence } from './api-usage.js';
import { sendGraphMail, validGuid, type GraphMailConfig } from './graph-mail.js';
import { fetchIncidents, statusPageUrl, type StatusIncident } from './status-page.js';

export const SLA_SETTING_KEY = 'sla.config';

export interface StoredMail { tenantId: string; clientId: string; secretEnc: string | null; sender: string }
export interface MailView { tenantId: string; clientId: string; sender: string; hasSecret: boolean }

export interface ClaimRow {
  id: number; month: string; platform: string; part: number; status: 'draft' | 'sending' | 'sent' | 'dismissed'; downtimeSeconds: number; incidents: number; uptimePct: number;
  to: string[]; cc: string[]; subject: string; bodyText: string; createdAt: string; updatedAt: string;
  sentAt: string | null; sentBy: string | null; sentFrom: string | null; sentRef: string | null; dismissedBy: string | null;
  /** Migration 0030: the periods it covers, and the submission's details. */
  periodKeys: string[]; submittedOn: string | null; note: string | null; outcome: 'credited' | 'denied' | null; creditAmount: number | null;
  outcomeAt: string | null; outcomeBy: string | null; updatedBy: string | null;
}

/**
 * Where a platform's month stands: `not_applicable` (marked so, or a dismissed draft), `draft` (a claim drafted, not
 * submitted), `open` (qualifies, nothing drafted), `submitted` (claimed, nothing more qualifies), `under` (downtime below
 * the threshold) or `none`.
 */
export type MonthState = 'not_applicable' | 'draft' | 'open' | 'submitted' | 'under' | 'none';
export interface MonthStatus {
  state: MonthState;
  notApplicable: { by: string | null; reason: string | null; at: string } | null;
  refs: string[];
  /** Submitted claims still without a case number (or an answer): they need one, so filters never hide them. */
  noCase: number;
}
export interface HistoryRow extends MonthStatus {
  month: string; platform: string; downtimeSeconds: number; monthDowntimeSeconds: number; countedPeriods: number; uptimePct: number;
}

export function monthState(d: Pick<ClaimDraft, 'qualifies' | 'monthDowntimeSeconds'>, rows: ClaimRow[]): MonthStatus {
  const sent = rows.filter((c) => c.status === 'sent');
  const refs = sent.map((c) => c.sentRef).filter((x): x is string => !!x);
  const noCase = sent.filter((c) => !c.sentRef && !c.outcome).length;
  const last = rows[rows.length - 1];
  if (rows.some((c) => c.status === 'draft' || c.status === 'sending')) return { state: 'draft', notApplicable: null, refs, noCase };
  if (last?.status === 'dismissed') return { state: 'not_applicable', notApplicable: { by: last.dismissedBy, reason: last.note, at: last.updatedAt }, refs, noCase };
  if (d.qualifies) return { state: 'open', notApplicable: null, refs, noCase };
  if (sent.length) return { state: 'submitted', notApplicable: null, refs, noCase };
  return { state: d.monthDowntimeSeconds > 0 ? 'under' : 'none', notApplicable: null, refs, noCase };
}

/** What an admin enters when marking a claim submitted (or editing it later). */
export interface SubmissionInput { ref?: unknown; submittedOn?: unknown; note?: unknown; outcome?: unknown; creditAmount?: unknown }

const OUTCOMES = ['credited', 'denied'] as const;

/** Check and tidy a submission's fields. `requireRef`: the vendor's case number must be given. */
export function submissionFromInput(b: SubmissionInput, opts: { requireRef: boolean; today?: string }): { ref: string | null; submittedOn: string; note: string | null; outcome: 'credited' | 'denied' | null; creditAmount: number | null } {
  const ref = b.ref == null ? '' : String(b.ref).trim().slice(0, 120);
  if (opts.requireRef && !ref) throw new SlaInputError('Enter the case number the vendor gave the claim.');
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const day = b.submittedOn == null || b.submittedOn === '' ? today : String(b.submittedOn).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  const d = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
  if (!d || d.toISOString().slice(0, 10) !== day) throw new SlaInputError('Submitted date must be YYYY-MM-DD.');
  // A day of slack: the console sends the admin's local date, which east of UTC can be a day ahead.
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  if (day > tomorrow) throw new SlaInputError('The submitted date can\'t be in the future.');
  const note = b.note == null ? '' : String(b.note).trim().slice(0, 2000);
  const outcome = b.outcome == null || b.outcome === '' || b.outcome === 'submitted' ? null : (OUTCOMES as readonly unknown[]).includes(b.outcome) ? b.outcome as 'credited' | 'denied' : (() => { throw new SlaInputError('Outcome: submitted, credited or denied.'); })();
  let creditAmount: number | null = null;
  if (b.creditAmount != null && b.creditAmount !== '') {
    creditAmount = Number(String(b.creditAmount).replace(/[$,\s]/g, ''));
    if (!Number.isFinite(creditAmount) || creditAmount < 0 || creditAmount >= 1e10) throw new SlaInputError('Credit amount must be a number, e.g. 125.50.');
    creditAmount = Math.round(creditAmount * 100) / 100;
  }
  if (outcome !== 'credited' && creditAmount != null) throw new SlaInputError('A credit amount goes with the outcome "credited".');
  return { ref: ref || null, submittedOn: day, note: note || null, outcome, creditAmount };
}

type Row = Record<string, any>;
const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);
const toOutage = (r: Row): OutageRow => ({
  id: Number(r.id), startedAt: iso(r.started_at)!, endedAt: iso(r.ended_at), lastSeenAt: iso(r.last_seen_at)!, confirmedBack: !!r.confirmed_back,
  endedReason: r.ended_reason ?? null, failures: Number(r.failures), endpoints: r.endpoints ?? [], httpStatuses: (r.http_statuses ?? []).map(Number),
  networkErrors: Number(r.network_errors), lastError: r.last_error ?? null,
});
const toIncident = (r: Row): IncidentRow => ({
  id: r.id, name: r.name, impact: r.impact, status: r.status, startedAt: iso(r.started_at)!, resolvedAt: iso(r.resolved_at), shortlink: r.shortlink ?? null,
  components: r.components ?? [], open: !!r.open, lastSeenOpenAt: iso(r.last_seen_open_at),
});
const toCheckOutage = (r: Row): ApiCheckOutageRow => ({
  id: Number(r.id), checkId: r.check_id, platform: r.platform, checkName: r.check_name, startedAt: iso(r.started_at)!, lastSeenAt: iso(r.last_seen_at)!,
  endedAt: iso(r.ended_at), endedReason: r.ended_reason ?? null, failures: Number(r.failures), httpStatuses: (r.http_statuses ?? []).map(Number),
  networkErrors: Number(r.network_errors), lastError: r.last_error ?? null,
});
const toClaim = (r: Row): ClaimRow => ({
  id: Number(r.id), month: iso(r.month)!.slice(0, 10), platform: r.platform, part: Number(r.part ?? 1), status: r.status, downtimeSeconds: Number(r.downtime_seconds), incidents: Number(r.incidents),
  uptimePct: Number(r.uptime_pct), to: r.to_addresses ?? [], cc: r.cc_addresses ?? [], subject: r.subject, bodyText: r.body_text,
  createdAt: iso(r.created_at)!, updatedAt: iso(r.updated_at)!, sentAt: iso(r.sent_at), sentBy: r.sent_by ?? null, sentFrom: r.sent_from ?? null,
  sentRef: r.sent_ref ?? null, dismissedBy: r.dismissed_by ?? null,
  periodKeys: r.period_keys ?? [], submittedOn: r.submitted_on ? dateOnly(r.submitted_on) : null, note: r.note ?? null,
  outcome: r.outcome ?? null, creditAmount: r.credit_amount == null ? null : Number(r.credit_amount), outcomeAt: iso(r.outcome_at), outcomeBy: r.outcome_by ?? null,
  updatedBy: r.updated_by ?? null,
});
/** A Postgres `date` (a Date at local midnight from node-postgres, or a string) as YYYY-MM-DD. */
function dateOnly(v: unknown): string {
  if (v instanceof Date) return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
  return String(v).slice(0, 10);
}
const toSubmission = (c: ClaimRow): Submission => ({
  id: c.id, part: c.part, ref: c.sentRef, submittedOn: c.submittedOn, sentAt: c.sentAt, sentBy: c.sentBy, sentFrom: c.sentFrom, note: c.note,
  outcome: c.outcome, creditAmount: c.creditAmount, periodKeys: c.periodKeys,
});

export class SlaInputError extends Error {}

export class SlaStore {
  constructor(private readonly db: Queryable, private readonly tenant: string, private readonly env: NodeJS.ProcessEnv = process.env) {}

  // ── settings + the optional Microsoft 365 mailbox (one admin_setting row) ──
  private async raw(): Promise<{ settings?: any; mail?: StoredMail | null }> {
    const r = await this.db.query<{ value: any }>('SELECT value FROM admin_setting WHERE key = $1', [SLA_SETTING_KEY]);
    return r.rows[0]?.value ?? {};
  }
  private async write(v: { settings?: unknown; mail?: StoredMail | null }, by: string): Promise<void> {
    await this.db.query(
      `INSERT INTO admin_setting (key, value, updated_by) VALUES ($1, $2::jsonb, $3)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
      [SLA_SETTING_KEY, JSON.stringify(v), by],
    );
  }
  async load(): Promise<SlaSettings> {
    const v = (await this.raw()).settings ?? {};
    return { ...DEFAULT_SLA_SETTINGS, ...v, monitor: { ...DEFAULT_MONITOR, ...(v.monitor ?? {}) }, apiChecks: { ...DEFAULT_API_CHECKS, ...(v.apiChecks ?? {}) }, overrides: v.overrides ?? {}, supportCases: v.supportCases ?? {} };
  }
  async saveSettings(settings: SlaSettings, by: string): Promise<void> {
    const v = await this.raw();
    await this.write({ ...v, settings }, by);
  }

  static mailView(m: StoredMail | null | undefined): MailView | null { return m ? { tenantId: m.tenantId, clientId: m.clientId, sender: m.sender, hasSecret: !!m.secretEnc } : null; }
  async mail(): Promise<MailView | null> { return SlaStore.mailView((await this.raw()).mail); }

  /** Save the mailbox. An empty clientSecret keeps the stored one; null removes the mailbox. */
  async saveMail(b: Record<string, unknown> | null, by: string): Promise<void> {
    const v = await this.raw();
    if (b === null) { await this.write({ ...v, mail: null }, by); return; }
    const str = (k: string) => String(b[k] ?? '').trim();
    const tenantId = str('tenantId'), clientId = str('clientId'), sender = str('sender'), secret = str('clientSecret');
    if (!validGuid(tenantId)) throw new SlaInputError('Tenant ID must be the directory (tenant) GUID from Entra.');
    if (!validGuid(clientId)) throw new SlaInputError('Client ID must be the application (client) GUID from Entra.');
    if (!validEmail(sender)) throw new SlaInputError('Sender must be the mailbox address the claims are sent from.');
    let secretEnc = v.mail?.secretEnc ?? null;
    if (secret) {
      const k = secretKeyStatus(this.env);
      if (!k.ok) throw new SlaInputError(k.detail);
      secretEnc = encryptSecret(secret, this.env);
    }
    if (!secretEnc) throw new SlaInputError('Paste the client secret.');
    await this.write({ ...v, mail: { tenantId, clientId, sender, secretEnc } }, by);
  }

  async mailConfig(): Promise<GraphMailConfig> {
    const m = (await this.raw()).mail;
    if (!m?.secretEnc) throw new SlaInputError('Set up the Microsoft 365 mailbox first (SLA credits → Send by email).');
    return { tenantId: m.tenantId, clientId: m.clientId, sender: m.sender, clientSecret: decryptSecret(m.secretEnc, this.env) };
  }

  /** Count / leave out one period by hand (null = back to the rules). */
  async setOverride(key: string, counted: boolean | null, by: string): Promise<void> {
    if (!/^[mka][A-Za-z0-9_-]{1,64}$/.test(key)) throw new SlaInputError('Not a period key.');
    const s = await this.load();
    const overrides = { ...s.overrides };
    if (counted === null) delete overrides[key]; else overrides[key] = counted;
    if (Object.keys(overrides).length > 2000) throw new SlaInputError('Too many hand-set periods.');
    await this.saveSettings({ ...s, overrides }, by);
  }

  /** Record the support case(s) opened with the vendor during one period ('' = none). Kaseya Billing asks for it. */
  async setSupportCase(key: string, ref: unknown, by: string): Promise<string | null> {
    if (!/^[mka][A-Za-z0-9_-]{1,64}$/.test(key)) throw new SlaInputError('Not a period key.');
    const v = String(ref ?? '').replace(/\s+/g, ' ').trim();
    if (v.length > 200) throw new SlaInputError('Support case: at most 200 characters.');
    const s = await this.load();
    const supportCases = { ...s.supportCases };
    if (v) supportCases[key] = v; else delete supportCases[key];
    if (Object.keys(supportCases).length > 2000) throw new SlaInputError('Too many recorded support cases.');
    await this.saveSettings({ ...s, supportCases }, by);
    return v || null;
  }

  // ── downtime logs ──
  async outages(fromIso: string, toIso: string): Promise<OutageRow[]> {
    const r = await this.db.query(
      `SELECT * FROM autotask_outage WHERE tenant = $1 AND started_at < $3 AND COALESCE(ended_at, last_seen_at, now()) >= $2 ORDER BY started_at`,
      [this.tenant, fromIso, toIso],
    );
    return r.rows.map(toOutage);
  }
  async checkOutages(fromIso: string, toIso: string): Promise<ApiCheckOutageRow[]> {
    const r = await this.db.query(
      `SELECT * FROM api_check_outage WHERE tenant = $1 AND started_at < $3 AND COALESCE(ended_at, last_seen_at) >= $2 ORDER BY started_at`,
      [this.tenant, fromIso, toIso],
    );
    return r.rows.map(toCheckOutage);
  }
  async incidents(fromIso: string, toIso: string): Promise<IncidentRow[]> {
    const r = await this.db.query(
      `SELECT * FROM kaseya_incident WHERE started_at < $2 AND (open OR COALESCE(resolved_at, last_seen_open_at, started_at) >= $1) ORDER BY started_at`,
      [fromIso, toIso],
    );
    return r.rows.map(toIncident);
  }

  // ── claims ──
  async claims(limit = 48): Promise<ClaimRow[]> {
    const r = await this.db.query('SELECT * FROM sla_claim WHERE tenant = $1 ORDER BY month DESC, platform LIMIT $2', [this.tenant, limit]);
    return r.rows.map(toClaim);
  }
  async claim(id: number): Promise<ClaimRow | null> {
    const r = await this.db.query('SELECT * FROM sla_claim WHERE tenant = $1 AND id = $2', [this.tenant, id]);
    return r.rows[0] ? toClaim(r.rows[0]) : null;
  }

  /** A draft per watched platform for the month (now). `only` limits it to one platform. */
  async draftsFor(month: string | Date, now = Date.now(), only?: string): Promise<ClaimDraft[]> {
    const from = monthStart(month);
    const to = nextMonth(from);
    const settings = await this.load();
    const platforms = watchedPlatforms(settings.monitor, settings.apiChecks).filter((p) => !only || p === only);
    if (!platforms.length) return [];
    const [outages, incidents, checkRows] = await Promise.all([
      settings.monitor.measuredAutotask && platforms.includes(AUTOTASK_PLATFORM) ? this.outages(from.toISOString(), to.toISOString()) : Promise.resolve([]),
      settings.monitor.platforms.length + settings.monitor.components.length > 0 ? this.incidents(from.toISOString(), to.toISOString()) : Promise.resolve([]),
      settings.apiChecks.autotask || settings.apiChecks.http.length ? this.checkOutages(from.toISOString(), to.toISOString()) : Promise.resolve([]),
    ]);
    const submitted = await this.submissions(from);
    return Promise.all(platforms.map(async (p) => buildClaim(p, await this.withUsage(p, [
      ...(p === AUTOTASK_PLATFORM && settings.monitor.measuredAutotask ? periodsFromOutages(outages, settings, now) : []),
      ...periodsFromIncidents(incidents, p, settings, now),
      ...periodsFromApiChecks(checkRows, p, settings, now),
    ]), from, settings, now, submitted.get(p) ?? [])));
  }

  /** The month's submitted claims (status 'sent'), per platform, in part order. */
  async submissions(month: Date): Promise<Map<string, Submission[]>> {
    const r = await this.db.query(`SELECT * FROM sla_claim WHERE tenant = $1 AND month = $2 AND status = 'sent' ORDER BY platform, id`, [this.tenant, month.toISOString().slice(0, 10)]);
    const out = new Map<string, Submission[]>();
    for (const c of r.rows.map(toClaim)) out.set(c.platform, [...(out.get(c.platform) ?? []), toSubmission(c)]);
    return out;
  }

  /** Every claim (any status) for one platform and month, in part order. */
  private async claimsOf(month: string, platform: string): Promise<ClaimRow[]> {
    const r = await this.db.query(`SELECT * FROM sla_claim WHERE tenant = $1 AND month = $2 AND platform = $3 ORDER BY part`, [this.tenant, month, platform]);
    return r.rows.map(toClaim);
  }

  /** Autotask periods PSArelay measured carry the database's API usage at the time (from the usage log): not throttling. */
  private async withUsage<P extends Pick<ClaimPeriod, 'source' | 'start' | 'end' | 'detail'>>(platform: string, periods: P[]): Promise<P[]> {
    if (platform !== AUTOTASK_PLATFORM) return periods;
    return Promise.all(periods.map(async (x) => {
      if (x.source === 'status_page') return x;
      const line = usageEvidence(await usageDuring(this.db, this.tenant, x.start, x.end).catch(() => ({ samples: 0, peakPct: null, peakTotal: null, limit: null })));
      return line ? { ...x, detail: `${x.detail} ${line}` } : x;
    }));
  }

  /**
   * Save (or refresh) a platform's draft for the month. The draft covers the counted periods not yet in a submitted
   * claim: with a claim already submitted for the month it is a further claim (the next `part`). A sent claim is never
   * touched; a dismissed one only when `force`. Returns null when nothing qualifies and `force` is off, or the claim
   * is kept as it is.
   */
  async saveDraft(d: ClaimDraft, opts: { force?: boolean } = {}): Promise<ClaimRow | null> {
    if (!d.qualifies && !opts.force) return null;
    const settings = await this.load();
    const rows = await this.claimsOf(d.month, d.platform);
    if (rows.some((c) => c.status === 'sending')) return null;
    const target = rows.find((c) => c.status === 'draft') ?? (opts.force ? rows.find((c) => c.status === 'dismissed') : undefined);
    const values = [d.downtimeSeconds, d.countedIncidents, d.uptimePct, settings.to, settings.cc, d.subject, d.bodyText, d.periodKeys];
    if (target) {
      const r = await this.db.query(
        `UPDATE sla_claim SET status = 'draft', downtime_seconds = $3, incidents = $4, uptime_pct = $5, to_addresses = $6, cc_addresses = $7,
           subject = $8, body_text = $9, period_keys = $10, updated_at = now(), dismissed_by = NULL
         WHERE tenant = $1 AND id = $2 AND status IN ('draft', 'dismissed') RETURNING *`,
        [this.tenant, target.id, ...values],
      );
      return r.rows[0] ? toClaim(r.rows[0]) : null;
    }
    if (rows.some((c) => c.status === 'dismissed')) return null; // dismissed by an admin: rebuilt only by hand
    const r = await this.db.query(
      `INSERT INTO sla_claim (tenant, month, platform, part, status, downtime_seconds, incidents, uptime_pct, to_addresses, cc_addresses, subject, body_text, period_keys)
       VALUES ($1, $2, $3, $4, 'draft', $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (tenant, month, platform, part) DO NOTHING
       RETURNING *`,
      [this.tenant, d.month, d.platform, Math.max(0, ...rows.map((c) => c.part)) + 1, ...values],
    );
    return r.rows[0] ? toClaim(r.rows[0]) : null;
  }

  async editDraft(id: number, b: { subject?: unknown; bodyText?: unknown }): Promise<ClaimRow> {
    const c = await this.claim(id);
    if (!c) throw new SlaInputError('No such claim.');
    if (c.status !== 'draft') throw new SlaInputError(`This claim is ${c.status}; only a draft can be changed.`);
    const subject = b.subject != null ? String(b.subject).trim().slice(0, 250) : c.subject;
    const body = b.bodyText != null ? String(b.bodyText).slice(0, 20_000) : c.bodyText;
    if (!subject || !body.trim()) throw new SlaInputError('Subject and text can\'t be empty.');
    const r = await this.db.query(
      `UPDATE sla_claim SET subject = $3, body_text = $4, updated_at = now() WHERE tenant = $1 AND id = $2 AND status = 'draft' RETURNING *`,
      [this.tenant, id, subject, body],
    );
    if (!r.rows[0]) throw new SlaInputError('This claim changed meanwhile — reload the page.');
    return toClaim(r.rows[0]);
  }

  /**
   * Not applicable: the platform's month is not to be claimed (e.g. the outage didn't touch us). Stored as a dismissed
   * claim with the reason in `note`, so the 1st-of-month draft never brings it back; Build claim draft does.
   */
  async markNotApplicable(month: string | Date, platform: string, reason: unknown, by: string, now = Date.now()): Promise<ClaimRow> {
    const why = reason == null ? '' : String(reason).trim().slice(0, 500);
    const [draft] = await this.draftsFor(month, now, platform);
    if (!draft) throw new SlaInputError(`${platform || 'That platform'} isn't being watched.`);
    const rows = await this.claimsOf(draft.month, draft.platform);
    if (rows.some((c) => c.status === 'sending')) throw new SlaInputError('This claim is being sent right now.');
    let target = rows.find((c) => c.status === 'draft') ?? rows.filter((c) => c.status === 'dismissed').pop() ?? null;
    if (!target) {
      if (draft.submissions.length && !draft.countedIncidents) throw new SlaInputError(`Every counted ${platform} period in ${draft.monthLabel} is already in a submitted claim.`);
      target = await this.saveDraft(draft, { force: true });
      if (!target) throw new SlaInputError('This claim changed meanwhile — reload the page.');
    }
    const r = await this.db.query(
      `UPDATE sla_claim SET status = 'dismissed', dismissed_by = $3, note = $4, updated_by = $3, updated_at = now()
       WHERE tenant = $1 AND id = $2 AND status IN ('draft', 'dismissed') RETURNING *`,
      [this.tenant, target.id, by, why || null],
    );
    if (!r.rows[0]) throw new SlaInputError('This claim changed meanwhile — reload the page.');
    return toClaim(r.rows[0]);
  }

  /** Undo Not applicable: the month's dismissed claims for the platform are removed (submitted ones stay). */
  async clearNotApplicable(month: string | Date, platform: string): Promise<number> {
    const r = await this.db.query(`DELETE FROM sla_claim WHERE tenant = $1 AND month = $2 AND platform = $3 AND status = 'dismissed'`,
      [this.tenant, monthStart(month).toISOString().slice(0, 10), platform]);
    return r.rowCount ?? 0;
  }

  /** Every claim row of one month (any status), per platform, in part order. */
  async claimRowsOf(month: string | Date): Promise<Map<string, ClaimRow[]>> {
    const r = await this.db.query(`SELECT * FROM sla_claim WHERE tenant = $1 AND month = $2 ORDER BY platform, part`, [this.tenant, monthStart(month).toISOString().slice(0, 10)]);
    const out = new Map<string, ClaimRow[]>();
    for (const c of r.rows.map(toClaim)) out.set(c.platform, [...(out.get(c.platform) ?? []), c]);
    return out;
  }

  /**
   * The months before last month (up to `back` months ago), every watched platform: downtime and where its claim
   * stands. One read of each log for the whole range; Autotask periods skip the usage evidence (it's only detail).
   */
  async history(now = Date.now(), back = EARLIER_MONTHS_MAX): Promise<HistoryRow[]> {
    const thisMonth = monthStart(new Date(now));
    const first = new Date(Date.UTC(thisMonth.getUTCFullYear(), thisMonth.getUTCMonth() - back, 1));
    const end = previousMonth(thisMonth);
    const settings = await this.load();
    const platforms = watchedPlatforms(settings.monitor, settings.apiChecks);
    if (!platforms.length || first >= end) return [];
    const [a, b] = [first.toISOString(), end.toISOString()];
    const [outages, incidents, checkRows, claimRows] = await Promise.all([
      settings.monitor.measuredAutotask ? this.outages(a, b) : Promise.resolve([]),
      settings.monitor.platforms.length + settings.monitor.components.length > 0 ? this.incidents(a, b) : Promise.resolve([]),
      settings.apiChecks.autotask || settings.apiChecks.http.length ? this.checkOutages(a, b) : Promise.resolve([]),
      this.db.query(`SELECT * FROM sla_claim WHERE tenant = $1 AND month >= $2 AND month < $3 ORDER BY month, platform, part`, [this.tenant, a.slice(0, 10), b.slice(0, 10)]).then((r) => r.rows.map(toClaim)),
    ]);
    const periods = new Map(platforms.map((p) => [p, [
      ...(p === AUTOTASK_PLATFORM && settings.monitor.measuredAutotask ? periodsFromOutages(outages, settings, now) : []),
      ...periodsFromIncidents(incidents, p, settings, now),
      ...periodsFromApiChecks(checkRows, p, settings, now),
    ]]));
    const out: HistoryRow[] = [];
    for (let m = previousMonth(end); m >= first; m = previousMonth(m)) {
      const iso = m.toISOString().slice(0, 10);
      for (const p of platforms) {
        const rows = claimRows.filter((c) => c.month === iso && c.platform === p);
        const d = buildClaim(p, periods.get(p) ?? [], m, settings, now, rows.filter((c) => c.status === 'sent').map(toSubmission));
        out.push({ month: iso, platform: p, downtimeSeconds: d.downtimeSeconds, monthDowntimeSeconds: d.monthDowntimeSeconds, countedPeriods: d.countedIncidents, uptimePct: d.uptimePct, ...monthState(d, rows) });
      }
    }
    return out;
  }

  async dismiss(id: number, by: string): Promise<void> {
    const r = await this.db.query(`UPDATE sla_claim SET status = 'dismissed', dismissed_by = $3, updated_at = now() WHERE tenant = $1 AND id = $2 AND status = 'draft'`, [this.tenant, id, by]);
    if (!r.rowCount) throw new SlaInputError('Only a draft can be dismissed.');
  }

  /**
   * Submitted outside PSArelay (Kaseya's portal, or the admin's own email): record it — the vendor's case number
   * (required when `requireRef`), the date it was submitted (default today) and a note. `periodKeys` fills in the
   * periods it covers when the draft predates migration 0030 and has none.
   */
  async markSent(id: number, by: string, input: SubmissionInput = {}, opts: { requireRef?: boolean; periodKeys?: string[] } = {}): Promise<ClaimRow> {
    const s = submissionFromInput(input, { requireRef: !!opts.requireRef });
    const r = await this.db.query(
      `UPDATE sla_claim SET status = 'sent', sent_at = now(), sent_by = $3, sent_ref = $4, submitted_on = $5, note = $6, updated_by = $3,
         period_keys = CASE WHEN cardinality(period_keys) = 0 THEN $7::text[] ELSE period_keys END, updated_at = now()
       WHERE tenant = $1 AND id = $2 AND status = 'draft' RETURNING *`,
      [this.tenant, id, by, s.ref, s.submittedOn, s.note, opts.periodKeys ?? []],
    );
    if (!r.rows[0]) throw new SlaInputError('Only a draft can be marked submitted.');
    return toClaim(r.rows[0]);
  }

  /**
   * "Mark as submitted" on a platform's month: the open draft if there is one (its text is what was submitted), else
   * a draft built now from the counted periods not yet claimed — then recorded as submitted with the case number.
   */
  async submitFor(month: string | Date, platform: string, input: SubmissionInput, by: string, now = Date.now()): Promise<ClaimRow> {
    submissionFromInput(input, { requireRef: true }); // check before writing anything
    const [draft] = await this.draftsFor(month, now, platform);
    if (!draft) throw new SlaInputError(`${platform || 'That platform'} isn't being watched.`);
    let target = (await this.claimsOf(draft.month, draft.platform)).find((c) => c.status === 'draft') ?? null;
    if (!target) {
      if (!draft.countedIncidents || !draft.downtimeSeconds) {
        throw new SlaInputError(draft.submissions.length ? `Every counted ${platform} period (and minute) in ${draft.monthLabel} is already in a submitted claim.` : `${platform} has no counted downtime in ${draft.monthLabel}.`);
      }
      target = await this.saveDraft(draft, { force: true });
      if (!target) throw new SlaInputError('This claim is being sent already.');
    }
    return this.markSent(target.id, by, input, { requireRef: true, periodKeys: draft.periodKeys });
  }

  /** Change a submitted claim's case number, date, note or outcome (credited with an amount / denied). */
  async updateSubmission(id: number, input: SubmissionInput, by: string): Promise<ClaimRow> {
    const c = await this.claim(id);
    if (!c) throw new SlaInputError('No such claim.');
    if (c.status !== 'sent') throw new SlaInputError(`This claim is ${c.status}; only a submitted claim has a case number to change.`);
    const given = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
    const s = submissionFromInput({ ref: c.sentRef, submittedOn: c.submittedOn ?? c.sentAt?.slice(0, 10), note: c.note, outcome: c.outcome, creditAmount: c.creditAmount, ...given }, { requireRef: !c.sentFrom });
    const r = await this.db.query(
      `UPDATE sla_claim SET sent_ref = $3, submitted_on = $4, note = $5, outcome = $6::text, credit_amount = $7,
         outcome_at = CASE WHEN outcome IS NOT DISTINCT FROM $6::text THEN outcome_at WHEN $6::text IS NULL THEN NULL ELSE now() END,
         outcome_by = CASE WHEN outcome IS NOT DISTINCT FROM $6::text THEN outcome_by WHEN $6::text IS NULL THEN NULL ELSE $8 END,
         updated_by = $8, updated_at = now()
       WHERE tenant = $1 AND id = $2 AND status = 'sent' RETURNING *`,
      [this.tenant, id, s.ref, s.submittedOn, s.note, s.outcome, s.creditAmount, by],
    );
    if (!r.rows[0]) throw new SlaInputError('This claim changed meanwhile — reload the page.');
    return toClaim(r.rows[0]);
  }

  /**
   * Undo a submission marked by mistake: the claim goes back to a draft and its periods are claimable again. Another
   * draft for the same platform and month (a further claim built meanwhile) is dismissed, so one draft remains.
   * A claim emailed from PSArelay's mailbox really went out and can't be undone.
   */
  async unsubmit(id: number, by: string): Promise<ClaimRow> {
    const c = await this.claim(id);
    if (!c) throw new SlaInputError('No such claim.');
    if (c.status !== 'sent') throw new SlaInputError(`This claim is ${c.status}, not submitted.`);
    if (c.sentFrom) throw new SlaInputError(`This claim was emailed from ${c.sentFrom} by PSArelay — it really went out, so it can't be undone.`);
    const r = await this.db.query(
      `UPDATE sla_claim SET status = 'draft', sent_at = NULL, sent_by = NULL, sent_ref = NULL, submitted_on = NULL, note = NULL, outcome = NULL,
         credit_amount = NULL, outcome_at = NULL, outcome_by = NULL, updated_by = $3, updated_at = now()
       WHERE tenant = $1 AND id = $2 AND status = 'sent' AND sent_from IS NULL RETURNING *`,
      [this.tenant, id, by],
    );
    if (!r.rows[0]) throw new SlaInputError('This claim changed meanwhile — reload the page.');
    await this.db.query(
      `UPDATE sla_claim SET status = 'dismissed', dismissed_by = $5, updated_at = now() WHERE tenant = $1 AND month = $2 AND platform = $3 AND id <> $4 AND status = 'draft'`,
      [this.tenant, c.month, c.platform, id, by],
    );
    return toClaim(r.rows[0]);
  }

  /**
   * Email the draft from the configured Microsoft 365 mailbox, then mark it sent. The row is claimed first
   * (status 'sending' via the WHERE) so two clicks can't send it twice; a failed send goes back to draft.
   */
  async send(id: number, by: string, sendMail: typeof sendGraphMail = sendGraphMail): Promise<ClaimRow> {
    const c = await this.claim(id);
    if (!c) throw new SlaInputError('No such claim.');
    if (c.status !== 'draft') throw new SlaInputError(`This claim is already ${c.status}.`);
    if (!c.to.length) throw new SlaInputError('The claim has no recipient — add the address under Claim settings, then Build claim draft again.');
    const mail = await this.mailConfig();
    const lock = await this.db.query(`UPDATE sla_claim SET status = 'sending', updated_at = now() WHERE tenant = $1 AND id = $2 AND status = 'draft'`, [this.tenant, id]);
    if (!lock.rowCount) throw new SlaInputError('This claim is being sent already.');
    try {
      await sendMail(mail, { to: c.to, cc: c.cc, subject: c.subject, text: c.bodyText });
    } catch (e) {
      await this.db.query(`UPDATE sla_claim SET status = 'draft', updated_at = now() WHERE tenant = $1 AND id = $2 AND status = 'sending'`, [this.tenant, id]);
      throw e;
    }
    const r = await this.db.query(
      `UPDATE sla_claim SET status = 'sent', sent_at = now(), sent_by = $3, sent_from = $4, updated_at = now() WHERE tenant = $1 AND id = $2 RETURNING *`,
      [this.tenant, id, by, mail.sender],
    );
    return toClaim(r.rows[0]);
  }
}

// ── runtime: the outage recorder (every 20 s), the status page poll and the monthly draft (on the 1st) ──

/** One recorder step. Returns the open row id (null when no outage is open). */
export async function recordOutageTick(db: Queryable, tenant: string, openId: number | null, now = Date.now(), status = outageStatus(tenant, now)): Promise<number | null> {
  if (status) {
    const r = await db.query<{ id: string }>(
      `INSERT INTO autotask_outage (tenant, started_at, last_seen_at, failures, endpoints, http_statuses, network_errors, last_error)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (tenant, started_at) DO UPDATE SET last_seen_at = EXCLUDED.last_seen_at,
         failures = GREATEST(autotask_outage.failures, EXCLUDED.failures),
         endpoints = ARRAY(SELECT DISTINCT unnest(autotask_outage.endpoints || EXCLUDED.endpoints)),
         http_statuses = ARRAY(SELECT DISTINCT unnest(autotask_outage.http_statuses || EXCLUDED.http_statuses) ORDER BY 1),
         network_errors = GREATEST(autotask_outage.network_errors, EXCLUDED.network_errors),
         last_error = COALESCE(NULLIF(EXCLUDED.last_error, ''), autotask_outage.last_error)
       RETURNING id`,
      [tenant, status.since, new Date(now).toISOString(), status.failures, status.endpoints, status.httpStatuses, status.networkErrors, status.lastError],
    );
    return Number(r.rows[0]!.id);
  }
  if (openId != null) {
    await db.query(`UPDATE autotask_outage SET ended_at = $2, confirmed_back = true, ended_reason = 'back' WHERE id = $1 AND ended_at IS NULL`, [openId, new Date(now).toISOString()]);
  }
  return null;
}

const UPSERT_INCIDENT = `INSERT INTO kaseya_incident (id, name, impact, status, started_at, resolved_at, shortlink, components, open, last_seen_open_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10)
  ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, impact = EXCLUDED.impact, status = EXCLUDED.status, started_at = EXCLUDED.started_at,
    resolved_at = EXCLUDED.resolved_at, shortlink = COALESCE(EXCLUDED.shortlink, kaseya_incident.shortlink),
    components = CASE WHEN jsonb_array_length(EXCLUDED.components) > 0 THEN EXCLUDED.components ELSE kaseya_incident.components END,
    open = EXCLUDED.open, last_seen_open_at = COALESCE(EXCLUDED.last_seen_open_at, kaseya_incident.last_seen_open_at), updated_at = now()`;

/** What changed for one incident when a feed was stored. */
export interface IncidentChange { kind: 'opened' | 'worse' | 'resolved'; incident: StatusIncident }
const IMPACT_RANK: Record<string, number> = { none: 0, minor: 1, major: 2, critical: 3 };

/**
 * Store a status-page feed. 'unresolved' is the complete list of open incidents: anything stored as open and not
 * in it is closed (its end then comes from the 'recent' feed, or last_seen_open_at). 'recent' fills in resolutions.
 * Returns what changed: an unresolved incident seen for the first time ('opened'), an open one whose impact rose
 * ('worse'), and one stored unresolved that now has a resolution ('resolved'). Old incidents already resolved when
 * first seen change nothing (no alert flood on the first read).
 */
export async function storeIncidents(db: Queryable, which: 'recent' | 'unresolved', list: StatusIncident[], now = Date.now()): Promise<IncidentChange[]> {
  const at = new Date(now).toISOString();
  const before = new Map<string, { resolved: boolean; impact: string }>();
  if (list.length) {
    const r = await db.query<{ id: string; resolved_at: unknown; impact: string }>(`SELECT id, resolved_at, impact FROM kaseya_incident WHERE id = ANY($1::text[])`, [list.map((i) => i.id)]);
    for (const x of r.rows) if (x && typeof x.id === 'string') before.set(x.id, { resolved: !!x.resolved_at, impact: x.impact });
  }
  const changes: IncidentChange[] = [];
  for (const i of list) {
    const open = !i.resolvedAt && which === 'unresolved';
    await db.query(UPSERT_INCIDENT, [i.id, i.name, i.impact, i.status, i.startedAt, i.resolvedAt, i.shortlink, JSON.stringify(i.components), open, open ? at : null]);
    const was = before.get(i.id);
    if (!was && !i.resolvedAt) changes.push({ kind: 'opened', incident: i });
    else if (was && !was.resolved && i.resolvedAt) changes.push({ kind: 'resolved', incident: i });
    else if (was && !was.resolved && !i.resolvedAt && (IMPACT_RANK[i.impact] ?? 0) > (IMPACT_RANK[was.impact] ?? 0)) changes.push({ kind: 'worse', incident: i });
  }
  if (which === 'unresolved') {
    await db.query(`UPDATE kaseya_incident SET open = false, updated_at = now() WHERE open AND NOT (id = ANY($1::text[]))`, [list.map((i) => i.id)]);
  }
  return changes;
}

/** Fetch and store one status-page feed. */
export async function pollStatusPage(db: Queryable, which: 'recent' | 'unresolved', base = statusPageUrl(), now = Date.now()): Promise<{ count: number; changes: IncidentChange[] }> {
  const list = await fetchIncidents(which, base);
  return { count: list.length, changes: await storeIncidents(db, which, list, now) };
}

const IMPACT_WORDS: Record<string, string> = { critical: 'Critical', major: 'Major outage', minor: 'Minor / degraded', none: 'Advisory' };

const incidentData = (i: StatusIncident, platforms: string[], components: string[]) => ({
  incidentId: i.id, name: i.name, impact: i.impact, status: i.status, platforms, components, startedAt: i.startedAt, resolvedAt: i.resolvedAt, link: i.shortlink,
});

/** Alert on changes to incidents that touch the platforms / components this tenant watches. Returns how many were sent. */
export function notifyIncidentChanges(changes: IncidentChange[], settings: SlaSettings): number {
  let sent = 0;
  for (const { kind, incident: i } of changes) {
    const hit = matchIncident(i, settings.monitor);
    if (!hit.size) continue;
    const platforms = [...hit.keys()];
    const comps = [...new Set([...hit.values()].flat())];
    const fields: Record<string, string> = { platform: platforms.join(', '), components: comps.slice(0, 8).join(', '), impact: IMPACT_WORDS[i.impact] ?? i.impact, started: i.startedAt.replace('T', ' ').slice(0, 16) + ' UTC' };
    if (i.shortlink) fields.link = i.shortlink;
    if (kind === 'resolved') {
      notify({
        type: 'sla.incident_resolved', severity: 'info', title: `Resolved — ${platforms.join(', ')}: ${i.name}`.slice(0, 240),
        detail: `Kaseya marked this incident resolved${i.resolvedAt ? ` at ${i.resolvedAt.replace('T', ' ').slice(0, 16)} UTC` : ''}. It is logged for the month's SLA claim.`,
        fields: { ...fields, ...(i.resolvedAt ? { resolved: i.resolvedAt.replace('T', ' ').slice(0, 16) + ' UTC' } : {}) },
        dedupeKey: `sla.incident_resolved:${i.id}`, clears: ['sla.incident'], pairKey: i.id, data: incidentData(i, platforms, comps),
      });
    } else {
      notify({
        type: 'sla.incident', severity: i.impact === 'major' || i.impact === 'critical' ? 'warning' : 'info',
        title: `${kind === 'worse' ? 'Now ' + (IMPACT_WORDS[i.impact] ?? i.impact) : 'Kaseya incident'} — ${platforms.join(', ')}: ${i.name}`.slice(0, 240),
        detail: `Kaseya posted this on its status page for ${comps.slice(0, 5).join(', ')}, which you watch. It is logged for the month's SLA claim; a message follows when it is resolved. ${SUPPORT_CASE_STEP}`,
        fields: { ...fields, 'to do': SUPPORT_CASE_TODO }, dedupeKey: `sla.incident:${i.id}:${i.impact}`, pairKey: i.id, data: { ...incidentData(i, platforms, comps), change: kind },
      });
    }
    sent++;
  }
  return sent;
}

/** Hour (UTC) on the 1st when last month's claims are drafted. */
export const SLA_DRAFT_HOUR_UTC = 6;

/** Draft last month's claims when due (the 1st, from SLA_DRAFT_HOUR_UTC): each watched platform without one yet. */
export async function monthlyDraftTick(store: SlaStore, now = Date.now()): Promise<ClaimRow[]> {
  const d = new Date(now);
  if (d.getUTCDate() !== 1 || d.getUTCHours() < SLA_DRAFT_HOUR_UTC) return [];
  const settings = await store.load();
  if (!settings.enabled) return [];
  const month = previousMonth(d);
  const monthIso = month.toISOString().slice(0, 10);
  // A platform with a draft (or a dismissed one) for the month is left alone; one whose claims are all submitted gets a
  // further draft when the periods not yet claimed reach the threshold on their own.
  const existing = new Set((await store.claims(200)).filter((c) => c.month === monthIso && c.status !== 'sent').map((c) => c.platform));
  const made: Array<{ row: ClaimRow; draft: ClaimDraft }> = [];
  for (const draft of await store.draftsFor(month, now)) {
    if (existing.has(draft.platform)) continue;
    const row = await store.saveDraft(draft);
    if (row) made.push({ row, draft });
  }
  if (made.length) {
    const label = made[0]!.draft.monthLabel;
    notify({
      type: 'sla.claim_ready', severity: 'info', title: `SLA credit claim${made.length > 1 ? 's' : ''} ready — ${label}`,
      detail: `${made.map(({ draft: x }) => `${x.platform}: ${Math.round(x.downtimeSeconds / 60)} min down (${x.uptimePct.toFixed(3)}% up)`).join('; ')}. Review and submit ${made.length > 1 ? 'them' : 'it'} on the console's SLA credits page.`,
      fields: Object.fromEntries(made.map(({ draft: x }) => [x.platform, `${Math.round(x.downtimeSeconds / 60)} min`])), dedupeKey: `sla.claim_ready:${monthIso}`,
      data: { month: monthIso, claims: made.map(({ row, draft: x }) => ({ id: row.id, platform: x.platform, downtimeSeconds: x.downtimeSeconds, uptimePct: x.uptimePct, periods: x.countedIncidents })) },
    });
  }
  return made.map((m) => m.row);
}

/** The month the 1st-of-month review was last sent for ('YYYY-MM-01'), kept with the settings so a restart doesn't resend it. */
export async function reviewSentFor(db: Queryable): Promise<string | null> {
  const r = await db.query<{ value: any }>('SELECT value FROM admin_setting WHERE key = $1', [SLA_SETTING_KEY]);
  return r.rows[0]?.value?.review?.month ?? null;
}
async function markReviewSent(db: Queryable, month: string): Promise<void> {
  await db.query(
    `INSERT INTO admin_setting (key, value, updated_by) VALUES ($1, jsonb_build_object('review', jsonb_build_object('month', $2::text)), 'system')
     ON CONFLICT (key) DO UPDATE SET value = jsonb_set(admin_setting.value, '{review}', jsonb_build_object('month', $2::text), true)`,
    [SLA_SETTING_KEY, month],
  );
}

/**
 * The 1st-of-month review (notification `sla.monthly_review`), sent once per month from SLA_DRAFT_HOUR_UTC whenever
 * anything is watched — even a clean month, so the review is never skipped by silence. Per platform: downtime, counted
 * periods, uptime, whether it qualifies and its claim's state; plus earlier claims still waiting to be submitted.
 * Runs after the monthly draft, so drafts made this morning are in it.
 */
export async function monthlyReviewTick(db: Queryable, store: SlaStore, now = Date.now()): Promise<boolean> {
  const d = new Date(now);
  if (d.getUTCDate() !== 1 || d.getUTCHours() < SLA_DRAFT_HOUR_UTC) return false;
  const month = previousMonth(d);
  const monthIso = month.toISOString().slice(0, 10);
  if ((await reviewSentFor(db)) === monthIso) return false;
  const drafts = await store.draftsFor(month, now);
  if (!drafts.length) return false; // nothing watched
  const claims = await store.claims(200);
  const claimOf = (p: string) => claims.filter((c) => c.month === monthIso && c.platform === p).sort((a, b) => (b.part ?? 1) - (a.part ?? 1))[0] ?? null;
  const waiting = claims.filter((c) => c.status === 'draft' && c.month !== monthIso);
  const label = drafts[0]!.monthLabel;
  const rows = drafts.map((x) => {
    const c = claimOf(x.platform);
    return {
      platform: x.platform, downtimeSeconds: x.downtimeSeconds, countedPeriods: x.countedIncidents, periods: x.incidents.length,
      uptimePct: x.uptimePct, qualifies: x.qualifies, claim: c ? { id: c.id, status: c.status } : null,
    };
  });
  const line = (x: (typeof rows)[number]) => `${x.platform}: ${x.downtimeSeconds ? `${Math.round(x.downtimeSeconds / 60)} min down` : 'no counted downtime'} (${x.uptimePct.toFixed(3)}% up)${x.claim ? ` — claim ${x.claim.status}` : x.qualifies ? ' — qualifies, no claim yet' : ''}`;
  const toSubmit = rows.filter((x) => x.claim?.status === 'draft').length + waiting.length;
  notify({
    type: 'sla.monthly_review', severity: 'info',
    title: `SLA review — ${label}: ${rows.filter((x) => x.downtimeSeconds > 0).length} of ${rows.length} platform(s) had counted downtime`,
    detail: `${rows.map(line).join('; ')}.${toSubmit ? ` ${toSubmit} claim(s) waiting to be submitted on the console's SLA credits page.` : ''}${rows.some((x) => x.periods > x.countedPeriods) ? ' Some periods are not counted — check them (Count / Don\'t count) before submitting.' : ''}`,
    fields: {
      ...Object.fromEntries(rows.slice(0, 15).map((x) => [x.platform, `${Math.round(x.downtimeSeconds / 60)} min · ${x.uptimePct.toFixed(3)}%${x.claim ? ` · ${x.claim.status}` : ''}`])),
      ...(waiting.length ? { 'older drafts': waiting.map((c) => `${c.platform} ${c.month.slice(0, 7)}`).join(', ') } : {}),
    },
    data: { month: monthIso, platforms: rows, olderDrafts: waiting.map((c) => ({ id: c.id, platform: c.platform, month: c.month })) },
    dedupeKey: `sla.monthly_review:${monthIso}`,
  });
  await markReviewSent(db, monthIso);
  return true;
}

/** The claims the "no case number" alert was sent for (kept with the settings, so a restart doesn't resend it). */
async function noCaseAlerted(db: Queryable): Promise<number[]> {
  const r = await db.query<{ value: any }>('SELECT value FROM admin_setting WHERE key = $1', [SLA_SETTING_KEY]);
  const v = r.rows[0]?.value?.noCaseAlerted;
  return Array.isArray(v) ? v.map(Number).filter(Number.isFinite) : [];
}
async function setNoCaseAlerted(db: Queryable, ids: number[]): Promise<void> {
  await db.query(
    `INSERT INTO admin_setting (key, value, updated_by) VALUES ($1, jsonb_build_object('noCaseAlerted', $2::jsonb), 'system')
     ON CONFLICT (key) DO UPDATE SET value = jsonb_set(admin_setting.value, '{noCaseAlerted}', $2::jsonb, true)`,
    [SLA_SETTING_KEY, JSON.stringify(ids)],
  );
}

/**
 * A claim sent by email that has had no case number for NO_CASE_WAIT_DAYS: Kaseya most likely made no ticket from the
 * email. Alert once per claim (`sla.claim_no_case`) to open it in Kaseya's portal and record that case number. Claims
 * that got a case number or an answer drop off the list.
 */
export async function noCaseTick(db: Queryable, store: SlaStore, now = Date.now()): Promise<ClaimRow[]> {
  const overdue = (await store.claims(200)).filter((c) => c.status === 'sent'
    && caseWait({ ref: c.sentRef, outcome: c.outcome, sentAt: c.sentAt, submittedOn: c.submittedOn }, now)?.overdue);
  const alerted = new Set(await noCaseAlerted(db));
  const due = overdue.filter((c) => !alerted.has(c.id));
  const keep = overdue.map((c) => c.id);
  if (!due.length) {
    if (keep.length !== alerted.size) await setNoCaseAlerted(db, keep);
    return [];
  }
  const s = await store.load();
  for (const c of due) {
    const label = monthLabel(new Date(`${c.month}T00:00:00.000Z`));
    const day = c.submittedOn ?? c.sentAt?.slice(0, 10) ?? '';
    const w = caseWait({ ref: c.sentRef, outcome: c.outcome, sentAt: c.sentAt, submittedOn: c.submittedOn }, now)!;
    notify({
      type: 'sla.claim_no_case', severity: 'warning', title: `No case number for the ${c.platform} SLA claim — ${label}`,
      detail: `The claim was ${c.sentFrom ? `emailed from ${c.sentFrom}` : 'sent by email'}${c.to.length ? ` to ${c.to.join(', ')}` : ''} on ${day}, and no case number has been recorded in ${w.days} days: Kaseya most likely made no ticket from it. Check the mailbox for Kaseya's reply first. If there is none, open the claim in Kaseya's portal (Open in portal on the console's SLA credits page gives the text with the routing steps${s.portalUrl ? `; portal: ${s.portalUrl}` : ''}), then record the portal's case number under Add case number.`,
      fields: { platform: c.platform, month: label, sent: day, 'to do': "Open it in Kaseya's portal; record the case number" },
      dedupeKey: `sla.claim_no_case:${c.id}`,
      data: { id: c.id, platform: c.platform, month: c.month, sentOn: day, days: w.days, waitDays: NO_CASE_WAIT_DAYS, to: c.to, portalUrl: s.portalUrl || null },
    });
  }
  await setNoCaseAlerted(db, keep);
  return due;
}

/** How often the status page is read: open incidents, and the recent list (for resolutions). */
export const STATUS_POLL_MS = { unresolved: 2 * 60_000, recent: 30 * 60_000 };

/** Start the recorder, the status page poll and the monthly draft (http transport with Postgres). Returns a stop function. */
export function startSlaRuntime(o: {
  tenant: string; getPool: () => Queryable | null; logger: { warn(m: string): void; info(m: string): void }; intervalMs?: number;
  /** The signed-in Autotask API check (AutotaskService.healthProbe). */
  probeAutotask?: () => Promise<ProbeResult>;
}): () => void {
  const tenant = o.tenant.toLowerCase();
  let openId: number | null = null;
  let started = false;
  let lastDraftCheck = 0;
  const lastPoll = { unresolved: 0, recent: 0 };
  let lastPollError = '';
  let busy = false;
  const tick = async () => {
    if (busy) return;
    const db = o.getPool();
    if (!db) return;
    busy = true;
    try {
      if (!started) {
        // A restart cut any open outage's watch short: it ended no later than it was last seen.
        await db.query(`UPDATE autotask_outage SET ended_at = last_seen_at, ended_reason = 'restart' WHERE tenant = $1 AND ended_at IS NULL`, [tenant]);
        await db.query(`UPDATE api_check_outage SET ended_at = last_seen_at, ended_reason = 'restart' WHERE tenant = $1 AND ended_at IS NULL`, [tenant]).catch(() => undefined);
        started = true;
      }
      openId = await recordOutageTick(db, tenant, openId);
      const store = new SlaStore(db, tenant);
      const loaded = await store.load();
      const m = loaded.monitor;
      // The usage log (migration 0028): the latest usage reading, at most one a minute; no Autotask call.
      try {
        const row = await saveUsageSample(db, tenant);
        if (row) usageAlert(row, loaded.usageAlertPct, tenant);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (!/api_usage_sample/.test(msg)) o.logger.warn(`API usage log: ${msg}`);
      }
      if (m.platforms.length + m.components.length > 0) {
        for (const which of ['recent', 'unresolved'] as const) {
          if (Date.now() - lastPoll[which] < STATUS_POLL_MS[which]) continue;
          lastPoll[which] = Date.now();
          try { notifyIncidentChanges((await pollStatusPage(db, which)).changes, await store.load()); lastPollError = ''; } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            if (msg !== lastPollError) o.logger.warn(`SLA credits: status page: ${msg}`);
            lastPollError = msg;
          }
        }
      }
      if (Date.now() - lastDraftCheck > 10 * 60_000) {
        lastDraftCheck = Date.now();
        await monthlyDraftTick(store);
        await monthlyReviewTick(db, store);
        await noCaseTick(db, store);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!/autotask_outage|kaseya_incident|sla_claim|column "(part|period_keys)"/.test(msg)) o.logger.warn(`SLA credits: ${msg}`);
    } finally { busy = false; }
  };
  // API checks: their own 5 s loop (each check runs every minute, every 15 s while failing).
  const checkStates = new Map<string, CheckState>();
  let checksSeen = '';
  let checking = false;
  const checkTick = async () => {
    if (checking || !started) return;
    const db = o.getPool();
    if (!db) return;
    checking = true;
    try {
      const s = await new SlaStore(db, tenant).load();
      // Saving the settings restarts a check that stopped (e.g. after the Autotask login was rejected).
      const seen = JSON.stringify(s.apiChecks);
      if (seen !== checksSeen) { for (const [id, st] of checkStates) checkStates.set(id, { ...st, stopped: null, nextAt: 0 }); checksSeen = seen; }
      await runJob('API health check', () => runDueChecks(db, tenant, s.apiChecks, checkStates, o.probeAutotask ?? null));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!/api_check_outage|admin_setting/.test(msg)) o.logger.warn(`SLA credits: API check: ${msg}`);
    } finally { checking = false; }
  };
  void tick();
  const t = setInterval(() => { void tick(); }, o.intervalMs ?? 20_000);
  t.unref?.();
  const t2 = setInterval(() => { void checkTick(); }, 5_000);
  t2.unref?.();
  o.logger.info('SLA credits: logging Autotask outages and the ticked Kaseya platforms; last month\'s claims are drafted on the 1st');
  return () => { clearInterval(t); clearInterval(t2); };
}
