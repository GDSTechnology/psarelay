// Creating a contact, a recurring contract, and a service on it (live failures of 2026-12-26).
import { midPeriod } from '../src/commerce/model';
import { TOOL_DEFINITIONS } from '../src/handlers/tool.definitions';
import { AutotaskService } from '../src/services/autotask.service';
import { Logger } from '../src/utils/logger';
import { createEntityIO } from '../src/vendors/catalog-tools';
import { classifyRisk, requiresExplicitConfirmation } from '../src/utils/risk';

const service = (http: Record<string, any>) => {
  const s = new AutotaskService({ name: 't', version: '1', autotask: { username: 'u', secret: 's', integrationCode: 'i' } } as any, new Logger('error'));
  (s as any).ensureClient = async () => http;
  return s;
};

test('every tool behind the confirmation gate declares confirm', () => {
  const missing = TOOL_DEFINITIONS.filter((t) => requiresExplicitConfirmation(classifyRisk(t.name, t.annotations)) && !('confirm' in (t.inputSchema.properties ?? {})));
  expect(missing.map((t) => t.name)).toEqual([]);
});

test('a recurring contract gets setupFee 0 and any other type estimatedRevenue 0 when none is given; given values are kept', async () => {
  const create = jest.fn(async () => 9);
  const s = service({ create });
  await s.createContract({ contractType: 7, timeReportingRequiresStartAndStopTimes: 0 } as any);
  await s.createContract({ contractType: 7, timeReportingRequiresStartAndStopTimes: 0, setupFee: 25 } as any);
  await s.createContract({ contractType: 1, timeReportingRequiresStartAndStopTimes: 0 } as any);
  await s.createContract({ contractType: 1, timeReportingRequiresStartAndStopTimes: 0, estimatedRevenue: 900 } as any);
  expect(create.mock.calls.map((c: any[]) => c[1])).toEqual([{ contractType: 7, timeReportingRequiresStartAndStopTimes: 0, setupFee: 0 }, { contractType: 7, timeReportingRequiresStartAndStopTimes: 0, setupFee: 25 }, { contractType: 1, timeReportingRequiresStartAndStopTimes: 0, estimatedRevenue: 0 }, { contractType: 1, timeReportingRequiresStartAndStopTimes: 0, estimatedRevenue: 900 }]);
  await expect(s.createContract({ contractType: 7 } as any)).rejects.toThrow(/timeReportingRequiresStartAndStopTimes is required/);
  expect(create).toHaveBeenCalledTimes(4);
});

test('a fixed price contract gets estimated hours and cost 0 when none are given; given hours are kept', async () => {
  const create = jest.fn(async () => 9), s = service({ create });
  await s.createContract({ contractType: 3, timeReportingRequiresStartAndStopTimes: 0 } as any);
  await s.createContract({ contractType: 3, timeReportingRequiresStartAndStopTimes: 0, estimatedHours: 92 } as any);
  expect(create.mock.calls.map((c: any[]) => c[1])).toEqual([0, 92].map((estimatedHours) => ({ contractType: 3, timeReportingRequiresStartAndStopTimes: 0, estimatedRevenue: 0, estimatedCost: 0, estimatedHours })));
});

