// User-defined fields: every definition with its list values, where each is used, and writes to values and definitions.
// Definitions are read from Autotask on each call, so a UDF added a minute ago is there.
// API limits (Autotask's docs): a UDF can't be deleted (only made inactive), its record type and data type can't change,
// a query can filter on one UDF only. List values are written under their UDF (/UserDefinedFields/{id}/ListItems).
// Values are written with PATCH only: the PUT fallback of http.update replaces the record and would blank the rest.

import type { Pool } from 'pg';
import type { AutotaskHttpClient, UdfDefinition } from '../services/autotask-http.js';
import { loadRules, rulesThatMayRun, same, type RuleSet } from './rules.js';

type Http = Pick<AutotaskHttpClient, 'query' | 'get' | 'create' | 'update' | 'childCreate' | 'childUpdate' | 'fieldInfo' | 'udfInfo'>;
type Db = Pick<Pool, 'query'> | null;
type Row = Record<string, any>;
const ALL = [{ op: 'gte', field: 'id', value: 0 }];
export const MAX_RECORDS = 50;

interface RecordType { key: string; entity: string; labels: string[]; title: string[]; limit?: number; parent?: [route: string, idField: string, child: string]; webhook?: string }
/** Record types that carry UDFs. `labels` are the names Autotask gives them in udfType; `limit` = most active UDFs. */
export const RECORD_TYPES: RecordType[] = [
  { key: 'ticket', entity: 'Tickets', labels: ['ticket'], title: ['title'], limit: 150, webhook: 'Ticket' },
  { key: 'company', entity: 'Companies', labels: ['company', 'account'], title: ['companyName'], limit: 200, webhook: 'Company' },
  { key: 'contact', entity: 'Contacts', labels: ['contact'], title: ['firstName', 'lastName'], limit: 100, parent: ['Companies', 'companyID', 'Contacts'], webhook: 'Contact' },
  { key: 'configuration_item', entity: 'ConfigurationItems', labels: ['configurationitem', 'asset', 'device', 'installedproduct'], title: ['referenceTitle', 'serialNumber'], limit: 500, webhook: 'ConfigurationItem' },
  { key: 'contract', entity: 'Contracts', labels: ['contract'], title: ['contractName'], limit: 50 },
  { key: 'opportunity', entity: 'Opportunities', labels: ['opportunity'], title: ['title'], limit: 200 },
  { key: 'project', entity: 'Projects', labels: ['project'], title: ['projectName'], limit: 200 },
  { key: 'task', entity: 'Tasks', labels: ['task', 'projecttask'], title: ['title'], limit: 100, parent: ['Projects', 'projectID', 'Tasks'] },
  { key: 'product', entity: 'Products', labels: ['product'], title: ['name'], limit: 200 },
  { key: 'service', entity: 'Services', labels: ['service'], title: ['name'] },
  { key: 'service_bundle', entity: 'ServiceBundles', labels: ['servicebundle'], title: ['name'] },
  { key: 'site_configuration', entity: 'CompanySiteConfigurations', labels: ['siteconfig', 'siteconfiguration', 'companysiteconfiguration', 'accountsiteconfiguration'], title: ['id'], limit: 500, parent: ['Companies', 'companyID', 'SiteConfigurations'] },
  { key: 'sales_order', entity: 'SalesOrders', labels: ['salesorder'], title: ['title'], limit: 100 },
  { key: 'subscription', entity: 'Subscriptions', labels: ['subscription'], title: ['subscriptionName'], limit: 100 },
];
const flat = (s: unknown) => String(s ?? '').toLowerCase().replace(/[^a-z]/g, '');
export function recordType(name: unknown): RecordType | null {
  const f = flat(name), one = f.replace(/ies$/, 'y').replace(/s$/, '');
  return RECORD_TYPES.find((t) => [f, one].some((x) => x === flat(t.key) || t.labels.includes(x)) || flat(t.entity) === f) ?? null;
}
const typeList = RECORD_TYPES.map((t) => t.key).join(', ');

/** Values that must not be shown: protected or encrypted fields, and those named like a password or key. */
export function isSecret(d: { name?: unknown; isProtected?: unknown; isEncrypted?: unknown }): boolean {
  return d.isProtected === true || d.isEncrypted === true || /pass ?(word|code|phrase)|\bpwd\b|\bpin\b|secret|credential|(api|license|private|encryption|recovery|bitlocker) ?key|token/i.test(String(d.name ?? ''));
}
const HIDDEN = '(hidden)';
const NOT_IN_API = 'Autotask\'s API leaves this field out of records (most likely a multi-select field), so its values can\'t be read, counted, searched or set here. Rules and ticket history do show it.';

