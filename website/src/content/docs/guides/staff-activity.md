---
title: Staff activity
description: A per-person, per-day record of who used Autotask, from what they did in it and, if staff sign in with Microsoft, when they signed in. For admins, with a CSV export.
---

Autotask keeps no login history for staff that it shares through its API, and work done in Autotask's web pages never
reaches the API. The **Staff activity** page (admins only) builds the record from two other sources and shows it per
person and business day.

## Sources

Pick one under **Sources → Use**:

- **Activity in Autotask only** (the default, no setup): what each person did, from PSArelay's mirror of Autotask.
  It counts time entries, ticket notes, tickets created, tasks completed and ticket changes, with the first and last
  action of each day. No Autotask calls.
- **Microsoft sign-ins only**: when your staff sign in to Autotask with Microsoft (Entra single sign-on), Entra logs
  every sign-in to the Autotask app. PSArelay copies them every 15 minutes, because Microsoft keeps them only about 30
  days.
- **Both**: both columns side by side. This is the strongest record: "didn't sign in" and "didn't do anything".

Microsoft records sign-ins, not sign-outs: a session just expires. The record therefore shows when someone signed in
and what they did, not when they stopped.

### Setting up Microsoft sign-ins

1. In Microsoft Entra, open **App registrations → New registration** and give it a name.
2. Under **API permissions**, add **Microsoft Graph → Application permissions → AuditLog.Read.All** and
   **Directory.Read.All**, then **Grant admin consent**.
3. Under **Certificates & secrets**, create a client secret.
4. In PSArelay, enter the tenant ID, client ID and secret under **Microsoft sign-ins (Entra)**. **Autotask app name**
   is how the Autotask enterprise app is named in Entra (default *Autotask*); sign-ins to apps whose name starts with
   it are copied.
5. Click **Read sign-ins now**. The first read goes back 30 days.

Reading the sign-in log needs an **Entra ID P1** licence (included in Microsoft 365 Business Premium). Without it,
Microsoft refuses and the page says so. The secret is stored encrypted.

Sign-ins are matched to people by the email, second or third email or username on their Autotask resource. Sign-ins
that match nobody are listed under the table.

## Reading the record

For the period you pick (7 to 90 days), each person shows:

- **Business days:** Monday to Friday in the business time zone (Eastern by default).
- **Active:** business days with at least one recorded action.
- **Signed in:** business days with a successful Microsoft sign-in (sign-ins only).
- **Idle:** business days with no recorded action, and no sign-in when sign-ins are used.
- **In, no action:** business days they signed in but did nothing that Autotask records.
- **Last action** and **Last sign-in**.

**Days** opens the day-by-day record: sign-in time, first and last action, and what the actions were. **Export CSV**
downloads one row per person and day, for HR or a manager.

People are active Autotask resources that are not API users, not the system account and not marked as automation on
the Actors page.

## Before you rely on it

- Public holidays, leave and sick days aren't known. Check idle days against them.
- Work outside Autotask, such as phone calls, on-site visits or other tools, doesn't show here. No activity in
  Autotask is not proof that nobody worked.
- Check your HR policy, and local rules on monitoring staff, before using the record in a dispute. Opening the page
  and exporting it are written to the console's Activity log.

PSArelay needs Postgres for this page, and migration `0029` for Microsoft sign-ins, which `update-psarelay` runs for
you.
