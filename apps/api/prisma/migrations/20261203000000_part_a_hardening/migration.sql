-- Part A Hardening: Additive columns for entitlement license lineage and server-side publish-impact rollback records.

ALTER TABLE "organization_framework_entitlements"
  ADD COLUMN IF NOT EXISTS "licenseId" TEXT;

CREATE TABLE IF NOT EXISTS "framework_version_publish_impacts" (
  "id" TEXT NOT NULL,
  "frameworkId" TEXT NOT NULL,
  "frameworkVersionId" TEXT NOT NULL,
  "previousVersionId" TEXT,
  "status" TEXT NOT NULL DEFAULT 'PREVIEWED',
  "previewChecksum" TEXT NOT NULL,
  "previewedAt" TIMESTAMP(3),
  "publishedAt" TIMESTAMP(3),
  "rolledBackAt" TIMESTAMP(3),
  "carryEntitlements" BOOLEAN NOT NULL DEFAULT true,
  "impactedRecordsJson" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "framework_version_publish_impacts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "framework_version_publish_impacts_frameworkVersionId_status_key"
  ON "framework_version_publish_impacts"("frameworkVersionId", "status");

CREATE INDEX IF NOT EXISTS "framework_version_publish_impacts_frameworkId_frameworkVersionI_idx"
  ON "framework_version_publish_impacts"("frameworkId", "frameworkVersionId");

CREATE INDEX IF NOT EXISTS "framework_version_publish_impacts_status_idx"
  ON "framework_version_publish_impacts"("status");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'framework_version_publish_impacts_frameworkVersionId_fkey'
  ) THEN
    ALTER TABLE "framework_version_publish_impacts"
      ADD CONSTRAINT "framework_version_publish_impacts_frameworkVersionId_fkey"
      FOREIGN KEY ("frameworkVersionId")
      REFERENCES "framework_versions"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END
$$;
