# Admin console

A small web console for whoever runs the MCP. It shows how the server is doing,
lets administrators switch features on and off **without a restart**, and keeps a
log of every sign-in and change.

| You can… | Administrator | Read-only |
|---|:---:|:---:|
| See the dashboard: version, Autotask API usage, Postgres shadow health, busiest calls, audit ledger | ✓ | ✓ |
| See the Calls log: who is calling, recent tool calls and the Autotask calls each one made | ✓ | ✓ |
| See every setting and its default | ✓ | ✓ |
| Change settings (read-only mode, tool groups, shadow, read cache) | ✓ | |
| Start a shadow sync now | ✓ | |
| Add, disable, delete users; reset passwords; sign users out | ✓ | |
| See the activity log | ✓ | |

Give the **read-only** role to anyone who only needs the metrics.

## How it is put together

- The console runs **inside the MCP container**, on its **own port**
  (`MCP_ADMIN_PORT`, default `8090`). The MCP endpoint (`/mcp`) and the webhook
  receiver stay on `8080`. Publishing the console never publishes those.
- Users, sessions, settings and the activity log are stored in the MCP's
  **Postgres** database (migration `0004_admin.sql`). The console needs the
  Postgres layer (`MCP_PG_ENABLED=true`); see [POSTGRES.md](POSTGRES.md) and
  DEPLOY.md §8.
- **Secrets never reach the browser.** Autotask credentials, database passwords
  and the webhook secret stay in the env file; the console only shows whether each
  one is set.

## Setup

### 0. Get a version with the console onto the server

The console ships inside the MCP image, so the server has to be running a
release that includes it before anything else:

1. The change is merged to `main`. The release workflow then publishes a new
   image. Wait for the **last** release run to finish.
2. Deploy it with the routine command in DEPLOY.md §4. It pulls the image, runs
   the database migrations and restarts the MCP.
3. Check that `/health` reports the new `version`.

The console stays **off** after this step. Nothing changes for agents until you
run the wizard.

### 1. Run the wizard

Over SSH on the Docker host, from the compose project directory. Take the
wizard out of the image you just deployed, so it always matches your version:

```bash
docker run --rm --entrypoint cat ghcr.io/gdstechnology/psarelay:latest /app/deploy/admin-setup.sh > admin-setup.sh
```

Read the script first, then run it:

```bash
bash admin-setup.sh
```

It walks through six steps and changes nothing until you confirm:

1. **Find the MCP**: the compose directory and service (default `psarelay`; installs from before the rename keep `autotask-mcp`).
   Stops if the running image is too old to have the console.
2. **Check Postgres**: stops with instructions if the Postgres layer is off.
3. **Turn the console on**: adds `MCP_ADMIN_ENABLED=true` and `MCP_ADMIN_PORT`
   to the service's env file. A backup copy of the file is saved first.
4. **Migrate and restart**: runs the migrations and recreates the service, then
   waits until the console answers.
5. **First administrator**: creates `admin` (or a name you choose) with a
   **generated password, printed once** in your SSH session. You must choose your
   own password at first sign-in.
6. **Cloudflare Tunnel** (optional): a guided walkthrough. It shows each
   Cloudflare dashboard step, waits for you, and then checks the result from the
   server. The same steps, in more detail, follow below.

Re-running is safe, so you can stop at any point and come back later:
- settings already in place are kept;
- migrations apply only what is new;
- step 5 never overwrites an existing user;
- a saved tunnel token can be kept.

`--help` lists every option.

## Cloudflare Tunnel, step by step

A tunnel lets people open the console at an address like
`https://mcp-admin.your-company.com`. No port is opened on the server's
firewall: the server makes an outbound connection to Cloudflare.

Cloudflare renames dashboard menus from time to time. Where a newer name is
known, it is given in brackets.

### What you need first

- **A Cloudflare account.** The free plan is fine:
  <https://dash.cloudflare.com/sign-up>.
- **A domain whose DNS is hosted on Cloudflare.**
  - In the dashboard, open the domain → **Overview**. The status must say
    **Active**.
  - If the domain isn't on Cloudflare yet: **Add a domain**, then change the
    nameservers at your registrar to the two that Cloudflare shows. This can take
    up to a day to switch over.
  - A subdomain such as `mcp-admin` is created for you later, so you don't add a
    DNS record yourself.
- **Zero Trust switched on.** You only do this once per account.
  1. Open **Zero Trust** from the dashboard's left menu.
  2. Choose a team name, e.g. `your-company`.
  3. Choose the **Free** plan. Cloudflare may ask for a payment card even on the
     Free plan; it is not charged.

### Step 1: Create the tunnel

1. **Zero Trust → Networks → Tunnels** [Networking → Tunnels] → **Create a
   tunnel**.
2. Connector type: **Cloudflared** → **Next**.
3. Name: `psarelay-admin` → **Save tunnel**.
4. The next page shows install commands. Pick the **Docker** tab. The command
   looks like this:

   ```text
   docker run cloudflare/cloudflared:latest tunnel --no-autoupdate run --token eyJhIjoi...
   ```

5. Copy **only the long value after `--token`**. Treat it like a password: anyone
   who has it can attach to your tunnel.
6. **Don't run that command.** The wizard runs `cloudflared` for you, on the
   MCP's Docker network. If you started it by hand, it couldn't reach the MCP
   container.

### Step 2: Give the token to the wizard

In the wizard, at step 6, choose **1) Set up a NEW Cloudflare Tunnel** and paste
the token when asked. The input is hidden. The wizard:

- saves the token to `psarelay-admin-tunnel/.env`, readable only by its
  owner;
- writes `psarelay-admin-tunnel/docker-compose.yml` and starts
  `cloudflared`;
- waits for **"Registered tunnel connection"**.

Back in the dashboard, refresh **Tunnels**. The tunnel should show **HEALTHY**.

### Step 3: Point a hostname at the console

1. Click the tunnel → **Edit** → **Public hostname** tab → **Add a public
   hostname** [the tunnel's **Routes** → **Add route** → **Published
   application**].
2. Fill in:

   | Field | Value |
   |---|---|
   | Subdomain | `mcp-admin` (any name) |
   | Domain | your domain, picked from the list |
   | Path | leave empty |
   | Service type | **HTTP** (not HTTPS: the tunnel already encrypts the traffic) |
   | URL | `psarelay:8090` (the MCP service name, then the console port) |

3. **Save**. Cloudflare creates the DNS record.

The wizard then asks for the hostname and tests it from the server. Open
`https://mcp-admin.your-domain.com` in a browser: you should see the console's
sign-in page.

### Step 4 (strongly recommended): Cloudflare Access

Access adds a second lock: people must prove their e-mail address to Cloudflare
before they even see the console's sign-in page.

1. **Zero Trust → Access → Applications** [Access controls → Applications] →
   **Add an application** → **Self-hosted**.
2. Application name: `PSArelay`. Session duration: `24 hours`.
3. **Add public hostname**: the same subdomain and domain as in Step 3.
4. **Next**, then **Add a policy**:

   | Field | Value |
   |---|---|
   | Policy name | `Team` |
   | Action | **Allow** |
   | Include | **Emails ending in** → `@your-company.com`, or **Emails** → the exact addresses |

5. **Next**, keep the defaults, then **Add application**.
6. Choose how people sign in to Access: **Zero Trust → Settings →
   Authentication**.
   - **One-time PIN** works with no setup: Cloudflare e-mails a code.
   - Microsoft Entra ID or Google can be added here later.

Test in a private browser window. You should get Cloudflare's "enter your
e-mail" page first, then the console's sign-in page. The wizard's check reports
"protected by Cloudflare Access" when this works.

### If it doesn't work

| What you see | Cause | Fix |
|---|---|---|
| Error **1033** / HTTP **530** | The tunnel isn't connected | `docker compose -f psarelay-admin-tunnel/docker-compose.yml logs --tail 30`. "Unauthorized" means a bad token: re-run the wizard and paste it again |
| HTTP **502** / "Bad gateway" | Cloudflare can't reach the console | The route's URL must be `psarelay:8090` with type **HTTP**. Check that the console is on: `/health` shows `"admin": {"running": true}` |
| The address doesn't resolve | No DNS record | The domain must be **Active** on Cloudflare DNS. Re-save the hostname route |
| The Access page loops or says "not authorized" | The Access policy doesn't match | Check the e-mail domain or list in the policy |
| The console says "admin tables are missing" | Migrations not run | `docker compose run --rm --no-deps -T psarelay node dist/db/migrate.js` |

