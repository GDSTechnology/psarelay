---
title: Autotask permissions
description: Everything PSArelay needs in Autotask, the API user, its security level and each person's level, and how to check it.
---

PSArelay works through **one Autotask API user**, and every person who signs in from an AI client works **as
themselves** through it (Autotask impersonation). If any of the settings below is missing, Autotask refuses with
"The logged in Resource does not have the adequate permissions…", and it doesn't say which setting is missing.
Set up all three parts once.

:::tip[Check it]
Console → **Setup** → **Run check**. *Modules* reads one record of every type below as the API user. *Acting as
people* reads tickets, ticket notes and time entries as you, so link your console user to your Autotask user first
(console → **Users**). Writes can't be checked without writing, so the Add / Edit boxes below still need to be ticked by
hand.
:::

## 1. The API user

Autotask → **Admin → Account Settings & Users → Resources → New**:

- **License type**: *API User* (no seat cost).
- **Security level**: a **copy of *API User (system)*** (see part 2). Don't use the built-in level itself.
- **API tracking identifier**: an integration code (`AUTOTASK_INTEGRATION_CODE`). Username and secret go in
  `AUTOTASK_USERNAME` / `AUTOTASK_SECRET`.

Everything else that calls PSArelay with an integration key (n8n, ticket bots, cron, other systems) runs **as this API
user**, so its level decides what those integrations can do too.

## 2. The API user's security level

**Admin → Account Settings & Users → Security Levels → *API User (system)* → Copy**, give it a name (for example
*API - PSArelay*), then open the copy:

1. **Keep every module permission the copy came with.** *API User (system)* has full access to Contracts, CRM,
   Inventory, Projects, Service Desk, Timesheets, Reports and Admin. PSArelay's modules need them (table below).
2. **Web Services API → *Can login to Web Services API***: ticked.
3. **Web Services API → Resource Impersonation**: tick **View (Query), Add and Edit (Update)** on every row, and
   **Delete** wherever it is offered. At least these rows are needed:

   | Section | Rows |
   |---|---|
   | Service Desk | Tickets, Ticket Notes, Service Calls |
   | Other/Shared | Time Entries, Attachments |
   | CRM | Accounts, Contact, Notes, To-Dos, Configuration Items & Subscriptions |
   | Projects | Projects, Project Notes, Task Notes |

   Ticking all of them gives nobody extra rights. A person working through PSArelay can still only do what **their
   own** security level allows (part 3). The built-in *API User (system)* level has none of these ticked and can't be
   edited, which is why you need the copy.
4. **Other → Webhooks → Can create Webhooks**: ticked, with **Maximum number of Webhooks** filled in. Webhooks
   are how Autotask tells PSArelay and the systems behind it (n8n, ticket bots) about changes as they happen.
   Autotask allows them for Tickets, Ticket Notes, Companies, Contacts and Configuration Items. Without this box the
   API user can't even *list* webhooks: `autotask_search_webhooks` and `autotask_create_webhook` get "does not have
   the adequate permissions". It's off by default on every level, *API User (system)* included.
   - **How many**: each receiver needs one webhook per record type it follows, so up to 5 per system that listens.
     Autotask counts the webhooks this level may *create*, and some integration guides say the count is over the
     account's lifetime: a webhook you delete and recreate may still use up one. Leave plenty of headroom; **50**
     (Autotask's usual default) suits most setups. Raise it before it runs out, not after.
   - Set `AUTOTASK_WEBHOOK_SECRET` so new webhooks are signed. The API user's own changes are excluded
     automatically, so PSArelay's writes don't trigger its own webhooks again.
5. **Contact Impersonation** and **Can approve / reject Time Off Requests (using impersonation)**: not needed.

Save, then give the copy to the API user: on the level's **Resources** tab, or **Resources → the API user →
Security Level**.

## 3. Each person's security level

Each person who signs in from ChatGPT, Claude, Copilot or another client works as their own Autotask user. Their own
security level must:

- **allow the action itself**: for example Service Desk → Tickets *Add*, Ticket Notes, Projects → *Can enter time on*.
  Entering, changing or deleting someone else's time also follows Autotask's **Proxy Time Entry** setting;
- under **Web Services API**, tick **Allow impersonation of resources with this security level**. It's off by default
  on every level.

Licence type doesn't matter: Autotask checks the security level.

Then link the person in the console (**Users → Autotask user → Link**). See [Connect your AI](/guides/connect/).

## What each module reads and writes

The API user's level must allow these. *Setup* probes the reads; the writes it lists can't be probed.

| Module | Records | Needs |
|---|---|---|
| Service desk & time | Tickets | read, create, update |
| | TicketNotes | read, create |
| | TimeEntries | read, create, update |
| | Companies | read, update |
| | Contacts | read, create, update |
| | Resources, Projects, Tasks, ConfigurationItems, ServiceCalls, CompanyToDos | read |
| Contracts & financial | Contracts | read, create, update |
| | ContractServices | read, update |
| | ContractCharges | read, create |
| | ContractServiceUnits, Services, BillingCodes, Quotes, Opportunities | read |
| Billing & reports | TicketCharges | read, create |
| | BillingItems, Invoices, ProjectCharges | read |
| Vendor billing reconciliation | Products, Services | read, create, update |
| | ContractServices | read, update |
| Merges & bulk cleanup | Companies, Contacts | read, update |
| Commerce (orders) | Companies, Contacts, Contracts, Tickets, TicketCharges | read, create |
| | BillingItems, Invoices | read |

## Other Autotask settings

- **API limits**: 10,000 calls an hour per Autotask database, shared by every integration. See
  [Throttling](/guides/throttling/).
- **Workflow rules** run on API changes as they do on changes in the UI. Notifications that should go out when
  PSArelay changes something belong in a workflow rule. See [Customer notifications](/guides/notifications/).
