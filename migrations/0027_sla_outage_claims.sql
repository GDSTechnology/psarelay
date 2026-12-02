-- 0027_sla_outage_claims — Kaseya platform downtime log + monthly SLA credit claims.
--
-- autotask_outage: one row per time the tenant-wide outage breaker opened (5+ network errors / 5xx answers in a
-- minute across 3+ modules). started_at = when PSArelay detected it; ended_at = when a call got through again
-- (confirmed_back) or, after a restart cut the watch short, the last time it was still seen (ended_reason 'restart').
-- http_statuses holds the 5xx codes Autotask answered with; network_errors counts failures with no HTTP answer
-- (those could also be this server's own connection, so a claim lists them apart).
--
-- api_check_outage: PSArelay's own steady API checks (signed-in Autotask call every minute; unauthenticated GET of
-- other platforms' API addresses, where any answer below 500 means up). One row per run of failed checks, from the
-- first failure to the first success (ended_reason 'back'), or to the last failure seen before a restart ('restart').
--
-- kaseya_incident: incidents from Kaseya's public status page (status.kaseya.com), which covers every Kaseya
-- platform. Global facts (no tenant): each tenant's ticked platforms / components pick theirs by the affected
-- components. open = listed as unresolved at the last poll; last_seen_open_at = the last poll that listed it so
-- (the end used when an incident drops off the feed without a published resolution).
--
-- sla_claim: one draft per tenant, month and platform, built on the 1st (or from the console) when the month's
-- counted downtime on that platform reaches the threshold. An admin reviews it and submits it: copied into Kaseya's
-- portal and marked sent (with the case number), or emailed from the configured Microsoft 365 mailbox. Sent claims are never rebuilt.

CREATE TABLE IF NOT EXISTS autotask_outage (
  id              bigserial   PRIMARY KEY,
  tenant          text        NOT NULL,
  started_at      timestamptz NOT NULL,
  last_seen_at    timestamptz NOT NULL,
  ended_at        timestamptz,
  confirmed_back  boolean     NOT NULL DEFAULT false,
  ended_reason    text,                                   -- 'back' | 'restart'
  failures        integer     NOT NULL DEFAULT 0,         -- most failures counted in one minute
  endpoints       text[]      NOT NULL DEFAULT '{}',
  http_statuses   integer[]   NOT NULL DEFAULT '{}',
  network_errors  integer     NOT NULL DEFAULT 0,
  last_error      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant, started_at)
);
CREATE INDEX IF NOT EXISTS autotask_outage_started ON autotask_outage (tenant, started_at);
CREATE INDEX IF NOT EXISTS autotask_outage_open ON autotask_outage (tenant) WHERE ended_at IS NULL;

CREATE TABLE IF NOT EXISTS api_check_outage (
  id              bigserial   PRIMARY KEY,
  tenant          text        NOT NULL,
  check_id        text        NOT NULL,                 -- 'autotask' or the console check's id
  platform        text        NOT NULL,                 -- the claim it belongs to, e.g. 'Autotask PSA', 'IT Glue'
  check_name      text        NOT NULL,
  started_at      timestamptz NOT NULL,                 -- the first failed check
  last_seen_at    timestamptz NOT NULL,                 -- the latest failed check
  ended_at        timestamptz,
  ended_reason    text,                                 -- 'back' | 'restart' | 'removed'
  failures        integer     NOT NULL DEFAULT 0,
  http_statuses   integer[]   NOT NULL DEFAULT '{}',
  network_errors  integer     NOT NULL DEFAULT 0,       -- failed checks with no HTTP answer
  last_error      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant, check_id, started_at)
);
CREATE INDEX IF NOT EXISTS api_check_outage_started ON api_check_outage (tenant, started_at);

CREATE TABLE IF NOT EXISTS kaseya_incident (
  id                 text        PRIMARY KEY,             -- the status page's incident id
  name               text        NOT NULL,
  impact             text        NOT NULL,                -- none | minor | major | critical
  status             text        NOT NULL,                -- investigating | identified | monitoring | resolved | postmortem
  started_at         timestamptz NOT NULL,
  resolved_at        timestamptz,
  shortlink          text,
  components         jsonb       NOT NULL DEFAULT '[]',   -- [{id, name, groupId}]
  open               boolean     NOT NULL DEFAULT false,
  last_seen_open_at  timestamptz,
  first_seen_at      timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS kaseya_incident_started ON kaseya_incident (started_at);

CREATE TABLE IF NOT EXISTS sla_claim (
  id                bigserial   PRIMARY KEY,
  tenant            text        NOT NULL,
  month             date        NOT NULL,                 -- first day of the month claimed for
  platform          text        NOT NULL,                 -- e.g. 'Autotask PSA', 'Datto RMM', 'IT Glue'
  status            text        NOT NULL DEFAULT 'draft', -- draft | sending | sent | dismissed
  downtime_seconds  integer     NOT NULL,
  incidents         integer     NOT NULL,
  uptime_pct        numeric(8,4) NOT NULL,
  to_addresses      text[]      NOT NULL DEFAULT '{}',
  cc_addresses      text[]      NOT NULL DEFAULT '{}',
  subject           text        NOT NULL,
  body_text         text        NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  sent_at           timestamptz,                          -- when an admin marked it sent
  sent_by           text,
  sent_from         text,                                 -- the Microsoft 365 mailbox, when emailed from PSArelay
  sent_ref          text,                                 -- the portal's case / ticket number, when submitted there
  dismissed_by      text,
  UNIQUE (tenant, month, platform)
);