### Other choices in the wizard

- **2) I already run cloudflared**:
  - the wizard prints the `docker network connect` command that lets your
    existing `cloudflared` reach the MCP container;
  - then you follow Steps 3–4.
- **3) Skip**: the console stays private. The wizard prints how to reach it
  through an SSH port-forward instead.

## Updates

**Updating the MCP keeps your console.** The routine deploy (DEPLOY.md §4)
replaces only the MCP container. The console's web pages are part of the image,
so they update along with it.

| What | Where it lives | Changed by an update? |
|---|---|---|
| Console on/off and port | the env file (`psarelay.env`) | No |
| Users, settings, activity log | the MCP's Postgres volume | No (migrations only add tables) |
| Cloudflare Tunnel and its token | `psarelay-admin-tunnel/`, its own compose project | No |

After a deploy, `/health` should include `"admin": {"enabled": true, "running": true, "schemaReady": true}`.

To update `cloudflared` itself, now and then:

```bash
docker compose -f psarelay-admin-tunnel/docker-compose.yml pull && docker compose -f psarelay-admin-tunnel/docker-compose.yml up -d
```

**Never** run `docker compose down -v` in the MCP's compose directory. The `-v`
deletes the volumes, and with them the console's users and the shadow.

## Day-to-day

**After a deploy, an open console tab shows a banner:** *"Version X was
deployed — Reload"*. The page's script URLs carry the release version, so a
reload always gets the new code. Neither the browser nor Cloudflare can keep
serving the old copy.

Sign in and change the temporary password. Then open **Users → Add a user**: each
new user gets a generated password shown once, and they choose their own at
first sign-in.

**Help** in the menu holds all guides of docs.psarelay.app with a search, and every page has a **Help for this page** link.
The guides ship with the release (`website/`, read by `src/admin/help.ts`), so they describe the version that is running. A
new guide goes in `website/src/content/docs` and `website/sidebar.json`; the website and the console both read those.

### Settings

| Setting | What it does | Default from |
|---|---|---|
| Allow write tools | Off = **read-only MCP**: every tool that creates, updates or deletes is hidden from agents and refused if called | always on |
| Disabled tool groups | Hide whole groups (e.g. `financial`, `webhooks`) from agents | none |
| Scheduled sync | Pause the shadow's background sync | on |
| Serve searches from the shadow | Answer searches from Postgres while it is fresh | `MCP_PG_SHADOW_SERVE_READS` |
| Max mirror age (seconds) | How stale the shadow may be and still answer | `MCP_PG_SHADOW_MAX_AGE_SECONDS` |
| Clients that get the short tool list | AI clients that start with ~35 everyday tools plus `autotask_find_tools` instead of all 340+ (about 100,000 tokens), and get replies without empty fields. One per line: a caller name, an access token name, or part of the user agent, e.g. `openai-mcp`. Don't list n8n. Empty by default. Microsoft 365 Copilot, GitHub Copilot and VS Code always get it, because they limit how many tools they take (VS Code: 128 per request); a connection can also ask with `?tools=short` on the MCP address (`?tools=full` overrides this setting) | `MCP_SHORT_TOOL_LIST_CLIENTS` (comma-separated) |
| Pause sync at API usage % | Skip sync runs while tenant usage is high (default 85; keep it high — a stale mirror sends reads live) | `MCP_PG_SHADOW_PAUSE_AT_PCT` |
| Read cache | The short-lived Autotask read cache | `AUTOTASK_CACHE` |
| New company defaults | Set on every company PSArelay creates unless the request gives its own value, one `field=value` per line with this tenant's Autotask ids: `invoiceTemplateID`, `quoteTemplateID`, `taxRegionID`, `invoiceEmailMessageID`, `quoteEmailMessageID`, `currencyID`, `billToAddressToUse`, `isTaxExempt`. `create_company` reports which defaults it used. | `MCP_COMPANY_DEFAULTS` (comma-separated) |
| Work type aliases | Extra spoken names for work types (voice / chat time entry), one `spoken name=work type name or id` per line, e.g. `rush=Onsite Support - Priority`. Word order and filler ("work") are ignored; names already match in any order without one. Env default `AUTOTASK_WORK_TYPE_ALIASES`. |
| Regional work types | Copies of work types per state (e.g. a state tax rule), one `TAG=State/State` per line, e.g. `CT=CT/Connecticut`. TAG is a word anywhere in the work type names; the States are the client company State values. A client in that state gets only those work types, other clients never see them. Env default `AUTOTASK_WORK_TYPE_REGIONS`. |
| Default task work type | Work type (billing code id, from `autotask_list_work_types`) for a project task that gets a resource when the request names none and the project's other tasks have none to copy. Autotask refuses a task with a resource and no work type ("billingCodeID is a required field when a Resource is assigned to a Task"). 0 = none: `autotask_create_task` then asks for one and project builds leave the task unassigned. Env default `AUTOTASK_TASK_WORK_TYPE_ID`. |
| Release project billing when a review is completed | A completed project review moves its milestone to Ready to Bill when the work before it is complete and each on-site day has photos ([PROJECTS.md](PROJECTS.md)). Off by default. | `MCP_PROJECT_RELEASE_BILLING` |
| Accounting person | Autotask resource id of the person who runs Approve & Post. They get a To-Do when a tool changes a contract in months that are already posted. 0 = no To-Do. | `MCP_ACCOUNTING_RESOURCE_ID` |
| Caller names | Names for clients that don't declare a `source`, one `pattern=name` rule per line. The pattern matches the IP address exactly, or appears in the user agent. Example: `172.19.0.3=n8n`, `Python-urllib=cron`, `Go-http-client=ChatGPT`. The Usage page applies it to earlier calls too; the Calls page to calls from then on. | `MCP_CALLER_LABELS` (comma-separated) |

Changes apply at once and are kept in Postgres, so they survive restarts.
**Reset to default** returns a setting to the env file's value. A server without
the console behaves exactly as its env file says.

How tool switches reach agents:

- Agents that connect after a change see the new tool list.
- Agents that are already connected get a clear error, "disabled by an
  administrator", if they call a switched-off tool.
- Discovery tools (`list_categories`, `execute_tool`, `router`, `whoami`,
  `test_connection`) are never switched off.

### Actors (who is a person, who is automation)

The **Actors** page classifies every Autotask resource, because a resource is
not always a person. Ticket history and anything that learns from technicians
(such as Hermes) use this classification.

| Type | Meaning | How it is decided |
|---|---|---|
| **Person** | A technician or staff member | A licensed user with no signs of automation, or set in the registry |
| **Integration** | An integration account (RMM, security tools, sync apps) | License type **API User** |
| **Service account** | This MCP's own API user: the changes n8n, Nexus and ChatGPT make through it | Matches the MCP's credentials |
| **System** | Autotask's built-in system account (resource 4) | Fixed |
| **Unknown** | Can't tell yet | No resource record, or a name or email that looks like automation. **Never treated as a person** until you confirm it |

The **Why** column shows which rule applied.

Administrators can make two kinds of change on the page. Both are stored as
settings, so no names are kept in code:

- **Set type:** override the automatic type, for example to confirm an
  *Unknown* account. This is the *Actor registry* setting.
- **★ Reference:** mark the technicians whose ticket work is the trusted
  standard to learn from. This is the *Reference technicians* setting.

Automated changes, including this MCP's own n8n and Nexus writes, are never
ground truth. The same classification (`actorType`, `classificationSource`,
`reference`) appears on every event from
`autotask_get_ticket_change_history`, and in `autotask_get_actor_roster`.

### Setup

Is this server connected to Autotask, and is its API user allowed to do what each module needs? **Run check** (admins; about 30 Autotask calls) signs in, names the API user, and probes **read** access live for every entity the modules use — straight to Autotask, never the mirror. Each module (Service desk & time, Contracts & financial, Billing & reports, Vendor billing reconciliation, Merges & bulk cleanup, Commerce) shows **Ready**, **Blocked** (no read access to …) or **Not fully checked**, with the **write** access it needs from the API user's security level (writes can't be probed without writing). Below: mirror backfill progress, and **Connect your AI** — the MCP endpoint (`MCP_PUBLIC_URL`) with copy-ready steps for ChatGPT, Claude and n8n. The same check is the tool `autotask_setup_check`.

**Autotask API user (admins).** Replace or rotate the API user without touching the server: enter the username,
secret and integration code, press **Test**, then **Save and use**. Because every rejected login counts toward
Autotask locking the API user (it has happened), a test is careful:

1. it looks up the zone first — unauthenticated, so an unknown username stops before any login;
2. it makes **one** login call with the new values (never retried) and names the API user;
3. at most 3 tests per 15 minutes, and none while the live login is paused or held.

**Save** needs a passing test of exactly those values in the last 10 minutes. A different Autotask database than the
one this server mirrors is refused. The secret and integration code are stored **encrypted** (AES-256-GCM) with
`MCP_SECRET_KEY` from the env file — `update-psarelay` adds one when there is none (run it twice the first time:
the first run installs the new script). Saved credentials win over the `AUTOTASK_*` variables; a rotated secret
applies at once, a different API user after a restart (`update-psarelay --recreate`). **Use the environment
variables instead** removes them.

### Connect (AI clients sign in)

Every user: **Connect** shows one card per client — ChatGPT, Claude, Microsoft 365 Copilot, Codex, n8n — with the
address to paste and the steps. ChatGPT, Claude, Copilot and Codex then open a **PSArelay sign-in page**; the person signs in with their console login
and the client works as their linked Autotask user. PSArelay is its own OAuth 2.1 authorization server (MCP
authorization spec: protected-resource metadata, dynamic client registration, PKCE S256, resource-bound tokens;
Copilot registers as a confidential client and is issued a client secret, which Microsoft requires):
access tokens last 1 hour and work only on this server; refresh tokens rotate (30 days) and reusing an old one
disconnects that client. *Signed in as you* lists the person's connected clients with **Disconnect**.

Needs `MCP_PUBLIC_URL` set to the **https** address clients use, and the Postgres layer. Only users linked to an
Autotask user can sign in (Users page); a temporary password must be changed first. Sign-in failures count toward the
same throttle as console sign-ins. Once every client signs in or has a token, turn on **Require an access token**.

**Which AI clients may connect is the administrator's choice:** **Settings → Security → AI clients allowed to
connect** — ChatGPT, Claude, Microsoft 365 Copilot, Grok, apps on a computer (Codex, Claude Code, VS Code), other MCP
clients. All are allowed until one is unticked. A client that isn't ticked gets no card on Connect, can't register or
sign in, and its existing connections end at their next refresh (within an hour; it has to connect again once
allowed). A client is recognised by the address its sign-in returns to, which it can't fake. Access tokens for n8n
and scripts are not affected.

### Microsoft 365 (Copilot single sign-on)

Administrators: staff use PSArelay from Microsoft 365 Copilot with their Microsoft sign-in. Copilot's "Microsoft
Entra SSO" scheme sends the person's Entra access token on every call; PSArelay verifies it itself (RS256 against
Microsoft's published keys for the tenant, fetched and cached, refetched when Microsoft rotates them; issuer = a
trusted tenant; audience = that tenant's Application ID URI; client = Microsoft's Enterprise token store
`ab3be6b7-f5df-413d-ac2d-abf1e3fd9c0b`; not expired; the configured scope; no guests). No secret is stored, so
nothing expires.

