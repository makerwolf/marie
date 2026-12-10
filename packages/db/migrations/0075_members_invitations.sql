-- 0075 members and invitations (ADR-0048, slice 1, server side).
--
--   * the role `accountant_readonly` becomes `advisor_reads`, and `advisor_books` is new;
--   * a membership can end (`ended_at`), expire (`expires_at`) and say whether the person may connect an agent (`agents_allowed`).
--     An ended or expired membership does not exist for sign-in, for a session and for switching the organization; the row stays so that
--     names in the history still resolve;
--   * the invitation: a link that works once and for seven days. Only the SHA-256 of the token is stored. Accepting it happens without a
--     session, so it goes through SECURITY DEFINER functions (auth_invitation_*) like the setup; the password hash and the pending second factor
--     of a person who is not yet a user wait in `invitation_enrolment`, which only those functions reach;
--   * two scopes are split off so that the fixed scope list of `advisor_books` is right: `bank_connections:write` (from `bank:write`) and
--     `setup:write` (from `ledger:write`). Every stored agent grant that holds the old scope gets the new one too.

-- ---------------------------------------------------------------------------------------------------
-- Roles and the new columns. The migration owner is subject to row-level security on membership, hence NO FORCE for the statements.
ALTER TABLE membership NO FORCE ROW LEVEL SECURITY;
ALTER TABLE membership DROP CONSTRAINT membership_role_check;
UPDATE membership SET role = 'advisor_reads' WHERE role = 'accountant_readonly';
ALTER TABLE membership ADD CONSTRAINT membership_role_check CHECK (role IN ('owner', 'member', 'advisor_reads', 'advisor_books'));
ALTER TABLE membership
  ADD COLUMN expires_at     timestamptz,
  ADD COLUMN ended_at       timestamptz,
  ADD COLUMN agents_allowed boolean NOT NULL DEFAULT true;
