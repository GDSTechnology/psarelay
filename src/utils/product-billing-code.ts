// The billing code of a new product. Autotask requires one on every product, and it decides where the sale is booked,
// so it is only filled in when the tenant's own products clearly agree; otherwise the caller gets the choices.

export interface ProductCodeRow { productBillingCodeID?: number | null }
export interface CodeUse { id: number; products: number }

/** A code is "clearly" the one in use from this share, over at least this many products. */
const CLEAR_SHARE = 0.8;
const MIN_PRODUCTS = 3;

/** Codes in use, most used first; `usable` leaves out codes that are inactive or gone. */
export function codesInUse(rows: ProductCodeRow[], usable: (id: number) => boolean = () => true): CodeUse[] {
  const n = new Map<number, number>();
  for (const r of rows) {
    if (r.productBillingCodeID == null) continue;
    const id = Number(r.productBillingCodeID);
    if (usable(id)) n.set(id, (n.get(id) ?? 0) + 1);
  }
  return [...n].map(([id, products]) => ({ id, products })).sort((a, b) => b.products - a.products || a.id - b.id);
}

export const productCount = (uses: CodeUse[]): number => uses.reduce((s, u) => s + u.products, 0);

/** Too few products to say anything about how they are coded. */
export const tooFew = (uses: CodeUse[]): boolean => productCount(uses) < MIN_PRODUCTS;

/** The code nearly all of them use, or null when they disagree or are too few. */
export function clearCode(uses: CodeUse[]): CodeUse | null {
  return !tooFew(uses) && uses[0].products >= CLEAR_SHARE * productCount(uses) ? uses[0] : null;
}
