-- CreateEnum
CREATE TYPE "OutboxStatus" AS ENUM ('PENDING', 'SENT', 'FAILED');
CREATE TYPE "ConsentApiKeyType" AS ENUM ('PUBLISHABLE', 'SECRET');
CREATE TYPE "ConsentApiKeyStatus" AS ENUM ('ACTIVE', 'REVOKED');

-- Add seq to consent_events and backfill deterministically
ALTER TABLE "consent_events" ADD COLUMN "seq" INTEGER;

WITH numbered AS (
  SELECT "id", ROW_NUMBER() OVER (PARTITION BY "subjectId" ORDER BY "recordedAt" ASC, "id" ASC) AS rn
  FROM "consent_events"
)
UPDATE "consent_events" ce
SET "seq" = numbered.rn
FROM numbered
WHERE ce."id" = numbered."id";

ALTER TABLE "consent_events" ALTER COLUMN "seq" SET NOT NULL;
CREATE UNIQUE INDEX "consent_events_subjectId_seq_key" ON "consent_events"("subjectId", "seq");
CREATE INDEX "consent_events_organizationId_subjectId_seq_idx" ON "consent_events"("organizationId", "subjectId", "seq");

-- CreateTable consent_audit_outbox
CREATE TABLE "consent_audit_outbox" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "metadata" JSONB NOT NULL,
    "status" "OutboxStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "consent_audit_outbox_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "consent_audit_outbox_organizationId_status_nextAttemptAt_idx" ON "consent_audit_outbox"("organizationId", "status", "nextAttemptAt");

-- CreateTable consent_api_keys
CREATE TABLE "consent_api_keys" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "ConsentApiKeyType" NOT NULL,
    "prefix" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "allowedOrigins" TEXT[],
    "rateLimitPerMin" INTEGER NOT NULL DEFAULT 120,
    "status" "ConsentApiKeyStatus" NOT NULL DEFAULT 'ACTIVE',
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "consent_api_keys_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "consent_api_keys_keyHash_key" ON "consent_api_keys"("keyHash");
CREATE INDEX "consent_api_keys_organizationId_type_status_idx" ON "consent_api_keys"("organizationId", "type", "status");

-- CreateTable consent_token_nonces
CREATE TABLE "consent_token_nonces" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "nonce" TEXT NOT NULL,
    "subjectRef" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "consent_token_nonces_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "consent_token_nonces_organizationId_nonce_key" ON "consent_token_nonces"("organizationId", "nonce");
CREATE INDEX "consent_token_nonces_expiresAt_idx" ON "consent_token_nonces"("expiresAt");

-- Row-Level Security on new tables
ALTER TABLE "consent_audit_outbox" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "consent_audit_outbox" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "consent_audit_outbox_tenant_isolation" ON "consent_audit_outbox";
CREATE POLICY "consent_audit_outbox_tenant_isolation" ON "consent_audit_outbox"
AS PERMISSIVE FOR ALL
USING ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')))
WITH CHECK ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')));

ALTER TABLE "consent_api_keys" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "consent_api_keys" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "consent_api_keys_tenant_isolation" ON "consent_api_keys";
CREATE POLICY "consent_api_keys_tenant_isolation" ON "consent_api_keys"
AS PERMISSIVE FOR ALL
USING ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')))
WITH CHECK ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')));

ALTER TABLE "consent_token_nonces" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "consent_token_nonces" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "consent_token_nonces_tenant_isolation" ON "consent_token_nonces";
CREATE POLICY "consent_token_nonces_tenant_isolation" ON "consent_token_nonces"
AS PERMISSIVE FOR ALL
USING ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')))
WITH CHECK ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')));

-- Helper function to authenticate API key hash without disabling FORCE RLS on table reads
CREATE OR REPLACE FUNCTION resolve_active_consent_api_key(p_key_hash text)
RETURNS TABLE (
  "id" text,
  "organizationId" text,
  "type" text,
  "allowedOrigins" text[],
  "rateLimitPerMin" integer,
  "status" text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = consent, pg_catalog
AS $$
  SELECT k."id", k."organizationId", k."type"::text, k."allowedOrigins", k."rateLimitPerMin", k."status"::text
  FROM "consent_api_keys" k
  WHERE k."keyHash" = p_key_hash
    AND k."status" = 'ACTIVE'
  LIMIT 1;
$$;

-- Least-privilege runtime role grants
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['omnigrc_app', 'omnigrc_consent_app'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I', current_schema(), r);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I.purposes, %I.notices, %I.subjects, %I.consent_states, %I.consent_audit_outbox, %I.consent_api_keys, %I.consent_token_nonces TO %I',
        current_schema(), current_schema(), current_schema(), current_schema(), current_schema(), current_schema(), current_schema(), r);
      EXECUTE format('GRANT SELECT, INSERT ON TABLE %I.consent_events TO %I', current_schema(), r);
      EXECUTE format('REVOKE UPDATE, DELETE ON TABLE %I.consent_events FROM %I', current_schema(), r);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %I.resolve_active_consent_api_key(text) TO %I', current_schema(), r);
    END IF;
  END LOOP;
END $$;
