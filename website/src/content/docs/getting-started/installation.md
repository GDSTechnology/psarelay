---
title: Installation
description: Run PSArelay in Claude Desktop, Claude Code, Docker, or as a production service.
---

You need an Autotask **API user**: Admin → Resources, license type *API User*, with an API-tracking
integration code and a security level that allows what your tools do. The server finds your API zone from the
username.

:::caution[Permissions PSArelay needs]
PSArelay sends every change a signed-in person makes as that person (Autotask impersonation). The API user's
security level must allow it, or Autotask refuses every such change with "The logged in Resource does not have the
adequate permissions…":

1. **The API user's level** — Admin → Account Settings & Users → Security Levels → *its level* → **Web Services API →
   Resource Impersonation**: tick **View, Add and Edit** (and **Delete** where offered) on every row — at least
   Tickets, Ticket Notes, Service Calls, Time Entries, Attachments, To-Dos, Accounts, Contact, Notes, Configuration
   Items & Subscriptions, Projects, Project Notes and Task Notes. This grants nobody extra rights: each person can
   still only do what their own level allows. Contact Impersonation isn't needed. The built-in
   **API User (system)** level allows none of this and can't be edited: copy it, tick these boxes, and give the copy
   to the API user (Admin → Resources → the API user → Security Level). On the same copy tick **Other → Webhooks →
   Can create Webhooks** and set **Maximum number of Webhooks** (for example 50). Without it the API user can't list
   or create webhooks. Integrations that call PSArelay with a key
   (n8n, ticket bots, cron) keep running as the API user: a copy that changes only Resource Impersonation changes
   nothing for them.
2. **Each person's level** — must allow the action itself (add tickets, add time entries, …) and, under **Web
   Services API**, *Allow impersonation of resources with this security level*. Time entries also follow Autotask's
   proxy time entry setting.

The console's **Setup** page checks this: *Acting as people* reads tickets, notes and time entries as the admin
running the check (link your console user to your Autotask user first). Add and Edit can't be checked without
writing. Everything PSArelay needs, module by module: [Autotask permissions](/getting-started/autotask-permissions/).
:::

## Claude Code

```bash
claude mcp add psarelay -e AUTOTASK_USERNAME=api-user@example.com -e AUTOTASK_SECRET=your-secret -e AUTOTASK_INTEGRATION_CODE=your-code -- npx -y github:GDSTechnology/psarelay
```

## Claude Desktop

Build the bundle from source, then open the `.mcpb` file it creates in the repo root and enter your
username, secret and integration code:

```bash
git clone https://github.com/GDSTechnology/psarelay.git && cd psarelay
npm ci && npm run build && npm run pack:mcpb
```

## Docker (HTTP)

For ChatGPT, n8n and other remote clients:

```bash
docker run -d --name psarelay -p 8080:8080 -e AUTOTASK_USERNAME=api-user@example.com -e AUTOTASK_SECRET=your-secret -e AUTOTASK_INTEGRATION_CODE=your-code --restart unless-stopped ghcr.io/gdstechnology/psarelay:latest
```

Clients connect to `http://<host>:8080/mcp` (MCP Streamable HTTP). `GET /health` returns the version, API usage
and backpressure.

## From source

```bash
npm ci && npm run build
node dist/entry.js                       # stdio
MCP_TRANSPORT=http node dist/index.js    # HTTP
```

## Production

Releases are cut on every merge to `main` and published to `ghcr.io/gdstechnology/psarelay`. In production
the server runs as a docker-compose service next to Postgres; the
[deploy runbook](https://github.com/GDSTechnology/psarelay/blob/main/DEPLOY.md) covers layout, environment,
verification and rollback.

Updating is one command on the host. Install it once from the image:

```bash
docker run --rm --entrypoint cat ghcr.io/gdstechnology/psarelay:latest /app/deploy/update-psarelay.sh > /usr/local/bin/update-psarelay && chmod +x /usr/local/bin/update-psarelay
```

```bash
update-psarelay
```

It updates only PSArelay service: pulls, keeps the previous image as `:rollback`, runs database
migrations, restarts, waits for `/health` and prints the version. It removes old PSArelay images (other
versions, and the pre-rename `autotask-mcp` name), keeping `:latest` and `:rollback`. It refuses while a bulk job is preparing,
and refreshes itself from each new image.

Then add the [Postgres layer](/guides/mirror/) and the [admin console](/guides/console/).
