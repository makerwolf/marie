-- 0084 invitation_confirm_guard: two review findings about accepting an invitation as a new person.
--
--   * auth_invitation_confirm_guard: the last check inside the acceptance transaction. The credentials of a person are written only to an
--     address that has no confirmed sign-in, and only to the user row that belongs to that address (an unconfirmed app_user of the address wins over
--     the random id a begun enrolment carries). The user row is locked, so a sign-in confirmed in between is seen, not overwritten.
--   * invitation_enrolment.pending_secret is a sealed value (layout as in 0016/0053) and is part of the key rotation: two owner-only functions list
--     and re-seal the secrets of open enrolments (`pnpm secrets:reseal`).
-- An enrolment whose secret has not the layout of a sealed value cannot be opened by the server; the person chooses the password again.

DELETE FROM invitation_enrolment WHERE NOT (length(pending_secret) >= 34 AND get_byte(pending_secret, 0) = 1);
ALTER TABLE invitation_enrolment
  ADD CONSTRAINT invitation_enrolment_pending_secret_sealed CHECK (length(pending_secret) >= 34 AND get_byte(pending_secret, 0) = 1);

-- True when the credentials may be written for `p_user_id` at `p_email` (lower case): no user of that address has a confirmed second factor, and
-- a user of that address, if there is one, is `p_user_id`. Locks the credential row of that user (app_user has no policy that lets the definer lock
-- it), so a sign-in confirmed in between is seen or waits. Call it after the invitation is consumed (that locks the invitation).
CREATE FUNCTION auth_invitation_confirm_guard(p_email text, p_user_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  found_id uuid;
  confirmed timestamptz;
BEGIN
  -- Two confirmations for one address (two invitations of a person without a sign-in yet) wait for each other here: a user row without a
  -- credential row has nothing else to lock, and the second one must see the first one's confirmed sign-in.
  PERFORM pg_advisory_xact_lock(hashtextextended('marie:invitation_confirm:' || lower(p_email), 0));
  SELECT x.id INTO found_id FROM public.app_user x WHERE x.email = lower(p_email);
  IF NOT FOUND THEN RETURN true; END IF;
  IF found_id <> p_user_id THEN RETURN false; END IF;
  SELECT c.totp_confirmed_at INTO confirmed FROM public.user_credential c WHERE c.user_id = found_id FOR UPDATE;
  RETURN confirmed IS NULL;
END
$$;

CREATE FUNCTION auth_invitation_enrolment_secrets() RETURNS TABLE (invitation_id uuid, user_id uuid, pending_secret bytea)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT e.invitation_id, e.user_id, e.pending_secret FROM public.invitation_enrolment e
$$;

-- Compare-and-set: replaces pending_secret only while it still equals what was read. True if it did.
CREATE FUNCTION auth_invitation_enrolment_reseal(p_invitation_id uuid, p_old_secret bytea, p_new_secret bytea) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  UPDATE public.invitation_enrolment SET pending_secret = p_new_secret WHERE invitation_id = p_invitation_id AND pending_secret = p_old_secret;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n = 1;
END
$$;

DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN
    ('auth_invitation_confirm_guard', 'auth_invitation_enrolment_secrets', 'auth_invitation_enrolment_reseal') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    IF f::text LIKE 'auth_invitation_confirm_guard%' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO marie_app', f);
    ELSE
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM marie_app', f);
    END IF;
  END LOOP;
END
$$;
