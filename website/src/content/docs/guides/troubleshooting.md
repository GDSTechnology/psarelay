---
title: Troubleshooting
description: Common problems with signing in, missing data and refused changes, and what to do about each.
---

## Signing in

### My AI shows "No sign-in"

Don't add the connector. Go back and enter the address again. If it still says so, an administrator turns on **Settings →
Security → Require sign-in from the internet**. AI clients can remember the old answer for about five minutes.

### Which username and password do I use?

Your PSArelay console login, not your Autotask or Microsoft password. The exception is Microsoft 365 Copilot with single
sign-on, which uses your Microsoft account. See [What the sign-in checks](/guides/connect/#what-the-sign-in-checks).

### "Your login is not linked to an Autotask user yet"

An administrator opens **Users**, finds you and presses **Link**.

### "Set your own password first"

Your password is still the temporary one. Sign in to the console, choose your own, then connect your AI again.

### "Too many failed sign-ins"

Wait the number of minutes it says. An administrator can give you a new temporary password on **Users**.

### It worked before and now asks me to sign in again

Sign in again from your AI. This happens after 30 days without use, when an administrator disconnected or disabled the
client, or when PSArelay ended the connection for safety. Check **Connect** → *Signed in as you*.

## Missing or old data

### My AI says it can't find something that is in Autotask

- Ask with a **ticket number** or the exact name.
- Give a **period**. Many lists look at a limited number of days unless you ask for more.
- Ask for **closed or inactive** records too, if that is what you want: many lists leave them out.
- Changed in Autotask in the last few minutes? The copy PSArelay answers from is refreshed every few minutes, some lists
  every 30 minutes. Ask for *live* or *fresh* data.
- Ask *"Is there more?"* Long lists come in pages.

If it is still missing, an administrator opens **Setup** → **Run check**: an API user that may not read something gets no
records back. **Dashboard** → *Mirror check* shows whether the copy matches Autotask.

### My AI doesn't have a tool that should be there

Refresh the connector's tools in your AI after a PSArelay update. An administrator may have switched the tool group off
(**Settings → Disabled tool groups**), or the plan may not include it (**Plan**). On the short tool list, ask your AI to
*search for a tool that does …*: the others are found that way.

### Everything is slow, or it says to try again later

Autotask limits how much can be asked per hour, for all your integrations together. The **Dashboard** shows how much is
used. See [Throttling](/guides/throttling/).

## Refused changes

### "Does not have the adequate permissions"

Autotask refused it; PSArelay adds no rules of its own. There are two possible causes, and Autotask doesn't say which:

1. PSArelay's API user may not act for people on this kind of record. Every change of this kind fails, for everyone.
2. Your own Autotask security level doesn't allow it, or doesn't allow being acted for.

Both are explained in [Autotask permissions](/getting-started/autotask-permissions/).

### I can't enter, change or delete someone else's time

Autotask's **Proxy Time Entry** setting decides who may enter and change time for another person. PSArelay sends the request
as you and passes on Autotask's answer. Deleting is stricter: Autotask normally lets only the owner do it. Time on a
submitted or approved timesheet, or already posted to billing, can't be changed.

### "This API account names a person who can't be matched"

An automation tried to act for someone PSArelay can't match to exactly one Autotask user. Check the email address the
automation sends against the person's email addresses in Autotask. Nothing was changed.

### PSArelay is read-only

**Settings → Allow write tools** is off, or the plan is read-only (**Plan**).

## Automations and scripts

### HTTP 401

The call came from the internet without a token, or its token is wrong, expired or revoked. Create one on **Access** and send
it as `Authorization: Bearer <token>`.

### An application shows up as "Unnamed"

It didn't give a name. Press **Name it** on **Usage**, or give the application its own token.

## Still stuck?

1. Open **Calls** soon after it happened and click the failed call: it shows what Autotask answered.
2. Missing a feature? Add it on **Requests**.
3. Report a problem on [GitHub](https://github.com/GDSTechnology/psarelay/issues). Leave out customer names and passwords.
