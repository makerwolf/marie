-- 0089 An invitation is accepted or revoked, never both.
--
-- 0088 froze an `accepted_at` or `revoked_at` that is set, but still allowed to revoke an accepted invitation and to accept a revoked one.
-- The application only ever revokes an open invitation (`member-repository.ts`) and accepts one that is open (`invitation_accept`, 0075), so
-- the two extra refusals change nothing it does. Same trigger, only the function is replaced.

CREATE OR REPLACE FUNCTION invitation_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF (to_jsonb(NEW) - 'accepted_at' - 'accepted_user_id' - 'revoked_at') IS DISTINCT FROM (to_jsonb(OLD) - 'accepted_at' - 'accepted_user_id' - 'revoked_at')
     OR (OLD.accepted_at IS NOT NULL AND NEW.accepted_at IS DISTINCT FROM OLD.accepted_at)
     OR (OLD.accepted_user_id IS NOT NULL AND NEW.accepted_user_id IS DISTINCT FROM OLD.accepted_user_id)
     OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at)
     OR (OLD.accepted_at IS NOT NULL AND NEW.revoked_at IS NOT NULL)
     OR (OLD.revoked_at IS NOT NULL AND NEW.accepted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'marie:invitation_frozen: an invitation is only accepted or revoked, once' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
