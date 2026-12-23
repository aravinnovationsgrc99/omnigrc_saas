-- Phase D: Consent expiry, notice re-consent, DSR workflow, notice approval

-- Extend enums for D3 DSR
ALTER TYPE "DsrType" ADD VALUE IF NOT EXISTS 'NOMINATION';
ALTER TYPE "DsrStatus" ADD VALUE IF NOT EXISTS 'RECEIVED';
ALTER TYPE "DsrStatus" ADD VALUE IF NOT EXISTS 'VERIFYING';
ALTER TYPE "DsrStatus" ADD VALUE IF NOT EXISTS 'RESPONDED';
ALTER TYPE "DsrStatus" ADD VALUE IF NOT EXISTS 'CLOSED';

-- D1: Nullable consentValidityDays on purposes
ALTER TABLE "purposes"
  ADD COLUMN IF NOT EXISTS "consentValidityDays" INTEGER;

-- D2 & D4: Notice materialChange / grace / approval tracking
ALTER TABLE "notices"
  ADD COLUMN IF NOT EXISTS "materialChange" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "reconsentGraceDays" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "reconsentEffectiveAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "approvalInstanceId" TEXT,
  ADD COLUMN IF NOT EXISTS "approvalStatus" TEXT;

-- D2: ConsentState re-consent state
ALTER TABLE "consent_states"
  ADD COLUMN IF NOT EXISTS "requiresReconsent" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "reconsentDueAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "reconsentNoticeId" TEXT,
  ADD COLUMN IF NOT EXISTS "reconsentNoticeVersion" INTEGER;

CREATE INDEX IF NOT EXISTS "consent_states_organizationId_requiresReconsent_idx"
  ON "consent_states"("organizationId", "requiresReconsent");

-- D3: DSR verification, linked events, response export
ALTER TABLE "consent_dsr_requests"
  ADD COLUMN IF NOT EXISTS "verifiedByUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "verificationMethod" TEXT,
  ADD COLUMN IF NOT EXISTS "verifiedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "linkedEventIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "responseExportId" TEXT;

-- D3 & D4: Per-type DSR due days, response templates (empty default), notice approval setting
ALTER TABLE "consent_org_settings"
  ADD COLUMN IF NOT EXISTS "dsrDueDaysByType" JSONB,
  ADD COLUMN IF NOT EXISTS "dsrResponseTemplates" JSONB,
  ADD COLUMN IF NOT EXISTS "noticeApprovalRequired" BOOLEAN NOT NULL DEFAULT false;
