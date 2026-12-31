---
title: Introduction
description: What PSArelay is, who it is for, and how it is put together.
---

PSArelay connects AI assistants and automation to your PSA through the
[Model Context Protocol](https://modelcontextprotocol.io/). ChatGPT, Claude, n8n — anything that speaks MCP — gets
more than 360 typed tools for the work an MSP does every day.

It runs in production as the automation layer of an Autotask MSP, so most of what sits around the tools exists
because a live tenant needed it: Autotask's API quirks, its shared hourly limit, and clients that sometimes guess.

## How it connects

`AI client or automation → PSArelay → Autotask REST API`

- **Direct.** PSArelay reads and writes Autotask only through the Autotask REST API, with an API user you create and can revoke.
- **Its own MCP server.** It doesn't use, need or connect to Kaseya's MCP server.
- **Same API limit.** Its calls count toward your tenant's normal hourly limit. The [mirror](/guides/mirror/) keeps them low.

PSArelay is an independent product of GDS Technology. Autotask is a trademark of Kaseya; PSArelay is not affiliated with or
endorsed by Kaseya.

**Independent of any PSA vendor.** PSArelay is built for MSPs and IT professionals. Autotask PSA is supported today. Connectors for
ConnectWise PSA, HaloPSA and Syncro are under evaluation and aren't available yet.

## Who it is for

- **MSPs on Autotask** who want technicians and managers to ask questions and log work from chat.
- **Automation builders** (n8n, cron, agents) who need reliable, typed Autotask operations with clear results
  and safety gates instead of raw REST calls.
- **Operations / billing** — vendor invoice reconciliation, unbilled work, contract changes, data cleanup.

## How it is put together

| Part | Role |
|---|---|
| **Tools** | Typed operations with validation, ID-to-name enrichment and consistent result shapes. Writes are partial (`PATCH`), risky ones dry-run first. |
| **Postgres layer** (optional, recommended) | A mirror of 18 entities that answers most reads, plus change plans, bulk jobs, the operation log and audit history. |
| **Bulk-job worker** | Pushes approved mass changes to Autotask at a set pace, canary first, respecting quiet hours and tenant usage. |
| **Admin console** (optional) | A small web UI for the people running the server. |

## Where to go next

- [Installation](/getting-started/installation/) — Claude Desktop, Claude Code, Docker, production.
- [Safety model](/guides/safety/) — what stops a bad write.
- [Tools reference](/reference/tools/) — every tool, generated from the code.
- [Prompt examples](/examples/overview/) — what to ask.

The project began as a fork of [WYRE-AI/autotask-mcp](https://github.com/WYRE-AI/autotask-mcp) by WYRE Technology
and Aaron Sachs, the baseline this work is founded on. PSArelay is AGPL-3.0; portions from the
original project remain available under Apache-2.0.
