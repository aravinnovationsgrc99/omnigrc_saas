DROP POLICY IF EXISTS "regulatory_control_gap_assessment_histories_tenant_isolation" ON "regulatory_control_gap_assessment_histories";
DROP POLICY IF EXISTS "regulatory_control_gap_assessments_tenant_isolation" ON "regulatory_control_gap_assessments";
DROP POLICY IF EXISTS "regulatory_obligation_control_mapping_histories_tenant_isolatio" ON "regulatory_obligation_control_mapping_histories";
DROP POLICY IF EXISTS "regulatory_obligation_control_mapping_histories_tenant_isolation" ON "regulatory_obligation_control_mapping_histories";
DROP POLICY IF EXISTS "regulatory_obligation_control_mappings_tenant_isolation" ON "regulatory_obligation_control_mappings";
DROP POLICY IF EXISTS "regulatory_remediation_histories_tenant_isolation" ON "regulatory_remediation_histories";
DROP POLICY IF EXISTS "regulatory_remediation_tasks_tenant_isolation" ON "regulatory_remediation_tasks";
UPDATE "incidents" SET "owner" = 'UNASSIGNED' WHERE "owner" IS NULL;
-- AlterEnum
CREATE TYPE "FrameworkReferenceType_new" AS ENUM ('CLAUSE', 'SUBCLAUSE', 'ARTICLE', 'PARAGRAPH', 'SECTION', 'CRITERION', 'CONTROL', 'FOCUS_POINT', 'REQUIREMENT', 'IMPLEMENTATION_SPECIFICATION', 'ANNEX', 'DOMAINS');
ALTER TABLE "framework_references" ALTER COLUMN "type" TYPE "FrameworkReferenceType_new" USING ("type"::text::"FrameworkReferenceType_new");
ALTER TYPE "FrameworkReferenceType" RENAME TO "FrameworkReferenceType_old";
ALTER TYPE "FrameworkReferenceType_new" RENAME TO "FrameworkReferenceType";
DROP TYPE "FrameworkReferenceType_old";

-- AlterEnum
CREATE TYPE "IncidentStatus_new" AS ENUM ('OPEN', 'IN_PROGRESS', 'CONTAINED', 'RESOLVED', 'CLOSED');
ALTER TABLE "incidents" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "incidents" ALTER COLUMN "status" TYPE "IncidentStatus_new" USING ("status"::text::"IncidentStatus_new");
ALTER TYPE "IncidentStatus" RENAME TO "IncidentStatus_old";
ALTER TYPE "IncidentStatus_new" RENAME TO "IncidentStatus";
DROP TYPE "IncidentStatus_old";
ALTER TABLE "incidents" ALTER COLUMN "status" SET DEFAULT 'OPEN';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "Role" ADD VALUE 'MSSP_ADMIN';
ALTER TYPE "Role" ADD VALUE 'MSSP_ANALYST';

-- DropForeignKey
ALTER TABLE "control_framework_mappings" DROP CONSTRAINT "control_framework_mappings_frameworkClauseId_fkey";

-- DropForeignKey
ALTER TABLE "framework_versions" DROP CONSTRAINT "framework_versions_frameworkId_fkey";

-- DropForeignKey
ALTER TABLE "policy_shares" DROP CONSTRAINT "policy_shares_organizationId_fkey";

-- DropForeignKey
ALTER TABLE "policy_shares" DROP CONSTRAINT "policy_shares_policyId_fkey";

-- DropForeignKey
ALTER TABLE "policy_shares" DROP CONSTRAINT "policy_shares_sharedByUserId_fkey";

-- DropForeignKey
ALTER TABLE "policy_shares" DROP CONSTRAINT "policy_shares_sharedWithUserId_fkey";

-- DropForeignKey
ALTER TABLE "regulatory_control_gap_assessment_histories" DROP CONSTRAINT "regulatory_control_gap_assessment_histories_assessmentId_fkey";

-- DropForeignKey
ALTER TABLE "regulatory_control_gap_assessment_histories" DROP CONSTRAINT "regulatory_control_gap_assessment_histories_organizationId_fkey";

