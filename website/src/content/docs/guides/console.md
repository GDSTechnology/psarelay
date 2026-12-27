---
title: Admin console
description: The web console for the people running the server — usage, callers, mirror health, switches, requests, bulk jobs.
---

A small web UI for whoever runs the MCP. Administrators change settings; read-only users look. It needs the
Postgres layer, and is set up with a guided wizard that also walks you through publishing it with a Cloudflare
Tunnel.

## Pages

[Console pages, one by one](/guides/console-pages/) explains each page in more detail. The console has the same help built in:
**Help** in the menu, and **Help for this page** on every page.

| Page | What it shows |
|---|---|
| **Dashboard** | Server version and uptime, Autotask API usage for the whole tenant vs this MCP's share, reads answered locally, tool gaps, warnings such as Autotask's latency tiers, mirror sync state and the nightly **mirror check** (with *Check now*). |
| **Calls** | Who is calling (by caller and background job), errors and not-found results, Autotask calls per tool, reads per entity with what could be mirrored, the server log. |
| **Usage** | Which applications use PSArelay and who is behind them, over 24 hours to 90 days: calls, changes made, Autotask calls. Each name says how it is known (signed in, named by the app, not verified), calls that named nobody show *possible* people, and an unnamed app can be named in one click. Failures show their reasons, apart from requests that were only told to wait. Administrators only. |
| **Actors** | Which Autotask resources are people, integrations or the system — and which technicians are the reference standard. |
| **Requests** | Capabilities the MCP is missing: reported by AI agents (`autotask_report_gap`), added by people, or captured when a client calls a tool that doesn't exist. Also suggests what to build, fix or mirror next, from the requests that went straight to Autotask: why each one did and which application asked. |
| **Integrations** | API keys for other systems (a time module, a booking module, a report job) that read Autotask data from the mirror and write through PSArelay: what each key may read and write, its caps, its use, and the last 50 writes. See [Integration API](/guides/integration-api/). |
| **Microsoft 365** | Copilot single sign-on: setup values, trusted tenants, and which staff are linked to their Autotask user or waiting to be linked. |
| **Setup** | Connection and API user, live read-permission probes per module (Ready / Blocked / Not fully checked) with the write access each needs, mirror backfill progress, and copy-ready steps to connect ChatGPT, Claude and n8n. |
| **Bulk jobs** | Prepare, review, approve, start, pause, resume, retry, cancel and archive mass changes, with live progress and per-record lists. Plus *When does the team work?* — activity per hour by person, integration or this MCP, with a drill-down by hour. |
| **Notifications** | Discord, Teams or Slack channels for events such as backpressure, login holds, overdue billing exceptions and bulk-job pauses, plus problems another integration reports (the booking app's Outlook sync check). |
| **Settings** | Switches applied **without a restart**: read-only mode, serving reads from the mirror, sync thresholds, caller names, the actor registry, which AI clients may connect. |
| **Plan** | The licence: modules, trial days left, read-only state, and *Choose a plan*. |
| **Help** | These guides, with search. |
| **Users / Activity** | Console users and the audit log of everything done in the console. |

## Setup

```bash
docker run --rm --entrypoint cat ghcr.io/gdstechnology/psarelay:latest /app/deploy/admin-setup.sh > admin-setup.sh
bash admin-setup.sh
```

The wizard enables the console, runs migrations, creates the first administrator with a generated password (shown
once) and, if you want, publishes it through a Cloudflare Tunnel step by step.

Full details: [docs/ADMIN.md](https://github.com/GDSTechnology/psarelay/blob/main/docs/ADMIN.md).
