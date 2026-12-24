-- CMP Phase K: PRIVACY_OFFICER role, OIDC SSO config/state, TOTP MFA fields, and Refresh Token Sessions

ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'PRIVACY_OFFICER';

ALTER TABLE "organizations"
  ADD COLUMN IF NOT EXISTS "requireMfaForPrivileged" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "sessionIdleTimeoutMinutes" INTEGER NOT NULL DEFAULT 480;

ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "mfaEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "mfaSecretEncrypted" TEXT,
  ADD COLUMN IF NOT EXISTS "mfaRecoveryHashes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "mfaEnrolledAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "authSource" TEXT NOT NULL DEFAULT 'LOCAL',
  ADD COLUMN IF NOT EXISTS "isBreakGlassAdmin" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "oidc_configs" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "discoveryUrl" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "clientSecretEncrypted" TEXT NOT NULL,
  "allowedEmailDomains" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "groupToRoleMapping" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "defaultRole" "Role" NOT NULL DEFAULT 'EXTERNAL_AUDITOR',
  "autoProvision" BOOLEAN NOT NULL DEFAULT false,
  "enforceSso" BOOLEAN NOT NULL DEFAULT false,
  "breakGlassAdminEmail" TEXT,
  "issuer" TEXT,
  "authorizationEndpoint" TEXT,
  "tokenEndpoint" TEXT,
  "jwksUri" TEXT,
  "updatedById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "oidc_configs_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "oidc_configs_organizationId_key" ON "oidc_configs"("organizationId");
ALTER TABLE "oidc_configs" ADD CONSTRAINT "oidc_configs_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "oidc_auth_states" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "nonce" TEXT NOT NULL,
  "codeVerifier" TEXT NOT NULL,
  "redirectUri" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "consumedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "oidc_auth_states_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "oidc_auth_states_state_key" ON "oidc_auth_states"("state");
CREATE INDEX IF NOT EXISTS "oidc_auth_states_organizationId_idx" ON "oidc_auth_states"("organizationId");
CREATE INDEX IF NOT EXISTS "oidc_auth_states_expiresAt_idx" ON "oidc_auth_states"("expiresAt");

CREATE TABLE IF NOT EXISTS "refresh_token_sessions" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "familyId" TEXT NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "authMethod" TEXT NOT NULL DEFAULT 'PASSWORD',
  "lastActivityAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "revokedAt" TIMESTAMP(3),
  "replacedById" TEXT,
  "ipPrefix" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "refresh_token_sessions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "refresh_token_sessions_tokenHash_key" ON "refresh_token_sessions"("tokenHash");
CREATE INDEX IF NOT EXISTS "refresh_token_sessions_organizationId_userId_idx" ON "refresh_token_sessions"("organizationId", "userId");
CREATE INDEX IF NOT EXISTS "refresh_token_sessions_familyId_idx" ON "refresh_token_sessions"("familyId");
ALTER TABLE "refresh_token_sessions" ADD CONSTRAINT "refresh_token_sessions_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

DO $$
DECLARE
  tbl text;
  phase_k_tables text[] := ARRAY[
    'oidc_configs',
    'oidc_auth_states',
    'refresh_token_sessions'
  ];
BEGIN
  FOREACH tbl IN ARRAY phase_k_tables LOOP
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

CREATE OR REPLACE FUNCTION public.lookup_oidc_state_org(p_state text)
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT "organizationId" FROM public.oidc_auth_states WHERE state = p_state LIMIT 1;
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'omnigrc_app') THEN
    GRANT EXECUTE ON FUNCTION public.lookup_oidc_state_org(text) TO omnigrc_app;
  END IF;
END $$;
