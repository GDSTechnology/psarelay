-- 0031_service_changes — Kaseya's changes of service / contract, logged and followed up (console → Service changes).
--
-- service_change: one row per change a vendor makes to a product we pay for — price, terms, limits, retention,
-- features, products retired. Logged by hand (an in-app banner, an email, a Teams message) or from a release-notes
-- entry. effective_date drives the reminders (reminders_sent: which of '7d' / '1d' / 'due' went out). status: what we
-- did — 'open' (logged, nothing yet), 'acknowledged' (noted, no objection), 'objected' (pushed back), 'submitted'
-- (raised with the vendor: case_ref = their case number, required). outcome, once the vendor answers: NULL (waiting),
-- 'kept' (the change stands), 'reversed' (withdrawn or an exception for us), 'credited' (with credit_amount).
--
-- service_change_file: a screenshot (or PDF) of the notice, at most 5 MB, served back only to signed-in admins.
--
-- kaseya_release: entries seen on Kaseya's unified release calendar for the products an admin ticked. state:
-- 'baseline' (already listed when the product was first watched — no alert), 'new' (a possible change to review),
-- 'dismissed', 'logged' (turned into a service_change: change_id).

CREATE TABLE IF NOT EXISTS service_change (
  id              bigserial   PRIMARY KEY,
  tenant          text        NOT NULL,
  product         text        NOT NULL,
  title           text        NOT NULL,
  notice_date     date        NOT NULL,
  effective_date  date,
  summary         text        NOT NULL DEFAULT '',
  impact          text        NOT NULL DEFAULT '',
  source          text        NOT NULL DEFAULT 'other',   -- in_app | email | release_notes | teams | other
  link            text,
  status          text        NOT NULL DEFAULT 'open',    -- open | acknowledged | objected | submitted
  case_ref        text,
  submitted_on    date,
  action_note     text,
  outcome         text,                                   -- NULL | kept | reversed | credited
  credit_amount   numeric(12,2),
  acted_by        text,
  acted_at        timestamptz,
  reminders_sent  text[]      NOT NULL DEFAULT '{}',
  created_by      text        NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      text,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS service_change_tenant ON service_change (tenant, effective_date);

CREATE TABLE IF NOT EXISTS service_change_file (
  id          bigserial   PRIMARY KEY,
  change_id   bigint      NOT NULL REFERENCES service_change (id) ON DELETE CASCADE,
  name        text        NOT NULL,
  mime        text        NOT NULL,
  size        integer     NOT NULL,
  bytes       bytea       NOT NULL,
  added_by    text        NOT NULL,
  added_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS service_change_file_change ON service_change_file (change_id);

CREATE TABLE IF NOT EXISTS kaseya_release (
  tenant         text        NOT NULL,
  id             text        NOT NULL,                  -- the calendar's entry id, e.g. urc-2026-11-05-itglue
  product        text        NOT NULL,                  -- the calendar's product slug
  product_name   text        NOT NULL,
  name           text        NOT NULL,
  url            text,
  release_date   date,
  state          text        NOT NULL DEFAULT 'new',    -- baseline | new | dismissed | logged
  change_id      bigint      REFERENCES service_change (id) ON DELETE SET NULL,
  first_seen_at  timestamptz NOT NULL DEFAULT now(),
  decided_by     text,
  decided_at     timestamptz,
  PRIMARY KEY (tenant, id)
);
CREATE INDEX IF NOT EXISTS kaseya_release_state ON kaseya_release (tenant, state);
