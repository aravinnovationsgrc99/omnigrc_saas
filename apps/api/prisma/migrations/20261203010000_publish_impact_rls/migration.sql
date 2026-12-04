-- Part A Closeout: Lock down server-only FrameworkVersionPublishImpact table
-- 1. Deny-by-default table privileges for non-owner / tenant application roles
REVOKE ALL ON TABLE "framework_version_publish_impacts" FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'omnigrc_app') THEN
    REVOKE ALL ON TABLE "framework_version_publish_impacts" FROM omnigrc_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE "framework_version_publish_impacts" FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE "framework_version_publish_impacts" FROM anon;
  END IF;
END $$;

-- 2. Enable and Force Row-Level Security so tenant sessions (with app.current_tenant
--    or app.current_organization_id set) and non-system queries cannot read or mutate rows.
ALTER TABLE "framework_version_publish_impacts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "framework_version_publish_impacts" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "framework_version_publish_impacts_system_only" ON "framework_version_publish_impacts";
CREATE POLICY "framework_version_publish_impacts_system_only"
  ON "framework_version_publish_impacts"
  AS PERMISSIVE FOR ALL
  USING (
    COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), '') = ''
    AND COALESCE(NULLIF(current_setting('app.current_organization_id', true), ''), '') = ''
  )
  WITH CHECK (
    COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), '') = ''
    AND COALESCE(NULLIF(current_setting('app.current_organization_id', true), ''), '') = ''
  );
