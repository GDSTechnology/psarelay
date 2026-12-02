---
title: Deletes
description: PSArelay keeps a permanent record of what is deleted in Autotask, including the service calls, to-dos and tasks Autotask keeps no record of, with an alert when it happens.
---

Autotask's audit trail has gaps. It records who deleted a ticket, and time entries and notes on tickets and tasks.
For service calls, to-dos, tasks, projects and contacts it records nothing: the record is simply gone, with no trace
of who deleted it or what it said. PSArelay closes that gap. The console's **Deletes** page (admins only) keeps every
delete it sees, permanently.

## What is recorded

- **Autotask's delete logs**, read every 15 minutes: deleted tickets, and time entries and notes deleted from
  tickets and tasks, with **who** deleted them and when. Autotask may not keep these logs forever; PSArelay's copy
  stays.
- **Everything PSArelay's mirror sees vanish**: service calls, to-dos, tasks, projects, tickets, time entries, ticket
  notes and contacts. Each one is first checked by id against Autotask, so a record that only moved, such as a
  rescheduled call, isn't counted. It is kept with:
  - the **last copy** PSArelay had: times, company, description, assigned people, everything mirrored;
  - **when it was last seen**, which narrows down when the delete happened.
- **Service calls and to-dos** starting within the last 30 days or later are checked every 15 minutes, so you hear
  about a deleted appointment while people still remember it. Other records are checked as the mirror syncs, and
  every record once a night.

When Autotask's log and the mirror both see a delete, it shows once: who from the log, the last copy from the
mirror.

## Who deleted it

Where Autotask records it, the **By** column names the person. For service calls, to-dos, tasks, projects and contacts,
Autotask doesn't record it, so the column says *not recorded*. The time it was last seen and the alert sent within
15 minutes are the best leads. Compare them with the **Staff activity** page for who was working at the time.

The surest fix is to take the right away. In Autotask, check each security level's permissions for deleting service
calls, to-dos and tasks, as you have for tickets.

## Alerts

Each delete sends **Something was deleted in Autotask** to the notification channels that tick it under
**Notifications**: what it was, when, and who when known. Ten or more at once is sent as critical. The first read of
Autotask's delete logs stores the last 30 days without alerting.

## The page

Filter by kind (service call, to-do, time entry, and so on) and period, open **Last copy** to see what the record
held, and **Export CSV** for the whole list, including each last copy.

## Cost

About 8 Autotask calls every 15 minutes, plus one call per batch of vanished records to confirm them. Nothing runs
while the mirror's sync is paused for high API usage. It needs the Postgres mirror.
