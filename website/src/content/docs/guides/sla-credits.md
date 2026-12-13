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

- **Autotask API (signed in)**, on by default. While PSArelay is busy, the check costs nothing: if Autotask answered
  any of PSArelay's own calls in the last minute, that answer is the check ("answered by PSArelay's own traffic").
  Only when PSArelay has been quiet for a minute does it make one `GET /ThresholdInformation` with your API user — at
  most about 60 calls an hour, 0.6% of Autotask's limit — and that answer also feeds the usage log below. It is
  never sent while the API login is paused.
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

## API usage: other integrations

Autotask allows 10,000 API calls an hour **per database**, and every integration you run shares it: PSArelay,
your quoting tool, the email connector, your RMM's sync, and the rest. Past 50% Autotask slows every integration
down, and at the limit it refuses calls for all of them. Autotask's API reports only the database's total, so
PSArelay logs it about once a minute, next to its own count. The difference is everyone else. This costs no extra
calls: the readings come from usage reads PSArelay already makes.

The **API usage — other integrations** panel shows:

- **Now:** the last hour's calls from other integrations, PSArelay and the total.
- **Last 30 days:** a typical hour for other integrations, their peak, and every hour they reached the alert level,
  marked *after hours* when outside business hours (Monday to Friday, 7:00–19:00 Eastern).
- **Alert when other integrations use … % of the limit** (default 60%, 0 turns it off): sends *Other integrations
  are using a large share of the Autotask API limit* after two readings in a row at that level, and *Their usage
  dropped back* once it falls 10 points below it. Link them to channels under **Alerts and webhooks**.

The log also backs up Autotask claims. Each Autotask period PSArelay measured says the database's peak usage at the
time, for example *"peak 13% of the 10,000 calls/hour limit — not a rate limit"*, so Kaseya can't put the failures
down to throttling. When usage was at 90% or more, the line is left out.

### Which integration is it?

The API doesn't say whose calls they were. Autotask's own **API Activity By Hour** report (Admin → Extensions &
Integrations) breaks the calls down per integration. Match its busy hours with the burst hours here.

### Asking a vendor to spread their load

Under **Notice to an integration's vendor**, enter the vendor and the integration's name as Autotask's report shows
it, pick a period and click **Draft notice**. The draft explains the shared limit, lists the burst hours with their
local times and asks the vendor to:

1. spread the jobs over the day instead of running them in bursts;
2. read Autotask's `ThresholdInformation` and back off above 50%;
3. fetch only records that changed;
4. say what runs at those hours and whether it can move.

Copy the subject and text into an email or the vendor's support portal.

## API users: still in use?

Every integration signs in as an Autotask API user with access to the whole database, so an API user nothing uses
is a login worth removing. The **Actors** page lists every API user with the last change the mirror has seen from
it (tickets, notes, time entries, tasks, projects, to-dos, service calls, companies, ticket history) and its changes
in the last 30 and 90 days:

- **Active:** a change within the period you pick (90 days by default).
- **Quiet:** changes, but none within that period.
- **No writes seen:** no change from it at all in the mirror.
- **Deactivated:** already turned off in Autotask.

It only sees **changes**. Autotask doesn't record who *read* what, so an integration that only reads (a reporting
tool, a one-way sync) shows *No writes seen* while it is busy. Check Autotask's API Activity By Hour report before
you deactivate an API user (Admin → Resources/Users). Uses the Postgres mirror only, no Autotask calls.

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
- **An SLA claim sent by email got no case number in 3 days:** once per claim. Kaseya most likely made no ticket
  from the email: open it in the portal (see *No case number back?* below).

A JSON webhook gets the same message plus a `data` object with the details, for example the incident id, impact,
platforms, components, times and link, or for the review each platform's numbers and claim id. Signed with the
channel's secret like every other event.

Each "resolved" or "works again" message goes to every channel that got the alert, even one that only ticked the
alert. Incidents that were already resolved the first time PSArelay reads the status page don't alert.

## The monthly claims

On the 1st of each month at 06:00 UTC, PSArelay looks at last month. Each watched platform whose counted
downtime reaches your threshold gets its own draft. The **SLA credit claim ready** notification tells you they're
waiting. Each draft includes:

- a banner (**billing request — please transfer to Billing — do not close**) and three numbered steps for the
  support engineer who gets it. Kaseya's portal sends every ticket to the product's support team, which can't
  handle credits and has closed such tickets after saying it was transferring them. The steps say: no
  troubleshooting is needed; transfer the ticket to Billing and copy your Account Manager (named, if you filled it
  in); keep the ticket open until Billing confirms the credit, and if it can't be transferred, reply with the
  Billing ticket number or contact rather than closing it;
- your account name, account number and Account Manager, then a short summary: product, month, counted downtime,
  uptime against your agreement, and the credit requested;
- **Impact on us** for that platform, if you filled it in;
- your other reference lines;
- one line per period: when it started and ended, how long it lasted, Kaseya's incident title, impact and link (or
  PSArelay's measured status codes and modules).

The subject starts with `[Billing — please transfer, do not close]`. A draft built before this change keeps its
old text: **Build claim draft** again to refresh it. Edit the subject and text if you want, then **Save changes**.
**Build claim draft** makes or refreshes a draft for this month or last month at any time. A submitted claim is
kept as it is and never rebuilt. A new draft only covers periods that aren't already in a submitted claim.

