-- 0028_api_usage_log — the Autotask database's API usage over time, split into PSArelay's own calls and everyone
-- else's. Autotask's limit (10,000 requests an hour) is per DATABASE, shared by every integration; its API only gives
-- the total (ThresholdInformation, a rolling count over the window). PSArelay counts its own calls, so
-- others = total − PSArelay. At most one row a minute, from usage reads PSArelay already makes (the SLA Autotask
-- check makes one only when nothing else read Autotask in the last minute). Evidence for SLA claims ("it wasn't
-- throttling") and for asking an integration vendor to spread their load. Kept 400 days.

CREATE TABLE IF NOT EXISTS api_usage_sample (
  tenant           text        NOT NULL,
  at               timestamptz NOT NULL,
  tenant_used      integer     NOT NULL,
  request_limit    integer,
  window_minutes   integer,
  psarelay         integer     NOT NULL,
  others           integer     NOT NULL,
  -- PSArelay restarted less than one window before: its own count is incomplete, so `others` reads high.
  psarelay_partial boolean     NOT NULL DEFAULT false,
  PRIMARY KEY (tenant, at)
);
