-- Move the old, empty, incompatible Supabase era tables aside (reversible, nothing deleted).
CREATE SCHEMA IF NOT EXISTS legacy;
DO $$ BEGIN
  IF to_regclass('public.businesses') IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='businesses' AND column_name='cached_data') THEN
    ALTER TABLE public.chat_logs SET SCHEMA legacy;
    ALTER TABLE public.businesses SET SCHEMA legacy;
    IF to_regclass('public.signup_requests') IS NOT NULL THEN ALTER TABLE public.signup_requests SET SCHEMA legacy; END IF;
  END IF;
END $$;
SET search_path = public, extensions;
-- LOCALPulse schema: multi-tenant with real Postgres Row-Level Security.
-- Tenancy model: every business row is owned by exactly one user (owner_id).
-- Admins (role = 'admin') bypass tenant isolation. Owners only ever see
-- their own rows because RLS enforces it at the database layer, not just
-- in application code.

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

CREATE TABLE IF NOT EXISTS users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email         TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'owner' CHECK (role IN ('admin', 'owner')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS businesses (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name             TEXT NOT NULL,
  address          TEXT,
  yelp_id          TEXT,
  google_place_id  TEXT,
  cached_data      JSONB,           -- last fetched Yelp + Google payload
  cached_at        TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS chat_logs (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  role         TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content      TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- Row Level Security ----------
ALTER TABLE businesses ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_logs  ENABLE ROW LEVEL SECURITY;

-- The app sets these two session variables per-request (see middleware/auth.js):
--   app.current_user_id  -> the logged-in user's UUID
--   app.current_role     -> 'admin' or 'owner'
-- Admins see everything; owners only see rows where businesses.owner_id
-- matches their own id.

DROP POLICY IF EXISTS businesses_tenant_isolation ON businesses;
CREATE POLICY businesses_tenant_isolation ON businesses
  USING (
    current_setting('app.current_role', true) = 'admin'
    OR owner_id = current_setting('app.current_user_id', true)::uuid
  )
  WITH CHECK (
    current_setting('app.current_role', true) = 'admin'
    OR owner_id = current_setting('app.current_user_id', true)::uuid
  );

DROP POLICY IF EXISTS chat_logs_tenant_isolation ON chat_logs;
CREATE POLICY chat_logs_tenant_isolation ON chat_logs
  USING (
    current_setting('app.current_role', true) = 'admin'
    OR business_id IN (
      SELECT id FROM businesses
      WHERE owner_id = current_setting('app.current_user_id', true)::uuid
    )
  )
  WITH CHECK (
    current_setting('app.current_role', true) = 'admin'
    OR business_id IN (
      SELECT id FROM businesses
      WHERE owner_id = current_setting('app.current_user_id', true)::uuid
    )
  );

CREATE INDEX IF NOT EXISTS idx_businesses_owner ON businesses(owner_id);
CREATE INDEX IF NOT EXISTS idx_chat_logs_business ON chat_logs(business_id);

-- LOCALPulse 002: AI platform layer.
-- Adds: reviews corpus (pgvector + HNSW + full text), agent outputs
-- (reply drafts with human approval, tasks, issue flags), LLM audit log,
-- per tenant semantic cache, public feedback tokens, leads, Google OAuth.
-- Every new tenant table is protected by the same RLS pattern as 001.
-- Idempotent: safe to run more than once.

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;

-- ---------- Auth: Google OAuth (OIDC) ----------
ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS google_sub TEXT UNIQUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;

-- ---------- Public customer feedback link per business ----------
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS feedback_token TEXT UNIQUE
  DEFAULT encode(gen_random_bytes(12), 'hex');
UPDATE businesses SET feedback_token = encode(gen_random_bytes(12), 'hex')
  WHERE feedback_token IS NULL;

-- ---------- Reviews corpus (what RAG searches) ----------
-- text is stored ALREADY PII REDACTED. Raw author names are never stored;
-- author_hash is a salted hash so repeat reviewers can be grouped.
CREATE TABLE IF NOT EXISTS reviews (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  source          TEXT NOT NULL CHECK (source IN ('google','yelp','feedback','import')),
  external_id     TEXT NOT NULL,
  author_hash     TEXT,
  rating          SMALLINT CHECK (rating BETWEEN 1 AND 5),
  text            TEXT NOT NULL,
  review_time     TIMESTAMPTZ NOT NULL DEFAULT now(),
  sentiment       TEXT CHECK (sentiment IN ('positive','neutral','negative')),
  topics          TEXT[] NOT NULL DEFAULT '{}',
  injection_score REAL NOT NULL DEFAULT 0,
  embedding       vector(384),
  tsv             tsvector GENERATED ALWAYS AS (to_tsvector('english', text)) STORED,
  ingested_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, source, external_id)
);

-- HNSW approximate nearest neighbour index (cosine). m / ef_construction
-- are pgvector defaults made explicit so they show up in design reviews.
CREATE INDEX IF NOT EXISTS idx_reviews_embedding_hnsw
  ON reviews USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64);
CREATE INDEX IF NOT EXISTS idx_reviews_tsv ON reviews USING gin (tsv);
CREATE INDEX IF NOT EXISTS idx_reviews_business_time ON reviews (business_id, review_time DESC);

-- ---------- Agent outputs (never auto posted) ----------
CREATE TABLE IF NOT EXISTS reply_drafts (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  review_id    UUID NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
  draft        TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending','approved','rejected','posted')),
  decided_by   UUID REFERENCES users(id),
  decided_at   TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tasks (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind              TEXT NOT NULL DEFAULT 'task' CHECK (kind IN ('task','flag')),
  title             TEXT NOT NULL,
  detail            TEXT,
  priority          TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high')),
  status            TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','dismissed')),
  source_review_ids UUID[] NOT NULL DEFAULT '{}',
  created_by        TEXT NOT NULL DEFAULT 'agent' CHECK (created_by IN ('agent','user')),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- Governance: audit log of every LLM call ----------
CREATE TABLE IF NOT EXISTS llm_calls (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id    UUID REFERENCES businesses(id) ON DELETE CASCADE,
  user_id        UUID REFERENCES users(id) ON DELETE SET NULL,
  purpose        TEXT NOT NULL,
  provider       TEXT NOT NULL,
  model          TEXT NOT NULL,
  prompt_sha256  TEXT NOT NULL,
  input_tokens   INTEGER NOT NULL DEFAULT 0,
  output_tokens  INTEGER NOT NULL DEFAULT 0,
  cost_usd       NUMERIC(12,6) NOT NULL DEFAULT 0,
  latency_ms     INTEGER NOT NULL DEFAULT 0,
  cache_hit      BOOLEAN NOT NULL DEFAULT false,
  blocked        BOOLEAN NOT NULL DEFAULT false,
  flags          JSONB NOT NULL DEFAULT '{}',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_llm_calls_business_time ON llm_calls (business_id, created_at DESC);

-- ---------- LLMOps: per tenant semantic cache ----------
CREATE TABLE IF NOT EXISTS semantic_cache (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  purpose      TEXT NOT NULL,
  query_text   TEXT NOT NULL,
  embedding    vector(384) NOT NULL,
  corpus_version TEXT NOT NULL,
  response     JSONB NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_semantic_cache_hnsw
  ON semantic_cache USING hnsw (embedding vector_cosine_ops);

-- ---------- Founder funnel: early access leads (admin only) ----------
CREATE TABLE IF NOT EXISTS leads (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name           TEXT NOT NULL,
  business_name  TEXT NOT NULL,
  email          TEXT NOT NULL,
  city           TEXT,
  note           TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- Row Level Security ----------
ALTER TABLE reviews        ENABLE ROW LEVEL SECURITY;
ALTER TABLE reply_drafts   ENABLE ROW LEVEL SECURITY;
ALTER TABLE tasks          ENABLE ROW LEVEL SECURITY;
ALTER TABLE llm_calls      ENABLE ROW LEVEL SECURITY;
ALTER TABLE semantic_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE leads          ENABLE ROW LEVEL SECURITY;

-- BUG FIX (applies to 001 tables too): Postgres does NOT apply RLS to the
-- table owner unless FORCE is set. Most hosted Postgres setups connect the
-- app as the owner, so without this every policy was silently bypassed.
-- (Superusers still bypass RLS: never run the app as a superuser.)
ALTER TABLE businesses     FORCE ROW LEVEL SECURITY;
ALTER TABLE chat_logs      FORCE ROW LEVEL SECURITY;
ALTER TABLE reviews        FORCE ROW LEVEL SECURITY;
ALTER TABLE reply_drafts   FORCE ROW LEVEL SECURITY;
ALTER TABLE tasks          FORCE ROW LEVEL SECURITY;
ALTER TABLE llm_calls      FORCE ROW LEVEL SECURITY;
ALTER TABLE semantic_cache FORCE ROW LEVEL SECURITY;
ALTER TABLE leads          FORCE ROW LEVEL SECURITY;

-- Helper: is the current session allowed to see this business?
CREATE OR REPLACE FUNCTION lp_can_access(b UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE AS $$
  SELECT current_setting('app.current_role', true) = 'admin'
      OR EXISTS (SELECT 1 FROM businesses
                 WHERE id = b
                   AND owner_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid);
$$;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['reviews','reply_drafts','tasks','semantic_cache'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I_tenant_isolation ON %I', t, t);
    EXECUTE format(
      'CREATE POLICY %I_tenant_isolation ON %I USING (lp_can_access(business_id)) WITH CHECK (lp_can_access(business_id))',
      t, t);
  END LOOP;
END $$;

-- BUG FIX: 001 policies cast current_setting(...)::uuid directly. On a
-- pooled connection that previously ran a tenant query the setting is ''
-- (not NULL), so any query without context raised "invalid input syntax
-- for type uuid" instead of returning no rows. Recreate with NULLIF.
DROP POLICY IF EXISTS businesses_tenant_isolation ON businesses;
CREATE POLICY businesses_tenant_isolation ON businesses
  USING (current_setting('app.current_role', true) = 'admin'
         OR owner_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid)
  WITH CHECK (current_setting('app.current_role', true) = 'admin'
         OR owner_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid);
DROP POLICY IF EXISTS chat_logs_tenant_isolation ON chat_logs;
CREATE POLICY chat_logs_tenant_isolation ON chat_logs
  USING (lp_can_access(business_id)) WITH CHECK (lp_can_access(business_id));

-- Audit rows: tenants may read their own; anyone in a session may insert
-- for a business they can access (or system rows with NULL business).
DROP POLICY IF EXISTS llm_calls_read ON llm_calls;
CREATE POLICY llm_calls_read ON llm_calls FOR SELECT
  USING (business_id IS NULL AND current_setting('app.current_role', true) = 'admin'
         OR business_id IS NOT NULL AND lp_can_access(business_id));
DROP POLICY IF EXISTS llm_calls_insert ON llm_calls;
CREATE POLICY llm_calls_insert ON llm_calls FOR INSERT
  WITH CHECK (business_id IS NULL OR lp_can_access(business_id));
-- No UPDATE / DELETE policy => audit rows are append only for app sessions.

DROP POLICY IF EXISTS leads_admin_only ON leads;
CREATE POLICY leads_admin_only ON leads
  USING (current_setting('app.current_role', true) = 'admin')
  WITH CHECK (true);

-- ---------- Data retention ----------
-- Called by the retention CronJob (deploy/k8s/cronjob-retention.yaml).
CREATE OR REPLACE FUNCTION lp_apply_retention(
  review_days INT DEFAULT 730, audit_days INT DEFAULT 365, cache_days INT DEFAULT 7
) RETURNS TABLE(reviews_deleted BIGINT, audit_deleted BIGINT, cache_deleted BIGINT)
-- Runs with the owner's rights so the least privilege app role (which has
-- no DELETE on the audit log) can still apply policy. Floors stop anyone
-- from calling it with 0 days to wipe data.
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r BIGINT; a BIGINT; c BIGINT;
BEGIN
  review_days := GREATEST(review_days, 90);
  audit_days := GREATEST(audit_days, 180);
  cache_days := GREATEST(cache_days, 1);
  DELETE FROM reviews WHERE ingested_at < now() - make_interval(days => review_days);
  GET DIAGNOSTICS r = ROW_COUNT;
  DELETE FROM llm_calls WHERE created_at < now() - make_interval(days => audit_days);
  GET DIAGNOSTICS a = ROW_COUNT;
  DELETE FROM semantic_cache WHERE expires_at < now()
     OR created_at < now() - make_interval(days => cache_days);
  GET DIAGNOSTICS c = ROW_COUNT;
  RETURN QUERY SELECT r, a, c;
END $$;

CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now());
INSERT INTO schema_migrations (name) VALUES ('schema.sql'), ('002_ai_platform.sql'), ('003_lockdown.sql') ON CONFLICT DO NOTHING;

-- ---------- Dedicated app role (RLS is enforced for it) ----------
-- No password here: the owner sets it with ALTER ROLE, never Claude.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'localpulse_app') THEN
    CREATE ROLE localpulse_app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END $$;
ALTER ROLE localpulse_app SET search_path = public, extensions;
GRANT USAGE ON SCHEMA public, extensions TO localpulse_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO localpulse_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO localpulse_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO localpulse_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO localpulse_app;
-- audit log stays append only even at the grant level
REVOKE UPDATE, DELETE ON llm_calls FROM localpulse_app;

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

SELECT 'ok' AS status,
  (SELECT extversion FROM pg_extension WHERE extname='vector') AS pgvector,
  (SELECT count(*) FROM pg_tables WHERE schemaname='public' AND rowsecurity) AS rls_tables,
  (SELECT count(*) FROM pg_class WHERE relforcerowsecurity AND relnamespace='public'::regnamespace) AS forced_rls_tables;
