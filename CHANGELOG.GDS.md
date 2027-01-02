# GDS Autotask MCP — Fork Changelog

This file records the GDS-specific divergence of this fork from upstream
(`WYRE-AI/autotask-mcp`). It is maintained by hand (the automated `CHANGELOG.md`
is managed by semantic-release) so the "what shipped and why" survives
independently of GitHub PR pages — e.g. after leaving the fork network.

Each entry lists the merge commit and the PR number. Brief section references
(§x.y) point at the GDS Autotask MCP Fork Implementation Brief.

Version numbers are the release tags. Entries from v6.31.0 to v6.36.0 were first written with guessed numbers
(up to v6.38.0) and were corrected on 2026-12-07; two merges whose push event GitHub dropped shipped in v6.31.0.

---

## Unreleased — A won deal moves to its closing stage

- **`autotask_close_opportunity` sets the closing stage of a won deal.** It changed the status, close date and probability but left the
  stage, so a won deal could still read "New Lead". The stage is found by label ("Closed Won", "Won", "Closed", also with a number, like
  "Stage 5 Closed"). A lost deal moves only when there is a lost stage. Without a match, or with two alike, the stage is left alone.
- The close message shows status, stage and reasons by name instead of by id, and no longer runs two sentences together.
- The headline of `autotask_report_sales_cycle` counts won deals whose project is still a proposal; they were only in the details.

## v6.58.0 — 2027-01-01 — Contracts as a scope source; proposal projects go live when the deal is won

- **Closing a won deal can create its project again.** The project type was sent as `type`, but Autotask's field is `projectType`, so
  the deal was closed and the project refused. This is the same mistake as #287, in `autotask_close_opportunity`.
