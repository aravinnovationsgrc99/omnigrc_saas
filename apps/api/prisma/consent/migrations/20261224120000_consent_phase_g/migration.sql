-- CMP Phase G: Purpose withdrawal actions, purpose deviation alerts, key scopes, and consent checkpoints

DO $$ BEGIN
  CREATE TYPE "WithdrawalAction" AS ENUM ('STOP_PROCESSING', 'ANONYMISE', 'DELETE', 'QUARANTINE', 'ARCHIVE');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

ALTER TABLE "purposes"
  ADD COLUMN IF NOT EXISTS "withdrawalAction" "WithdrawalAction" NOT NULL DEFAULT 'STOP_PROCESSING',
  ADD COLUMN IF NOT EXISTS "exceptionNote" TEXT;

ALTER TABLE "consent_api_keys"
  ADD COLUMN IF NOT EXISTS "registeredPurposes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "scopes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

CREATE TABLE IF NOT EXISTS "consent_purpose_deviations" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "apiKeyId" TEXT,
    "systemName" TEXT NOT NULL,
    "purposeCode" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 1,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "consent_purpose_deviations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "consent_purpose_deviations_organizationId_systemName_purposeCode_key"
  ON "consent_purpose_deviations"("organizationId", "systemName", "purposeCode");

CREATE INDEX IF NOT EXISTS "consent_purpose_deviations_organizationId_lastSeenAt_idx"
  ON "consent_purpose_deviations"("organizationId", "lastSeenAt");

ALTER TABLE "consent_purpose_deviations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "consent_purpose_deviations" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "consent_purpose_deviations_tenant_isolation" ON "consent_purpose_deviations";
CREATE POLICY "consent_purpose_deviations_tenant_isolation" ON "consent_purpose_deviations"
AS PERMISSIVE FOR ALL
USING ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')))
WITH CHECK ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')));

CREATE TABLE IF NOT EXISTS "consent_checkpoints" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "checkpointDate" TEXT NOT NULL,
    "eventCount" INTEGER NOT NULL DEFAULT 0,
    "subjectCount" INTEGER NOT NULL DEFAULT 0,
    "headHash" TEXT NOT NULL,
    "auditLogCount" INTEGER NOT NULL DEFAULT 0,
    "auditLogDigest" TEXT NOT NULL,
    "auditLogFrom" TIMESTAMP(3),
    "auditLogTo" TIMESTAMP(3),
    "checkpointedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "consent_checkpoints_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "consent_checkpoints_organizationId_checkpointDate_key"
  ON "consent_checkpoints"("organizationId", "checkpointDate");

CREATE INDEX IF NOT EXISTS "consent_checkpoints_organizationId_checkpointedAt_idx"
  ON "consent_checkpoints"("organizationId", "checkpointedAt");

ALTER TABLE "consent_checkpoints" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "consent_checkpoints" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "consent_checkpoints_tenant_isolation" ON "consent_checkpoints";
CREATE POLICY "consent_checkpoints_tenant_isolation" ON "consent_checkpoints"
AS PERMISSIVE FOR ALL
USING ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')))
WITH CHECK ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')));

DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['omnigrc_app', 'omnigrc_consent_app'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I', current_schema(), r);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I.consent_purpose_deviations TO %I', current_schema(), r);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I.consent_checkpoints TO %I', current_schema(), r);
    END IF;
  END LOOP;
END $$;
