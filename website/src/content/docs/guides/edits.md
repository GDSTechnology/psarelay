---
title: Edits
description: PSArelay keeps a permanent record of who changed what in Autotask, including the old and new values of time entries and notes that Autotask keeps no history for, and alerts on the edits you choose.
---

Autotask keeps a history for each ticket, but you can only read it one ticket at a time. It can't tell you everything
a person changed this week. For time entries, notes, tasks, service calls and to-dos it keeps no history: the old
values are simply gone. The console's **Edits** page (admins only) keeps every change PSArelay sees, permanently.

## What is recorded

- **Ticket changes, with who**: status, queue, company, contract, assigned resource, priority, and every other field
  Autotask's ticket history records. Every 15 minutes PSArelay reads the history of each ticket that changed since the
  last check.
- **Time entries**: hours, start and end times, the date, the summary and internal notes, billing code, billable or
  not, role, contract, and which ticket or task it is on. Autotask records who last changed a time entry, so the page
  names them. A time entry **changed by someone other than the person it belongs to** is flagged.
- **Ticket notes**: the title, the text, who can see it and the note type. Autotask doesn't record who edits a note.
- **Tasks, service calls and to-dos**: dates, status, who they are assigned to and descriptions. Autotask doesn't
  record who changes these either, except who cancelled a service call.

Time entries, notes, tasks and the calendar are compared with PSArelay's mirror, so they cost no Autotask calls. The
old value is the last copy PSArelay had.

Ticket history uses Autotask's older labels for some fields; the page shows the current names. A company change is
written as **Account** and shown as **Company**, and a company location change is shown as **Company location**. The
CSV has both, plus the API field name.

Changes Autotask's own workflow rules make (shown in Autotask as the system account) are hidden unless you tick **Show
workflow / system changes**.

## The page

Filter by kind, person and period, search for a ticket number, field or value, and **Export CSV** for everything in
the period. *Most changed* shows the fields that change most often, which helps you see where people work around a
process.

The top line shows the last check: how many ticket histories were read and how many Autotask calls that took. **Tickets
waiting** means more tickets changed than the call limit allows in one run. They are read on the next runs, so
nothing is lost, but if the number stays high, raise the limit under *Alerts and cost*.

## Alerts

Under **Alerts and cost**, pick what sends **A watched edit in Autotask** to your notification channels (tick it under
**Notifications** for the channel):

- **Ticket fields**: the ticket fields to hear about, by their whole name. The default is **Company** and **Contract**.
  Add Status, Priority, Queue, Primary resource or any other field. The API name (`companyID`) and Autotask's own
  history label work too.
- **A time entry changed by someone other than the person it belongs to.** On by default.
- **A ticket note's text or visibility changed after it was written.** On by default.
- **A service call or to-do rescheduled or changed.** Off by default; most of these are routine.

Workflow and system changes never alert. Edits already recorded when the watch first starts are not announced.

## Cost

One Autotask call per changed ticket, at most 40 every 15 minutes by default: up to 160 calls an hour, under 2% of the
10,000-an-hour limit. You can set it from 5 to 200. Nothing is read while API usage is at 65% or more, or while the
mirror's sync is paused. It needs the Postgres mirror.

## What it can't see

- Who edited a note, task, service call or to-do: Autotask doesn't record it. The time and the **Staff activity** page
  are the best leads.
- A change made and undone between two mirror syncs (about 5 minutes) on a record without history.
- Changes older than the first run. For older ticket history, use the history backfill.
