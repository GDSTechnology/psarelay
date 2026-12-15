-- 0032_shadow_full_resume — a full refresh (tables with no change stamp) resumes across runs.
--
-- A full refresh used to start again from id 0 every run. A table bigger than one run's call budget (CompanyLocations:
-- tens of thousands of rows) never finished, and every entity listed after it never synced. full_cursor is the highest
-- id read so far in the current pass; full_started_at is when the pass began (rows not re-read since then, minus a
-- margin, are the ones Autotask no longer returns).
ALTER TABLE shadow_sync_state ADD COLUMN IF NOT EXISTS full_cursor     bigint NOT NULL DEFAULT 0;
ALTER TABLE shadow_sync_state ADD COLUMN IF NOT EXISTS full_started_at timestamptz;
