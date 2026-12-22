-- 0034_usage_by_app — who uses PSArelay: tool calls per hour, application, person, address and tool.
--
-- The Calls page keeps the last 500 calls in memory, so it could not say who used PSArelay last week, and an app that
-- doesn't declare itself showed as "unknown". One row per hour and combination; counts are added every minute.
-- `app_how` / `person_how` say how sure PSArelay is (services/usage.ts). Arguments and answers are never stored.
-- Kept 90 days. Integration keys (/api/v1) are not here: api_key_usage already counts them per hour.

CREATE TABLE IF NOT EXISTS mcp_usage_hour (
  hour        timestamptz NOT NULL,
  app         text        NOT NULL,
  app_how     text        NOT NULL,             -- declared | rule | token | client | guess
  person      text        NOT NULL DEFAULT '',  -- r:<Autotask resource id> | e:<email> | t:<Teams object id> | '' (none given)
  person_how  text        NOT NULL DEFAULT '',  -- verified (signed in) | vouched (a trusted token named them) | said (the app said so)
  address     text        NOT NULL DEFAULT '',
  client      text        NOT NULL DEFAULT '',  -- user agent
  tool        text        NOT NULL,
  calls       integer     NOT NULL DEFAULT 0,
  errors      integer     NOT NULL DEFAULT 0,
  changes     integer     NOT NULL DEFAULT 0,   -- writes Autotask accepted
  live        integer     NOT NULL DEFAULT 0,   -- Autotask API calls
  local       integer     NOT NULL DEFAULT 0,   -- reads answered from the mirror or the cache
  last_at     timestamptz NOT NULL,
  PRIMARY KEY (hour, app, app_how, person, person_how, address, client, tool)
);