export interface UdfView {
  id: number; recordType: string; name: string; description: string | null; dataType: string; isList: boolean; isActive: boolean; isRequired: boolean;
  defaultValue: string | null; valuesHidden: boolean; created: string | null; sortOrder: number | null; inClientPortal: boolean;
  listValues?: Array<{ id: number; label: string; exportValue: string; isActive: boolean }>;
  /** Set for a data type Autotask's API doesn't offer (multi-select): its values are missing from records, so nothing can be counted, found or set. */
  notInApi?: string;
}
interface Loaded { udfs: UdfView[]; types: Row[]; dataTypes: Row[] }

/** Every definition and list value. Fresh: a UDF or value just added in Autotask is included. */
export async function loadUdfs(http: Http): Promise<Loaded> {
  const o = { noCache: true, maxRecords: 5000 };
  const [defs, items, info] = [await http.query<Row>('UserDefinedFieldDefinitions', ALL, o), await http.query<Row>('UserDefinedFieldListItems', ALL, { ...o, maxRecords: 20000 }), await http.fieldInfo('UserDefinedFieldDefinitions')];
  const pick = (n: string): Row[] => info.fields.find((f) => same(String(f?.name), n))?.picklistValues ?? [];
  const types = pick('udfType'), dataTypes = pick('dataType');
  // Live (2026-12-28): a ticket UDF with dataType 6, which the picklist (1–4) doesn't name, had list values and daily changes
  // in the history, but was on no record the API returned. The docs exclude multi-select and reference UDFs.
  const unnamed = (v: unknown) => dataTypes.length > 0 && !dataTypes.some((p) => String(p.value) === String(v));
  const label = (l: Row[], v: unknown) => l.find((p) => String(p.value) === String(v))?.label ?? String(v);
  const byUdf = new Map<number, Row[]>();
  for (const i of items) { const k = Number(i.udfFieldId ?? i.udfFieldID); byUdf.set(k, [...(byUdf.get(k) ?? []), i]); }
  const udfs = defs.map((d): UdfView => {
    const t = label(types, d.udfType), dt = unnamed(d.dataType) ? `not supported by the API (type ${d.dataType})` : label(dataTypes, d.dataType), list = byUdf.get(Number(d.id)), isList = /list/i.test(dt) || !!list, hide = isSecret(d);
    return {
      id: Number(d.id), recordType: recordType(t)?.key ?? t, name: String(d.name ?? ''), description: d.description || null, dataType: dt, isList, isActive: d.isActive !== false, isRequired: d.isRequired === true,
      defaultValue: d.defaultValue == null || d.defaultValue === '' ? null : hide ? HIDDEN : String(d.defaultValue), valuesHidden: hide, created: d.createDate ?? null, sortOrder: d.sortOrder ?? null, inClientPortal: d.isVisibleToClientPortal === true,
      ...(unnamed(d.dataType) ? { notInApi: NOT_IN_API } : {}),
      ...(isList ? { listValues: (list ?? []).map((i) => ({ id: Number(i.id), label: String(i.valueForDisplay ?? ''), exportValue: String(i.valueForExport ?? ''), isActive: i.isActive !== false })) } : {}),
    };
  }).sort((a, b) => a.recordType.localeCompare(b.recordType) || a.name.localeCompare(b.name));
  return { udfs, types, dataTypes };
}

const rulesOf = (db: Db) => (db ? loadRules(db).catch(() => null) : Promise.resolve(null));
const ruleNames = (set: RuleSet | null, u: Pick<UdfView, 'recordType' | 'name'>, k: 'uses' | 'sets') => (set && u.recordType === 'ticket' ? set.rules.filter((r) => (r[k] as Array<{ udf: string }>).some((x) => same(x.udf, u.name))).map((r) => r.name) : []);

/** How many mirrored records have a value, per record type and UDF; null when that record type isn't mirrored. */
async function counts(db: Db): Promise<(u: Pick<UdfView, 'recordType' | 'name'>) => number | null> {
  if (!db) return () => null;
  try {
    const rows = (await db.query(
      `SELECT entity, k, count(*)::int AS n FROM (SELECT entity, jsonb_object_keys(udf) AS k FROM shadow_record WHERE deleted_at IS NULL AND udf IS NOT NULL) q GROUP BY entity, k`)).rows as Array<{ entity: string; k: string; n: number }>;
    const mirrored = new Set(((await db.query('SELECT entity FROM shadow_sync_state')).rows as Array<{ entity: string }>).map((r) => r.entity));
    const m = new Map(rows.map((r) => [`${r.entity}|${r.k}`, Number(r.n)]));
    return (u) => { const e = recordType(u.recordType)?.entity; return e && mirrored.has(e) ? m.get(`${e}|${u.name}`) ?? 0 : null; };
  } catch { return () => null; }
}

