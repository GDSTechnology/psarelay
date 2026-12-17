// Charge fulfillment: which stock belongs to which product charge, and what is left.
//
// Pure, HTTP-free. The service reads the Autotask records and feeds them here.
//
// Why this exists: aggregate picked counts on an InventoryProduct don't say WHICH
// charge the picks belong to. Two charges for the same product on two tickets
// share one InventoryProduct, so "2 picked" can be another ticket's stock.
//
// How a stocked item is tied to a charge (checked live, 2026-12-17):
//   1. directly: InventoryStockedItems.ticketChargeID / projectChargeID /
//      contractChargeID (set when stock is picked or delivered against that charge);
//   2. through purchasing: PurchaseOrderItems.chargeID → the PO item's
//      receipt → InventoryStockedItems.purchaseOrderItemID. Stock bought for a
//      charge and picked on receipt carries no charge id and no statusID, only
//      the PO item.
//
// What the API can do (verified live 2026-12-17 on a real charge pair):
//   - ORDER against a charge: a PurchaseOrder + PurchaseOrderItem with chargeID.
//   - RECEIVE that PO item (POST PurchaseOrderItems/{id}/Receiving): the stock is
//     received at the item's location ALREADY PICKED for the charge, and the
//     charge moves to Ready to Deliver/Ship. That is the API's only native pick.
// What it can't: reserve, pick from shelf stock, unpick, or DELIVER. Setting a
// stocked item's statusID to Delivered is refused for non-serialized products
// ("statusID [4] is invalid for the non-serialized Product"); serialized is untested.
// TicketCharges.status and InventoryStockedItems.ticketChargeID are read-only.
// This module is read-only: it says what state each charge is in and the step left.

export type ChargeParentType = 'ticket' | 'project' | 'contract';

export interface FulfillmentCharge {
  id: number;
  parentType: ChargeParentType;
  parentId: number | null;
  name?: string | null;
  description?: string | null;
  productID?: number | null;
  status?: number | null;
  isBilled?: boolean | null;
  unitQuantity?: number | null;
  purchaseOrderNumber?: string | null;
  /** The parent ticket's / project's status is Complete: the work is done. */
  parentComplete?: boolean | null;
  internalPurchaseOrderNumber?: string | null;
}

export interface FulfillmentPoItem {
  id: number;
  orderID?: number | null;
  chargeID?: number | null;
  ticketID?: number | null;
  projectID?: number | null;
  contractID?: number | null;
  salesOrderID?: number | null;
  productID?: number | null;
  quantity?: number | null;
  inventoryLocationID?: number | null;
}

export interface FulfillmentStockedItem {
  id: number;
  inventoryProductID?: number | null;
  currentInventoryLocationID?: number | null;
  statusID?: number | null;
  ticketChargeID?: number | null;
  projectChargeID?: number | null;
  contractChargeID?: number | null;
  purchaseOrderID?: number | null;
  purchaseOrderItemID?: number | null;
  purchaseOrderItemReceivingID?: number | null;
  serialNumber?: string | null;
  onHandUnits?: number | null;
  availableUnits?: number | null;
  reservedUnits?: number | null;
  pickedUnits?: number | null;
  deliveredUnits?: number | null;
  removedUnits?: number | null;
  transferredUnits?: number | null;
  pickedRemovedDateTime?: string | null;
  pickedRemovedByResourceID?: number | null;
  createDateTime?: string | null;
}

export interface FulfillmentInvProduct {
  id: number;
  productID?: number | null;
  inventoryLocationID?: number | null;
  onHandUnits?: number | null;
  availableUnits?: number | null;
  reservedUnits?: number | null;
  pickedUnits?: number | null;
  unitsOnOrder?: number | null;
}

export interface FulfillmentLocation { id: number; locationName?: string | null; resourceID?: number | null; isActive?: boolean | null }
export interface FulfillmentProduct { id: number; name?: string | null; sku?: string | null; doesNotRequireProcurement?: boolean | null }