-- DropForeignKey
ALTER TABLE "regulatory_control_gap_assessments" DROP CONSTRAINT "regulatory_control_gap_assessments_applicabilityId_fkey";

-- DropForeignKey
ALTER TABLE "regulatory_control_gap_assessments" DROP CONSTRAINT "regulatory_control_gap_assessments_controlId_fkey";

-- DropForeignKey
ALTER TABLE "regulatory_control_gap_assessments" DROP CONSTRAINT "regulatory_control_gap_assessments_mappingId_fkey";

-- DropForeignKey
ALTER TABLE "regulatory_control_gap_assessments" DROP CONSTRAINT "regulatory_control_gap_assessments_obligationId_fkey";

-- DropForeignKey
ALTER TABLE "regulatory_control_gap_assessments" DROP CONSTRAINT "regulatory_control_gap_assessments_organizationId_fkey";

-- DropForeignKey
ALTER TABLE "regulatory_control_gap_assessments" DROP CONSTRAINT "regulatory_control_gap_assessments_publicationId_fkey";

-- DropForeignKey
ALTER TABLE "regulatory_control_gap_assessments" DROP CONSTRAINT "regulatory_control_gap_assessments_publicationVersionId_fkey";

-- DropForeignKey
ALTER TABLE "regulatory_obligation_control_mapping_histories" DROP CONSTRAINT "regulatory_obligation_control_mapping_histories_mappingId_fkey";

-- DropForeignKey
ALTER TABLE "regulatory_obligation_control_mapping_histories" DROP CONSTRAINT "regulatory_obligation_control_mapping_histories_organizationId_";

-- DropForeignKey
ALTER TABLE "regulatory_obligation_control_mappings" DROP CONSTRAINT "regulatory_obligation_control_mappings_controlId_fkey";

-- DropForeignKey
ALTER TABLE "regulatory_obligation_control_mappings" DROP CONSTRAINT "regulatory_obligation_control_mappings_frameworkReferenceId_fke";

-- DropForeignKey
ALTER TABLE "regulatory_obligation_control_mappings" DROP CONSTRAINT "regulatory_obligation_control_mappings_obligationId_fkey";

-- DropForeignKey
ALTER TABLE "regulatory_obligation_control_mappings" DROP CONSTRAINT "regulatory_obligation_control_mappings_organizationId_fkey";

-- DropForeignKey
ALTER TABLE "regulatory_obligation_control_mappings" DROP CONSTRAINT "regulatory_obligation_control_mappings_publicationId_fkey";

-- DropForeignKey
ALTER TABLE "regulatory_obligation_control_mappings" DROP CONSTRAINT "regulatory_obligation_control_mappings_publicationVersionId_fke";

-- DropForeignKey
ALTER TABLE "regulatory_remediation_histories" DROP CONSTRAINT "regulatory_remediation_histories_organizationId_fkey";

-- DropForeignKey
ALTER TABLE "regulatory_remediation_histories" DROP CONSTRAINT "regulatory_remediation_histories_remediationTaskId_fkey";

-- DropForeignKey
ALTER TABLE "regulatory_remediation_tasks" DROP CONSTRAINT "regulatory_remediation_tasks_applicabilityId_fkey";

-- DropForeignKey
ALTER TABLE "regulatory_remediation_tasks" DROP CONSTRAINT "regulatory_remediation_tasks_assessmentId_fkey";

-- DropForeignKey
ALTER TABLE "regulatory_remediation_tasks" DROP CONSTRAINT "regulatory_remediation_tasks_complianceTaskId_fkey";

-- DropForeignKey
ALTER TABLE "regulatory_remediation_tasks" DROP CONSTRAINT "regulatory_remediation_tasks_controlId_fkey";

-- DropForeignKey
ALTER TABLE "regulatory_remediation_tasks" DROP CONSTRAINT "regulatory_remediation_tasks_mappingId_fkey";

-- DropForeignKey
ALTER TABLE "regulatory_remediation_tasks" DROP CONSTRAINT "regulatory_remediation_tasks_obligationId_fkey";

