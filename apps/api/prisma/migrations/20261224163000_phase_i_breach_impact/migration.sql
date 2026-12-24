-- CMP Phase I: Privacy Breach Impact Assessment, Notification Checklist & Decision Log (Tenant RLS)

CREATE TABLE "incident_breach_assessments" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "incidentId" TEXT NOT NULL,
    "affectedAssetIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "affectedElementIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "affectedSubjectRefs" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "subjectCount" INTEGER NOT NULL DEFAULT 0,
    "matchedSubjectCount" INTEGER NOT NULL DEFAULT 0,
    "minorCount" INTEGER NOT NULL DEFAULT 0,
    "crossBorderElementCount" INTEGER NOT NULL DEFAULT 0,
    "byPurpose" JSONB NOT NULL DEFAULT '{}',
    "byConsentState" JSONB NOT NULL DEFAULT '{}',
    "bySensitivity" JSONB NOT NULL DEFAULT '{}',
    "severityScore" INTEGER NOT NULL DEFAULT 0,
    "severityBand" TEXT NOT NULL DEFAULT 'LOW',
    "severityFormula" TEXT NOT NULL,
    "boardDetailedHours" INTEGER NOT NULL DEFAULT 72,
    "assessedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notes" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "incident_breach_assessments_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "breach_notification_checklist_items" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "assessmentId" TEXT NOT NULL,
    "itemType" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "deadlineAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "complianceTaskId" TEXT,
    "completedAt" TIMESTAMP(3),
    "completedById" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "breach_notification_checklist_items_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "breach_decision_logs" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "assessmentId" TEXT NOT NULL,
    "notifyDecision" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "counselName" TEXT,
    "requesterId" TEXT NOT NULL,
    "approvalInstanceId" TEXT,
    "approvalStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "approverId" TEXT,
    "approverName" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "breach_decision_logs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "incident_breach_assessments_incidentId_key" ON "incident_breach_assessments"("incidentId");
CREATE INDEX "incident_breach_assessments_organizationId_idx" ON "incident_breach_assessments"("organizationId");
CREATE INDEX "breach_notification_checklist_items_organizationId_idx" ON "breach_notification_checklist_items"("organizationId");
CREATE INDEX "breach_notification_checklist_items_assessmentId_idx" ON "breach_notification_checklist_items"("assessmentId");
CREATE INDEX "breach_decision_logs_organizationId_idx" ON "breach_decision_logs"("organizationId");
CREATE INDEX "breach_decision_logs_assessmentId_idx" ON "breach_decision_logs"("assessmentId");

ALTER TABLE "incident_breach_assessments" ADD CONSTRAINT "incident_breach_assessments_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "incident_breach_assessments" ADD CONSTRAINT "incident_breach_assessments_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "incidents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "breach_notification_checklist_items" ADD CONSTRAINT "breach_notification_checklist_items_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "breach_notification_checklist_items" ADD CONSTRAINT "breach_notification_checklist_items_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "incident_breach_assessments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "breach_decision_logs" ADD CONSTRAINT "breach_decision_logs_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "breach_decision_logs" ADD CONSTRAINT "breach_decision_logs_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "incident_breach_assessments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

DO $$
DECLARE
  tbl text;
  phase_i_tables text[] := ARRAY[
    'incident_breach_assessments',
    'breach_notification_checklist_items',
    'breach_decision_logs'
  ];
BEGIN
  FOREACH tbl IN ARRAY phase_i_tables LOOP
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