export async function listUdfs(http: Http, db: Db, a: Row): Promise<Row> {
  const type = a.recordType != null ? recordType(a.recordType) : null;
  if (a.recordType != null && !type) return { status: 'validation_failed', detail: `Unknown record type "${a.recordType}". Use: ${typeList}.` };
  const { udfs } = await loadUdfs(http);
  const [set, count] = await Promise.all([rulesOf(db), counts(db)]);
  const q = a.name != null ? String(a.name).toLowerCase() : null, since = a.createdSince ? Date.parse(String(a.createdSince)) : null;
  if (since != null && Number.isNaN(since)) return { status: 'validation_failed', detail: 'createdSince must be a date (YYYY-MM-DD).' };
  const rows = udfs.filter((u) => (!type || u.recordType === type.key) && (q == null || u.name.toLowerCase().includes(q)) && (a.includeInactive === true || u.isActive) && (since == null || Date.parse(u.created ?? '') >= since))
    .map((u) => ({ ...u, recordsWithValue: u.notInApi ? null : count(u), usedByRules: ruleNames(set, u, 'uses'), setByRules: ruleNames(set, u, 'sets') }));
  const perType: Row = {};
  for (const u of udfs) { const p = (perType[u.recordType] ??= { active: 0, inactive: 0, limit: recordType(u.recordType)?.limit ?? null }); p[u.isActive ? 'active' : 'inactive']++; }
  return { status: 'ok', total: rows.length, udfs: rows, perRecordType: perType, rulesReadable: !!set };
}

type Found = { udf: UdfView } | { status: string; detail: string; choices?: Row[] };
function findUdf(udfs: UdfView[], a: Row): Found {
  if (a.udfID != null) { const u = udfs.find((x) => x.id === Number(a.udfID)); return u ? { udf: u } : { status: 'not_found', detail: `There is no UDF ${a.udfID}.` }; }
  const type = a.recordType != null ? recordType(a.recordType) : null;
  if (a.recordType != null && !type) return { status: 'validation_failed', detail: `Unknown record type "${a.recordType}". Use: ${typeList}.` };
  if (!a.name) return { status: 'validation_failed', detail: 'Give udfID, or recordType and name.' };
  const m = udfs.filter((u) => same(u.name, String(a.name)) && (!type || u.recordType === type.key));
  if (m.length === 1) return { udf: m[0]! };
  if (m.length) return { status: 'ambiguous', detail: `"${a.name}" exists more than once; give udfID.`, choices: m.map((u) => ({ udfID: u.id, recordType: u.recordType, isActive: u.isActive })) };
  const near = udfs.filter((u) => (!type || u.recordType === type.key) && flat(u.name).includes(flat(a.name))).slice(0, 8);
  return { status: 'not_found', detail: `There is no UDF "${a.name}"${type ? ` on ${type.key} records` : ''}.`, choices: near.map((u) => ({ udfID: u.id, recordType: u.recordType, name: u.name })) };
}

async function webhooksOn(http: Http, u: UdfView): Promise<Array<{ webhookID: number; name: string; isActive: boolean }> | null> {
  const w = recordType(u.recordType)?.webhook;
  if (!w) return [];
  try {
    const rows = await http.query<Row>(`${w}WebhookUdfFields`, [{ op: 'eq', field: 'udfFieldID', value: u.id }], { maxRecords: 500 });
    if (!rows.length) return [];
    const hooks = await http.query<Row>(`${w}Webhooks`, [{ op: 'in', field: 'id', value: [...new Set(rows.map((r) => Number(r.webhookID)))] }], { maxRecords: 500 });
    return hooks.map((h) => ({ webhookID: Number(h.id), name: String(h.name ?? ''), isActive: h.isActive !== false }));
  } catch { return null; }
}

/** One UDF and everything that depends on it. */
export async function udfUsage(http: Http, db: Db, a: Row): Promise<Row> {
  const f = findUdf((await loadUdfs(http)).udfs, a);
  if (!('udf' in f)) return f;
  const u = f.udf, entity = recordType(u.recordType)?.entity, set = await rulesOf(db), ticket = u.recordType === 'ticket';
  let values: Row[] | null = null, recent: Row[] = [];
  if (db && entity && !u.valuesHidden && !u.notInApi) values = (await db.query(
    `SELECT udf->>$2 AS value, count(*)::int AS records FROM shadow_record WHERE entity = $1 AND deleted_at IS NULL AND udf ? $2 GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 26`, [entity, u.name])).rows;
  if (db && ticket) recent = (await db.query(
    `SELECT occurred_at AS at, entity_id AS "ticketID", resource_id AS "byResourceID", old_value AS "from", new_value AS "to" FROM audit_event
      WHERE source = 'ticket_history' AND field = $1 ORDER BY occurred_at DESC LIMIT 10`, [`Ticket: [${u.name}]`])).rows
    .map((r: Row) => ({ ...r, ticketID: Number(r.ticketID), byResourceID: r.byResourceID == null ? null : Number(r.byResourceID), bySystem: Number(r.byResourceID) === 4, ...(u.valuesHidden ? { from: HIDDEN, to: HIDDEN } : {}) }));
  const label = (v: unknown) => u.listValues?.find((i) => i.exportValue === String(v) || i.label === String(v))?.label;
  return {
    status: 'ok', udf: u, recordsWithValue: u.notInApi ? null : (await counts(db))(u),
    values: values?.slice(0, 25).map((v) => ({ ...v, ...(label(v.value) && label(v.value) !== v.value ? { label: label(v.value) } : {}) })) ?? null, moreValues: (values?.length ?? 0) > 25,
    usedByRules: ticket ? set?.rules.filter((r) => r.uses.some((x) => same(x.udf, u.name))) ?? null : null,
    setByRules: ticket ? set?.rules.filter((r) => r.sets.some((x) => same(x.udf, u.name))) ?? null : null,
    changedByUnseenRule: set?.unexplained.find((x) => ticket && same(x.udf, u.name)) ?? null,
    webhooks: await webhooksOn(http, u), recentChanges: recent, rulesSince: set?.since ?? null,
  };
}

