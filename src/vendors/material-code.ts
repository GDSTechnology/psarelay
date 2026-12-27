// The billing code of a contract charge. Autotask refuses a service's own recurring code (useType 5) there
// ("billingCodeID is not a material cost code"): it needs a MATERIAL COST code (BillingCodes.useType 4).

import type { QueryFn } from './contract-io.js';

/**
 * Per service: the given code, else the service's own when it is a material code, else the active material code with
 * the same tax category (one named like "Software", or the only one). null = not clear, ask.
 */
export async function materialCodes(q: QueryFn, serviceCode: Map<number, number | null>, override: number | null): Promise<Map<number, number | null>> {
  if (override != null) return new Map([...serviceCode.keys()].map((sid) => [sid, override]));
  const all = await q<{ id: number; name: string; useType: number; isActive: boolean; taxCategoryID: number | null }>('BillingCodes', [{ op: 'gte', field: 'id', value: 0 }], { maxRecords: 2000, includeFields: ['id', 'name', 'useType', 'isActive', 'taxCategoryID'] });
  const byId = new Map(all.map((c) => [Number(c.id), c]));
  const material = all.filter((c) => Number(c.useType) === 4 && c.isActive);
  const out = new Map<number, number | null>();
  for (const [sid, code] of serviceCode) {
    const own = code != null ? byId.get(code) : undefined;
    if (own && Number(own.useType) === 4) { out.set(sid, code); continue; }
    const sameTax = material.filter((c) => (c.taxCategoryID ?? null) === (own?.taxCategoryID ?? null));
    const pick = sameTax.find((c) => /software/i.test(c.name)) ?? (sameTax.length === 1 ? sameTax[0] : undefined);
    out.set(sid, pick ? Number(pick.id) : null);
  }
  return out;
}