-- An advisor connects no agent unless the owner says so (the data would go to the office's model provider); the rows converted above had no say yet.
UPDATE membership SET agents_allowed = false WHERE role = 'advisor_reads';
-- An owner never ends or expires: the organization always has one.
ALTER TABLE membership ADD CONSTRAINT membership_owner_stays CHECK (role <> 'owner' OR (ended_at IS NULL AND expires_at IS NULL));
ALTER TABLE membership FORCE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------------------------------
-- The two split scopes: stored grants that hold the old scope hold the new one as well (what the person consented to stays what they can do).
UPDATE agent_grant
SET scopes = (SELECT array_agg(DISTINCT s ORDER BY s) FROM unnest(scopes || ARRAY['bank_connections:write']) AS s)
WHERE 'bank:write' = ANY (scopes) AND NOT 'bank_connections:write' = ANY (scopes);
UPDATE agent_grant
SET scopes = (SELECT array_agg(DISTINCT s ORDER BY s) FROM unnest(scopes || ARRAY['setup:write']) AS s)
WHERE 'ledger:write' = ANY (scopes) AND NOT 'setup:write' = ANY (scopes);

-- ---------------------------------------------------------------------------------------------------
-- Invitations.
CREATE TABLE invitation (
  id                    uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id       uuid        NOT NULL REFERENCES organization (id),
  email                 text        NOT NULL CHECK (email = lower(email) AND position('@' IN email) > 1),
  display_name          text        NOT NULL CHECK (length(display_name) BETWEEN 1 AND 200),
  role                  text        NOT NULL CHECK (role IN ('member', 'advisor_reads', 'advisor_books')),
  agents_allowed        boolean     NOT NULL,
  membership_expires_at timestamptz,
  -- SHA-256 of the token; the token itself is shown once and never stored
  token_hash            bytea       NOT NULL UNIQUE CHECK (length(token_hash) = 32),
  created_by            uuid        NOT NULL REFERENCES app_user (id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  expires_at            timestamptz NOT NULL,
  accepted_at           timestamptz,
  accepted_user_id      uuid        REFERENCES app_user (id),
  revoked_at            timestamptz,
  UNIQUE (organization_id, id),
  CHECK ((accepted_at IS NULL) = (accepted_user_id IS NULL))
);
-- At most one open invitation per e-mail address and organization (a new one revokes the old).
CREATE UNIQUE INDEX invitation_one_open ON invitation (organization_id, email) WHERE accepted_at IS NULL AND revoked_at IS NULL;
ALTER TABLE invitation ENABLE ROW LEVEL SECURITY;
ALTER TABLE invitation FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON invitation USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
GRANT SELECT, INSERT, UPDATE ON invitation TO marie_app;

-- What a person who is not a user yet has chosen so far: the password hash and the pending (sealed) second-factor secret, waiting for the code.
CREATE TABLE invitation_enrolment (
  invitation_id  uuid        PRIMARY KEY REFERENCES invitation (id) ON DELETE CASCADE,
  user_id        uuid        NOT NULL,
  password_hash  text        NOT NULL,
  pending_secret bytea       NOT NULL,
  created_at     timestamptz NOT NULL
);
ALTER TABLE invitation_enrolment ENABLE ROW LEVEL SECURITY;
ALTER TABLE invitation_enrolment FORCE ROW LEVEL SECURITY;

DO $$
DECLARE
  owner_role name := current_user;
BEGIN
  EXECUTE format('CREATE POLICY definer_only ON invitation_enrolment TO %I USING (true) WITH CHECK (true)', owner_role);
  -- The definer functions see and change invitations across organizations (the token names the invitation, not the organization).
  EXECUTE format('CREATE POLICY definer_access ON invitation TO %I USING (true) WITH CHECK (true)', owner_role);
END
$$;

-- ---------------------------------------------------------------------------------------------------
-- Sign-in side: only memberships that are in force count.
DROP FUNCTION auth_memberships(uuid);
CREATE FUNCTION auth_memberships(p_user_id uuid, p_now timestamptz)
RETURNS TABLE (organization_id uuid, organization_name text, country text, base_currency text, role text, agents_allowed boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT o.id, o.name, o.country::text, o.base_currency::text, m.role, m.agents_allowed
  FROM public.membership m JOIN public.organization o ON o.id = m.organization_id
  WHERE m.user_id = p_user_id AND m.ended_at IS NULL AND (m.expires_at IS NULL OR m.expires_at > p_now)
  ORDER BY o.name, o.id
$$;

CREATE OR REPLACE FUNCTION auth_session_resolve(p_hash bytea, p_now timestamptz, p_idle_seconds integer, p_touch_seconds integer)
RETURNS TABLE (session_id uuid, user_id uuid, organization_id uuid, email text, display_name text, created_at timestamptz, expires_at timestamptz, idle_seconds integer, remembered boolean, remember_days integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  s public.user_session%ROWTYPE;
  idle integer;
BEGIN
  SELECT * INTO s FROM public.user_session x WHERE x.token_hash = p_hash;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  idle := coalesce(s.idle_seconds, p_idle_seconds);
  IF s.ended_at IS NOT NULL OR s.expires_at <= p_now OR s.last_seen_at + make_interval(secs => idle) <= p_now THEN
    RETURN;
  END IF;
  IF s.organization_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.membership m
      WHERE m.user_id = s.user_id AND m.organization_id = s.organization_id AND m.ended_at IS NULL AND (m.expires_at IS NULL OR m.expires_at > p_now)
    ) THEN
      RETURN;
    END IF;
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.membership m WHERE m.user_id = s.user_id AND m.ended_at IS NULL AND (m.expires_at IS NULL OR m.expires_at > p_now)
  ) THEN
    RETURN;
  END IF;
  IF s.last_seen_at + make_interval(secs => p_touch_seconds) <= p_now THEN
    UPDATE public.user_session SET last_seen_at = p_now WHERE id = s.id;
  END IF;
  RETURN QUERY
    SELECT s.id, s.user_id, s.organization_id, u.email, u.display_name, s.created_at, s.expires_at, idle, s.idle_seconds IS NOT NULL, u.remember_days
    FROM public.app_user u WHERE u.id = s.user_id;
END
$$;

DROP FUNCTION auth_session_set_organization(uuid, uuid, uuid);
CREATE FUNCTION auth_session_set_organization(p_user_id uuid, p_session_id uuid, p_organization_id uuid, p_now timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  IF NOT EXISTS (
    SELECT FROM public.membership m
    WHERE m.user_id = p_user_id AND m.organization_id = p_organization_id AND m.ended_at IS NULL AND (m.expires_at IS NULL OR m.expires_at > p_now)
  ) THEN
    RETURN false;
  END IF;
  UPDATE public.user_session SET organization_id = p_organization_id WHERE id = p_session_id AND user_id = p_user_id AND ended_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n = 1;
END
$$;

-- Ends the sessions of one person that act in one organization (the person's sessions elsewhere stay).
CREATE FUNCTION auth_sessions_end_in_organization(p_user_id uuid, p_organization_id uuid, p_now timestamptz) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  UPDATE public.user_session SET ended_at = p_now WHERE user_id = p_user_id AND organization_id = p_organization_id AND ended_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

-- ---------------------------------------------------------------------------------------------------
-- Acceptance of an invitation by token (no session). An unknown, expired, used or revoked token gives no row at all.

-- What the page shows. `user_id`: an app_user with this e-mail address, if one exists; `has_login`: that person can sign in (a confirmed second factor).
CREATE FUNCTION auth_invitation_find(p_hash bytea, p_now timestamptz)
RETURNS TABLE (invitation_id uuid, organization_id uuid, organization_name text, email text, display_name text, role text, agents_allowed boolean,
               membership_expires_at timestamptz, expires_at timestamptz, user_id uuid, has_login boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT i.id, i.organization_id, o.name, i.email, i.display_name, i.role, i.agents_allowed, i.membership_expires_at, i.expires_at,
         u.id, coalesce(c.totp_confirmed_at IS NOT NULL, false)
  FROM public.invitation i
  JOIN public.organization o ON o.id = i.organization_id
  LEFT JOIN public.app_user u ON u.email = i.email
  LEFT JOIN public.user_credential c ON c.user_id = u.id
  WHERE i.token_hash = p_hash AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > p_now
$$;

-- A new person's password and pending second factor; again replaces the earlier ones. False when the token is not open or the person can sign in already.
CREATE FUNCTION auth_invitation_enrol(p_hash bytea, p_now timestamptz, p_user_id uuid, p_password_hash text, p_pending_secret bytea) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  inv public.invitation%ROWTYPE;
BEGIN
  SELECT * INTO inv FROM public.invitation i WHERE i.token_hash = p_hash AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > p_now;
  IF NOT FOUND THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM public.app_user u JOIN public.user_credential c ON c.user_id = u.id WHERE u.email = inv.email AND c.totp_confirmed_at IS NOT NULL) THEN
    RETURN false;
  END IF;
  INSERT INTO public.invitation_enrolment (invitation_id, user_id, password_hash, pending_secret, created_at)
  VALUES (inv.id, p_user_id, p_password_hash, p_pending_secret, p_now)
  ON CONFLICT (invitation_id) DO UPDATE SET user_id = EXCLUDED.user_id, password_hash = EXCLUDED.password_hash,
                                            pending_secret = EXCLUDED.pending_secret, created_at = EXCLUDED.created_at;
  RETURN true;
END
$$;

CREATE FUNCTION auth_invitation_enrolment(p_hash bytea, p_now timestamptz)
RETURNS TABLE (user_id uuid, password_hash text, pending_secret bytea)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT e.user_id, e.password_hash, e.pending_secret
  FROM public.invitation i JOIN public.invitation_enrolment e ON e.invitation_id = i.id
  WHERE i.token_hash = p_hash AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > p_now
$$;

-- Uses the invitation up: exactly one caller gets the row (the invitation is locked and marked in the same statement). `p_email` (lower case)
-- must be the invitation's when given. The caller makes the membership in the same transaction.
CREATE FUNCTION auth_invitation_consume(p_hash bytea, p_now timestamptz, p_user_id uuid, p_email text)
RETURNS TABLE (invitation_id uuid, organization_id uuid, display_name text, email text, role text, agents_allowed boolean, membership_expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  inv public.invitation%ROWTYPE;
BEGIN
  SELECT * INTO inv FROM public.invitation i
  WHERE i.token_hash = p_hash AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > p_now AND (p_email IS NULL OR i.email = lower(p_email))
  FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  -- The user row of a new person is made after this call; the reference is checked at the end of the transaction.
  UPDATE public.invitation SET accepted_at = p_now, accepted_user_id = p_user_id WHERE id = inv.id;
  DELETE FROM public.invitation_enrolment e WHERE e.invitation_id = inv.id;
  RETURN QUERY SELECT inv.id, inv.organization_id, inv.display_name, inv.email, inv.role, inv.agents_allowed, inv.membership_expires_at;
END
$$;

-- accepted_user_id references app_user, which a new person's row is made after consuming: let the check wait for the end of the transaction.
ALTER TABLE invitation ALTER CONSTRAINT invitation_accepted_user_id_fkey DEFERRABLE INITIALLY DEFERRED;

-- ---------------------------------------------------------------------------------------------------
-- The application role runs these functions only.
DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN
    ('auth_memberships', 'auth_session_resolve', 'auth_session_set_organization', 'auth_sessions_end_in_organization',
     'auth_invitation_find', 'auth_invitation_enrol', 'auth_invitation_enrolment', 'auth_invitation_consume') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO marie_app', f);
  END LOOP;
END
$$;
