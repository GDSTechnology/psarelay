// Holiday tools, and the daily check behind the "next year's holidays are missing" reminder.

import type { Pool } from 'pg';
import type { AutotaskService } from '../services/autotask.service.js';
import type { Logger } from '../utils/logger.js';
import type { CallerContext } from '../types/context.js';
import { notify as defaultNotify, type NotifyEvent } from '../services/notifier.js';
import { deleteHoliday, listHolidays, loadHolidays, missingHolidays, reminderDue, reminderEvent, saveHoliday, setupYear } from './service.js';

type H = (a: Record<string, any>, ctx: CallerContext) => Promise<{ result: unknown; message: string }>;
const line = (r: any) => `${r.date} ${r.weekday} — ${r.name}${r.note ? ` (${r.note})` : ''}`;
const checked = (v: boolean | null) => (v ? ' (verified)' : v === false ? ' — WARNING: Autotask shows something else on read-back' : ' (not read back)');

export function holidayToolHandlers(s: AutotaskService): Array<[string, H]> {
  return [
    ['autotask_list_holidays', async (a) => {
      const r = await listHolidays(await s.httpClient(), a);
      if (r.status !== 'ok') return { result: r, message: r.error };
      const sets = r.sets.map((x: any) => `${x.name} (set ${x.holidaySetID}, ${x.usedBy.length ? `used by ${x.usedBy.length} location(s)` : 'not used by any location'}): ${x.holidays.length} from ${r.from} to ${r.to}`);
      const missing = r.missing.map((m: any) => `${m.year} is missing in ${m.set}: ${m.holidays.join(', ')}.`);
      return { result: r, message: [sets.join('; ') || 'No holiday sets', ...missing].join('\n') };
    }],
    ['autotask_setup_holiday_year', async (a) => {
      const r = await setupYear(await s.httpClient(), a as any);
      const list = (r.create ?? []).map(line).join('\n');
      const extra = [
        r.alreadyThere?.length ? `Already there: ${r.alreadyThere.map((x: any) => `${x.name} (${x.date})`).join(', ')}.` : '',
        r.needsDecision?.length ? `To decide (not added unless you give a date):\n${r.needsDecision.map((x: any) => `- ${x.name}: ${x.why}`).join('\n')}` : '',
      ].filter(Boolean).join('\n');
      const msg: Record<string, string> = {
        dry_run: `DRY RUN (nothing written) — ${r.year} holidays for "${r.set}":\n${list}\n${extra}\nShow this list to the user. After they approve, call again with the same values, dryRun:false and planHash "${r.planHash}".`,
        plan_changed: `${r.detail}\n${list}\n${extra}\nplanHash "${r.planHash}".`,
        nothing_to_add: `Nothing to add for ${r.year} in "${r.set}".\n${extra}`,
        created: `Added ${r.created?.length} holiday(s) for ${r.year} to "${r.set}"${checked(r.verified)}:\n${list}\n${extra}`,
        partial: `Added ${r.created?.length} holiday(s), then Autotask refused "${r.failed?.[0]?.name}": ${r.failed?.[0]?.error}. Preview again to add the rest; what is there is skipped.`,
        failed: `Nothing added. Autotask refused "${r.failed?.[0]?.name}": ${r.failed?.[0]?.error}`,
      };
      return { result: r, message: msg[r.status] ?? `Nothing written — ${r.detail}` };
    }],
    ['autotask_create_holiday', async (a) => {
      const r = await saveHoliday(await s.httpClient(), { name: a.name, date: a.date, holidaySetID: a.holidaySetID });
      const h = r.holiday;
      return { result: r, message: r.status === 'created' ? `Added "${h.name}" on ${h.date} (${h.weekday}) to "${h.set}"${checked(r.verified)}` : r.status === 'already_there' ? `"${h.name}" on ${h.date} is already there; nothing written.` : `Not added — ${r.detail}` };
    }],
    ['autotask_update_holiday', async (a) => {
      const r = await saveHoliday(await s.httpClient(), { id: Number(a.id), name: a.name, date: a.date, holidaySetID: a.holidaySetID });
      const h = r.holiday;
      return { result: r, message: r.status === 'updated' ? `Changed "${r.before.name}" (${r.before.date}) to "${h.name}" on ${h.date} (${h.weekday})${checked(r.verified)}` : r.status === 'no_change' ? 'It already has those values; nothing written.' : `Not changed — ${r.detail}` };
    }],
    ['autotask_delete_holiday', async (a) => {
      const r = await deleteHoliday(await s.httpClient(), Number(a.id));
      return { result: r, message: r.status === 'deleted' ? `Deleted "${r.holiday.name}" (${r.holiday.date})${checked(r.verified)}` : r.detail };
    }],
  ];
}

/** Kept in admin_setting; "audit." keys are the ones the settings page skips as not being settings. */
const STATE_KEY = 'audit.holidays';

/** One check. Reads Autotask only in season (October–January) and at most once per reminder period once told. */
export async function checkHolidays(s: Pick<AutotaskService, 'httpClient'>, db: Pick<Pool, 'query'>, o: { now?: Date; notify?: (e: NotifyEvent) => void } = {}): Promise<'off' | 'told' | 'complete' | 'sent'> {
  const now = o.now ?? new Date();
  const due = reminderDue(now);
  if (!due) return 'off';
  const st = (await db.query('SELECT value FROM admin_setting WHERE key = $1', [STATE_KEY])).rows[0]?.value as { period?: string } | undefined;
  if (st?.period === due.period) return 'told';
  const missing = missingHolidays(await loadHolidays(await s.httpClient() as any), [due.year]);
  if (!missing.length) return 'complete';
  await db.query(
    `INSERT INTO admin_setting (key, value, updated_by) VALUES ($1, $2::jsonb, 'system')
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [STATE_KEY, JSON.stringify({ period: due.period, at: now.toISOString() })]);
  (o.notify ?? defaultNotify)(reminderEvent(missing, due.period, now));
  return 'sent';
}

/** Once a day, from 14:00 UTC (morning in the Americas). Returns a stop function. */
export function startHolidayReminder(s: AutotaskService, getPool: () => Pool | null, logger: Logger): () => void {
  let day = '';
  const tick = async () => {
    const now = new Date(), d = now.toISOString().slice(0, 10);
    if (now.getUTCHours() < 14 || day === d || !reminderDue(now)) return;
    const pool = getPool(); if (!pool) return;
    day = d;
    try { const r = await checkHolidays(s, pool, { now }); if (r === 'sent') logger.info('Holidays: reminder sent, a year is not complete'); }
    catch (e) { logger.warn(`Holidays: check failed (${e instanceof Error ? e.message : String(e)})`); }
  };
  const t = setInterval(() => { void tick(); }, 10 * 60_000);
  t.unref?.();
  return () => clearInterval(t);
}
