-- CreateEnum
CREATE TYPE "IntegrationType" AS ENUM ('WEBHOOK', 'PULL');
CREATE TYPE "IntegrationStatus" AS ENUM ('ACTIVE', 'PAUSED', 'DISABLED');
CREATE TYPE "DeliveryStatus" AS ENUM ('PENDING', 'DELIVERED', 'ACKNOWLEDGED', 'FAILED', 'DEAD_LETTERED');
CREATE TYPE "AckStatus" AS ENUM ('APPLIED', 'NOT_APPLICABLE', 'FAILED');

-- CreateTable consent_integrations
CREATE TABLE "consent_integrations" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "IntegrationType" NOT NULL,
    "endpointUrl" TEXT,
    "signingSecretPrefix" TEXT NOT NULL,
    "signingSecretEncrypted" TEXT NOT NULL,
    "subscribedPurposes" TEXT[],
    "subscribedEvents" TEXT[],
    "slaHours" INTEGER NOT NULL DEFAULT 24,
    "status" "IntegrationStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "consent_integrations_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "consent_integrations_organizationId_status_idx" ON "consent_integrations"("organizationId", "status");

-- CreateTable consent_outbox_events
CREATE TABLE "consent_outbox_events" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "cursor" SERIAL NOT NULL,
    "eventType" TEXT NOT NULL,
    "consentEventId" TEXT,
    "subjectId" TEXT,
    "subjectRef" TEXT,
    "subjectSeq" INTEGER,
    "purposeCode" TEXT,
    "action" TEXT,
    "noticeVersion" INTEGER NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "consent_outbox_events_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "consent_outbox_events_cursor_key" ON "consent_outbox_events"("cursor");
CREATE INDEX "consent_outbox_events_organizationId_cursor_idx" ON "consent_outbox_events"("organizationId", "cursor");
CREATE INDEX "consent_outbox_events_organizationId_subjectId_subjectSeq_idx" ON "consent_outbox_events"("organizationId", "subjectId", "subjectSeq");

-- CreateTable consent_deliveries
CREATE TABLE "consent_deliveries" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "integrationId" TEXT NOT NULL,
    "outboxEventId" TEXT NOT NULL,
    "subjectId" TEXT,
    "subjectSeq" INTEGER,
    "eventType" TEXT NOT NULL,
    "status" "DeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "lastStatusCode" INTEGER,
    "lastError" TEXT,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deliveredAt" TIMESTAMP(3),
    "acknowledgedAt" TIMESTAMP(3),
    "ackStatus" "AckStatus",
    "slaDueAt" TIMESTAMP(3),
    "slaTaskId" TEXT,
    "slaRiskId" TEXT,
    "processorTasksCreated" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "consent_deliveries_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "consent_deliveries_integrationId_outboxEventId_key" ON "consent_deliveries"("integrationId", "outboxEventId");
CREATE INDEX "consent_deliveries_organizationId_status_nextAttemptAt_idx" ON "consent_deliveries"("organizationId", "status", "nextAttemptAt");
CREATE INDEX "consent_deliveries_organizationId_integrationId_subjectId_s_idx" ON "consent_deliveries"("organizationId", "integrationId", "subjectId", "subjectSeq");
CREATE INDEX "consent_deliveries_organizationId_slaDueAt_idx" ON "consent_deliveries"("organizationId", "slaDueAt");

ALTER TABLE "consent_deliveries"
  ADD CONSTRAINT "consent_deliveries_integrationId_fkey"
  FOREIGN KEY ("integrationId") REFERENCES "consent_integrations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "consent_deliveries"
  ADD CONSTRAINT "consent_deliveries_outboxEventId_fkey"
  FOREIGN KEY ("outboxEventId") REFERENCES "consent_outbox_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateTable consent_acknowledgements (append-only)
CREATE TABLE "consent_acknowledgements" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "deliveryId" TEXT NOT NULL,
    "integrationId" TEXT NOT NULL,
    "outboxEventId" TEXT NOT NULL,
    "status" "AckStatus" NOT NULL,
    "reason" TEXT,
    "appliedAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "consent_acknowledgements_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "consent_acknowledgements_organizationId_outboxEventId_idx" ON "consent_acknowledgements"("organizationId", "outboxEventId");
CREATE INDEX "consent_acknowledgements_organizationId_deliveryId_received_idx" ON "consent_acknowledgements"("organizationId", "deliveryId", "receivedAt");

ALTER TABLE "consent_acknowledgements"
  ADD CONSTRAINT "consent_acknowledgements_deliveryId_fkey"
  FOREIGN KEY ("deliveryId") REFERENCES "consent_deliveries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "consent_acknowledgements"
  ADD CONSTRAINT "consent_acknowledgements_integrationId_fkey"
  FOREIGN KEY ("integrationId") REFERENCES "consent_integrations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row-Level Security on Phase 3 tables
ALTER TABLE "consent_integrations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "consent_integrations" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "consent_integrations_tenant_isolation" ON "consent_integrations";
CREATE POLICY "consent_integrations_tenant_isolation" ON "consent_integrations"
AS PERMISSIVE FOR ALL
USING ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')))
WITH CHECK ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')));

ALTER TABLE "consent_outbox_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "consent_outbox_events" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "consent_outbox_events_tenant_isolation" ON "consent_outbox_events";
CREATE POLICY "consent_outbox_events_tenant_isolation" ON "consent_outbox_events"
AS PERMISSIVE FOR ALL
USING ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')))
WITH CHECK ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')));

ALTER TABLE "consent_deliveries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "consent_deliveries" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "consent_deliveries_tenant_isolation" ON "consent_deliveries";
CREATE POLICY "consent_deliveries_tenant_isolation" ON "consent_deliveries"
AS PERMISSIVE FOR ALL
USING ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')))
WITH CHECK ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')));

ALTER TABLE "consent_acknowledgements" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "consent_acknowledgements" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "consent_acknowledgements_tenant_isolation" ON "consent_acknowledgements";
CREATE POLICY "consent_acknowledgements_tenant_isolation" ON "consent_acknowledgements"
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
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I.consent_integrations, %I.consent_outbox_events, %I.consent_deliveries TO %I',
        current_schema(), current_schema(), current_schema(), r);
      EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %I.consent_outbox_events_cursor_seq TO %I', current_schema(), r);
      EXECUTE format('GRANT SELECT, INSERT ON TABLE %I.consent_acknowledgements TO %I', current_schema(), r);
      EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON TABLE %I.consent_acknowledgements FROM %I', current_schema(), r);
    END IF;
  END LOOP;
END $$;
