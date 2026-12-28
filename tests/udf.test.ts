// User-defined fields: rule notes → rules, definitions + usage, and what is (and is NOT) written. Fake http and database.

import { AutotaskHttpClient } from '../src/services/autotask-http';
import { AutotaskService } from '../src/services/autotask.service';
import { AutotaskToolHandler } from '../src/handlers/tool.handler';
import { TOOL_DEFINITIONS } from '../src/handlers/tool.definitions';
import { Logger } from '../src/utils/logger';
import { loadRules, meets, parseRuleText, rulesThatMayRun } from '../src/udf/rules';
import { createUdf, findByUdf, isSecret, listRules, listUdfs, recordType, saveListValue, setUdfValue, udfUsage, updateUdf } from '../src/udf/service';

const SURVEY = `When a ticket is:
Edited, Time Added, Note Added
And the following conditions are met:
Status equal to "Complete"
UDF: Survey Status not equal to  "Yes"
Queue not in list "Service - IN"
Then execute the following actions:
Set UDF: Survey Status to "Yes"
Send notification e-mail (Ticket Complete - Survey) to Ticket Contact (person@example.com); ops@example.com
Initiated by Some One`;
const NOTIFY = 'When a ticket is:\r\nNote Added\r\nAnd the following conditions are met:\r\nUDF: Notify equal to "Send"\r\nThen execute the following actions:\r\nSet UDF: Notify to "Sent"';
const TRACK = 'When a ticket is:\nCreated, Edited\nAnd the following conditions are met:\nUDF: Tracker is empty\nThen execute the following actions:\nSet UDF: Tracker to "1"\nCreate To-Do(s)';

