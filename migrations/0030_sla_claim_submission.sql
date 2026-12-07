-- 0030_sla_claim_submission — record a submitted SLA claim (case number, date, note, outcome) and the periods it covers.
--
-- A claim submitted to the vendor (Kaseya's portal, or email) now remembers WHICH downtime periods it covered
-- (period_keys: the claim.ts period keys — 'k<incident id>', 'm<outage id>', 'a<api check outage id>'). Those periods
-- are no longer offered for a new claim. A period that arrives later for the same platform and month is claimable on
-- its own: it becomes a further claim, part 2, 3, … of that month (hence the unique key now includes `part`).
-- A claim marked sent before this migration has no period_keys: it covers the periods that started before its sent_at.
--
-- submitted_on: the date the admin submitted it (defaults to the day it was marked). note: free text.
-- outcome: NULL while waiting for the vendor; 'credited' (with credit_amount) or 'denied' once they answer.
-- updated_by: who last changed the submission (who marked it is sent_by / sent_at; every change is also in audit_log).

ALTER TABLE sla_claim ADD COLUMN IF NOT EXISTS part           integer     NOT NULL DEFAULT 1;
ALTER TABLE sla_claim ADD COLUMN IF NOT EXISTS period_keys    text[]      NOT NULL DEFAULT '{}';
ALTER TABLE sla_claim ADD COLUMN IF NOT EXISTS submitted_on   date;
ALTER TABLE sla_claim ADD COLUMN IF NOT EXISTS note           text;
ALTER TABLE sla_claim ADD COLUMN IF NOT EXISTS outcome        text;           -- NULL (waiting) | 'credited' | 'denied'
ALTER TABLE sla_claim ADD COLUMN IF NOT EXISTS credit_amount  numeric(12,2);
ALTER TABLE sla_claim ADD COLUMN IF NOT EXISTS outcome_at     timestamptz;
ALTER TABLE sla_claim ADD COLUMN IF NOT EXISTS outcome_by     text;
ALTER TABLE sla_claim ADD COLUMN IF NOT EXISTS updated_by     text;

UPDATE sla_claim SET submitted_on = (sent_at AT TIME ZONE 'UTC')::date WHERE status = 'sent' AND submitted_on IS NULL AND sent_at IS NOT NULL;

ALTER TABLE sla_claim DROP CONSTRAINT IF EXISTS sla_claim_tenant_month_platform_key;
CREATE UNIQUE INDEX IF NOT EXISTS sla_claim_part ON sla_claim (tenant, month, platform, part);
