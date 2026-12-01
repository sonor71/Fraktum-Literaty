\set ON_ERROR_STOP on
\getenv auth_password AUTH_DB_PASSWORD
\getenv rest_password REST_DB_PASSWORD
\getenv storage_password STORAGE_DB_PASSWORD
\getenv realtime_password REALTIME_DB_PASSWORD
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE ROLE authenticator LOGIN NOINHERIT PASSWORD :'rest_password';
GRANT anon, authenticated, service_role TO authenticator;
CREATE ROLE supabase_auth_admin LOGIN NOINHERIT PASSWORD :'auth_password';
CREATE ROLE supabase_storage_admin LOGIN NOINHERIT BYPASSRLS PASSWORD :'storage_password';
CREATE ROLE supabase_admin LOGIN NOINHERIT REPLICATION PASSWORD :'realtime_password';
GRANT CREATE ON DATABASE postgres TO supabase_admin;
CREATE SCHEMA auth AUTHORIZATION supabase_auth_admin;
CREATE SCHEMA storage AUTHORIZATION supabase_storage_admin;
CREATE SCHEMA _realtime AUTHORIZATION supabase_admin;
CREATE SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_stat_statements WITH SCHEMA extensions;
CREATE PUBLICATION supabase_realtime;
ALTER PUBLICATION supabase_realtime OWNER TO supabase_admin;
ALTER ROLE supabase_auth_admin SET search_path = auth, extensions, public;
ALTER ROLE supabase_storage_admin SET search_path = storage, extensions, public;
GRANT USAGE ON SCHEMA public, extensions TO anon, authenticated, service_role, supabase_auth_admin, supabase_storage_admin, supabase_admin;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role, supabase_storage_admin;
GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
GRANT anon, authenticated, service_role TO supabase_storage_admin;
SET ROLE supabase_auth_admin;
CREATE FUNCTION auth.jwt() RETURNS jsonb STABLE LANGUAGE sql SET search_path = '' AS $$
  SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
$$;
CREATE FUNCTION auth.uid() RETURNS uuid STABLE LANGUAGE sql SET search_path = '' AS $$
  SELECT NULLIF(auth.jwt()->>'sub', '')::uuid
$$;
CREATE FUNCTION auth.role() RETURNS text STABLE LANGUAGE sql SET search_path = '' AS $$
  SELECT auth.jwt()->>'role'
$$;
RESET ROLE;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_auth_admin IN SCHEMA auth REVOKE ALL ON TABLES FROM PUBLIC;