export async function listRules(db: Db, a: Row): Promise<Row> {
  if (!db) return { status: 'unavailable', detail: 'Workflow rules are read from the ticket notes in the Postgres mirror, which is not set up.' };
  const set = await loadRules(db), role = a.role ?? 'any';
  const hit = (l: Array<{ udf: string }>) => l.some((x) => a.udf == null || same(x.udf, String(a.udf)));
  const rules = set.rules.filter((r) => (role !== 'sets' && hit(r.uses)) || (role !== 'uses' && hit(r.sets)) || (a.includeOthers === true && a.udf == null && role === 'any'));
  return { status: 'ok', total: rules.length, rules, otherRules: set.rules.length - rules.length, since: set.since, changedByUnseenRule: set.unexplained.filter((u) => a.udf == null || same(u.udf, String(a.udf))) };
}

// ── values ──────────────────────────────────────────────────────────────────

/** The definitions a record type's API takes; read again past the hour-long cache when the name isn't there (a new UDF). */
async function liveDef(http: Http, entity: string, name: string): Promise<UdfDefinition | undefined> {
  const find = async (fresh: boolean) => (await http.udfInfo(entity, fresh ? { noCache: true } : {})).fields.find((f) => same(String(f.name), name));
  return (await find(false)) ?? find(true);
}
/** Why a name can't be used: no such UDF, or one the API leaves out. */
async function noDef(http: Http, type: RecordType, name: unknown): Promise<Row> {
  const u = (await loadUdfs(http)).udfs.find((x) => x.recordType === type.key && same(x.name, String(name ?? '')) && x.isActive);
  return u?.notInApi ? { status: 'not_supported', detail: `"${u.name}": ${u.notInApi}` } : { status: 'not_found', detail: `There is no active UDF "${name ?? ''}" on ${type.key} records. autotask_list_udfs shows them.` };
}
const active = (d: UdfDefinition) => (d.picklistValues ?? []).filter((p) => (p as Row).isActive !== false);

/** The value to send for what the user said: list values by label or value, numbers and dates checked. */
export function udfValue(d: UdfDefinition & { type?: string; dataType?: string }, raw: unknown): { value: string; label?: string } | { error: string } {
  const v = String(raw ?? '').trim();
  if (d.isPickList) {
    const hit = active(d).find((p) => same(p.label, v)) ?? active(d).find((p) => String(p.value) === v);
    return hit ? { value: String(hit.value), label: hit.label } : { error: `"${v}" is not a value of the list "${d.name}". Values: ${active(d).map((p) => p.label).join(', ') || 'none'}.` };
  }
  const t = String(d.dataType ?? d.type ?? '').toLowerCase();
  if (/int|long|decimal|double|number|numeric/.test(t) && !/^-?\d+(\.\d+)?$/.test(v)) return { error: `"${d.name}" takes a number, not "${v}".` };
  if (/date/.test(t) && (!/^\d{4}-\d{2}-\d{2}/.test(v) || Number.isNaN(Date.parse(v)))) return { error: `"${d.name}" takes a date (YYYY-MM-DD), not "${v}".` };
  return { value: v };
}
const hasUdf = (r: Row, name: string) => Array.isArray(r.userDefinedFields) && r.userDefinedFields.some((x: Row) => same(String(x?.name), name));
const read = (r: Row | null, name: string): string => { const v = (Array.isArray(r?.userDefinedFields) ? r!.userDefinedFields : []).find((x: Row) => same(String(x?.name), name))?.value; return v == null ? '' : String(v); };
const sameValue = (d: UdfDefinition & { type?: string; dataType?: string }, a: string, b: string) => a === b || (a !== '' && b !== '' && ((/int|long|decimal|double|number|numeric/i.test(String(d.dataType ?? d.type)) && Number(a) === Number(b)) || (/date/i.test(String(d.dataType ?? d.type)) && a.slice(0, 10) === b.slice(0, 10))));

