-- CMP Phase E: Branding, languages, and preference link lifetime policy
ALTER TABLE "consent"."consent_org_settings"
  ADD COLUMN IF NOT EXISTS "defaultLinkTtlDays" INTEGER NOT NULL DEFAULT 30,
  ADD COLUMN IF NOT EXISTS "branding" JSONB,
  ADD COLUMN IF NOT EXISTS "supportedLanguages" TEXT[] NOT NULL DEFAULT ARRAY['en', 'hi']::TEXT[];
