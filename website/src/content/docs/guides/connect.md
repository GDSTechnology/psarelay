---
title: Connect your AI
description: Add PSArelay to ChatGPT, Claude, Codex or n8n — sign in with your console login, no command line on the server.
---

Every person connects their own AI client and signs in as themselves. PSArelay then works as **their Autotask
user**: Autotask applies their own permissions to every change, and the console records who did what.

## Before you start (administrator, once)

- **The server's public address**: set `MCP_PUBLIC_URL` to the **https** address the AI clients reach (for example
  `https://mcp.example.com`). Hosted PSArelay has this already.
- **Link people to their Autotask user**: console → **Users** → *Autotask user* → **Link** (their Autotask email).
  Someone who is not linked can't sign in from an AI client.
- **Let PSArelay's API user act as people**: PSArelay sends every change as the signed-in person (Autotask
  impersonation). In Autotask → **Admin → Account Settings & Users → Security Levels**, the security level of
  PSArelay's API user must tick **View, Add and Edit** (and Delete where offered) under **Web Services API →
  Resource Impersonation** on every row people's changes touch (Tickets, Ticket Notes, Service Calls, Time Entries,
  Attachments, To-Dos, Accounts, Contact, Notes, Configuration Items & Subscriptions, Projects, Project Notes, Task
  Notes). That grants nobody extra rights: each person is still limited by their own level. The built-in **API User (system)** level allows none of it and can't
  be edited: copy it, tick those boxes, and give the copy to the API user.
- **Check their Autotask security level**: Autotask also checks the person's own level. It must allow what they'll do
  (add tickets, add time entries, …) and, under **Web Services API**, allow them to be impersonated. PSArelay adds no
  rules of its own: each person can do through their AI client exactly what their security level allows. Either gap
  gets "The logged in Resource does not have the adequate permissions…" (Autotask doesn't say which); PSArelay
  answers that with the person's name and both checks.
- **Choose which AI clients may connect**: console → **Settings → Security → AI clients allowed to connect**.
  Nothing is forced on you: untick ChatGPT, Claude, Copilot, Grok or any other client and it can't sign in (its
  existing connections end within an hour). People only see the clients you allow on their Connect page.

## ChatGPT

ChatGPT adds MCP servers as **plugins** (they used to be called connectors, then apps).

1. ChatGPT → **Plugins** → **+** → **Add custom MCP server**.
2. Name **PSArelay**. Under **Connection**, the Server URL is the address from console → **Connect**. Authentication
   **OAuth**.
3. Tick **I understand and want to continue** → **Create as a plugin**. A PSArelay sign-in page opens: sign in with
   your console login.

Business, Enterprise and Edu workspaces: an admin or owner creates it once and publishes it (Admin Console →
**Plugins**); each person installs it from **Settings → Plugins** and signs in as themselves. OpenAI offers custom MCP
plugins on those plans.

After a PSArelay update, open the plugin's details page and refresh it so ChatGPT picks up new tools (admins: Admin
Console → **Plugins** → the plugin → **Tool control** → **Refresh**, unless *Use dynamic tools* is on).

## Claude (claude.ai, Desktop)

1. **Settings → Connectors → Add custom connector**. Paste the address from console → **Connect** and continue.
2. Name it **PSArelay**. **Sign-in method** (or **Authentication**) must show a sign-in option
   such as **OAuth**; Claude detects it. Leave the other options empty.
3. **Add** → **Connect**. A PSArelay sign-in page opens: sign in with your console login.
4. Check console → **Connect** → *Signed in as you*: Claude is listed there.

**Sign-in method says "No sign-in"?** Don't add it: the server did not ask Claude to sign in. An administrator turns on
**Settings → Security → Require sign-in from the internet** (on by default since v6.48.0, needs Postgres); then enter
the address again. If you already added the connector without signing in, remove it and add it again.

Team and Enterprise: an owner adds the connector for the organisation; each person connects and signs in as themselves.

## Microsoft 365 Copilot

An administrator builds a small Copilot agent once and shares it with staff. Nothing is installed on the server.
There are two ways to sign in:

### Single sign-on (recommended for staff)

