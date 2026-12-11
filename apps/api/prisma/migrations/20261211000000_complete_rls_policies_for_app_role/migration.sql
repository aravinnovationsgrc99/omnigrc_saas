-- Path A Hardening: Complete RLS policies for dedicated least-privilege runtime role (omnigrc_app)
-- 1. Global / shared / auth-bootstrap tables: keep RLS enabled (so anon/authenticated remain denied)
--    and grant explicit policy access to omnigrc_app when that role exists.
DO $$
DECLARE
  tbl text;
  global_tables text[] := ARRAY[
    'frameworks',
    'framework_versions',
    'framework_clauses',
    'framework_references',
    'global_service_state_projections',
    'organizations',
    'regulatory_catalogue_entries',
    'regulatory_publication_versions',
    'regulatory_publications',
    'regulatory_sources'
  ];
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'omnigrc_app') THEN
    FOREACH tbl IN ARRAY global_tables LOOP
      EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
      EXECUTE format('DROP POLICY IF EXISTS %I ON %I', tbl || '_omnigrc_app_access', tbl);
      EXECUTE format(
        'CREATE POLICY %I ON %I AS PERMISSIVE FOR ALL TO omnigrc_app USING (true) WITH CHECK (true)',
        tbl || '_omnigrc_app_access',
        tbl
      );
    END LOOP;
  END IF;
END $$;

-- 2. Tenant-scoped tables previously missing explicit tenant_isolation policies
DO $$
DECLARE
  tbl text;
  tenant_tables text[] := ARRAY[
    'audit_finding_verification_histories',
    'directory_group_mappings',
    'directory_integration_configs',
    'directory_sync_logs',
    'policy_controls',
    'vendor_import_batches'
  ];
BEGIN
  FOREACH tbl IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', tbl || '_tenant_isolation', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON %I AS PERMISSIVE FOR ALL USING ("organizationId"::text = COALESCE(NULLIF(current_setting(''app.current_tenant'', true), ''''), NULLIF(current_setting(''app.current_organization_id'', true), ''''))) WITH CHECK ("organizationId"::text = COALESCE(NULLIF(current_setting(''app.current_tenant'', true), ''''), NULLIF(current_setting(''app.current_organization_id'', true), '''')))',
      tbl || '_tenant_isolation',
      tbl
    );
  END LOOP;
END $$;

-- 3. Narrow SECURITY DEFINER lookups returning ONLY organizationId so pre-tenant auth flows
--    can establish app.current_tenant without relaxing FORCE RLS on users or invitations.
CREATE OR REPLACE FUNCTION public.lookup_user_org_for_login(p_email text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT "organizationId"::text
  FROM "users"
  WHERE LOWER("email") = LOWER(TRIM(p_email))
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.lookup_user_org_for_refresh(p_user_id text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT "organizationId"::text
  FROM "users"
  WHERE "id"::text = p_user_id
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.lookup_invitation_org_for_token(p_token_hash text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT "organizationId"::text
  FROM "invitations"
  WHERE "tokenHash" = p_token_hash
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.lookup_user_org_for_login(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.lookup_user_org_for_refresh(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.lookup_invitation_org_for_token(text) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'omnigrc_app') THEN
    GRANT EXECUTE ON FUNCTION public.lookup_user_org_for_login(text) TO omnigrc_app;
    GRANT EXECUTE ON FUNCTION public.lookup_user_org_for_refresh(text) TO omnigrc_app;
    GRANT EXECUTE ON FUNCTION public.lookup_invitation_org_for_token(text) TO omnigrc_app;
  END IF;
END $$;
