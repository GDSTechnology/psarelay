# PSArelay

[![CI](https://github.com/GDSTechnology/psarelay/actions/workflows/ci.yml/badge.svg)](https://github.com/GDSTechnology/psarelay/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/GDSTechnology/psarelay)](https://github.com/GDSTechnology/psarelay/releases/latest)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](https://www.gnu.org/licenses/agpl-3.0)
[![Node.js](https://img.shields.io/badge/node-%3E%3D22.24-brightgreen.svg)](https://nodejs.org/)

**The MCP server for MSPs and IT professionals: your PSA, relayed to AI and automation — safely.**

PSArelay is a [Model Context Protocol](https://modelcontextprotocol.io/) server and automation platform for Autotask PSA. ChatGPT, Claude,
n8n and any other MCP client get **more than 360 tools** across tickets, time, projects, contracts, billing, CRM and
reporting — plus the parts that make it safe to run against a live tenant: a Postgres mirror that answers
most reads without touching Autotask, change plans that a person approves by hash, paced bulk jobs, tenant-wide
throttling and a web portal.

**Direct to the Autotask REST API.** PSArelay is GDS Technology's own MCP server. It reads and writes Autotask only through the
REST API, with an API user you control. It doesn't use, need or connect to Kaseya's MCP server.

**Autotask today, other PSAs under evaluation.** PSArelay is built for MSPs and IT professionals. Autotask PSA is the one platform it
supports now; we're evaluating connectors for others. Tell us which PSA you use in
[GitHub Issues](https://github.com/GDSTechnology/psarelay/issues).

**Free to self-host** (AGPL-3.0), or **let us host it** for you — the same model MSPs know from CIPP.

| | |
|---|---|
| **Docs** | [docs.psarelay.app](https://docs.psarelay.app/) — guides and the full tool reference |
| **Hosted plans** | [psarelay.com](https://psarelay.com) |
| **Hosted portal** | [psarelay.app](https://psarelay.app) |

It started as a fork of [WYRE-AI/autotask-mcp](https://github.com/WYRE-AI/autotask-mcp) (formerly published
here as *autotask-mcp*) and runs in production as the automation layer of an Autotask MSP (ChatGPT + n8n +
Claude), hardened against real tenant data.

---

## Contents

- [What it does](#what-it-does)
- [How it fits together](#how-it-fits-together)
- [Safety model](#safety-model)
- [Quick start](#quick-start)
- [Production deployment](#production-deployment)
- [Configuration](#configuration)
- [Autotask API limits](#autotask-api-limits)
- [Documentation](#documentation)
- [Development](#development)
- [Credits & license](#credits--license)

## What it does

| Area | Highlights |
|---|---|
| **Tickets & service desk** | Search, create, update (partial `PATCH` — never blanks fields), additional contacts, notes, e-mail a note to the contact and tagged people from any chat (`notify_ticket`, [docs/NOTIFICATIONS.md](docs/NOTIFICATIONS.md)), attachments and the originating email, charges, checklists, ticket history and who-changed-what, `get_ticket_by_number`, move a ticket to another company with its routing in one write, an interactive ticket card in MCP Apps hosts. |
| **Time & billing** | Time entries (incl. bulk and "log my time"), billing items approve-and-post, expense reports, timesheet-lock aware errors, `my_day`. |
| **Calendar & appointments** | Book, move and cancel appointments in local time (stored in UTC, answered in both), overlap checks against other appointments and service calls, rerun-safe booking, free time across up to 10 people for finding a meeting slot, and "schedule a sales follow-up" on an opportunity or contact. |
| **Projects** | Projects, phases, tasks, predecessors, notes, project charges; generate a labour plan and build a project from it (resources, dates and notes included; resumable), or clone an existing project. |
| **Contracts & financial** | Contracts, services, bundles, adjustments, charges, contract terms (prepaid blocks, block-hour factors, role rates and costs, exclusions, retainers, ticket purchases), quotes, opportunities (incl. close won / lost with the delivery project, and a sales-cycle check of opportunity → quote → contract / project links with a dry-run repair), invoices — including the contract writes the API makes awkward (adjustments verified by effect). |
| **Commerce** | Sell through Autotask: an offering catalog (recurring plans and add-ons per user, one-time services), quotes, and orders that set up company, users, contract, services, delivery ticket and charges in one approved plan — then track each order to its invoice and payment. → [COMMERCE](docs/COMMERCE.md) |
| **Vendor billing reconciliation** | Import vendor invoices (Pax8 first), map them to contracts, find what isn't billed / billed wrong / priced under cost, a pricing policy (retail uplift with a margin floor), pre-invoice checks, customer price-change notices, and change plans that fix it. → [VENDOR_BILLING](docs/VENDOR_BILLING.md) |
| **Companies & contacts** | Search / create / update with name guards (no "Gmail" or "Hi John" companies), company locations / sites, duplicate finders, a **safe merge** workflow (ID-only plans of Autotask UI steps, verified afterwards) and **bulk cleanup** of placeholder companies and junk contacts. → [MERGE](docs/MERGE.md) |
| **Reports** | Unbilled work / revenue leakage, block-hour usage, contract labour by month (covered vs excluded, block-hour factors, burn and forecast), SLA compliance, ticket throughput, project P&L, contract recurring revenue, time-entry compliance, activity without time, inventory reorder / stale stock. |
| **Audit & activity** | A ticket-history index, an activity feed, resource daily audits; actors classified as person / integration / system so automation is never mistaken for a technician. |
| **Products & catalog** | Products, services, bundles; duplicate products, catalog standardisation plans; inventory fulfillment of charges — which stocked items belong to each charge, and a purchasing-backlog reconciliation (ready to deliver / on order / from stock / needs purchase / non-stock; read-only). → [INVENTORY-FULFILLMENT](docs/INVENTORY-FULFILLMENT.md) |
| **Service calls, to-dos, CIs, resources** | Dispatching, company to-dos, configuration items with entitlement, resources and roles. |
| **Webhooks** | Create and manage Autotask outbound webhooks; signed delivery to n8n. → [N8N_WEBHOOKS](docs/N8N_WEBHOOKS.md) |
| **Platform** | Postgres mirror tools (`shadow_query`, `shadow_aggregate` — 0 Autotask calls), `get_backpressure` for dispatchers, `report_gap` (agents report what's missing), `execute_tool` / `list_category_tools` for clients with a stale tool list. |

The exact list is in [`src/handlers/tool.definitions.ts`](src/handlers/tool.definitions.ts).

## How it fits together

```mermaid
flowchart LR
  subgraph Clients
    GPT[ChatGPT]
    CL[Claude]
    N8N[n8n / cron]
  end
  subgraph MCP[PSArelay server]
    T[360+ tools<br/>+ safety gates]
    W[Bulk-job worker]
    C[Admin console]
  end
  PG[(Postgres<br/>mirror · plans · jobs · audit)]
  AT[Autotask REST API]
  GPT & CL & N8N -->|MCP / HTTP| T
  T -->|reads answered locally| PG
  T -->|misses, writes| AT
  W -->|paced writes| AT
  PG <-->|incremental sync| AT
  C --- PG
```

- **Postgres mirror** (optional, recommended): 18 entities — tickets, notes, time entries, tasks, projects,
  companies, contacts, contracts, services, billing items, invoices and more — kept current by watermark /
  window sync and a nightly **mirror check** that re-reads a random sample and repairs differences. In
  production it answers about **80% of reads** with no Autotask call. → [POSTGRES](docs/POSTGRES.md)
- **Setup check** (`autotask_setup_check` and the console's Setup page): connection, the API user, live read-permission probes per module with the write access each needs, mirror progress, and how to connect each AI client.
- **Admin console** (optional): server health, Autotask API usage (whole tenant vs this MCP), who is calling,
  reads per entity, mirror status, feature switches without a restart, a **Requests** page for missing
  capabilities, **Bulk jobs** and **When does the team work?** (activity per hour, by person / integration).
  → [ADMIN](docs/ADMIN.md)

## Safety model

The server assumes it is talking to a live production tenant and to clients that sometimes guess.

| Guard | What it does |
|---|---|
| **Partial writes** | Updates `PATCH` only the fields given. A `PUT` replaces the whole record and blanks what it leaves out — the typed tools never do that. |
| **Dry runs & confirmation** | Destructive and bulk tools default to a dry run and need an explicit confirm; descriptions say so (CI enforces it). |
| **Change plans** | Pricing, contract, catalog and merge changes are built as a **plan with a hash**, reviewed, then executed (or turned into UI steps); executions are re-run safe and can be reverted where the API allows. |
| **Bulk jobs** | Mass changes are prepared from the mirror, **approved by hash** by a person, run a **canary** first, then a paced worker writes — slower in business hours, nothing in **quiet hours**, backing off from 40% tenant usage and stopping at 65%. Records with history are excluded; for placeholder cleanups every email address is checked tenant-wide so real people are kept. |
| **Read-only switch** | One console switch stops every write — tools and background jobs. |
| **Login protection** | A rejected login pauses all calls; repeated failures hold the tenant until an administrator retries, so a bad secret can't lock the API user. |
| **Throttling** | A 429 starts a local cooldown (no retry storms), at most 2–3 concurrent calls per endpoint plus per-caller and tenant caps, jittered retry of transient read failures (never writes, never HTTP 500), an outage breaker, and `get_backpressure` tells dispatchers ok / slow / stop. → [THROTTLING](docs/THROTTLING.md) |
| **Company 0** | The tenant's own company is protected from rename, reclassification and inactivation. |
| **Operation log** | Every write is recorded per tool call (who, what, which records), with durable idempotency keys. |

## Quick start

**Claude Desktop** — build the bundle from source (`npm ci && npm run build && npm run pack:mcpb`), open the
resulting `.mcpb` file in the repo root, and enter your Autotask username, secret and integration code.

**Claude Code:**

```bash
claude mcp add psarelay -e AUTOTASK_USERNAME=api-user@example.com -e AUTOTASK_SECRET=your-secret -e AUTOTASK_INTEGRATION_CODE=your-code -- npx -y github:GDSTechnology/psarelay
```

**Docker (HTTP, for ChatGPT / n8n / remote clients):**

```bash
docker run -d --name psarelay -p 8080:8080 -e AUTOTASK_USERNAME=api-user@example.com -e AUTOTASK_SECRET=your-secret -e AUTOTASK_INTEGRATION_CODE=your-code --restart unless-stopped ghcr.io/gdstechnology/psarelay:latest
```

Clients connect to `http://<host>:8080/mcp` (MCP Streamable HTTP); `GET /health` returns the version, API usage and backpressure.

**From source:**

```bash
git clone https://github.com/GDSTechnology/psarelay.git && cd psarelay
npm ci && npm run build
node dist/entry.js        # stdio; MCP_TRANSPORT=http node dist/index.js for HTTP
```

Create the API user in Autotask (Admin → Resources, license type *API User*, an API-tracking integration code)
with the security level your tools need. The API zone is detected from the username.

> **Permissions PSArelay needs.** People's changes are sent as them (Autotask impersonation), so the API user's
> security level must tick **Web Services API → Resource Impersonation → View, Add, Edit** (and Delete where offered)
> on every row: Tickets, Ticket Notes, Service Calls, Time Entries, Attachments, To-Dos, Accounts, Contact, Notes,
> Configuration Items & Subscriptions, Projects, Project Notes, Task Notes. That grants nobody extra rights: each
> person is still limited by their own level. The built-in *API User (system)* level can't be edited and allows none of it: copy it, tick these,
> and give the copy to the API user. Each person's own level must allow the action and being impersonated. The
> console's Setup page checks this (*Acting as people*). The full list, module by module, is on the website:
> **Getting started → Autotask permissions**. On the same level tick **Other → Webhooks → Can create Webhooks** and
> set **Maximum number of Webhooks** (e.g. 50): without it the API user can't list or create webhooks.

## Production deployment

Releases are cut by semantic-release on every merge to `main` and published to
`ghcr.io/gdstechnology/psarelay` (`:latest` and the version tag).

Run it as a docker-compose service next to Postgres (see [DEPLOY.md](DEPLOY.md) for the full runbook:
layout, env, verify, rollback). Updating is one command on the host — install it once from the image:

```bash
docker run --rm --entrypoint cat ghcr.io/gdstechnology/psarelay:latest /app/deploy/update-psarelay.sh > /usr/local/bin/update-psarelay && chmod +x /usr/local/bin/update-psarelay
```

```bash
update-psarelay
```

It touches only PSArelay service: pulls, keeps the previous image as `:rollback`, runs database
migrations, restarts, waits for `/health` and prints the version — and refuses while a bulk job is preparing.

- **Postgres layer** (mirror, plans, bulk jobs, audit): [POSTGRES](docs/POSTGRES.md)
- **Admin console** (guided setup wizard, Cloudflare Tunnel walkthrough): [ADMIN](docs/ADMIN.md)
- **Integration API** (other systems read from the mirror and write through PSArelay, keyed per system): [INTEGRATION_API](docs/INTEGRATION_API.md)

## Configuration

| Variable | Default | |
|---|---|---|
| `AUTOTASK_USERNAME` / `AUTOTASK_SECRET` / `AUTOTASK_INTEGRATION_CODE` | — | API user credentials (required) |
| `AUTOTASK_API_URL` | auto-detected | Override the zone URL |
| `AUTOTASK_IMPERSONATION` | `off` | `on`: writes are recorded as the identified requesting user |
| `MCP_TRANSPORT` / `MCP_HTTP_PORT` / `MCP_HTTP_HOST` | `stdio` / `8080` / `0.0.0.0` | Transport |
| `MCP_REQUIRE_TOKEN_OUTSIDE` | `true` | Require sign-in or a token on `/mcp` for calls from outside the private network (needs Postgres) |
| `MCP_REQUIRE_TOKEN` | `false` | Require an access token on `/mcp` (tokens: console → Access) |
| `MCP_PG_ENABLED`, `MCP_PG_*` | off | Postgres layer → [POSTGRES](docs/POSTGRES.md) |
| `MCP_PG_SHADOW_*` | | Mirror sync interval, budget, pause threshold (85%), serving reads |
| `MCP_ADMIN_ENABLED`, `MCP_ADMIN_PORT` | off / `8090` | Admin console → [ADMIN](docs/ADMIN.md) |
| `MCP_BULK_SLOW_AT_PCT` / `MCP_BULK_STOP_AT_PCT` | `40` / `65` | Bulk-job back-off by tenant API usage |
| `AUTOTASK_MAX_CONCURRENT_PER_ENDPOINT` | `2` | Concurrent calls per endpoint (Autotask allows 3) |
| `MCP_MAX_CONCURRENT_PER_CALLER` | `4` | Calls in flight per caller (source + user); the rest queue |
| `AUTOTASK_MAX_CONCURRENT_TOTAL` | `8` | Calls in flight for the whole tenant |
| `AUTOTASK_READ_RETRIES` | `2` | Retries of a read after a network error / timeout / 502–504 (0 = off) |
| `AUTOTASK_OUTAGE_FAILURES` | `5` | Transient failures in a minute on one endpoint that open its outage breaker (3+ endpoints failing → the whole tenant) |
| `AUTOTASK_WORK_TYPE_ALIASES` | — | Extra names for work types, e.g. `rush=Onsite Support - Priority; hot remote=102` (or JSON). Default for the console setting, editable live. Names in any word order already match without it |
| `AUTOTASK_WORK_TYPE_REGIONS` | — | Regional copies of work types (e.g. per-state tax): a tag word in the names = client company States, `CT=CT,Connecticut; TX=TX` (or JSON). Default for the console setting, editable live. A client in a region gets only its work types; other clients never see them |
| `MCP_PUBLIC_URL` | — | The address AI clients use for this server; the console's Setup page shows it with connection steps |
| `LOG_LEVEL` / `LOG_FORMAT` | `info` / `simple` | `json` for production |

Most operational settings (read-only switch, mirror serving, caller names, actor registry, notifications to
Discord / Teams / Slack) are changed live in the console. The full list is in [DEPLOY.md](DEPLOY.md) and [ADMIN](docs/ADMIN.md).

## Autotask API limits

Autotask allows **10,000 requests per hour per database** — shared by *every* integration on the tenant — and
adds **0.5 s per call from 50% usage and 1 s from 75%**; past the limit it answers 429. It also allows only
**3 concurrent requests per integration per endpoint**.

What this server does about it:

- answers most reads from the Postgres mirror and an HTTP cache (0 Autotask calls);
- a 429 starts a local cooldown — calls fail fast with "do not retry" instead of extending the penalty;
- background work (mirror sync, bulk jobs) checks tenant usage and yields first; bulk jobs keep quiet hours;
- the console shows tenant usage vs this MCP's share, and who is calling.

To see which **other** integration uses the hour, Autotask's own **API Activity By Hour** report (Admin →
Extensions & Integrations) breaks calls down per API user. → [THROTTLING](docs/THROTTLING.md)

## Documentation

| Doc | For |
|---|---|
| [DEPLOY.md](DEPLOY.md) | Deploy, verify, rollback; environment reference |
| [docs/ADMIN.md](docs/ADMIN.md) | The admin console: setup, pages, switches, bulk jobs, notifications |
| [docs/POSTGRES.md](docs/POSTGRES.md) | The Postgres layer: mirror, sync modes, mirror check, migrations |
| [docs/THROTTLING.md](docs/THROTTLING.md) | Limits, cooldowns, backpressure — and how a dispatcher should react |
| [docs/INTEGRATION.md](docs/INTEGRATION.md) | Building on the MCP from n8n / ChatGPT: result shapes, caller identity, gates, gotchas |
| [docs/PROJECTS.md](docs/PROJECTS.md) | Projects from blocks: few tasks, what can start, billing released by the review, payments |
| [docs/COMMERCE.md](docs/COMMERCE.md) | Selling through Autotask: offerings, orders, tracking to invoice and payment |
| [docs/VENDOR_BILLING.md](docs/VENDOR_BILLING.md) | Vendor invoice reconciliation, pricing policy, the monthly billing process |
| [docs/MERGE.md](docs/MERGE.md) | Safe company / contact merges and bulk placeholder / junk-contact cleanup |
| [docs/N8N_WEBHOOKS.md](docs/N8N_WEBHOOKS.md) | Receiving signed Autotask webhooks in n8n |
| [docs/DESIGN.md](docs/DESIGN.md) | Architecture and design decisions |
| [docs/ITIL-ALIGNMENT.md](docs/ITIL-ALIGNMENT.md) | Aligning an Autotask tenant with ITIL 4, with the MCP as the enforcement layer |
| [docs/DEVELOPER_GUIDE_MCP_AUTOTASK.md](docs/DEVELOPER_GUIDE_MCP_AUTOTASK.md) | Patterns and gotchas of the Autotask REST API |
| [docs/mapping.md](docs/mapping.md) | ID-to-name enrichment of results |
| [CHANGELOG.md](CHANGELOG.md) | Every release (generated) |

## Development

```bash
npm ci
npm run build       # TypeScript → dist/
npm test            # ~1,600 tests (Jest)
npm run lint
npm run dev         # watch mode
```

- **Local Postgres** for the mirror and console: `dev-postgres/local-db.ps1 up` then `… migrate` (Docker).
- **Branches → PRs → `main`.** CI runs tests on Node 22, 24 and 26, lint, the destructive-tool warning check and a
  token-free Docker build. Conventional commits drive the version (`feat:` minor, `fix:` patch).
- **Adding a tool:** definition in `src/handlers/tool.definitions.ts` (with its category — a parity test
  enforces it), handler, tests that assert the **filter sent upstream**, not just the rows returned.
- What the tenant taught us (API quirks, read-only fields, entities that aren't queryable) is kept in the
  *Learnings* section of [CLAUDE.md](CLAUDE.md) — read it before touching the Autotask client.

Contributions: see [CONTRIBUTING.md](CONTRIBUTING.md) and the [Contributor License Agreement](CLA.md).

## Credits & license

Built on the original **Autotask MCP Server** by **[WYRE Technology](https://github.com/wyre-technology)** and
**Aaron Sachs ([@asachs01](https://github.com/asachs01))** and its contributors, published at
[WYRE-AI/autotask-mcp](https://github.com/WYRE-AI/autotask-mcp) — the baseline this work is founded on; see
[NOTICE](NOTICE). Uses the [Model Context Protocol](https://modelcontextprotocol.io/).

| | | |
|---|---|---|
| <a href="https://github.com/asachs01"><img src="https://github.com/asachs01.png" width="48" /></a> | [@asachs01](https://github.com/asachs01) | Original author & upstream maintainer |
| <a href="https://github.com/Baphomet480"><img src="https://github.com/Baphomet480.png" width="48" /></a> | [@Baphomet480](https://github.com/Baphomet480) | CLI bin fix (upstream) |

**License:** PSArelay is free software under the **GNU Affero General Public License v3** — see [LICENSE](LICENSE).
Self-host it for free; if you offer a modified version to others as a network service, the AGPL asks you to share
those changes with its users. Portions from the original project remain available under the Apache License 2.0
([LICENSES/Apache-2.0.txt](LICENSES/Apache-2.0.txt)); releases up to v3.87.x were Apache-2.0. Details in [NOTICE](NOTICE).
Contributions are accepted under the [CLA](CLA.md), which also lets us offer PSArelay as a hosted service.
Issues and ideas: [GitHub Issues](https://github.com/GDSTechnology/psarelay/issues).

PSArelay is an independent product of GDS Technology. Autotask is a trademark of Kaseya; PSArelay is not affiliated with or endorsed by Kaseya.
