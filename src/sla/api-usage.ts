// The Autotask database's API usage over time (migration 0028), split into PSArelay's own calls and every other
// integration's. Autotask's limit is 10,000 requests an hour per DATABASE, shared by all integrations, and its API
// only reports the total (ThresholdInformation). PSArelay counts its own calls, so others = total − PSArelay.
//
// No Autotask calls of its own: rows come from usage reads PSArelay already makes (the mirror sync, the bulk worker,
// the console, and the SLA Autotask check when nothing else read Autotask in the last minute). Used for:
//   - evidence on SLA claims: the database's usage while Autotask was down (it wasn't throttling);
//   - a spike alert (`api.others_spike`) when other integrations take a large share of the limit;
//   - a report and a draft notice asking an integration vendor to spread its load.
// Which integration made the calls is only in Autotask's own "API Activity By Hour" report (Admin → Extensions &
// Integrations); the API doesn't say.

import type { Queryable } from '../admin/store.js';
import { latestUsageSample } from '../services/call-log.js';
import { notify } from '../services/notifier.js';
import { DEFAULT_SCHEDULE, inBusinessHours, type BusinessSchedule } from '../bulk/schedule.js';

export const USAGE_ALERT_DEFAULT_PCT = 60;
const MIN_GAP_MS = 55_000;
const KEEP_DAYS = 400;

export interface UsageRow { at: number; tenantUsed: number; limit: number | null; windowMinutes: number | null; psarelay: number; others: number; partial: boolean }

export function rowFromSample(s: NonNullable<ReturnType<typeof latestUsageSample>>): UsageRow {
  return {
    at: s.at, tenantUsed: s.tenantUsed, limit: s.limit, windowMinutes: s.windowMinutes, psarelay: s.mcp, others: Math.max(0, s.tenantUsed - s.mcp),
    partial: s.mcpSince != null && s.at - s.mcpSince < (s.windowMinutes ?? 60) * 60_000,
  };
}

const lastSaved = new Map<string, number>();
let lastPrune = 0;

/** Save the latest usage reading (at most one a minute). Returns the row saved, or null. */
export async function saveUsageSample(db: Queryable, tenant: string, sample = latestUsageSample(), now = Date.now()): Promise<UsageRow | null> {
  if (!sample || sample.at - (lastSaved.get(tenant) ?? 0) < MIN_GAP_MS) return null;
  const row = rowFromSample(sample);
  await db.query(
    `INSERT INTO api_usage_sample (tenant, at, tenant_used, request_limit, window_minutes, psarelay, others, psarelay_partial)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING`,
    [tenant, new Date(row.at).toISOString(), row.tenantUsed, row.limit, row.windowMinutes, row.psarelay, row.others, row.partial],
  );
  lastSaved.set(tenant, sample.at);
  if (now - lastPrune > 86_400_000) {
    lastPrune = now;
    await db.query(`DELETE FROM api_usage_sample WHERE at < now() - make_interval(days => $1::int)`, [KEEP_DAYS]);
  }
  return row;
}

const pctOf = (n: number, limit: number | null) => (limit ? Math.round((n / limit) * 1000) / 10 : null);
const fmt = (n: number) => n.toLocaleString('en-US');

// ── spike alert ────────────────────────────────────────────────────────────
interface SpikeState { above: number; since: number | null; peak: number; alerted: boolean }
const spikes = new Map<string, SpikeState>();
export const _clearUsageState = (): void => { spikes.clear(); lastSaved.clear(); lastPrune = 0; };

/**
 * Alert when other integrations use `pct`% of the limit or more on two readings in a row; the all-clear once they
 * drop 10 points below it. Skipped while PSArelay's own count is incomplete (after a restart `others` reads high).
 */
export function usageAlert(row: UsageRow, pct: number, tenant = '', schedule: BusinessSchedule = DEFAULT_SCHEDULE): void {
  if (!pct || !row.limit || row.partial) return;
  const st = spikes.get(tenant) ?? { above: 0, since: null, peak: 0, alerted: false };
  const share = pctOf(row.others, row.limit)!;
  const when = new Date(row.at);
  const hours = inBusinessHours(when, schedule) ? 'during business hours' : 'outside business hours';
  if (share >= pct) {
    st.above++;
    st.since ??= row.at;
    st.peak = Math.max(st.peak, row.others);
    if (st.above >= 2 && !st.alerted) {
      st.alerted = true;
      notify({
        type: 'api.others_spike', severity: 'warning',
        title: `Other integrations are using ${share}% of the Autotask API limit`,
        detail: `${fmt(row.others)} of the database's ${fmt(row.limit)} calls an hour came from integrations other than PSArelay (PSArelay: ${fmt(row.psarelay)}), ${hours}. They share the limit with PSArelay; Autotask slows every integration down past 50% and refuses calls at the limit. Autotask's API Activity By Hour report (Admin → Extensions & Integrations) shows which integration it is.`,
        fields: { 'other integrations': `${fmt(row.others)} (${share}%)`, PSArelay: fmt(row.psarelay), total: `${fmt(row.tenantUsed)} of ${fmt(row.limit)}`, when: hours },
        data: { at: when.toISOString(), others: row.others, psarelay: row.psarelay, total: row.tenantUsed, limit: row.limit, othersPct: share, businessHours: hours === 'during business hours' },
        dedupeKey: `api.others_spike:${tenant}:${st.since}`, pairKey: `${tenant}:${st.since}`,
      });
    }
  } else if (share < pct - 10) {
    if (st.alerted && st.since != null) {
      notify({
        type: 'api.others_back', severity: 'info',
        title: `Other integrations' Autotask API use is back to ${share}%`,
        detail: `Peak ${fmt(st.peak)} calls an hour (${pctOf(st.peak, row.limit)}%), from ${new Date(st.since).toISOString()} to ${when.toISOString()}.`,
        data: { since: new Date(st.since).toISOString(), backAt: when.toISOString(), peak: st.peak, limit: row.limit, othersPct: share },
        dedupeKey: `api.others_back:${tenant}:${st.since}`, clears: ['api.others_spike'], pairKey: `${tenant}:${st.since}`,
      });
    }
    spikes.set(tenant, { above: 0, since: null, peak: 0, alerted: false });
    return;
  } else st.above = 0; // between the two lines: not rising, not over
  spikes.set(tenant, st);
}

