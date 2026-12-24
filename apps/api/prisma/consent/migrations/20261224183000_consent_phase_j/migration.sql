-- CMP Phase J: DSR NEEDS_SYSTEM_SELECTION status, fan-out warningNote, systemRef, and purpose->system preferences
ALTER TYPE "DsrStatus" ADD VALUE IF NOT EXISTS 'NEEDS_SYSTEM_SELECTION';

ALTER TABLE "consent_dsr_requests"
  ADD COLUMN IF NOT EXISTS "warningNote" TEXT;

ALTER TABLE "consent_dsr_system_actions"
  ADD COLUMN IF NOT EXISTS "systemRef" TEXT;

CREATE TABLE IF NOT EXISTS "dsr_purpose_system_preferences" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "purposeCode" TEXT NOT NULL,
  "systemRefs" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "updatedById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "dsr_purpose_system_preferences_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "dsr_purpose_system_preferences_organizationId_purposeCode_key"
  ON "dsr_purpose_system_preferences"("organizationId", "purposeCode");
CREATE INDEX IF NOT EXISTS "dsr_purpose_system_preferences_organizationId_idx"
  ON "dsr_purpose_system_preferences"("organizationId");

ALTER TABLE "dsr_purpose_system_preferences" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "dsr_purpose_system_preferences" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "dsr_purpose_system_preferences_tenant_isolation" ON "dsr_purpose_system_preferences";
CREATE POLICY "dsr_purpose_system_preferences_tenant_isolation"
  ON "dsr_purpose_system_preferences"
  AS PERMISSIVE
  FOR ALL
  USING ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')))
  WITH CHECK ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'omnigrc_consent_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "dsr_purpose_system_preferences" TO omnigrc_consent_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'omnigrc_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "dsr_purpose_system_preferences" TO omnigrc_app;
  END IF;
END $$;
