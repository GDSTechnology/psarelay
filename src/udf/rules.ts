// Workflow rules that use or set UDFs. Autotask's API has no workflow-rule entity (Swagger, 2026-12-27), but every time a
// rule runs on a ticket Autotask writes a note (noteType 13, title: Workflow Rule "<name>" fired.) with the rule's whole
// definition: when it runs, its conditions, its actions. The mirror holds those notes, so the newest one per rule is the
// rule as it last ran. Not visible this way: rules that never ran in the mirrored history, and rules on other records.

import type { Pool } from 'pg';

export interface UdfCondition { udf: string; operator: string; value: string | null }
export interface UdfAction { udf: string; value: string }
export interface WorkflowRule {
  name: string; events: string[]; conditions: string[]; actions: string[];
  /** UDFs the rule checks / sets. */
  uses: UdfCondition[]; sets: UdfAction[];
  timesRan: number; firstRan: string | null; lastRan: string | null; lastTicketID: number | null;
}

const OPERATORS = ['is not empty', 'is empty', 'does not contain', 'not contains', 'contains', 'not equal to', 'equal to', 'not in list', 'in list', 'changed from', 'changed to', 'changed',
  'greater than or equal to', 'less than or equal to', 'greater than', 'less than', 'begins with', 'starts with', 'ends with', 'is not', 'is', 'on or before', 'on or after', 'before', 'after'];
const CONDITION = new RegExp(`^UDF:\\s*(.+?)\\s+(${OPERATORS.join('|')})(?:\\s+(.*))?$`, 'i');
const ACTION = /^(?:Set|Update|Change) UDF:\s*(.+?)\s+to(?:\s+(.*))?$/i;
const CLEAR = /^Clear UDF:\s*(.+)$/i;
const unquote = (s: string | undefined) => (s ?? '').trim().replace(/^"([\s\S]*)"$/, '$1');
/** People's addresses have no place in a rule's definition: they are the ticket the note happens to be on. */
const noAddress = (s: string) => s.replace(/\s*\([^()\s]+@[^()\s]+\)/g, '').replace(/[^\s;,()<>"]+@[^\s;,()<>"]+/g, '(address)');

/** The definition in one rule note. Lines it doesn't know stay readable in conditions / actions. */
export function parseRuleText(text: string): Pick<WorkflowRule, 'events' | 'conditions' | 'actions' | 'uses' | 'sets'> {
  const out = { events: [] as string[], conditions: [] as string[], actions: [] as string[], uses: [] as UdfCondition[], sets: [] as UdfAction[] };
  let part: 'events' | 'conditions' | 'actions' = 'events';
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const l = raw.trim();
    if (!l || /^When an? .+ is:?$/i.test(l)) continue;
    if (/^And the following conditions are met:?$/i.test(l)) { part = 'conditions'; continue; }
    if (/^Then execute the following actions:?$/i.test(l)) { part = 'actions'; continue; }
    if (/^Initiated by /i.test(l)) continue;
    if (part === 'events') { out.events.push(...l.split(',').map((x) => x.trim()).filter(Boolean)); continue; }
    out[part].push(noAddress(l));
    if (part === 'conditions') {
      const m = l.match(CONDITION);
      if (m) out.uses.push({ udf: m[1]!, operator: m[2]!.toLowerCase(), value: m[3] == null ? null : unquote(m[3]) });
      else if (/^UDF:/i.test(l)) out.uses.push({ udf: l.replace(/^UDF:\s*/i, ''), operator: 'unknown', value: null });
    } else {
      const m = l.match(ACTION), c = l.match(CLEAR);
      if (m) out.sets.push({ udf: m[1]!, value: unquote(m[2]) });
      else if (c) out.sets.push({ udf: c[1]!, value: '' });
    }
  }
  return out;
}

export interface RuleSet {
  rules: WorkflowRule[];
  /** Oldest rule note in the mirror: a rule that has not run since then is not here. */
  since: string | null;
  /** Ticket UDFs Autotask's system account changed although no rule here sets them. */
  unexplained: Array<{ udf: string; changes: number; lastChange: string }>;
}

