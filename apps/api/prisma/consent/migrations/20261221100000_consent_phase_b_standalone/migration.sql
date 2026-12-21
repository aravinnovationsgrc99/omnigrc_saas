-- Phase B: Standalone (no-API) mode schema extensions

-- Extend existing enums
ALTER TYPE "IntegrationType" ADD VALUE IF NOT EXISTS 'MANUAL';
ALTER TYPE "DeliveryStatus" ADD VALUE IF NOT EXISTS 'PENDING_ACTION';
ALTER TYPE "ConsentActorType" ADD VALUE IF NOT EXISTS 'STAFF';

-- Create new enum for event provenance
DO $$ BEGIN
  CREATE TYPE "ConsentEventSource" AS ENUM ('API', 'PORTAL', 'STAFF', 'IMPORTED');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- AlterTable subjects: revocable preference links
ALTER TABLE "subjects"
  ADD COLUMN IF NOT EXISTS "linkTokenVersion" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "linksRevokedBefore" TIMESTAMP(3);

-- AlterTable consent_events: staff actor, event source, import batchId, evidence proof
ALTER TABLE "consent_events"
  ADD COLUMN IF NOT EXISTS "actorUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "source" "ConsentEventSource" NOT NULL DEFAULT 'API',
  ADD COLUMN IF NOT EXISTS "batchId" TEXT,
  ADD COLUMN IF NOT EXISTS "proofEvidenceId" TEXT,
  ADD COLUMN IF NOT EXISTS "proofEvidenceHash" TEXT;

CREATE INDEX IF NOT EXISTS "consent_events_organizationId_batchId_idx" ON "consent_events"("organizationId", "batchId");

-- AlterTable consent_integrations: MANUAL assignee config
ALTER TABLE "consent_integrations"
  ADD COLUMN IF NOT EXISTS "assigneeUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "assigneeRole" TEXT,
  ADD COLUMN IF NOT EXISTS "notifyEmail" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable consent_deliveries: MANUAL assignee snapshot
ALTER TABLE "consent_deliveries"
  ADD COLUMN IF NOT EXISTS "assignedToUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "assignedToRole" TEXT;

CREATE INDEX IF NOT EXISTS "consent_deliveries_organizationId_status_assignedToUserId_idx"
  ON "consent_deliveries"("organizationId", "status", "assignedToUserId");

-- CreateTable consent_exports
CREATE TABLE IF NOT EXISTS "consent_exports" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "exportedById" TEXT NOT NULL,
    "exportType" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "filtersJson" JSONB NOT NULL,
    "rowCount" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "contentText" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "consent_exports_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "consent_exports_organizationId_createdAt_idx"
  ON "consent_exports"("organizationId", "createdAt");

-- Row-Level Security on consent_exports
ALTER TABLE "consent_exports" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "consent_exports" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "consent_exports_tenant_isolation" ON "consent_exports";
CREATE POLICY "consent_exports_tenant_isolation" ON "consent_exports"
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
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I.consent_exports TO %I',
        current_schema(), r);
    END IF;
  END LOOP;
END $$;
