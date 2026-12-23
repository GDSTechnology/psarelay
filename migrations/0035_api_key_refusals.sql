-- Why the integration API refused a request, per key, hour, reason and entity (console: Usage -> Details).
-- api_key_usage.refused keeps the total; this says how many were "wait" answers (a cap, Autotask busy) and how many
-- really failed. Kept 90 days. No filters, values or messages.
CREATE TABLE IF NOT EXISTS api_key_refusal (
  key_id  bigint      NOT NULL REFERENCES api_key(id) ON DELETE CASCADE,
  hour    timestamptz NOT NULL,
  reason  text        NOT NULL,             -- src/integrations/api-keys.ts: Refusal
  entity  text        NOT NULL DEFAULT '',
  count   integer     NOT NULL DEFAULT 0,
  PRIMARY KEY (key_id, hour, reason, entity)
);