-- DropForeignKey
ALTER TABLE "regulatory_remediation_tasks" DROP CONSTRAINT "regulatory_remediation_tasks_organizationId_fkey";

-- DropForeignKey
ALTER TABLE "regulatory_remediation_tasks" DROP CONSTRAINT "regulatory_remediation_tasks_publicationId_fkey";

-- DropForeignKey
ALTER TABLE "regulatory_remediation_tasks" DROP CONSTRAINT "regulatory_remediation_tasks_publicationVersionId_fkey";

-- DropIndex
DROP INDEX "incidents_affectedAssetId_idx";

-- DropIndex
DROP INDEX "organization_framework_entitlements_frameworkId_versionId_idx";

-- DropIndex
DROP INDEX "organization_framework_entitlements_organizationId_status_idx";

-- AlterTable
ALTER TABLE "directory_group_mappings" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "directory_integration_configs" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "framework_version_publish_impacts" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "incident_actions" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "incidents" ALTER COLUMN "owner" SET NOT NULL;

-- AlterTable
ALTER TABLE "manual_source_intakes" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "organization_framework_entitlements" ALTER COLUMN "status" SET DEFAULT 'DRAFT';

-- AlterTable
ALTER TABLE "organizations" DROP COLUMN "businessActivities",
DROP COLUMN "contactEmail",
DROP COLUMN "contactPhone",
DROP COLUMN "description",
DROP COLUMN "industry",
DROP COLUMN "logoUrl",
DROP COLUMN "registeredAddress";

-- AlterTable
ALTER TABLE "policies" DROP COLUMN "expiryDate",
DROP COLUMN "policyType";

-- AlterTable
ALTER TABLE "policy_categories" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "policy_controls" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "regulatory_catalogue_entries" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "regulatory_control_gap_assessment_histories" DROP CONSTRAINT "regulatory_control_gap_assessment_histories_pkey",
ALTER COLUMN "id" SET DATA TYPE TEXT,
ALTER COLUMN "assessmentId" SET DATA TYPE TEXT,
ALTER COLUMN "organizationId" SET DATA TYPE TEXT,
ALTER COLUMN "actorId" SET DATA TYPE TEXT,
ALTER COLUMN "changedAt" SET DATA TYPE TIMESTAMP(3),
ADD CONSTRAINT "regulatory_control_gap_assessment_histories_pkey" PRIMARY KEY ("id");

-- AlterTable
ALTER TABLE "regulatory_control_gap_assessments" DROP CONSTRAINT "regulatory_control_gap_assessments_pkey",
ALTER COLUMN "id" SET DATA TYPE TEXT,
ALTER COLUMN "organizationId" SET DATA TYPE TEXT,
ALTER COLUMN "obligationId" SET DATA TYPE TEXT,
ALTER COLUMN "mappingId" SET DATA TYPE TEXT,
ALTER COLUMN "controlId" SET DATA TYPE TEXT,
ALTER COLUMN "publicationId" SET DATA TYPE TEXT,
ALTER COLUMN "publicationVersionId" SET DATA TYPE TEXT,
ALTER COLUMN "applicabilityId" SET DATA TYPE TEXT,
ALTER COLUMN "ruleMatched" SET DATA TYPE TEXT,
ALTER COLUMN "reviewedById" SET DATA TYPE TEXT,
ALTER COLUMN "reviewedAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "assessedById" SET DATA TYPE TEXT,
ALTER COLUMN "assessedAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "createdAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "updatedAt" DROP DEFAULT,
ALTER COLUMN "updatedAt" SET DATA TYPE TIMESTAMP(3),
ADD CONSTRAINT "regulatory_control_gap_assessments_pkey" PRIMARY KEY ("id");

-- AlterTable
ALTER TABLE "regulatory_obligation_control_mapping_histories" DROP CONSTRAINT "regulatory_obligation_control_mapping_histories_pkey",
ALTER COLUMN "id" SET DATA TYPE TEXT,
ALTER COLUMN "mappingId" SET DATA TYPE TEXT,
ALTER COLUMN "organizationId" SET DATA TYPE TEXT,
ALTER COLUMN "actorId" SET DATA TYPE TEXT,
ALTER COLUMN "changedAt" SET DATA TYPE TIMESTAMP(3),
ADD CONSTRAINT "regulatory_obligation_control_mapping_histories_pkey" PRIMARY KEY ("id");

