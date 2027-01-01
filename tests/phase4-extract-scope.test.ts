// #46 §8 — extract_project_scope: deterministic SOW → normalized scope envelope.
// Section parsing, quantity extraction, partial-scope merge, warnings. Pure.

import { extractProjectScope } from '../src/utils/project-scope';
import { readScopeSources } from '../src/projects/scope-sources';

const SOW = `
Scope of Work:
- Install (48) Cat6 data drops
- 12x wireless access points
- Terminate and test all runs

Out of Scope:
- Electrical work
- Painting or patching

By Others:
- Conduit and backboxes provided by the electrician

Assumptions:
- Ceilings are accessible
- Work performed during business hours

Customer Provided:
- Rack space in the MDF

Milestones:
- Rough-in complete 2026-10-15
- Final testing and closeout on November 20, 2026
`;

describe('extractProjectScope', () => {
  test('section-parses the SOW into canonical buckets', () => {
    const r = extractProjectScope({ sowText: SOW });
    expect(r.included).toEqual(['Install (48) Cat6 data drops', '12x wireless access points', 'Terminate and test all runs']);
    expect(r.excluded).toEqual(['Electrical work', 'Painting or patching']);
    expect(r.byOthers).toEqual(['Conduit and backboxes provided by the electrician']);
    expect(r.assumptions).toHaveLength(2);
    expect(r.customerProvided).toEqual(['Rack space in the MDF']);
  });

  test('extracts BOM quantities from in-scope lines', () => {
    const r = extractProjectScope({ sowText: SOW });
    const drops = r.quantities.find((q) => /Cat6 data drops/i.test(q.item));
    const aps = r.quantities.find((q) => /access points/i.test(q.item));
    expect(drops).toMatchObject({ quantity: 48, source: 'included' });
    expect(aps).toMatchObject({ quantity: 12 });
  });

  test('parses milestone dates (ISO and "Month DD, YYYY")', () => {
    const r = extractProjectScope({ sowText: SOW });
    const iso = r.milestones.find((m) => m.date === '2026-10-15');
    const md = r.milestones.find((m) => m.date === '2026-11-20');
    expect(iso).toBeTruthy();
    expect(md).toBeTruthy();
    expect(md!.text.toLowerCase()).toContain('final testing');
  });

  test('never infers: unrecognized headings leave lines unclassified + warn', () => {
    const r = extractProjectScope({ sowText: 'Do some cabling\nAnd some cameras' });
    expect(r.included).toHaveLength(0);
    expect(r.unclassified).toEqual(['Do some cabling', 'And some cameras']);
    expect(r.warnings.some((w) => /No recognized SOW section headings/.test(w))).toBe(true);
  });

  test('merges a caller-supplied partial scope and dedupes', () => {
    const r = extractProjectScope({
      sowText: 'Included:\n- Install cameras',
      scope: { included: ['Install cameras', 'Program NVR'], excluded: ['Trenching'] },
    });
    expect(r.included).toEqual(['Install cameras', 'Program NVR']); // deduped
    expect(r.excluded).toEqual(['Trenching']);
  });

  test('distinguishes "Out of Scope" from generic "Scope"', () => {
    const r = extractProjectScope({ sowText: 'Scope:\n- A\nOut of Scope:\n- B' });
    expect(r.included).toEqual(['A']);
    expect(r.excluded).toEqual(['B']);
  });

  test('warns on missing in-scope / exclusions', () => {
    const r = extractProjectScope({ scope: { assumptions: ['x'] } });
    expect(r.warnings.some((w) => /No in-scope items/.test(w))).toBe(true);
    expect(r.warnings.some((w) => /No exclusions/.test(w))).toBe(true);
  });

  test('records source provenance', () => {
    const r = extractProjectScope({ sowText: 'Included:\n- A', source: 'SOW-2026-114.pdf' });
    expect(r.source).toBe('SOW-2026-114.pdf');
  });
});