export interface NameLookup { companies(ids: number[]): Promise<Array<{ id: number; companyName: string }>> }

/** Set or clear one UDF on up to 50 records. Preview by default. */
export async function setUdfValue(http: Http, db: Db, a: Row, names?: NameLookup): Promise<Row> {
  const type = recordType(a.recordType);
  if (!type) return { status: 'validation_failed', detail: `Unknown record type "${a.recordType ?? ''}". Use: ${typeList}.` };
  const ids = [...new Set((Array.isArray(a.ids) ? a.ids : a.ids == null ? [] : [a.ids]).map((x: unknown) => (x == null || x === '' ? NaN : Number(x))))] as number[];
  if (!ids.length || ids.some((i) => !Number.isInteger(i) || i < 0)) return { status: 'validation_failed', detail: 'ids: the numeric ids of the records to change.' };
  if (ids.length > MAX_RECORDS) return { status: 'validation_failed', detail: `At most ${MAX_RECORDS} records per call (${ids.length} given).` };
  const clear = a.clear === true;
  if (clear === (a.value != null && String(a.value).trim() !== '')) return { status: 'validation_failed', detail: 'Give value, or clear: true to empty the field (not both).' };
  const def = await liveDef(http, type.entity, String(a.name ?? '')) as (UdfDefinition & { isReadOnly?: boolean }) | undefined;
  if (!def) return noDef(http, type, a.name);
  if (def.isReadOnly) return { status: 'validation_failed', detail: `"${def.name}" is read-only in Autotask.` };
  const to = clear ? { value: '' } : udfValue(def, a.value);
  if ('error' in to) return { status: 'validation_failed', detail: to.error };
  const secret = isSecret(def), show = (v: string) => (v === '' ? null : secret ? HIDDEN : def.picklistValues?.find((p) => String(p.value) === v)?.label ?? v);
  const rows: Row[] = [], raw = new Map<number, Row>(), notFound: number[] = [];
  for (const id of ids) { const r = await http.get<Row>(type.entity, id); if (r) raw.set(id, r); else notFound.push(id); }
  if (notFound.length) return { status: 'not_found', detail: `No ${type.key} with id ${notFound.join(', ')}. Nothing was written.` };
  // On none of these records: either simply empty, or a field the API leaves out although its field list may name it.
  if (![...raw.values()].some((r) => hasUdf(r, def.name))) { const no = await noDef(http, type, def.name); if (no.status === 'not_supported') return no; }
  const co = new Map<number, string>();
  if (names) try { for (const c of await names.companies([...raw.values()].map((r) => r.companyID).filter((x) => x != null).map(Number))) co.set(c.id, c.companyName); } catch { /* names are a courtesy */ }
  for (const [id, r] of raw) {
    const from = read(r, def.name);
    rows.push({ id, ...(r.ticketNumber ? { ticketNumber: r.ticketNumber } : {}), title: type.title.map((k) => r[k]).filter(Boolean).join(' ') || String(id), ...(r.companyID != null ? { company: co.get(Number(r.companyID)) ?? `company ${r.companyID}` } : {}), from: show(from), to: show(to.value), change: !sameValue(def, from, to.value) });
  }
  const set = type.key === 'ticket' ? await rulesOf(db) : null;
  const may = set ? rulesThatMayRun(set.rules, def.name, [to.value, ...('label' in to && to.label ? [to.label] : [])]).map((r) => ({ name: r.name, conditions: r.conditions, actions: r.actions })) : [];
  const base: Row = { recordType: type.key, name: def.name, to: show(to.value), records: rows, rulesThatMayRun: may, rulesChecked: type.key === 'ticket' ? !!set : false };
  const todo = rows.filter((r) => r.change);
  if (!todo.length) return { status: 'no_change', ...base };
  if (a.dryRun !== false) return { status: 'dry_run', ...base };
  let failed: Row | null = null, written = 0;
  for (const r of todo) {
    const body = { userDefinedFields: [{ name: def.name, value: to.value }] }, rec = raw.get(r.id)!;
    try {
      if (type.parent) {
        const parent = rec[type.parent[1]];
        if (parent == null) throw new Error(`its ${type.parent[1]} could not be read`);
        await http.childUpdate(type.parent[0], Number(parent), type.parent[2], r.id, body);
      } else await http.update(type.entity, r.id, body, { patchOnly: true });
      written++; r.written = true;
    } catch (e) { r.written = false; r.error = e instanceof Error ? e.message : String(e); failed = r; break; } // the next would most likely fail the same way
    try { r.verified = sameValue(def, read(await http.get<Row>(type.entity, r.id), def.name), to.value); } catch { r.verified = null; }
  }
  return { ...base, status: failed ? (written ? 'partial' : 'failed') : 'updated', written, notWritten: todo.filter((r) => !r.written).map((r) => r.id) };
}

