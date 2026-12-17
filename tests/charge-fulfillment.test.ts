// Charge fulfillment: which stock belongs to which charge. Pure — no tenant.
// The fixture mirrors a real case (2026-12-17): two tickets bought the same products;
// the picked units on the shared inventory products belonged to the OTHER ticket.

import { computeChargeFulfillment, summarizeFulfillment, isNonStockCharge, compactFulfillment, FULFILLMENT_WRITE_LIMIT } from '../src/utils/charge-fulfillment';

const locations = {
  '3': { id: 3, locationName: 'Office - Warehouse', resourceID: null },
  '27': { id: 27, locationName: 'RESOURCE: Test Tech', resourceID: 900 },
};
const products = {
  '100': { id: 100, name: 'Copper SFP', sku: 'SFP-T' },
  '200': { id: 200, name: 'Patch cables', sku: 'PC6A' },
  '300': { id: 300, name: 'Miscellaneous Hardware', sku: 'MISC' },
  '400': { id: 400, name: 'Switch', sku: 'SW-24' },
  '500': { id: 500, name: 'Access point', sku: 'AP-1' },
};

const T1 = 1000, T2 = 2000; // two tickets
const charges = [
  { id: 11, parentType: 'ticket' as const, parentId: T1, name: 'SFP-T', productID: 100, status: 6, isBilled: true, unitQuantity: 1, purchaseOrderNumber: 'CUST-PO' },
  { id: 12, parentType: 'ticket' as const, parentId: T1, name: 'PC6A', productID: 200, status: 3, isBilled: true, unitQuantity: 1 },
  { id: 13, parentType: 'ticket' as const, parentId: T1, name: 'Misc Hard', productID: 300, status: 3, isBilled: true, unitQuantity: 1 },
  { id: 14, parentType: 'ticket' as const, parentId: T1, name: 'SW-24', productID: 400, status: 7, isBilled: true, unitQuantity: 1 },
  { id: 15, parentType: 'ticket' as const, parentId: T1, name: 'AP-1', productID: 500, status: 4, isBilled: false, unitQuantity: 3 },
];
// PO items: 5249 bought for charge 11; 5290 bought for charge 22 on the OTHER ticket; 6000 for charge 15.
const poItems = [
  { id: 5249, orderID: 2126, chargeID: 11, ticketID: T1, productID: 100, quantity: 1, inventoryLocationID: 3, salesOrderID: 845 },
  { id: 6000, orderID: 2200, chargeID: 15, ticketID: T1, productID: 500, quantity: 3, inventoryLocationID: 3 },
];
const otherPoItems = [
  { id: 5248, orderID: 2126, chargeID: 21, ticketID: T2, productID: 100, quantity: 1 },
  { id: 5290, orderID: 2141, chargeID: 22, ticketID: T2, productID: 200, quantity: 1 },
];
const invProducts = [
  { id: 2833, productID: 100, inventoryLocationID: 3, onHandUnits: 5, availableUnits: 3, pickedUnits: 2, reservedUnits: 0 },
  { id: 5783, productID: 200, inventoryLocationID: 3, onHandUnits: 1, availableUnits: 0, pickedUnits: 1, reservedUnits: 0 },
  { id: 7000, productID: 500, inventoryLocationID: 3, onHandUnits: 0, availableUnits: 0, pickedUnits: 0, reservedUnits: 0, unitsOnOrder: 3 },
];
const stockedItems = [
  // picked on receipt of PO item 5249 → charge 11 (no charge id, no statusID)
  { id: 10801, inventoryProductID: 2833, currentInventoryLocationID: 3, purchaseOrderItemID: 5249, purchaseOrderID: 2126, onHandUnits: 1, pickedUnits: 1, parentStockedItemReceivedUnits: 1 },
  // picked for the other ticket's SFP charge
  { id: 10799, inventoryProductID: 2833, currentInventoryLocationID: 3, purchaseOrderItemID: 5248, onHandUnits: 1, pickedUnits: 1 },
  // picked for the other ticket's patch-cable charge
  { id: 11026, inventoryProductID: 5783, currentInventoryLocationID: 3, purchaseOrderItemID: 5290, onHandUnits: 1, pickedUnits: 1 },
  // delivered directly against charge 14
  { id: 10791, inventoryProductID: 5680, currentInventoryLocationID: 3, ticketChargeID: 14, statusID: 4, deliveredUnits: 1, serialNumber: 'Q3LR' },
];

const run = () => computeChargeFulfillment({ charges, poItems, otherPoItems, stockedItems, invProducts, locations, products, receivedByPoItem: { '5249': 1 } });
const byId = (id: number) => run().find((r) => r.charge.id === id)!;

