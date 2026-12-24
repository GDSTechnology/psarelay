-- Requests that went straight to Autotask, with the reason and the caller, per hour (console -> Requests).
-- route 'raw'  = autotask_raw_request (counted per call); 'tool' = a normal read the mirror could not answer (counted
-- per Autotask call). Reasons: src/services/direct-calls.ts. Field NAMES only: never a filter value, a body value or
-- an answer. `last_error` is Autotask's message, cut short. Kept 90 days.

CREATE TABLE IF NOT EXISTS direct_call_hour (
  hour        timestamptz NOT NULL,
  route       text        NOT NULL,             -- raw | tool
  target      text        NOT NULL,             -- request shape, ids generalised: POST /Tickets/query
  reason      text        NOT NULL,
  fields      text        NOT NULL DEFAULT '',  -- field names used, sorted, comma separated
  tool        text        NOT NULL DEFAULT '',  -- '' = an integration key
  app         text        NOT NULL DEFAULT '',
  person      text        NOT NULL DEFAULT '',  -- as mcp_usage_hour.person
  after_tool  text        NOT NULL DEFAULT '',  -- raw: the tool that had just failed for this caller
  calls       integer     NOT NULL DEFAULT 0,
  errors      integer     NOT NULL DEFAULT 0,
  last_at     timestamptz NOT NULL,
  last_error  text        NOT NULL DEFAULT '',
  PRIMARY KEY (hour, route, target, reason, fields, tool, app, person, after_tool)
);