const cache = new WeakMap<object, { at: number; set: RuleSet }>();
const CACHE_MS = 5 * 60_000; // reads every ticket note once (about a second on 230,000)
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
export const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export async function loadRules(pool: Pick<Pool, 'query'>, now = Date.now()): Promise<RuleSet> {
  const hit = cache.get(pool);
  if (hit && now - hit.at < CACHE_MS) return hit.set;
  // Deleted notes count too: the rule ran. Texts are read by primary key, only for the newest note of each rule.
  const heads = (await pool.query(
    `SELECT title, count(*)::int AS n, min(at) AS first, max(at) AS last, max(id) AS latest
       FROM (SELECT id, data->>'title' AS title, data->>'createDateTime' AS at FROM shadow_record
              WHERE entity = 'TicketNotes' AND data->>'noteType' = '13' AND data->>'title' LIKE 'Workflow Rule "%') n
      GROUP BY title`)).rows as Array<{ title: string; n: number; first: string; last: string; latest: string }>;
  const texts = heads.length ? (await pool.query(
    `SELECT id, data->>'description' AS text, data->>'ticketID' AS ticket FROM shadow_record WHERE entity = 'TicketNotes' AND id = ANY($1::bigint[])`,
    [heads.map((h) => h.latest)])).rows as Array<{ id: string; text: string; ticket: string | null }> : [];
  const byId = new Map(texts.map((t) => [String(t.id), t]));
  const rules = heads.map((h) => {
    const t = byId.get(String(h.latest));
    return { name: h.title.replace(/^Workflow Rule "/, '').replace(/" fired\.?\s*$/, ''), ...parseRuleText(t?.text ?? ''), timesRan: Number(h.n), firstRan: iso(h.first), lastRan: iso(h.last), lastTicketID: t?.ticket ? Number(t.ticket) : null };
  }).sort((a, b) => a.name.localeCompare(b.name));
  // Ticket history names a UDF "Ticket: [<name>]"; resource 4 is Autotask's own account, which rules write as.
  const auto = (await pool.query(
    `SELECT field, count(*)::int AS n, max(occurred_at) AS last FROM audit_event
      WHERE source = 'ticket_history' AND resource_id = 4 AND field LIKE 'Ticket: [%' GROUP BY field`)).rows as Array<{ field: string; n: number; last: string }>;
  const unexplained = auto.map((a) => ({ udf: a.field.replace(/^Ticket: \[/, '').replace(/\]$/, ''), changes: Number(a.n), lastChange: iso(a.last)! }))
    .filter((a) => !rules.some((r) => r.sets.some((s) => same(s.udf, a.udf))));
  const set = { rules, since: heads.map((h) => iso(h.first)!).sort()[0] ?? null, unexplained };
  cache.set(pool, { at: now, set });
  return set;
}

/** Whether a UDF value meets a rule's condition; null when that can't be told. */
export function meets(c: UdfCondition, values: string[]): boolean | null {
  const has = values.some((v) => v !== ''), is = (x: string | null) => values.some((v) => same(v, x ?? ''));
  switch (c.operator) {
    case 'is empty': return !has;
    case 'is not empty': return has;
    case 'equal to': case 'is': case 'changed to': return is(c.value);
    case 'not equal to': case 'is not': return !is(c.value);
    case 'changed': return true;
    case 'contains': return values.some((v) => v.toLowerCase().includes((c.value ?? '').toLowerCase()));
    default: return null;
  }
}

/** Ticket rules that run on an edit and check this UDF in a way the new value meets (or may meet). */
export function rulesThatMayRun(rules: WorkflowRule[], udf: string, values: string[]): WorkflowRule[] {
  return rules.filter((r) => r.events.some((e) => /edit/i.test(e)) && r.uses.some((c) => same(c.udf, udf)) && r.uses.filter((c) => same(c.udf, udf)).every((c) => meets(c, values) !== false));
}