- **Trusted tenants** is a list (hosted customers' tenants are added the same way). Disabled or removed tenants are
  refused within 30 seconds. Unticking Microsoft 365 Copilot under **AI clients allowed to connect** refuses all.
- **Linking**: a stored link (by Entra object id, or a preload by sign-in name) → else automatic when **exactly one**
  active Autotask resource matches (email / email2 / email3 first, then userName = the sign-in name or its part
  before @) → else the person gets *"Your Microsoft 365 account isn't linked to an Autotask user in PSArelay yet …
  Ask your system administrator to link it"* on every call, nothing runs (never as the API user), and they appear
  under **Waiting to be linked** (with the candidates when several matched). The notification event
  *Someone signed in from Microsoft 365 Copilot and needs to be linked* fires once per person per day.
- Automatic links, admin links, unlinks and tenant changes are in **Activity**. Links are cached 5 minutes (people
  not linked: 1 minute); any change on the page applies at once.

### Access (tokens for the MCP endpoint)

Admins only. **Zero trust: a call is only as trusted as the token it carries.** Create one token per client (n8n, a
script, a connector) so each can be revoked on its own. The token is shown **once**; only its SHA-256 is stored. The
client sends it on every call as `Authorization: Bearer psr_…`. A token decides who the call runs as:

| Kind | Runs as | Use for |
|---|---|---|
| **Service** | the API user; anything the client claims about a person is dropped | n8n workflows, scripts, cron |
| **One person** | that Autotask resource — writes are recorded as them (impersonation), whatever the client claims | a technician's own client |
| **Delegate** | the person the client names (vouched for by this token) | a bot acting for many people, e.g. n8n for Teams |

A delegate token always writes as the person it names, whatever `AUTOTASK_IMPERSONATION_MODE` says. When that person
can't be matched to exactly one Autotask user the write is refused; it never falls back to the API user. A call that
names nobody runs as the API user.

**Time for someone else (Proxy Time Entry):** creating and changing time is sent as the person making the call, and
Autotask applies its own **Proxy Time Entry** setting (nobody, timesheet approvers, or approvers and administrators).
Deleting works the same way: PSArelay deletes as that person, not as the owner. Only calls without a person (service
tokens, private-network automations) still delete as the owner. The setting itself can't be read through the API, so
PSArelay reports Autotask's answer rather than predicting it.

A presented token must be valid even while tokens are optional: an unknown, revoked or expired one gets **HTTP 401**,
so a revoked client never silently keeps working. When every client has its token, turn on **Settings → Security →
Require an access token on /mcp**; from then on a call without one gets 401.

**From the internet, sign-in is always required** (**Settings → Security → Require sign-in from the internet**, on by
default, needs Postgres): a call through Cloudflare, through a proxy that reports a public address, or straight from a
public address gets 401 unless it is signed in or carries a token. That 401 is also what tells Claude, ChatGPT and
other AI clients to sign in; without it Claude shows "No sign-in". Calls whose every address is private (n8n in the same
Docker network, a service behind the local proxy) are not affected. VPN ranges outside the usual private ones
(100.64.0.0/10) count as the internet: give those clients a token.

**Self-service: everyone connects their own client.** An administrator links each console user to the Autotask
user they are (**Users** → Autotask user → *Link*, by their Autotask email or resource id). That person can then
create their own tokens under **Account → Connect your AI** (30 days – 1 year) for Codex, n8n or a script — always
*one person* tokens for **their** Autotask user, so nobody can give themselves more than their own Autotask rights.
A token made this way stops working at once when its owner is disabled, deleted, unlinked or linked to someone else.

**A person token always writes as that person**, even when the instance's impersonation mode is `off`: otherwise
it would carry the API user's full rights. The API user's security level must allow impersonation for the
entities people change (Web Services API → Resource Impersonation: View, Add, Edit); where it doesn't, Autotask
refuses the write (fail closed) with "does not have the adequate permissions". The built-in **API User (system)**
level allows no impersonation and can't be edited: give the API user a copy with those boxes ticked. Reads still run with the API
user's read access — per-person read scoping is the next step.

**Who a call runs as, without a token.** The email a client declares (`requestingUserEmail`) is recorded but never
used to write as that person: any client could claim to be anyone, so caller-mode impersonation only follows a token.
**Settings → Security → Trust identities a client declares without a token** restores the old behaviour — don't.

### Integrations (API keys for other systems)

Admins only. Other systems, such as a time module or a CRM module, work with Autotask through `/api/v1` instead of
calling Autotask themselves: reads come from the mirror, writes go through PSArelay's own Autotask connection. Create
**one key per system**, then:

- tick the entities it may read;
- tick the entities it may write (none by default), whether it may also delete them, and its writes per hour;
- choose whether a read the mirror can't answer may go to Autotask live (off by default);
- choose whether it may be used from outside the private network (off by default);
- set its hourly caps.

The key (`psk_…`) is shown once. It opens only `/api/v1`, never `/mcp`. Changes and revokes apply to the next
call. The table shows each key's use this hour and over the last 24 hours, with the share the mirror answered and
the writes. **Recent writes** lists the last 50 writes: which key, the Autotask call, the record and the outcome.
The read-only switch (Settings → Allow write tools) and a read-only plan stop API writes too.
Endpoints, filters, paging and errors: [INTEGRATION_API.md](INTEGRATION_API.md).

The **Security** panel on the Setup page lists what this server exposes and who it trusts — open endpoint, trusted
declared identities, role gating, raw requests, CORS, the public health check, the webhook receiver — worst first,
each with the fix.

### Plan

Which modules this account has. **Self-hosted** (no licence set): every module is unlocked, and the page says so. **Hosted**: the instance carries a licence signed by the PSArelay control plane (`PSARELAY_LICENSE`, verified with `PSARELAY_LICENSE_PUBLIC_KEY` — it can't be edited locally). Included modules show a ✓; the others stay visible as upgrade cards — what the module does, which plans include it or which add-on adds it — with **Request upgrade**, which sends the `platform.upgrade_requested` notification (set a channel for it under Notifications). A tool from a locked module is refused with the same wording ("🔒 Merges & bulk cleanup is not on this account (your plan: Starter) — it is included in the Pro / MSP plans …"), so an AI client can explain it; locked tools stay in the tool list, marked 🔒, unless **Settings → Show locked tools** is off. An expired licence keeps working for 7 days, then only the core module (service desk & time) is available; an invalid one gives core only and the page shows why. Setup, the plan and the console's own tools are never locked.

**Free trials and read-only plans.** A licence with `trial: true` is a free trial: it is read-only unless the licence says `readOnly: false`, and the Plan page shows the days left. A paid plan can also be made read-only with `readOnly: true`. While the plan is read-only, every tool that changes Autotask is locked (refused, and listed as 🔒 with how to choose a plan), the bulk worker stops, and **Settings → Allow write tools** can't be turned on (the switch shows why). When a trial ends there is no grace period: every module is locked until a plan is chosen; discovery tools, setup and the console keep working, and the instance and its settings are kept. Asking for a plan (`POST /api/plan/request` with `plan`) sends the `platform.plan_requested` notification; billing is handled by your provider.

### Bulk jobs (mass changes, paced)

Mass changes are prepared from the mirror, **approved by a person here**, and pushed to Autotask by the server at a set pace. Today that means inactivating placeholder companies ("Gmail", "Outlook", "Unknown…") and their contacts, or the junk contacts on one real company. A chat assistant can prepare a job and watch it (`autotask_bulk_inactivate`), but some assistants refuse to approve tens of thousands of writes, and a person should decide that anyway.

- **New placeholder cleanup** (admins). Fields:
  - the placeholder name;
  - optionally, the resource that created the records and a creation date range;
  - whether to include their contacts;
  - **email addresses to keep** (real people; their placeholder companies are left alone), and **addresses to treat as junk** (confirmed spam senders, whose tickets would otherwise keep their companies);
  - the off-hours rate (default 3,000 writes/hour);
  - the business-hours rate and window (default 1,000/hour, Mon–Fri 07:00–19:00 America/New_York);
  - **quiet hours**, local hours with no writes at all (default `0-4, 21-22`: another integration's burst window; empty for none);
  - the canary size (default 50).

  **Prepare** writes nothing. It reads the records and checks each for history in the background; companies with history are excluded.
- **Junk contacts on one company** (admins): a company ID, then either a list of contact IDs or the domain rule (every active contact not on the company's own domains). Optional: extra own domains, only some domains, a creation date range, contacts with no email, contacts on tickets. Rates and business hours come from the form above; the canary defaults to 25. The primary contact and contacts with projects, contracts, opportunities, quotes, CIs or to-dos are always excluded. The job card shows **Kept as the company's own** (each domain and why) and **By email domain** (inactivate / kept / excluded / already inactive) to review before approving. Details: [MERGE.md](MERGE.md).
- **Each job shows:**
  - status and progress (done / left / failed / excluded);
  - the pace right now (business or off hours), how many writes happened in the last hour, and the time left;
  - per-entity counts, who prepared, approved and started it, and the pause reason;
  - **Recently done / Failed / Excluded / Next up** lists, each record with its Autotask link.
- **Buttons** (admins; each asks for confirmation):
  - **Approve:** a ready job, bound to its hash, so it covers exactly the records shown.
  - **Start:** runs the canary first, then pauses for you to check the records.
  - **Pause / Resume**, **Retry failed**, **Cancel:** records already written stay as they are.
  - **Archive** (a done, cancelled or failed job): hides it from the list; **Show archived** brings it back, with **Restore**. The job and its records are kept; nothing in Autotask changes.
- **When does the team work?** Time entries and ticket notes per local hour on an average weekday, over the last 28 days, from the mirror (no Autotask calls), **stacked by resource** (one colour each). Tabs: **People** (licensed users), **Via this MCP** (written through this MCP by n8n, Nexus or ChatGPT, from its operation log, even when Autotask credits a person), **Integrations** (API users such as RMM or integration platforms, and unconfirmed resources), **Everything**. Who is who comes from the Actors classification (Resources mirror + the Actors settings). Only **people** set the suggested business hours: people active per hour (one person catching up 20 entries in an hour counts once), the longest run of hours at 35% of the peak or more, outlined on the chart. **Click an hour** to drill down: entries vs notes, day of week, who (with their type), and the latest records by **Ticket Number, Ticket Title and Company Name**.
- **Stopping it:** the worker stops for the read-only switch (Settings → writes off). It halves its pace from 40% tenant API usage and waits from 65%, so the rest of the tenant keeps room. It also stops during a 429 cooldown, on a login problem, or after 20 failures in a row. It continues after a restart.
- Notifications: `bulk.paused` and `bulk.done` (subscribe a channel under Notifications).

### Requests (what the MCP can't do yet)

A list of capabilities to build, so a missing tool is captured instead of worked around:

- **From AI agents:** `autotask_report_gap`. The server instructions tell every client (ChatGPT included) to call it when no tool fits, and it works even in read-only mode.
- **From people:** the **Add a request** form on this page.
- **Captured automatically:** a client called a tool that doesn't exist.
- **Suggested from direct Autotask calls:** what went straight to Autotask, why, and which application asked, ranked
  as things to do. **Add as request** puts one on the list; a suggestion already there shows its number and status.
  - **Fix a tool:** the tool failed, and the same caller did the same with `raw_request` within an hour.
  - **Build a tool:** `raw_request` calls no tool covers.
  - **Mirror:** reads (20 or more in the period) the mirror could not answer: records it doesn't hold, a field or
    filter it can't use, history or results too large for it, a copy that was too old.
  - **Switch the caller:** `raw_request` calls an existing tool already covers.

  *Why reads went to Autotask* lists every reason, including the ones that are normal (PSArelay had just changed the
  record, fresh data was asked for). PSArelay's own sync and checks are not counted. Recorded per hour for 90 days
  (migration 0037): kind of request, reason, field names, tool, application and person. Never a filter value, a body
  value or an answer; Autotask's last error message is kept, cut to 300 characters. The hourly rows are under
  **Calls → Export → Direct Autotask calls (CSV)**. Without the migration the page shows only the uncovered
  `raw_request` calls of the last 7 days.

The same request again (same title, ignoring case and punctuation) counts another occurrence instead of adding a row. Admins set the status (open → planned → built, or declined / duplicate) and priority. A resolution note says which tool or release covers it. A request marked built or declined that is reported again reopens. Stored in Postgres (migration 0014).

### SLA credits (admins)

Downtime on the Kaseya platforms you watch is logged (migration 0027), from three sources:

- **Kaseya's status page** (`status.kaseya.com`, every Kaseya platform: Autotask zones, Datto RMM, IT Glue, BCDR,
  VSA, …). Under **What to watch**, tick whole platforms or single components (your Autotask zone, your RMM platform,
  your IT Glue region). Open incidents are read every 2 min, the recent list (with resolution times) every 30 min,
  into `kaseya_incident`. An incident belongs to a platform when it names a ticked component.
- **This server's own Autotask measurement** (checkbox, on by default): every tenant-wide outage breaker opening
  (5+ network errors / 5xx in a minute across 3+ modules), from detection until a call gets through
  (`autotask_outage`). Filed under *Autotask PSA*.
- **API checks** (`src/sla/api-checks.ts`, panel **API checks**): this server calls each API itself every minute
  (every 15 s while failing) — catches blips Kaseya never posts. Autotask: signed-in `GET /ThresholdInformation`
  (~1,440 calls/day; never while the API login is paused; a 401 stops the check until the settings are saved again).
  Other platforms: an unauthenticated GET of the API address (presets for Kaseya Quote Manager, myITprocess, ConnectBooster, IT Glue and each Datto RMM platform); any
  answer below 500 (401 included) = up. A run of failures is one `api_check_outage` row, first failure → first success.

Major and critical incidents count; minor (degraded) ones only when **Also count minor incidents** is on;
advisories never. Measured outages count when Autotask answered HTTP 5xx (no-answer ones may be this server's own
connection). Kaseya's impact rating is not always right — a long feature bug can be "Critical", an API outage
"Minor" — so every period has a **Count / Don't count** switch (kept in the settings, logged). Overlaps are merged
and clipped to the month.

The page shows this month and last month. **Earlier months** (`GET /api/sla/history`, `SlaStore.history`: one read
of each log for the range) lists the 24 months before that per platform with a state (`monthState`: `open`,
`draft`, `submitted`, `not_applicable`, `under`, `none`); **Open** adds that month to the page
(`GET /api/sla?month=YYYY-MM`, `monthsToShow`). `kaseya_incident` keeps every incident read; the status page's
recent feed holds Kaseya's 50 latest, so incidents older than that at the first read are not there. Rows with
counted downtime that aren't submitted or already not applicable can be flagged Not applicable from the list, one at
a time or ticked together (the page posts `/api/sla/not-applicable` once per row and reports any that fail); a
not-applicable row has **Undo**.

**Not applicable** (`POST /api/sla/not-applicable` {month, platform, reason}, `.../undo`) is a dismissed `sla_claim`
with the reason in `note`; the 1st-of-month draft skips it, Build claim draft or Undo (deletes the month's dismissed
rows) reverses it. Logged as `sla.not_applicable` / `sla.not_applicable_cleared`. The **Show** filters (submitted /
not applicable / quiet) are kept in the browser (`localStorage` `psarelay.sla.filter`).

Claim text: a "transfer to Billing, do not close" banner and three numbered steps for the support engineer first
(Kaseya's portal sends every ticket to product support, which has closed credit tickets after saying it would
transfer them): no troubleshooting; transfer to Billing and copy the Account Manager; keep it open until Billing
confirms, or reply with the Billing ticket / contact. Then
`accountName`, `accountId`, `accountManager` and a summary, then the platform's line from `platformImpact`
("Platform: text", `impactFor`), then the periods. Subject `[Billing — please transfer, do not close] SLA credit request — …`.
A claim emailed to Kaseya Billing's email-to-case address (`KASEYA_BILLING_EMAIL`, `billing.support@kaseya.com`,
delivery `email`) skips the routing steps: subject `[Billing] …`, "keep this case open until the credit is confirmed".
The two openings are `DIRECT_HEADER` and `portalHeader()` in `src/sla/claim.ts`.

**No case number back from an emailed claim.** A submitted claim with no case number and no outcome is waiting
(`caseWait`: since `submittedOn`, else `sentAt`); after `NO_CASE_WAIT_DAYS` (3) it is overdue: Kaseya most likely
made no ticket from the email. `buildClaim` puts `caseWait` on each submission and `GET /api/sla` on each sent claim.
The page shows "Sent … — no case number yet", then a box with **Open in portal** (`GET /api/sla/claims/{id}/portal`:
`portalVersion` swaps the direct subject prefix and opening for the portal's transfer steps; a text already in portal
form, or edited past recognition, is kept) and **Add case number** (the existing submission edit). `noCaseTick` (with
the 1st-of-month ticks, every 10 min) sends **`sla.claim_no_case`** (warning) once per overdue claim; the alerted
ids are kept in `admin_setting` 'sla.config' → `noCaseAlerted` (so a restart doesn't resend), and a claim that gets a
case number or an outcome drops off. Recording the portal's case number on the same claim keeps its periods claimed
once: there is no second claim for the same downtime.

Support cases (Kaseya Billing asks for the case opened during the outage): `settings.supportCases` maps a period key
to the case text (`POST /api/sla/support-case` {key, ref}; empty ref removes; audit `sla.support_case`). `buildClaim`
puts each on its period (`supportCase`), a "Support cases:" summary line, and — for status-page periods without one —
a note that Kaseya acknowledged the outage itself. `evidenceText` is the reply to Billing's follow-up: every counted
period of the month, submitted ones included, with its case (or "posted by Kaseya") and evidence. `sla.incident` and
`sla.check_down` alerts carry `SUPPORT_CASE_STEP` in the detail and a `to do` field.

On the 1st at 06:00 UTC, when **Draft last month's claims** is on, each watched platform whose counted downtime
reaches the threshold gets a draft (`sla_claim`, one per month and platform) and the **SLA credit claim ready**
notification fires. **Claim settings → Submit claims by** picks how it reaches Kaseya: **Kaseya's portal** (default —
**Copy** / **Copy text**, an **Open Kaseya portal** button when the portal address is set, then **Mark as submitted**
with the portal's case number, `sla_claim.sent_ref`) or **email from Microsoft 365** (**Send by email** from a mailbox
set up under *Send by email (Microsoft 365)*: Entra app with the Mail.Send application permission + an application
access policy limiting it to that mailbox; secret encrypted with `MCP_SECRET_KEY`; **Send test** mails the mailbox
itself; a `sending` state blocks a double send, a failure goes back to draft). A submitted claim is never rebuilt.

**Recording a submission** (migration 0030). **Mark as submitted** — on a platform's month or on its draft — takes
the vendor's **case number** (required for the portal, optional for email), the **submitted on** date (default
today) and a **note**; with no draft yet, one is built first from the periods not yet claimed. The claim keeps the
periods it covered (`sla_claim.period_keys`): the platform then shows *Submitted — case #…, date*, those periods read
*claimed* and are left out of any new claim. A period that arrives or is counted later for the same platform and
month is claimable on its own — a further claim (`sla_claim.part` 2, 3, …) covering only time not already claimed,
also made by the 1st-of-month run when a platform's claims are all submitted. **Edit** changes the case number,
date, note and the vendor's answer (waiting / **credited** with the amount / **denied**); **Undo** puts a claim
marked by mistake back to a draft (a claim emailed from PSArelay's mailbox can't be undone). Each action is in the
activity log (`sla.claim_submitted`, `sla.claim_marked_sent`, `sla.claim_submission_edited`,
`sla.claim_unsubmitted`). A claim marked sent before migration 0030 has no period list and covers the counted periods
that started before it was marked.

**Alerts** (Notifications): *Kaseya posted an incident on a platform you watch* (new incident on a ticked component,
or its impact rose) with *That Kaseya incident is resolved*; *An SLA API check is failing* (2 failed checks in a row)
with *That API check works again*. Each all-clear is paired with its own incident / check run (`pairKey`) and goes
where the alert went. Incidents already resolved when first read don't alert. **SLA review on the 1st**
(`sla.monthly_review`, 06:00 UTC, once a month — remembered in `admin_setting` 'sla.config' → `review`): per watched
platform last month's downtime, uptime and claim state, plus older drafts still to submit — sent even for a clean
month. The page's **Alerts and webhooks** panel ticks these events per notification channel (it edits the channels'
event lists, other events kept). JSON-webhook channels also get a `data` object with the details. **Build claim draft**
works for this or last month at any time. Every change is in the Activity log. `SLA_STATUS_PAGE_URL` overrides the
status page address (default `https://status.kaseya.com`).

