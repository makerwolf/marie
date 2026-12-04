-- 0047 secret_bulk_reads_owner_only: the four functions that work across all organizations and users are for the owner only.
-- auth_totp_secrets() and mail_settings_secrets() hand out every sealed TOTP secret and every sealed mail password; the
-- two *_reseal functions replace them. They existed for the server's start-up check. That work is now the operator command
-- `reseal` (pnpm secrets:reseal, deploy: a one-shot container), which runs as the owner role. The long-lived application
-- role loses them. The owner owns the functions and keeps its right to run them; nobody else is granted anything.

DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('auth_totp_secrets', 'auth_totp_reseal', 'mail_settings_secrets', 'mail_settings_reseal') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM marie_app', f);
  END LOOP;
END
$$;
