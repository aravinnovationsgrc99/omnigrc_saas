-- Stage 2 Part A: Additive FrameworkVersion source-stamp, lineage, and ControlFrameworkMapping review queue fields
-- Additive-only migration (safe forward-only execution).

-- 1. Add NEEDS_REVIEW to MappingStatus enum
ALTER TYPE "MappingStatus" ADD VALUE IF NOT EXISTS 'NEEDS_REVIEW';

-- 2. Add source-stamp and supersession lineage columns to framework_versions
ALTER TABLE "framework_versions"
  ADD COLUMN IF NOT EXISTS "sourceUrl" TEXT,
  ADD COLUMN IF NOT EXISTS "retrievedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "verifiedById" TEXT,
  ADD COLUMN IF NOT EXISTS "verifiedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "checksum" TEXT,
  ADD COLUMN IF NOT EXISTS "supersedesVersionId" TEXT;

CREATE INDEX IF NOT EXISTS "framework_versions_supersedesVersionId_idx"
  ON "framework_versions"("supersedesVersionId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'framework_versions_supersedesVersionId_fkey'
  ) THEN
    ALTER TABLE "framework_versions"
      ADD CONSTRAINT "framework_versions_supersedesVersionId_fkey"
      FOREIGN KEY ("supersedesVersionId")
      REFERENCES "framework_versions"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END
$$;

-- 3. Add review flagging metadata columns to control_framework_mappings
ALTER TABLE "control_framework_mappings"
  ADD COLUMN IF NOT EXISTS "reviewReason" TEXT,
  ADD COLUMN IF NOT EXISTS "reviewFlaggedAt" TIMESTAMP(3);
