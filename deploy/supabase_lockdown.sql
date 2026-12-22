-- LOCALPulse 003: lock the schema down for hosted Postgres (Supabase).
-- Supabase exposes the public schema over its REST API (PostgREST) to the
-- anon and authenticated roles, and grants them table access by default.
-- LOCALPulse never uses that API (the backend talks SQL as localpulse_app),
-- so those roles get nothing, and the two tables that had no RLS (users,
-- schema_migrations) get RLS that denies them even if a grant comes back.
-- Safe on plain Postgres too: role specific steps are skipped when the
-- roles do not exist. Idempotent.

DO $$
DECLARE r TEXT;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %I', r);
    END IF;
  END LOOP;
END $$;

-- users / schema_migrations: readable by the backend role, never by the
-- public API roles.
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS users_backend_only ON users;
CREATE POLICY users_backend_only ON users
  USING (current_user NOT IN ('anon', 'authenticated'))
  WITH CHECK (current_user NOT IN ('anon', 'authenticated'));

DO $$ BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    ALTER TABLE schema_migrations ENABLE ROW LEVEL SECURITY;
    ALTER TABLE schema_migrations FORCE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS schema_migrations_backend_only ON schema_migrations;
    CREATE POLICY schema_migrations_backend_only ON schema_migrations
      USING (current_user NOT IN ('anon', 'authenticated'))
      WITH CHECK (current_user NOT IN ('anon', 'authenticated'));
  END IF;
END $$;

-- leads: anyone in a backend session may insert (public form goes through
-- the API server), but never the public API roles.
DROP POLICY IF EXISTS leads_admin_only ON leads;
CREATE POLICY leads_admin_only ON leads
  USING (current_setting('app.current_role', true) = 'admin')
  WITH CHECK (current_user NOT IN ('anon', 'authenticated'));

INSERT INTO schema_migrations (name) VALUES ('003_lockdown.sql') ON CONFLICT DO NOTHING;
SELECT 'locked' AS status, (SELECT count(*) FROM pg_tables WHERE schemaname='public' AND rowsecurity) AS rls_tables, has_table_privilege('anon','public.users','SELECT') AS anon_can_read_users;
