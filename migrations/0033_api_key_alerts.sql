-- 0033_api_key_alerts — an integration key may post alerts (POST /api/v1/alerts).
--
-- Another system (the booking app) can see problems PSArelay can't, e.g. Autotask's Outlook sync stalling, and posts
-- them to the same Discord / Teams / Slack channels as PSArelay's own alerts. Only fixed events are accepted
-- (services/integration-alerts.ts). Off by default: existing keys gain nothing.
ALTER TABLE api_key ADD COLUMN IF NOT EXISTS allow_alerts boolean NOT NULL DEFAULT false;