function fakeDb(notes: Array<[string, string]> = [['Survey', SURVEY], ['Notify', NOTIFY], ['Track', TRACK], ['Route', 'When a ticket is:\nCreated\nThen execute the following actions:\nAssign To Queue "A"']]) {
  return { query: jest.fn(async (sql: string, p?: any[]) => {
    if (/GROUP BY title/.test(sql)) return { rows: notes.map(([n], i) => ({ title: `Workflow Rule "${n}" fired.`, n: 3, first: '2026-04-09T00:00:00Z', last: '2026-12-20T00:00:00Z', latest: String(i + 1) })) };
    if (/ANY\(\$1/.test(sql)) return { rows: notes.map(([, t], i) => ({ id: String(i + 1), text: t, ticket: '77' })) };
    if (/GROUP BY field/.test(sql)) return { rows: [{ field: 'Ticket: [Survey Status]', n: 9, last: '2026-12-20T00:00:00Z' }, { field: 'Ticket: [Mystery]', n: 4, last: '2026-12-19T00:00:00Z' }] };
    if (/jsonb_object_keys/.test(sql)) return { rows: [{ entity: 'Tickets', k: 'Survey Status', n: 12 }] };
    if (/shadow_sync_state/.test(sql)) return { rows: [{ entity: 'Tickets' }, { entity: 'Companies' }] };
    if (/AS value/.test(sql)) return { rows: [{ value: 'Yes', records: 12 }] };
    if (/occurred_at AS at/.test(sql)) return { rows: [{ at: '2026-12-20T00:00:00Z', ticketID: '77', byResourceID: '4', from: '', to: 'Yes', p }] };
    throw new Error(sql);
  }) } as any;
}

function fakeHttp(o: { refuse?: number; ignore?: boolean } = {}) {
  const defs: any[] = [
    { id: 1, name: 'Survey Status', udfType: 1, dataType: 1, isActive: true, createDate: '2026-01-01T00:00:00Z' },
    { id: 2, name: 'Stage', udfType: 1, dataType: 4, isActive: true, defaultValue: 'New', createDate: '2026-12-26T00:00:00Z' },
    { id: 3, name: 'Admin Password', udfType: 2, dataType: 1, isActive: true, defaultValue: 'hunter2' },
    { id: 4, name: 'Old', udfType: 1, dataType: 1, isActive: false },
    { id: 5, name: 'Seats', udfType: 3, dataType: 2, isActive: true },
  ];
  const items: any[] = [{ id: 21, udfFieldId: 2, valueForDisplay: 'New', valueForExport: '1', isActive: true }, { id: 22, udfFieldId: 2, valueForDisplay: 'Done', valueForExport: '2', isActive: true }];
  const recs: Record<string, any[]> = {
    Tickets: [{ id: 10, ticketNumber: 'T20261201.0001', title: 'Printer', companyID: 0, userDefinedFields: [{ name: 'Survey Status', value: null }, { name: 'Stage', value: '1' }] }, { id: 11, ticketNumber: 'T20261201.0002', title: 'Laptop', companyID: 5, userDefinedFields: [{ name: 'Survey Status', value: 'Yes' }] }],
    Contacts: [{ id: 30, firstName: 'A', lastName: 'B', companyID: 0, userDefinedFields: [{ name: 'Admin Password', value: 'hunter2' }] }],
    Contracts: [{ id: 40, contractName: 'C', companyID: 5, userDefinedFields: [] }],
  };
  const types: Record<string, number> = { Tickets: 1, Contacts: 2, Contracts: 3 };
  const known = new Set(defs.filter((d) => d.isActive).map((d) => d.id));
  const put = (e: string, id: number, b: any) => {
    if (o.refuse === id) throw new Error('HTTP 500: refused');
    if (o.ignore) return;
    const r = recs[e]!.find((x) => x.id === id)!;
    for (const u of b.userDefinedFields) { const c = r.userDefinedFields.find((x: any) => x.name === u.name); if (c) c.value = u.value; else r.userDefinedFields.push({ ...u }); }
  };
  return {
    defs, items, recs,
    query: jest.fn(async (e: string) => (e === 'UserDefinedFieldDefinitions' ? defs : e === 'UserDefinedFieldListItems' ? items : e === 'TicketWebhookUdfFields' ? [{ webhookID: 8 }] : e === 'TicketWebhooks' ? [{ id: 8, name: 'hook', isActive: true }] : recs[e] ?? []).map((x: any) => structuredClone(x))),
    get: jest.fn(async (e: string, id: number) => structuredClone(recs[e]?.find((x) => x.id === id) ?? null)),
    fieldInfo: jest.fn(async () => ({ fields: [{ name: 'udfType', picklistValues: [{ value: '1', label: 'Ticket' }, { value: '2', label: 'Contact' }, { value: '3', label: 'Contract' }, { value: '7', label: 'Site_Config' }] }, { name: 'dataType', picklistValues: [{ value: '1', label: 'String' }, { value: '2', label: 'Numeric' }, { value: '3', label: 'Date' }, { value: '4', label: 'List' }] }] })),
    // As Autotask's metadata behaves here: cached for an hour, so a UDF added since is only in a fresh read.
    udfInfo: jest.fn(async (e: string, x: any = {}) => ({ fields: defs.filter((d) => d.isActive && d.udfType === types[e] && (x.noCache || known.has(d.id))).map((d) => ({ name: d.name, dataType: d.dataType === 2 ? 'integer' : d.dataType === 3 ? 'datetime' : 'string', isPickList: d.dataType === 4, picklistValues: items.filter((i) => i.udfFieldId === d.id).map((i) => ({ value: i.valueForExport, label: i.valueForDisplay, isActive: i.isActive })) })) })),
    create: jest.fn(async (_e: string, b: any) => { defs.push({ id: 90, ...b }); return 90; }),
    update: jest.fn(async (e: string, id: number, b: any, _o?: any) => { if (e === 'UserDefinedFieldDefinitions') Object.assign(defs.find((d) => d.id === id)!, b); else put(e, id, b); }),
    childCreate: jest.fn(async (_p: string, _i: number, _c: string, b: any) => { const id = 100 + items.length; items.push({ id, ...b }); return id; }),
    childUpdate: jest.fn(async (p: string, _i: number, c: string, id: number, b: any) => { if (p === 'UserDefinedFields') Object.assign(items.find((i) => i.id === id)!, b); else put(c, id, b); }),
  } as any;
}
const names = { companies: async (ids: number[]) => ids.map((id) => ({ id, companyName: `Co ${id}` })) };
const writes = (h: any) => h.create.mock.calls.length + h.update.mock.calls.length + h.childCreate.mock.calls.length + h.childUpdate.mock.calls.length;

describe('workflow rules from ticket notes', () => {
  test('events, conditions, actions; addresses are left out', () => {
    const r = parseRuleText(SURVEY);
    expect(r.events).toEqual(['Edited', 'Time Added', 'Note Added']);
    expect(r.uses).toEqual([{ udf: 'Survey Status', operator: 'not equal to', value: 'Yes' }]);
    expect(r.sets).toEqual([{ udf: 'Survey Status', value: 'Yes' }]);
    expect(r.conditions).toHaveLength(3);
    expect(JSON.stringify(r)).not.toMatch(/example\.com|Some One/);
    expect(parseRuleText(NOTIFY).sets).toEqual([{ udf: 'Notify', value: 'Sent' }]);
    expect(parseRuleText(TRACK).uses).toEqual([{ udf: 'Tracker', operator: 'is empty', value: null }]);
  });
  test('a UDF condition it can\'t read still counts as used', () => {
    expect(parseRuleText('And the following conditions are met:\nUDF: Tracker sounds like "x"').uses[0]).toMatchObject({ operator: 'unknown' });
  });
  test('conditions against a new value', () => {
    const c = (operator: string, value: string | null = 'Yes') => ({ udf: 'x', operator, value });
    expect([meets(c('equal to'), ['yes']), meets(c('not equal to'), ['Yes']), meets(c('is empty', null), ['']), meets(c('is not empty', null), ['']), meets(c('in list'), ['Yes'])]).toEqual([true, false, true, false, null]);
  });
  test('only rules that run on an edit can start from a UDF change', async () => {
    const { rules } = await loadRules(fakeDb());
    expect(rulesThatMayRun(rules, 'Notify', ['Send'])).toEqual([]);
    expect(rulesThatMayRun(rules, 'survey status', ['No']).map((r) => r.name)).toEqual(['Survey']);
    expect(rulesThatMayRun(rules, 'Survey Status', ['Yes'])).toEqual([]);
  });
  test('list: by UDF and role, and automation no rule explains', async () => {
    const db = fakeDb();
    expect((await listRules(db, {})).rules.map((r: any) => r.name)).toEqual(['Notify', 'Survey', 'Track']);
    const r = await listRules(db, { udf: 'tracker', role: 'sets' });
    expect([r.total, r.otherRules, r.rules[0].timesRan]).toEqual([1, 3, 3]);
    expect((await listRules(db, {})).changedByUnseenRule.map((u: any) => u.udf)).toEqual(['Mystery']);
    expect((await listRules(db, { includeOthers: true })).total).toBe(4);
    expect(db.query.mock.calls.filter((c: any[]) => /GROUP BY title/.test(c[0]))).toHaveLength(1); // read once, then kept
    expect((await listRules(null, {})).status).toBe('unavailable');
  });
});

describe('definitions', () => {
  test('record types by any of their names', () => {
    expect(['Tickets', 'account', 'Configuration Item', 'companies', 'service_bundle', 'Asset', 'nope'].map((n) => recordType(n)?.key ?? null)).toEqual(['ticket', 'company', 'configuration_item', 'company', 'service_bundle', 'configuration_item', null]);
  });
  test('all of them, with list values, counts, rules and limits', async () => {
    const r = await listUdfs(fakeHttp(), fakeDb(), {});
    expect(r.udfs.map((u: any) => u.name)).toEqual(['Admin Password', 'Seats', 'Stage', 'Survey Status']);
    expect(r.udfs[3]).toMatchObject({ recordsWithValue: 12, usedByRules: ['Survey'], setByRules: ['Survey'] });
    expect(r.udfs[2].listValues).toHaveLength(2);
    expect(r.udfs[1].recordsWithValue).toBeNull(); // contracts aren't mirrored in this fake
    expect(r.perRecordType.ticket).toEqual({ active: 2, inactive: 1, limit: 150 });
    expect((await listUdfs(fakeHttp(), null, { createdSince: '2026-12-01' })).udfs.map((u: any) => u.name)).toEqual(['Stage']);
  });
  test('passwords are never shown', async () => {
    expect([isSecret({ name: 'Admin Password' }), isSecret({ name: 'BitLocker Key' }), isSecret({ name: 'X', isProtected: true }), isSecret({ name: 'Todo-Tracker' }), isSecret({ name: 'Security' })]).toEqual([true, true, true, false, false]);
    const h = fakeHttp(), db = fakeDb();
    const all = [await listUdfs(h, db, {}), await udfUsage(h, db, { udfID: 3 }), await findByUdf(h, { recordType: 'contact', name: 'Admin Password' }), await setUdfValue(h, db, { recordType: 'contact', ids: [30], name: 'Admin Password', value: 'new-one' })];
    expect(JSON.stringify(all)).not.toMatch(/hunter2|new-one/);
    expect((await findByUdf(h, { recordType: 'contact', name: 'Admin Password', op: 'contains', value: 'h' })).status).toBe('refused');
  });
  test('names as live Autotask gives them: Site_Config, String, Numeric', async () => {
    const h = fakeHttp(); h.defs.push({ id: 6, name: 'Rack', udfType: 7, dataType: 1, isActive: true });
    expect((await listUdfs(h, null, { recordType: 'site_configuration' })).udfs.map((u: any) => u.name)).toEqual(['Rack']);
    expect((await listUdfs(h, null, {})).perRecordType.site_configuration.limit).toBe(500);
    for (const [dataType, id] of [['text', 1], ['String', 1], ['number', 2]] as const) { await createUdf(h, { recordType: 'ticket', name: `N ${dataType}`, dataType, dryRun: false }); expect(h.create.mock.calls.pop()[1].dataType).toBe(id); }
  });
  test('a type the API leaves out: no count of 0, no search, no write', async () => {
    const h = fakeHttp(), db = fakeDb(); h.defs.push({ id: 7, name: 'Multi', udfType: 1, dataType: 6, isActive: true }); h.items.push({ id: 71, udfFieldId: 7, valueForDisplay: 'Yes', valueForExport: 'Yes', isActive: true });
    const u = (await listUdfs(h, db, { name: 'Multi' })).udfs[0];
    expect([u.recordsWithValue, u.isList, /multi-select/.test(u.notInApi)]).toEqual([null, true, true]);
    expect((await udfUsage(h, db, { udfID: 7 })).values).toBeNull();
    expect((await setUdfValue(h, db, { recordType: 'ticket', ids: [10], name: 'multi', value: 'Yes', dryRun: false })).status).toBe('not_supported');
    expect((await findByUdf(h, { recordType: 'ticket', name: 'Multi' })).status).toBe('not_supported');
    h.udfInfo.mockImplementation(async () => ({ fields: [] })); // nor when the field list doesn't name it
    expect((await setUdfValue(h, db, { recordType: 'ticket', ids: [10], name: 'multi', value: 'Yes', dryRun: false })).status).toBe('not_supported');
    expect(writes(h)).toBe(0);
  });
  test('usage: values, rules, webhooks, last changes', async () => {
    const r = await udfUsage(fakeHttp(), fakeDb(), { recordType: 'ticket', name: 'survey status' });
    expect(r).toMatchObject({ values: [{ value: 'Yes', records: 12 }], webhooks: [{ name: 'hook' }], recentChanges: [{ ticketID: 77, bySystem: true }] });
    expect(r.usedByRules[0].name).toBe('Survey');
    expect((await udfUsage(fakeHttp(), null, { recordType: 'ticket', name: 'surv' })).choices[0].name).toBe('Survey Status');
  });
  test('create: preview, then the field, its values and its default', async () => {
    const h = fakeHttp(), a = { recordType: 'ticket', name: 'Region', dataType: 'list', listValues: ['North', 'South'], defaultValue: 'North' };
    expect((await createUdf(h, a)).status).toBe('dry_run');
    expect(writes(h)).toBe(0);
    expect(await createUdf(h, { ...a, dryRun: false })).toMatchObject({ status: 'created', udfID: 90, verified: true });
    expect(h.create.mock.calls[0][1]).toEqual({ udfType: 1, dataType: 4, isActive: true, name: 'Region' }); // a list's default can't be sent before its values
    expect(h.childCreate.mock.calls[0]).toEqual(['UserDefinedFields', 90, 'ListItems', { udfFieldId: 90, valueForDisplay: 'North', valueForExport: 'North', isActive: true }]);
    expect(h.update).toHaveBeenCalledWith('UserDefinedFieldDefinitions', 90, { defaultValue: 'North' }, { patchOnly: true });
  });
  test('create: refusals write nothing', async () => {
    const h = fakeHttp(), no = async (a: any) => (await createUdf(h, { recordType: 'ticket', name: 'N', dataType: 'text', dryRun: false, ...a })).status;
    expect([await no({ name: 'STAGE' }), await no({ dataType: 'color' }), await no({ dataType: 'list' }), await no({ isRequired: true }), await no({ name: 'x'.repeat(46) }), await no({ recordType: 'invoice' })]).toEqual(Array(6).fill('validation_failed'));
    for (let i = 0; i < 148; i++) h.defs.push({ id: 1000 + i, name: `F${i}`, udfType: 1, dataType: 1, isActive: true });
    expect((await createUdf(h, { recordType: 'ticket', name: 'N', dataType: 'text', dryRun: false })).detail).toMatch(/150 active/);
    expect(writes(h)).toBe(0);
  });
  test('switching one off names what depends on it', async () => {
    const h = fakeHttp(), r = await updateUdf(h, fakeDb(), { udfID: 1, isActive: false });
    expect(r).toMatchObject({ status: 'dry_run', dependsOnIt: { usedByRules: ['Survey'], setByRules: ['Survey'], webhooks: [{ name: 'hook' }], recordsWithValue: 12 } });
    expect(writes(h)).toBe(0);
    expect(await updateUdf(h, fakeDb(), { udfID: 1, isActive: false, dryRun: false })).toMatchObject({ status: 'updated', verified: true });
    expect((await updateUdf(h, null, { udfID: 2, defaultValue: 'Nope' })).status).toBe('validation_failed');
    expect((await updateUdf(h, null, {})).status).toBe('validation_failed');
  });
  test('list values: add, no doubles, the default stays', async () => {
    const h = fakeHttp();
    expect(await saveListValue(h, { udfID: 2, label: 'Waiting', dryRun: false })).toMatchObject({ status: 'created', verified: true });
    expect((await saveListValue(h, { udfID: 2, label: 'done' })).detail).toMatch(/already has "Done"/);
    expect((await saveListValue(h, { udfID: 2, listValueID: 21, isActive: false })).detail).toMatch(/default/);
    expect((await saveListValue(h, { udfID: 1, label: 'x' })).detail).toMatch(/not a list/);
    expect(h.childUpdate).not.toHaveBeenCalled();
  });
});

describe('values', () => {
  test('preview: number, title, company, old and new, and the rules it may start', async () => {
    const h = fakeHttp(), r = await setUdfValue(h, fakeDb(), { recordType: 'ticket', ids: [10, 11], name: 'survey status', value: 'No' }, names);
    expect(r).toMatchObject({ status: 'dry_run', rulesThatMayRun: [{ name: 'Survey' }], records: [{ ticketNumber: 'T20261201.0001', title: 'Printer', company: 'Co 0', from: null, to: 'No' }, { from: 'Yes', to: 'No' }] });
    expect(writes(h)).toBe(0);
  });
  test('writes only that field, only where it differs, never with PUT', async () => {
    const h = fakeHttp(), r = await setUdfValue(h, null, { recordType: 'ticket', ids: [10, 11], name: 'Survey Status', value: 'Yes', dryRun: false });
    expect(r).toMatchObject({ status: 'updated', written: 1, records: [{ verified: true }, { change: false }] });
    expect(h.update.mock.calls).toEqual([['Tickets', 10, { userDefinedFields: [{ name: 'Survey Status', value: 'Yes' }] }, { patchOnly: true }]]);
  });
  test('contacts go through their company, company 0 included', async () => {
    const h = fakeHttp();
    await setUdfValue(h, null, { recordType: 'contact', ids: [30], name: 'Admin Password', value: 'x', dryRun: false });
    expect(h.childUpdate.mock.calls[0].slice(0, 4)).toEqual(['Companies', 0, 'Contacts', 30]);
  });
  test('list by label, number checked, a wrong value refused', async () => {
    const h = fakeHttp(), set = (a: any) => setUdfValue(h, null, { recordType: 'ticket', ids: [10], name: 'Stage', ...a });
    expect(await set({ value: 'done', dryRun: false })).toMatchObject({ status: 'updated', records: [{ from: 'New', to: 'Done', verified: true }] });
    expect(h.update.mock.calls[0][2]).toEqual({ userDefinedFields: [{ name: 'Stage', value: '2' }] });
    expect((await set({ value: 'Never' })).detail).toMatch(/Values: New, Done/);
    expect((await setUdfValue(h, null, { recordType: 'contract', ids: [40], name: 'Seats', value: 'ten' })).detail).toMatch(/takes a number/);
    expect([(await set({})).status, (await set({ value: 'New', clear: true })).status, (await set({ ids: [99], value: 'New' })).status, (await set({ ids: [null], value: 'New' })).status]).toEqual(['validation_failed', 'validation_failed', 'not_found', 'validation_failed']);
  });
  test('a UDF added after the metadata was cached is found', async () => {
    const h = fakeHttp(); h.defs.push({ id: 50, name: 'Brand New', udfType: 1, dataType: 1, isActive: true });
    expect((await setUdfValue(h, null, { recordType: 'ticket', ids: [10], name: 'Brand New', value: 'a' })).status).toBe('dry_run');
    expect(h.udfInfo).toHaveBeenLastCalledWith('Tickets', { noCache: true });
  });
  test('stops at a refusal; a value Autotask ignores is reported', async () => {
    const h = fakeHttp({ refuse: 11 });
    expect(await setUdfValue(h, null, { recordType: 'ticket', ids: [10, 11], name: 'Survey Status', value: 'No', dryRun: false })).toMatchObject({ status: 'partial', written: 1, notWritten: [11] });
    expect((await setUdfValue(fakeHttp({ ignore: true }), null, { recordType: 'ticket', ids: [11], name: 'Survey Status', clear: true, dryRun: false })).records[0].verified).toBe(false);
  });
  test('find sends a UDF filter; empty is notExist, not null', async () => {
    const h = fakeHttp();
    await findByUdf(h, { recordType: 'ticket', name: 'stage', value: 'Done', openOnly: true });
    expect(h.query.mock.calls.pop()[1]).toEqual([{ op: 'eq', field: 'Stage', udf: true, value: '2' }, { op: 'notExist', field: 'completedDate' }]);
    await findByUdf(h, { recordType: 'ticket', name: 'Stage', op: 'notExist' });
    expect(h.query.mock.calls.pop()[1]).toEqual([{ op: 'notExist', field: 'Stage', udf: true }]);
  });
});

describe('through the server', () => {
  afterEach(() => jest.restoreAllMocks());
  test('patchOnly: a 404 is an error, never a PUT that would blank the record', async () => {
    const c = new (AutotaskHttpClient as any)('u', 's', 'i', 'https://x/ATServicesRest/', new Logger('error')) as AutotaskHttpClient;
    const req = jest.spyOn(c as any, 'request').mockRejectedValue(Object.assign(new Error('HTTP 404'), { status: 404 }));
    await expect(c.update('Tickets', 1, { userDefinedFields: [] }, { patchOnly: true })).rejects.toThrow('404');
    expect(req.mock.calls.map((x) => x[0])).toEqual(['PATCH']);
  });
  test('reading tools are read-only; the preview says nothing was written', async () => {
    const kind = (n: string) => (TOOL_DEFINITIONS.find((t) => t.name === n) as any).annotations.readOnlyHint;
    expect(['list_udfs', 'get_udf_usage', 'list_udf_rules', 'find_by_udf', 'set_udf_value', 'create_udf', 'update_udf', 'save_udf_list_value'].map((n) => kind(`autotask_${n}`))).toEqual([true, true, true, true, false, false, false, false]);
    const logger = new Logger('error'), h = fakeHttp();
    const svc = new AutotaskService({ name: 't', version: '0', autotask: { username: 'u@e.com', secret: 's', integrationCode: 'ic', apiUrl: 'https://x/ATServicesRest/' } } as any, logger);
    jest.spyOn(svc as any, 'ensureClient').mockResolvedValue(h);
    const r = JSON.parse((await new AutotaskToolHandler(svc, logger).callTool('autotask_set_udf_value', { recordType: 'ticket', ids: [10], name: 'Stage', value: 'Done' }) as any).content[0].text);
    expect(r.message).toMatch(/DRY RUN.*\n- T20261201\.0001 — Printer.*"New" → "Done"/);
    expect(writes(h)).toBe(0);
  });
});
