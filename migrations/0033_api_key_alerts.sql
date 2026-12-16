-- 0033_api_key_alerts — an integration key may post alerts (POST /api/v1/alerts) to the Discord / Teams / Slack channels.
--
-- Fixed events only (services/integration-alerts.ts). Off by default, so no existing key gains anything.
ALTER TABLE api_key ADD COLUMN IF NOT EXISTS allow_alerts boolean NOT NULL DEFAULT false;
