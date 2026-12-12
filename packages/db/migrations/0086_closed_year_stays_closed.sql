-- C-5: a closed year stays closed. (1) fiscal_period_guard refuses every UPDATE that changes a column of a closed row (year, closed_at, ...), not only the
-- status; an UPDATE that changes nothing passes. (2) Posting a reversal is refused when the entry it reverses lies in a closed year, whatever the
-- date of the reversal is (before, only the year of the new date was checked).
CREATE OR REPLACE FUNCTION fiscal_period_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS
$$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW IS NOT DISTINCT FROM OLD THEN
    RETURN NEW;
  END IF;
  -- An imported year is the record of what another system held: it is never changed, opened or removed.
  IF OLD.imported THEN
    RAISE EXCEPTION 'marie:period_closed: fiscal year % was imported and cannot be changed or opened again', OLD.year
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- A closed year never opens again, is never changed and never removed.
  IF OLD.status = 'closed' THEN
    RAISE EXCEPTION 'marie:period_closed: fiscal year % is closed and cannot be changed, opened again or removed', OLD.year
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;

CREATE OR REPLACE FUNCTION journal_entry_before_update() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS
$$
DECLARE
  period fiscal_period%ROWTYPE;
  original_date date;
BEGIN
  IF OLD.status = 'posted' THEN
    RAISE EXCEPTION 'marie:journal_immutable: posted journal entries cannot be changed'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.id <> OLD.id OR NEW.organization_id <> OLD.organization_id THEN
    RAISE EXCEPTION 'marie:journal_immutable: id and organization of an entry cannot change'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.status = 'posted' THEN
    IF NEW.reverses_entry_id IS NOT NULL AND NOT EXISTS (
      SELECT FROM journal_entry e
      WHERE e.organization_id = NEW.organization_id AND e.id = NEW.reverses_entry_id AND e.status = 'posted'
    ) THEN
      RAISE EXCEPTION 'marie:reversal_target_not_posted: only a posted entry can be reversed'
        USING ERRCODE = 'check_violation';
    END IF;

    -- A reversal of an entry of a closed (or imported) year is refused whatever its own date is: its effects (receipts, payments, assets,
    -- bank transactions) reach back into the closed year.
    IF NEW.reverses_entry_id IS NOT NULL THEN
      SELECT e.entry_date INTO original_date FROM journal_entry e
        WHERE e.organization_id = NEW.organization_id AND e.id = NEW.reverses_entry_id;
      IF EXISTS (
        SELECT FROM fiscal_period p
        WHERE p.organization_id = NEW.organization_id AND p.year = extract(year FROM original_date)::integer AND p.status = 'closed'
      ) THEN
        RAISE EXCEPTION 'marie:period_closed: fiscal period % is closed; an entry of it cannot be reversed',
          extract(year FROM original_date)::integer
          USING ERRCODE = 'check_violation';
      END IF;
    END IF;

    SELECT * INTO period FROM fiscal_period
      WHERE organization_id = NEW.organization_id AND year = extract(year FROM NEW.entry_date)::integer;
    IF FOUND THEN
      IF period.status = 'closed' THEN
        RAISE EXCEPTION 'marie:period_closed: fiscal period % is closed', period.year
          USING ERRCODE = 'check_violation';
      END IF;
      NEW.fiscal_period_id := period.id;
    END IF;

    UPDATE journal_head SET last_sequence_no = last_sequence_no + 1
      WHERE organization_id = NEW.organization_id
      RETURNING last_sequence_no INTO NEW.sequence_no;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'marie:journal_head_missing: no journal head for organization %', NEW.organization_id;
    END IF;

    NEW.posted_at := now();
    NEW.posted_by_actor_type := app_actor_type();
    NEW.posted_by_actor_id := app_actor_id();
    IF NEW.posted_by_actor_id IS NULL OR NEW.posted_by_actor_type IS NULL THEN
      RAISE EXCEPTION 'marie:actor_missing: posting needs app.actor_type and app.actor_id'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
