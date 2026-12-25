-- 0121 drafts of an agent wait under approvals (ADR-0074).
--
-- A journal entry stores what kind of actor made it and, for an agent, the grant. A pending action says whether the
-- agent asked for it (`request`) or the person decided an agent's draft nobody had asked to post (`draft`).

-- The grant the current transaction acts under; NULL for anyone but an agent.
CREATE FUNCTION app_grant_id() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE AS
$$ SELECT nullif(current_setting('app.grant_id', true), '')::uuid $$;

-- The defaults are set after the columns exist, so that no existing row takes the value of this session.
ALTER TABLE journal_entry
  ADD COLUMN created_by_actor_type text,
  ADD COLUMN created_by_grant_id   uuid,
  ADD CONSTRAINT journal_entry_created_by_grant
    FOREIGN KEY (organization_id, created_by_grant_id) REFERENCES agent_grant (organization_id, id);
ALTER TABLE journal_entry
  ALTER COLUMN created_by_actor_type SET DEFAULT app_actor_type(),
  ALTER COLUMN created_by_grant_id SET DEFAULT app_grant_id();

ALTER TABLE pending_action
  ADD COLUMN origin text NOT NULL DEFAULT 'request' CHECK (origin IN ('request', 'draft'));

-- Drafts that exist: the actor id of an agent is the OAuth client id. A draft goes to the newest grant of that client when all its grants
-- come from one person; otherwise who made it stays unknown. Posted entries are not touched. The migration owner is subject to
-- row-level security on both tables, hence NO FORCE for the statement.
ALTER TABLE agent_grant NO FORCE ROW LEVEL SECURITY;
ALTER TABLE journal_entry NO FORCE ROW LEVEL SECURITY;

UPDATE journal_entry e
SET created_by_actor_type = 'agent', created_by_grant_id = g.id
FROM (
  SELECT DISTINCT ON (organization_id, client_id) organization_id, client_id, id
  FROM agent_grant a
  WHERE oidc_grant_id IS NOT NULL
    AND NOT EXISTS (
      SELECT FROM agent_grant other
      WHERE other.organization_id = a.organization_id AND other.client_id = a.client_id
        AND other.granted_by_user_id <> a.granted_by_user_id)
  ORDER BY organization_id, client_id, created_at DESC, id DESC
) g
WHERE e.status = 'draft' AND e.organization_id = g.organization_id AND e.created_by_actor_id = g.client_id;

ALTER TABLE journal_entry FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_grant FORCE ROW LEVEL SECURITY;

-- Who made an entry is frozen like the rest of its identity.
CREATE FUNCTION journal_entry_maker_frozen() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF (NEW.created_by_actor_type, NEW.created_by_actor_id, NEW.created_by_grant_id)
     IS DISTINCT FROM (OLD.created_by_actor_type, OLD.created_by_actor_id, OLD.created_by_grant_id) THEN
    RAISE EXCEPTION 'marie:journal_immutable: who made an entry cannot change'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER journal_entry_maker BEFORE UPDATE ON journal_entry
  FOR EACH ROW EXECUTE FUNCTION journal_entry_maker_frozen();

CREATE OR REPLACE FUNCTION pending_action_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'marie:pending_action_kept: pending actions are never deleted'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'marie:pending_action_decided: action % was already decided', OLD.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (NEW.id, NEW.organization_id, NEW.command, NEW.input, NEW.preview, NEW.requested_by, NEW.channel, NEW.requested_at, NEW.reason, NEW.origin)
     IS DISTINCT FROM
     (OLD.id, OLD.organization_id, OLD.command, OLD.input, OLD.preview, OLD.requested_by, OLD.channel, OLD.requested_at, OLD.reason, OLD.origin) THEN
    RAISE EXCEPTION 'marie:pending_action_frozen: only the decision of a pending action can change'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.status <> 'pending' AND NEW.decided_at IS NULL THEN
    NEW.decided_at := now();
  END IF;
  RETURN NEW;
END
$$;