The Autotask API check is free while PSArelay is busy: an Autotask answer (< 500) to any PSArelay call in the last
minute is the check. Otherwise it makes one `GET /ThresholdInformation` (≤ ~60/h), recorded as a usage reading.

**API usage log** (migration 0028 `api_usage_sample`, `src/sla/api-usage.ts`): Autotask's limit is 10,000 calls an
hour per database, shared by all integrations, and the API gives only the total. At most one row a minute from usage
reads PSArelay already makes: total, PSArelay's own calls, others = total − PSArelay (`psarelay_partial` for an hour
after a restart). Kept 400 days. Autotask claim periods PSArelay measured get the peak usage at the time ("not a rate
limit", left out at 90%+). **API usage — other integrations** panel: now / 30 days, burst hours (after-hours marked;
business hours = the bulk default, Mon–Fri 07–19 America/New_York), the spike alert level (`usageAlertPct`, default 60,
0 = off; `api.others_spike` after two readings at the level, `api.others_back` 10 points under, paired) and **Draft
notice** — copy-and-paste text asking an integration's vendor to spread its load. Whose calls they were is only in
Autotask's API Activity By Hour report.

**API users — still in use?** (Actors page, `GET /api/actors/api-users?days=90`, `src/reports/api-user-audit.ts`):
every API user (licenseType 7, not resource 4) with its last write in the mirror (Tickets, TicketNotes, TimeEntries,
Tasks, Projects, CompanyToDos, ServiceCalls, Companies creator / last-activity fields, plus `audit_event`), 30 / 90-day
counts and Active / Quiet / No writes seen / Deactivated. Postgres only. Reads are invisible to it.
Full setup: website guide *SLA credits*.

### Service changes (admins)

