# Inventory fulfillment: what the Autotask API can and can't do

Checked live on 2026-12-17 against the tenant's REST API (the published endpoint list, about 2,000 paths, and
`entityInformation/fields`). Read-only: nothing was written.

## Can't be done through the API

| Request | API support | Why |
| --- | --- | --- |
| Reserve stock against a charge | **None** | No endpoint. `InventoryStockedItems.ticketChargeID` / `projectChargeID` / `contractChargeID` are read-only |
| Pick stock against a charge | **None** | No endpoint; same read-only links |
| Deliver / ship a charge | **None** | No endpoint. `TicketCharges.status` / `ProjectCharges.status` are read-only |
| Unpick / undeliver | **None** | No endpoint |

The stock endpoints the API does have are `InventoryProducts/{id}/StockedItemsAdd`, `StockedItemsRemove`
(a write-down) and `StockedItemsTransfer`, plus `InventoryTransfers`. None of them records a fulfillment
against a charge. Using them to fake one would make the counts look right while leaving the charge open
and the inventory history wrong.

`InventoryStockedItems.statusID` (1 Available, 2 Picked, 3 Reserved, 4 Delivered, 5 Removed) is marked
writable in the field list, through `PUT/PATCH /InventoryProducts/{id}/StockedItems`. Autotask's
documentation page for that entity returns 404, and nothing says that changing it performs a delivery or
touches the charge. It was **not** tried. Testing it needs a throwaway product and charge, and the user's go-ahead.

## Can be done (read-only), and is built

`autotask_get_charge_inventory_allocations` and `autotask_reconcile_charge_fulfillment`
(`src/utils/charge-fulfillment.ts`, `AutotaskService.getChargeFulfillment`). See the website guide
*Purchasing backlog & fulfillment*.

A stocked item belongs to a charge when:

1. it names the charge (`ticketChargeID` / `projectChargeID` / `contractChargeID`). Autotask sets this when
   stock is picked or delivered against the charge in the UI; or
2. it was received on the PO item bought for the charge: `PurchaseOrderItems.chargeID` (plus `ticketID` /
   `projectID` / `salesOrderID`) → `InventoryStockedItems.purchaseOrderItemID`. Stock picked on receipt
   carries **no** charge id and **no** `statusID`. Of 277 stocked items with picked units, 94 named a
   charge and 183 had only the PO item.

## What the first live case showed

A ticket had three charges marked for fulfillment: an SFP and two cables. The inventory products showed
picked units for all three. When the picks were traced:

- **SFP:** its picked unit came from the PO item bought for *this* charge, so only Deliver/Ship was left.
- **Both cables:** the picked units came from PO items bought for the *same products on another ticket*
  of the same customer. Those charges were still open. Reusing the picks would have closed the wrong
  charges and left the other ticket short. These two charges had nothing in stock or on order: the
  drop-shipped goods had never been received into Autotask.

Aggregate picked counts are not proof of ownership.

## Backlog shape (same day)

The backlog holds 1,061 product charges in Need to Order, On Order or Ready to Deliver. Ready to Deliver
also holds about 1,600 product-less charges (fees, misc lines going back to 2014), so the backlog
includes product charges only. Breakdown: 210 ready to deliver, 1 partly picked, 83 on order, 109 can come
from stock, 241 need purchasing, 415 non-stock (mostly the generic "Misc Hard" product), and 2 delivered.
A full run takes about 27 s.
