-- Roles of a MARIE installation. Run once per cluster as a superuser (the dev
-- compose file does it on first start). Idempotent. Passwords are set by the
-- operator afterwards: ALTER ROLE marie_owner PASSWORD '...'; same for marie_app.
--
-- marie_owner  owns the database and its tables; runs migrations only.
-- marie_app    what the application connects as. Not an owner, not a superuser,
--              not BYPASSRLS: row-level security applies to every query it runs.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'marie_owner') THEN
    CREATE ROLE marie_owner LOGIN NOSUPERUSER NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'marie_app') THEN
    CREATE ROLE marie_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;
