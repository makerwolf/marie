-- 0004 pending_action: an agent's command that waits for a human (ADR-0012).
--
-- The stored command, input and requester never change; only the decision fields do,
-- and only once (pending -> approved | rejected). The application locks the row
-- (SELECT ... FOR UPDATE) while it decides, so two concurrent approvals cannot both execute.
CREATE TABLE pending_action (
  id                 uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id    uuid        NOT NULL REFERENCES organization (id),
  command            text        NOT NULL,
  input              jsonb       NOT NULL,
  preview            jsonb,
  -- Snapshot of the requesting actor (type, id, grant, on-behalf-of user, scopes, auto-approve list).
  requested_by       jsonb       NOT NULL,
  requested_by_grant_id text     GENERATED ALWAYS AS (requested_by ->> 'grantId') STORED,
  channel            text        NOT NULL CHECK (channel IN ('ui', 'api', 'mcp', 'mail', 'job')),
  requested_at       timestamptz NOT NULL,
  status             text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  decided_by_user_id text,
  decided_at         timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  CHECK ((status = 'pending') = (decided_by_user_id IS NULL AND decided_at IS NULL))
);
CREATE INDEX pending_action_by_status ON pending_action (organization_id, status, requested_at);
ALTER TABLE pending_action ENABLE ROW LEVEL SECURITY;
ALTER TABLE pending_action FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON pending_action USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());

CREATE FUNCTION pending_action_guard() RETURNS trigger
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
  IF (NEW.id, NEW.organization_id, NEW.command, NEW.input, NEW.preview, NEW.requested_by, NEW.channel, NEW.requested_at)
     IS DISTINCT FROM
     (OLD.id, OLD.organization_id, OLD.command, OLD.input, OLD.preview, OLD.requested_by, OLD.channel, OLD.requested_at) THEN
    RAISE EXCEPTION 'marie:pending_action_frozen: only the decision of a pending action can change'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.status <> 'pending' AND NEW.decided_at IS NULL THEN
    NEW.decided_at := now();
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER pending_action_update BEFORE UPDATE OR DELETE ON pending_action
  FOR EACH ROW EXECUTE FUNCTION pending_action_guard();

GRANT SELECT, INSERT, UPDATE ON pending_action TO marie_app;
