---
title: Purchasing backlog & fulfillment
description: Which product charges really need buying, which only need delivering, and whose picked stock is whose. Read-only, because Autotask's API can't pick or deliver.
---

A purchasing export lists every product charge still marked *Need to Order*, *On Order* or *Ready to
Deliver/Ship*. Many of those lines aren't real purchasing needs. The stock may already be picked for the
charge and only waiting for delivery, or it may be sitting on the shelf.

Two read-only tools sort them out:

- `autotask_reconcile_charge_fulfillment` goes through the whole backlog, or one ticket, project or list of
  charges. It sorts every line into a state and gives the step that's left.
- `autotask_get_charge_inventory_allocations` gives the full view of a few charges: each stocked item, its
  location, serial number, purchase order and receipt.

Both tools read Autotask live (never the mirror), because people use them right before they change stock.

## Whose stock is it?

An inventory product's *picked* count doesn't say which charge the picks are for. When two tickets bought
the same part, one inventory product holds both picks. PSArelay counts a unit for a charge only when either:

1. the stocked item names the charge (`ticketChargeID` / `projectChargeID`), which Autotask sets when stock
   is picked or delivered against it; or
2. the stocked item was received on the purchase-order item bought for the charge
   (`PurchaseOrderItems.chargeID`). Stock that was picked on receipt carries only that PO item.

Picked or reserved stock of the same product that belongs to another charge is listed under
`heldForOtherCharges`, together with that charge and its ticket. Don't reuse it.

## States

| State | Meaning | Step left in Autotask |
| --- | --- | --- |
| `ready_to_deliver` | Every outstanding unit is picked or reserved for this charge | Deliver/Ship the charge |
| `partially_picked` | Some units are picked for it, more are needed | Pick the rest, or deliver what's picked |
| `on_order` | A purchase order item for the charge isn't fully received | Receive the PO, then deliver |
| `fulfill_from_stock` | Nothing allocated yet, but free stock exists | Pick from the named location, then deliver |
| `needs_purchase` | Nothing in stock, on order or allocated | Order it. If it was bought outside Autotask (drop-shipped to a tech, say), record it with a purchase order for the charge and receive that at the tech's location: receiving picks it for the charge. Then deliver |
| `non_stock` | Labour, travel or a fee; a product marked *does not require procurement*; or a generic / miscellaneous product | Not an inventory requirement. When a labour or fee product is marked as needing procurement, the step names it: tick *does not require procurement* on the product so new charges stop landing on the order sheet. A generic charge that names a specific item is flagged |
| `delivered`, `canceled` | Done | Nothing |

Warnings point out the cases that are easy to get wrong:

- picks that belong to another charge;
- picks that name no charge;
- a charge that's already billed;
- stock picked at a warehouse when a technician holds it;
- a line on a **Complete** ticket or project. The work is done, so the goods were most likely used from
  stock or bought outside Autotask. Don't order them: record how they were supplied.

When stock covers only part of a line, the step says how many to pick and how many are still short.

## What the API can and can't do

These were tested live on a real pair of charges:

| Step | Through the API? |
| --- | --- |
| Order against a charge | **Yes.** A purchase order with an item whose `chargeID` is the charge |
| Receive, which picks the stock | **Yes.** Receiving that item puts the stock at the item's location, already picked for the charge, and the charge moves to *Ready to Deliver/Ship* |
| Pick from stock already on the shelf | No |
| Reserve, unpick | No |
| Deliver / ship | **No.** A charge's status is read-only, and setting a stocked item to *Delivered* is refused for non-serialized products |

So delivery is always done by a person in Autotask, on the ticket's or project's **Charges** tab. These two
tools never change anything. Every result carries `writeLimit`, which tells the assistant not to fake a
fulfillment with a stock write-down or a charge edit: that changes the counts but records no fulfillment.

## Examples

- *"Which lines in the purchasing backlog don't really need buying?"* →
  `autotask_reconcile_charge_fulfillment`. Returns compact lines; filter with `states`, or use `since` to
  skip old lines.
- *"Is the stock on hand for T20260101.0042's charges actually theirs?"* →
  `autotask_get_charge_inventory_allocations` with `ticketId`.