export const CHARGE_STATUS: Record<number, string> = {
  1: 'Pending', 2: 'Waiting Approval', 3: 'Need to Order/Fulfill', 4: 'On Order',
  6: 'Ready to Deliver/Ship', 7: 'Delivered/Shipped Full', 8: 'Canceled',
};
export const STOCKED_ITEM_STATUS: Record<number, string> = {
  1: 'Available', 2: 'Picked', 3: 'Reserved', 4: 'Delivered', 5: 'Removed',
};

export type FulfillmentState =
  | 'delivered'          // every unit delivered against this charge
  | 'ready_to_deliver'   // the outstanding units are picked/reserved for THIS charge
  | 'partially_picked'   // some units picked for this charge, more still needed
  | 'on_order'           // a purchase order item for this charge isn't fully received
  | 'fulfill_from_stock' // nothing allocated, but free stock exists
  | 'needs_purchase'     // nothing allocated, no free stock, no PO
  | 'non_stock'          // generic / miscellaneous product: not an inventory requirement
  | 'canceled';

const n = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** Labour, travel and fees: billed work, not a physical item. */
const SERVICE_LIKE = /\b(labou?r|travel|trip charge|mileage|fees?|permit|porting|service call|programming|consult(ing)?)\b/i;
/** Generic catch-all products: their stock counts can't be trusted. */
const GENERIC = /\b(misc|miscellaneous|generic|non-?stock|shipping|freight|install(ation)? kit|qwgeneralproduct)\b/i;

/** Labour / travel / fee charges: work, not goods. Judged on the product's and charge's names only. */
export function isServiceCharge(charge: FulfillmentCharge, product?: FulfillmentProduct): boolean {
  return SERVICE_LIKE.test(`${product?.name ?? ''} ${charge.name ?? ''}`);
}

/**
 * Charges that aren't inventory requirements: no product, a product marked "does not require
 * procurement", labour / travel / fees, or a generic catch-all product.
 */
export function isNonStockCharge(charge: FulfillmentCharge, product?: FulfillmentProduct): boolean {
  if (charge.productID == null) return true;
  if (product?.doesNotRequireProcurement) return true;
  if (isServiceCharge(charge, product)) return true;
  return GENERIC.test(`${product?.name ?? ''} ${charge.name ?? ''} ${charge.description ?? ''}`);
}

export interface Allocation {
  stockedItemId: number;
  inventoryProductId: number | null;
  location: { id: number | null; name: string | null; resourceId: number | null; type: 'warehouse' | 'resource' | 'unknown' };
  status: string;
  linkedBy: 'charge' | 'purchase_order_item';
  serialNumber: string | null;
  reserved: number;
  picked: number;
  delivered: number;
  removed: number;
  onHand: number;
  purchaseOrderId: number | null;
  purchaseOrderItemId: number | null;
  receivingId: number | null;
  pickedOrRemovedAt: string | null;
  pickedOrRemovedBy: number | null;
}

export interface OtherChargeHold {
  stockedItemId: number;
  location: string | null;
  status: string;
  units: number;
  heldFor: { chargeId: number | null; parentType: ChargeParentType | null; parentId: number | null } | null;
}

export interface StockAtLocation {
  inventoryProductId: number;
  locationId: number | null;
  location: string | null;
  locationType: 'warehouse' | 'resource' | 'unknown';
  onHand: number;
  available: number;
  reserved: number;
  picked: number;
  onOrder: number;
}

export interface ChargeFulfillment {
  charge: {
    id: number; parentType: ChargeParentType; parentId: number | null; name: string | null;
    productId: number | null; sku: string | null; status: string; statusId: number | null;
    isBilled: boolean; customerPo: string | null; internalPo: string | null;
  };
  quantities: { required: number; reserved: number; picked: number; delivered: number; onOrder: number; remaining: number };
  state: FulfillmentState;
  allocations: Allocation[];
  purchaseOrderItems: Array<{ id: number; purchaseOrderId: number | null; quantity: number; received: number; salesOrderId: number | null; locationId: number | null }>;
  stock: StockAtLocation[];
  /** Picked / reserved stock of this product that belongs to OTHER charges: never reuse it. */
  heldForOtherCharges: OtherChargeHold[];
  warnings: string[];
  /** The step left, done by a person in Autotask (no API operation exists for it). */
  manualStep: string | null;
}