Kaseya's changes of service / contract (price, terms, limits, retention, features, products retired), logged and
followed up. Migration 0031: `service_change` (product, title, notice / effective date, summary, impact, source, link;
status open / acknowledged / objected / submitted with `case_ref` required for submitted; outcome kept / reversed /
credited with `credit_amount`; `acted_by` / `acted_at`, `created_by`, `updated_by`), `service_change_file` (screenshot
or PDF, ≤ 5 MB, ≤ 10 per change, type checked from the bytes, served inline only to admins with a sandbox CSP) and
`kaseya_release`. Routes: `/api/changes*` (`src/admin/server.ts`), logic in `src/service-changes/store.ts`.

- **Reminders** (`reminderTick`, every 10 minutes): an OPEN change with an effective date gets `service_change.due`
  at 7 days, 1 day and on the day (`reminders_sent`); reminders already passed when it is logged are skipped, and
  changing the effective date re-arms them. One notification per change per tick (the most urgent).
- **Release calendar** (`src/service-changes/release-calendar.ts`): every 6 hours PSArelay reads Kaseya's unified
  release calendar (`CHANGES_RELEASE_CALENDAR_URL`, default on help.one.kaseya.com) for the products ticked in
  `admin_setting` 'changes.config'. A product's first read is its baseline (no alert); later entries are `new`
  ("Possible changes", `service_change.release_notes`) until dismissed or logged as a change.
- Every write is in the Activity log (`changes.logged`, `.edited`, `.action`, `.removed`, `.file_added`,
  `.file_removed`, `.settings_changed`, `.release_dismissed`, `.releases_dismissed`).

Full setup: website guide *Service changes*.

### Deletes (admins)

Autotask logs who deleted tickets, and time entries / notes on tickets and tasks (DeletedTicketLogs,
DeletedTicketActivityLogs, DeletedTaskActivityLogs); service calls, To-Dos, tasks, projects and contacts vanish without
a record. The delete watch (`src/audit/delete-watch.ts`, run inside the shadow sync, skipped with it under high usage)
keeps both in `audit_event` (`action = 'delete'`), permanently:

- `source = 'delete_log'`: the three logs every 15 min from a checkpoint (`admin_setting` 'audit.deletes', 15-min
  overlap; the first read 30 days back, stored without alerts), with `resource_id` = who, plus the mirror's last copy
  of the time entry / note / ticket when it has one.
- `source = 'mirror_gone'`: every row `ShadowStore.markDeleted` marks (`onGone`), confirmed first by an `id in` query
  (rows still in Autotask are restored), for ServiceCalls, CompanyToDos, Tasks, Projects, Tickets, TimeEntries,
  TicketNotes and Contacts — with the last copy (`details.lastCopy`) and `details.lastSeenAt`; no actor.
- ServiceCalls / CompanyToDos with `startDateTime` in the last 30 days or later: id-only check every 15 min
  (`ShadowSync.reconcileWindow`, ≤ 20 calls each), not just nightly.

Notification `audit.deleted` per batch (critical at 10+). **Deletes** page (`GET /api/audit/deletes?days=30`, CSV
`/api/audit/deletes/export`): one row per record (log's who + mirror's copy merged), kind filter, deleted-by counts.
About 8 calls / 15 min. Full guide: website *Deletes*.

### Edits (admins)

TicketHistory is queryable only per ticket, and most other records keep no history at all. The edit watch
(`src/audit/edit-watch.ts`, every 15 min inside the shadow sync, skipped with it and at ≥ 65% usage) fills
`audit_event`:

- **Ticket field changes, with who** (`source = 'ticket_history'`): runs the activity feed's `ingestActivity` (all three
  feed sources). Every ticket whose `lastTrackedModificationDateTime` moved has its history read, 1 call per ticket,
  at most `maxCalls` per run (default 40 = ≤ 160 calls/h, 1.6% of the limit). Tickets past the cap wait for the next run
  (watermark held) and show as "waiting" on the page; raise the cap if that stays high.
- **Mirror diffs** (`source = 'row_diff'`, 0 calls): ServiceCalls, CompanyToDos, and now TimeEntries (who =
  `lastModifiedUserID`; `details.ownerResourceID` = whose entry), TicketNotes and Tasks (no editor recorded). Each diff
  carries its parent ticket / task.

Alerts: notification `audit.edited`, one per run, for the edits ticked under *Alerts and cost*: ticket fields named
in the settings (default Company, Contract), a time entry changed by someone other than its owner, an edited note, optionally the calendar. System / workflow changes (resource 4) never
alert. Settings in `admin_setting` 'audit.edits', run state + alert mark in 'audit.edits.state' (the first run sets
the mark without alerting). Page `GET /api/audit/edits?days=7` (latest 5,000), CSV `/api/audit/edits/export`,
settings `PUT /api/audit/edits/config`. Full guide: website *Edits*.

Field names: TicketHistory writes the UI's labels, some of them old (the company is **Account**), and writes blanks
as `[none selected]` or `[Blank]`. `TICKET_HISTORY_FIELDS` (src/utils/ticket-audit.ts) maps each label to the Tickets
API field and the name shown (Account → companyID "Company", Location → companyLocationID, Primary Resource →
assignedResourceID, Work Type → billingCodeID …). The ledger keeps the label as written, so event keys don't change.
Page rows carry `field` (shown), `apiField` and `historyField`; an alert field matches any of the three, whole name
only. Labels marked *seen* were read from live history rows; unknown labels (UDFs) keep their own name.

### Staff activity (admins)

Autotask's API has no staff login history, and work in Autotask's web pages never reaches the API. The **Staff
activity** page (`GET /api/staff?days=30`, CSV `GET /api/staff/export`, `src/staff/`) shows, per person and business
day (Mon–Fri, bulk default time zone): actions from the mirror (TimeEntries `resourceID`, TicketNotes / Tickets
`creatorResourceID`, Tasks `completedByResourceID`, non-system `audit_event` rows) with first / last time, and — when
set up — Microsoft Entra sign-ins to the Autotask app (migration 0029 `staff_signin`; Graph `auditLogs/signIns`
filtered by `startswith(appDisplayName, <app name>)`, every 15 min with a 15-min overlap, the first read 30 days back;
app-only token, AuditLog.Read.All + Directory.Read.All, Entra ID P1; secret encrypted with `MCP_SECRET_KEY`; kept 400
days). **Sources → Use**: activity / Microsoft sign-ins / both (`admin_setting` 'staff.config'). People: active
resources, not licenseType 7, not resource 4, not non-human in the actor registry; sign-ins match by email / email2 /
email3 / userName. Idle = a business day with no action (and no sign-in when used). Holidays and leave are unknown;
Entra logs no sign-outs. Viewing and exporting are in the Activity log (`staff.view`, `staff.export`).
Full guide: website *Staff activity*.

### Notifications (Discord, Teams, Slack, any webhook)

The **Notifications** page posts an alert to a chat channel when something
trips. Each channel picks its own events:

| Event | Severity |
|---|---|
| Autotask login **held** (needs *Retry now*) | critical |
| Autotask login paused after a failed login; working again | warning / info |
| Backpressure **stop** (Autotask down / 5xx, usage ≥ 90%, a 429, the login); back to ok | warning / info |
| Autotask 429 (threshold exceeded) | warning |
| Mirror sync error on an entity; mirror consistency check needs attention | warning |
| A write **failed after writing** (half-applied: n8n / Hermes change) | critical |
| A burst of tool errors (5+ in 5 minutes) | warning |
| Monthly SLA credit claims to Kaseya are drafted, ready to submit | info |
| SLA review on the 1st: last month per watched platform, and claims still to submit | info |
| Kaseya posted an incident on a platform you watch (SLA credits) | warning |
| That Kaseya incident is resolved (always sent where the incident went) | info |
| An SLA API check is failing (a Kaseya platform API is down) | warning |
| That API check works again (always sent where its failure went) | info |
| Booking app: Autotask’s Outlook sync stalled, or isn’t reaching someone | warning |
| Booking app: the Outlook sync works again (always sent where the stall alert went) | info |

**Alerts from our other integrations.** Some problems only another integration can see. The booking app checks
every 20 minutes that Autotask's Exchange sync is still copying service calls into people's Outlook; Autotask's
API has no sync status. It reports a stall, a person the sync no longer reaches, and the all-clear with its
integration key: `POST /api/v1/alerts` (`src/services/integration-alerts.ts`). Tick **May post alerts** on that key
(Integrations), then the two *Booking app* events on the channels that should hear it. Only fixed events are
accepted (`outlook_sync.stalled` / `.partial` / `.ok`), and the post shows the key's name as *From*. The MCP tool
`autotask_integration_alert` does the same for an MCP service token; a person's sign-in (ChatGPT, Claude, Copilot)
is refused, so a chat can't post to the channels.

