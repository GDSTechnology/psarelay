-- 0029_staff_activity — staff sign-ins to Autotask, from Microsoft Entra's sign-in log.
--
-- Autotask's API has no login history for staff, and their work in Autotask's web pages never reaches the API. When
-- staff sign in to Autotask with Microsoft (Entra single sign-on), Entra logs every sign-in to the Autotask app; Graph
-- (auditLogs/signIns, AuditLog.Read.All, Entra ID P1) keeps them about 30 days, so PSArelay copies them here every
-- 15 minutes. Entra logs no sign-OUTs (sessions expire). The other evidence — what each person did, per day — comes
-- from the mirror and needs no table. Kept 400 days.

CREATE TABLE IF NOT EXISTS staff_signin (
  tenant          text        NOT NULL,
  id              text        NOT NULL,   -- Entra's sign-in id
  at              timestamptz NOT NULL,
  upn             text        NOT NULL,   -- userPrincipalName, lowercased
  display_name    text,
  app             text,
  ip              text,
  client          text,
  device          text,
  location        text,
  success         boolean     NOT NULL,
  failure_reason  text,
  PRIMARY KEY (tenant, id)
);

CREATE INDEX IF NOT EXISTS staff_signin_time ON staff_signin (tenant, at);
CREATE INDEX IF NOT EXISTS staff_signin_upn  ON staff_signin (tenant, upn, at);
