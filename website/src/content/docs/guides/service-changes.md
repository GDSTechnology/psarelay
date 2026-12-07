---
title: Service changes
description: Log every change Kaseya makes to a product you pay for (price, terms, limits, retention, features, products retired), get reminded before it takes effect, and record what you did about it, with the vendor's case number when you raised it.
---

Kaseya announces changes of service in many places: a banner inside the product, an email to one admin, a release
note, a message a colleague forwards. Each one can cost you money or data, and many come with a deadline. On the
console's **Service changes** page (administrators only), PSArelay keeps them in one list, with what each one means
for you and what you did about it.

## Log a change

**Log a change** opens a short form. Only the product and a title are required:

- **Product**: Quote Manager, ConnectBooster, IT Glue, Autotask, Datto RMM, myITprocess, or any other name.
- **Title**: the notice's own title, for example *Retention Policy Update*.
- **Notice date**: when you were told (today by default). **Takes effect**: the date the change applies. It
  defaults to 30 days after the notice until you change it.
- **Where it came from**: in-app banner, email, release notes, Teams / chat, or other. **Link** to the notice, if
  it has one.
- **Summary**: what changes. **Our impact**: what it means for you.
- **Screenshot**: paste (Ctrl+V), drop or pick up to 10 files, each up to 5 MB: PNG, JPEG, GIF, WebP or PDF. They
  are kept in the database and shown only to signed-in administrators.

A screenshot and a title are enough. Fill in the rest later with **Edit details**.

### Example

An IT Glue banner announces a *Retention Policy Update*: updates made through an integration or the API to Flexible
Assets will no longer create revisions, and integration-created revisions older than 3 years will be removed. Log it
with the notice date, a takes-effect date 30 days later, a screenshot of the banner, and your impact (for example,
"Our sync tool's history in IT Glue stops; export what we need before the date").

## Act on it

Each change shows its status and how many days are left. Changes still open within 7 days of taking effect are
highlighted.

- **Acknowledge**: noted, no objection.
- **Object**: you pushed back, without a formal case.
- **Submit to Kaseya**: you raised it with Kaseya. The **case number** is required; the date defaults to today. Add a
  note if needed.
- Once Kaseya answers, record the **outcome** on an objected or submitted change: *the change stands*,
  *Vendor kept the change*, *Reversed / exception for us*, or *Credited* (with the amount).
- **Reopen** sets the change back to open and clears the case number and outcome (the Activity log keeps them).
  **Remove** deletes a change logged by mistake, with its files.

Every action records who did it and when. Every change on the page also appears in the console's Activity log.

## Reminders

While a change is still **open**, PSArelay sends a reminder 7 days before it takes effect, 1 day before, and on the
day. Reminders go through your existing [notifications](/guides/notifications/) (email, Teams, webhooks). Enable
them under **Notifications**:

- *A Kaseya change of service / contract was logged*: when someone logs a change.
- *A logged Kaseya change takes effect in 7 days / tomorrow / today and is still open*: the reminders.
- *New Kaseya release notes for the products you watch*: see below.

A change logged with less than 7 days left doesn't send the 7-day reminder it has already passed. If you move the
takes-effect date, the reminders start again. Acknowledging, objecting or submitting stops them.

## Release notes to watch

Kaseya publishes release notes for all its products on its
[unified release calendar](https://help.one.kaseya.com/help/Content/Release-notes/unified-release-calendar.htm).
Under **Release notes to watch**, **Choose products** lists every product on it (IT Glue, Autotask, Datto RMM,
Kaseya Quote Manager, ConnectBooster, myITprocess and KaseyaOne are ticked by default). **Save** to start watching.

PSArelay reads the calendar every 6 hours. Entries already listed when you start watching a product are the
baseline: they don't alert. Each later entry appears under **Possible changes**. For each one:

- **Log as change** creates a change from it (source *release notes*, with its link) to fill in.
- **Dismiss** hides it. **Dismiss all** clears the list.
- **Read the calendar now** checks right away.

Most release notes are new features and fixes, not changes of service. Notices about price, terms and retention
usually come by banner or email, not in release notes, so keep logging those by hand.

## Setup

- Postgres with migration **0031** (`update-psarelay` runs it). Without it the page says to run the migrations.
- Outbound HTTPS to `help.one.kaseya.com` for the release calendar. `CHANGES_RELEASE_CALENDAR_URL` changes its
  address.