-- AlterTable
ALTER TABLE "regulatory_obligation_control_mappings" DROP CONSTRAINT "regulatory_obligation_control_mappings_pkey",
ALTER COLUMN "id" SET DATA TYPE TEXT,
ALTER COLUMN "organizationId" SET DATA TYPE TEXT,
ALTER COLUMN "obligationId" SET DATA TYPE TEXT,
ALTER COLUMN "controlId" SET DATA TYPE TEXT,
ALTER COLUMN "publicationId" SET DATA TYPE TEXT,
ALTER COLUMN "publicationVersionId" SET DATA TYPE TEXT,
ALTER COLUMN "frameworkReferenceId" SET DATA TYPE TEXT,
ALTER COLUMN "ruleMatched" SET DATA TYPE TEXT,
ALTER COLUMN "suggestedById" SET DATA TYPE TEXT,
ALTER COLUMN "reviewedById" SET DATA TYPE TEXT,
ALTER COLUMN "reviewedAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "createdAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "updatedAt" DROP DEFAULT,
ALTER COLUMN "updatedAt" SET DATA TYPE TIMESTAMP(3),
ADD CONSTRAINT "regulatory_obligation_control_mappings_pkey" PRIMARY KEY ("id");

-- AlterTable
ALTER TABLE "regulatory_publications" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "regulatory_remediation_histories" DROP CONSTRAINT "regulatory_remediation_histories_pkey",
ALTER COLUMN "id" SET DATA TYPE TEXT,
ALTER COLUMN "remediationTaskId" SET DATA TYPE TEXT,
ALTER COLUMN "organizationId" SET DATA TYPE TEXT,
ALTER COLUMN "action" SET DATA TYPE TEXT,
ALTER COLUMN "actorId" SET DATA TYPE TEXT,
ALTER COLUMN "recordedAt" SET DATA TYPE TIMESTAMP(3),
ADD CONSTRAINT "regulatory_remediation_histories_pkey" PRIMARY KEY ("id");

-- AlterTable
ALTER TABLE "regulatory_remediation_tasks" DROP CONSTRAINT "regulatory_remediation_tasks_pkey",
ALTER COLUMN "id" SET DATA TYPE TEXT,
ALTER COLUMN "organizationId" SET DATA TYPE TEXT,
ALTER COLUMN "complianceTaskId" SET DATA TYPE TEXT,
ALTER COLUMN "assessmentId" SET DATA TYPE TEXT,
ALTER COLUMN "obligationId" SET DATA TYPE TEXT,
ALTER COLUMN "controlId" SET DATA TYPE TEXT,
ALTER COLUMN "mappingId" SET DATA TYPE TEXT,
ALTER COLUMN "publicationId" SET DATA TYPE TEXT,
ALTER COLUMN "publicationVersionId" SET DATA TYPE TEXT,
ALTER COLUMN "applicabilityId" SET DATA TYPE TEXT,
ALTER COLUMN "internalDueDate" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "regulatoryDeadline" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "assignedToId" SET DATA TYPE TEXT,
ALTER COLUMN "assignedById" SET DATA TYPE TEXT,
ALTER COLUMN "verifiedById" SET DATA TYPE TEXT,
ALTER COLUMN "verifiedAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "approvedById" SET DATA TYPE TEXT,
ALTER COLUMN "approvedAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "rejectedById" SET DATA TYPE TEXT,
ALTER COLUMN "rejectedAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "riskAcceptedById" SET DATA TYPE TEXT,
ALTER COLUMN "riskAcceptedAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "createdAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "updatedAt" DROP DEFAULT,
ALTER COLUMN "updatedAt" SET DATA TYPE TIMESTAMP(3),
ADD CONSTRAINT "regulatory_remediation_tasks_pkey" PRIMARY KEY ("id");

