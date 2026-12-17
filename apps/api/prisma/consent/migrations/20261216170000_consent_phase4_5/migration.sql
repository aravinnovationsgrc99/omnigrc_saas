-- CreateEnum
CREATE TYPE "ConsentActorType" AS ENUM ('SUBJECT', 'GUARDIAN', 'SYSTEM');
CREATE TYPE "DsrType" AS ENUM ('ACCESS', 'CORRECTION', 'ERASURE', 'WITHDRAWAL', 'GRIEVANCE');
CREATE TYPE "DsrStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'COMPLETED', 'REJECTED');

-- AlterTable subjects
ALTER TABLE "subjects"
  ADD COLUMN "isMinor" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "erasedAt" TIMESTAMP(3);

-- AlterTable consent_events
ALTER TABLE "consent_events"
  ADD COLUMN "actorType" "ConsentActorType" NOT NULL DEFAULT 'SUBJECT',
  ADD COLUMN "guardianSubjectId" TEXT,
  ADD COLUMN "guardianVerificationMethod" TEXT,
  ADD COLUMN "guardianAssertedAt" TIMESTAMP(3);

-- CreateTable consent_dsr_requests
CREATE TABLE "consent_dsr_requests" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "type" "DsrType" NOT NULL,
    "subjectRef" TEXT NOT NULL,
    "status" "DsrStatus" NOT NULL DEFAULT 'OPEN',
    "details" TEXT,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "assignee" TEXT,
    "resolutionNote" TEXT,
    "complianceTaskId" TEXT,
    "closedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "consent_dsr_requests_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "consent_dsr_requests_organizationId_status_dueAt_idx" ON "consent_dsr_requests"("organizationId", "status", "dueAt");

-- CreateTable consent_org_settings
CREATE TABLE "consent_org_settings" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "dsrDefaultDueDays" INTEGER NOT NULL DEFAULT 30,
    "postErasureRetentionDays" INTEGER NOT NULL DEFAULT 1095,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "consent_org_settings_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "consent_org_settings_organizationId_key" ON "consent_org_settings"("organizationId");

-- Row-Level Security
ALTER TABLE "consent_dsr_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "consent_dsr_requests" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "consent_dsr_requests_tenant_isolation" ON "consent_dsr_requests";
CREATE POLICY "consent_dsr_requests_tenant_isolation" ON "consent_dsr_requests"
AS PERMISSIVE FOR ALL
USING ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')))
WITH CHECK ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')));

ALTER TABLE "consent_org_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "consent_org_settings" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "consent_org_settings_tenant_isolation" ON "consent_org_settings";
CREATE POLICY "consent_org_settings_tenant_isolation" ON "consent_org_settings"
AS PERMISSIVE FOR ALL
USING ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')))
WITH CHECK ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')));

-- Least-privilege runtime role grants
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['omnigrc_app', 'omnigrc_consent_app'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I', current_schema(), r);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I.consent_dsr_requests, %I.consent_org_settings TO %I',
        current_schema(), current_schema(), r);
    END IF;
  END LOOP;
END $$;
