-- 0108 bank_auto_book: the clearest proposals of the bank page are booked by themselves when the organization says so (ADR-0020, amendment of 2026-12-20).
--
--   * bank_setting: at most one row per organization; no row means "off". `auto_book_clear` says whether the clear proposals (a document whose number
--     stands in the text of the movement, the same amount, no other candidate) are matched and posted after an import or a fetch.
--   * bank_match.automatic: the link was made by that rule and not by a person's click. Set when the row is inserted, never changed.
--     The audit event of the command that did it lists the bookings.

CREATE TABLE bank_setting (
  organization_id       uuid        PRIMARY KEY REFERENCES organization (id),
  auto_book_clear       boolean     NOT NULL DEFAULT false,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  updated_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  updated_by_actor_id   text        NOT NULL DEFAULT app_actor_id()
);
COMMENT ON TABLE bank_setting IS 'Settings of the organization for the bank page: whether clear proposals are booked by themselves (ADR-0020); no row: off.';

ALTER TABLE bank_setting ENABLE ROW LEVEL SECURITY;
ALTER TABLE bank_setting FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON bank_setting USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
CREATE TRIGGER bank_setting_truncate BEFORE TRUNCATE ON bank_setting FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();

CREATE FUNCTION public.bank_setting_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS
$$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.organization_id <> OLD.organization_id THEN
    RAISE EXCEPTION 'marie:settings_kept: the organization of the bank setting cannot change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  NEW.updated_at := now();
  NEW.updated_by_actor_type := public.app_actor_type();
  NEW.updated_by_actor_id := public.app_actor_id();
  IF NEW.updated_by_actor_type IS NULL OR NEW.updated_by_actor_id IS NULL THEN
    RAISE EXCEPTION 'marie:actor_missing: changing the bank setting needs app.actor_type and app.actor_id' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER bank_setting_guard BEFORE INSERT OR UPDATE ON bank_setting
  FOR EACH ROW EXECUTE FUNCTION public.bank_setting_guard();

GRANT SELECT, INSERT, UPDATE ON bank_setting TO marie_app;

ALTER TABLE bank_match ADD COLUMN automatic boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN bank_match.automatic IS 'The link was made by the rule of clear proposals, not by a person (ADR-0020, amendment of 2026-12-20).';
CREATE INDEX bank_match_automatic ON bank_match (organization_id, transaction_id) WHERE automatic;
