// SLA credits: the downtime logs (Kaseya's status page incidents, PSArelay's own API checks and Autotask measurement),
// the monthly claim drafts per platform, the settings and the optional Microsoft 365 mailbox — all in Postgres
// (migration 0027 + admin_setting 'sla.config'). A claim is submitted either by copying it into Kaseya's portal (then
// "Mark as sent", with the portal's case number) or, when the admin chose email, sent from the Microsoft 365 mailbox.

import type { Queryable } from '../admin/store.js';
import { decryptSecret, encryptSecret, secretKeyStatus } from '../security/secrets.js';
import { outageStatus } from '../services/upstream-guard.js';
import { notify } from '../services/notifier.js';
import {
  AUTOTASK_PLATFORM, buildClaim, matchIncident, periodsFromApiChecks, type ApiCheckOutageRow, DEFAULT_MONITOR, DEFAULT_SLA_SETTINGS, monthStart, nextMonth, periodsFromIncidents, periodsFromOutages, previousMonth,
  validEmail, watchedPlatforms, type ClaimDraft, type ClaimPeriod, type IncidentRow, type OutageRow, type SlaSettings,
} from './claim.js';
import { DEFAULT_API_CHECKS, runDueChecks, type CheckState, type ProbeResult } from './api-checks.js';
import { saveUsageSample, usageAlert, usageDuring, usageEvidence } from './api-usage.js';
import { sendGraphMail, validGuid, type GraphMailConfig } from './graph-mail.js';
import { fetchIncidents, statusPageUrl, type StatusIncident } from './status-page.js';

export const SLA_SETTING_KEY = 'sla.config';

export interface StoredMail { tenantId: string; clientId: string; secretEnc: string | null; sender: string }
export interface MailView { tenantId: string; clientId: string; sender: string; hasSecret: boolean }

export interface ClaimRow {
  id: number; month: string; platform: string; status: 'draft' | 'sending' | 'sent' | 'dismissed'; downtimeSeconds: number; incidents: number; uptimePct: number;
  to: string[]; cc: string[]; subject: string; bodyText: string; createdAt: string; updatedAt: string;
  sentAt: string | null; sentBy: string | null; sentFrom: string | null; sentRef: string | null; dismissedBy: string | null;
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
  id: Number(r.id), month: iso(r.month)!.slice(0, 10), platform: r.platform, status: r.status, downtimeSeconds: Number(r.downtime_seconds), incidents: Number(r.incidents),
  uptimePct: Number(r.uptime_pct), to: r.to_addresses ?? [], cc: r.cc_addresses ?? [], subject: r.subject, bodyText: r.body_text,
  createdAt: iso(r.created_at)!, updatedAt: iso(r.updated_at)!, sentAt: iso(r.sent_at), sentBy: r.sent_by ?? null, sentFrom: r.sent_from ?? null,
  sentRef: r.sent_ref ?? null, dismissedBy: r.dismissed_by ?? null,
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
    return { ...DEFAULT_SLA_SETTINGS, ...v, monitor: { ...DEFAULT_MONITOR, ...(v.monitor ?? {}) }, apiChecks: { ...DEFAULT_API_CHECKS, ...(v.apiChecks ?? {}) }, overrides: v.overrides ?? {} };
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
    return Promise.all(platforms.map(async (p) => buildClaim(p, await this.withUsage(p, [
      ...(p === AUTOTASK_PLATFORM && settings.monitor.measuredAutotask ? periodsFromOutages(outages, settings, now) : []),
      ...periodsFromIncidents(incidents, p, settings, now),
      ...periodsFromApiChecks(checkRows, p, settings, now),
    ]), from, settings, now)));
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
   * Save (or refresh) a platform's draft for the month. A sent claim is never touched; a dismissed one only when
   * `force`. Returns null when nothing qualifies and `force` is off, or the claim is kept as it is.
   */
  async saveDraft(d: ClaimDraft, opts: { force?: boolean } = {}): Promise<ClaimRow | null> {
    if (!d.qualifies && !opts.force) return null;
    const settings = await this.load();
    const r = await this.db.query(
      `INSERT INTO sla_claim (tenant, month, platform, status, downtime_seconds, incidents, uptime_pct, to_addresses, cc_addresses, subject, body_text)
       VALUES ($1, $2, $3, 'draft', $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (tenant, month, platform) DO UPDATE SET status = 'draft', downtime_seconds = EXCLUDED.downtime_seconds, incidents = EXCLUDED.incidents,
         uptime_pct = EXCLUDED.uptime_pct, to_addresses = EXCLUDED.to_addresses, cc_addresses = EXCLUDED.cc_addresses,
         subject = EXCLUDED.subject, body_text = EXCLUDED.body_text, updated_at = now(), dismissed_by = NULL
       WHERE sla_claim.status = 'draft' OR (sla_claim.status = 'dismissed' AND $11)
       RETURNING *`,
      [this.tenant, d.month, d.platform, d.downtimeSeconds, d.countedIncidents, d.uptimePct, settings.to, settings.cc, d.subject, d.bodyText, !!opts.force],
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

  async dismiss(id: number, by: string): Promise<void> {
    const r = await this.db.query(`UPDATE sla_claim SET status = 'dismissed', dismissed_by = $3, updated_at = now() WHERE tenant = $1 AND id = $2 AND status = 'draft'`, [this.tenant, id, by]);
    if (!r.rowCount) throw new SlaInputError('Only a draft can be dismissed.');
  }

  /** Submitted outside PSArelay (Kaseya's portal, or the admin's own email): record it, with the portal's case number if given. */
  async markSent(id: number, by: string, ref?: string | null): Promise<ClaimRow> {
    const r = await this.db.query(
      `UPDATE sla_claim SET status = 'sent', sent_at = now(), sent_by = $3, sent_ref = $4, updated_at = now() WHERE tenant = $1 AND id = $2 AND status = 'draft' RETURNING *`,
      [this.tenant, id, by, ref ? String(ref).trim().slice(0, 120) || null : null],
    );
    if (!r.rows[0]) throw new SlaInputError('Only a draft can be marked sent.');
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
        detail: `Kaseya posted this on its status page for ${comps.slice(0, 5).join(', ')}, which you watch. It is logged for the month's SLA claim; a message follows when it is resolved.`,
        fields, dedupeKey: `sla.incident:${i.id}:${i.impact}`, pairKey: i.id, data: { ...incidentData(i, platforms, comps), change: kind },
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
  const existing = new Set((await store.claims(200)).filter((c) => c.month === monthIso).map((c) => c.platform));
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
  const claimOf = (p: string) => claims.find((c) => c.month === monthIso && c.platform === p) ?? null;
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
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!/autotask_outage|kaseya_incident|sla_claim/.test(msg)) o.logger.warn(`SLA credits: ${msg}`);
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
      await runDueChecks(db, tenant, s.apiChecks, checkStates, o.probeAutotask ?? null);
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
