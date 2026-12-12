-- 0088 schema hardening from the review (M-5 items 1 to 5).
--
-- 1. `member_activity_seen.membership_id` carries the organization in its reference, like every other tenant reference.
-- 2. SECURITY DEFINER functions name `pg_temp` last in their search_path (PostgreSQL otherwise searches the temporary schema first).
-- 3. The owner of an organization (exactly one, no transfer: ADR-0048) cannot be deleted, demoted or moved, and nobody becomes owner by an update; the
--    application role loses DELETE on memberships (a person leaves by `ended_at`). An invitation changes only by being accepted or revoked.
-- 4. `agent_grant_resolve` returns nothing, and does not touch the grant, once the person's membership has ended, expired or may not have agents.
-- 5. A receipt's template version belongs to the receipt's series, also at insert.

-- 1 ---------------------------------------------------------------------------------------------------------------
ALTER TABLE member_activity_seen DROP CONSTRAINT member_activity_seen_membership_id_fkey;
ALTER TABLE member_activity_seen ADD CONSTRAINT member_activity_seen_membership_fk
  FOREIGN KEY (organization_id, membership_id) REFERENCES membership (organization_id, id);

-- 2 ---------------------------------------------------------------------------------------------------------------
DO $$
DECLARE
  f record;
  fixed integer := 0;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS fn, substr(c, length('search_path=') + 1) AS path
    FROM pg_proc p, unnest(p.proconfig) c
    WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND c LIKE 'search_path=%' AND c NOT LIKE '%pg_temp%'
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = %s, pg_temp', f.fn, f.path);
    fixed := fixed + 1;
  END LOOP;
  RAISE NOTICE '0088: pg_temp appended to the search_path of % SECURITY DEFINER functions', fixed;
END
$$;

-- 3 ---------------------------------------------------------------------------------------------------------------
CREATE FUNCTION membership_owner_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.role = 'owner' THEN
      RAISE EXCEPTION 'marie:membership_owner: the owner of an organization cannot be removed' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.role = 'owner' AND (NEW.role, NEW.user_id, NEW.organization_id) IS DISTINCT FROM (OLD.role, OLD.user_id, OLD.organization_id) THEN
    RAISE EXCEPTION 'marie:membership_owner: the owner of an organization cannot be changed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.role = 'owner' AND OLD.role <> 'owner' THEN
    RAISE EXCEPTION 'marie:membership_owner: nobody becomes the owner of an organization by a change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER membership_owner_guard BEFORE UPDATE OR DELETE ON membership FOR EACH ROW EXECUTE FUNCTION membership_owner_guard();
REVOKE DELETE ON membership FROM marie_app;

CREATE FUNCTION invitation_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF (to_jsonb(NEW) - 'accepted_at' - 'accepted_user_id' - 'revoked_at') IS DISTINCT FROM (to_jsonb(OLD) - 'accepted_at' - 'accepted_user_id' - 'revoked_at')
     OR (OLD.accepted_at IS NOT NULL AND NEW.accepted_at IS DISTINCT FROM OLD.accepted_at)
     OR (OLD.accepted_user_id IS NOT NULL AND NEW.accepted_user_id IS DISTINCT FROM OLD.accepted_user_id)
     OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at) THEN
    RAISE EXCEPTION 'marie:invitation_frozen: an invitation is only accepted or revoked, once' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER invitation_guard BEFORE UPDATE ON invitation FOR EACH ROW EXECUTE FUNCTION invitation_guard();

-- 4 ---------------------------------------------------------------------------------------------------------------
-- Same signature and result as 0010; the membership is read through the owner's `login_lookup` policy (0009).
CREATE OR REPLACE FUNCTION agent_grant_resolve(p_oidc_grant_id text, p_now timestamptz, p_touch_seconds integer)
RETURNS TABLE (id uuid, organization_id uuid, user_id uuid, client_id text, scopes text[], auto_approve text[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  g public.agent_grant%ROWTYPE;
BEGIN
  SELECT * INTO g FROM public.agent_grant x WHERE x.oidc_grant_id = p_oidc_grant_id;
  IF NOT FOUND OR g.revoked_at IS NOT NULL OR (g.expires_at IS NOT NULL AND g.expires_at <= p_now) THEN
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT FROM public.membership m WHERE m.organization_id = g.organization_id AND m.user_id = g.granted_by_user_id
                   AND m.ended_at IS NULL AND (m.expires_at IS NULL OR m.expires_at > p_now) AND m.agents_allowed) THEN
    RETURN;
  END IF;
  IF g.last_used_at IS NULL OR g.last_used_at + make_interval(secs => p_touch_seconds) <= p_now THEN
    UPDATE public.agent_grant SET last_used_at = p_now WHERE agent_grant.id = g.id;
  END IF;
  RETURN QUERY SELECT g.id, g.organization_id, g.granted_by_user_id, g.client_id, g.scopes, g.auto_approve;
END
$$;

-- 5 ---------------------------------------------------------------------------------------------------------------
ALTER TABLE receipt_series_version ADD CONSTRAINT receipt_series_version_series_id_key UNIQUE (organization_id, series_id, id);
-- MATCH SIMPLE: enforced whenever a version is set (the series is then set too, `receipt_series_period_in_series`).
ALTER TABLE receipt ADD CONSTRAINT receipt_series_version_in_series_fk
  FOREIGN KEY (organization_id, series_id, series_version_id) REFERENCES receipt_series_version (organization_id, series_id, id);
