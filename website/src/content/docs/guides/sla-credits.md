---
title: SLA credits
description: PSArelay logs downtime on the Kaseya platforms you use (from Kaseya's status page, its own API checks and its Autotask traffic), alerts you while it happens, and drafts a monthly SLA credit request per platform to submit in Kaseya's portal or by email.
---

When a Kaseya platform is down, your agreement may entitle you to a service credit. Getting it means asking for it,
with evidence. PSArelay collects that evidence for every Kaseya platform you use and writes the request for you.

## What to watch

On the console's **SLA credits** page (administrators only), **What to watch** lists every platform on Kaseya's
public status page, [status.kaseya.com](https://status.kaseya.com): Autotask PSA, Datto RMM, IT Glue, Datto BCDR,
VSA and the rest.

- **Tick a whole platform** to watch all of its components, including ones Kaseya adds later.
- **Open a platform and tick single components** to watch only yours. For example, tick your Autotask zone
  (*America East 1 - AE01*), your Datto RMM platform (*Concord (US East)*) or your IT Glue region. An outage in
  another zone then doesn't count toward your claim.
- **Autotask API as this server sees it** (on by default) adds PSArelay's own measurement, described below.

Use the filter box to find a platform or zone by name.

## API checks

Kaseya doesn't post every outage. A short API blip often never reaches the status page. So PSArelay also calls
each API itself, every minute. While a check fails, it checks every 15 seconds so it can tell when the API is back.
A run of failed checks becomes a period in that platform's claim, from the first failed check to the first
successful one.

- **Autotask API (signed in)**, on by default: one `GET /ThresholdInformation` with your API user each minute.
  That's about 1,440 calls a day, around 0.6% of Autotask's limit. It is never sent while the API login is paused.
  If Autotask rejects the login, the check stops so it can't add to a lockout; save the settings again to restart
  it.
- **Other platforms:** add the platform's API address under **API checks → Add a check**. **Known API addresses**
  fills it in for Kaseya Quote Manager, myITprocess, ConnectBooster, IT Glue (US, EU, AU) and each Datto RMM
  platform (Concord, Vidal, Zinfandel, Pinotage, Merlot, Syrah). For ConnectBooster, use your own portal address
  (`yourcompany.connectboosterportal.com`) if you have one. Any HTTP answer below 500, including *401 Unauthorized*, means the API is up. A 5xx answer, a timeout or
  no connection means down. No credentials are sent.

Each check shows its last result: up or down, the status code, how long the answer took, and since when it has
been failing.

## Where the downtime comes from

**Kaseya's status page.** PSArelay reads the open incidents every 2 minutes and the recent ones, with their
resolution times, every 30 minutes. An incident counts toward a platform when it names a component you ticked.
It runs from the start Kaseya published to the resolution Kaseya published, and the claim links to it.

**PSArelay's own Autotask measurement.** PSArelay logs an outage whenever its
[outage breaker](/guides/throttling/) pauses the whole tenant: 5 or more network errors or 5xx answers within a
minute, across 3 or more modules. The outage runs from when PSArelay detected it until a call got through again.
These outages are filed under *Autotask PSA*. They catch outages Kaseya never posts.

## What counts

- **Major and critical incidents count.**
- **Minor incidents** (degraded performance) count only when you turn on **Also count minor incidents**.
- **Advisories** (no impact) never count.
- **Measured Autotask outages and failed API checks** count when the API answered with HTTP 5xx. A failure with no
  HTTP answer at all could be your server's own connection, so it counts only when you turn that on.

Kaseya's impact rating isn't always right. A long-running bug in one feature can be marked *Critical*, and an
outage of the whole Autotask API can be marked *Minor*. Every period on the page has a **Count** / **Don't count**
button so you decide what goes in the claim. Your choice is kept, and **Reset** goes back to the rule.

Overlapping periods are merged, so Kaseya's incident and PSArelay's measurement of the same outage count once.
Each period is clipped to the month it falls in. All times in the email are UTC.

## Alerts and webhooks

You hear about trouble while it happens, not just at the end of the month. The **Alerts and webhooks** panel on
the SLA credits page links each event to your notification channels: Discord, Teams or Slack for internal alerts,
or any JSON webhook (your PSA, ticketing or automation). Add and test channels under **Notifications**; then tick,
per event, which channels get it:

- **Kaseya posted an incident on a platform you watch:** sent when a new incident names a component you ticked, and
  again if its impact rises (for example from *Minor* to *Critical*). It includes the platform, the components, the
  impact and the link to Kaseya's page. **That Kaseya incident is resolved** follows when Kaseya closes it.
- **An SLA API check is failing:** sent when a check fails twice in a row. A single failed check is logged but
  doesn't alert. **That API check works again** follows, with how long it was down.

- **SLA review on the 1st:** every month at 06:00 UTC on the 1st, even when nothing was down. Per platform you
  watch: last month's counted downtime, uptime and the state of its claim, plus earlier claims still waiting to be
  submitted. Use it as the reminder to review and submit.
- **Claims drafted, ready to submit:** when the monthly drafts are made (if drafting is on).

A JSON webhook gets the same message plus a `data` object with the details, for example the incident id, impact,
platforms, components, times and link, or for the review each platform's numbers and claim id. Signed with the
channel's secret like every other event.

Each "resolved" or "works again" message goes to every channel that got the alert, even one that only ticked the
alert. Incidents that were already resolved the first time PSArelay reads the status page don't alert.

## The monthly claims

On the 1st of each month at 06:00 UTC, PSArelay looks at last month. Each watched platform whose counted
downtime reaches your threshold gets its own draft. The **SLA credit claim ready** notification tells you they're
waiting. Each draft includes:

- the total downtime and the measured uptime percentage;
- the uptime figure from your agreement, if you entered one;
- your account reference;
- one line per period: when it started and ended, how long it lasted, Kaseya's incident title, impact and link (or
  PSArelay's measured status codes and modules).

Edit the subject and text if you want, then **Save changes**. **Dismiss** drops a draft you don't want to submit.
**Build claim draft** makes or refreshes a draft for this month or last month at any time. A submitted claim is
kept as it is and never rebuilt.

## Submitting a claim

Under **Claim settings → Submit claims by**, choose how claims reach Kaseya.

**Kaseya's portal** (the default). Kaseya takes SLA credit requests through its portal.

1. Press **Copy** next to the subject and **Copy text**, then paste them into the portal. Put the portal's address
   in **Kaseya portal page** to get an **Open Kaseya portal** button on each draft.
2. Press **Mark as submitted** and enter the case or ticket number the portal gave you. It is shown with the claim,
   so you can follow it up.

**Email from Microsoft 365.** For agreements that take claims by email. **Send by email** sends the draft from a
mailbox you choose, as plain text, and saves it in that mailbox's Sent Items. Set it up once:

1. In **Entra admin center → App registrations → New registration**, create an app (single tenant, no redirect
   URI).
2. Under **API permissions**, add **Microsoft Graph → Application permissions → Mail.Send**, then
   **Grant admin consent**.
3. Limit the app to that one mailbox. Use an Exchange Online **application access policy**
   (`New-ApplicationAccessPolicy -AccessRight RestrictAccess -PolicyScopeGroupId <mailbox or group>`) or
   **RBAC for Applications**. Without this, Mail.Send lets the app send as any mailbox in your tenant.
4. Under **Certificates & secrets**, create a client secret.
5. On the **SLA credits** page, under **Send by email (Microsoft 365)**, enter the tenant ID, client ID, client
   secret and sender mailbox. Then press **Send test (to itself)**.

The client secret is stored encrypted with `MCP_SECRET_KEY`. It is never shown again; leave the field empty to keep
it. Put Kaseya's address in **Email to**.

## Claim settings

Kaseya's credit terms aren't public; they're in your agreement for each product. Check it for:

- where SLA credit requests go;
- the uptime you are promised;
- how long after a month you have to claim.

Then fill in **Claim settings**:

- **Submit claims by**: Kaseya's portal or email, plus the portal's address.
- **Email to** and **Cc**: needed for email, optional otherwise.
- **Claim from (minutes down)**: the threshold.
- **Uptime in your agreement %**: optional.
- **Account reference**: your company name, account number and so on, put in every claim.

SLA credits need Postgres and migration `0027`, which `update-psarelay` runs for you. The server needs outbound
HTTPS to `status.kaseya.com` and to each API it checks. `SLA_STATUS_PAGE_URL` changes the status page's address.