/** Records by the value of one UDF (Autotask filters on one UDF per query). */
export async function findByUdf(http: Http, a: Row, names?: NameLookup): Promise<Row> {
  const type = recordType(a.recordType);
  if (!type) return { status: 'validation_failed', detail: `Unknown record type "${a.recordType ?? ''}". Use: ${typeList}.` };
  const def = await liveDef(http, type.entity, String(a.name ?? ''));
  if (!def) return noDef(http, type, a.name);
  const op = a.op ?? (a.value != null ? 'eq' : 'exist'), secret = isSecret(def), limit = Math.min(Math.max(Number(a.limit) || 50, 1), 500);
  if (!['eq', 'noteq', 'contains', 'exist', 'notExist'].includes(op)) return { status: 'validation_failed', detail: 'op: eq, noteq, contains, exist or notExist.' };
  const needs = !['exist', 'notExist'].includes(op);
  if (needs && secret) return { status: 'refused', detail: `"${def.name}" holds protected values or passwords: only exist and notExist can be searched.` };
  if (needs && (a.value == null || a.value === '')) return { status: 'validation_failed', detail: `${op} needs a value.` };
  let value: unknown = a.value;
  if (needs && op !== 'contains') { const v = udfValue(def, a.value); if ('error' in v) return { status: 'validation_failed', detail: v.error }; value = v.value; }
  const filter: Row[] = [{ op, field: def.name, udf: true, ...(needs ? { value } : {}) }];
  if (type.key === 'ticket' && a.openOnly === true) filter.push({ op: 'notExist', field: 'completedDate' });
  const rows = await http.query<Row>(type.entity, filter as never, { maxRecords: limit + 1 });
  if (!rows.some((r) => hasUdf(r, def.name))) { const no = await noDef(http, type, def.name); if (no.status === 'not_supported') return no; }
  const page = rows.slice(0, limit), co = new Map<number, string>();
  if (names) try { for (const c of await names.companies(page.map((r) => r.companyID).filter((x) => x != null).map(Number))) co.set(c.id, c.companyName); } catch { /* ids are shown instead */ }
  return {
    status: 'ok', recordType: type.key, name: def.name, op, returned: page.length, more: rows.length > limit,
    records: page.map((r) => { const v = read(r, def.name); return { id: r.id, ...(r.ticketNumber ? { ticketNumber: r.ticketNumber } : {}), title: type.title.map((k) => r[k]).filter(Boolean).join(' ') || String(r.id), ...(r.companyID != null ? { company: co.get(Number(r.companyID)) ?? `company ${r.companyID}` } : {}), value: v === '' ? null : secret ? HIDDEN : def.picklistValues?.find((p) => String(p.value) === v)?.label ?? v }; }),
  };
}

// ── definitions ─────────────────────────────────────────────────────────────

const text = (v: unknown, max: number, what: string): string | null => (String(v ?? '').trim().length > max ? `${what} is longer than ${max} characters.` : null);
const SETTINGS: Array<[arg: string, field: string]> = [['name', 'name'], ['description', 'description'], ['isActive', 'isActive'], ['isRequired', 'isRequired'], ['sortOrder', 'sortOrder'], ['defaultValue', 'defaultValue'], ['inClientPortal', 'isVisibleToClientPortal']];

function problems(a: Row, u: { recordType: string; id?: number; isList: boolean; listValues?: UdfView['listValues'] }, all: UdfView[]): string | null {
  if (a.name !== undefined) {
    const n = String(a.name).trim();
    if (!n || n.length > 45) return 'name must be 1–45 characters.';
    const twin = all.find((x) => x.recordType === u.recordType && x.id !== u.id && same(x.name, n));
    if (twin) return `"${twin.name}" already exists on ${u.recordType} records (udfID ${twin.id}${twin.isActive ? '' : ', inactive: make it active instead'}).`;
  }
  if (a.isRequired === true && ['ticket', 'task'].includes(u.recordType)) return 'A ticket or task UDF is made required on the ticket category (Autotask, Details tab), not here.';
  if (a.inClientPortal === true && !['ticket', 'configuration_item'].includes(u.recordType)) return 'Only ticket and configuration item UDFs can be shown in the client portal.';
  if (a.sortOrder != null && !(Number(a.sortOrder) > 0)) return 'sortOrder must be 1 or more.';
  if (a.defaultValue && u.isList && u.id != null && !u.listValues?.some((i) => i.isActive && i.label === String(a.defaultValue))) return `The default must be one of the list's values: ${u.listValues?.filter((i) => i.isActive).map((i) => i.label).join(', ')}.`;
  return text(a.description, 128, 'description') ?? text(a.defaultValue, 1024, 'defaultValue');
}
function overLimit(all: UdfView[], type: string): string | null {
  const max = recordType(type)?.limit, n = all.filter((u) => u.recordType === type && u.isActive).length;
  return max && n >= max ? `Autotask allows ${max} active UDFs on ${type} records and ${n} are active. Make one inactive first.` : null;
}