-- AlterTable
ALTER TABLE "regulatory_sources" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "vendor_assessment_actions" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "vendor_questionnaire_submissions" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "vendor_questionnaires" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- DropTable
DROP TABLE "policy_shares";

-- CreateIndex
CREATE INDEX "audit_finding_approvals_organizationId_idx" ON "audit_finding_approvals"("organizationId");

-- CreateIndex
CREATE INDEX "audit_finding_approvals_findingId_idx" ON "audit_finding_approvals"("findingId");

-- CreateIndex
CREATE INDEX "control_approvals_organizationId_idx" ON "control_approvals"("organizationId");

-- CreateIndex
CREATE INDEX "control_approvals_controlId_idx" ON "control_approvals"("controlId");

-- CreateIndex
CREATE INDEX "evidence_approvals_organizationId_idx" ON "evidence_approvals"("organizationId");

-- CreateIndex
CREATE INDEX "evidence_approvals_evidenceId_idx" ON "evidence_approvals"("evidenceId");

-- CreateIndex
CREATE INDEX "framework_versions_frameworkId_idx" ON "framework_versions"("frameworkId");

-- CreateIndex
CREATE INDEX "framework_versions_status_idx" ON "framework_versions"("status");

-- CreateIndex
CREATE INDEX "incident_approvals_organizationId_idx" ON "incident_approvals"("organizationId");

-- CreateIndex
CREATE INDEX "incident_approvals_incidentId_idx" ON "incident_approvals"("incidentId");

-- CreateIndex
CREATE INDEX "organization_framework_entitlements_organizationId_idx" ON "organization_framework_entitlements"("organizationId");

-- CreateIndex
CREATE INDEX "organization_framework_entitlements_frameworkId_idx" ON "organization_framework_entitlements"("frameworkId");

-- CreateIndex
CREATE INDEX "organization_framework_entitlements_versionId_idx" ON "organization_framework_entitlements"("versionId");

-- CreateIndex
CREATE INDEX "organization_framework_entitlements_status_idx" ON "organization_framework_entitlements"("status");

-- CreateIndex
CREATE INDEX "policy_approvals_organizationId_idx" ON "policy_approvals"("organizationId");

-- CreateIndex
CREATE INDEX "policy_approvals_policyId_idx" ON "policy_approvals"("policyId");

-- CreateIndex
CREATE INDEX "policy_exception_approvals_organizationId_idx" ON "policy_exception_approvals"("organizationId");

-- CreateIndex
CREATE INDEX "policy_exception_approvals_policyExceptionId_idx" ON "policy_exception_approvals"("policyExceptionId");

-- CreateIndex
DROP INDEX IF EXISTS "regulatory_publications_sourceId_externalId_key"; CREATE UNIQUE INDEX "regulatory_publications_sourceId_externalId_key" ON "regulatory_publications"("sourceId", "externalId");

-- CreateIndex
CREATE INDEX "risk_approvals_organizationId_idx" ON "risk_approvals"("organizationId");

-- CreateIndex
CREATE INDEX "risk_approvals_riskId_idx" ON "risk_approvals"("riskId");

-- CreateIndex
CREATE INDEX "vendor_assessment_approvals_organizationId_idx" ON "vendor_assessment_approvals"("organizationId");

-- CreateIndex
CREATE INDEX "vendor_assessment_approvals_vendorAssessmentId_idx" ON "vendor_assessment_approvals"("vendorAssessmentId");

-- CreateIndex
CREATE INDEX "vulnerability_approvals_organizationId_idx" ON "vulnerability_approvals"("organizationId");

-- CreateIndex
CREATE INDEX "vulnerability_approvals_vulnerabilityId_idx" ON "vulnerability_approvals"("vulnerabilityId");