describe('computeChargeFulfillment', () => {
  test('stock received on the PO item bought for the charge is its allocation: only delivery is left', () => {
    const r = byId(11);
    expect(r.state).toBe('ready_to_deliver');
    expect(r.allocations).toHaveLength(1);
    expect(r.allocations[0]).toMatchObject({ stockedItemId: 10801, linkedBy: 'purchase_order_item', picked: 1, status: 'Picked' });
    expect(r.quantities).toMatchObject({ required: 1, picked: 1, remaining: 0 });
    expect(r.manualStep).toMatch(/Deliver\/Ship.*10801/);
    expect(r.charge).toMatchObject({ customerPo: 'CUST-PO', isBilled: true, status: 'Ready to Deliver/Ship' });
    // the other ticket's pick of the same product is named, not counted
    expect(r.heldForOtherCharges).toEqual([expect.objectContaining({ stockedItemId: 10799, heldFor: { chargeId: 21, parentType: 'ticket', parentId: T2 } })]);
    expect(r.warnings.join(' ')).toMatch(/OTHER charges.*charge 21/);
    expect(r.warnings.join(' ')).toMatch(/warehouse/);
  });

  test('aggregate picks that belong to another charge are never counted', () => {
    const r = byId(12);
    expect(r.allocations).toHaveLength(0);
    expect(r.quantities).toMatchObject({ picked: 0, remaining: 1 });
    expect(r.state).toBe('needs_purchase');
    expect(r.heldForOtherCharges[0]!.heldFor!.chargeId).toBe(22);
    expect(r.manualStep).toMatch(/receive it into inventory first/);
  });

  test('generic / misc charge is non-stock', () => {
    expect(byId(13).state).toBe('non_stock');
    expect(isNonStockCharge({ id: 1, parentType: 'ticket', parentId: 1, productID: null })).toBe(true);
    expect(byId(13).manualStep).toMatch(/Not an inventory requirement/);
    const [named] = computeChargeFulfillment({
      charges: [{ id: 61, parentType: 'ticket', parentId: 1, name: 'Laptop dock', productID: 300, status: 3, unitQuantity: 1 }],
      poItems: [], stockedItems: [], invProducts: [], locations, products,
    });
    expect(named!.state).toBe('non_stock');
    expect(named!.manualStep).toMatch(/names a specific item \("Laptop dock"\).*may still need buying/);
  });

  test('stock delivered against the charge id', () => {
    const r = byId(14);
    expect(r.state).toBe('delivered');
    expect(r.allocations[0]).toMatchObject({ linkedBy: 'charge', serialNumber: 'Q3LR', delivered: 1 });
    expect(r.manualStep).toBeNull();
  });

  test('a PO item for the charge that is not received is on order', () => {
    const r = byId(15);
    expect(r.state).toBe('on_order');
    expect(r.quantities.onOrder).toBe(3);
    expect(r.manualStep).toMatch(/Receive purchase order 2200/);
  });

  test('partial pick and free stock', () => {
    const rows = computeChargeFulfillment({
      charges: [
        { id: 31, parentType: 'project', parentId: 5, name: 'AP-1', productID: 500, status: 3, unitQuantity: 3 },
        { id: 32, parentType: 'ticket', parentId: 6, name: 'SW-24', productID: 400, status: 3, unitQuantity: 2 },
      ],
      poItems: [], stockedItems: [
        { id: 1, inventoryProductID: 7000, currentInventoryLocationID: 27, projectChargeID: 31, statusID: 2, pickedUnits: 1, onHandUnits: 1 },
      ],
      invProducts: [
        { id: 7000, productID: 500, inventoryLocationID: 27, pickedUnits: 1 },
        { id: 8000, productID: 400, inventoryLocationID: 3, availableUnits: 4 },
      ],
      locations, products,
    });
    expect(rows[0]).toMatchObject({ state: 'partially_picked', quantities: { picked: 1, remaining: 2 } });
    expect(rows[0]!.allocations[0]!.location).toMatchObject({ type: 'resource', resourceId: 900 });
    expect(rows[1]).toMatchObject({ state: 'fulfill_from_stock' });
    expect(rows[1]!.manualStep).toMatch(/Pick 2 from inventory \(4 available at Office - Warehouse\)/);
  });

  test('canceled, and Ready-to-deliver with nothing allocated is flagged', () => {
    const rows = computeChargeFulfillment({
      charges: [
        { id: 41, parentType: 'ticket', parentId: 1, name: 'SW-24', productID: 400, status: 8, unitQuantity: 1 },
        { id: 42, parentType: 'ticket', parentId: 1, name: 'SW-24', productID: 400, status: 6, unitQuantity: 1 },
      ],
      poItems: [], stockedItems: [], invProducts: [], locations, products,
    });
    expect(rows[0]!.state).toBe('canceled');
    expect(rows[1]!.state).toBe('needs_purchase');
    expect(rows[1]!.warnings.join(' ')).toMatch(/no stock is allocated/);
  });

  test('finished lines list holds but carry no warnings about them', () => {
    const rows = computeChargeFulfillment({
      charges: [{ id: 51, parentType: 'ticket', parentId: 1, name: 'SFP-T', productID: 100, status: 7, isBilled: true, unitQuantity: 1 }],
      poItems: [], otherPoItems,
      stockedItems: [
        { id: 1, inventoryProductID: 2833, ticketChargeID: 51, statusID: 4, deliveredUnits: 1 },
        { id: 10799, inventoryProductID: 2833, purchaseOrderItemID: 5248, pickedUnits: 1 },
      ],
      invProducts, locations, products,
    });
    expect(rows[0]!.state).toBe('delivered');
    expect(rows[0]!.heldForOtherCharges).toHaveLength(1);
    expect(rows[0]!.warnings).toEqual([]);
  });

  test('compact line keeps state, quantities and the step', () => {
    const c = compactFulfillment(byId(11));
    expect(c).toMatchObject({ chargeId: 11, state: 'ready_to_deliver', allocatedStockedItems: [10801], heldForOtherCharges: 1 });
    expect(c).not.toHaveProperty('stock');
  });

  test('labour / travel / fee charges are not inventory: a product wrongly needing procurement is named', () => {
    const rows = computeChargeFulfillment({
      charges: [
        { id: 71, parentType: 'ticket', parentId: 1, name: 'CT - Travel Fee', productID: 700, status: 3, isBilled: true, unitQuantity: 1 },
        { id: 72, parentType: 'ticket', parentId: 1, name: 'Permit fee', productID: 701, status: 6, unitQuantity: 1 },
        { id: 73, parentType: 'ticket', parentId: 1, name: 'Rack shelf', productID: 702, status: 6, unitQuantity: 1 },
      ],
      poItems: [], stockedItems: [], invProducts: [], locations,
      products: {
        '700': { id: 700, name: 'CT - Travel Fee', sku: '', doesNotRequireProcurement: false },
        '701': { id: 701, name: 'Permit fee', sku: 'Permit fee', doesNotRequireProcurement: true },
        '702': { id: 702, name: 'Rack shelf', sku: 'RS-1', doesNotRequireProcurement: true },
      },
    });
    expect(rows.map((r) => r.state)).toEqual(['non_stock', 'non_stock', 'non_stock']);
    expect(rows[0]!.manualStep).toMatch(/Labour \/ travel \/ fee.*"CT - Travel Fee" is marked as needing procurement.*doesNotRequireProcurement: true/);
    expect(rows[1]!.manualStep).toMatch(/Not an inventory requirement/);
    expect(rows[2]!.manualStep).toMatch(/Not an inventory requirement/); // flagged by the product, not the name
    // a real product with "fee" only in a long description is NOT a service charge
    expect(isNonStockCharge({ id: 1, parentType: 'ticket', parentId: 1, name: 'SW-24', productID: 400, description: 'includes no setup fee' }, products['400'])).toBe(false);
  });

  test('found on a real purchasing sheet: QuoteWerks placeholder, short stock, Complete ticket', () => {
    const rows = computeChargeFulfillment({
      charges: [
        { id: 81, parentType: 'ticket', parentId: 9, name: 'QWGeneralProduct', productID: 800, status: 3, unitQuantity: 1 },
        { id: 82, parentType: 'ticket', parentId: 9, name: 'Cat6-Bulk-Per Foot', productID: 801, status: 3, unitQuantity: 800 },
        { id: 83, parentType: 'ticket', parentId: 9, name: 'SW-24', productID: 400, status: 3, unitQuantity: 1, isBilled: true, parentComplete: true },
      ],
      poItems: [], stockedItems: [], locations,
      invProducts: [
        { id: 8000, productID: 800, inventoryLocationID: 3, availableUnits: 200 },
        { id: 8001, productID: 801, inventoryLocationID: 3, availableUnits: 575 },
      ],
      products: { ...products, '800': { id: 800, name: 'QWGeneralProduct', sku: 'QWGeneralProduct' }, '801': { id: 801, name: 'Cat6-Bulk-Per Foot', sku: 'CAT6' } },
    });
    expect(rows[0]!.state).toBe('non_stock');
    expect(rows[1]!.state).toBe('fulfill_from_stock');
    expect(rows[1]!.manualStep).toMatch(/only 575 of 800 are in stock.*order or receive the other 225/);
    expect(rows[2]!.state).toBe('needs_purchase');
    expect(rows[2]!.manualStep).toMatch(/ticket is Complete, so don't order this/);
    expect(rows[2]!.warnings.join(' ')).toMatch(/ticket is Complete: the work is done/);
  });

  test('summary counts every state', () => {
    const s = summarizeFulfillment(run());
    expect(s).toMatchObject({ total: 5, ready_to_deliver: 1, needs_purchase: 1, non_stock: 1, delivered: 1, on_order: 1 });
  });

  test('the write limit tells callers not to fake fulfillment', () => {
    expect(FULFILLMENT_WRITE_LIMIT).toMatch(/no reserve, no pick from shelf stock, no unpick, and no delivery/);
    expect(FULFILLMENT_WRITE_LIMIT).toMatch(/write-down/);
  });
});