Staff use their Microsoft sign-in — no PSArelay login at all. Each person is linked to their Autotask user
automatically when exactly one active Autotask user has their email (email, email 2, email 3) or username; anyone
else is told to ask their system administrator, and shows up in the console under **Microsoft 365 → Waiting to be
linked**. Copilot sends the person's Microsoft token; PSArelay checks it against Microsoft's published keys, so no
secret is stored and nothing expires.

Follow console → **Microsoft 365 → Set up** (once per Microsoft 365 tenant): an Entra app registration (no secret),
a Teams Developer Portal SSO registration, then save the tenant in PSArelay. Create the agent with the Agents Toolkit
choosing **Microsoft Entra SSO**. Administrators can link people ahead of time on the same page.

### Sign in with a PSArelay login (quick trial)

1. In VS Code, install the [Microsoft 365 Agents Toolkit](https://aka.ms/M365AgentsToolkit) (6.12 or later).
2. **Create a New Agent/App → Declarative Agent → Add an Action → Start with an MCP Server**, paste the address
   from console → **Connect**.
3. Authentication: **OAuth (with dynamic registration)**. PSArelay registers Copilot and issues it a client secret,
   which Microsoft requires.
4. Name it **PSArelay**, then **Provision**. In [Copilot](https://m365.cloud.microsoft/chat) → **Agents** →
   *PSArelay* → **Sign in** with your console login.
5. To roll it out: **Publish**, approve it in the **Teams admin center → Manage apps**, and assign it to the staff
   who should have it. Each person signs in as themselves.

Free Copilot Chat seats ("Microsoft 365 Copilot (Basic)") may need **pay-as-you-go** billing turned on in the
Microsoft 365 admin center before they can use agents that call actions. Try it with one person first.

## Codex

```bash
codex mcp add psarelay --url https://mcp.example.com/mcp
```

```bash
codex mcp login psarelay
```

## n8n and scripts

They can't sign in interactively. Create a token on your **Account** page (or an administrator creates a service
token on **Access**) and send it as `Authorization: Bearer <token>`.

## What the sign-in checks

The sign-in page checks your **PSArelay console login**: PSArelay's own list of users, not Autotask, Microsoft or Google.
Then it looks up the Autotask user your login is linked to.

- Your AI never sees your password or any Autotask password. It gets a token that works only here, for an hour at a time.
- **Changes** are made in Autotask as you, with your own Autotask permissions.
- **Looking things up** uses the read access of PSArelay's API user, so you may see records your own Autotask security level
  hides.
- Microsoft 365 Copilot with single sign-on is the exception: it uses your Microsoft account.

## Use fewer tokens: the short tool list

PSArelay has more than 340 tools. A client that loads them all spends about **100,000 tokens** before the first
question. On the short list it starts with about 35 everyday tools (tickets, time, companies, contacts, calendar), roughly
**one eighth** of that, and finds the rest when it needs them:

- `autotask_find_tools`: say what you need ("move a ticket to another company") and get the matching tools.
- `autotask_run_lookup`: runs any of them that only reads. Marked read-only, so Copilot shouldn't ask you to confirm a lookup.
- `autotask_execute_tool`: runs any of them, with the same confirmations and the same permissions as a direct call.

Replies also leave out fields that have no value, which makes a ticket about 30% smaller. Nothing is switched off.

**Microsoft 365 Copilot, GitHub Copilot and VS Code get it automatically**, because they limit how many tools they accept (VS Code
allows 128 per request). Add `?tools=full` to the address to turn that off.

For other clients it is off until you choose it, in either place:

- **Console → Settings → Tools → Clients that get the short tool list**: one name per line, as shown on the **Calls**
  page (for example `openai-mcp`). Best for clients that sign in.
- **The address**: add `?tools=short`, as in `https://mcp.example.com/mcp?tools=short`.

Refresh the client's tool list afterwards. Leave n8n and scripts on the full list: they call tools by name. Codex and
Claude Code already load tools only when needed, so they gain less.

## How the sign-in works

PSArelay is its own OAuth 2.1 authorization server, as the MCP specification describes: clients find it from
`/.well-known/oauth-protected-resource`, register themselves, and sign the person in with PKCE. ChatGPT, Claude and
Codex register as public clients; Microsoft 365 Copilot registers as a confidential client and gets a client secret
(only its hash is stored). Access tokens last an
hour and work only on this server; refresh tokens rotate, and a reused one disconnects that client at once.
Disconnect any client from console → **Connect** → *Signed in as you*.
