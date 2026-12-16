-- CreateEnum
CREATE TYPE "PurposeStatus" AS ENUM ('DRAFT', 'ACTIVE', 'RETIRED');

-- CreateEnum
CREATE TYPE "NoticeStatus" AS ENUM ('DRAFT', 'ACTIVE', 'RETIRED');

-- CreateEnum
CREATE TYPE "ConsentAction" AS ENUM ('GRANT', 'DENY', 'WITHDRAW', 'EXPIRE');

-- CreateTable
CREATE TABLE "purposes" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "legalBasis" TEXT NOT NULL,
    "dataCategories" TEXT[],
    "retentionDays" INTEGER NOT NULL DEFAULT 365,
    "required" BOOLEAN NOT NULL DEFAULT false,
    "processorVendorIds" TEXT[],
    "version" INTEGER NOT NULL DEFAULT 1,
    "status" "PurposeStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "purposes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notices" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "title" TEXT,
    "purposeIds" TEXT[],
    "language" TEXT NOT NULL DEFAULT 'en',
    "text" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "status" "NoticeStatus" NOT NULL DEFAULT 'DRAFT',
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subjects" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "externalRef" TEXT NOT NULL,
    "identifierHashes" TEXT[],
    "language" TEXT NOT NULL DEFAULT 'en',
    "guardianSubjectId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "subjects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consent_events" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "purposeId" TEXT NOT NULL,
    "noticeId" TEXT,
    "noticeVersion" INTEGER NOT NULL,
    "action" "ConsentAction" NOT NULL,
    "channel" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "idempotencyKey" TEXT,
    "proofTextHash" TEXT,
    "proofPayloadHash" TEXT,
    "proofMetadata" JSONB,
    "prevHash" TEXT NOT NULL,
    "hash" TEXT NOT NULL,

    CONSTRAINT "consent_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consent_states" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "purposeId" TEXT NOT NULL,
    "status" "ConsentAction" NOT NULL,
    "noticeVersion" INTEGER NOT NULL,
    "lastEventId" TEXT NOT NULL,
    "lastEventHash" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "consent_states_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "purposes_organizationId_idx" ON "purposes"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "purposes_organizationId_code_key" ON "purposes"("organizationId", "code");

-- CreateIndex
CREATE INDEX "notices_organizationId_status_idx" ON "notices"("organizationId", "status");

-- CreateIndex
CREATE INDEX "subjects_organizationId_idx" ON "subjects"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "subjects_organizationId_externalRef_key" ON "subjects"("organizationId", "externalRef");

-- CreateIndex
CREATE INDEX "consent_events_organizationId_subjectId_recordedAt_idx" ON "consent_events"("organizationId", "subjectId", "recordedAt");

-- CreateIndex
CREATE INDEX "consent_events_organizationId_purposeId_idx" ON "consent_events"("organizationId", "purposeId");

-- CreateIndex
CREATE UNIQUE INDEX "consent_events_organizationId_idempotencyKey_key" ON "consent_events"("organizationId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "consent_states_organizationId_subjectId_idx" ON "consent_states"("organizationId", "subjectId");

-- CreateIndex
CREATE INDEX "consent_states_organizationId_purposeId_idx" ON "consent_states"("organizationId", "purposeId");

-- CreateIndex
CREATE UNIQUE INDEX "consent_states_organizationId_subjectId_purposeId_key" ON "consent_states"("organizationId", "subjectId", "purposeId");

-- AddForeignKey
ALTER TABLE "subjects" ADD CONSTRAINT "subjects_guardianSubjectId_fkey" FOREIGN KEY ("guardianSubjectId") REFERENCES "subjects"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_events" ADD CONSTRAINT "consent_events_subjectId_fkey" FOREIGN KEY ("subjectId") REFERENCES "subjects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_events" ADD CONSTRAINT "consent_events_purposeId_fkey" FOREIGN KEY ("purposeId") REFERENCES "purposes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_states" ADD CONSTRAINT "consent_states_subjectId_fkey" FOREIGN KEY ("subjectId") REFERENCES "subjects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_states" ADD CONSTRAINT "consent_states_purposeId_fkey" FOREIGN KEY ("purposeId") REFERENCES "purposes"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Row-Level Security (tenant isolation on all consent tables)
ALTER TABLE "purposes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "purposes" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "purposes_tenant_isolation" ON "purposes";
CREATE POLICY "purposes_tenant_isolation" ON "purposes"
AS PERMISSIVE FOR ALL
USING ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')))
WITH CHECK ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')));

ALTER TABLE "notices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "notices" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "notices_tenant_isolation" ON "notices";
CREATE POLICY "notices_tenant_isolation" ON "notices"
AS PERMISSIVE FOR ALL
USING ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')))
WITH CHECK ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')));

ALTER TABLE "subjects" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "subjects" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "subjects_tenant_isolation" ON "subjects";
CREATE POLICY "subjects_tenant_isolation" ON "subjects"
AS PERMISSIVE FOR ALL
USING ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')))
WITH CHECK ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')));

ALTER TABLE "consent_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "consent_events" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "consent_events_tenant_isolation" ON "consent_events";
CREATE POLICY "consent_events_tenant_isolation" ON "consent_events"
AS PERMISSIVE FOR ALL
USING ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')))
WITH CHECK ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')));

ALTER TABLE "consent_states" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "consent_states" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "consent_states_tenant_isolation" ON "consent_states";
CREATE POLICY "consent_states_tenant_isolation" ON "consent_states"
AS PERMISSIVE FOR ALL
USING ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')))
WITH CHECK ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')));

-- Least-privilege runtime role grants (append-only SELECT, INSERT on consent_events)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'omnigrc_app') THEN
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO omnigrc_app', current_schema());
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I.purposes, %I.notices, %I.subjects, %I.consent_states TO omnigrc_app', current_schema(), current_schema(), current_schema(), current_schema());
    EXECUTE format('GRANT SELECT, INSERT ON TABLE %I.consent_events TO omnigrc_app', current_schema());
    EXECUTE format('REVOKE UPDATE, DELETE ON TABLE %I.consent_events FROM omnigrc_app', current_schema());
  END IF;
END $$;
