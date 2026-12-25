-- 0119 pending_action: the agent says why, the person who declines can say why (ADR-0012).
--
-- `reason` is written when the action is queued and is frozen like the input. `decline_note` is written with the
-- decision and only on a rejected action.
ALTER TABLE pending_action
  ADD COLUMN reason       text CHECK (char_length(reason) BETWEEN 1 AND 500),
  ADD COLUMN decline_note text CHECK (char_length(decline_note) BETWEEN 1 AND 500),
  ADD CONSTRAINT pending_action_decline_note_rejected CHECK (decline_note IS NULL OR status = 'rejected');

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
  IF (NEW.id, NEW.organization_id, NEW.command, NEW.input, NEW.preview, NEW.requested_by, NEW.channel, NEW.requested_at, NEW.reason)
     IS DISTINCT FROM
     (OLD.id, OLD.organization_id, OLD.command, OLD.input, OLD.preview, OLD.requested_by, OLD.channel, OLD.requested_at, OLD.reason) THEN
    RAISE EXCEPTION 'marie:pending_action_frozen: only the decision of a pending action can change'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.status <> 'pending' AND NEW.decided_at IS NULL THEN
    NEW.decided_at := now();
  END IF;
  RETURN NEW;
END
$$;
