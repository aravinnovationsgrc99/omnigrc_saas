CREATE OR REPLACE FUNCTION is_consent_origin_allowlisted(p_origin text)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = consent, pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM "consent_api_keys" k
    WHERE k."status" = 'ACTIVE'
      AND k."type" = 'PUBLISHABLE'
      AND (
        rtrim(p_origin, '/') = ANY(k."allowedOrigins")
        OR '*' = ANY(k."allowedOrigins")
      )
  );
$$;

DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['omnigrc_app', 'omnigrc_consent_app'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %I.is_consent_origin_allowlisted(text) TO %I', current_schema(), r);
    END IF;
  END LOOP;
END $$;