-- AddForeignKey
ALTER TABLE "framework_versions" ADD CONSTRAINT "framework_versions_frameworkId_fkey" FOREIGN KEY ("frameworkId") REFERENCES "frameworks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organization_framework_entitlements" ADD CONSTRAINT "organization_framework_entitlements_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "control_framework_mappings" ADD CONSTRAINT "control_framework_mappings_frameworkClauseId_fkey" FOREIGN KEY ("frameworkClauseId") REFERENCES "framework_clauses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_obligation_control_mappings" ADD CONSTRAINT "regulatory_obligation_control_mappings_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_obligation_control_mappings" ADD CONSTRAINT "regulatory_obligation_control_mappings_obligationId_fkey" FOREIGN KEY ("obligationId") REFERENCES "regulatory_obligations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_obligation_control_mappings" ADD CONSTRAINT "regulatory_obligation_control_mappings_controlId_fkey" FOREIGN KEY ("controlId") REFERENCES "controls"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_obligation_control_mappings" ADD CONSTRAINT "regulatory_obligation_control_mappings_publicationId_fkey" FOREIGN KEY ("publicationId") REFERENCES "regulatory_publications"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_obligation_control_mappings" ADD CONSTRAINT "regulatory_obligation_control_mappings_publicationVersionI_fkey" FOREIGN KEY ("publicationVersionId") REFERENCES "regulatory_publication_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_obligation_control_mappings" ADD CONSTRAINT "regulatory_obligation_control_mappings_frameworkReferenceI_fkey" FOREIGN KEY ("frameworkReferenceId") REFERENCES "framework_references"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_obligation_control_mapping_histories" ADD CONSTRAINT "regulatory_obligation_control_mapping_histories_mappingId_fkey" FOREIGN KEY ("mappingId") REFERENCES "regulatory_obligation_control_mappings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_obligation_control_mapping_histories" ADD CONSTRAINT "regulatory_obligation_control_mapping_histories_organizati_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_control_gap_assessments" ADD CONSTRAINT "regulatory_control_gap_assessments_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_control_gap_assessments" ADD CONSTRAINT "regulatory_control_gap_assessments_obligationId_fkey" FOREIGN KEY ("obligationId") REFERENCES "regulatory_obligations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_control_gap_assessments" ADD CONSTRAINT "regulatory_control_gap_assessments_mappingId_fkey" FOREIGN KEY ("mappingId") REFERENCES "regulatory_obligation_control_mappings"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_control_gap_assessments" ADD CONSTRAINT "regulatory_control_gap_assessments_controlId_fkey" FOREIGN KEY ("controlId") REFERENCES "controls"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_control_gap_assessments" ADD CONSTRAINT "regulatory_control_gap_assessments_publicationId_fkey" FOREIGN KEY ("publicationId") REFERENCES "regulatory_publications"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_control_gap_assessments" ADD CONSTRAINT "regulatory_control_gap_assessments_publicationVersionId_fkey" FOREIGN KEY ("publicationVersionId") REFERENCES "regulatory_publication_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_control_gap_assessments" ADD CONSTRAINT "regulatory_control_gap_assessments_applicabilityId_fkey" FOREIGN KEY ("applicabilityId") REFERENCES "regulatory_applicability_assessments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_control_gap_assessment_histories" ADD CONSTRAINT "regulatory_control_gap_assessment_histories_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "regulatory_control_gap_assessments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_control_gap_assessment_histories" ADD CONSTRAINT "regulatory_control_gap_assessment_histories_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_remediation_tasks" ADD CONSTRAINT "regulatory_remediation_tasks_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_remediation_tasks" ADD CONSTRAINT "regulatory_remediation_tasks_complianceTaskId_fkey" FOREIGN KEY ("complianceTaskId") REFERENCES "compliance_tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_remediation_tasks" ADD CONSTRAINT "regulatory_remediation_tasks_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "regulatory_control_gap_assessments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_remediation_tasks" ADD CONSTRAINT "regulatory_remediation_tasks_obligationId_fkey" FOREIGN KEY ("obligationId") REFERENCES "regulatory_obligations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_remediation_tasks" ADD CONSTRAINT "regulatory_remediation_tasks_controlId_fkey" FOREIGN KEY ("controlId") REFERENCES "controls"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_remediation_tasks" ADD CONSTRAINT "regulatory_remediation_tasks_mappingId_fkey" FOREIGN KEY ("mappingId") REFERENCES "regulatory_obligation_control_mappings"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_remediation_tasks" ADD CONSTRAINT "regulatory_remediation_tasks_publicationId_fkey" FOREIGN KEY ("publicationId") REFERENCES "regulatory_publications"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_remediation_tasks" ADD CONSTRAINT "regulatory_remediation_tasks_publicationVersionId_fkey" FOREIGN KEY ("publicationVersionId") REFERENCES "regulatory_publication_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_remediation_tasks" ADD CONSTRAINT "regulatory_remediation_tasks_applicabilityId_fkey" FOREIGN KEY ("applicabilityId") REFERENCES "regulatory_applicability_assessments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_remediation_histories" ADD CONSTRAINT "regulatory_remediation_histories_remediationTaskId_fkey" FOREIGN KEY ("remediationTaskId") REFERENCES "regulatory_remediation_tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_remediation_histories" ADD CONSTRAINT "regulatory_remediation_histories_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RenameIndex
ALTER INDEX "evidence_framework_references_evidenceId_frameworkReferenceId_k" RENAME TO "evidence_framework_references_evidenceId_frameworkReference_key";

