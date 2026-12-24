-- CMP Phase H: Data Inventory and Purpose Binding (Additive Migration + Tenant RLS)

CREATE TYPE "DataElementCategory" AS ENUM ('IDENTITY', 'CONTACT', 'HEALTH', 'FINANCIAL', 'BIOMETRIC', 'CHILDREN', 'OTHER');
CREATE TYPE "DataSensitivity" AS ENUM ('PUBLIC', 'INTERNAL', 'CONFIDENTIAL', 'RESTRICTED');
CREATE TYPE "DataElementSource" AS ENUM ('MANUAL', 'IMPORT', 'TOOL');
CREATE TYPE "RetentionTrigger" AS ENUM ('COLLECTION', 'LAST_ACTIVITY', 'CONSENT_END', 'CONTRACT_END');
CREATE TYPE "RetentionAction" AS ENUM ('REVIEW', 'ARCHIVE', 'DELETE', 'ANONYMISE');
CREATE TYPE "RetentionReviewStatus" AS ENUM ('PENDING', 'IN_REVIEW', 'COMPLETED', 'OVERDUE', 'DEFERRED');
CREATE TYPE "PurposeReuseOutcome" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

CREATE TABLE "retention_schedules" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "periodDays" INTEGER NOT NULL,
    "trigger" "RetentionTrigger" NOT NULL DEFAULT 'COLLECTION',
    "action" "RetentionAction" NOT NULL DEFAULT 'REVIEW',
    "legalSource" TEXT,
    "requiresApproval" BOOLEAN NOT NULL DEFAULT false,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "retention_schedules_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "data_elements" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "category" "DataElementCategory" NOT NULL DEFAULT 'OTHER',
    "sensitivity" "DataSensitivity" NOT NULL DEFAULT 'INTERNAL',
    "assetId" TEXT,
    "ownerUserId" TEXT,
    "purposeCodes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "legalBasisNote" TEXT,
    "retentionScheduleId" TEXT,
    "retentionReferenceDate" TIMESTAMP(3),
    "crossBorder" BOOLEAN NOT NULL DEFAULT false,
    "crossBorderRegions" TEXT,
    "processorVendorIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "source" "DataElementSource" NOT NULL DEFAULT 'MANUAL',
    "externalToolRef" TEXT,
    "createdById" TEXT,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "data_elements_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "retention_reviews" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "elementId" TEXT NOT NULL,
    "retentionScheduleId" TEXT,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "cycleKey" TEXT NOT NULL,
    "status" "RetentionReviewStatus" NOT NULL DEFAULT 'PENDING',
    "approverId" TEXT,
    "approverName" TEXT,
    "evidenceId" TEXT,
    "complianceTaskId" TEXT,
    "approvalInstanceId" TEXT,
    "notes" TEXT,
    "completedAt" TIMESTAMP(3),
    "completedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "retention_reviews_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "purpose_reuse_requests" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "elementId" TEXT NOT NULL,
    "newPurposeCode" TEXT NOT NULL,
    "justification" TEXT NOT NULL,
    "requesterId" TEXT NOT NULL,
    "approvalInstanceId" TEXT,
    "outcome" "PurposeReuseOutcome" NOT NULL DEFAULT 'PENDING',
    "decidedById" TEXT,
    "decisionNote" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "purpose_reuse_requests_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "retention_schedules_organizationId_idx" ON "retention_schedules"("organizationId");

CREATE INDEX "data_elements_organizationId_idx" ON "data_elements"("organizationId");
CREATE INDEX "data_elements_assetId_idx" ON "data_elements"("assetId");
CREATE INDEX "data_elements_ownerUserId_idx" ON "data_elements"("ownerUserId");
CREATE INDEX "data_elements_retentionScheduleId_idx" ON "data_elements"("retentionScheduleId");
CREATE INDEX "data_elements_category_idx" ON "data_elements"("category");
CREATE INDEX "data_elements_sensitivity_idx" ON "data_elements"("sensitivity");
CREATE INDEX "data_elements_deletedAt_idx" ON "data_elements"("deletedAt");

CREATE UNIQUE INDEX "retention_reviews_organizationId_elementId_cycleKey_key" ON "retention_reviews"("organizationId", "elementId", "cycleKey");
CREATE INDEX "retention_reviews_organizationId_status_idx" ON "retention_reviews"("organizationId", "status");
CREATE INDEX "retention_reviews_elementId_idx" ON "retention_reviews"("elementId");
CREATE INDEX "retention_reviews_complianceTaskId_idx" ON "retention_reviews"("complianceTaskId");
CREATE INDEX "retention_reviews_approvalInstanceId_idx" ON "retention_reviews"("approvalInstanceId");

CREATE INDEX "purpose_reuse_requests_organizationId_elementId_idx" ON "purpose_reuse_requests"("organizationId", "elementId");
CREATE INDEX "purpose_reuse_requests_organizationId_outcome_idx" ON "purpose_reuse_requests"("organizationId", "outcome");
CREATE INDEX "purpose_reuse_requests_approvalInstanceId_idx" ON "purpose_reuse_requests"("approvalInstanceId");

ALTER TABLE "retention_schedules" ADD CONSTRAINT "retention_schedules_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "data_elements" ADD CONSTRAINT "data_elements_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "data_elements" ADD CONSTRAINT "data_elements_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "data_elements" ADD CONSTRAINT "data_elements_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "data_elements" ADD CONSTRAINT "data_elements_retentionScheduleId_fkey" FOREIGN KEY ("retentionScheduleId") REFERENCES "retention_schedules"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "retention_reviews" ADD CONSTRAINT "retention_reviews_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "retention_reviews" ADD CONSTRAINT "retention_reviews_elementId_fkey" FOREIGN KEY ("elementId") REFERENCES "data_elements"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "retention_reviews" ADD CONSTRAINT "retention_reviews_retentionScheduleId_fkey" FOREIGN KEY ("retentionScheduleId") REFERENCES "retention_schedules"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "retention_reviews" ADD CONSTRAINT "retention_reviews_approverId_fkey" FOREIGN KEY ("approverId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "retention_reviews" ADD CONSTRAINT "retention_reviews_evidenceId_fkey" FOREIGN KEY ("evidenceId") REFERENCES "evidences"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "retention_reviews" ADD CONSTRAINT "retention_reviews_complianceTaskId_fkey" FOREIGN KEY ("complianceTaskId") REFERENCES "compliance_tasks"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "purpose_reuse_requests" ADD CONSTRAINT "purpose_reuse_requests_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "purpose_reuse_requests" ADD CONSTRAINT "purpose_reuse_requests_elementId_fkey" FOREIGN KEY ("elementId") REFERENCES "data_elements"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "purpose_reuse_requests" ADD CONSTRAINT "purpose_reuse_requests_requesterId_fkey" FOREIGN KEY ("requesterId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Tenant RLS + restricted application role grants
DO $$
DECLARE
  tbl text;
  phase_h_tables text[] := ARRAY[
    'retention_schedules',
    'data_elements',
    'retention_reviews',
    'purpose_reuse_requests'
  ];
BEGIN
  FOREACH tbl IN ARRAY phase_h_tables LOOP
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