**Not applicable** (under a platform's month, or on a draft) marks a month you won't claim, with an optional reason,
for example "the outage didn't affect us". The draft on the 1st doesn't bring it back. **Undo**, or **Build claim
draft**, makes it claimable again.

**Earlier months** lists the 24 months before last month, one row per watched platform, with where each stands:
qualifies but not claimed, draft, submitted (with the case number), not applicable (with the reason) or under the
threshold. **Open** shows that month with the same buttons. This is for an outage that was never claimed, for
example one from before PSArelay was set up or before you ticked the platform. Only incidents PSArelay has read are
there: on its first read it picks up Kaseya's 50 most recent incidents, so an older outage may be missing. Check
the vendor's deadline for claims before relying on an old month.

To keep the list clean, flag the months you won't claim straight from it: **Not applicable** on a row, or tick
several rows (the box in the header ticks them all) and **Mark selected not applicable** to flag them with one
reason. Flagged rows drop out of the list; tick **Not applicable** under **Show** to see them again, each with an
**Undo**.

**Show** at the top of the page hides what needs nothing more. By default only months and claims that still need
something are shown; tick **Submitted**, **Not applicable** or **Under the threshold / nothing logged** to see those
too. This month and an earlier month you opened always show every platform. The choice is kept in your browser.

## Submitting a claim

Under **Claim settings → Submit claims by**, choose how claims reach Kaseya.

**Kaseya's portal** (the default). Kaseya takes SLA credit requests through its portal.

1. Press **Copy** next to the subject and **Copy text**, then paste them into the portal. Put the portal's address
   in **Kaseya portal page** to get an **Open Kaseya portal** button on each draft.
2. Press **Mark as submitted** and enter the case number the portal gave you, the date you submitted it (today
   unless you change it) and a note if you like. The button is on each draft and under each platform's month; there
   it works even if you never built a draft.

Once marked, the platform shows **Submitted — case #…, date** instead of *Qualifies for a claim*. Its periods read
**claimed** and won't go into another claim.

- **Edit** fixes the case number, date or note. When Kaseya answers, record it here too: **Credited** with the
  amount, or **Denied**.
- **Undo** reverses a submission you marked by mistake. The claim becomes a draft again and its periods can be
  claimed. A claim PSArelay emailed for you really went out, so it can't be undone.
- **Later downtime in the same month.** If a new period comes in for that platform and month after you submitted, or
  you count one you'd left out, it can be claimed on its own. The platform shows **Further periods qualify for a
  claim** and **Build further claim draft**. That draft covers only the time not already claimed and names your
  earlier case number.

Who marked, edited or undid a submission, and when, is in the console's **Activity** log.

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

**Straight to Kaseya Billing.** `billing.support@kaseya.com` is Kaseya Billing's email-to-case address: a claim
sent there opens a Billing case directly, without going through the product's support team first. Press **Use Kaseya
Billing's address** under **Claim settings**. It ticks **Email** and fills in **Email to**. Put your Account Manager
in **Cc**, then **Save settings** and **Build claim draft** again. A claim to that address drops the "transfer to
Billing" steps: its subject starts with `[Billing]` and it only asks Billing to keep the case open until the credit
is confirmed. Without the Microsoft 365 mailbox, use **Open in email app** or **Copy text** and send it yourself,
then **Mark as sent** with Billing's case number.

**No case number back?** Billing's address normally answers with a case number. Until you record one, the claim shows
**Sent … — no case number yet**: when Billing replies, press **Add case number** and enter it. If **3 days** pass with
no case number, Kaseya most likely made no ticket from the email. The claim then turns red and an alert
(*An SLA claim sent by email got no case number in 3 days*) says to open it in the portal:

1. Check the mailbox for Billing's reply first; it may just not be recorded.
2. Press **Open in portal**. It shows the same claim with the portal's opening (transfer to Billing, copy the Account
   Manager, do not close), with **Copy** for the subject and **Copy text** for the text, and **Open Kaseya portal**
   (add the portal's address under **Claim settings** for that button).
3. Open the ticket in the portal, then **Add case number** with the number the portal gives. That closes the wait,
   on the same claim, so its periods are never claimed twice.

## Support cases: Billing asks for them

Before it reviews a credit, Kaseya Billing asks whether you **opened a support case during the outage**, and its
number. So:

- **During an outage, open a support case with the vendor.** Every outage alert says so (Kaseya incident, API check
  failing), with a **to do** line.
- **Record it.** Each period on the page has a **Support case** column: **Add** the case number (several are fine).
  **Build claim draft** again to put it in the claim: a **Support cases** line in the summary, and the case under its
  period.
- **No case?** For a period Kaseya posted on status.kaseya.com, the claim says Kaseya acknowledged the outage itself
  and links the incident record.
- **Billing's follow-up.** Under each platform's month, **Reply to Billing: support cases and evidence** has a reply
  to paste: every counted period of the month (submitted ones too) with its support case, or that Kaseya posted it,
  and the evidence (the status page link, or PSArelay's own measurement), your impact line and the month's
  availability. **Copy reply** copies it.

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
- **Account name**, **Account number** and **Account Manager**: at the top of every claim, so support can pass it to
  Billing without asking.
- **Impact on us, per platform**: one line per platform, for example
  `Datto RMM: we manage Mac endpoints for several clients and keep an Apple test lab to reproduce issues`. It goes in
  that platform's claims.
- **Other reference lines**: agreement, PO and so on, put in every claim.

SLA credits need Postgres and migrations `0027`, `0028` and `0030`, which `update-psarelay` runs for you. The server needs outbound
HTTPS to `status.kaseya.com` and to each API it checks. `SLA_STATUS_PAGE_URL` changes the status page's address.
