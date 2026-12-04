-- Enum reconciliation required by schema.prisma
CREATE TYPE "FrameworkReferenceType_new" AS ENUM ('CLAUSE', 'SUBCLAUSE', 'ARTICLE', 'PARAGRAPH', 'SECTION', 'CRITERION', 'CONTROL', 'FOCUS_POINT', 'REQUIREMENT', 'IMPLEMENTATION_SPECIFICATION', 'ANNEX', 'DOMAINS');
ALTER TABLE "framework_references" ALTER COLUMN "type" TYPE "FrameworkReferenceType_new" USING ("type"::text::"FrameworkReferenceType_new");
ALTER TYPE "FrameworkReferenceType" RENAME TO "FrameworkReferenceType_old";
ALTER TYPE "FrameworkReferenceType_new" RENAME TO "FrameworkReferenceType";
DROP TYPE "FrameworkReferenceType_old";

CREATE TYPE "IncidentStatus_new" AS ENUM ('OPEN', 'IN_PROGRESS', 'CONTAINED', 'RESOLVED', 'CLOSED');
ALTER TABLE "incidents" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "incidents" ALTER COLUMN "status" TYPE "IncidentStatus_new" USING (
  CASE WHEN "status"::text = 'IN_INVESTIGATION' THEN 'IN_PROGRESS' ELSE "status"::text END::"IncidentStatus_new"
);
ALTER TYPE "IncidentStatus" RENAME TO "IncidentStatus_old";
ALTER TYPE "IncidentStatus_new" RENAME TO "IncidentStatus";
DROP TYPE "IncidentStatus_old";
ALTER TABLE "incidents" ALTER COLUMN "status" SET DEFAULT 'OPEN';

ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'MSSP_ADMIN';
ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'MSSP_ANALYST';

-- Non-null alignment on incidents.owner required by schema.prisma
UPDATE "incidents" SET "owner" = 'UNASSIGNED' WHERE "owner" IS NULL;
ALTER TABLE "incidents" ALTER COLUMN "owner" SET NOT NULL;

-- Drop unused table not present in schema.prisma
DROP TABLE IF EXISTS "policy_shares";

-- Default alignment on organization_framework_entitlements.status
ALTER TABLE "organization_framework_entitlements" ALTER COLUMN "status" SET DEFAULT 'DRAFT';

-- Foreign key delete rules matching schema.prisma
ALTER TABLE "framework_versions" DROP CONSTRAINT IF EXISTS "framework_versions_frameworkId_fkey";
ALTER TABLE "framework_versions" ADD CONSTRAINT "framework_versions_frameworkId_fkey" FOREIGN KEY ("frameworkId") REFERENCES "frameworks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "control_framework_mappings" DROP CONSTRAINT IF EXISTS "control_framework_mappings_frameworkClauseId_fkey";
ALTER TABLE "control_framework_mappings" ADD CONSTRAINT "control_framework_mappings_frameworkClauseId_fkey" FOREIGN KEY ("frameworkClauseId") REFERENCES "framework_clauses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'organization_framework_entitlements_organizationId_fkey') THEN
    ALTER TABLE "organization_framework_entitlements" ADD CONSTRAINT "organization_framework_entitlements_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- Indexes required by schema.prisma
CREATE INDEX IF NOT EXISTS "audit_finding_approvals_organizationId_idx" ON "audit_finding_approvals"("organizationId");
CREATE INDEX IF NOT EXISTS "audit_finding_approvals_findingId_idx" ON "audit_finding_approvals"("findingId");
CREATE INDEX IF NOT EXISTS "control_approvals_organizationId_idx" ON "control_approvals"("organizationId");
CREATE INDEX IF NOT EXISTS "control_approvals_controlId_idx" ON "control_approvals"("controlId");
CREATE INDEX IF NOT EXISTS "evidence_approvals_organizationId_idx" ON "evidence_approvals"("organizationId");
CREATE INDEX IF NOT EXISTS "evidence_approvals_evidenceId_idx" ON "evidence_approvals"("evidenceId");
CREATE INDEX IF NOT EXISTS "framework_versions_frameworkId_idx" ON "framework_versions"("frameworkId");
CREATE INDEX IF NOT EXISTS "framework_versions_status_idx" ON "framework_versions"("status");
CREATE INDEX IF NOT EXISTS "incident_approvals_organizationId_idx" ON "incident_approvals"("organizationId");
CREATE INDEX IF NOT EXISTS "incident_approvals_incidentId_idx" ON "incident_approvals"("incidentId");
CREATE INDEX IF NOT EXISTS "organization_framework_entitlements_organizationId_idx" ON "organization_framework_entitlements"("organizationId");
CREATE INDEX IF NOT EXISTS "organization_framework_entitlements_frameworkId_idx" ON "organization_framework_entitlements"("frameworkId");
CREATE INDEX IF NOT EXISTS "organization_framework_entitlements_versionId_idx" ON "organization_framework_entitlements"("versionId");
CREATE INDEX IF NOT EXISTS "organization_framework_entitlements_status_idx" ON "organization_framework_entitlements"("status");
CREATE INDEX IF NOT EXISTS "policy_approvals_organizationId_idx" ON "policy_approvals"("organizationId");
CREATE INDEX IF NOT EXISTS "policy_approvals_policyId_idx" ON "policy_approvals"("policyId");
CREATE INDEX IF NOT EXISTS "policy_exception_approvals_organizationId_idx" ON "policy_exception_approvals"("organizationId");
CREATE INDEX IF NOT EXISTS "policy_exception_approvals_policyExceptionId_idx" ON "policy_exception_approvals"("policyExceptionId");
DROP INDEX IF EXISTS "regulatory_publications_sourceId_externalId_key";
CREATE UNIQUE INDEX "regulatory_publications_sourceId_externalId_key" ON "regulatory_publications"("sourceId", "externalId");
CREATE INDEX IF NOT EXISTS "risk_approvals_organizationId_idx" ON "risk_approvals"("organizationId");
CREATE INDEX IF NOT EXISTS "risk_approvals_riskId_idx" ON "risk_approvals"("riskId");
CREATE INDEX IF NOT EXISTS "vendor_assessment_approvals_organizationId_idx" ON "vendor_assessment_approvals"("organizationId");
CREATE INDEX IF NOT EXISTS "vendor_assessment_approvals_vendorAssessmentId_idx" ON "vendor_assessment_approvals"("vendorAssessmentId");
CREATE INDEX IF NOT EXISTS "vulnerability_approvals_organizationId_idx" ON "vulnerability_approvals"("organizationId");
CREATE INDEX IF NOT EXISTS "vulnerability_approvals_vulnerabilityId_idx" ON "vulnerability_approvals"("vulnerabilityId");