- **A project planned before the win goes live (#46).** With `createProject: true`, a Proposal project linked to the opportunity becomes a
  Client project with its phases, tasks and dates, instead of being reported as "already there" and left a proposal. This also works when
  the deal was won elsewhere. With several proposals, `projectID` says which. Templates and baselines are no longer taken for the project.
- **`autotask_report_sales_cycle` finds won deals whose project is still a proposal** (`won_proposal_not_live`). An open proposal no longer
  counts as delivery, so a lost deal with one isn't flagged.
- **`autotask_extract_project_scope` reads a contract (#46):** description, estimated hours, charges, services and milestones, never
  amounts. With a quote as well, hours and items are counted once, from the quote.

## v6.57.0 — 2026-12-31 — One-call briefings; ticket devices and checklists done Autotask's way

PSArelay works directly with the Autotask REST API. It doesn't use or connect to Kaseya's MCP server. The briefing and some of the checks
below follow ideas from Kaseya's Apache-2.0 skills (credited in NOTICE); the code is our own.

- **`autotask_get_briefing`** (new, also in the short tool list): everything about one ticket, company, contact or device in one call, with
  what needs attention first (overdue, nobody assigned, open checklist items, no contract in force, a recurring fault, an ended warranty).
  `part` reads just a ticket's checklist, or its people and devices. A section that can't be read is named, never shown as "none".
  Contract services show the units of this period; prices only with `includePrices`.
- **Linking and unlinking extra devices on a ticket is fixed.** Both used a route that only reads; they are now written under the ticket. The
  device is checked first: active, of the ticket's own company, not there already, at most 100. No one had used it in production.
- **Checklist libraries use Autotask's own apply**, which adds all items at once. Checked first: inactive or empty library, more than 40
  items on the ticket, or a library that is already there (`repeat: true` adds it again). If Autotask refuses it and nothing was added,
  items are added one by one as before.
- **A contact of the parent company can be an additional contact** on a ticket. PSArelay refused it.
- **Checklist items can be marked important** when they are created or updated.
- **The docs, app descriptions and server instructions say what PSArelay is:** GDS Technology's own MCP server, direct to the Autotask REST
  API. Tool counts are current, and the sample `AUTOTASK_API_URL` in `docker-compose.yml` is a REST address (it was the old SOAP one).
  They also say who it is for, MSPs and IT professionals, and that connectors for other PSA platforms are being evaluated.

## v6.56.0 — 2026-12-31 — Open issues: project builds, Postgres restarts, statement-of-work sources

- **Building a new project from a plan works again (#287).** The project type was sent as `type`; Autotask's field is `projectType`, so
  every new project was refused. Cloning uses the same code, and now copies the source project's type.
- **A re-run says what is missing (#287).** The dry run of a build that already exists counted the whole plan ("would create 3 phases")
  although all of them were found. It now says "0 of 3 phases", and stops if the existing project can't be read.
- **A re-run always finds the first build.** The earlier project was looked up in the mirror, among the company's first 100 projects, with
  descriptions cut at 500 characters. Any of the three could build it twice. It is now read fresh and in full.
- **A Postgres restart no longer ends PSArelay (#305).** A connection in use when Postgres closed it raised an error nothing handled.
- **`autotask_extract_project_scope` reads its source (#46):** a PDF or Word document on an opportunity, or an Autotask quote. Products and
  charges become quantities and labor lines the quoted hours, without prices; optional lines are not counted.
- **Word documents (.docx) can be read** with `includeText` on `autotask_get_opportunity_attachment`, also inside a zip.
- **Security:** `uuid` (through `exceljs`) and development packages updated (#303).

## v6.55.1 — 2026-12-31 — Weekend dates, fixed price contracts, unlinking

- **Tasks no longer run past a project that ends on a weekend.** Autotask moves a task date on a Saturday or Sunday to Monday, and the
  project's end with it. A task without dates now ends on the Friday before; a weekend date you give is kept and pointed out.
- **Fixed price contracts can be created without estimated hours:** Autotask requires them, so 0 is sent (also for estimated cost).
- `autotask_link_milestone_to_task` says "Unlinked" when it removes a link, and leaves no stray space in the description.

## v6.55.0 — 2026-12-30 — Link milestones to tasks through the API

- **New: `autotask_link_milestone_to_task`.** Links contract milestones to the project task that releases them, moves them to another
  task, or unlinks them. Autotask's API can't show or set the link on its website, so the link is the `[MILESTONE-ID:n]` mark on the
  task. Dry run first.
- **Completing a task says which milestones Autotask moved to Ready to Bill** (`autotask_complete_task`, `autotask_update_task`,
  `autotask_close_meeting_task`), and warns when the task doesn't carry that milestone: it is linked on Autotask's website.
- Docs: milestones linked on Autotask's website, and what to check before merging or completing tasks. The low voltage template
  refers to tasks by name.
- `autotask_plan_project` drops numbers typed into titles ("1.1 Order equipment"), because Autotask numbers tasks itself. The build and
  extend tools now say so too.

## v6.54.0 — 2026-12-30 — Projects from blocks; a completed review releases the billing

- **New: `autotask_plan_project`.** Plans a low voltage project from the quote's hours and payment draws: one task per block of
  work, one Admin phase, dependency links, checklists, daily photos, and items sorted into in stock, to order, set up at the
  office and from the customer. It writes nothing and asks for what is missing. Template: docs/templates/low-voltage-project.md.
- **New: `autotask_get_project_progress`.** What can start, what is blocked and why, reviews, missing photos, and each payment
  draw from "waiting for work" to "paid" (before tax).
- **New: `autotask_release_project_billing`.** Moves the milestones of completed reviews to Ready to Bill, only when the work
  before them is complete and photographed. Dry run first.
- **New setting, off by default: Release project billing when a review is completed.** Does the same in the background, also for
  reviews completed on Autotask's website, with three new notifications (released, held back, reopened afterwards).
- **Not yet run live:** the milestone update itself. Guide: docs/PROJECTS.md.

## v6.53.0 — 2026-12-30 — Project task building works again; read the signed quote

- **Task dependencies can be written.** Autotask takes them only under the task that waits (`/Tasks/{successor}/Predecessors`);
  PSArelay used a top-level address, which is a 404. Adding, changing and removing are fixed, also in `extend_project`,
  `build_project_from_plan` and `clone_project`. The same fault is fixed for extra people on a task (which also need a role: the
  person's default one is used) and for updating a phase.
- **Plan tasks get a valid status.** `extend_project` and `build_project_from_plan` sent none, so Autotask refused every task. The
  default is now the tenant's "New", read from Autotask; `status` can be given per task or per plan, and the dry run refuses a
  status that is not active here.
- **Task dates default to the project's.** Without dates Autotask starts and ends a task today, so it was overdue the next day.
  The reply says which dates were used.
- **`autotask_get_field_info` works for tasks**, and answers an error instead of an empty list when it finds nothing. A failed
  read is no longer remembered until the next restart.
- **New: `autotask_search_opportunity_attachments` and `autotask_get_opportunity_attachment`**, which reads the text of a PDF, also
  inside an acceptance package (zip). `autotask_get_complete_project_context` lists them. Adds the `unpdf` library.
- **Not yet run live:** the writes. The addresses come from Autotask's own definition, and reading a link there works.

## v6.52.1 — 2026-12-28 — UDFs: what the first live read showed

- **Fields the API leaves out of records** (most likely multi-select) showed "0 records". They are now marked `notInApi`, without a
  count, and searching or setting one says why it can't be done. Rules on them were already listed.
- Site configuration UDFs are recognised (Autotask calls the type "Site_Config"), and `dataType` takes "text" and "number"
  (Autotask: "String", "Numeric").
- Reading all definitions, list values and rules now works live. Adding or changing a UDF, and setting values, is still untried live.

## v6.52.0 — 2026-12-28 — User-defined fields, and the workflow rules behind them

- **See every UDF** (`autotask_list_udfs`, `autotask_get_udf_usage`): all record types, list values, how many records use it, the
  rules and webhooks on it. Read fresh, so new fields are included.
- **Workflow rules that use or set UDFs** (`autotask_list_udf_rules`): Autotask has no API for rules, but writes the whole rule in a
  note when it runs on a ticket; those notes are read from the mirror. Rules that never ran there are not listed.
- **Work with them**: `autotask_find_by_udf`, `autotask_set_udf_value` (up to 50 records of any type; the preview names the
  workflow rules the change may start), `autotask_create_udf`, `autotask_update_udf`, `autotask_save_udf_list_value`. All writes
  preview first, and change only the named field.
- Values of protected and password fields are never shown. Guide: docs/UDFS.md.
- **Not yet run live:** reading the definitions and the three tools that add or change fields.

## v6.51.0 — 2026-12-27 — Change the price or quantity of a contract line; long reports count once

- **New `autotask_adjust_contract_service_price`**: a new price on one recurring line from a date, through the end of the contract,
  with the number of units unchanged. The dry run lists every billing period with its old and new price; the write needs that dry
  run's hash and is refused when the line changed since. Every period is read back, and one that kept the old price is changed
  too: a price correction made in Autotask had fixed one month and left the later ones. A posted period is refused with its
  invoice (`postedPeriods: "block"`), or changed anyway with its difference named (`"correct"`).
- **New `autotask_bulk_adjust_service_price`**: the same for a service on every active contract, as a plan with numbered rows to
  approve, one row first as a pilot. Flags a customer who has the service on two active contracts.
- **New `autotask_contract_plan_quantity`**: more or fewer units on a line. More inside a billing period asks first, with the
  amount Autotask prorates. Fewer starts with the next open period, so nothing is credited, and the rest of a term is charged.
- **Checked live on a test contract:** a price-only change reached every open period, a yearly line's last part period and months
  added later by extending the contract; units and cost stayed. On a month that was already
  posted Autotask accepts the change but leaves that month's record as it was. **Not proven:** that it bills the difference for
  a price change (for a quantity change, billing history shows one charge or credit per posted month). The tools say so: check
  Approve & Post, and bill the difference separately when it is not there.
- **Accounting is told when a change reaches months that are already posted.** Whatever tool made it (a price, a quantity, a change
  plan, a raw request), the accounting person gets a To-Do on that customer to run Approve & Post again, a new alert goes out, and
  the answer says so. Changes to open months tell nobody. **Set up once:** Settings → *Accounting person*, and tick *Approve &
  Post has to run again* on a notification channel.
- **Fixed: reports over more than 500 records counted the first 500 again and again** (block hours came out up to ten times too
  high). Autotask needs the record id to find the next page, and these reports didn't ask for it. The id is now always read.
  Block-hour usage, project labour, stock lookup for ticket materials, and the inventory reports were affected.
- **Fixed: configuration items could not be added.** They were sent to an address Autotask doesn't have.
- **Fixed: contracts refused without an estimated revenue.** 0 is sent when none is given (not on Recurring Service contracts).
- **Fixed: creating a contract failed without saying what to give.** Autotask needs to know whether time entries require a start and
  stop time; the tool now asks for it (`timeReportingRequiresStartAndStopTimes`).
- **Fixed: a new contract line's billing periods kept the catalog cost** instead of the cost that was given.
- **Fixed: reading notes, attachments, checklists and phases made one failing call first**, each time.
- **Fixed: a repeated dry run could answer the earlier one** within a conversation, instead of looking again.

## v6.50.0 — 2026-12-27 — Help inside the console

- **New: Help in the console.** All guides with a search, and a **Help for this page** link on every page. They are the same
  files docs.psarelay.app is built from, so both always match, and they describe the version that is running.
- **New guides:** First steps, Console pages one by one, and Troubleshooting (signing in, missing data, refused changes).
  *Connect your AI* now says what the sign-in checks and whose rights apply.

## v6.49.4 — 2026-12-27 — Open To-Dos, unassigned tickets and unapproved time come back

- **Fixed: "open only" To-Do searches always answered none.** Autotask returns nothing for "field equals null"; it has its own
  "not set" filter, which is used now. The same mistake is fixed for unassigned tickets and unapproved time entries: those were
  right from the local copy, but came back empty whenever the search went to Autotask directly.
- **Fixed: "approved" time entries returned every time entry** when the search went to Autotask directly, because Autotask ignores
  the filter that was used.

## v6.49.3 — 2026-12-27 — Lookups without a Confirm in Copilot

- **New `autotask_run_lookup`**: runs any read-only tool by name. On the short tool list, Microsoft 365 Copilot asked "Confirm"
  before every lookup that isn't an everyday tool, because `autotask_execute_tool` can also write. The new tool is marked
  read-only and refuses every tool that can change something, so writes keep their confirmation.
- `autotask_find_tools` says which of the two to use for each match (`runWith`).

## v6.49.2 — 2026-12-27 — Contract milestones, and Copilot / VS Code tool limits

- **Fixed: contract milestones could not be updated or created.** `autotask_update_contract_milestone` failed with a 405 and
  `autotask_create_contract_milestone` used an address that doesn't exist: Autotask writes milestones only under their
  contract (`/Contracts/{id}/Milestones`). Only the fields given are sent, and the reply shows before and after.
- Both take `statusName` ("Ready to Bill"). Before writing, they show the contract, milestone, amount and the change to
  approve. Setting a milestone to Billed by hand, and changing one that is already billed, are refused.
- **Copilot and VS Code start with the short tool list.** VS Code takes at most 128 tools in a request, and PSArelay offers more
  than 340. They now get about 35 everyday tools plus the search that finds the rest. `?tools=full` turns this off.

## v6.49.1 — 2026-12-27 — Updating contract services

- **Fixed: changing the cost or invoice text of a service on a contract** failed with a 405: Autotask accepts the update only
  under the contract. This affected `autotask_update_contract_service`, the last step of
  `autotask_create_contract_service` (the service itself was added), and the cost and wording rows of change plans.
- A service just added to a contract is read into the local copy on the next sync, not only at the hourly refresh.

## v6.49.0 — 2026-12-26 — Creating products, contacts, contracts and services

- **Fixed:** `autotask_create_product` failed with "Value does not exist for the required field productBillingCodeID":
  Autotask requires a billing code and the tool didn't offer it. Left out, it is now the code at least 80% of the active
  products in that category use (in a new category: of the catalog), and the reply names it. When they don't agree,
  nothing is created and the reply lists the choices.
- `autotask_create_product` / `autotask_update_product` accept `productBillingCodeID` and
  `doesNotRequireProcurement`; update also `defaultVendorID`. New products default to active and not serialized.
- **Fixed: adding a service to a contract** (`autotask_create_contract_service`) failed with a 404: Autotask only adds one
  through a service adjustment, which the tool now sends. It takes `units` and `effectiveDate`. The date is required once
  the contract has started, so nobody is back-billed by accident; dates outside the contract or already invoiced are
  refused, and so is a service that is already on it. Units and price are read back afterwards.
- **Mid-month changes say that they are prorated.** Adding a service on a date inside a billing month first answers the
  days and the approximate amount and needs `prorate: true`. Contract pricing plans mark each increase like that.
- **No part credit when a customer cancels or reduces early.** They pay the billing month out. In contract pricing plans a
  mid-month reduction, line end or price cut is blocked and names the next period start; `autotask_commerce_order`
  moves a mid-month (or past) date to the next period start. Before, a date given there also applied to cancellations.
- **A customer who leaves within their term is charged for the rest of it.** Reducing or cancelling a line before the
  contract ends now shows both amounts and waits for a choice (`termCharge`): `monthly` lets it bill until the contract
  ends, `final_charge` makes one charge and then ends the line. Applies to `autotask_commerce_order` and
  `autotask_pricing_build_change_plan`; services sold month to month are exempt.
- **Fixed: every tool that asks for confirmation now declares `confirm`.** Clients that send only declared fields could
  never approve those writes.
- **Fixed:** new contacts are active unless told otherwise; a Recurring Service contract gets a zero setup fee when none is
  given; a catalog service can be created with its billing period. Autotask refused all three.

## v6.48.0 — 2026-12-26 — Sign-in required from the internet

- **Security: calls to `/mcp` from the internet now need a sign-in or an access token.** Tokens were optional
  everywhere until an administrator turned on *Require an access token*, so on a public address anyone who knew it
  could call every tool as the API user. New setting **Settings → Security → Require sign-in from the internet**
  (`MCP_REQUIRE_TOKEN_OUTSIDE`), on by default when Postgres is on. Services on the private network are not affected,
  also behind a local proxy.
  **After updating:** a script that calls the public address without a token gets HTTP 401; give it one (Access page).
- **Fixed: Claude showed "No sign-in" when adding the connector,** because the server never asked for one.
- The Claude steps on **Connect** and in the guide now cover the sign-in method and the sign-in page.
- **API accounts that act for people (delegate tokens) now always write as the person they name.** Before, that needed
  `AUTOTASK_IMPERSONATION_MODE=caller`; without it the write went out as the API user. A person who can't be matched
  now gets a refusal instead.
- **Fixed: a signed-in person could delete someone else's time entry,** because every delete was sent as the entry's
  owner. It is now sent as the person, so Autotask's own rules (owner, Proxy Time Entry) decide. Automations without a
  person work as before.
- **Fixed:** tools that ask who is signed in did not see it: parts from "my van", *Acting as people* in the setup
  check, and the integration-alert tool, which must refuse people.

## v6.47.0 — 2026-12-24 — Direct Autotask calls become requests

- **Every request that goes straight to Autotask is now recorded with its reason and caller:** `raw_request` calls, and
  reads by normal tools or integration keys that the mirror could not answer (not mirrored, too old, unknown field,
  result too large …). Per hour, kept 90 days (migration 0037). Field names and
  Autotask's last error message only, never the values sent or the answers.
- **Console → Requests suggests what to do about them:** fix a tool, build one, extend the mirror, or switch a caller.
  One click adds a suggestion to the board. The hourly rows can be exported as a CSV (Calls → Export).
- **Fixed:** Tool gaps showed every client behind the same gateway as one "unknown" caller; it now names the application.
  A failed tool also counts as the cause of a `raw_request` doing the same up to an hour later (was 10 minutes).

## v6.46.0 — 2026-12-24 — Faster answers from the mirror

- **Faster lookups in the mirror.** Finding records by id (the names next to almost every answer), by a list of companies,
  tickets, contracts or resources, and tickets by number no longer reads whole tables: on a mirror of 505,000 records,
  480 ms → 1 ms, 585 ms → 3 ms and 1.6 s → about 1 ms. Tool reads also stop counting every match first.
- **Shorter answers on the short tool list:** custom fields without a value are left out. 25 configuration items went from
  about 50,000 to 20,000 characters. Other connections (automations, the full list) get the same answers as before.
- **Fewer background calls:** projects, tasks and contracts are looked at every 30 minutes instead of every 5
  (`MCP_PG_SHADOW_SLOW_POLL_MINUTES`); company locations and products are re-read daily instead of every 6 hours; the
  sync, the edit watch and the mirror check share a recent usage reading while usage is low.
- **Fixed:** the sync now sees that Autotask is holding calls (429) and skips the run, instead of failing table by table.
- Migration 0036: an index on ticket numbers; it holds up mirror writes for a few seconds while it builds.

## v6.45.1 — 2026-12-24 — Holiday writes, false "failed after writing" alerts, deleted appointments

- **Fixed:** adding a holiday failed with HTTP 404. Autotask accepts holidays only under their holiday set; create, change
  and delete now go there.
- **Fixed:** fresh lookups (reads that skip the cache) were recorded as writes, so a tool that failed before changing
  anything could raise "failed after writing to Autotask". They also emptied the read cache for that table.
- **Changed:** when Autotask answers an error with a web page, messages and alerts show its title, not its HTML.

- **Fixed:** the nightly deletion sweep skipped the tables whose change stamp is looked up at start (appointments, ticket
  notes, opportunities, configuration items), so records deleted in Autotask stayed in the mirror. They are now counted
  nightly, one call each, and swept when the mirror holds more than Autotask. The first check runs right after the update.
- No migration.

## v6.45.0 — 2026-12-23 — Holidays: set up a year from the last one

- **Why:** Autotask doesn't carry holidays over, and every name must be unique, so each year was typed in by hand.
- **New tools** (category `holidays`): `autotask_list_holidays` (read-only), `autotask_setup_holiday_year` (preview, then
  write with the preview's `planHash`), `autotask_create_holiday`, `autotask_update_holiday`, `autotask_delete_holiday`.
- **A year's list** follows the last one entered: new dates by rule, weekend holidays on Friday / Monday, your own names
  with the new year, New Year's Day of the year after included. What can't be worked out is listed, never guessed.
- **Reminder** (`holidays.missing`, console → Notifications): monthly from October, weekly in December and January, while
  a set in use lacks a year.
- **Changed:** `autotask_calculate_project_schedule` now skips your Autotask holidays unless it is given `holidays`
  (`[]` = weekends only).
- No migration. See docs/HOLIDAYS.md.

## v6.44.0 — 2026-12-23 — Fewer failed calls, and why the rest failed

- **Why:** the Usage page showed thousands of failed calls with no reason. Most were "wait" answers (a key's hourly limit),
  and the rest had causes in PSArelay.
- **Nightly deletion sweep:** the 5-minute sync now keeps running during it. The sweep took longer than the mirror's
  trusted age (15 minutes), so for about half an hour each night every read went to Autotask.
- **Live reads that ask for `userDefinedFields`:** Autotask gets no field list then, because that name is not a field it
  lists; the reply still holds only the fields asked for.
- **Autotask's thread limit** (3 requests at once per endpoint): a read waits a second or two and tries again. It used to
  fail and put the whole tenant in a 60-second cooldown. Writes are never sent twice.
- **Usage → Failed:** requests told to wait are shown apart from failures, and *Details* names the reason and the
  datasets. Migration 0035 (`api_key_refusal`): counts per key, hour, reason and entity, kept 90 days. Refusals from
  before it are shown as *older*. A request Autotask turned down is no longer counted twice.
- **Log:** integration requests that fail are logged with Autotask's message (once an hour per key, reason and entity).
  The "ignored invalid saved setting(s): audit…" warning, repeated every minute, is gone.

## v6.43.0 — 2026-12-22 — Usage: which applications and people use PSArelay

- **Why:** the console showed most callers as "unknown · node", for the last hour only. The name a client gives when it
  connects was thrown away, a signed-in person never reached the console, and integration keys were not in the list.
- **Console → Usage** (administrators): applications and people over 24 hours to 90 days, with calls, changes made in
  Autotask, failures and Autotask calls. Every name says how it is known. Calls that named nobody show *possible* people
  (signed in from the same address, or who created the token or key). **Name it** names an unnamed app, past calls
  included. CSV export.
- **Migration 0034** (`mcp_usage_hour`): hourly counts per application, person, address and tool, kept 90 days. No
  arguments, no answers.
- **Calls page:** shows the same application names, and the person who signed in.
- **Changed:** a caller name no longer brings the ticket card back for a Node.js automation unless the name reads as a
  chat client (e.g. `node=Claude`); otherwise naming an app would have raised its Autotask calls.

## v6.42.0 — 2026-12-22 — Fewer Autotask calls, smaller AI context

- **Why:** most of PSArelay's Autotask calls and most of an AI client's token use were overhead. Measured over eight
  days: the mirror's own checks made ~7,750 calls a day, lookups by ticket number always went live, tickets read by
  automations also loaded a picture nobody sees, and the full tool list costs ~107,000 tokens.
- **Ticket lookups from the mirror:** a lookup by `ticketNumber` or `id` is answered from the mirror when every record
  asked for is there and none is waiting for a re-read. Missing → Autotask, as before.
- **No card for automations:** the visual ticket card (notes + time entries read per ticket) is skipped for undeclared
  Node.js / n8n clients that aren't signed in as a person, not only for declared ones. A caller name in the console
  decides when set.
- **Slow-changing tables every 30 minutes** (`MCP_PG_SHADOW_SLOW_POLL_MINUTES`): Invoices, BillingItems, charges,
  ExpenseItems, Opportunities, ConfigurationItems. The trusted age follows, so reads don't go live in between.
- **Short tool list + lean replies**, per connection (`?tools=short`, or Settings → Tools): ~35 everyday tools and the new
  `autotask_find_tools`, and read replies without empty fields. Off by default.
- **Fixed: `autotask_execute_tool` skipped the inner tool's guards.** It ran the handler directly, so a destructive
  tool needed no `confirm`, raw requests skipped their rules, and a signed-in person's write went out as the API user.
  It is now handled as a call of that tool.
- **Calls are named:** integration API keys (`integration: <key>`) and the per-minute API health check no longer show as
  "other background", and the log names the filter shapes the mirror can't answer.

## v6.41.1 — 2026-12-18 — Node.js 26.15.1 pinned (December security releases)

- **Why:** CVE-2026-143945 (V8 `JSON.parse` memory corruption, CVSS 9.8, every 26.x before 26.15.1) and the
  9 December release (17 CVEs, HTTP/2 and TLS among them; fixed in 22.24.0 / 24.24.0 / 26.15.0). PSArelay parses
  JSON from Autotask, webhooks and MCP clients on every request.
- **Image:** every Dockerfile stage now builds `FROM node:26.15.1-alpine`, not the floating `node:26-alpine`, so a
  cached or mirrored older 26.x can't come back on rebuild. Dependabot's docker updates bump the pin.
- **CI / engines:** tests run on Node 22, 24 and 26 (Node 20 is end of life and unpatched); the release and docs
  jobs use 26. `engines.node` is `>=22.24.0`, the oldest patched line.
- Prod already ran 26.15.1 (v6.41.0, built after 26-alpine moved to it on 2026-12-17).

## v6.41.0 — 2026-12-17 — Purchasing backlog: which charges really need buying, and whose picked stock is whose

- **Why:** a purchasing export of open product charges mixes real buys with lines whose stock is already
  picked and only waiting for delivery. A request asked PSArelay to reserve, pick and deliver stock against
  charges. A live test on two real charges showed what the REST API can do:
  - It can **order** against a charge (a PO item with `chargeID`) and **receive** that item, which picks
    the stock for the charge and moves it to Ready to Deliver/Ship.
  - It can't reserve, pick shelf stock, unpick or **deliver**. `TicketCharges.status` is read-only, and a
    Delivered `statusID` is refused for non-serialized products.

  Aggregate picked counts were also misleading: on that ticket, two of three "picked" parts had been picked
  for the same products on another ticket.
- **What:** two read-only tools, both reading live (`noCache`):
  - `autotask_get_charge_inventory_allocations` lists, per charge, the stocked items that belong to it,
    linked directly by charge id or through the PO item bought for it (`PurchaseOrderItems.chargeID` →
    `InventoryStockedItems.purchaseOrderItemID`). It gives quantities, state, stock per location, the
    stock held for OTHER charges, warnings, and the manual Autotask step.
  - `autotask_reconcile_charge_fulfillment` covers the backlog (product charges in Need to Order / On Order /
    Ready to Deliver, `since` filter) or one ticket / project / list. It returns compact lines with a
    summary by state.

  Labour, travel and fee charges and products marked *does not require procurement* count as non-stock. A
  labour or fee product wrongly marked as needing procurement is named with the fix (set
  `doesNotRequireProcurement` on the product). `fetchProductsByIds` now also reads that flag.

  Checked against a real 177-line purchasing sheet:
  - Lines on a **Complete** ticket or project (72 of 177) now say not to order them, because the work is done.
  - When stock covers only part of a line, the step says how many to pick and how many are still short.
  - QuoteWerks' `QWGeneralProduct` placeholder counts as generic.

  Every result carries `writeLimit`, which tells the AI never to fake a fulfillment with a stock write-down or
  a charge edit. Engine: `src/utils/charge-fulfillment.ts`. Findings: `docs/INVENTORY-FULFILLMENT.md`.
  Guide: *Purchasing backlog & fulfillment*.

## v6.40.3 — 2026-12-17 — Acting as people: the API user's Resource Impersonation is named first and checked by Setup

- **Why:** the refusals below were NOT about the person. PSArelay's API user (resource 30683921) is on the built-in
  "API User (system)" security level, which allows no Resource Impersonation and can't be edited: it had never
  written as anyone (mirror: no record with it as `impersonatorCreatorResourceID`), and a read sent as an
  administrator was refused the same way. The writes-as-a-person in the mirror all came from another integration's API
  user on a level with full impersonation rights. v6.40.2's message told the AI "PSArelay's API user is not the
  problem" and sent admins to the person's level: wrong.
- **What:** `personPermissionDenied` (`error_type: "autotask_impersonation_permission"`) says Autotask gives the same
  text for both causes and lists the fix in order: (1) the API user's level → Web Services API → Resource
  Impersonation → View / Add / Edit per record type (copy the system level), (2) the person's level. The setup check
  (`autotask_setup_check`, console → Setup) gains **Acting as people**: one read each of Tickets / TicketNotes /
  TimeEntries sent as the linked person running it (`IMPERSONATION_PROBES`, `src/setup/check.ts`); a refusal shows
  *Blocked* with the fix, and the summary says ACTING AS PEOPLE BLOCKED. A "Permissions PSArelay needs" callout is in
  README, `getting-started/installation.md`, `guides/connect.md` and `docs/ADMIN.md`, and a new page **Getting started → Autotask permissions**
  (`getting-started/autotask-permissions.md`): the API user, its level (copy of *API User (system)* + Resource
  Impersonation), each person's level, and what each module reads and writes. `tests/autotask-permissions-doc.test.ts`
  fails if the page misses a module, record type or impersonation row the setup check names. The page and
  the install callout also cover **Other → Webhooks → Can create Webhooks** + **Maximum number of Webhooks**: the
  API user couldn't even query TicketWebhooks without it (checked live, read-only, 2026-12-17).

## v6.40.2 — 2026-12-17 — A write Autotask refuses for the signed-in person says whose permissions they are

- **Why:** a newly linked person got "The logged in Resource does not
  have the adequate permissions to create this entity type" on a ticket and a time entry. ChatGPT read the raw error
  as "PSArelay's account lacks permission" and asked for the API user to be given rights; its safety review then
  blocked a browser workaround. The refusal was about the person: PSArelay sends every change as them (impersonation).
- **What:** when a write sent as a person fails with that wording, the tool answers `error_type:
  "autotask_user_permission"` naming the person (name and resource id), "Nothing was written", the fix (their
  Autotask security level must allow the action and allow impersonation under Web Services API) and an instruction
  not to retry or work around it; Autotask's own text stays in `autotask_error` (`personPermissionDenied`,
  `src/handlers/tool.handler.ts`). `guides/connect.md`: the security-level check is part of setting a person up.

## v6.40.1 — 2026-12-17 — ChatGPT plugins: Connect page and guide use ChatGPT's current names

- **Why:** ChatGPT now adds MCP servers as **plugins** (Plugins → + → Add custom MCP server → Create as a plugin);
  the Connect page still sent people to Settings → Connectors → Create, which no longer exists.
- **What:** the ChatGPT card on Connect (`admin-ui/app.js`), the setup check's hint (`src/setup/check.ts`) and
  `guides/connect.md` give the plugin steps, how a Business / Enterprise / Edu admin publishes it (Admin Console →
  Plugins) and how to refresh its tools after an update. "ChatGPT connector" → "ChatGPT plugin" in DEPLOY.md,
  docs/DEPLOYMENT.md, docs/ADMIN.md, docs/ATTACHMENTS.md and the prod compose comments. Sign-in is unchanged (any
  https return address; ChatGPT is still recognised by its host).

## v6.40.0 — 2026-12-15 — Systems post alerts with their integration key (POST /api/v1/alerts)

- **Why:** v6.37.0 took the booking app's Outlook sync alerts only through the MCP tool `autotask_integration_alert`,
  from an MCP service token. Systems connect with integration keys (`psk_`, not tied to anyone) on `/api/v1`, so the
  booking app, which reads with its key, had no way to post: none of its alerts ever reached the channels.
- **What:** `POST /api/v1/alerts` (`src/integrations/read-api.ts`) for a key with **May post alerts** (migration
  0033, `api_key.allow_alerts`, off by default; a checkbox on the key in Integrations). Same fixed events and checks
  as the MCP tool, through one function (`postIntegrationAlert`, `src/services/integration-alerts.ts`); *From* is
  the key's name. 202 when sent, 403 without the box, 400 for an unknown event. No Autotask call; counts toward the
  key's requests per hour. `GET /api/v1` reports `key.alerts`. A key may post alerts and read nothing.
- **Tests:** `tests/integration-api.test.ts` (alerts).

## v6.39.2 — 2026-12-15 — Reference-list mirrors stay fresh for their whole 6-hour interval

- **Why:** testing net-monitor's queries after v6.39.1 found that CompanyLocations and Products counted as stale 15
  minutes after each copy. A mirror re-read on a schedule is trusted for its interval (`maxAgeFor`), but the check
  only looked at the registry: an entity whose change stamp is looked up at runtime (`watermarkCandidates`) always got
  the global 15-minute limit, even when this tenant has no stamp and the entity is re-read whole every 6 hours. Reads
  went live (or were refused for a mirror-only key) for about 5¾ of every 6 hours.
- **What:** `ShadowSync.isFullRefresh(name)` says what the sync resolved; `maxAgeFor` (`src/db/shadow-runtime.ts`)
  uses the full-refresh interval + 5 minutes once it is known. Until the first run after a restart, the 15-minute limit.
- **Tests:** `tests/shadow-max-age.test.ts`.

## v6.39.1 — 2026-12-15 — A full refresh resumes across runs (CompanyLocations never finished)

- **Why:** after v6.39.0, CompanyLocations stayed "Backfilling" with 40,000 rows and Products never appeared. A full
  refresh (a table with no change stamp) started again from id 0 every run and stopped when the run's 100-call budget
  ran out. This tenant's locations need more pages than one run has left, so the pass never finished (over 1,000
  calls spent re-reading the same rows), and every entity listed after it (Products) never got a call.
- **What:** `fullRefresh` (`src/db/shadow-sync.ts`) keeps its place: `full_cursor` and `full_started_at` in
  `shadow_sync_state` (migration 0032). The next run resumes there. A pass that spans runs marks rows deleted only if
  they were last read more than an hour before it began (`liveIdsSyncedBefore`); a one-run pass still compares ids.
- **Tests:** `tests/pg-shadow.test.ts` (a 1,700-row table on a 3-call budget resumes, finishes, lets Products sync,
  and a later two-run pass marks only the dropped row deleted).
- **Docs:** `docs/POSTGRES.md`.

## v6.39.0 — 2026-12-15 — CompanyLocations and Products mirrored for the integration API

- **Why:** net-monitor maps a customer's Autotask locations to its sites (so an alert's ticket carries the device's
  location) and lists the active products when it creates a configuration item. It reads bulk lists only through
  PSArelay, to protect the hourly call limit, and neither entity was mirrored: a key couldn't be given them (403), so
  location mapping failed and creating a configuration item needed a direct Autotask API user.
- **What:** both are mirrored whole (`src/db/shadow-entities.ts`), re-read every 6 hours, or incremental when the
  tenant's field list has a change stamp (`lastModifiedDateTime` / `lastModifiedDate`; checked at runtime, not
  verified live yet). They appear under **May read** on the Integrations key form with their mirror age. Not writable.
- **Tests:** `tests/integration-api.test.ts` (net-monitor's two queries answered from the mirror, no Autotask call),
  `tests/pg-shadow.test.ts` (registry).
- **Docs:** `docs/INTEGRATION_API.md`, `docs/POSTGRES.md`.

## v6.38.1 — 2026-12-15 — Project tasks get a work type when a resource is assigned

- **Why:** Autotask refuses a task that has a resource but no work type — HTTP 500 "billingCodeID is a required field
  when a Resource is assigned to a Task". `autotask_create_task` and project plan builds sent the resource alone, so
  building a project with assigned tasks (e.g. an AI turning a migration plan into a project) failed task by task.
- **What:** a task write that assigns a resource without a work type gets one, in this order: the caller's
  (`billingCodeID`, or new `workType` by name, resolved like time entries); the work type most of the project's
  tasks already use; the new console setting **Default task work type** (`tasks.defaultWorkType`, env
  `AUTOTASK_TASK_WORK_TYPE_ID`). Never a guess beyond that: the work type sets how time on the task bills.
  - `autotask_create_task` / `autotask_update_task`: the reply says which work type was used; with none, nothing is
    written and the result (`status: needs_work_type`) lists the active work types. An update fills one only when
    the task has none yet.
  - Plan builds (`autotask_build_project_from_plan`, extend, clone): `billingCodeID` per task or for the whole plan;
    the default is looked up once per build; a task with no work type anywhere is created **unassigned** and the
    errors say why, as for a resource with no default role. Clone copies each task's work type.
- **Files:** `src/utils/task-work-type.ts` (new), `src/services/autotask.service.ts` (`fillTaskWorkType`,
  `defaultTaskWorkType`, createTask / updateTask, applyPlanToProject, clone), `src/handlers/tool.handler.ts`,
  `src/handlers/tool.definitions.ts`, `src/admin/settings.ts`, `src/utils/project-plan.ts` / `project-build.ts` /
  `project-build-match.ts`; tests `tests/task-work-type.test.ts` (new), `tests/project-build-resume.test.ts`.
- **Not verified live:** no task was written to the tenant; the error text and the fix come from the reported failure.

## v6.38.0 — 2026-12-13 — SLA credits: support cases for Billing; claims emailed straight to Kaseya Billing

- **Why:** Kaseya Billing answered an IT Glue claim asking whether a support case was opened during the outage, and
  its number, before it would review the credit. And Billing has an email-to-case address
  (`billing.support@kaseya.com`) that skips the product support team the portal routes through.
- **Support cases:** each period has a **Support case** (Add / Edit; `POST /api/sla/support-case`, stored in the SLA
  settings by period key). The claim lists them (a summary line and under each period); a status-page period without
  one says Kaseya acknowledged the outage itself. **Reply to Billing: support cases and evidence** under each
  platform's month is a reply to paste for Billing's follow-up: every counted period, its case and its evidence.
- **Outage alerts** (Kaseya incident, API check failing) now say to open a support case and record its number.
- **Straight to Billing:** **Use Kaseya Billing's address** under Claim settings ticks Email and fills it in. A
  claim to that address has subject `[Billing] …` and no "transfer to Billing" steps.
- **No ticket from the email:** a claim sent with no case number is tracked ("Sent … — no case number yet", **Add case
  number**). After 3 days it turns red with **Open in portal** (the same claim with the portal's transfer steps, to
  copy in) and the new `sla.claim_no_case` alert, sent once per claim. The portal's case number is recorded on the
  same claim, so nothing is claimed twice.
- Tests in `tests/sla-credits.test.ts`. No migration.

---

## v6.37.0 — 2026-12-13 — Alerts from the booking app: Autotask's Outlook sync

- **Why:** on 11 December Autotask's Exchange sync stopped at 9:40 for everyone, and the travel and close-out calls
  of new visits never reached Outlook. Nobody noticed. Autotask's API has no sync status. The booking app now checks
  the effect every 20 minutes, and the team wants that in the Discord / Teams alerts.
- **New tool `autotask_integration_alert`** (`src/services/integration-alerts.ts`): an integration reports a fixed
  event (`outlook_sync.stalled`, `outlook_sync.partial`, `outlook_sync.ok`), with a key, detail, up to 10 fields and
  an https link. It is refused for a person's sign-in (resource token, Copilot, OAuth), so a chat can't post to the
  channels. Writes nothing to Autotask; exempt from idempotency replay.
- **New notification events** `integration.outlook_sync` (warning) and `integration.outlook_sync_ok` (info, clears
  the first, so every channel that heard the stall hears the all-clear). Tick them under Notifications.

---

## v6.36.1 — 2026-12-07 — SLA credits: earlier months, Not applicable, filters, claims that reach Billing

- **Why:** Kaseya's *DattoRMM - All Platforms - MacOS Agent Connectivity Issues* (critical, 2–21 October 2026; macOS
  machines unreachable and Apple flagging the Datto RMM agent as malware) was logged, but the SLA credits page only
  showed this month and last month, so October could never be claimed. And Kaseya's portal now sends every ticket to
  the product's support team: November's Datto RMM and ConnectBooster claims both came back "we can't process credits
  here", waiting for a transfer to Billing.
- **Earlier months:** a list of the 24 months before last month, per watched platform, with its state (qualifies,
  draft, submitted + case number, not applicable + reason, under the threshold). **Open** shows the month with Build
  claim draft / Mark as submitted. `GET /api/sla/history`, `GET /api/sla?month=YYYY-MM`. Rows can be flagged
  **Not applicable** from the list — one at a time, or ticked and flagged together with one reason — and drop out
  of it; **Undo** on a not-applicable row.
- **Not applicable:** a platform's month that won't be claimed, with an optional reason; the 1st-of-month draft skips
  it, **Undo** reverses it. Replaces **Dismiss** on drafts. `POST /api/sla/not-applicable` (`/undo`).
- **Show filters:** submitted, not applicable and quiet months (and their claims) are hidden unless ticked; kept in the
  browser.
- **Claim text:** subject `[Billing — please transfer, do not close] SLA credit request — …`; opens with a
  "transfer to Billing, do not close" banner and numbered steps for the support engineer (no troubleshooting;
  transfer to Billing and copy our Account Manager; keep the ticket open until Billing confirms the credit, or reply
  with the Billing ticket / contact instead of closing); then account name, account number, Account Manager (new settings) and a summary
  (product, month, downtime, uptime vs agreement, credit requested); then **Impact on us** from a new per-platform
  setting; asks which invoice the credit goes on. A period over several days now shows its end date (it showed only
  the time).
- Tests: `monthsToShow`, the October incident in full, Not applicable / undo / refused when all submitted, history
  states, the routing text and the new settings. No migration.

---

## v6.36.0 — 2026-12-07 — Service changes: log Kaseya's changes of service / contract, remind before they take effect, track the case

- **Why:** Kaseya announces price, terms, limits and retention changes by in-app banner, email or release note, each
  with its own deadline, and nothing kept them. The first one: IT Glue's *Retention Policy Update* (integration / API
  Flexible Asset updates stop creating revisions; integration-created revisions older than 3 years are removed),
  seen as a banner with about 30 days' notice.
- **Console → Service changes** (admins): log a change in seconds (product, title, notice date, takes-effect date
  defaulting to notice + 30, source, link, summary, our impact, pasted / dropped screenshots or PDFs). Then
  Acknowledge, Object or **Submit to Kaseya** with the case number (required) and date; record the outcome (kept /
  reversed / credited with amount). Edit, reopen, remove; who and when on every action, all in the Activity log.
- **Reminders** through the existing notifications: `service_change.logged`, `service_change.due` (7 days, 1 day and
  on the day, while still open) and `service_change.release_notes`.
- **Release notes watch:** every 6 hours PSArelay reads Kaseya's unified release calendar for the ticked products
  (IT Glue, Autotask, Datto RMM, Quote Manager, ConnectBooster, myITprocess, KaseyaOne by default). The first read is a
  baseline; later entries appear under *Possible changes* to log or dismiss.
- **Migration 0031** (`service_change`, `service_change_file`, `kaseya_release`). Outbound HTTPS to
  help.one.kaseya.com (`CHANGES_RELEASE_CALENDAR_URL` overrides). Comes after v6.35.0 (SLA claim submitted,
  migration 0030).
- Docs: docs/ADMIN.md *Service changes*; website guide *Service changes*.

## v6.35.0 — 2026-12-07 — SLA credits: record a submitted claim (case number), so it stops showing as claimable

- **The gap:** after a claim was submitted in Kaseya's portal, the platform's month still said *Qualifies for a
  claim* — the month view never looked at submitted claims, and `sla_claim` allowed one claim per platform and month,
  so a period arriving after a submission had nowhere to go.
- **Mark as submitted** on each platform's month (and on each draft): **case number** (required for the portal;
  optional for email), **submitted on** (default today), **note**. With no draft yet, one is built from the counted
  periods not yet claimed. The platform then shows *Submitted — case #…, date*; its periods read *claimed (case #…)*,
  lose their Count buttons, and are left out of any new claim.
- **Edit** a submission (case number, date, note, and the vendor's answer: *waiting* → **credited** with the amount,
  or **denied**); **Undo** a mistaken one (the claim is a draft again and its periods claimable; a claim emailed from
  PSArelay's mailbox really went out and can't be undone).
- **Further claims:** a downtime period that arrives (or is counted) later for the same platform and month is
  claimable on its own — *Further periods qualify for a claim*, **Build further claim draft**. The draft covers only
  the time not already claimed (overlaps with claimed periods taken out), says it adds to the earlier request (case
  number), and quotes the month's availability from all counted downtime. The 1st-of-month run makes one when a
  platform's claims are all submitted and the remainder reaches the threshold.
- **MIGRATION 0030** (`sla_claim`): `part` (the unique key is now tenant + month + platform + part), `period_keys`
  (the periods a claim covers), `submitted_on`, `note`, `outcome`, `credit_amount`, `outcome_at` / `outcome_by`,
  `updated_by`. A claim marked sent before 0030 has no period list: it covers the counted periods that started before
  it was marked.
- **Audit:** `sla.claim_submitted`, `sla.claim_marked_sent` (now with date and note), `sla.claim_submission_edited`
  (with the old values) and `sla.claim_unsubmitted` in the console's activity log; who marked it is `sent_by` /
  `sent_at`, who last changed it `updated_by`.
- Routes: `POST /api/sla/claims/submit` (month + platform), `PUT /api/sla/claims/{id}/submission`,
  `POST /api/sla/claims/{id}/unsubmit`; `POST /api/sla/claims/{id}/sent` takes `submittedOn` / `note` too.

---

## v6.34.0 — 2026-12-04 — Attach files and photos uploaded in ChatGPT; one checked upload path for tickets, projects and tasks

- **Why:** on a real ticket ChatGPT could see six uploaded photos but couldn't attach them. The upload tools took only
  Base64, and the model had image handles, not bytes.
- **ChatGPT file params** (Apps SDK `_meta["openai/fileParams"]`): `autotask_create_ticket_attachment`,
  `_project_attachment` and `_task_attachment` take `file` (one uploaded file) or `files` (up to 10). ChatGPT sends
  `{ download_url, file_id, mime_type?, file_name? }` and PSArelay downloads the original bytes. `data` (Base64)
  works as before.
  - Not yet seen with a real ChatGPT upload: URL lifetime, which surfaces pass files, and whether ChatGPT's tool
    list picks up the new schema. The test procedure is in docs/ATTACHMENTS.md.
- **One path for all three tools** (`src/services/attachment-ingest.ts`):
  - exactly one source;
  - strict Base64;
  - the per-file limit raised from 3 MB to 6,000,000 decoded bytes, the low end of the "6 to 7 MB" Autotask's
    REST docs give (the UI's 10 MB doesn't apply to the API). It is shared with the service layer and can be moved
    with `MCP_ATTACHMENT_MAX_BYTES` (capped at 10 MB). Files are never resized;
  - the type read from the file's signature, with a contradicting declared type refused;
  - programs and scripts refused;
  - file names cleaned;
  - SHA-256 and byte count in every result.
- **Downloads:** HTTPS only, public addresses only (checked when connecting, so DNS rebinding can't get round it),
  at most 3 redirects with each one checked, 30 s timeout, stopped past the limit, an optional host allow-list
  (`MCP_ATTACHMENT_URL_HOSTS`). Expired links answer `expired_or_denied`. URLs, Base64 and bytes are never logged.
- **No duplicates:**
  - A file with the same name and size already on the record is `exists`; the same bytes twice in one call are
    `duplicate_in_request`. `allowDuplicate: true` overrides both.
  - A create that errors is followed by a second listing. A write that did land is reported as created, never
    uploaded again.
- **Autotask's five-minute volume** (10,000,000 bytes of attachments per five minutes, then creates are refused for
  five minutes): PSArelay keeps its uploads under 9,500,000 bytes per five minutes. A file past that comes back
  `deferred` with `retryAfterSeconds` rather than tripping the block; calling again sends only the missing files.
- **Read back:** every new attachment's metadata is read and its size compared (`verified`, `verification`).
- **Results:** one row per file (status, attachmentId, bytes, contentType, sha256, error code). A failed file never
  undoes the others. The old `{ id, entityType, parentType, parentId }` fields stay for existing callers.
- **Photo orientation:** a JPEG's EXIF rotation tag is read and reported per file (`orientation: { tag, meaning }`,
  and in the log). Phones often store a portrait photo sideways with a "rotate 90°" tag; the bytes, tag included,
  are sent unchanged (never rotated or re-encoded), and the reply warns when a photo relies on the tag, since a
  viewer that ignores it shows the photo turned. Checked live: a copy tagged 6 and the original came back
  byte-identical from Autotask through `autotask_get_ticket_attachment`.
- Tests: `tests/attachment-ingest.test.ts` (33). Docs: docs/ATTACHMENTS.md, `.env.example`, website tools reference.

## v6.32.0 — 2026-11-28 — SLA credits: Kaseya platform downtime (status page + our own API checks) + monthly claims to copy

- **What to watch** (console → SLA credits): checkboxes for every platform and component on Kaseya's status page
  (`status.kaseya.com` — Autotask zones, Datto RMM, IT Glue, BCDR, VSA, …), plus this server's own Autotask
  measurement. `src/sla/status-page.ts` reads the public Statuspage JSON (components cached 1 h; open incidents every
  2 min, recent incidents with resolutions every 30 min; `SLA_STATUS_PAGE_URL` overrides the address).
- **Downtime log** (MIGRATION 0027):
  - `kaseya_incident` — status-page incidents with their affected components; matched to a platform by its ticked
    components. An incident gone from the open list without a published resolution ends when last seen open.
  - `autotask_outage` — every time the tenant-wide outage breaker opens, from detection to the first call that gets
    through (a restart closes an open row at its last sighting), with failing modules, HTTP statuses (the breaker now
    records each failure's status), network-error count and last error.
- **Counting:** major / critical incidents count; minor only by setting; advisories never. Measured outages count on
  HTTP 5xx; no-answer ones only by setting. A **Count / Don't count** switch per period overrides the rule (Kaseya's
  impact rating can be off either way). Overlaps merged (Kaseya's incident + our measurement count once), clipped
  to the month.
- **Monthly claims** (`sla_claim`, one per month and platform): on the 1st at 06:00 UTC, each watched platform whose
  counted downtime reaches the threshold gets a plain-text draft — reference, total, measured uptime vs the
  agreement's figure, one UTC line per period with Kaseya's incident link. Notification `sla.claim_ready`.
- **API checks** (MIGRATION 0027 `api_check_outage`, `src/sla/api-checks.ts`): this server calls each API itself
  every minute (every 15 s while failing), so blips Kaseya never posts are evidence too. Autotask: free while
  PSArelay is busy — any Autotask answer (< 500) in the last minute is the check (`lastAutotaskAnswerAt`, shown as
  "answered by PSArelay's own traffic"); otherwise a signed-in `GET /ThresholdInformation` via
  `AutotaskHttpClient.healthProbe` (no cache / breaker / retries; at most ~60 calls an hour, 0.6% of the limit, and its
  answer is recorded as a usage reading; skipped while the API login is paused or in a 429 cooldown; a 401 stops the
  check). Other platforms: unauthenticated
  GET of the API address (see presets below); < 500 = up. A failure run → one row,
  first failure → first success; 5xx counts, no answer only by setting.
- **Submitting, the admin's choice** (Claim settings → *Submit claims by*): **Kaseya's portal** (default; Kaseya takes
  claims there) — Copy / Copy text, *Open Kaseya portal* when its address is set, then *Mark as submitted* with the
  portal's case number (`sla_claim.sent_ref`); or **email from Microsoft 365** (`src/sla/graph-mail.ts`: Graph app-only
  `sendMail` from the configured mailbox, saved to Sent Items; secret encrypted with `MCP_SECRET_KEY`; *Send test*;
  `sending` state against double sends, failure → back to draft; errors name the fix).
- **Alerts** (4 notification types): `sla.incident` (Kaseya posted a new incident on a watched component, or its impact
  rose) + `sla.incident_resolved`; `sla.check_down` (an API check failed twice in a row) + `sla.check_back`. The notifier
  now pairs an all-clear with its own alarm by `pairKey`, so several incidents / checks can be open at once. Incidents
  already resolved at the first read don't alert.
- **1st-of-month review** (`sla.monthly_review`): every month at 06:00 UTC on the 1st, even for a clean month — per
  watched platform last month's downtime, uptime and claim state, plus older drafts still to submit. Sent once
  (remembered in 'sla.config' → `review`, so a restart doesn't resend).
- **Alerts and webhooks panel** on the SLA page: tick each SLA event per notification channel (edits the channel's
  event list, keeping its other events). JSON-webhook payloads now carry a `data` object (`NotifyEvent.data`) — incident
  / check / review details for automation; chat channels are unchanged.
- **Check presets** for Kaseya Quote Manager, myITprocess, ConnectBooster, IT Glue (US/EU/AU) and each Datto RMM
  platform; platform names match the status page so checks and incidents share a claim.
- **API usage log** (MIGRATION 0028 `api_usage_sample`, `src/sla/api-usage.ts`): the database's usage (Autotask's
  limit is 10,000 calls an hour per DATABASE, shared by every integration) saved at most once a minute from usage
  reads PSArelay already makes, split into PSArelay's own calls and everyone else's (total − PSArelay; rows marked
  `psarelay_partial` for an hour after a restart, when PSArelay's count is incomplete). Kept 400 days.
  - **Claim evidence:** Autotask periods PSArelay measured (outages, API checks) say the database's peak usage at the
    time — "not a rate limit" — when it was under 90% of the limit (nothing is added at 90%+).
  - **Spike alert** `api.others_spike` / `api.others_back` (paired): other integrations at the set share of the limit
    (SLA settings `usageAlertPct`, default 60%, 0 = off) on two readings in a row; the all-clear 10 points under it.
    Says whether it is outside business hours (bulk job default: Mon–Fri 07–19 America/New_York).
  - **Console** (SLA credits → *API usage — other integrations*): now / last 30 days, the burst hours, and **Draft
    notice** — a copy-and-paste request to an integration's vendor to spread its load (limit, burst hours and their
    local times, the asks: steady rate, back off on ThresholdInformation, fetch only changes). The vendor and
    integration names come from Autotask's API Activity By Hour report; the API can't say whose calls they were.
- **API users — still in use?** (console → Actors, `src/reports/api-user-audit.ts`): every API user (licenseType 7)
  with the last write the mirror saw from it (tickets, notes, time entries, tasks, projects, to-dos, service calls,
  companies, ticket history), writes in 30 / 90 days, and Active / Quiet / No writes seen / Deactivated. Postgres only,
  no Autotask calls. Writes only — a read-only integration shows "no writes seen"; check Autotask's report first.
- **Staff activity** (console page, admins; `src/staff/`): proof of who used Autotask, per person and business day,
  because Autotask's API has no staff login history. Two sources, both in the code, picked under *Sources*:
  - **Activity in Autotask** (default, no setup): time entries, ticket notes, tickets created, tasks completed and
    ticket changes from the mirror, with first / last action per day. No Autotask calls.
  - **Microsoft sign-ins** (MIGRATION 0029 `staff_signin`): Entra's sign-in log for the Autotask app, copied every
    15 min (Graph `auditLogs/signIns`, app-only, AuditLog.Read.All + Directory.Read.All, Entra ID P1; the first read
    30 days back; secret encrypted). No sign-outs exist in Entra's log.
  - Per person: business days, active, signed in, idle (no action and no sign-in), signed in with no action, last
    action / sign-in; *Days* for the day-by-day record; *Export CSV* (one row per person and day). Unmatched sign-ins
    listed. Viewing / exporting logged. `graphAppToken` is now exported from `src/sla/graph-mail.ts` for it.
- **Deletes** (console page, admins; `src/audit/delete-watch.ts`): a permanent record of what is deleted in Autotask,
  because Autotask logs who deleted tickets / time entries / notes but nothing for service calls, To-Dos, tasks,
  projects or contacts.
  - Autotask's three delete logs read every 15 min into `audit_event` (`delete_log`, with who; first read 30 days
    back without alerts), with the mirror's last copy of what was deleted.
  - Every record the mirror sees vanish (`ShadowStore.onGone`) is confirmed gone by id (a moved record is restored,
    not counted) and kept (`mirror_gone`) with its last copy and when it was last seen.
  - Service calls and To-Dos on the calendar (from 30 days back) checked every 15 min (`ShadowSync.reconcileWindow`)
    instead of nightly.
  - Notification `audit.deleted` (critical at 10+ at once); page with kind / period filters, *Last copy*, deleted-by
    counts and CSV export. About 8 Autotask calls every 15 minutes.
- **Edits** (console page, admins; `src/audit/edit-watch.ts`): who changed what in Autotask, kept for good.
  - Ticket field changes, with who: the activity feed's ingest (`ingestActivity`, tickets / notes / time entries) now
    runs every 15 min inside the shadow sync, so every ticket the mirror saw change has its TicketHistory read (1 call
    per ticket, capped: default 40 per run, 5–200 in the console; the rest waits, the watermark holds, shown as
    "waiting"). Skipped at ≥ 65% API usage and whenever the sync is skipped.
  - Mirror diffs (0 calls) for more entities: **TimeEntries** (hours, offset, times, date, summary / internal notes,
    billing code, non-billable, role, contract, resource, ticket / task — with who, `lastModifiedUserID`, and whose
    entry it is, `details.ownerResourceID`), **TicketNotes** (title, text, visibility, type — no editor in Autotask) and
    **Tasks** (title, status, assignee, estimate, dates, phase, project). Diff events now carry the parent ticket /
    task, and a change by resource 4 is marked system-generated.
  - Notification `audit.edited` for watched edits only: ticket fields named in the settings (default
    Company / Contract), a time entry changed by someone other than its owner, an edited note, and optionally
    service calls / To-Dos. Never for workflow / system changes; the first run only sets the mark (`admin_setting`
    'audit.edits.state').
  - Canonical ticket field names: TicketHistory writes UI labels (the company is "Account"; blanks are
    "[none selected]" / "[Blank]"). `TICKET_HISTORY_FIELDS` maps 34 labels, 25 of them seen in live history, to the
    Tickets API field and a shown name (Account → companyID "Company", Primary Resource → assignedResourceID, Work
    Type → billingCodeID …). The page and CSV show the name plus `apiField` and the history label; alert fields
    match any of them, whole name only.
  - Page: kind / person / period filters and search, system changes hidden by default, most-changed fields, last
    check with calls used and tickets waiting, alert settings (`PUT /api/audit/edits/config`), CSV export. No migration.
- Docs: website guides *SLA credits*, *Staff activity*, *Deletes* and *Edits*, ADMIN.md.

## v6.31.1 — 2026-11-27 — Outage alerts say what failed, and always say when it's back

- **STOP after an Autotask outage** (the tenant-wide breaker: 5+ network errors / 5xx in a minute across 3+ modules)
  now names the failing modules, the error count and the last error, in the text and as fields (`failing`,
  `errors in the last minute`, `last error`). Seen live 2026-11-26: two STOPs (19:58, 20:17) said only "a run of
  network errors / 5xx answers".
- **"Back" is never missing.** The all-clear (`backpressure.recovered`, `auth.cleared`) used to go only to channels
  that ticked it — a channel with just "Backpressure: stop" heard the STOP and never the recovery. An all-clear now
  goes to every channel that was sent its alarm (`clears` on the event; past the cooldown) and to channels that
  ticked it.
- "Back" waits until a call actually gets through after the pause (the breaker stays open until one does), then says
  how long calls were stopped ("Autotask back — calls flowing again", `stopped for 1 min 12 s`). With no call to test
  it for 5 minutes it says "pause over (not yet tested)".
- `autotask_get_backpressure` / `/health` backpressure gain `outage` (since, failures, endpoints, lastError,
  awaitingTest). Only fields added.

## v6.33.0 — 2026-11-26 — Parts from a stock location, the order sheet said up front; every reply names records

- **Verified live (read-only field lists):** `TicketCharges.status` is READ-ONLY. Autotask sets it: Ready to
  Deliver/Ship when the product is in stock or `doesNotRequireProcurement`, else Need to Order/Fulfill (the order
  sheet). The API can't pick stock against a charge: `InventoryStockedItems.ticketChargeID` is read-only, and
  `InventoryStockedItemsRemove` has no charge field.
- **`add_ticket_materials`**:
  - `fromLocation` (a stock location name or id, or "my van" = the caller's location) checks every line against
    that location's stock before writing.
  - Each line carries `stock`, `expectedStatus` and `onOrderSheet`, and the reply says which lines will land on the
    order sheet before the tech confirms.
  - After writing, each charge's real status is read back and said by name; charge ids stay in the result and are
    no longer read out.
  - `status` is no longer sent. It is reported as ignored.
- **Other charge tools:**
  - `create_ticket_charge` drops `status` and says the read-back status.
  - `update_ticket_charge` with only a status writes nothing and explains why.
  - get / search / update / delete of ticket and project charges name the charge, the ticket (number + title) and
    the project.
- **Every remaining reply that read out an id now names the record**:
  - Contacts and companies: update, get, duplicates, find-or-create.
  - Tickets: history and linked CIs.
  - Service calls and To-Dos: update / complete / delete.
  - Tasks: secondary resources and dependencies; task notes.
  - Phases and projects: phases; project structure / context / labor; update project.
  - Time entries: delete — "the 1.5 hour entry on 2026-11-24 on T… by Pat Lee".
  - Resources: targets and roles.
  - Contracts: create / update, services, milestones, coverage, terms.
  - Configuration items, opportunities, quotes and quote items, expenses, invoices.
  - Products and inventory: products, stock locations, transfers, stock add / remove ("Moved 5 × Cat6 Keystone
    Jack from Warehouse to Van 3").
  - Also: checklists, attachments, appointments, webhooks, move-ticket-to-company, and the sales-cycle findings.
- New handler helper `nameOf(kind, id)`: reads the record with the entity's own get and falls back to "<kind> <id>",
  so a failed lookup never fails the call. The `result` shapes are unchanged.
- New guide: website "Parts on tickets".

## v6.31.0 — 2026-11-25 — Ticket details and get / search tools carry labels and names

- **`get_ticket_details`**: the same record, plus `statusLabel`, `priorityLabel`, `queueLabel`, `issueTypeLabel`,
  `subIssueTypeLabel`, `sourceLabel`, `ticketTypeLabel`, `company`, `contactName`, `assignedTo`, `roleName`,
  `contractName`, `workTypeName`. The reply says what the ticket is — "T… — title: status In Progress, priority High,
  queue Tier 1 Support, company …, contact …, assigned to Pat Lee (Engineer), issue Printing" — instead of "Ticket
  details retrieved successfully".
- **Tasks, projects, service calls, contracts, To-Dos, ticket notes** (get and search): status / type / action-type /
  publish labels and names next to ids. Replies: "Project Mail migration — Active, Acme Dental", "Contract Managed
  Services — Recurring Service, Active, Acme Dental", "Service call 2026-11-24 14:00 for Acme Dental — Scheduled:
  Swap printer", "To-Do (Phone Call) for Acme Dental, assigned to Pat Lee: …", "Note on T… — title: …". Compact
  task / project rows keep `statusLabel`, `projectName`, `projectTypeLabel`.
- `nameRefs` also names `assignedResourceID` (assignedTo), `assignedResourceRoleID` (roleName) and `contractID`
  (contractName). Record shapes are unchanged — only fields are added.

## v6.31.0 (released with "Ticket details") — 2026-11-25 — Time entries and My day carry names

- **Time entries** (`search_time_entries`, `get_time_entry`, My day): `resourceName`, `workTypeName`, `categoryName`
  (Regular Time), `roleName`, `ticketNumber` + `ticketTitle`, `taskTitle` + `projectName` next to the ids, and kept in
  the compact view (which dropped the work type entirely). `get_time_entry` answers "1.5 hour(s) on 2026-11-24 on
  T… — title by Pat Lee as Engineer — work type Remote Support" instead of "Time entry retrieved successfully".
- **My day**: open tasks get `statusLabel` and `projectName`; open To-Dos `actionTypeLabel`, `assignedTo`, `company`,
  `contactName`; service calls now carry `company`, `description`, `statusLabel` and `tickets` (number + title) —
  before, only ids. Missing-time gaps in the message are ticket numbers and titles, not ids.
- `AutotaskService.nameRefs(rows)` / `labelPicklistFields(entity, rows, fields)`: one batched, cached read per kind,
  never overwrite, a failed kind leaves the ids. Search results also name `resourceID` / `assignedToResourceID`, and
  the "Unknown Resource" placeholder is never returned.

## v6.31.0 (released with "Ticket details") — 2026-11-25 — Replies say numbers and names, not internal ids (voice)

- **Bug**: in ChatGPT / Copilot voice mode the assistant read out Autotask's internal ticket id ("logged time entry
  41234", "ticket 209477") instead of the ticket number and title — the tool messages only had ids to read.
- **Spoken replies name things.** A ticket is "T20261124.0042 — Printer offline", a task is its title and project,
  people are their names; ids stay in `result` for the next call. Covered: create / log / update time entry
  ("Logged 1.5 hours on T… — title for Pat Lee as Engineer — work type Remote Support"; Regular Time names its
  category), create / update ticket, add ticket update (now with the title), ticket and task notes, task get /
  create / update / complete, service-call ticket / task links and resource assignments, and create company /
  contact / project / To-Do / service call. A failed lookup falls back to "ticket 123" — it never fails the tool.
- **No ids spoken**: the time-entry role is "as Engineer", not "as Engineer (12345)"; update_ticket says "assigned
  to Pat Lee → Sam Roe", "queue → Tier 1 Support", "contact", "work type", "company" by name instead of
  `assignedResourceID 123 → 456`; "none" instead of "∅".
- **Server instructions** (sent to every AI client) gained "Speaking to people": tickets by number and title, tasks
  by title and project, labels not numbers, ids only for the next call. The stale "39 tools" list is gone.

## v6.30.0 — 2026-11-23 — Work types stay live while they're being reorganised

- **Why**: the MSP is renaming and reorganising its work types in Autotask. The v6.29.0 matching read them through
  the reference cache (up to 15 min old), and its aliases and regions were environment variables (a restart to change).
- **A name that misses is re-checked live**: before any "did you mean" / "which one?" / "no such work type", the work
  types are read again straight from Autotask (cache and mirror skipped), so a work type renamed or added minutes ago
  is found. A sure match on the cached list costs no extra call. `autotask_list_work_types` does the same before it
  reports a miss or a broken alias, and takes `refresh: true` to read live.
- **Console settings, live**: **Work type aliases** and **Regional work types** (Defaults group) take effect at once;
  `AUTOTASK_WORK_TYPE_ALIASES` / `AUTOTASK_WORK_TYPE_REGIONS` are now only their defaults. One rule per line:
  `rush=Onsite Support - Priority`, `CT=CT/Connecticut` (states with "/" or ","; the same tag on two lines adds states).
- **A region tag counts anywhere in the name**, as a whole word: "CT - Priority", "Remote Priority (CT)" and
  "Onsite - CT - Emergency" are all CT, and the tag is ignored when matching ("remote priority" → "Remote Priority (CT)"
  for a Connecticut client). Renaming work types needs no settings change as long as the tag stays in the name.

## v6.29.0 — 2026-11-23 — Work types by name ("remote priority")

- **Bug**: voice and chat users (Copilot, ChatGPT voice) said "priority remote" / "remote priority work" and the
  assistant could not log the time: the time-entry tools only took a numeric `billingCodeID` and nothing listed the
  work types, so it had no way to find the id.
- **`workType` by name** on `create_time_entry`, `log_my_time`, `add_ticket_update` and `update_time_entry` (a
  label sent in `billingCodeID` works too). Used directly only when sure: the id, an operator alias, the exact
  label, or the same words in another order ("support remote"). Filler ("work", "type") is ignored and "on-site" /
  "after hours" / "remotely" are folded, and "service" = "support" (real labels read "Remote~Priority Service";
  people say "priority remote support"). The result names the work type used so a voice user hears what was logged.
- **Never assumed**: anything looser writes nothing and asks. "priority remote" → `needs_confirmation`: "Did you
  mean Remote Support - Priority?" plus a numbered list of the similar work types (sharing a word, closest first);
  several equally good fits → that list to pick from (at most 8 offered); no fit → the similar ones, else all (the message names 8 and counts the rest). The assistant asks the
  person and re-runs with the exact name. Inactive work types never match.
- **`AUTOTASK_WORK_TYPE_ALIASES`**: tenant shorthand (`rush=Onsite Support - Priority; hot remote=102`, or JSON). An
  alias to a work type the tenant doesn't have is reported, never guessed.
- **Regional work types — `AUTOTASK_WORK_TYPE_REGIONS`**: some MSPs keep a copy of their work types per state for a
  tax rule (e.g. "CT - Priority" marks labour taxable in that state). Which copy applies depends on the CLIENT, not on
  what the tech says, so a prefix is mapped to the company State values it covers (`CT=CT,Connecticut; TX=TX`, or
  JSON). The client's state comes from the ticket's company (task → project → company; `update_time_entry` from the
  entry's ticket / task). Client in a region: only that region's work types match, prefix ignored ("priority" → "CT -
  Priority"); a name none of them fits falls back to an ordinary work type only for confirmation, with a note.
  Client elsewhere: other regions' work types are never offered. State unknown: a regional match is only suggested.
  Saying the prefix ("CT priority"), an id or an alias is explicit. Not set → nothing changes. Nothing is tenant-specific
  in the code.
- **`autotask_list_work_types`** (read-only): the active work types with their aliases and region; `name` tests what a
  spoken name matches without writing (add `ticketID` / `taskID` to match as for that client).

## v6.28.1 — 2026-11-22 — Outage breaker per module, not per tenant

- **Fix (before v6.28.0 reaches prod):** the outage breaker counted every endpoint together, so a module-only
  outage — Autotask's Quotes / Opportunities went down for 19 minutes recently, stalling a signed proposal — would
  have stopped EVERY Autotask call after 5 failures. It now keeps a breaker per endpoint: Quotes failing opens
  Quotes' breaker only (its calls fail locally, saying other modules are not affected) while tickets, companies,
  contacts and the rest carry on. The tenant-wide breaker opens only when the failures in a minute span 3 or more
  endpoints.
- Backpressure reports a module outage as `slow` with `moduleOutages: [{ endpoint, seconds }]` (hold work that needs
  it, carry on with the rest); only the tenant-wide breaker is `stop`.

## v6.28.0 — 2026-11-22 — Upstream guard: caller caps, transient retry, outage breaker (#23 §24)

- **Per-caller and tenant concurrency caps**: at most `MCP_MAX_CONCURRENT_PER_CALLER` (4) Autotask calls in flight per
  caller (the tool call's source + user) and `AUTOTASK_MAX_CONCURRENT_TOTAL` (8) for the tenant, in front of the
  per-endpoint gate. Extra calls queue; background work (mirror sync, bulk worker) counts toward the tenant cap only.
- **Transient retry for reads**: a GET / query that fails with a network error, a timeout or HTTP 502 / 503 / 504 is
  retried up to `AUTOTASK_READ_RETRIES` (2) times with exponential backoff and full jitter, its slots released while
  it waits. Writes are never retried (they may have landed), nor HTTP 500 (Autotask's validation errors), nor a
  truncated 2xx body (still fail-closed for the caller).
- **Outage breaker**: `AUTOTASK_OUTAGE_FAILURES` (5) transient failures within a minute → calls fail locally for 30 s
  with a retryable `AutotaskOutageError`; then one test call; a failed test doubles the wait (max 5 min). Backpressure
  reports it as `stop` with `outageSeconds`; the queue depth now includes the new caps.
- Closes the last item of #23 (spec §24); the rest of §24 (endpoint queue, field cache, bounded fan-out, id paging,
  correlation ids) was already in place and is now listed in docs/DESIGN.md.

## v6.27.0 — 2026-11-21 — E-mail a ticket note to the customer from any chat

- **`autotask_notify_ticket`**: posts a client-visible note and arms the tenant's notification trigger (a ticket UDF
  an Autotask workflow rule watches), so Autotask e-mails the note to the Ticket Contact and every additional contact.
  ChatGPT, Copilot, Claude and Nexus can all use it. **Tag** people by contact id or e-mail address (or the company's
  primary contact): they're added to the ticket first so they get the same e-mail; with no Ticket Contact the first
  one becomes it. Defaults to a dry run listing the recipients; every tag must resolve to one active contact of the
  ticket's company or nothing is written; a failed note disarms the trigger; `idempotencyKey` stops a second send.
- **`autotask_create_ticket_note` `notify: true`** (with `tag` / `tagPrimaryContact`; publish must be the rule's client-visible value) does the same in one call;
  without it a note still e-mails no one, and the description now says so.
- New settings `AUTOTASK_NOTIFY_UDF` (off when unset), `AUTOTASK_NOTIFY_VALUE`, `AUTOTASK_NOTIFY_PUBLISH`,
  `AUTOTASK_NOTIFY_NOTE_TYPE`; set-up in docs/NOTIFICATIONS.md.
- Checked live first (read-only, 30 days): the existing Nexus rule sent on all 22 armed tickets, to the contact and
  all 10 additional contacts on them — the gap was only that nothing but four Nexus plans could arm it.

## v6.26.0 — 2026-11-19 — Integration API: picklist labels (company type for CRM sync)

- **`PicklistLabels`** on `/api/v1` reads: a query with `"PicklistLabels": true` (or a by-id read with
  `?picklistLabels=true`) adds `picklistLabels: { field: label }` to each row, so a CRM sync shows a company's type
  (Customer, Lead, Prospect, Vendor, Partner …) and every other picklist by the tenant's own labels. An unknown id
  gives `null`; if the field list can't be loaded the rows still come back and `X-PSArelay-Labels: unavailable`
  says so.
- **`GET /api/v1/{Entity}/entityInformation/fields`**: Autotask's field list (picklist values and labels included)
  for any entity the key may read or write, for systems that keep their own lookup table. Cached by the HTTP layer
  (1 h), so at most one Autotask call per entity per hour.

## v6.25.0 — 2026-11-19 — Sales-cycle correlation, checks and repair (#20 §7)

- **`autotask_report_sales_cycle`** (read-only): each opportunity with the quotes, contracts and projects that carry
  its `opportunityID` (Autotask's own links — nothing inferred is stored), its outcome from the status label (Closed /
  Won / Implemented = won, Lost = lost, else open) and findings: `company_mismatch` (a linked record on another
  company), `won_no_delivery`, `lost_with_delivery`, `won_no_quote`, and `unlinked_delivery` — a contract / project
  with no opportunity on a company whose won deal has none of that kind, starting 30 days before to a year after the
  close. One candidate → a suggested link with a ready dry-run repair call; several → listed for the user to pick.
  Scope by opportunity, company or `createdSince` (capped, `truncated` flag). Each entity's `opportunityID` is checked
  against the live field list first; a tenant without it skips that entity and says so.
- **`autotask_link_to_opportunity`** (repair, dry run by default): sets a contract's or project's `opportunityID`.
  Same-company check, writable-field check, an existing link is replaced and reported, read back after the write;
  already linked → nothing written. Projects go through `autotask_link_project_commercial`'s path.
- Not yet exercised against the live tenant (whether `Contracts.opportunityID` is writable here is unverified — the
  tool checks entityInformation and refuses if not).

## v6.24.0 — 2026-11-19 — Contract labour report: covered vs excluded, burn, forecast (#22)

- **`autotask_report_contract_labour`**: one contract, month by month (default the last 6 months, max 24). Each time
  entry is classified as covered, excluded (an excluded role or work type from the contract's terms — billed
  separately) or non-billable. Block hours drawn apply the contract's block-hour factors to `hoursToBill` (else
  `hoursWorked`). For block-hour contracts each month shows allocated, remaining, overage, forfeited (ended months
  only, use-it-or-lose-it) and burn %. Totals by role and by resource with names, up to 50 excluded entries to
  check, and a current-month forecast: calendar-day pace and the trailing 3-month average against the allocation
  (`under` / `on_track` / `over`). Read-only; one time-entry query scoped to the contract and the window.
- `autotask_report_block_hour_usage` is unchanged (all contracts, no factors / exclusions).
- Not yet exercised against the live tenant.
## v6.23.0 — 2026-11-19 — Ticket additional contacts (#266)

- **`autotask_list_ticket_additional_contacts {ticketID}`**: the contacts on a ticket besides its Ticket Contact
  (TicketAdditionalContacts), each with contactID, name, e-mail and active flag, plus the ticket's company and
  Ticket Contact.
- **`autotask_add_ticket_additional_contact {ticketID, contactID}`**: safe to repeat — a contact already on the
  ticket answers `already_there` and nothing is written. Refuses, writing nothing:
  - a contact from another company than the ticket's (company 0 safe);
  - an inactive contact (`isActive` 0 / 1);
  - the ticket's own Ticket Contact (`already_ticket_contact`), because Autotask would clear the Ticket Contact field;
  - a 31st contact (Autotask's limit is 30).

  Writes through `/Tickets/{id}/AdditionalContacts` and reads the link back. A create that errors but landed is
  reported as added.
- **`autotask_remove_ticket_additional_contact {ticketID, contactID}`**: removes the link only, never the contact,
  and needs `confirm:true`. A contact not on the ticket answers `not_there`.
- **Fix:** `ticketAdditionalContacts` on `autotask_create_ticket` / `autotask_update_ticket` was copied into the
  Tickets payload, but Tickets has no such field (it is a child entity). Those ids are now added after the ticket
  write through the guarded add, and each one's outcome is in the result.
- **`autotask_search_contacts` (plain mode)**:
  - every item now carries **`primaryContact`**, always `true` / `false` (Autotask may send 0 / 1 or leave it out);
  - a new optional `primaryContact` boolean filter: `{companyID, primaryContact: true}` returns the account's primary
    contact in one call. Before, the flag was only on `get_contact`, one read per contact.
- Use case: Nexus reboot reminders e-mail one ticket note to the device contact and the account's primary contact.
- Checked read-only on the live tenant (2026-11-19):
  - TicketAdditionalContacts is `{id, ticketID, contactID}`; create / query / delete, no update.
  - Tickets has no `ticketAdditionalContacts` field.
  - Both the top-level query and `GET /Tickets/{id}/AdditionalContacts` work.
  - `Contacts.primaryContact` is a queryable boolean, and `eq true` is accepted.
- Live write test, run with the user's approval on a closed internal test ticket with an internal mailbox contact.
  Each step returned what it should, and the ticket ended as it started, with no additional contacts:
  - list showed 0 contacts;
  - the add returned `added` (verified);
  - a second add returned `already_there`;
  - list showed 1 contact;
  - remove without `confirm:true` returned `confirmation_required`;
  - remove with it returned `removed` (verified);
  - list showed 0 contacts again.

  This exercised the child POST / DELETE on `/Tickets/{id}/AdditionalContacts`.

## v6.22.0 — 2026-11-18 — Contract terms: blocks, rates, exclusions, retainers, ticket purchases (#22)

- **`autotask_list_contract_terms`**: every billing term on a contract in one read — prepaid hour blocks,
  block-hour factors, role rates, role costs, excluded work types and roles, retainer purchases, ticket purchases —
  with the contract type and counts. A kind that fails to read is reported, the rest still come back.
- **`autotask_create_contract_term` / `update_contract_term` / `delete_contract_term`**: one family, `kind` picks the
  entity. Writes go through `/Contracts/{id}/{Child}`; fields are checked against the live field list (unknown and
  read-only fields refused, required ones enforced, picklists such as status / paymentType by exact label). A block
  must be on a Block Hours contract, a retainer on a Retainer one, a ticket purchase on a Per Ticket one. A create
  matching an existing row (same role / billing code, or same dates and quantity) is a duplicate unless
  `allowDuplicate`; a create that errors but landed is reported, never posted twice. Only the operations Autotask
  allows per kind (exclusions: create / delete; blocks, role costs, retainers, ticket purchases: create / update).
  Dry run by default, `confirm:true` for the write, read back afterwards.
- Not yet exercised against the live tenant (entity operations follow the Autotask REST reference).

## v6.21.0 — 2026-11-18 — Resumable project build with resources, dates and notes; clone a project (#46, #20)

- **`autotask_clone_project`**: copy a project's phases (nested), tasks, hours, task types, descriptions and
  dependencies into a new project for any company (0 included). Task dates move with the new start date (default
  today); resources and the project lead only with `includeResources`. Dry run by default; built by the build
  engine, so re-running the same clone finishes a partial one (build key `clone:<source>:<company>:<name>`).
- **Build engine** (`build_project_from_plan`, `extend_project`): tasks can carry their resource (role defaults to
  the resource's default role) and dates; plans can carry project notes (never written twice, by title). On resume a
  reused task missing its planned resource or dates gets them; the dry run of a resume says what is still missing.
- **Fixed: same-titled tasks were merged.** Resume matched tasks by title across the whole project, so "Install AP"
  under Site A and Site B became one task. Phases now match by (parent, title) and tasks by (phase, title), each
  existing record used once; a task moved to another phase still matches when its title is unique.
- **Fixed: resume on a project with more than 100 tasks re-created tasks 101+** (the existing tasks were read through
  a 100-row page). The build now reads phases / tasks / notes directly, and if that read fails it creates nothing.
- **Fixed: `projectDefaults` never reached Autotask** — `projectType` / `startDate` / `endDate` were sent under those
  names. They map to `type` / `startDateTime` / `endDateTime`; a new project's missing type, status and dates
  default to Client, New, first task start (or today) and last task end (or start + 30 days), listed in
  `defaultsApplied`.
- Not yet exercised against the live tenant.

## v6.20.0 — 2026-11-17 — Close an opportunity as won or lost, with its delivery project (#20)

- `autotask_close_opportunity` (financial, **dry run by default**; the write needs `dryRun:false` + `confirm:true`):
  won → status "Closed", lost → "Lost", resolved by label from the tenant's picklist (`status` overrides a renamed
  label). Sets the close date (default today; noon UTC so the day never shifts), lost date, probability 100 / 0 and the
  win / loss reason + detail — only the fields this tenant has and can write; a missing one is reported (`notSent`),
  an unknown reason label returns the choices. Already closed that way (won also counts "Implemented") → nothing written.
- Won + `createProject:true` also creates the delivery project: type Client, status New, linked by `opportunityID`,
  lead = the opportunity owner, start = close date, 30 days unless dates are given. A project already linked to the
  opportunity is reused, never duplicated; a project failure after the close is reported as `partial` and a re-run
  retries only the project. Read back after writing (`notApplied`).
- `autotask_update_opportunity` now points to it for closing.
- Not yet exercised against the live tenant: the win / loss reason and date field names come from the API reference
  and are only sent when the live field list has them.

## v6.19.0 — 2026-11-17 — Project charges, company locations, sales follow-ups (#20, #21, #22)

- **Project charges** (#20): `autotask_get/search/create/update/delete_project_charge(s)` — the ticket-charge tools for
  projects. Writes go through the project (POST / PATCH /Projects/{id}/Charges); create and update are financial
  (`confirm:true`) and refuse internal text in the invoice name / description; update PATCHes only the given fields and
  reads back old → new (shared with `update_ticket_charge`); delete reads first and refuses a billed charge.
- **Company locations** (#22): `autotask_get/search/create/update_company_location(s)` through
  /Companies/{id}/Locations. Company 0 works. Create returns an active location with the same name instead of a second
  one; update sends only fields that differ and reads back. No delete in the API: retire with `isActive:false` (the
  primary is refused — make another primary first).
- **`autotask_create_sales_followup`** (#21 §9, the last staff tool): a Company To-Do for the caller (or a named
  salesperson) on an opportunity, contact or company — the company is taken from the opportunity / contact and a
  mismatch is refused. Due `when` (local, offset ISO, or a date → 09:00), `inDays` business days, or the next business
  day 09:00 in the salesperson's timezone; action type "Sales" (or the closest label); the same open follow-up on that
  day is returned instead of a second one; `dryRun` previews.
- Not yet exercised against the live tenant: ProjectCharges / CompanyLocations writes and their field lists are taken
  from the API reference.

## v6.18.0 — 2026-11-16 — Appointment tools: book, move, cancel, and find free time (#21)

- Six tools in a new `appointments` category: `autotask_get_appointment`, `autotask_search_appointments` (overlap
  window, one or more resources, from the mirror), `autotask_create_appointment`, `autotask_update_appointment`,
  `autotask_delete_appointment` and `autotask_get_resource_availability`.
- Times: offset ISO, or local wall-clock + `timeZone` (default the resource's location timezone); stored in UTC,
  answered with `startLocal` / `endLocal` too.
- Booking checks the person's other appointments and the service calls they are on: an overlap returns `conflict` and
  writes nothing unless `allowOverlap`. The same resource + title + start + end returns the existing appointment
  (`exists`), so a retry never double-books. Updates PATCH only what changed; moving keeps the length. Delete reads
  first and says what it removed. Create acts as the caller when no resource is named.
- Availability: per person, busy blocks + free slots inside working hours (default 08:00–17:00, weekdays, 30+ minutes,
  nothing before now); with several people, `allFree` = when all of them are free. Up to 10 people, 14 days.
- `autotask_get_my_day` now lists the day's appointments (one more read; from the mirror when it is on).
- Not yet exercised against the live tenant: the Appointments field list was taken from the API reference.

## v6.17.3 — 2026-11-15 — update-psarelay removes old PSArelay images still tagged

- `docker image prune -f` only removes untagged images, so images under the pre-rename name
  (`ghcr.io/gdstechnology/autotask-mcp:latest` / `:rollback`, ~330 MB each) and stray version tags stayed on disk
  after the cutover. Every run now removes them by name, keeping `psarelay:latest`, `psarelay:rollback` and any tag
  a container is named by (`docker rmi` without `-f`; only the two PSArelay names are touched).
- The prod host was cleaned by hand the same day; the script covers other installs and future version tags.

## v6.17.2 — 2026-11-15 — Ticket history index keeps every field changed in one save (#210)

- The rows of one TicketHistory save share an id and a timestamp; the ledger keyed them `th:<id>`, so only the first
  was kept (ticket 211214: 10 rows live, 3 indexed; a company change in the same save as another field vanished).
  Nexus reads this history to learn from technicians' spam and queue moves.
- Keys are now `th:<id>:<12 hex>` = md5(historyAction | field | old | new | unparsed detail), built only from stored
  columns. The index read no longer maps parsed values by history id (it collided the same way).
- Migration 0026 re-keys the stored rows in SQL (same hash; checked against the code on Postgres 16) and clears
  `ticket_history_fetch`, so each ticket's next history read goes live once and fills in the dropped rows. No sweep.

## v6.17.1 — 2026-11-15 — Webhooks refresh every mirrored entity without sending searches live

- TicketNotes and ConfigurationItems webhook callouts now queue the changed row for a re-read, like Tickets,
  Companies and Contacts (they were only written to the audit log: the mapping predated those entities' mirrors).
- A webhook callout queues the row with the new `markStale` instead of `markDirty`. `markDirty` means "PSArelay just
  wrote this" and sends every search of the entity live (or to 503 for a mirror-only API key) for 90 s, so busy
  Tickets / Contacts webhooks could keep the mirror from answering at all. Now only a by-id read of the changed row
  goes live until the next run re-reads it.

## v6.17.0 — 2026-11-15 — Webhooks can watch user-defined fields (#256, e8a136a)

- `autotask_create_webhook` takes `udfFields`: `[{ udfFieldID }]` or `[{ name }]`, plus `isSubscribedField` /
  `isDisplayAlwaysField`. A name is looked up in the webhook's UDF list (the `udfFieldID` picklist of
  `<Entity>WebhookUdfFields`), on the dry run too, so the plan shows the ids. An unknown, ambiguous or unreadable name
  fails before anything is written and lists the UDFs that exist. Duplicates are sent once.
- Why: a Contacts webhook must watch an app-user UDF so the mirror hears about link changes that don't move
  `lastModifiedDate`. Before this, the UDF row needed a raw request.
- Not verified live: that the picklist lists UDFs by name (if not, a name fails cleanly and asks for the id).

## v6.16.0 — 2026-11-12 — Appointments mirrored and writable through the integration API (#255, bc384bd)

- Mirror: `Appointments`, windowed by `startDateTime` (every future booking is mirrored); incremental on
  `updateDateTime` when the tenant's field list has it, otherwise re-read hourly. No migration.
- Integration API: Appointments is writable (create, PATCH to move / rename, DELETE to cancel when the key may delete).
- `docs/INTEGRATION_API.md` gains a Bookings section (Appointments vs service calls).

## v6.15.0 — 2026-11-11 — Integration API writes (#254, 7668e1a)

- Keys may create, update and delete through PSArelay: per key "May write" entities (none by default), "May delete"
  and writes per hour (default 200). Migration 0025 (`api_key.write_entities`, `allow_delete`,
  `write_hourly_limit`; `api_key_write` log).
- `POST /api/v1/{Entity}`, `PATCH /api/v1/{Entity}` (`{ id, …fields }`), `DELETE /api/v1/{Entity}/{id}` and
  Autotask's child URLs. PUT is refused (it blanks unsent fields). Financial entities aren't writable here.
- Writes use PSArelay's own Autotask connection (thread gate, 429 cooldown), are refused under backpressure "stop"
  and when the read-only switch or a read-only plan is on, and the mirror re-reads what they changed.
- `Idempotency-Key` is claimed before the write: a repeat replays the first answer; an unclear one (timeout) is never
  re-sent. Every write is logged; the Integrations page lists recent writes.
- Why: the time module needs to log time, and the point of the API is that all of a tenant's Autotask traffic goes
  through PSArelay, which knows the limits.
- Fix: the Keys panel showed the text "null", and the key name box was unstyled.

## v6.14.0 — 2026-11-11 — Integration read API (#253, 21d49de)

- `/api/v1` on the MCP port, in Autotask's request shapes: `POST /{Entity}/query`, `GET /{Entity}/{id}`, `GET /`
  (key, caps, use, freshness). Answered from the Postgres mirror (no Autotask call); headers say mirror / live and the
  copy's age.
- A mirror miss answers 503 with the reason, unless the key allows live reads (one call, within its live cap, never
  under backpressure).
- Keys (`psk_`, migration 0024): their own table, so a key never opens `/mcp` and an MCP token never opens `/api/v1`.
  SHA-256 only, shown once. Per key: entities, live, outside use (off = private network only), hourly caps, expiry.
  New console page **Integrations**; create / edit / revoke are logged.
- Why: time / CRM modules and report jobs stop counting against the tenant's 10,000 calls/hour and 3 threads per
  endpoint.

## v6.13.0 — 2026-11-05 — Create and update catalog Services (#252, 16c429c)

- `autotask_create_service` / `autotask_update_service`: financial, dry run by default, writes need
  `dryRun:false` + `confirm:true`. Fields checked against the tenant's live Services field list; `periodType` by id or
  label; the billing code must exist and be active; 0 is a valid price or cost.
- Duplicates: an exact SKU always refuses; an exact name refuses unless `allowDuplicateName`.
- Update PATCHes only changed fields and shows every before → after (a PUT-only zone gets the full merged record);
  read back after every write. A create whose POST errors re-reads the catalog instead of posting twice.
- Read-only: `autotask_get_service_field_info`, `autotask_find_service_by_sku`, `autotask_validate_service`.
- Customer-facing text is refused if it carries cost / markup / supplier notes.

## v6.12.1 — 2026-11-05 — Ticket charges can be corrected; no cost on invoice text (#251, df5b068)

- `update_ticket_charge` PATCHes `/Tickets/{ticketID}/Charges` (TicketCharges has no top-level update route: PATCH
  404, PUT 405), reads the charge back and reports each field old → new.
- Charge names / descriptions print on the invoice: create / update refuse cost figures, markup, supplier / pickup,
  serial-number or PO notes (`allowInternalText` for a false alarm); `add_ticket_materials` likewise.
- Why: a charge went on with our cost and markup in its description, and the correction failed.

## v6.12.0 — 2026-11-05 — Ticket materials (#249, b68ed2d) and customer re-engagement report (#250, 1a5abef)

- `autotask_add_ticket_materials`: ticket number + `{ query or productId, quantity }` per line; resolves only when
  unambiguous, prices from the catalog, charge type / status from picklist defaults; a product already on the ticket
  is skipped. Dry run by default; writes need `confirm:true`; each charge is read back. `find_product` returns prices;
  `billableToAccount` now maps to `isBillableToCompany` (it was ignored).
- `autotask_report_customer_reengagement`: last customer-facing touchpoint per active customer company, from the
  mirror in three SQL reads (0 Autotask calls). Only work by a person counts (published notes, time, CRM to-dos,
  opportunities, service calls; never resource 4, API users or the MCP). Optional .xlsx.

## v6.11.0 — 2026-11-02 — Every read tool is marked read-only (#248, 5ce83b9)

- 63 read tools had no `readOnlyHint`, so Microsoft 365 Copilot asked the person to Confirm every lookup. Every
  get / search / list / find / query / count / report tool is now read-only unless it writes; a test checks the
  marker reaches clients in a real `tools/list`.

## v6.10.2 — 2026-10-27 — "My day" readable; "my tickets" (#247, a013480)

- `autotask_get_my_day` assigned tickets carry status / priority / queue labels, the company name and a ticket link;
  missing-time items name their ticket.
- `search_tickets` `assignedToMe: true` fills the resource from the verified sign-in.

## v6.10.1 — 2026-10-26 — "Act as me" knows a signed-in person (#246, 9271299)

- `resolveCaller` uses the identity of a verified token (Copilot SSO, console-login sign-ins), so my-day, log-my-time
  and the other act-as tools stop asking "who are you?".
- `search_tickets` rows carry status / priority / queue labels and a ticket link.
- Microsoft 365 links record "Last used" (at most one write per person per 5 minutes).

## v6.10.0 — 2026-10-26 — Microsoft 365 Copilot single sign-on (#245, a351b18)

- Copilot's Entra SSO sends the person's Entra token on `/mcp`; PSArelay verifies it against Microsoft's published
  keys (trusted tenants, audience, the Enterprise token store as client, expiry, scope, no guests).
- The person is linked to their Autotask resource when exactly one active resource matches (email / email2 / email3,
  then userName); API users (`licenseType` 7) and resource 4 are never linked. Unlinked people are told to ask their
  administrator and nothing runs. New console page **Microsoft 365**. Migration 0023.

## v6.9.0 — 2026-10-26 — Copilot can connect; administrators choose AI clients (#244, c4123c4)

- Copilot's connector registers by DCR but needs a client secret: `/oauth/register` issues one for
  `client_secret_post` / `_basic` and for an unspecified method (checked only when sent). Public clients unchanged.
  Only the hash is stored (migration 0022).
- Settings → Security → **AI clients allowed to connect** (default all; `MCP_AI_CLIENTS`): an unticked client is
  refused at registration and sign-in, its sign-ins end at the next refresh, and its card is hidden on Connect.

## Unreleased — Console: free-trial strip and "Choose a plan"

- A strip under the top bar on every page while the plan is a trial or read-only: days left, read-only, and
  **Choose a plan**; an ended trial shows it in red.
- Plan page: a "Keep PSArelay after your trial" panel (plan picker, note, **Request this plan** → `platform.plan_requested`).
- Settings: **Allow write tools** is disabled with the reason while the plan is read-only; the dashboard no longer
  shows the generic read-only banner for a read-only plan.

## Unreleased — Free trials and read-only plans in the licence

- Licence claims `trial` and `readOnly` (a trial is read-only unless `readOnly: false`). A read-only plan
  locks every write tool like a missing module (refused with how to choose a plan, listed as 🔒), stops the
  bulk worker, and refuses turning **Allow write tools** on (`409 plan_read_only`; the setting shows `lockedByPlan`).
- An ended trial has no grace period: every module is locked until a plan is chosen; discovery tools, setup and
  the console stay open. The Plan view adds `trial`, `readOnly` and `writeLock`; the detail shows days left.
- `PSARELAY_LICENSE_FILE`: the control plane can rewrite the licence file to renew, upgrade or end a trial
  without a restart (re-read every minute). A missing, unreadable or empty file gives core only, never self-hosted.
- `POST /api/plan/request` with `plan` sends the new `platform.plan_requested` notification (billing stays
  with the provider: GDS invoices).

## Unreleased — Deploy runbook matches the live layout

- `DEPLOY.md` described a `scripts/build-image.sh` + `docker run --name autotask-mcp`
  deploy that is not what runs. Prod (verified 2026-09-29) is a single `autotask-mcp`
  service in the `n8n` compose project (`/opt/n8n`, container `n8n-autotask-mcp-1`,
  `127.0.0.1:18080`) tracking the `:latest` image published by `release.yml`. The
  runbook now covers that path: back up `{{.Image}}` of the live container, then
  `docker compose pull/up -d autotask-mcp`, then check `version` in `/health`.
  Rollback re-pins the saved image ID in the compose file.
- `deploy/docker-compose.prod.yml` is kept but now opens with a header saying it
  is the reference **target** two-instance design. There is no `autotask-mcp-gpt` /
  `:18081` in prod.

## Unreleased — Phase 2 P0 repair & foundation

Completes the P0 "Repair & Foundation" block of the Phase 2 Development &
Testing punch list (2026-09-16) — items 1-5 (the reported defects and the
contract tests around them) and items 6-8 (the write foundation).

Two defects were reported; both turned out to be instances of wider classes, and
two of the three remaining items turned out to be partly built already. The audit
is what this entry mostly records. Field names and mutability below were read from
this tenant's live `entityInformation/fields`, not assumed.

### Safe orchestration — MCP-CORE-004 / MCP-CORE-005
- `dryRun` existed on exactly one tool (`create_maintenance_ticket`), written inline.
  Extracted to `utils/write-plan.ts` as the shared envelope every orchestrating
  write now returns: `{ status, validation, ... }` where status is
  `validation_failed` | `duplicate` | `dry_run` | a tool-specific success label,
  and anything but the success label means **nothing was written**. `validation`
  is the ordered trail of every precondition checked, including the ones that
  passed — that is what makes a dry run reviewable. The orchestrator was
  refactored onto it with its 16 existing tests unchanged, which is the evidence
  the abstraction did not bend its contract.
- Read-after-write coverage extended: `create_configuration_item` is registered
  in `CREATE_TOOL_META` with `verifyRead`, and `link_project_commercial` confirms
  field-by-field that the write actually landed.

### Configuration item lifecycle writes — MCP-CI-001
- CI reads (search, entitlement, coverage gaps) were strong; there were **no CI
  write tools**. Adds `autotask_create_configuration_item` and
  `autotask_update_configuration_item`.
- The service had `createConfigurationItem`/`updateConfigurationItem` already, but
  they were unguarded passthroughs over the top-level `POST /ConfigurationItems`
  route with **no callers anywhere** — dead code. Replaced.
- Live schema (`ConfigurationItems/entityInformation/fields`) drove the design:
  `companyID` is REQUIRED but READ-ONLY, so creation goes through the
  `Companies/{id}/ConfigurationItems` child route (§4.2 precedent) and a CI can
  **never be moved between companies** — the update path refuses it with that
  explanation. There is no lifecycle/status picklist on the entity either, so
  retire is `isActive: false`.
- Writes are filtered to the 33 fields Autotask actually accepts; the read-only
  `rmm*`/`ssl*` audit surface it populates from the RMM integration is dropped
  with a warning instead of failing the write.
- Guards Autotask does not enforce: a referenced contract or parent CI must
  belong to the same company as the CI. A CI covered by another company's
  contract reports false entitlement.

### Project commercial linkage — MCP-PROJ-001
- Neither `create_project` nor `update_project` exposed `contractID` or
  `opportunityID`, so a project could not be attached to the commercial record it
  bills against. Both are writable on Projects (verified live).
- Adds `autotask_link_project_commercial`: validates that contract and
  opportunity belong to the **same company as the project** (Autotask will
  happily point a project at another company's contract, silently misrouting its
  billing), that the contract is active and unexpired, skips a no-op re-link as
  `duplicate`, supports `dryRun`, and reads the link back field-by-field.
- Three fields `update_project` advertised are not writable Projects fields at
  all and were being forwarded to no effect: `estimatedTime` (read-only, rolled
  up from tasks) and `assignedResourceID`/`assignedResourceRoleID` (Task fields).
  They remain accepted as arguments so nothing breaks, are marked IGNORED in
  their descriptions, and are no longer sent upstream.
- The department field is `department`, not the advertised `departmentID`, so
  that value was silently dropped on every update. Both spellings now work.

### Tests (items 6-8)
- `tests/phase2-write-foundation.test.ts` — the envelope's no-write invariant, CI
  child-route creation, the read-only `companyID` refusal, unwritable-field
  stripping, both cross-company ownership guards, dry-run, duplicate detection,
  and `verified: false` when a write is accepted but not applied.
### Pagination — MCP-DEF-001 / MCP-CORE-001
- **`page` was accepted and discarded by 7 of the 9 search tools that advertised it.**
  Only `searchCompanies` and `searchTasks` honored it; every other search read
  `pageSize` into `maxRecords` and ignored `page`, so page 2 re-issued the same
  first-N query and returned page 1's records while reporting itself as page 2.
  Reported against `autotask_search_time_entries`; also affected tickets,
  contacts, projects, resources, billing items and approval levels. `page` is now
  also exposed on `search_service_calls` and `list_phases`, whose services gained
  paging here.
- Added `AutotaskService.paginate()` / `queryPaged()` — one implementation of the
  fetch-and-slice pattern Autotask's cursor-only API forces (no offset parameter),
  replacing the copy that existed in two methods and was missing from eight.
- Search methods now return `PagedResult<T>` (`items`, `page`, `pageSize`,
  `hasMore`) instead of a bare array, and the handler carries that metadata into
  the compact response. **`hasMore` is now honest:** it comes from over-fetching a
  single record past the window, not from `items.length >= pageSize`, which
  reported every exactly-full final page as "there is more".

### Service call date filtering — MCP-DEF-002 / MCP-CORE-002
- `autotask_search_service_calls` advertised `startAfter`/`startBefore`/`companyId`
  while the service only read `startDate`/`endDate`. Every filter was dropped and
  the query fell through to the MATCH_ALL sentinel — a request scoped to 2026
  returned service calls from 2007. Both bounds now constrain `startDateTime`
  (the old upper bound filtered `endDateTime`, dropping any call that started
  inside the window but ran past it); `startDate`/`endDate` remain as aliases.
- `searchResources` likewise dropped the advertised `isActive` and `resourceType`.

### Tool catalog parity — MCP-CORE-003
- 8 registered business tools were unreachable through category discovery:
  `update_contact`, `find_or_create_contact`, `update_project`,
  `get_invoice_details` and the four `ticket_checklist_item` tools. All are now
  categorized; the 5 remaining uncategorized tools are meta-tools (discovery,
  router, raw escape hatch) and are allowlisted as deliberate.

### Tests (items 1-5)
- `tests/phase2-pagination-contract.test.ts` — table-driven across all 10
  paginated searches: page advances, no duplicate ids across pages, the walk
  terminates, `pageSize` is respected, a full final page reports `hasMore: false`,
  and a page past the end is empty rather than a repeat of page 1. Plus an
  end-to-end check that the metadata survives into the tool response.
- `tests/phase2-date-filter-contract.test.ts` — asserts on the filter payload sent
  upstream, so a rename on either side of the schema/service boundary fails here
  instead of silently returning the whole table.
- `tests/phase2-tool-catalog-parity.test.ts` — registered tools == category union
  (minus the meta-tool allowlist), no phantom or duplicated entries. Closes the
  drift class that had gone unenforced for months.

---

## 2.19.0-gds — 2026-08-26 — First GDS production release

Cut over live on **the production host** (docker-compose, local build from this fork,
`/health` → `2.19.0-gds`), replacing the upstream `ghcr.io/wyre-technology/autotask-mcp`
pinned image. All items below verified against the code with mocked-HTTP unit
tests (316 passing at release).

### Route & payload correctness (Phase 1)
- **#2 (`fd69545`) — child-route creates + ticket role (§4.2–4.4).**
  `createContact` → `POST /Companies/{companyID}/Contacts` (companyID required);
  `createServiceCallTicket` → `POST /ServiceCalls/{id}/Tickets`;
  `createServiceCallTicketResource` → `POST /ServiceCallTickets/{id}/Resources`;
  restored `assignedResourceRoleID` to the ticket writable-field allowlist so
  typed assignment updates keep the role Autotask requires.

### HTTP layer
- **#3 (`bf78601`) — batched `in` query helper (§7.19).** `AutotaskHttpClient.queryByIds()`:
  dedupe + sort IDs → 200-per-chunk `in` queries under bounded concurrency →
  paginate each chunk → dedupe by id → surface per-chunk failures. (Cursor
  pagination §7.18 and 429/threshold handling §7.2 already existed in `query()`/`request()`.)

### Safety & resolution
- **#4 (`ad108a8`) — canonical reference resolver + protected-company guards (§7.30–7.31).**
  Read-only `autotask_resolve_record_reference` resolves a `T…` number to a
  single Ticket **or** Task (queries both, never infers from the prefix;
  matched/ambiguous/not-found). `utils/company-guard.ts`: `updateCompany` refuses
  to rename/reclassify/deactivate protected accounts (company `0` +
  `AUTOTASK_PROTECTED_COMPANY_IDS`); `createCompany` rejects non-company names
  (webmail/greeting/CTA/sentence).

### Response normalization
- **#5 (`3eabb99`) — one create-result contract (§5/§7.1).** Every create tool
  returns `{ id, entityType, parentType?, parentId? }` as `data`, normalized once
  centrally in `callTool` via `utils/create-result.ts` + `CREATE_TOOL_META`. (BREAKING:
  create `data` was a bare number → now `data.id`.)
- `c5cddf9` — follow-up: register `autotask_create_company_todo` in `CREATE_TOOL_META`.

### Calendar / executive-assistant objects (Phase 2)
- **#6 (`57618c4`) — CompanyToDos + router intent (§4.1/§4.10).** Six typed tools
  (get/search/create/update/complete/delete) via company child routes; actionType
  resolved from live picklist metadata (default "General"); `completedDate`
  completion; open-only search. Router matches a To-Do/follow-up intent before
  time-tracking so "sales follow-up To-Do" no longer misroutes to a time entry.

### Validation & tenant-aware resolution
- **#8 (`f65543e`) — owner / note limit / name search / opportunity update (§6.1–6.3, §4.7).**
  `createCompany` resolves `ownerResourceID` (supplied or
  `AUTOTASK_DEFAULT_OWNER_RESOURCE_ID`) and fails fast otherwise; contact `note`
  validated to 50 chars (opt-in `truncateNote`); contact search builds a combined
  firstName+lastName group + exact-email match; added `updateOpportunity` +
  `autotask_update_opportunity` via collection `PATCH /Opportunities`.

### Ticket & time completeness (Phase 3)
- **#9 (`355c50c`) — ticket-create fields, move-ticket, time-entry CRUD (§4.5/4.6/4.8).**
  Added `dueDateTime`/`companyLocationID`/`configurationItemID` to ticket create/update;
  `autotask_move_ticket_to_company` (resolves the target company's primary
  `CompanyLocations`, sets companyID+companyLocationID together, clears the
  contact unless supplied, refuses to move a CI-linked ticket unless forced,
  reads back); `autotask_get_time_entry` + `autotask_update_time_entry` (fractional
  hours, `hoursWorked` vs `hoursToBill`, `showOnInvoice`/`billingCodeID`).

### Build, dependency & release (Phase 5)
- **#7 (`7cdd90f`) — dependency source (deps).** Repointed dev-only `autotask-node`
  from the private `@wyre-technology` GitHub Packages alias to the public
  `github:GDSTechnology/autotask-node` fork (pinned), so `npm ci` needs no
  registry token.
- **#10 (`d088931`) — token-free Docker + release tooling (Phase 5).** Dockerfile
  drops the private-registry `.npmrc`/`GITHUB_TOKEN`; `scripts/build-image.sh`
  builds a traceable image (VERSION/COMMIT_SHA/BUILD_DATE → `/health`);
  `DEPLOY.md` deploy + rollback runbook for the production host.

### Housekeeping
- `fa5918f` — removed a stray `file:../autotask-node` link + lockfile churn that
  the initial Phase-1 PR (#1, `e476e5b`/`701c7df`) had bundled onto `main`.

---

### Notes
- **autotask-node** is a public GDS fork (`github:GDSTechnology/autotask-node`),
  dev-only — the runtime is a native-`fetch` client; the SDK is pruned from the
  production image.
- **Independent project:** this is a standalone GDS Technology project, originally
  derived from `WYRE-AI/autotask-mcp` (Apache-2.0) and now developed separately.
  The GitHub fork relationship and the `upstream` tracking remote have been
  removed; the codebases have diverged and are no longer reconciled.
