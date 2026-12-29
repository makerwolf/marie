-- 0127 which program and which language model an agent is (ADR-0012, "As built (2026-12-29)").
--
-- Local programs share one client id, so `client_name` was the same for all of them. A grant now keeps the names its programs give
-- themselves and is called after them. An entry an agent made says which program and model made it; both are the agent's own words. A
-- pending action holds them in `requested_by`, which is frozen already.

ALTER TABLE agent_grant
  ADD COLUMN programs text[] NOT NULL DEFAULT '{}';

-- The defaults are set after the columns exist, so that no existing row takes the value of this session.
ALTER TABLE journal_entry
  ADD COLUMN created_by_agent_program text CHECK (char_length(created_by_agent_program) BETWEEN 1 AND 100),
  ADD COLUMN created_by_agent_model   text CHECK (char_length(created_by_agent_model) BETWEEN 1 AND 100);
ALTER TABLE journal_entry
  ALTER COLUMN created_by_agent_program SET DEFAULT nullif(current_setting('app.agent_program', true), ''),
  ALTER COLUMN created_by_agent_model SET DEFAULT nullif(current_setting('app.agent_model', true), '');

CREATE OR REPLACE FUNCTION journal_entry_maker_frozen() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF (NEW.created_by_actor_type, NEW.created_by_actor_id, NEW.created_by_grant_id, NEW.created_by_agent_program, NEW.created_by_agent_model)
     IS DISTINCT FROM (OLD.created_by_actor_type, OLD.created_by_actor_id, OLD.created_by_grant_id, OLD.created_by_agent_program, OLD.created_by_agent_model) THEN
    RAISE EXCEPTION 'marie:journal_immutable: who made an entry cannot change'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