describe('createContractService', () => {
  const ARGS = { contractID: 5, serviceID: 125, unitPrice: 190, unitCost: 140, invoiceDescription: 'Kiosks', effectiveDate: '2026-12-01' };
  const RUNNING = { id: 5, contractName: 'Managed', contractType: 7, status: 1, startDate: '2024-01-01T00:00:00Z', endDate: '2027-12-31T00:00:00Z' };
  // A tenant in memory: the adjustment puts the line and its unit period in place.
  function tenant(o: { contract?: Record<string, any> | null; lines?: any[]; invoiced?: string; shows?: { units?: number; price?: number }; hidden?: boolean; slowReads?: number } = {}) {
    const lines = [...(o.lines ?? [])]; let units: any[] = []; let wait = o.slowReads ?? 0;
    const h = {
      query: jest.fn(async (entity: string, filters: any[], _opts?: any): Promise<any[]> => {
        const val = (f: string) => filters.find((x) => x.field === f)?.value;
        if (entity === 'Contracts') return o.contract === null ? [] : [o.contract ?? RUNNING];
        if (entity === 'ContractServices') return lines.filter((l) => val('serviceID') == null || l.serviceID === val('serviceID'));
        if (entity === 'BillingItems') return o.invoiced && o.invoiced >= String(val('itemDate')).slice(0, 10) ? [{ contractServiceID: 3, itemDate: o.invoiced }] : [];
        if (entity === 'ContractServiceUnits') return wait-- > 0 ? [] : units;
        throw new Error(`unexpected read of ${entity}`);
      }),
      create: jest.fn(),
      createWithoutId: jest.fn(async (_e: string, a: any) => {
        if (!o.hidden) {
          lines.push({ id: 77, serviceID: a.serviceID });
          const n = o.shows?.units ?? a.unitChange;
          units = [{ id: 1, units: n, price: n * (o.shows?.price ?? a.adjustedUnitPrice), startDate: `${a.effectiveDate}T00:00:00Z`, endDate: '2027-01-31T00:00:00Z' }];
        }
        return { id: null, response: null };
      }),
      childUpdate: jest.fn(async (..._a: any[]): Promise<void> => undefined),
    };
    const s = service(h); (s as any).lineReadDelayMs = 1;
    return { h, add: (args: Record<string, any> = {}) => s.createContractService({ ...ARGS, ...args }) };
  }

  test('adds the line through an adjustment, reads it back, then sets cost and invoice text', async () => {
    const { h, add } = tenant();
    expect(await add({ units: 3 })).toEqual({ id: 77, effectiveDate: '2026-12-01' });
    expect(h.create).not.toHaveBeenCalled();
    expect(h.createWithoutId.mock.calls).toEqual([['ContractServiceAdjustments', { contractID: 5, serviceID: 125, unitChange: 3, adjustedUnitPrice: 190, adjustedUnitCost: 140, effectiveDate: '2026-12-01' }]]);
    expect(h.childUpdate.mock.calls).toEqual([['Contracts', 5, 'Services', 77, { unitCost: 140, invoiceDescription: 'Kiosks' }]]); // PATCH /ContractServices is a 404
    expect(h.query.mock.calls.every((c) => c[2]?.noCache === true)).toBe(true); // never the mirror
  });

  test('without a date, a running contract is refused (it would back-bill from its start); one still to start uses its start', async () => {
    const running = tenant();
    await expect(running.add({ effectiveDate: undefined })).rejects.toThrow(/effectiveDate is required.*2024-01-01.*Nothing was added/);
    expect(running.h.createWithoutId).not.toHaveBeenCalled();
    const next = tenant({ contract: { ...RUNNING, startDate: '2999-01-01T00:00:00Z', endDate: null } });
    expect((await next.add({ effectiveDate: undefined })).effectiveDate).toBe('2999-01-01');
  });

  test.each([
    ['before the contract starts', {}, { effectiveDate: '2023-12-31' }, /before "Managed" starts/],
    ['after it ends', {}, { effectiveDate: '2028-01-01' }, /after "Managed" ends/],
    ['not a real date', {}, { effectiveDate: '2026-02-30' }, /must be a date/],
    ['already invoiced', { lines: [{ id: 3, serviceID: 9 }], invoiced: '2026-12-01' }, {}, /already invoiced through 2026-12-01/],
    ['not a recurring contract', { contract: { ...RUNNING, contractType: 1 } }, {}, /can't hold services/],
    ['an inactive contract', { contract: { ...RUNNING, status: 0 } }, {}, /inactive/],
    ['no such contract', { contract: null }, {}, /not found/],
    ['already on the contract', { lines: [{ id: 3, serviceID: 125 }] }, {}, /already on contract 5 \(line 3\)/],
    ['no price', {}, { unitPrice: null }, /unitPrice/],
    ['no units', {}, { units: 0 }, /units/],
  ])('refused, nothing written: %s', async (_n, t, args, why) => {
    const { h, add } = tenant(t);
    await expect(add(args)).rejects.toThrow(why);
    expect(h.createWithoutId).not.toHaveBeenCalled();
  });

  test('a date after the last invoice is fine', async () => {
    expect((await tenant({ lines: [{ id: 3, serviceID: 9 }], invoiced: '2026-12-01' }).add({ effectiveDate: '2026-12-15', prorate: true })).id).toBe(77);
  });

  test('a mid-month date is refused with the prorated amount until it is accepted; the start of a month is not', async () => {
    const { h, add } = tenant();
    await expect(add({ effectiveDate: '2026-12-15', units: 2 })).rejects.toThrow(/17 of 31 days, about 208\.39.*Nothing was added.*prorate:true.*2027-01-01/);
    expect(h.createWithoutId).not.toHaveBeenCalled();
    expect((await add({ effectiveDate: '2026-12-15', prorate: true })).id).toBe(77);
    expect(h.createWithoutId.mock.calls[0]![1]).not.toHaveProperty('prorate');
  });

  test('billing months count from the contract start, not always the 1st', () => {
    expect(midPeriod('2026-01-15', '2026-12-15')).toBeNull();
    expect(midPeriod('2026-01-15T00:00:00Z', '2026-12-01')).toMatchObject({ start: '2026-11-15', end: '2026-12-14', daysLeft: 14, daysTotal: 30, next: '2026-12-15' });
    expect(midPeriod('2026-01-31', '2026-02-28')).toBeNull();
    expect(midPeriod(null, '2026-12-15')).toBeNull();
  });

  test('waits for Autotask to show the line; when it still does not, says so instead of failing', async () => {
    expect(await tenant({ slowReads: 2 }).add()).toEqual({ id: 77, effectiveDate: '2026-12-01' });
    expect((await tenant({ slowReads: 99 }).add()).note).toMatch(/could not be read back/);
  });

  test('wrong units, a missing line, or a failed cost update says not to add it again; a part-period price is only a note', async () => {
    await expect(tenant({ shows: { units: 2 } }).add()).rejects.toThrow(/WAS added.*2 unit\(s\) instead of 1.*do not add it again/);
    await expect(tenant({ hidden: true }).add()).rejects.toThrow(/do not repeat/);
    const t = tenant(); t.h.childUpdate.mockRejectedValueOnce(new Error('boom'));
    await expect(t.add()).rejects.toThrow(/WAS added.*line 77.*do not add it again/);
    expect((await tenant({ shows: { price: 95 } }).add()).note).toMatch(/95 per unit/);
  });
});

test('a new contact is active unless the caller says otherwise (Autotask refuses one without isActive)', async () => {
  const childCreate = jest.fn(async () => 1);
  const s = service({ childCreate });
  await s.createContact({ companyID: 7, firstName: 'A', lastName: 'B' } as any);
  await s.createContact({ companyID: 7, firstName: 'A', lastName: 'B', isActive: false } as any);
  await s.createContact({ companyID: 7, firstName: 'A', lastName: 'B', isActive: null } as any);
  expect(childCreate.mock.calls.map((c: any[]) => c[3].isActive)).toEqual([1, 0, 1]);
});

describe('updating a contract line goes through its contract', () => {
  const http = (contractID: number | null = 5) => ({
    get: jest.fn(async (_e: string, _id: number) => (contractID == null ? null : { id: 77, contractID })), update: jest.fn(),
    childUpdate: jest.fn(async (..._a: any[]): Promise<void> => undefined),
  });
  test('autotask_update_contract_service: the contract is looked up; an unknown line changes nothing', async () => {
    const h = http();
    await service(h).updateContractService(77, { unitCost: 3 });
    expect(h.childUpdate.mock.calls).toEqual([['Contracts', 5, 'Services', 77, { unitCost: 3 }]]);
    expect(h.update).not.toHaveBeenCalled();
    const none = http(null);
    await expect(service(none).updateContractService(77, { unitCost: 3 })).rejects.toThrow(/not found.*nothing was changed/);
    expect(none.childUpdate).not.toHaveBeenCalled();
  });
  test('change plans (cost, invoice wording): services and bundles use it, other records do not', async () => {
    const h = http();
    const io = await createEntityIO({ httpClient: async () => h } as any);
    await io.update('ContractServices', 77, { unitCost: 3 });
    await io.update('ContractServiceBundles', 78, { invoiceDescription: 'x' });
    await io.update('Services', 9, { unitCost: 1 });
    expect(h.childUpdate.mock.calls.map((c) => c.slice(0, 4))).toEqual([['Contracts', 5, 'Services', 77], ['Contracts', 5, 'ServiceBundles', 78]]);
    expect(h.update.mock.calls).toEqual([['Services', 9, { unitCost: 1 }]]);
  });
});