export interface FulfillmentInput {
  charges: FulfillmentCharge[];
  poItems: FulfillmentPoItem[];
  /** Stocked items linked to the charges directly or through their PO items, plus picked /
   *  reserved stock of the same inventory products (to show holds for other charges). */
  stockedItems: FulfillmentStockedItem[];
  /** PO items behind `stockedItems` that are NOT the charges' own (to name the other charge). */
  otherPoItems?: FulfillmentPoItem[];
  invProducts: FulfillmentInvProduct[];
  locations: Record<string, FulfillmentLocation>;
  products: Record<string, FulfillmentProduct>;
  /** Units received per PO item id. */
  receivedByPoItem?: Record<string, number>;
}

function locOf(locations: Record<string, FulfillmentLocation>, id: number | null | undefined) {
  if (id == null) return { id: null, name: null, resourceId: null, type: 'unknown' as const };
  const l = locations[String(id)];
  return {
    id,
    name: l?.locationName ?? null,
    resourceId: l?.resourceID ?? null,
    type: l ? (l.resourceID != null ? 'resource' as const : 'warehouse' as const) : 'unknown' as const,
  };
}

function directChargeOf(s: FulfillmentStockedItem): { chargeId: number; parentType: ChargeParentType } | null {
  if (s.ticketChargeID != null) return { chargeId: s.ticketChargeID, parentType: 'ticket' };
  if (s.projectChargeID != null) return { chargeId: s.projectChargeID, parentType: 'project' };
  if (s.contractChargeID != null) return { chargeId: s.contractChargeID, parentType: 'contract' };
  return null;
}

function stockedStatus(s: FulfillmentStockedItem): string {
  if (s.statusID != null && STOCKED_ITEM_STATUS[s.statusID]) return STOCKED_ITEM_STATUS[s.statusID]!;
  if (n(s.deliveredUnits) > 0 && n(s.onHandUnits) === 0) return 'Delivered';
  if (n(s.pickedUnits) > 0) return 'Picked';
  if (n(s.reservedUnits) > 0) return 'Reserved';
  if (n(s.removedUnits) > 0 && n(s.onHandUnits) === 0) return 'Removed';
  if (n(s.availableUnits) > 0) return 'Available';
  return 'Unknown';
}

/**
 * Work out each charge's fulfillment state from the records Autotask holds.
 * Never infers ownership from aggregate counts: a unit counts for a charge only when a
 * stocked item names the charge, or came from a PO item bought for the charge.
 */
