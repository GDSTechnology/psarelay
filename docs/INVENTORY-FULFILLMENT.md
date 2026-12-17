# Inventory fulfillment: what the Autotask API can and can't do

Checked on 2026-12-17 against the tenant's REST API: the published endpoint list (about 2,000 paths),
`entityInformation`, and one real write test on two charges. That test was approved by the user.

## Summary

| Step | API | Evidence |
| --- | --- | --- |
| Order against a charge | **Yes** | `POST PurchaseOrders` + `POST PurchaseOrders/{id}/Items` with `chargeID` (a charge in Need to Order/Fulfill; one PO item per charge) |
| Cancel an order | Probably | `PurchaseOrders.status` is writable (5 = Canceled). Not tested |
| Receive, which picks for the charge | **Yes** | `POST PurchaseOrderItems/{id}/Receiving` with `quantityNowReceiving`. The PO must be Submitted (status 2) first |
| Pick from stock already on the shelf | **No** | No endpoint. `InventoryStockedItems.ticketChargeID` / `projectChargeID` are read-only |
| Reserve, unpick | **No** | No endpoint |
| Deliver / ship | **No** (non-serialized) | `TicketCharges.status` is read-only. `PATCH InventoryProducts/{id}/StockedItems` with `statusID: 4` is refused with "statusID [4] is invalid for the non-serialized Product". Serialized products are untested |

The other stock writes (`StockedItemsAdd`, `StockedItemsRemove` (a write-down), `StockedItemsTransfer`,
`InventoryTransfers`) don't record a fulfillment against a charge. Using them to fake one would make the
counts look right while leaving the charge open and the inventory history wrong.

## The live test

Two cable charges on one ticket, both billed and in *Need to Order/Fulfill*. The goods had been drop-shipped
to the technician and were never recorded in Autotask. Everything was done as the technician (impersonation):

1. Created PO 2178 (Submitted later) with one item per charge. Each item had `chargeID` set, quantity 1,
   the charge's unit cost, and the technician's own inventory location.
2. Set the PO to Submitted (status 2).
3. Received each item. Autotask created an inventory product at the technician's location and a stocked item
   per charge, **picked** (`pickedUnits` 1, no charge id, no `statusID`, only `purchaseOrderItemID`).
   It moved both charges to **Ready to Deliver/Ship** and the PO to Received Full.
4. Delivering by setting `statusID` 4 on the stocked item was refused (non-serialized).

Attribution: the PO records the technician as creator and PSArelay's API user as impersonator. But the
receipts (`receivedByResourceID`) and the charges' `statusLastModifiedBy` record **the API user**, not the
technician. Autotask doesn't apply impersonation to those.

## Ownership

A stocked item belongs to a charge when:

1. it names the charge (`ticketChargeID` / `projectChargeID` / `contractChargeID`), which Autotask sets
   when stock is picked or delivered against the charge in the UI; or
2. it was received on the PO item bought for the charge: `PurchaseOrderItems.chargeID` (plus `ticketID` /
   `projectID` / `salesOrderID`) → `InventoryStockedItems.purchaseOrderItemID`.

Stock picked on receipt has only the second link. Of 277 stocked items with picked units, 94 named a
charge and 183 had only the PO item. Aggregate picked counts on an inventory product are not proof of
ownership. On the same ticket, the picked units that seemed to match the two cable charges actually
belonged to the same products on another ticket.

## Not inventory

These count as `non_stock`:

- labour, travel and fees (judged by the product or charge name);
- products marked *does not require procurement* (484 backlog charges on the same day);
- generic catch-all products ("Misc Hard" and similar).

Some labour and fee products were marked as needing procurement (a travel fee, "Labor", "Labor 2"), so
their charges sat on the order sheet. The fix is on the product: set `doesNotRequireProcurement`. It
affects new charges only; an existing charge's status stays read-only.

## Built (read-only)

`autotask_get_charge_inventory_allocations` and `autotask_reconcile_charge_fulfillment`
(`src/utils/charge-fulfillment.ts`, `AutotaskService.getChargeFulfillment`). See the website guide
*Purchasing backlog & fulfillment*.
