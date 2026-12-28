// UDF tools: what an AI client reads back. The work is in service.ts and rules.ts.

import type { Pool } from 'pg';
import type { AutotaskService } from '../services/autotask.service.js';
import type { CallerContext } from '../types/context.js';
import { createUdf, findByUdf, listRules, listUdfs, saveListValue, setUdfValue, udfUsage, updateUdf, type NameLookup } from './service.js';

type H = (a: Record<string, any>, ctx: CallerContext) => Promise<{ result: unknown; message: string }>;
const checked = (v: boolean | null) => (v ? ' (verified)' : v === false ? ' — WARNING: Autotask shows something else on read-back' : ' (not read back)');
const shown = (v: unknown) => (v == null || v === '' ? 'empty' : `"${v}"`);
const AGAIN = 'Nothing was written. Show this to the user; after they approve, call again with the same values and dryRun:false.';
const LIMITS = (since: string | null) => `Read from the notes rules leave on tickets${since ? ` since ${since.slice(0, 10)}` : ''}: a rule that has not run since, or that works on other records than tickets, is not listed. Autotask has no API for rules; change them in Admin → Workflow Rules.`;
const rec = (r: any) => `${r.ticketNumber ? `${r.ticketNumber} — ` : `${r.id} — `}${r.title}${r.company ? ` — ${r.company}` : ''}`;
const rule = (r: any) => `"${r.name}" (runs on ${r.events.join(', ').toLowerCase() || '?'}; last ran ${r.lastRan?.slice(0, 10) ?? '?'}): checks ${r.uses.map((u: any) => `${u.udf} ${u.operator}${u.value != null ? ` "${u.value}"` : ''}`).join(' and ') || 'no UDF'}; sets ${r.sets.map((u: any) => `${u.udf} = ${shown(u.value)}`).join(', ') || 'no UDF'}`;
const unseen = (l: any[] | undefined) => (l?.length ? `Changed by automation, but no rule here sets it: ${l.map((x) => `${x.udf} (${x.changes}×, last ${x.lastChange.slice(0, 10)})`).join(', ')}.` : '');
const lines = (...l: unknown[]) => l.filter(Boolean).join('\n');
const depends = (d: any) => (d ? `Depends on it: ${[
  d.recordsWithValue != null ? `${d.recordsWithValue} mirrored record(s) with a value` : '', d.usedByRules.length ? `rules that check it: ${d.usedByRules.join(', ')}` : '', d.setByRules.length ? `rules that set it: ${d.setByRules.join(', ')}` : '',
  d.webhooks?.length ? `webhooks: ${d.webhooks.map((w: any) => w.name).join(', ')}` : '', d.webhooks === null ? 'webhooks could not be read' : '',
].filter(Boolean).join('; ') || 'nothing found'}. Integrations that write it by name are not known here.` : '');

