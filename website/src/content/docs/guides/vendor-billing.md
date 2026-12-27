---
title: Vendor billing reconciliation
description: Compare what vendors charge you with what your Autotask contracts bill, find the losses, and fix them with reviewed plans.
---

The vendor-billing tools answer a question that otherwise takes days of opening contracts: **are we billing
customers for everything the vendor charges us — and at the right price?** Pax8 is the first vendor adapter.

## The flow

1. **Import** vendor invoices (`autotask_vendor_import_invoice`, or a scheduled `autotask_vendor_sync`). Every line
   is kept with its charge class and cadence. Nothing in Autotask changes.
2. **Map** vendor customers and SKUs to Autotask companies and products; suggestions come with evidence.
3. **Reconcile** (`autotask_reconcile_vendor_to_autotask`): per customer and product — billed correctly, not billed,
   quantity differs, priced under cost, unlinked service — confirmed against posted billing items, not just contract
   prices.
4. **Price** with a policy (`autotask_vendor_pricing_policy`): e.g. vendor list price plus a percentage, with a
   margin floor when list is below cost.
5. **Fix** with change plans: price adjustments, missing contract lines, back-bills — each reviewed by hash before
   execution, with customer **price-change notices** recorded before customer-facing changes run.
6. **Before invoicing**, `autotask_billing_preinvoice_check` catches duplicates and gaps; exceptions get an
   outcome (absorbed, billed elsewhere, fix planned), an owner and a due date, and the monitor flags overdue ones.

Full details: [docs/VENDOR_BILLING.md](https://github.com/GDSTechnology/psarelay/blob/main/docs/VENDOR_BILLING.md).

## Change a price or a quantity on a running contract

- **One line:** "Change the price of this line to 125 from the next open period." `autotask_adjust_contract_service_price`
  first shows every billing period with its old and new price. It writes only after you approve, then reads every period back.
- **A service for all customers:** "Raise this service by 5% from January 1." `autotask_bulk_adjust_service_price` makes a plan
  with numbered rows. Approve all or some, and run one row first.
- **Quantity:** "Set this line to 12 units from March 1." `autotask_contract_plan_quantity` makes a plan. More units inside a
  billing period cost a part charge, which it tells you first. Fewer start with the next open period and are never credited; for
  units still in a term it asks how the rest is charged.

A period that is already posted is refused, with its invoice. Choose `postedPeriods: "correct"` to change the price from
that date anyway; the original invoice stays as it is, and you are told the difference. Autotask may not bill that difference for
a price change, so check Approve & Post and bill it separately when it is not there. A quantity change does get one charge or
credit for each posted period.

**Accounting is told.** The correction waits in Approve & Post until someone posts it. So when any tool changes a contract in
months that are already posted, your accounting person gets a To-Do on that customer to run Approve & Post again, and an alert
goes out. Set the person in the console under **Settings → Accounting person**, and tick *Approve & Post has to run again* on a
channel under **Notifications**. Changes to open months tell nobody.
