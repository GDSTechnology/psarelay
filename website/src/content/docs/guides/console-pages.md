---
title: Console pages, one by one
description: What each page of the console is for, what you can do there and what to look at first.
---

Every page has a **Help for this page** link that opens the right part of this help. Some pages are for administrators only
and are hidden for read-only users.

## Dashboard

Is everything all right? Version and uptime, how much of Autotask's hourly limit is used (by everything connected to your
Autotask, and by PSArelay alone), how many reads were answered without asking Autotask, and the state of the mirror.

- **A usage bar in yellow or red** means Autotask slows down for everyone. See [Throttling](/guides/throttling/).
- **Mirror check** compares the copy with Autotask every night. *Check now* does it straight away. A few differences that
  were repaired are normal.

## Calls

What happened in the last hour: who called, what failed and how long it took. Click a call to see the requests it made to
Autotask. Use this page when something went wrong a moment ago; use **Usage** for longer periods. **Export** saves the
details for a support request.

## Usage

Which applications use PSArelay and who is behind them, over 24 hours to 90 days (administrators). Under each name is how
PSArelay knows it:

- **Signed in**: certain. The person signed in from their AI.
- **Named by a trusted app**: an automation with its own token said who it acted for.
- **Not verified**: the app gave a name that could not be checked.
- **Possibly …**: a guess from the address, never a fact.

What was asked and answered is not recorded, only the tool names and counts.

## Actors

Which Autotask resources are people and which are integrations or the system. This matters for reports about who did what.
An **Unknown** one is never treated as a person until an administrator sets its type. **★ Reference** marks the
technicians whose work is the example to learn from.

## Requests

What PSArelay can't do yet. AI clients add to it when no tool fits, people can add a request themselves, and *Suggested from
direct Autotask calls* proposes what to build or fix next. Administrators set the status: open, planned, built, declined.

## Bulk jobs

Large changes, prepared, reviewed and then carried out slowly in the background. Nothing changes before someone approves. A
job can be paused at any time. See [Merges & bulk cleanup](/guides/bulk-cleanup/).

## Connect

The address and the steps to connect your own AI, and the AI clients that are signed in as you. **Disconnect** ends one at
once. See [Connect your AI](/guides/connect/).

## Setup

Is PSArelay connected to Autotask, and may its API user do what each module needs? **Run check** tests it live.

- **Ready**: the module can read all it needs.
- **Blocked**: the API user can't read something; the page names it.
- **Not fully checked**: something could not be tested, often because there is no such record yet.

Administrators can also replace the Autotask API user here. A test signs in once: Autotask locks an API user after too many
wrong passwords.

## Plan

Which modules you have, and how many days of a trial are left. Self-hosted PSArelay has every module.

## Notifications

Where PSArelay sends warnings: Teams, Slack, Discord or another webhook. Add a channel, press **Test**, then tick the events
you want there.

## Settings

Switches that apply at once, without a restart. The ones people look for most:

- **Allow write tools**: off makes PSArelay read-only for everyone.
- **Disabled tool groups**: hide whole groups of tools from AI clients.
- **AI clients allowed to connect**: which AI products may sign in.
- **Require sign-in from the internet**: leave this on. Off lets anyone who knows the address use every tool.
- **Caller names**: give an unnamed application a name.

**Reset to default** puts a setting back.

## Access

Tokens for automations and scripts, and the **Security** list (administrators). Each token is shown once. What a call may do
depends on the kind:

| Kind | Changes are made as | Use it for |
|---|---|---|
| **Service** | PSArelay's API user | Automations that act for nobody in particular |
| **One person** | that person | One person's own script or client |
| **Delegate** | the person the automation names | A bot that works for many people |

Give a **Delegate** token only to an automation you trust: it can act as any Autotask user.

## Integrations

Keys for other systems that read Autotask data from PSArelay, with limits per key. See
[Integration API](/guides/integration-api/).

## Users

Who can sign in to the console and connect an AI (administrators).

- **Add a user**: PSArelay makes a temporary password and shows it once.
- **Link** ties the login to an Autotask user, by email or resource id. Without it the person can't connect an AI.
- **Read-only** users can look and connect their own AI; **Administrators** can change settings.
- Disabling a user signs them out everywhere, their AI clients included.

## Microsoft 365

Lets staff use PSArelay in Copilot with their Microsoft sign-in, and shows who is waiting to be linked. See
[Connect your AI](/guides/connect/).

## SLA credits, Service changes, Staff activity, Deletes, Edits

These have their own guides: [SLA credits](/guides/sla-credits/), [Service changes](/guides/service-changes/),
[Staff activity](/guides/staff-activity/), [Deletes](/guides/deletes/) and [Edits](/guides/edits/).

## Activity

Every sign-in and every change made in this console, with who did it and from where (administrators).

## Account

Change your password, and create a token for a client that can't open a sign-in page. A token always works as you, and stops
when your login is disabled.