-- RenameIndex
ALTER INDEX "framework_version_publish_impacts_frameworkId_frameworkVersionI" RENAME TO "framework_version_publish_impacts_frameworkId_frameworkVers_idx";

-- RenameIndex
ALTER INDEX "organization_framework_entitlements_organizationId_frameworkId_" RENAME TO "organization_framework_entitlements_organizationId_framewor_key";

-- RenameIndex
ALTER INDEX "organization_service_override_projections_organizationId_capabi" RENAME TO "organization_service_override_projections_organizationId_ca_key";

-- RenameIndex
ALTER INDEX "policy_exception_approvals_policyExceptionId_approvalInstanceId" RENAME TO "policy_exception_approvals_policyExceptionId_approvalInstan_key";

-- RenameIndex
ALTER INDEX "regulatory_applicability_assessments_organizationId_obligationI" RENAME TO "regulatory_applicability_assessments_organizationId_obligat_key";

-- RenameIndex
ALTER INDEX "regulatory_control_gap_assessments_organizationId_obligationId_" RENAME TO "regulatory_control_gap_assessments_organizationId_obligatio_key";

-- RenameIndex
ALTER INDEX "regulatory_obligation_control_mapping_histories_organizationId_" RENAME TO "regulatory_obligation_control_mapping_histories_organizatio_idx";

-- RenameIndex
ALTER INDEX "regulatory_obligation_control_mappings_organizationId_obligatio" RENAME TO "regulatory_obligation_control_mappings_organizationId_oblig_key";

-- RenameIndex
ALTER INDEX "vendor_assessment_approvals_vendorAssessmentId_approvalInstance" RENAME TO "vendor_assessment_approvals_vendorAssessmentId_approvalInst_key";


CREATE POLICY "regulatory_control_gap_assessment_histories_tenant_isolation" ON "regulatory_control_gap_assessment_histories"
    FOR ALL USING ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')))
    WITH CHECK ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')));
CREATE POLICY "regulatory_control_gap_assessments_tenant_isolation" ON "regulatory_control_gap_assessments"
    FOR ALL USING ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')))
    WITH CHECK ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')));
CREATE POLICY "regulatory_obligation_control_mapping_histories_tenant_isolation" ON "regulatory_obligation_control_mapping_histories"
    FOR ALL USING ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')))
    WITH CHECK ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')));
CREATE POLICY "regulatory_obligation_control_mappings_tenant_isolation" ON "regulatory_obligation_control_mappings"
    FOR ALL USING ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')))
    WITH CHECK ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')));
CREATE POLICY "regulatory_remediation_histories_tenant_isolation" ON "regulatory_remediation_histories"
    FOR ALL USING ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')))
    WITH CHECK ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')));
CREATE POLICY "regulatory_remediation_tasks_tenant_isolation" ON "regulatory_remediation_tasks"
    FOR ALL USING ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')))
    WITH CHECK ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')));