// ── evidence for a claim period ────────────────────────────────────────────
export interface UsageDuring { samples: number; peakPct: number | null; peakTotal: number | null; limit: number | null }

/** The database's usage during a period (± 5 minutes), from the log. */
export async function usageDuring(db: Queryable, tenant: string, start: string, end: string): Promise<UsageDuring> {
  const r = await db.query<{ n: string; peak: number | null; lim: number | null; pct: number | null }>(
    `SELECT count(*) AS n, max(tenant_used) AS peak, max(request_limit) AS lim, max(tenant_used * 100.0 / NULLIF(request_limit, 0)) AS pct
       FROM api_usage_sample WHERE tenant = $1 AND at BETWEEN $2::timestamptz - interval '5 minutes' AND $3::timestamptz + interval '5 minutes'`,
    [tenant, start, end],
  );
  const x = r.rows[0];
  return { samples: Number(x?.n ?? 0), peakPct: x?.pct == null ? null : Math.round(Number(x.pct) * 10) / 10, peakTotal: x?.peak ?? null, limit: x?.lim ?? null };
}

/**
 * One sentence for the claim ("not throttling"), or null without readings — and null at 90%+ of the limit, where the
 * sentence would argue against the claim (the console's usage panel still shows it).
 */
export const EVIDENCE_MAX_PCT = 90;
export function usageEvidence(u: UsageDuring): string | null {
  if (!u.samples || u.peakPct == null || u.peakPct >= EVIDENCE_MAX_PCT) return null;
  return `Database API usage at the time: peak ${u.peakPct}% of the ${u.limit ? fmt(u.limit) : ''} calls/hour limit (${u.samples} reading${u.samples === 1 ? '' : 's'}) — not a rate limit.`;
}

// ── report and vendor notice ───────────────────────────────────────────────
export interface UsageHour { hour: string; peakOthers: number; peakPsarelay: number; peakTotal: number; limit: number | null; samples: number; businessHours: boolean }
export interface UsageReport {
  from: string; to: string; days: number; burstPct: number; samples: number; limit: number | null; timeZone: string;
  hours: UsageHour[];
  /** Hours whose other-integration peak reached burstPct of the limit, biggest first. */
  bursts: UsageHour[];
  summary: { peakOthers: number; typicalOthers: number; burstHours: number; afterHoursBursts: number; daysWithBursts: number;
    /** Local hour of day (0–23) → bursts at that hour. */
    burstsByLocalHour: number[] };
}

/** Pure part (tested): hourly rows → report. */
export function reportFromHours(hours: UsageHour[], o: { from: string; to: string; days: number; burstPct: number; schedule?: BusinessSchedule }): UsageReport {
  const tz = (o.schedule ?? DEFAULT_SCHEDULE).tz;
  const limit = hours.reduce<number | null>((m, h) => (h.limit != null ? Math.max(m ?? 0, h.limit) : m), null);
  const bursts = hours.filter((h) => h.limit && h.peakOthers * 100 >= h.limit * o.burstPct).sort((a, b) => b.peakOthers - a.peakOthers);
  const sorted = hours.map((h) => h.peakOthers).sort((a, b) => a - b);
  const byHour = new Array(24).fill(0) as number[];
  const localHour = (iso: string) => Number(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hourCycle: 'h23' }).format(new Date(iso))) % 24;
  for (const b of bursts) byHour[localHour(b.hour)]!++;
  const localDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(iso));
  return {
    from: o.from, to: o.to, days: o.days, burstPct: o.burstPct, samples: hours.reduce((n, h) => n + h.samples, 0), limit, timeZone: tz, hours, bursts,
    summary: {
      peakOthers: sorted[sorted.length - 1] ?? 0, typicalOthers: sorted.length ? sorted[Math.floor(sorted.length / 2)]! : 0,
      burstHours: bursts.length, afterHoursBursts: bursts.filter((b) => !b.businessHours).length,
      daysWithBursts: new Set(bursts.map((b) => localDay(b.hour))).size, burstsByLocalHour: byHour,
    },
  };
}