**How often you hear about it**
- The server checks every 20 seconds.
- A condition that continues is reported **once**, and its recovery once.
- **Every alarm gets its all-clear.** "Back to ok" and "login working again" go to every channel that was sent the
  STOP / pause / hold, even if that channel didn't tick the all-clear, and past the 15-minute limit. A channel that
  never heard the alarm gets no stray all-clear.
- When Autotask itself was down, the STOP names the failing modules (Tickets, Companies, …), the error count and
  the last error (e.g. `HTTP 503`, `fetch failed`). "Back" waits until a call actually gets through, then says how
  long calls were stopped. If nothing tests Autotask within 5 minutes of the pause ending, it says "pause over (not
  yet tested)" instead.
- The same event goes to a channel at most once every 15 minutes.
- Delivery never slows down or fails the MCP itself. A failed send shows under
  the channel ("last failure …").

**Add a Discord channel**
1. In Discord, open the server → **Server Settings → Integrations → Webhooks →
   New Webhook**.
2. Pick the channel, name it (e.g. *PSArelay*), then **Copy Webhook URL**.
3. In the console, go to **Notifications → Add a channel**:
   - **Type:** Discord;
   - **Webhook URL:** paste it;
   - tick the events, then **Add channel**.
4. Press **Send test**. A test message should appear in the channel.

**Add a Microsoft Teams channel** (Teams Workflows; the old "Incoming Webhook"
connectors are being retired)
1. In the Teams channel, open **••• → Workflows**.
2. Choose **"Post to a channel when a webhook request is received"**.
3. Name the workflow, confirm the team and channel, then **Add workflow**.
4. Copy the URL it shows. It contains `logic.azure.com` or `powerplatform.com`.
5. In the console, add a channel with **Type:** Microsoft Teams and paste the
   URL. Then press **Send test**.
   - The message arrives as an Adaptive Card, posted by the Workflows app.

**Slack:** create an app at api.slack.com/apps, turn on **Incoming Webhooks**,
then **Add New Webhook to Workspace**. The URL looks like
`https://hooks.slack.com/services/…`.

**Other (JSON webhook):** use this for anything that takes an https POST, such
as an n8n Webhook node, PagerDuty or Opsgenie.
- The body is `{ event, severity, title, detail, fields, at, server }`.
- With a **signing secret** (16+ characters), each request carries
  `X-PSArelay-Signature: sha256=<HMAC-SHA256 of the body>` (the same value is also sent as the deprecated `X-Atmcp-Signature` until the next major release), so the receiver can
  verify it.

**Security**
- The webhook URL is stored on the server (Postgres). It is never shown again
  in full, not in the export, and not in the activity log.
- To replace a URL, use **Change URL**.
- Only https and public hosts are accepted. Each type checks its service's
  host (`discord.com`, `hooks.slack.com`, the Teams Workflows hosts).
- Read-only users can see the channels, but can't add, change or test them.
- The server name in each message comes from `MCP_NOTIFY_SERVER_NAME`
  (default *PSArelay*). Set it to tell prod from dev.

### Mirror check

The Dashboard's **Mirror check** panel shows whether the Postgres shadow matches Autotask. Every night, random rows of every mirrored entity are re-read from Autotask and compared field by field, and the row counts are compared too. The panel shows *Matches Autotask* or *Needs attention*, with the entities, counts and example ids involved. Rows that were simply edited since the last sync are not counted as problems. Real differences are fixed from Autotask automatically. Administrators can press **Check now**; a run costs about 2 Autotask calls per entity.

### Usage (admins)

The **Usage** page shows which applications use PSArelay, and who is behind them, over the last 24 hours, 7, 30 or 90
days. **Calls** (below) is for diagnosing the last hour; this is the history.

**Applications.** AI clients, automations and integration API keys in one list, with their calls, the changes they made
in Autotask, failures, Autotask API calls and the share answered locally. Under each name is how PSArelay knows it, best
evidence first:

1. the app says so on every call (`source`);
2. you named its client name (Settings → Caller names, e.g. `Go-http-client=ChatGPT`);
3. its access token: a service token's name, or Microsoft 365 single sign-on;
4. the name it gave when it connected (MCP `clientInfo`), or a user agent PSArelay recognises;
5. the app a person signed in from (Connect);
6. you named its address. That never hides an app identified in one of the ways above;
7. nothing: *Unnamed Node.js app at 192.0.2.10*. **Name it** names that address, past calls included. Several unnamed
   apps at one address can't be told apart, so give each its own access token.

**Failed** counts requests that went wrong or were not allowed. For integration keys, requests told to come back later
(an hourly limit, or Autotask was busy) are shown apart as *told to wait*: many of those mean the app asks for more than
its limit allows. **Details** lists each reason and the datasets it concerns. *Older* means refused before PSArelay
recorded reasons (`api_key_refusal`, migration 0035).

**People.** Each name says how sure it is: **Signed in** (or a token issued to them), **Named by a trusted app** (a
delegate token), or **Not verified** (the app gave the name and PSArelay could not check it). The same person is one row,
whether they signed in or were named by email.

**Possibly …** is a lead, never a fact, and is shown only for calls that named nobody: someone signed in from the same
address, or who created the app's token or key. Addresses shared by many people are left out (cloud AI services, Docker's
own networks, an address with more than three people). For names instead of leads, have people sign in from their AI
client (Connect), and turn on **Require an access token**.

What was asked and answered is never recorded: only the tool name and counts, per hour (`mcp_usage_hour`, migration
0034, kept 90 days), with the address and client name. Only administrators see the page, because it names people.
Recording starts with the release that adds it; integration keys have counts from before. **Export CSV** gives one row
per application and person.

### Calls (diagnostics)

The **Calls** page shows whether the MCP is working and who is using it.
It refreshes every 10 seconds.

**Who is calling (last hour).** One row per caller, with how many tool calls it
made, how many failed, and how many Autotask calls they cost. A caller is the
`source` the client declares (`n8n`, `chatgpt`, `cron`), plus the IP address
and client name the request actually came from.
Background work, such as the shadow sync and the console's own usage check, is
listed separately.

**Tool calls.** Each tool call with its result and how long it took. Click a row
to see every Autotask request that call made, with each request's status code
and duration. Each row also shows how many requests were answered from the read
cache or the Postgres shadow instead of going to Autotask.

The **Dashboard** shows the two numbers below for the last 24 hours, for this
MCP's own traffic only:
- **Reads Autotask answered live**, with the busiest entities;
- **Tool gaps**: `raw_request` calls no tool covers.

Their buttons open the matching tab here.

**Reads by entity (what to cache next).** For each Autotask entity (Invoices,
Tickets, BillingItems…), where its reads were answered over the last 1, 6 or 24
hours, or 7 days:

- **Autotask reads:** sent to Autotask.
- **From cache:** answered by the short-lived read cache.
- **From shadow:** answered by the Postgres mirror.

Each row also shows how the entity is kept locally today: whether it is mirrored
and serving reads, and the read cache's time-to-live for it. It names the tools
or jobs that caused its Autotask reads.

An entity is marked **Candidate to mirror** when it meets all three:
- 50 or more Autotask reads per 24 hours;
- under 50% answered locally;
- not mirrored yet.

Those are the ones worth adding to the shadow next. The table can also be
downloaded as a CSV and is part of the diagnostics bundle.

**Tool gaps (what to build next).** Shows where work goes around the MCP's tools.

- **raw_request use.** `autotask_raw_request` is the escape hatch for sending
  any request straight to Autotask. Each kind of request is listed (for example
  `POST /Tickets/query`, `PATCH /TicketNotes`) with how often it was used, how
  often it failed, and who used it. Each row is marked one of two ways:
  - **Covered by** an existing tool (matched by name): switch that caller to the
    tool so it gets the cache, the shadow and the safety checks.
  - **No tool covers this**: a tool to build.
- **Fallbacks.** A tool failed, and the same caller used `raw_request` within
  10 minutes. That points to the tool missing something; the tool's error is
  shown.
- **Other integrations** (a footnote, not part of this MCP). Autotask's usage
  counter covers the whole database, so the tenant total minus this MCP's own
  calls estimates the calls made by other integrations with their own API
  users (Pax8, Datto RMM, IT Glue…). The MCP can't see those calls, so it can't
  say whose they are; Autotask's API usage report lists calls per integration.