/** A new UDF, with its list values. Preview by default: it can't be deleted afterwards. */
export async function createUdf(http: Http, a: Row): Promise<Row> {
  const type = recordType(a.recordType);
  if (!type) return { status: 'validation_failed', detail: `Unknown record type "${a.recordType ?? ''}". Use: ${typeList}.` };
  const { udfs, types, dataTypes } = await loadUdfs(http);
  const udfType = types.find((p) => recordType(p.label)?.key === type.key), want = flat(a.dataType).replace(/^text$/, 'string').replace(/^(number|decimal|integer)$/, 'numeric');
  const dataType = dataTypes.find((p) => flat(p.label) === want) ?? (dataTypes.filter((p) => want && flat(p.label).includes(want)).length === 1 ? dataTypes.find((p) => flat(p.label).includes(want)) : undefined);
  if (!udfType) return { status: 'validation_failed', detail: `Autotask lists no UDF type for ${type.key} records.` };
  if (!dataType) return { status: 'validation_failed', detail: `dataType must be one of: ${dataTypes.map((p) => p.label).join(', ')}.` };
  const isList = /list/i.test(String(dataType.label)), values = (Array.isArray(a.listValues) ? a.listValues : []).map((v: unknown) => String(v ?? '').trim());
  if (/multi|reference/i.test(String(dataType.label))) return { status: 'validation_failed', detail: 'Autotask\'s API can\'t create multi-select or reference UDFs; add it in Autotask.' };
  if (a.name === undefined) return { status: 'validation_failed', detail: 'name is required.' };
  if (isList !== values.length > 0) return { status: 'validation_failed', detail: isList ? 'A list UDF needs listValues.' : 'listValues only go with a list UDF.' };
  if (values.some((v: string) => !v || v.length > 128) || new Set(values.map((v: string) => v.toLowerCase())).size !== values.length) return { status: 'validation_failed', detail: 'listValues must be different from each other, 1–128 characters each.' };
  if (isList && a.defaultValue && !values.includes(String(a.defaultValue))) return { status: 'validation_failed', detail: 'defaultValue must be one of listValues.' };
  const bad = problems(a, { recordType: type.key, isList }, udfs) ?? overLimit(udfs, type.key);
  if (bad) return { status: 'validation_failed', detail: bad };
  const body: Row = { udfType: Number(udfType.value), dataType: Number(dataType.value), isActive: true };
  for (const [k, f] of SETTINGS) if (a[k] !== undefined && k !== 'isActive' && !(k === 'defaultValue' && isList)) body[f] = typeof a[k] === 'string' ? a[k].trim() : a[k];
  const plan = { recordType: type.key, name: body.name, dataType: dataType.label, ...(isList ? { listValues: values } : {}), settings: { ...body, udfType: udfType.label, dataType: dataType.label, ...(isList && a.defaultValue ? { defaultValue: a.defaultValue } : {}) } };
  if (a.dryRun !== false) return { status: 'dry_run', ...plan };
  const id = await http.create('UserDefinedFieldDefinitions', body), added: string[] = [];
  let failed: string | null = null;
  try {
    for (const v of values) { await http.childCreate('UserDefinedFields', id, 'ListItems', { udfFieldId: id, valueForDisplay: v, valueForExport: v, isActive: true }); added.push(v); }
    if (isList && a.defaultValue) await http.update('UserDefinedFieldDefinitions', id, { defaultValue: String(a.defaultValue) }, { patchOnly: true });
  } catch (e) { failed = e instanceof Error ? e.message : String(e); }
  let udf: UdfView | null = null;
  try { udf = (await loadUdfs(http)).udfs.find((u) => u.id === id) ?? null; } catch { /* created; not read back */ }
  return { ...plan, status: failed ? 'partial' : 'created', udfID: id, verified: udf ? same(udf.name, String(body.name)) && added.every((v) => udf!.listValues?.some((i) => i.label === v)) : null, ...(failed ? { failed, listValuesAdded: added } : {}), udf };
}