describe('scope sources: a document or a quote in Autotask', () => {
  const ITEMS = [
    { id: 2, quoteItemType: 3, name: 'Cabling labor', quantity: 40, sortOrderID: 2, unitPrice: 999 },
    { id: 1, quoteItemType: 1, name: 'UniFi Switch 48', quantity: 2, sortOrderID: 1, unitPrice: 999 },
    { id: 3, quoteItemType: 1, name: 'UniFi Switch 48', quantity: 1, sortOrderID: 3 },
    { id: 4, quoteItemType: 1, name: 'Spare camera', quantity: 1, isOptional: true },
    { id: 5, quoteItemType: 6, name: 'Freight', quantity: 1 }, { id: 6, quoteItemType: 10, name: 'Discount', quantity: 1 },
    { id: 7, quoteItemType: 11, name: 'Monitoring', quantity: 3 },
  ];
  const make = (quotes: any[], file?: { fullPath: string; data: string }) => {
    const query = jest.fn(async (e: string, _f: any[], _o: any) => (e === 'Quotes' ? quotes : ITEMS));
    return { query, s: { httpClient: async () => ({ query }), getOpportunityAttachment: jest.fn(async () => file ?? null) } as any };
  };
  const scope = async (s: any, a: any) => { const f = await readScopeSources(s, a); return extractProjectScope({ sowText: f.sowText, quote: f.quote, notes: f.notes, source: f.source }); };

  test('the primary quote: quantities and sold hours, no prices, optional lines only mentioned', async () => {
    const { s, query } = make([{ id: 8, name: 'Old' }, { id: 9, name: 'New', primaryQuote: true }]);
    const r = await scope(s, { opportunityId: 3 });
    expect(query.mock.calls[1]![1]).toEqual([{ op: 'eq', field: 'quoteID', value: 9 }]);
    expect(r).toMatchObject({ source: 'quote 9', included: ['UniFi Switch 48', 'Cabling labor', 'Monitoring'], quantities: [{ item: 'UniFi Switch 48', quantity: 3, source: 'quote' }], quotedLabor: [{ item: 'Cabling labor', hours: 40 }] });
    expect(r.warnings).toContain('Optional on the quote, not counted: 1 x Spare camera');
    expect(JSON.stringify(r)).not.toContain('999');
  });
  test('several quotes without one primary: the caller chooses; none: says so', async () => {
    await expect(readScopeSources(make([{ id: 8, name: 'A' }, { id: 9, name: 'B' }]).s, { opportunityId: 3 })).rejects.toThrow('8 "A", 9 "B"');
    await expect(readScopeSources(make([]).s, { opportunityId: 3 })).rejects.toThrow('no quote');
  });
  test('a document with a quote: exclusions from the text, quantities from both are flagged', async () => {
    const { s } = make([], { fullPath: 'sow.txt', data: Buffer.from(SOW).toString('base64') });
    const r = await scope(s, { opportunityId: 3, attachmentId: 4, quoteId: 9 });
    expect(r.source).toBe('sow.txt + quote 9');
    expect(r.excluded).toContain('Electrical work');
    expect(r.warnings.some((w) => w.includes('both the document and the quote'))).toBe(true);
  });
  const contract = (c: any, rows: Record<string, any[]> = {}) => {
    const query = jest.fn(async (e: string, _f: any[], _o: any) => (e === 'Contracts' ? (c ? [c] : []) : e === 'QuoteItems' ? ITEMS : rows[e] ?? []));
    return { query, s: { httpClient: async () => ({ query }), getOpportunityAttachment: jest.fn(async () => null) } as any };
  };
  const withStones = async (s: any, a: any) => { const f = await readScopeSources(s, a); return extractProjectScope({ sowText: f.sowText, quote: f.quote, notes: f.notes, source: f.source, scope: f.milestones?.length ? { milestones: f.milestones } : undefined }); };
  test('a contract: text, hours, charges and milestones in date order, never amounts', async () => {
    const { s, query } = contract({ id: 7, contractName: 'Office move', contractType: 3, description: SOW, estimatedHours: 24, opportunityID: 3, estimatedRevenue: 999 }, {
      ContractCharges: [{ id: 1, name: 'Camera', unitQuantity: 4, status: 3, unitPrice: 999 }, { id: 2, name: 'Old camera', unitQuantity: 4, status: 8 }],
      ContractMilestones: [{ id: 2, title: 'Final', dateDue: '2027-03-01T00:00:00Z', amount: 999 }, { id: 1, title: 'Deposit', dateDue: '2027-01-05T00:00:00Z' }],
    });
    const r = await withStones(s, { contractId: 7 });
    expect(r.source).toBe('contract 7');
    expect(r.excluded).toContain('Electrical work');
    expect(r.quotedLabor).toEqual([{ item: 'Office move', hours: 24 }]);
    expect(r.quantities).toContainEqual({ item: 'Camera', quantity: 4, source: 'contract' });
    expect(r.milestones.slice(0, 2)).toEqual([{ text: 'Deposit', date: '2027-01-05' }, { text: 'Final', date: '2027-03-01' }]);
    expect(r.warnings.some((w) => w.includes('opportunity 3'))).toBe(true);
    expect(JSON.stringify(r)).not.toMatch(/999|Old camera/);
    const asked = query.mock.calls.flatMap((c) => c[2].includeFields);
    expect(asked.filter((f: string) => /amount|price|cost|revenue|fee|rate/i.test(f))).toEqual([]);
  });
  test('a block hours contract: the hours bought are not items', async () => {
    const r = await withStones(contract({ id: 7, contractType: 4, description: SOW }, { ContractCharges: [{ id: 1, name: 'Block Purchase', unitQuantity: 25, status: 6 }] }).s, { contractId: 7 });
    expect(JSON.stringify(r)).not.toContain('Block Purchase');
  });
  test('a contract with a quote: hours and items are counted once, from the quote', async () => {
    const { s } = contract({ id: 7, contractName: 'Move', contractType: 3, description: 'x', estimatedHours: 40 }, { ContractCharges: [{ id: 1, name: 'UniFi Switch 48', unitQuantity: 3, status: 3 }] });
    const r = await withStones(s, { contractId: 7, quoteId: 9, sowText: SOW });
    expect(r.source).toBe('quote 9 + contract 7');
    expect(r.quotedLabor).toEqual([{ item: 'Cabling labor', hours: 40 }]);
    expect(r.quantities.some((q) => q.source === 'contract')).toBe(false);
    expect(r.warnings).toEqual(expect.arrayContaining([expect.stringContaining('come from the quote'), expect.stringContaining('description was not read')]));
  });
  test('a recurring contract names its services; an empty or unknown one says so', async () => {
    const r = await withStones(contract({ id: 8, contractType: 7 }, { ContractServices: [{ id: 1, serviceID: 5 }], Services: [{ id: 5, name: 'Managed backup' }] }).s, { contractId: 8 });
    expect(r.included).toEqual(['Managed backup']);
    expect((await readScopeSources(contract({ id: 8, contractType: 1 }).s, { contractId: 8 })).notes[0]).toContain('no description');
    await expect(readScopeSources(contract(null).s, { contractId: 8 })).rejects.toThrow('not found');
  });
  test('pasted text alone reads nothing; unclear input is refused', async () => {
    const { s, query } = make([]);
    expect(await readScopeSources(s, { sowText: SOW })).toMatchObject({ sowText: SOW, notes: [] });
    expect(query).not.toHaveBeenCalled();
    await expect(readScopeSources(s, { attachmentId: 4 })).rejects.toThrow('needs opportunityId');
    await expect(readScopeSources(s, { attachmentId: 4, opportunityId: 3, sowText: 'x' })).rejects.toThrow('not both');
    await expect(readScopeSources(s, { attachmentId: 4, opportunityId: 3 })).rejects.toThrow('not found');
  });
});