export async function usageReport(db: Queryable, tenant: string, days = 30, burstPct = USAGE_ALERT_DEFAULT_PCT, schedule: BusinessSchedule = DEFAULT_SCHEDULE, now = Date.now()): Promise<UsageReport> {
  const to = new Date(now), from = new Date(now - days * 86_400_000);
  const r = await db.query<{ h: Date; o: number; p: number; t: number; l: number | null; n: string }>(
    `SELECT date_trunc('hour', at) AS h, max(others) AS o, max(psarelay) AS p, max(tenant_used) AS t, max(request_limit) AS l, count(*) AS n
       FROM api_usage_sample WHERE tenant = $1 AND at >= $2 AND at < $3 AND NOT psarelay_partial GROUP BY 1 ORDER BY 1`,
    [tenant, from.toISOString(), to.toISOString()],
  );
  const hours = r.rows.map((x) => {
    const hour = new Date(x.h).toISOString();
    return { hour, peakOthers: Number(x.o), peakPsarelay: Number(x.p), peakTotal: Number(x.t), limit: x.l == null ? null : Number(x.l), samples: Number(x.n), businessHours: inBusinessHours(new Date(hour), schedule) };
  });
  return reportFromHours(hours, { from: from.toISOString(), to: to.toISOString(), days, burstPct, schedule });
}

/** Local "Tue Nov 3, 21:00" of an hour, in the report's time zone. */
function localLabel(iso: string, tz: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' }).format(new Date(iso));
}

/**
 * Draft text asking an integration vendor to spread its Autotask API load. `vendor` / `integration` come from the
 * admin (Autotask's API Activity By Hour report names the integration); `from` is the sign-off.
 */
export function vendorNotice(rep: UsageReport, o: { vendor?: string | undefined; integration?: string | undefined; from?: string | undefined; maxRows?: number } = {}): { subject: string; body: string } {
  const vendor = o.vendor?.trim() || '[vendor]';
  const integ = o.integration?.trim() || '[integration / API user name from Autotask\'s API Activity By Hour report]';
  const limit = rep.limit ?? 10_000;
  const day = (iso: string) => new Intl.DateTimeFormat('en-US', { timeZone: rep.timeZone, month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(iso));
  const rows = rep.bursts.slice(0, o.maxRows ?? 15).sort((a, b) => a.hour.localeCompare(b.hour))
    .map((b) => `  - ${localLabel(b.hour, rep.timeZone)}: up to ${fmt(b.peakOthers)} calls in the hour (${pctOf(b.peakOthers, b.limit ?? limit)}% of the limit)${b.businessHours ? '' : ', outside business hours'}`);
  const topHours = rep.summary.burstsByLocalHour.map((n, h) => ({ n, h })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n).slice(0, 4)
    .map((x) => `${String(x.h).padStart(2, '0')}:00 (${x.n}×)`);
  const body = [
    `Hello ${vendor} team,`,
    '',
    `We use ${integ} with our Autotask PSA. Autotask allows ${fmt(limit)} API requests an hour per database, and that budget is shared by every integration we run. Past 50% of it Autotask slows every integration down (about +0.5 s a call, +1 s past 75%), and at the limit it refuses calls (HTTP 429) for all of them.`,
    '',
    rep.bursts.length
      ? `Between ${day(rep.from)} and ${day(rep.to)}, integrations other than our own reached ${rep.burstPct}% or more of that limit in ${rep.summary.burstHours} hour(s) on ${rep.summary.daysWithBursts} day(s) — ${rep.summary.afterHoursBursts} of them outside business hours. A typical hour is about ${fmt(rep.summary.typicalOthers)} calls; the peak was ${fmt(rep.summary.peakOthers)}.${topHours.length ? ` The bursts cluster at ${topHours.join(', ')} (${rep.timeZone}).` : ''}`
      : `Between ${day(rep.from)} and ${day(rep.to)}, integrations other than our own did not reach ${rep.burstPct}% of that limit; we're writing so it stays that way.`,
    ...(rows.length ? ['', 'The largest hours:', ...rows] : []),
    '',
    `Autotask's API Activity By Hour report attributes this traffic to ${integ}.`,
    '',
    'Could you:',
    '  1. Spread these jobs over the day (a steady rate) instead of running them in bursts;',
    '  2. Read Autotask\'s ThresholdInformation endpoint and back off when the database is above 50% of its limit;',
    '  3. Only fetch records that changed (lastModifiedDateTime filters or webhooks) instead of re-reading everything;',
    '  4. Tell us what runs at those hours and whether its schedule or frequency can change.',
    '',
    'How this was measured: our Autotask integration (PSArelay) reads Autotask\'s own usage counter (ThresholdInformation) about once a minute and counts its own calls; the rest of the database\'s total is other integrations. We can send the per-minute log.',
    '',
    'Thank you,',
    o.from?.trim() || '[your name, company, Autotask account]',
  ].join('\n');
  return { subject: `Autotask API usage from ${o.integration?.trim() || vendor} — please spread the load`, body };
}