/** Change a UDF's settings. Preview by default, naming what depends on it. */
export async function updateUdf(http: Http, db: Db, a: Row): Promise<Row> {
  const { udfs } = await loadUdfs(http), f = findUdf(udfs, { udfID: a.udfID });
  if (a.udfID == null || !('udf' in f)) return 'udf' in f || a.udfID == null ? { status: 'validation_failed', detail: 'udfID is required (autotask_list_udfs).' } : f;
  const u = f.udf, now: Row = { name: u.name, description: u.description ?? '', isActive: u.isActive, isRequired: u.isRequired, sortOrder: u.sortOrder, defaultValue: u.defaultValue ?? '', inClientPortal: u.inClientPortal };
  if (a.defaultValue !== undefined && u.valuesHidden) return { status: 'refused', detail: 'The default of a protected or password UDF is set in Autotask, not here.' };
  const bad = problems(a, u, udfs) ?? (a.isActive === true && !u.isActive ? overLimit(udfs, u.recordType) : null);
  if (bad) return { status: 'validation_failed', detail: bad };
  const body: Row = {}, changes: Row[] = [];
  for (const [k, field] of SETTINGS) if (a[k] !== undefined) { const v = typeof a[k] === 'string' ? a[k].trim() : a[k]; if (v !== now[k]) { body[field] = v; changes.push({ field: k, from: now[k], to: v }); } }
  if (!changes.length) return { status: 'no_change', udf: u };
  const affects = body.name !== undefined || body.isActive === false, set = affects ? await rulesOf(db) : null;
  const base: Row = { udfID: u.id, recordType: u.recordType, name: u.name, changes, ...(affects ? { dependsOnIt: { usedByRules: ruleNames(set, u, 'uses'), setByRules: ruleNames(set, u, 'sets'), webhooks: await webhooksOn(http, u), recordsWithValue: u.notInApi ? null : (await counts(db))(u), rulesChecked: u.recordType === 'ticket' ? !!set : false } } : {}) };
  if (a.dryRun !== false) return { status: 'dry_run', ...base };
  await http.update('UserDefinedFieldDefinitions', u.id, body, { patchOnly: true });
  let verified: boolean | null = null, after: UdfView | null = null;
  try { after = (await loadUdfs(http)).udfs.find((x) => x.id === u.id) ?? null; const got = after && { ...after, description: after.description ?? '', defaultValue: after.defaultValue ?? '' } as Row | null; verified = !!got && changes.every((c) => String(got[c.field]) === String(c.to)); } catch { /* written; not read back */ }
  return { status: 'updated', ...base, verified, udf: after };
}

/** Add a value to a list UDF, or rename / switch off one. Preview by default. */
export async function saveListValue(http: Http, a: Row): Promise<Row> {
  const f = findUdf((await loadUdfs(http)).udfs, { udfID: a.udfID ?? -1 });
  if (!('udf' in f)) return a.udfID == null ? { status: 'validation_failed', detail: 'udfID is required (autotask_list_udfs).' } : f;
  const u = f.udf, list = u.listValues ?? [];
  if (!u.isList) return { status: 'validation_failed', detail: `"${u.name}" is a ${u.dataType} field, not a list.` };
  const cur = a.listValueID != null ? list.find((i) => i.id === Number(a.listValueID)) : null;
  if (a.listValueID != null && !cur) return { status: 'not_found', detail: `"${u.name}" has no list value ${a.listValueID}.` };
  const label = a.label === undefined && cur ? cur.label : String(a.label ?? '').trim(), exp = a.exportValue === undefined ? cur?.exportValue ?? label : String(a.exportValue).trim(), on = a.isActive === undefined ? cur?.isActive ?? true : a.isActive === true;
  if (!label || !exp || label.length > 128 || exp.length > 128) return { status: 'validation_failed', detail: 'label (and exportValue) must be 1–128 characters.' };
  const twin = list.find((i) => i.id !== cur?.id && (same(i.label, label) || same(i.exportValue, exp)));
  if (twin) return { status: 'validation_failed', detail: `The list already has "${twin.label}" (listValueID ${twin.id}${twin.isActive ? '' : ', inactive: make it active instead'}).` };
  if (cur && u.defaultValue === cur.label && (cur.label !== label || !on)) return { status: 'validation_failed', detail: `"${cur.label}" is the default of "${u.name}". Choose another default first (autotask_update_udf).` };
  const body: Row = {};
  if (cur?.label !== label) body.valueForDisplay = label;
  if (cur?.exportValue !== exp) body.valueForExport = exp;
  if (cur?.isActive !== on) body.isActive = on;
  if (cur && !Object.keys(body).length) return { status: 'no_change', udfID: u.id, name: u.name, listValue: cur };
  const base: Row = { udfID: u.id, recordType: u.recordType, name: u.name, before: cur ?? null, after: { label, exportValue: exp, isActive: on } };
  if (a.dryRun !== false) return { status: 'dry_run', ...base };
  let id = cur?.id;
  if (cur) await http.childUpdate('UserDefinedFields', u.id, 'ListItems', cur.id, body);
  else id = await http.childCreate('UserDefinedFields', u.id, 'ListItems', { udfFieldId: u.id, valueForDisplay: label, valueForExport: exp, isActive: on });
  let verified: boolean | null = null;
  try { const got = (await loadUdfs(http)).udfs.find((x) => x.id === u.id)?.listValues?.find((i) => i.id === id); verified = !!got && got.label === label && got.exportValue === exp && got.isActive === on; } catch { /* written; not read back */ }
  return { status: cur ? 'updated' : 'created', ...base, listValueID: id, verified };
}