export function computeChargeFulfillment(input: FulfillmentInput): ChargeFulfillment[] {
  const chargeIds = new Set(input.charges.map((c) => c.id));
  const ownPoByCharge = new Map<number, FulfillmentPoItem[]>();
  const poById = new Map<number, FulfillmentPoItem>();
  for (const p of input.poItems) {
    poById.set(p.id, p);
    if (p.chargeID != null && chargeIds.has(p.chargeID)) {
      const list = ownPoByCharge.get(p.chargeID) ?? [];
      list.push(p);
      ownPoByCharge.set(p.chargeID, list);
    }
  }
  for (const p of input.otherPoItems ?? []) if (!poById.has(p.id)) poById.set(p.id, p);

  /** Which charge a stocked item belongs to, if any. */
  const ownerOf = (s: FulfillmentStockedItem): { chargeId: number; linkedBy: 'charge' | 'purchase_order_item'; parentType: ChargeParentType | null; parentId: number | null } | null => {
    const d = directChargeOf(s);
    if (d) return { chargeId: d.chargeId, linkedBy: 'charge', parentType: d.parentType, parentId: null };
    if (s.purchaseOrderItemID != null) {
      const po = poById.get(s.purchaseOrderItemID);
      if (po?.chargeID != null) {
        const parentType: ChargeParentType | null = po.ticketID != null ? 'ticket' : po.projectID != null ? 'project' : po.contractID != null ? 'contract' : null;
        return { chargeId: po.chargeID, linkedBy: 'purchase_order_item', parentType, parentId: po.ticketID ?? po.projectID ?? po.contractID ?? null };
      }
    }
    return null;
  };

  const invByProduct = new Map<number, FulfillmentInvProduct[]>();
  for (const p of input.invProducts) {
    if (p.productID == null) continue;
    const list = invByProduct.get(p.productID) ?? [];
    list.push(p);
    invByProduct.set(p.productID, list);
  }

  const out: ChargeFulfillment[] = [];
  for (const c of input.charges) {
    const product = c.productID != null ? input.products[String(c.productID)] : undefined;
    const required = Math.max(0, n(c.unitQuantity));
    const warnings: string[] = [];

    const allocations: Allocation[] = [];
    const holds: OtherChargeHold[] = [];
    const productInv = c.productID != null ? new Set((invByProduct.get(c.productID) ?? []).map((p) => p.id)) : new Set<number>();
    for (const s of input.stockedItems) {
      const owner = ownerOf(s);
      if (owner && owner.chargeId === c.id) {
        const loc = locOf(input.locations, s.currentInventoryLocationID);
        allocations.push({
          stockedItemId: s.id,
          inventoryProductId: s.inventoryProductID ?? null,
          location: loc,
          status: stockedStatus(s),
          linkedBy: owner.linkedBy,
          serialNumber: s.serialNumber || null,
          reserved: n(s.reservedUnits), picked: n(s.pickedUnits), delivered: n(s.deliveredUnits),
          removed: n(s.removedUnits), onHand: n(s.onHandUnits),
          purchaseOrderId: s.purchaseOrderID ?? null,
          purchaseOrderItemId: s.purchaseOrderItemID ?? null,
          receivingId: s.purchaseOrderItemReceivingID ?? null,
          pickedOrRemovedAt: s.pickedRemovedDateTime ?? null,
          pickedOrRemovedBy: s.pickedRemovedByResourceID ?? null,
        });
      } else if (s.inventoryProductID != null && productInv.has(s.inventoryProductID) && (n(s.pickedUnits) > 0 || n(s.reservedUnits) > 0)) {
        holds.push({
          stockedItemId: s.id,
          location: locOf(input.locations, s.currentInventoryLocationID).name,
          status: stockedStatus(s),
          units: n(s.pickedUnits) + n(s.reservedUnits),
          heldFor: owner ? { chargeId: owner.chargeId, parentType: owner.parentType, parentId: owner.parentId } : null,
        });
      }
    }

    const reserved = allocations.reduce((a, x) => a + x.reserved, 0);
    const picked = allocations.reduce((a, x) => a + x.picked, 0);
    const delivered = allocations.reduce((a, x) => a + x.delivered, 0);

    const ownPo = ownPoByCharge.get(c.id) ?? [];
    const poItems = ownPo.map((p) => ({
      id: p.id,
      purchaseOrderId: p.orderID ?? null,
      quantity: n(p.quantity),
      received: n(input.receivedByPoItem?.[String(p.id)]),
      salesOrderId: p.salesOrderID ?? null,
      locationId: p.inventoryLocationID ?? null,
    }));
    const onOrder = poItems.reduce((a, p) => a + Math.max(0, p.quantity - p.received), 0);
    const remaining = Math.max(0, required - delivered - picked - reserved);

    const stock: StockAtLocation[] = (c.productID != null ? invByProduct.get(c.productID) ?? [] : []).map((p) => {
      const loc = locOf(input.locations, p.inventoryLocationID);
      return {
        inventoryProductId: p.id, locationId: loc.id, location: loc.name, locationType: loc.type,
        onHand: n(p.onHandUnits), available: n(p.availableUnits), reserved: n(p.reservedUnits),
        picked: n(p.pickedUnits), onOrder: n(p.unitsOnOrder),
      };
    });
    const freeStock = stock.reduce((a, s) => a + s.available, 0);

    const nonStock = isNonStockCharge(c, product);
    let state: FulfillmentState;
    if (c.status === 8) state = 'canceled';
    else if (required > 0 && delivered >= required) state = 'delivered';
    else if (nonStock && allocations.length === 0) state = 'non_stock';
    else if (required > 0 && remaining === 0) state = 'ready_to_deliver';
    else if (picked + reserved > 0) state = 'partially_picked';
    else if (onOrder > 0) state = 'on_order';
    else if (freeStock > 0) state = 'fulfill_from_stock';
    else state = 'needs_purchase';

    // ---- warnings: the cases a person must not get wrong ----
    const unattributed = holds.filter((h) => !h.heldFor).reduce((a, h) => a + h.units, 0);
    const otherHeld = holds.filter((h) => h.heldFor).reduce((a, h) => a + h.units, 0);
    // Finished lines (delivered / canceled) list holds but don't warn about them.
    const open = state !== 'delivered' && state !== 'canceled';
    if (open && otherHeld > 0) {
      const names = holds.filter((h) => h.heldFor).map((h) => `stocked item ${h.stockedItemId} → charge ${h.heldFor!.chargeId}${h.heldFor!.parentId != null ? ` (${h.heldFor!.parentType} ${h.heldFor!.parentId})` : ''}`);
      warnings.push(`${otherHeld} picked/reserved unit(s) of this product belong to OTHER charges (${names.join('; ')}). Don't reuse them for this charge.`);
    }
    if (open && unattributed > 0) warnings.push(`${unattributed} picked/reserved unit(s) of this product name no charge or PO item; Autotask doesn't say whose they are. Check in Autotask before using them.`);
    if (open && c.isBilled) warnings.push('The charge is already billed: fulfilling it changes stock and status, not the invoice.');
    if (open && c.parentComplete && state !== 'non_stock') warnings.push(`The ${c.parentType} is Complete: the work is done, so these goods were most likely used from stock or bought outside Autotask. Don't order them; record how they were supplied.`);
    if (nonStock) warnings.push('Generic / miscellaneous product: its stock counts are not trustworthy and it is usually not an inventory requirement.');
    if (c.status === 6 && state !== 'ready_to_deliver' && state !== 'delivered') warnings.push(`The charge says "${CHARGE_STATUS[6]}" but no stock is allocated to it.`);
    if (c.status === 7 && state !== 'delivered') warnings.push(`The charge says "${CHARGE_STATUS[7]}" but no delivered stock names it (delivered before inventory tracking, or delivered without inventory).`);
    for (const a of allocations) {
      if (a.location.type === 'warehouse' && (a.picked > 0 || a.reserved > 0)) {
        warnings.push(`Stocked item ${a.stockedItemId} is ${a.status.toLowerCase()} at ${a.location.name ?? `location ${a.location.id}`} (a warehouse). If a technician holds it, Autotask doesn't record that; delivering it still closes it out.`);
      }
    }
    if (stock.length > 0 && allocations.length === 0 && state === 'needs_purchase') {
      const picks = stock.reduce((a, s) => a + s.picked + s.reserved, 0);
      if (picks > 0) warnings.push(`The product shows ${picks} picked/reserved unit(s) in total, but none belong to this charge.`);
    }

    const parentLabel = c.parentType === 'ticket' ? 'ticket' : c.parentType === 'project' ? 'project' : 'contract';
    const where = `In Autotask, open the ${parentLabel}'s Charges, charge "${c.name ?? c.id}"`;
    let manualStep: string | null = null;
    switch (state) {
      case 'ready_to_deliver': {
        const ids = allocations.filter((a) => a.picked + a.reserved > 0).map((a) => a.stockedItemId);
        manualStep = `${where}: Deliver/Ship it. The units picked for it are stocked item(s) ${ids.join(', ')}.`;
        break;
      }
      case 'partially_picked':
        manualStep = `${where}: pick the remaining ${remaining} unit(s) (or deliver the ${picked + reserved} already picked and leave the rest open).`;
        break;
      case 'fulfill_from_stock': {
        const best = stock.filter((s) => s.available > 0).sort((x, y) => y.available - x.available)[0];
        const short = Math.max(0, remaining - freeStock);
        manualStep = short > 0
          ? `${where}: only ${freeStock} of ${remaining} are in stock${best ? ` (${best.available} at ${best.location ?? `location ${best.locationId}`})` : ''}. Pick those, then order or receive the other ${short} before Deliver/Ship.`
          : `${where}: Pick ${remaining} from inventory${best ? ` (${best.available} available at ${best.location ?? `location ${best.locationId}`})` : ''}, then Deliver/Ship.`;
        break;
      }
      case 'on_order':
        manualStep = `Receive purchase order ${poItems.map((p) => p.purchaseOrderId).filter((x) => x != null).join(', ')} when the goods arrive; receiving picks the stock for this charge, then Deliver/Ship it.`;
        break;
      case 'needs_purchase':
        manualStep = c.parentComplete
          ? `The ${c.parentType} is Complete, so don't order this. If the goods were used, record where they came from: a purchase order for the charge received at the location that supplied them (receiving picks them), then Deliver/Ship. If they weren't used, take the line off with the person who owns the billing.`
          : `Nothing is in stock or on order for this charge. If it was bought outside Autotask (for example drop-shipped to a technician), receive it into inventory first (a purchase order for the charge, or add stock at the location holding it), then Pick and Deliver/Ship. Otherwise it still needs ordering.`;
        break;
      case 'non_stock': {
        const service = isServiceCharge(c, product);
        const flagged = !!product?.doesNotRequireProcurement;
        const specific = !service && !flagged && product?.name && c.name && c.name.trim().toLowerCase() !== product.name.trim().toLowerCase()
          && !GENERIC.test(c.name);
        if (service && product && !flagged) {
          manualStep = `Labour / travel / fee, not a physical item, but the product "${product.name ?? product.id}" is marked as needing procurement, so its charges land on the order sheet. Fix the product: tick "does not require procurement" (autotask_update_product, doesNotRequireProcurement: true) so new charges skip it. This charge's status is read-only in the API; settle it in Autotask.`;
        } else if (specific) {
          manualStep = `Not tracked in inventory, but the charge names a specific item ("${c.name}") under the generic product "${product!.name}": it may still need buying outside inventory. Check with purchasing.`;
        } else {
          manualStep = 'Not an inventory requirement: leave it, or settle it outside inventory.';
        }
        break;
      }
      default:
        manualStep = null;
    }

    out.push({
      charge: {
        id: c.id, parentType: c.parentType, parentId: c.parentId ?? null, name: c.name ?? null,
        productId: c.productID ?? null, sku: product?.sku ?? null,
        status: c.status != null ? CHARGE_STATUS[c.status] ?? String(c.status) : 'Unknown', statusId: c.status ?? null,
        isBilled: !!c.isBilled, customerPo: c.purchaseOrderNumber || null, internalPo: c.internalPurchaseOrderNumber || null,
      },
      quantities: { required, reserved, picked, delivered, onOrder, remaining },
      state,
      allocations,
      purchaseOrderItems: poItems,
      stock,
      heldForOtherCharges: holds,
      warnings,
      manualStep,
    });
  }
  return out;
}

