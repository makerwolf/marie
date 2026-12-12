-- ADR-0051 (closing a year): a closed year stays closed at the database level. Until now only an imported year was kept; a year closed
-- in MARIE could be opened again by an UPDATE of its status or removed by a DELETE. Both now raise marie:period_closed, whoever asks.
CREATE OR REPLACE FUNCTION fiscal_period_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  -- An imported year is the record of what another system held: it is never changed, opened or removed.
  IF OLD.imported THEN
    RAISE EXCEPTION 'marie:period_closed: fiscal year % was imported and cannot be changed or opened again', OLD.year
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- A closed year never opens again and is never removed (closing again with the same mark is a read, not an update).
  IF OLD.status = 'closed' AND (TG_OP = 'DELETE' OR NEW.status <> 'closed') THEN
    RAISE EXCEPTION 'marie:period_closed: fiscal year % is closed and cannot be opened again or removed', OLD.year
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
