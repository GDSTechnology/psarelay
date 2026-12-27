// Price and quantity of a contract line on a running contract (requests #6 and #9). Names and ids are made up.
import { executePlan } from '../src/change-plans/execute';
import { AutotaskToolHandler } from '../src/handlers/tool.handler';
import { AutotaskService } from '../src/services/autotask.service';
import { Logger } from '../src/utils/logger';
import { createEntityIO } from '../src/vendors/catalog-tools';
import { changeRow, duplicateLines, isProblem, loadPriceLines, planPriceChange, type PriceLine } from '../src/vendors/price-change';
import { priceToolHandlers, quantityRows } from '../src/vendors/price-tools';

const T = 'T00:00:00.000Z';
const eom = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
type Unit = { id: number; contractServiceID: number; startDate: string; endDate: string; units: number; price: number; approveAndPostDate: string | null };

/** A tenant in memory. `adjust` decides how Autotask applies an adjustment. */
function tenant(o: { adjust?: 'all' | 'one' | 'open_only' | 'none'; lineCost?: number } = {}) {
  const db: Record<string, any[]> = {
    Companies: [{ id: 7, companyName: 'Acme' }, { id: 8, companyName: 'Bravo' }],
    Services: [{ id: 28, name: 'Streaming', periodType: 2, billingCodeID: 5 }, { id: 333, name: 'Licence-1Y', periodType: 5, billingCodeID: 5 }],
    Contracts: [
      { id: 100, contractName: 'TV 2026', companyID: 7, contractType: 7, status: 1, startDate: `2026-11-01${T}`, endDate: `2027-04-30${T}` },
      { id: 101, contractName: 'TV annex', companyID: 7, contractType: 7, status: 1, startDate: `2026-11-01${T}`, endDate: `2027-04-30${T}` },
      { id: 102, contractName: 'Licences', companyID: 8, contractType: 7, status: 1, startDate: `2026-08-01${T}`, endDate: `2027-08-31${T}` },
      { id: 103, contractName: 'Old TV', companyID: 8, contractType: 7, status: 0, startDate: `2026-11-01${T}`, endDate: `2027-04-30${T}` },
    ],
    ContractServices: [
      { id: 1, contractID: 100, serviceID: 28, unitPrice: 100, unitCost: 77 }, { id: 2, contractID: 101, serviceID: 28, unitPrice: 100, unitCost: 77 },
      { id: 3, contractID: 102, serviceID: 333, unitPrice: 300, unitCost: 180 }, { id: 4, contractID: 103, serviceID: 28, unitPrice: 100, unitCost: 77 },
    ],
    ContractServiceUnits: [] as Unit[],
    BillingItems: [{ id: 1, contractServiceID: 1, itemDate: `2027-01-01${T}`, invoiceID: 500, billingItemType: 6 }, { id: 2, contractServiceID: 1, itemDate: `2026-12-01${T}`, invoiceID: 499, billingItemType: 6 }],
    Invoices: [{ id: 500, invoiceNumber: 'INV-9' }, { id: 499, invoiceNumber: 'INV-8' }],
  };
  let n = 1;
  for (const line of [1, 2, 4]) for (const [y, m] of [[2026, 11], [2026, 12], [2027, 1], [2027, 2], [2027, 3], [2027, 4]] as const) {
    const s = `${y}-${String(m).padStart(2, '0')}-01`, units = line === 1 ? 2 : 1;
    db.ContractServiceUnits!.push({ id: n++, contractServiceID: line, startDate: s + T, endDate: eom(y, m) + T, units, price: units * 100, approveAndPostDate: s <= '2027-01-01' ? `2026-12-21${T}` : null });
  }
  // A year, then the last month of the contract as a part of the next one (as Autotask stores it).
  db.ContractServiceUnits!.push({ id: n++, contractServiceID: 3, startDate: `2026-08-01${T}`, endDate: `2027-07-31${T}`, units: 3, price: 900, approveAndPostDate: `2026-07-14${T}` }, { id: n++, contractServiceID: 3, startDate: `2027-08-01${T}`, endDate: `2027-08-31${T}`, units: 3, price: 76.2295, approveAndPostDate: null });
  const writes: Array<Record<string, any>> = [];
  const http = {
    query: jest.fn(async (entity: string, filters: any[], _o?: any): Promise<any[]> => (db[entity] ?? []).filter((r) => filters.every((f) => {
      const v = r[f.field], c = (x: any) => (typeof x === 'string' ? x.slice(0, 10) : x);
      return f.op === 'in' ? f.value.includes(v) : f.op === 'eq' ? v === f.value : f.op === 'gte' ? c(v) >= c(f.value) : f.op === 'lte' ? c(v) <= c(f.value) : true;
    })).map((r) => ({ ...r }))),
    get: jest.fn(async (entity: string, id: number) => { const r = db[entity]!.find((x) => x.id === id); return r ? { ...r } : null; }),
    childUpdate: jest.fn(async (_p: string, _pid: number, _c: string, id: number, body: any) => { Object.assign(db.ContractServices!.find((r) => r.id === id)!, body); }),
    createWithoutId: jest.fn(async (entity: string, a: any) => {
      writes.push({ entity, ...a });
      const line = db.ContractServices!.find((l) => l.id === a.contractServiceID)!; const mode = o.adjust ?? 'all';
      if (o.lineCost != null) line.unitCost = o.lineCost;
      if (mode === 'none') return { id: null };
      const hit = db.ContractServiceUnits!.filter((u) => u.contractServiceID === a.contractServiceID && u.startDate.slice(0, 10) >= a.effectiveDate && !(mode === 'open_only' && u.approveAndPostDate));
      for (const u of mode === 'one' ? hit.slice(0, 1) : hit) {
        const share = u.endDate.startsWith('2027-08-31') ? 31 / 366 : 1; u.units += a.unitChange; u.price = Math.round(u.units * a.adjustedUnitPrice * share * 10000) / 10000;
      }
      return { id: null };
    }),
  };
  const s = new AutotaskService({ name: 't', version: '1', autotask: { username: 'u', secret: 's', integrationCode: 'i' } } as any, new Logger('error'));
  (s as any).ensureClient = async () => http; (s as any).httpClient = async () => http; (s as any).lineReadDelayMs = 1;
  const saved: any[] = [];
  // Just enough of a plan store: priceToolHandlers makes its own, so the pool is faked at the SQL level it uses.
  const pool = { connect: async () => ({ query: async (sql: string, p: any[] = []) => { if (/INSERT INTO change_plan \(/.test(sql)) saved.push({ id: p[0], kind: p[1], title: p[2], params: p[3], hash: p[4], rows: [] }); if (/INSERT INTO change_plan_row/.test(sql)) saved[saved.length - 1].rows.push({ plan_id: p[0], row_no: p[1], action: p[2], entity: p[3], target_id: p[4], label: p[5], before: p[6] && JSON.parse(p[6]), after: p[7] && JSON.parse(p[7]), reason: p[8], blocked: p[9], status: p[10], meta: p[11] && JSON.parse(p[11]) }); return { rows: [] }; }, release() { /* */ } }),
    query: async (sql: string, p: any[]) => { const x = saved.find((y) => y.id === p[0]); return { rows: /FROM change_plan WHERE/.test(sql) ? [{ ...x, status: 'open', created_at: new Date().toISOString() }] : x.rows }; } };
  const tools = new Map(priceToolHandlers(s, () => pool as any));
  const call = async (name: string, args: any) => (await tools.get(name)!(args, { source: 'unknown' } as any)) as { result: any; message: string };
  const q = ((e: string, f: any, x: any) => http.query(e, f, x)) as any;
  return { db, http, s, writes, saved, q, call, price: (args: any) => call('autotask_adjust_contract_service_price', { contractServiceID: 1, ...args }), line: async (id: number) => (await loadPriceLines(q, { lineIds: [id] }))[0]! };
}
const change = (l: PriceLine, r: any) => { const c = planPriceChange(l, { postedPeriods: 'block', ...r }); if (isProblem(c)) throw new Error(`refused: ${c.why}`); return c; };

describe('autotask_adjust_contract_service_price', () => {
  test('a dry run shows every remaining period and writes nothing', async () => {
    const t = tenant();
    const r = await t.price({ newUnitPrice: 126.5, effectiveDate: 'next_open' });
    expect(r.result.status).toBe('dry_run');
    expect(r.result.periods.map((p: any) => [p.start, p.oldUnitPrice, p.newUnitPrice])).toEqual([['2027-02-01', 100, 126.5], ['2027-03-01', 100, 126.5], ['2027-04-01', 100, 126.5]]);
    expect(t.writes).toEqual([]);
    expect(t.http.query.mock.calls.filter((c) => !['BillingItems', 'Invoices'].includes(c[0])).every((c) => c[2].noCache)).toBe(true);
  });

  test('the live run needs the hash of its dry run, keeps the units, and reads every period back', async () => {
    const t = tenant(), ask = { newUnitPrice: 126.5, effectiveDate: 'next_open' };
    expect((await t.price({ ...ask, dryRun: false })).result.status).toBe('dry_run_needed');
    const { dryRunHash } = (await t.price(ask)).result;
    const r = await t.price({ ...ask, dryRun: false, dryRunHash });
    expect(r.result.status).toBe('done');
    expect(t.writes).toEqual([{ entity: 'ContractServiceAdjustments', contractID: 100, contractServiceID: 1, serviceID: 28, unitChange: 0, adjustedUnitPrice: 126.5, effectiveDate: '2027-02-01' }]);
    expect(r.result.periods.every((p: any) => p.unitPriceNow === 126.5 && p.units === 2 && p.oldUnitPrice === 100)).toBe(true);
  });

  test('refused when the line changed since the dry run', async () => {
    const t = tenant(), ask = { newUnitPrice: 126.5, effectiveDate: 'next_open' };
    const { dryRunHash } = (await t.price(ask)).result;
    t.db.ContractServiceUnits!.find((u) => u.contractServiceID === 1 && u.startDate.startsWith('2027-03'))!.units = 3;
    expect((await t.price({ ...ask, dryRun: false, dryRunHash })).result.status).toBe('stale');
    const other = (await tenant().price(ask)).result.dryRunHash; // and another price is another change
    expect((await tenant().price({ ...ask, newUnitPrice: 130, dryRun: false, dryRunHash: other })).result.status).toBe('stale');
    expect(t.writes).toEqual([]);
  });

  test('later periods that kept the old price are changed too (a correction once fixed one month only)', async () => {
    const t = tenant({ adjust: 'one' }), ask = { newUnitPrice: 126.5, effectiveDate: 'next_open' };
    const r = await t.price({ ...ask, dryRun: false, dryRunHash: (await t.price(ask)).result.dryRunHash });
    expect(r.result).toMatchObject({ status: 'done', adjustments: 3 });
    expect(t.writes.map((w) => w.effectiveDate)).toEqual(['2027-02-01', '2027-03-01', '2027-04-01']);
  });

  test('a write that does not show is never repeated, and never called done', async () => {
    const t = tenant({ adjust: 'none' }), ask = { newUnitPrice: 126.5, effectiveDate: 'next_open' };
    const r = await t.price({ ...ask, dryRun: false, dryRunHash: (await t.price(ask)).result.dryRunHash });
    expect(r.result.status).toBe('written_not_confirmed');
    expect(r.message).toMatch(/2027-02-01 \(100\).*do not repeat/);
    expect(t.writes).toHaveLength(1);
  });

  test('block names the posted period and its invoice', async () => {
    const t = tenant();
    const r = await t.price({ newUnitPrice: 126.5, effectiveDate: '2027-01-01' });
    expect(r.result.status).toBe('posted');
    expect(r.message).toMatch(/nothing was written.*2027-01-01 to 2027-01-31 \(invoice INV-9\).*2027-02-01/);
    expect((await t.price({ newUnitPrice: 126.5, effectiveDate: '2027-01-01', dryRun: false, dryRunHash: 'x' })).result.status).toBe('posted');
    expect(t.writes).toEqual([]);
  });

  test('correct shows the net difference of the posted periods only', async () => {
    const t = tenant(), ask = { newUnitPrice: 126.5, effectiveDate: '2027-01-01', postedPeriods: 'correct' };
    const r = await t.price(ask);
    expect(r.result.change).toMatchObject({ correctionForPostedPeriods: 53, changeInOpenPeriods: 159, posted: true });
    expect(r.message).toMatch(/53 more for periods already posted.*invoice stays/);
    const done = await t.price({ ...ask, dryRun: false, dryRunHash: r.result.dryRunHash });
    expect(done.result.status).toBe('done');
    expect(t.writes).toHaveLength(1);
  });

  test('a posted period that still shows the old price after a correction: check it, do not repeat it', async () => {
    const t = tenant({ adjust: 'open_only' }), ask = { newUnitPrice: 126.5, effectiveDate: '2027-01-01', postedPeriods: 'correct' };
    const r = await t.price({ ...ask, dryRun: false, dryRunHash: (await t.price(ask)).result.dryRunHash });
    expect(r.result.status).toBe('written_check_correction');
    expect(r.message).toMatch(/2027-01-01.*Approve & Post.*Do not repeat/);
    expect(t.writes).toHaveLength(1);
  });

  test('a period that has the new price already is not corrected a second time', async () => {
    const t = tenant();
    Object.assign(t.db.ContractServiceUnits!.find((u) => u.contractServiceID === 1 && u.startDate.startsWith('2027-01'))!, { price: 253 });
    const r = await t.price({ newUnitPrice: 126.5, effectiveDate: '2027-01-01', postedPeriods: 'correct' });
    expect(r.result.change).toMatchObject({ effectiveDate: '2027-02-01', correctionForPostedPeriods: 0 });
    expect((await t.price({ newUnitPrice: 100, effectiveDate: 'next_open' })).result.status).toBe('unchanged');
  });

  test('the cost is set when asked for, and put back when the adjustment moved it', async () => {
    const t = tenant({ lineCost: 0 }), ask = { newUnitPrice: 126.5, effectiveDate: 'next_open' };
    await t.price({ ...ask, dryRun: false, dryRunHash: (await t.price(ask)).result.dryRunHash });
    expect(t.http.childUpdate.mock.calls).toEqual([['Contracts', 100, 'Services', 1, { unitCost: 77 }]]);
    const u = tenant(), more = { ...ask, newUnitCost: 90 };
    await u.price({ ...more, dryRun: false, dryRunHash: (await u.price(more)).result.dryRunHash });
    expect(u.writes[0]).toMatchObject({ adjustedUnitCost: 90 });
    expect(u.db.ContractServices![0]).toMatchObject({ unitCost: 90 });
  });

  test.each([
    ['inactive contract', { contractServiceID: 4 }, 'refused', /inactive/],
    ['before the contract', { effectiveDate: '2026-10-01' }, 'refused', /before "TV 2026" starts/],
    ['after the contract', { effectiveDate: '2027-05-01' }, 'refused', /after "TV 2026" ends/],
    ['inside a period', { effectiveDate: '2027-02-15' }, 'refused', /inside a billing period.*Use 2027-02-01 or 2027-03-01/],
    ['not a date', { effectiveDate: '2027-02-30' }, 'invalid_value', /YYYY-MM-DD/],
    ['no date', { effectiveDate: undefined }, 'invalid_value', /YYYY-MM-DD/],
    ['two prices', { percent: 5 }, 'invalid_value', /one of the two/],
    ['no such line', { contractServiceID: 99 }, 'not_found', /No contract line/],
  ])('refused: %s', async (_n, args, status, why) => {
    const t = tenant(); const r = await t.price({ newUnitPrice: 120, effectiveDate: 'next_open', dryRun: false, dryRunHash: 'x', ...args });
    expect(r.result.status).toBe(status); expect(r.message).toMatch(why); expect(t.writes).toEqual([]);
  });

  test('through the server: a dry run needs no confirm, the write does', async () => {
    const t = tenant(), h = new AutotaskToolHandler(t.s, new Logger('error')); const args = { contractServiceID: 1, newUnitPrice: 126.5, effectiveDate: 'next_open' };
    const text = async (a: any) => ((await h.callTool('autotask_adjust_contract_service_price', a)).content[0] as { text: string }).text;
    const hash = /"dryRunHash":\s*"(\w+)"/.exec(await text(args))![1];
    expect(await text({ ...args, dryRun: false, dryRunHash: hash })).toMatch(/confirm/);
    expect(t.writes).toEqual([]);
    expect(await text({ ...args, dryRun: false, dryRunHash: hash, confirm: true })).toMatch(/"status":\s*"done"/);
    expect(t.writes).toHaveLength(1);
  });
});

describe('part periods', () => {
  test('the last month of a yearly line is priced as its share of a year', async () => {
    const t = tenant(), c = change(await t.line(3), { percent: 12, effectiveDate: 'next_open' });
    expect(c).toMatchObject({ from: '2027-08-01', oldUnitPrice: 300, newUnitPrice: 336 });
    expect(c.periods[0]!.newTotal).toBeCloseTo((3 * 336 * 31) / 366, 3);
    const r = await t.price({ contractServiceID: 3, percent: 12, effectiveDate: 'next_open', dryRun: false, dryRunHash: (await t.price({ contractServiceID: 3, percent: 12, effectiveDate: 'next_open' })).result.dryRunHash });
    expect(r.result.status).toBe('done');
  });
  test('percent is rounded to cents', async () => {
    const l = await tenant().line(1); const at = (p: number) => change({ ...l, unitPrice: p, periods: l.periods.map((x) => ({ ...x, price: x.units * p })) }, { percent: 5, effectiveDate: 'next_open' }).newUnitPrice;
    expect([19.645, 19.95, 30].map(at)).toEqual([20.63, 20.95, 31.5]);
  });
});

describe('autotask_bulk_adjust_service_price', () => {
  test('numbered rows for active contracts, duplicates flagged, excluded ones left out, nothing written', async () => {
    const t = tenant();
    const r = await t.call('autotask_bulk_adjust_service_price', { serviceIDs: [28], percent: 5, effectiveDate: '2027-01-01', postedPeriods: 'correct' });
    expect(r.result.rows.map((x: any) => [x.row, x.contractServiceID, x.units, x.oldUnitPrice, x.newUnitPrice, x.posted, x.correctionForPostedPeriods])).toEqual([[1, 1, 2, 100, 105, true, 10], [2, 2, 1, 100, 105, true, 5]]);
    expect(r.result.rows.every((x: any) => /not billed twice/.test(x.possibleDuplicate))).toBe(true);
    expect(r.message).toMatch(/2 line\(s\) may be duplicates/);
    const e = await t.call('autotask_bulk_adjust_service_price', { serviceIDs: [28], linePrices: [{ contractServiceID: 1, newUnitPrice: 110 }], percent: 5, effectiveDate: 'next_open', excludeContractIDs: [101] });
    expect(e.result.rows.map((x: any) => [x.contractServiceID, x.newUnitPrice])).toEqual([[1, 110]]);
    expect(e.result.left).toEqual([expect.objectContaining({ contractServiceID: 2, why: 'excluded' })]);
    expect(t.writes).toEqual([]);
  });
  test('posted periods block a row, with the invoice', async () => {
    const t = tenant(); await t.call('autotask_bulk_adjust_service_price', { serviceIDs: [28], percent: 5, effectiveDate: '2027-01-01' });
    expect(t.saved[0].rows[0].blocked).toMatch(/invoice INV-9/);
  });
  test('a plan row runs through the executor: all periods verified, a changed line is stale', async () => {
    const run = async (t: ReturnType<typeof tenant>, touch?: () => void) => {
      const row = changeRow(change(await t.line(1), { newUnitPrice: 126.5, effectiveDate: 'next_open' }), null, null); touch?.();
      const plan = { id: 'p', kind: 'contract_price_change', rows: [{ ...JSON.parse(JSON.stringify(row)), rowNo: 1, status: 'approved', result: null }] } as any;
      return executePlan({ setStatus: async () => undefined, setRowResult: async () => undefined, get: async () => plan } as any, plan, await createEntityIO(t.s));
    };
    const ok = tenant({ adjust: 'one' });
    expect(await run(ok)).toMatchObject({ applied: 1, failed: 0 }); expect(ok.writes).toHaveLength(3);
    const moved = tenant();
    expect(await run(moved, () => { moved.db.ContractServiceUnits!.find((u) => u.contractServiceID === 1 && u.startDate.startsWith('2027-04'))!.price = 1; })).toMatchObject({ stale: 1 }); expect(moved.writes).toEqual([]);
    const cost = tenant({ lineCost: 0 }); cost.http.childUpdate.mockRejectedValue(new Error('HTTP 500'));
    expect((await run(cost)).rows[0]).toMatchObject({ status: 'failed', detail: expect.stringContaining('unitCost') });
    expect(await run(tenant({ adjust: 'none' }))).toMatchObject({ applied: 0, failed: 1 });
  }, 20000);
  test('two contracts of one customer are a possible duplicate, two lines of one contract are not', async () => {
    const t = tenant(), [a, b] = [await t.line(1), await t.line(2)];
    expect(duplicateLines([a, b], '2027-01-01').size).toBe(2);
    expect(duplicateLines([a, { ...b, contractId: a.contractId }], '2027-01-01').size).toBe(0);
    expect(duplicateLines([a, { ...b, contractEnd: '2026-12-31' }], '2027-01-01').size).toBe(0);
  });
});

describe('quantity of a line', () => {
  const T0 = '2026-12-27';
  const go = async (o: any, id = 1) => { const t = tenant(); return { t, r: await quantityRows(t.q, await t.line(id), { effectiveDate: '2027-02-01', ...o }, T0) as any }; };
  test('more units: one adjustment by the difference at the same price', async () => {
    const { r } = await go({ units: 5 });
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ before: { units: 2, unitPrice: 100 }, after: { contractServiceID: 1, unitChange: 3, adjustedUnitPrice: 100, effectiveDate: '2027-02-01' }, meta: { expect: { units: 5 } } });
  });
  test('inside a period: the part amount first, then with prorate', async () => {
    expect((await go({ units: 3, effectiveDate: '2027-02-15' })).r.why).toMatch(/about 50 for 1 more.*prorate:true.*2027-03-01/);
    expect((await go({ units: 3, effectiveDate: '2027-02-15', prorate: true })).r.rows[0].after.effectiveDate).toBe('2027-02-15');
  });
  test('fewer units inside a term: asks which way the rest is charged', async () => {
    const { r } = await go({ units: 1 });
    expect(r.why).toMatch(/termCharge "monthly".*"final_charge"/); expect(r.termChoice).toHaveLength(1);
    expect((await go({ units: 1, termCharge: 'monthly' })).r).toMatchObject({ rows: [], text: expect.stringMatching(/stay billed until 2027-04-30/) });
    const f = (await go({ units: 1, termCharge: 'final_charge', billingCodeId: 77 })).r;
    expect(f.rows.map((x: any) => x.entity)).toEqual(['ContractCharges', 'ContractServiceAdjustments']);
    expect(f.rows[0].after).toMatchObject({ unitQuantity: 3, unitPrice: 100, billingCodeID: 77 });
    expect(f.rows[1]).toMatchObject({ after: { unitChange: -1, contractServiceID: 1 }, meta: { dependsOn: [1], expect: { units: 1 } } });
  });
  test('fewer units never reach into a posted period', async () => {
    const f = (await go({ units: 1, effectiveDate: '2027-01-01', termCharge: 'final_charge', billingCodeId: 77 })).r;
    expect(f.rows[1].after.effectiveDate).toBe('2027-02-01');
  });
  test('the same quantity, and an inactive contract, are refused', async () => {
    expect((await go({ units: 2 })).r.why).toMatch(/already/); expect((await go({ units: 3 }, 4)).r.why).toMatch(/inactive/);
  });
});
