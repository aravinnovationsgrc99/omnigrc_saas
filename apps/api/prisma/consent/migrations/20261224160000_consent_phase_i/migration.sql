-- CMP Phase I: DSR System Fan-Out Actions (Tenant RLS)

CREATE TABLE "consent_dsr_system_actions" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "dsrId" TEXT NOT NULL,
    "assetId" TEXT,
    "systemName" TEXT NOT NULL,
    "purposeCodes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "assignee" TEXT,
    "slaHours" INTEGER NOT NULL DEFAULT 24,
    "slaDueAt" TIMESTAMP(3) NOT NULL,
    "slaTaskId" TEXT,
    "slaRiskId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "acknowledgementNote" TEXT,
    "evidenceId" TEXT,
    "acknowledgedById" TEXT,
    "acknowledgedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "consent_dsr_system_actions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "consent_dsr_system_actions_organizationId_dsrId_idx" ON "consent_dsr_system_actions"("organizationId", "dsrId");
CREATE INDEX "consent_dsr_system_actions_organizationId_status_slaDueAt_idx" ON "consent_dsr_system_actions"("organizationId", "status", "slaDueAt");

ALTER TABLE "consent_dsr_system_actions" ADD CONSTRAINT "consent_dsr_system_actions_dsrId_fkey" FOREIGN KEY ("dsrId") REFERENCES "consent_dsr_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "consent_dsr_system_actions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "consent_dsr_system_actions" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "consent_dsr_system_actions_tenant_isolation" ON "consent_dsr_system_actions";
CREATE POLICY "consent_dsr_system_actions_tenant_isolation"
  ON "consent_dsr_system_actions"
  USING ("organizationId"::text = current_setting('app.current_tenant', true))
  WITH CHECK ("organizationId"::text = current_setting('app.current_tenant', true));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'omnigrc_consent_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "consent_dsr_system_actions" TO omnigrc_consent_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'omnigrc_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "consent_dsr_system_actions" TO omnigrc_app;
  END IF;
END $$;
