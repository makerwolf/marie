-- 0034 VAT carry-over periods (ADR-0027, section 3): the period of the old time whose VAT is carried over into the first year MARIE keeps.
--
-- A row only names the period (a calendar month or quarter); the amount is the opening entry (source_type 'opening') whose source_id is
-- this row's id. The row is created the first time an amount is set for the period and is never changed or deleted: setting the amount
-- again reverses the entry and posts a new one, setting 0 only reverses it. There is no link to a filing: the Austrian module has a
-- periodic return form from 2026 only, so a period of 2025 cannot be recorded as filed elsewhere.

CREATE TABLE vat_carry_over (
  id                    uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id       uuid        NOT NULL REFERENCES organization (id),
  period_kind           text        NOT NULL CHECK (period_kind IN ('month', 'quarter')),
  -- both inclusive
  period_start          date        NOT NULL,
  period_end            date        NOT NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  created_by_actor_id   text        NOT NULL DEFAULT app_actor_id(),
  UNIQUE (organization_id, id),
  CONSTRAINT vat_carry_over_period_key UNIQUE (organization_id, period_kind, period_start),
  CHECK (period_end >= period_start)
);
COMMENT ON TABLE vat_carry_over IS 'A period (month or quarter) of the old time whose VAT is carried over (ADR-0027). The amount is the opening entry that points to this row by source_id.';

ALTER TABLE vat_carry_over ENABLE ROW LEVEL SECURITY;
ALTER TABLE vat_carry_over FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON vat_carry_over USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
CREATE TRIGGER vat_carry_over_truncate BEFORE TRUNCATE ON vat_carry_over FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();

CREATE FUNCTION vat_carry_over_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  RAISE EXCEPTION 'marie:vat_carry_over_kept: a VAT carry-over period is never changed or deleted' USING ERRCODE = 'integrity_constraint_violation';
END
$$;
CREATE TRIGGER vat_carry_over_guard BEFORE UPDATE OR DELETE ON vat_carry_over
  FOR EACH ROW EXECUTE FUNCTION vat_carry_over_guard();

GRANT SELECT, INSERT ON vat_carry_over TO marie_app;
