-- Smart Vyapar RDMS — PostgreSQL Restricted Role Architecture (M02)
-- Run as a privileged cluster/database admin BEFORE running schema migrations.
-- Passwords MUST be supplied via secret manager / provisioning script, never committed.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sv_migrator') THEN
    CREATE ROLE sv_migrator NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sv_auth_api') THEN
    CREATE ROLE sv_auth_api LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sv_tenant_api') THEN
    CREATE ROLE sv_tenant_api LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sv_platform_api') THEN
    CREATE ROLE sv_platform_api LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sv_worker_api') THEN
    CREATE ROLE sv_worker_api LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT;
  END IF;
END
$$;

-- Enforce safe search_path on all runtime roles
ALTER ROLE sv_auth_api SET search_path = pg_catalog;
ALTER ROLE sv_tenant_api SET search_path = pg_catalog;
ALTER ROLE sv_platform_api SET search_path = pg_catalog;
ALTER ROLE sv_worker_api SET search_path = pg_catalog;

-- Lock down default PUBLIC permissions
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
