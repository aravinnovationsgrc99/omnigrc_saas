-- CMP Phase F: Tenant-configurable PII guard mode for externalRef (OFF | WARN | REJECT)
ALTER TABLE "consent"."consent_org_settings"
  ADD COLUMN IF NOT EXISTS "externalRefPiiMode" TEXT NOT NULL DEFAULT 'WARN';
