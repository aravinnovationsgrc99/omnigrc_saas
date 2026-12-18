-- AlterTable
ALTER TABLE "system_license_state"
  ADD COLUMN IF NOT EXISTS "everLicensedCapabilities" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "consentLapsedAt" TIMESTAMP(3);

-- Backfill everLicensedCapabilities from existing stored signed artifacts so historical grants are preserved.
UPDATE "system_license_state"
SET "everLicensedCapabilities" = ARRAY(
  SELECT DISTINCT regexp_replace(e->>'code', '^service:', '')
  FROM jsonb_array_elements(COALESCE("signedArtifactJson"->'payload'->'entitlements', '[]'::jsonb)) AS e
  WHERE (e->>'code') LIKE 'service:%'
    AND COALESCE((e->>'enabled')::boolean, true) = true
)
WHERE COALESCE(array_length("everLicensedCapabilities", 1), 0) = 0;
