-- Additive reconciliation of framework/entitlement columns and indexes that exist in schema.prisma
-- so fresh databases migrated via `prisma migrate deploy` match the Prisma schema cleanly.

ALTER TABLE "organization_framework_entitlements"
  ADD COLUMN IF NOT EXISTS "provenance" JSONB;

ALTER TABLE "framework_references"
  ADD COLUMN IF NOT EXISTS "normativeText" TEXT,
  ADD COLUMN IF NOT EXISTS "sortOrder" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "control_framework_mappings"
  ADD COLUMN IF NOT EXISTS "frameworkReferenceId" TEXT;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'control_framework_mappings'
      AND column_name = 'frameworkClauseId'
      AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE "control_framework_mappings"
      ALTER COLUMN "frameworkClauseId" DROP NOT NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "control_framework_mappings_frameworkReferenceId_idx"
  ON "control_framework_mappings"("frameworkReferenceId");

CREATE UNIQUE INDEX IF NOT EXISTS "control_framework_mappings_controlId_frameworkReferenceId_key"
  ON "control_framework_mappings"("controlId", "frameworkReferenceId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'control_framework_mappings_frameworkReferenceId_fkey'
  ) THEN
    ALTER TABLE "control_framework_mappings"
      ADD CONSTRAINT "control_framework_mappings_frameworkReferenceId_fkey"
      FOREIGN KEY ("frameworkReferenceId")
      REFERENCES "framework_references"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