export function udfToolHandlers(s: AutotaskService, pool: () => Pool | null): Array<[string, H]> {
  const names: NameLookup = { companies: (ids) => s.getCompanyNamesByIds(ids) };
  return [
    ['autotask_list_udfs', async (a) => {
      const r = await listUdfs(await s.httpClient(), pool(), a);
      if (r.status !== 'ok') return { result: r, message: r.detail };
      const types = Object.entries(r.perRecordType as Record<string, any>).map(([k, v]) => `${k} ${v.active}${v.limit ? ` of ${v.limit}` : ''}${v.inactive ? ` (+${v.inactive} inactive)` : ''}`).join(', ');
      return { result: r, message: lines(`${r.total} UDF(s). Active per record type: ${types || 'none'}.`, !r.rulesReadable && 'Workflow rules could not be read (they come from the Postgres mirror).') };
    }],
    ['autotask_get_udf_usage', async (a) => {
      const r = await udfUsage(await s.httpClient(), pool(), a);
      if (r.status !== 'ok') return { result: r, message: r.detail };
      const u = r.udf;
      return { result: r, message: lines(
        `"${u.name}" (${u.recordType}, ${u.dataType}${u.isActive ? '' : ', INACTIVE'})${r.recordsWithValue != null ? `: ${r.recordsWithValue} mirrored record(s) have a value` : ''}.`, u.notInApi,
        r.usedByRules?.length ? `Checked by ${r.usedByRules.map(rule).join('\n')}` : '', r.setByRules?.length ? `Set by ${r.setByRules.map(rule).join('\n')}` : '',
        r.webhooks?.length ? `Webhooks: ${r.webhooks.map((w: any) => w.name).join(', ')}.` : r.webhooks === null ? 'Webhooks could not be read.' : '', unseen(r.changedByUnseenRule ? [r.changedByUnseenRule] : []),
        u.recordType === 'ticket' ? (r.usedByRules ? LIMITS(r.rulesSince) : 'Workflow rules could not be read.') : 'Workflow rules can only be seen for ticket UDFs.') };
    }],
    ['autotask_list_udf_rules', async (a) => {
      const r = await listRules(pool(), a);
      if (r.status !== 'ok') return { result: r, message: r.detail };
      return { result: r, message: lines(`${r.total} workflow rule(s)${a.udf ? ` on "${a.udf}"` : ''}:`, ...r.rules.map((x: any) => `- ${rule(x)}`), unseen(r.changedByUnseenRule), LIMITS(r.since)) };
    }],
    ['autotask_find_by_udf', async (a) => {
      const r = await findByUdf(await s.httpClient(), a, names);
      return { result: r, message: r.status === 'ok' ? `${r.returned}${r.more ? '+' : ''} ${r.recordType} record(s) where "${r.name}" ${({ eq: 'is', noteq: 'is not', contains: 'contains', exist: 'has a value', notExist: 'is empty' } as any)[r.op]}${a.value != null ? ` "${a.value}"` : ''}${r.more ? ' (raise limit for more)' : ''}.` : r.detail };
    }],
    ['autotask_set_udf_value', async (a) => {
      const r = await setUdfValue(await s.httpClient(), pool(), a, names);
      const may = r.rulesThatMayRun?.length ? `Workflow rules that may run because of this (if their other conditions fit too):\n${r.rulesThatMayRun.map((x: any) => `- "${x.name}": ${x.actions.join('; ')}`).join('\n')}` : r.recordType === 'ticket' && !r.rulesChecked ? 'Could not check which workflow rules this may start.' : '';
      const list = (l: any[]) => l.map((x) => `- ${rec(x)}: ${shown(x.from)} → ${shown(x.to)}`).join('\n'), todo = r.records?.filter((x: any) => x.change) ?? [], done = todo.filter((x: any) => x.written);
      const off = done.filter((x: any) => x.verified === false), blind = done.filter((x: any) => x.verified === null);
      const msg: Record<string, string> = {
        no_change: 'Every record already has that value; nothing written.',
        dry_run: lines(`DRY RUN — "${r.name}" on ${todo.length} record(s)${r.records?.length > todo.length ? ` (${r.records.length - todo.length} already have it)` : ''}:`, list(todo), may, AGAIN),
        updated: lines(`Set "${r.name}" on ${r.written} record(s):`, list(done)), partial: lines(`Set "${r.name}" on ${r.written} record(s), then Autotask refused ${rec(todo.find((x: any) => x.error) ?? {})}: ${todo.find((x: any) => x.error)?.error}. Not written: ${r.notWritten?.join(', ')}.`, list(done)),
        failed: `Nothing written. Autotask refused it: ${todo.find((x: any) => x.error)?.error}`,
      };
      const warn = lines(off.length && `WARNING: on read-back Autotask shows another value on ${off.map((x: any) => x.ticketNumber ?? x.id).join(', ')}.${a.clear ? ' Autotask may not accept clearing this field.' : ' A workflow rule may have changed it again.'}`, blind.length && `Not read back: ${blind.map((x: any) => x.ticketNumber ?? x.id).join(', ')}.`);
      return { result: r, message: lines(msg[r.status] ?? `Nothing written — ${r.detail}`, warn) };
    }],
    ['autotask_create_udf', async (a) => {
      const r = await createUdf(await s.httpClient(), a);
      const what = `"${r.name}" (${r.dataType}) on ${r.recordType} records${r.listValues ? `, values: ${r.listValues.join(', ')}` : ''}`;
      return { result: r, message: r.status === 'dry_run' ? `DRY RUN — would add ${what}. It can't be deleted afterwards, only switched off. ${AGAIN}` : r.status === 'created' ? `Added ${what}, udfID ${r.udfID}${checked(r.verified)}.` : r.status === 'partial' ? `Added "${r.name}" (udfID ${r.udfID}), but not everything after it: ${r.failed}. List values added: ${r.listValuesAdded.join(', ') || 'none'}. Add the rest with autotask_save_udf_list_value; don't create it again.` : `Nothing written — ${r.detail}` };
    }],
    ['autotask_update_udf', async (a) => {
      const r = await updateUdf(await s.httpClient(), pool(), a);
      const ch = (r.changes ?? []).map((c: any) => `${c.field}: ${shown(c.from)} → ${shown(c.to)}`).join('; ');
      return { result: r, message: r.status === 'dry_run' ? lines(`DRY RUN — "${r.name}" (${r.recordType}): ${ch}.`, depends(r.dependsOnIt), AGAIN) : r.status === 'updated' ? `Changed "${r.name}" (${r.recordType}): ${ch}${checked(r.verified)}.` : r.status === 'no_change' ? 'It already has those settings; nothing written.' : `Nothing written — ${r.detail}` };
    }],
    ['autotask_save_udf_list_value', async (a) => {
      const r = await saveListValue(await s.httpClient(), a);
      const v = (x: any) => (x ? `"${x.label}"${x.exportValue !== x.label ? ` (export "${x.exportValue}")` : ''}${x.isActive ? '' : ', off'}` : 'new');
      return { result: r, message: r.status === 'dry_run' ? `DRY RUN — list value of "${r.name}" (${r.recordType}): ${v(r.before)} → ${v(r.after)}. ${AGAIN}` : ['created', 'updated'].includes(r.status) ? `List value of "${r.name}": ${v(r.before)} → ${v(r.after)}${checked(r.verified)}.` : r.status === 'no_change' ? 'It already looks like that; nothing written.' : `Nothing written — ${r.detail}` };
    }],
  ];
}