Reads by entity and Tool gaps are kept for **7 days, across restarts and
deploys** (hourly counts in Postgres, migration 0013; in memory only without
Postgres). Both are also available as a CSV and in the diagnostics bundle.

**Autotask API calls.** Every request sent to Autotask, with its status code and
the tool call or job that caused it.

What the log reads like:

- **401 errors** usually mean the API credentials are wrong. Each 401 shows up
  as two requests, because the MCP retries once after looking up the tenant's
  Autotask address again.
- **429 errors** mean Autotask is throttling the tenant.
- **"No answer"** is a network error or a timeout.

What the log keeps:

- It is held in memory: the last 500 tool calls and 2,000 Autotask calls since
  the server started. A restart clears it.
- Tool arguments and response bodies are **never** recorded. It keeps the tool
  name, caller, result, timings, and a shortened error message.

### Autotask login protection

Autotask **locks an API user** after repeated failed logins. Every client of this
MCP (n8n, cron, ChatGPT) shares that one user, so a lock stops all of them.

When Autotask rejects a request with HTTP 401, the MCP does the following:

1. **It stops everything else at once.** While the MCP checks this one 401,
   every other Autotask request is held back. Requests that were already in
   flight and also come back 401 don't trigger checks of their own.
2. **It looks up the Autotask address again.** This lookup needs no login. If
   the tenant moved to another data centre, the request is retried once at the
   new address; otherwise it is **not** retried.
3. **It checks it's really the login.** The MCP makes one request that every API
   user is allowed to make (Autotask's usage counter). If that works, the 401
   was about one entity only, and nothing is paused.
4. **It pauses.** Every call for that API user fails at once inside the MCP and
   never reaches Autotask.
5. **It tests again, twice at most.** After 5 minutes, then 10, the MCP sends
   **one** test call, and every other call waits for its answer.
   - If a test works, normal service resumes.
   - If both fail, Autotask calls are **HELD**. The MCP sends **no more logins
     on its own**, however long it takes, until an administrator presses
     **Retry now**.

   A lockout costs at most about 4 failed logins, plus any requests that were
   already in flight at the first 401.
6. **It survives restarts.** The pause is saved in Postgres (migration
   `0006`), so a restart or deploy during a lockout doesn't start sending
   logins again. A saved pause is tied to the credentials: **changing the
   secret in the env file clears it automatically.**
7. **It shows up in the console.**
   - The Dashboard shows a red banner: *paused until …*, or *HELD*. It includes
     the error and a **Retry now** button (administrators).
   - `/health` gains an `autotaskAuth` block.

**After a lock:**

1. Unlock the API user in Autotask. If the secret changed, update the env file
   and recreate the MCP; the pause then clears by itself.
2. Press **Retry now**.
3. Watch the **Calls** page: new Autotask calls should show **200**.

**Settings:**
- `AUTOTASK_AUTH_PAUSE_SECONDS` (default `300`) sets the first pause. `0`
  turns the protection off; that is not recommended.
- `AUTOTASK_AUTH_MAX_PROBES` (default `2`) sets how many test calls are made
  before holding.

### Export (testing and issue tracking)

The **Calls** page has download links:

| Download | Contents |
|---|---|
| **Diagnostics bundle (JSON)** | One file for a support ticket or a bug report: <br>- dashboard status and settings <br>- callers for the last 24 hours <br>- every logged tool call and Autotask call <br>- the server log <br>- for administrators, the console activity log |
| **Tool calls / Autotask calls / Server log (CSV)** | For a spreadsheet |

**Server log tab:** the warnings and errors the server logged since it started
(the last 500). This is the same text `docker compose logs` shows, without
SSH. Fields whose names look like credentials are replaced with
`[redacted]`.

**What exports never contain:** credentials, tool arguments, or response
bodies. Every export is recorded in the activity log.

### Locked out?

On the host:

```bash
docker compose exec psarelay node dist/admin/cli.js reset-password admin
```

This prints a new temporary password and signs that user out everywhere. Other
commands:

| Command | What it does |
|---|---|
| `init [username]` | Create the first administrator |
| `create-user <username> [admin\|viewer]` | Add a user |
| `enable <username>` | Re-enable a disabled user |
| `list-users` | List the users |

## Security

**Passwords**
- Stored as scrypt hashes.
- Generated passwords are about 117 bits and never logged.
- Chosen passwords need at least 12 characters and may not contain the username.

**Sessions**
- The session is a random token in an `HttpOnly`, `SameSite=Strict` cookie, which
  is `Secure` and `__Host-` behind HTTPS.
- Only a SHA-256 of the token is stored.
- Sessions expire after 12 h idle or 7 days.
- Changing a password signs out the user's other sessions. Disabling a user signs
  them out everywhere.

**The MCP endpoint**
- **Access tokens** (Access page): random 256-bit, shown once, stored as SHA-256, revocable, optional expiry; a bad
  token is always refused. Required from the internet by default (**Require sign-in from the internet**), and on every
  call once **Require an access token** is on.
- **Identity comes from the token, not the client** — see Access above.
- **CORS** only for the web origins in `MCP_CORS_ORIGINS` (default: claude.ai, chatgpt.com, chat.openai.com), never `*`.
- **`/health` from outside** (through a tunnel or proxy) answers only status and version; usage, backpressure and
  login state are for the host's own services (n8n on the compose network).

**Requests**
- **Cross-site requests are refused.** Every change needs the `X-PSArelay` header,
  which a foreign page can't send, and a same-host `Origin`.
- **Sign-ins are throttled:** 6 failures per username, or 20 per IP, in 15 minutes.
- **Strict Content-Security-Policy:** no inline script, nothing loaded from other
  sites, and the page can't be framed.

**Admin accounts**
- The last active administrator can't be demoted, disabled or deleted.

## Environment

| Var | Default | Purpose |
|---|---|---|
| `MCP_ADMIN_ENABLED` | `false` | Start the console (HTTP transport + Postgres layer required) |
| `MCP_ADMIN_PORT` | `8090` | Console port inside the container |
| `MCP_ADMIN_HOST` | `0.0.0.0` | Bind address |
| `MCP_ADMIN_COOKIE_SECURE` | `auto` | `auto` = Secure cookie when the proxy says HTTPS (`X-Forwarded-Proto`); `true` / `false` to force |
| `AUTOTASK_AUTH_PAUSE_SECONDS` | `300` | First pause after Autotask rejects the API credentials (doubles per repeat, max 60 min); `0` disables. See "Autotask login protection" |
| `MCP_ADMIN_TRUST_PROXY` | `true` | Use `CF-Connecting-IP` / `X-Forwarded-For` for the client IP (throttling, activity log). Set `false` if the port is reachable without a proxy |
| `MCP_NOTIFY_SERVER_NAME` | `PSArelay` | Server name shown in notifications (tell prod from dev) |
| `PSARELAY_LICENSE` | — | Hosted only: the signed licence from the control plane. Unset = self-hosted, everything unlocked |
| `PSARELAY_LICENSE_FILE` | — | Hosted only: a file holding the licence instead (wins over `PSARELAY_LICENSE`). Re-read every minute, so the control plane can renew, upgrade or end a trial without a restart. A missing, unreadable or empty file gives core only, never self-hosted |
| `MCP_SECRET_KEY` | — (added by `update-psarelay`) | 32 random bytes (base64 or hex) that encrypt secrets saved in the console. Keep it: without it, saved credentials must be re-entered |
| `MCP_REQUIRE_TOKEN_OUTSIDE` | `true` | Start value of **Settings → Security → Require sign-in from the internet** (the console setting wins once saved; needs Postgres) |
| `MCP_REQUIRE_TOKEN` | `false` | Start value of **Settings → Security → Require an access token on /mcp** (the console setting wins once saved) |
| `MCP_TRUST_UNVERIFIED_IDENTITY` | `false` | Start value of **Trust identities a client declares without a token** — keep off |
| `MCP_AI_CLIENTS` | all | Start value of **AI clients allowed to connect**: comma list of `chatgpt`, `claude`, `copilot`, `grok`, `desktop`, `other` |
| `MCP_CORS_ORIGINS` | claude.ai, chatgpt.com, chat.openai.com | Web origins that may call `/mcp` from a browser (comma-separated); `none` = no browser access. Never `*` |
| `PSARELAY_LICENSE_PUBLIC_KEY` | — | Hosted only: the control plane's Ed25519 public key (PEM; `\n` escapes allowed) |
