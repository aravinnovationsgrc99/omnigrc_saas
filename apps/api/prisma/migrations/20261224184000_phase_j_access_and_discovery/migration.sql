-- CMP Phase J: RegisteredSystem, DataDiscoveryFinding, Access Governance, Certification Campaigns & Leavers

DO $$ BEGIN
  CREATE TYPE "DataFindingType" AS ENUM ('STALE_DATA', 'DUPLICATE_COPY', 'CLASSIFICATION_SUGGESTION', 'UNLABELLED_REPOSITORY');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "DataFindingReviewStatus" AS ENUM ('PENDING', 'ACCEPTED', 'EDITED', 'REJECTED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "DataFindingActionType" AS ENUM ('NONE', 'ARCHIVE_REVIEW', 'DEDUPE_REVIEW');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "AccessResourceType" AS ENUM ('APP', 'DATA', 'GROUP');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "AccessRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "AccessGrantStatus" AS ENUM ('ACTIVE', 'EXPIRED', 'REVOKED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "AccessCampaignCadence" AS ENUM ('MONTHLY', 'QUARTERLY', 'ANNUAL');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "AccessCampaignStatus" AS ENUM ('OPEN', 'CLOSED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "AccessCertificationDecision" AS ENUM ('PENDING', 'CERTIFY', 'REVOKE');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "registered_systems" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "owner" TEXT,
  "type" TEXT NOT NULL DEFAULT 'APPLICATION',
  "environment" TEXT NOT NULL DEFAULT 'PRODUCTION',
  "assetId" TEXT,
  "deletedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "registered_systems_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "registered_systems_organizationId_name_key" ON "registered_systems"("organizationId", "name");
CREATE INDEX IF NOT EXISTS "registered_systems_organizationId_idx" ON "registered_systems"("organizationId");
CREATE INDEX IF NOT EXISTS "registered_systems_deletedAt_idx" ON "registered_systems"("deletedAt");
ALTER TABLE "registered_systems" ADD CONSTRAINT "registered_systems_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "data_elements" ADD COLUMN IF NOT EXISTS "registeredSystemId" TEXT;
ALTER TABLE "data_elements" ADD COLUMN IF NOT EXISTS "externalId" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "data_elements_organizationId_externalId_key" ON "data_elements"("organizationId", "externalId");
CREATE INDEX IF NOT EXISTS "data_elements_registeredSystemId_idx" ON "data_elements"("registeredSystemId");
DO $$ BEGIN
  ALTER TABLE "data_elements" ADD CONSTRAINT "data_elements_registeredSystemId_fkey" FOREIGN KEY ("registeredSystemId") REFERENCES "registered_systems"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "data_discovery_findings" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "type" "DataFindingType" NOT NULL,
  "systemRef" TEXT,
  "elementRef" TEXT,
  "elementId" TEXT,
  "detail" TEXT NOT NULL,
  "suggestedCategory" TEXT,
  "suggestedSensitivity" TEXT,
  "evidenceHash" TEXT,
  "idempotencyKey" TEXT,
  "sourceKeyId" TEXT,
  "sourceSystemName" TEXT,
  "reviewStatus" "DataFindingReviewStatus" NOT NULL DEFAULT 'PENDING',
  "actionType" "DataFindingActionType" NOT NULL DEFAULT 'NONE',
  "reviewNote" TEXT,
  "reviewerUserId" TEXT,
  "reviewedAt" TIMESTAMP(3),
  "approvalInstanceId" TEXT,
  "approvalStatus" TEXT,
  "complianceTaskId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "data_discovery_findings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "data_discovery_findings_organizationId_idempotencyKey_key" ON "data_discovery_findings"("organizationId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "data_discovery_findings_organizationId_reviewStatus_idx" ON "data_discovery_findings"("organizationId", "reviewStatus");
CREATE INDEX IF NOT EXISTS "data_discovery_findings_organizationId_type_idx" ON "data_discovery_findings"("organizationId", "type");
CREATE INDEX IF NOT EXISTS "data_discovery_findings_organizationId_createdAt_idx" ON "data_discovery_findings"("organizationId", "createdAt");
ALTER TABLE "data_discovery_findings" ADD CONSTRAINT "data_discovery_findings_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "access_resources" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "type" "AccessResourceType" NOT NULL DEFAULT 'APP',
  "description" TEXT,
  "ownerUserId" TEXT NOT NULL,
  "assetId" TEXT,
  "registeredSystemId" TEXT,
  "elementId" TEXT,
  "sensitivity" "DataSensitivity" NOT NULL DEFAULT 'INTERNAL',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "deletedAt" TIMESTAMP(3),
  CONSTRAINT "access_resources_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "access_resources_organizationId_idx" ON "access_resources"("organizationId");
CREATE INDEX IF NOT EXISTS "access_resources_ownerUserId_idx" ON "access_resources"("ownerUserId");
CREATE INDEX IF NOT EXISTS "access_resources_deletedAt_idx" ON "access_resources"("deletedAt");
ALTER TABLE "access_resources" ADD CONSTRAINT "access_resources_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "access_resources" ADD CONSTRAINT "access_resources_registeredSystemId_fkey" FOREIGN KEY ("registeredSystemId") REFERENCES "registered_systems"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "access_requests" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "resourceId" TEXT NOT NULL,
  "requesterUserId" TEXT NOT NULL,
  "justification" TEXT NOT NULL,
  "isPermanent" BOOLEAN NOT NULL DEFAULT false,
  "startsAt" TIMESTAMP(3),
  "endsAt" TIMESTAMP(3),
  "status" "AccessRequestStatus" NOT NULL DEFAULT 'PENDING',
  "approvalInstanceId" TEXT,
  "approverUserId" TEXT,
  "adminOverride" BOOLEAN NOT NULL DEFAULT false,
  "decisionNote" TEXT,
  "decidedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "access_requests_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "access_requests_organizationId_status_idx" ON "access_requests"("organizationId", "status");
CREATE INDEX IF NOT EXISTS "access_requests_organizationId_requesterUserId_idx" ON "access_requests"("organizationId", "requesterUserId");
CREATE INDEX IF NOT EXISTS "access_requests_resourceId_idx" ON "access_requests"("resourceId");
ALTER TABLE "access_requests" ADD CONSTRAINT "access_requests_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "access_requests" ADD CONSTRAINT "access_requests_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES "access_resources"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "access_grants" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "resourceId" TEXT NOT NULL,
  "requestId" TEXT,
  "userId" TEXT NOT NULL,
  "status" "AccessGrantStatus" NOT NULL DEFAULT 'ACTIVE',
  "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "startsAt" TIMESTAMP(3),
  "expiresAt" TIMESTAMP(3),
  "reminderSentAt" TIMESTAMP(3),
  "expiredEmittedAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "revokedById" TEXT,
  "revokeReason" TEXT,
  "leaverFlaggedAt" TIMESTAMP(3),
  "leaverId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "access_grants_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "access_grants_requestId_key" ON "access_grants"("requestId");
CREATE INDEX IF NOT EXISTS "access_grants_organizationId_status_idx" ON "access_grants"("organizationId", "status");
CREATE INDEX IF NOT EXISTS "access_grants_organizationId_userId_idx" ON "access_grants"("organizationId", "userId");
CREATE INDEX IF NOT EXISTS "access_grants_organizationId_expiresAt_idx" ON "access_grants"("organizationId", "expiresAt");
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES "access_resources"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "access_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "access_certification_campaigns" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "cadence" "AccessCampaignCadence" NOT NULL DEFAULT 'QUARTERLY',
  "resourceId" TEXT,
  "ownerUserId" TEXT,
  "dueAt" TIMESTAMP(3) NOT NULL,
  "status" "AccessCampaignStatus" NOT NULL DEFAULT 'OPEN',
  "createdById" TEXT,
  "closedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "access_certification_campaigns_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "access_certification_campaigns_organizationId_status_idx" ON "access_certification_campaigns"("organizationId", "status");
CREATE INDEX IF NOT EXISTS "access_certification_campaigns_organizationId_dueAt_idx" ON "access_certification_campaigns"("organizationId", "dueAt");
ALTER TABLE "access_certification_campaigns" ADD CONSTRAINT "access_certification_campaigns_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "access_certification_campaigns" ADD CONSTRAINT "access_certification_campaigns_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES "access_resources"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "access_certification_items" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "campaignId" TEXT NOT NULL,
  "grantId" TEXT NOT NULL,
  "ownerUserId" TEXT NOT NULL,
  "decision" "AccessCertificationDecision" NOT NULL DEFAULT 'PENDING',
  "note" TEXT,
  "decidedById" TEXT,
  "decidedAt" TIMESTAMP(3),
  "slaDueAt" TIMESTAMP(3) NOT NULL,
  "slaTaskId" TEXT,
  "slaRiskId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "access_certification_items_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "access_certification_items_campaignId_grantId_key" ON "access_certification_items"("campaignId", "grantId");
CREATE INDEX IF NOT EXISTS "access_certification_items_organizationId_ownerUserId_decisio_idx" ON "access_certification_items"("organizationId", "ownerUserId", "decision");
CREATE INDEX IF NOT EXISTS "access_certification_items_organizationId_slaDueAt_idx" ON "access_certification_items"("organizationId", "slaDueAt");
ALTER TABLE "access_certification_items" ADD CONSTRAINT "access_certification_items_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "access_certification_items" ADD CONSTRAINT "access_certification_items_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "access_certification_campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "access_certification_items" ADD CONSTRAINT "access_certification_items_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "access_grants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "access_leavers" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "userId" TEXT,
  "emailHash" TEXT,
  "leaveDate" TIMESTAMP(3) NOT NULL,
  "flaggedGrantIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "createdTaskIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "importedById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "access_leavers_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "access_leavers_organizationId_leaveDate_idx" ON "access_leavers"("organizationId", "leaveDate");
ALTER TABLE "access_leavers" ADD CONSTRAINT "access_leavers_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

DO $$
DECLARE
  tbl text;
  phase_j_tables text[] := ARRAY[
    'registered_systems',
    'data_discovery_findings',
    'access_resources',
    'access_requests',
    'access_grants',
    'access_certification_campaigns',
    'access_certification_items',
    'access_leavers'
  ];
BEGIN
  FOREACH tbl IN ARRAY phase_j_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', tbl || '_tenant_isolation', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON %I AS PERMISSIVE FOR ALL USING ("organizationId"::text = COALESCE(NULLIF(current_setting(''app.current_tenant'', true), ''''), NULLIF(current_setting(''app.current_organization_id'', true), ''''))) WITH CHECK ("organizationId"::text = COALESCE(NULLIF(current_setting(''app.current_tenant'', true), ''''), NULLIF(current_setting(''app.current_organization_id'', true), '''')))',
      tbl || '_tenant_isolation',
      tbl
    );
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'omnigrc_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I TO omnigrc_app', tbl);
    END IF;
  END LOOP;
END $$;
