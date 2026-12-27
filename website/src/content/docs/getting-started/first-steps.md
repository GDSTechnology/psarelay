---
title: First steps
description: From your first sign-in to asking your AI about a ticket, in about ten minutes.
---

PSArelay connects your AI (Claude, ChatGPT, Microsoft 365 Copilot and others) and your automations to Autotask. You ask in
plain words; PSArelay looks things up and makes changes in Autotask as you.

## If you use PSArelay

1. **Get a login.** An administrator creates it (console → **Users**) and gives you a temporary password. You choose
   your own the first time you sign in.
2. **Check that you are linked.** Open **Connect**. A yellow notice there means your login is not linked to your
   Autotask user yet: ask an administrator.
3. **Connect your AI.** Follow the card for your AI on **Connect**. It opens a PSArelay sign-in page: use your console
   login.
4. **Try it.** Ask *"Who am I in Autotask?"* It should answer with your own Autotask user. Then try *"What's on my
   plate today?"* or *"Show my open tickets"*.

[Prompt examples](/examples/overview/) has more to ask.

## If you run PSArelay

1. **Check the connection**: **Setup** → **Run check**. Every module you use should say *Ready*. If one doesn't, see
   [Autotask permissions](/getting-started/autotask-permissions/).
2. **Add people**: **Users** → *Add a user*, then **Link** each one to their Autotask user.
3. **Let the API user act for people.** Changes are made in Autotask as the person who asked, which needs a permission on
   the API user: [Autotask permissions](/getting-started/autotask-permissions/).
4. **Connect automations** such as n8n with their own token: **Access** → create a token.
5. **Look at the Security list** on **Access**. Fix anything marked *Exposed* first.
6. **Get told about problems**: **Notifications** → add a Teams, Slack or Discord channel.

## What is safe to try

Looking things up never changes anything. Deletes, bulk changes and other risky actions show what would happen first and
ask you to confirm. See the [Safety model](/guides/safety/).