export function summarizeFulfillment(rows: ChargeFulfillment[]): Record<FulfillmentState, number> & { total: number } {
  const s = { delivered: 0, ready_to_deliver: 0, partially_picked: 0, on_order: 0, fulfill_from_stock: 0, needs_purchase: 0, non_stock: 0, canceled: 0, total: rows.length };
  for (const r of rows) s[r.state]++;
  return s;
}

/** One backlog line without the per-location stock and hold lists (they make 1000-line results huge). */
export function compactFulfillment(r: ChargeFulfillment) {
  return {
    chargeId: r.charge.id, parentType: r.charge.parentType, parentId: r.charge.parentId, name: r.charge.name,
    sku: r.charge.sku, chargeStatus: r.charge.status, isBilled: r.charge.isBilled, customerPo: r.charge.customerPo,
    state: r.state, quantities: r.quantities,
    allocatedStockedItems: r.allocations.map((a) => a.stockedItemId),
    heldForOtherCharges: r.heldForOtherCharges.filter((h) => h.heldFor).length,
    warnings: r.warnings, manualStep: r.manualStep,
  };
}

/** Why the write tools in the request don't exist: returned with every result so callers don't improvise. */
export const FULFILLMENT_WRITE_LIMIT =
  "Through Autotask's REST API a charge can only be ordered (a purchase order item for the charge) and received (which picks the stock for that charge). " +
  'There is no reserve, no pick from shelf stock, no unpick, and no delivery: a charge\'s status and a stocked item\'s charge link are read-only, and a Delivered status is refused for non-serialized products. ' +
  'These tools only report the state and the step left; delivery is done by a person in Autotask. ' +
  "Don't substitute a stock write-down (remove stock) or a charge edit: that changes the counts without recording a fulfilment.";
