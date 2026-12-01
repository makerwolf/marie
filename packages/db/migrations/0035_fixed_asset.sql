-- 0035 fixed asset (ADR-0028, slice 1): the asset register and the asset choice on a receipt line.
--
-- A fixed_asset is made when a receipt line that carries an asset choice is booked. It follows the entry that holds its cost,
-- exactly as the receipt does (0007):
--   posting the draft entry       -> asset `active`
--   discarding the draft entry    -> asset `void`, link cleared
--   posting a reversal of it      -> asset `void` (the link to the reversed entry stays)
-- The triggers on journal_entry do this inside the same transaction. A row is never deleted. Its record (cost, dates, life, links) never
-- changes either; what may still change later is added by the migrations of the slices that need it (depreciation posted: slice 2,
-- disposal: slice 3, taken-over assets: slice 4 - the columns for them exist and stay empty until then).

-- The choice on a receipt line: all four or none (the supplier address is optional).
ALTER TABLE receipt_line
  ADD COLUMN asset_designation       text CHECK (length(asset_designation) BETWEEN 1 AND 200),
  ADD COLUMN asset_class             text CHECK (length(asset_class) BETWEEN 1 AND 100),
  ADD COLUMN asset_in_service_date   date,
  ADD COLUMN asset_life_years        integer CHECK (asset_life_years BETWEEN 1 AND 100),
  ADD COLUMN asset_supplier_address  text CHECK (length(asset_supplier_address) BETWEEN 1 AND 300),
  ADD CONSTRAINT receipt_line_asset_complete CHECK (
    (asset_designation IS NULL AND asset_class IS NULL AND asset_in_service_date IS NULL AND asset_life_years IS NULL AND asset_supplier_address IS NULL)
    OR (asset_designation IS NOT NULL AND asset_class IS NOT NULL AND asset_in_service_date IS NOT NULL AND asset_life_years IS NOT NULL)
  );

CREATE TABLE fixed_asset (
  id                      uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id         uuid        NOT NULL REFERENCES organization (id),
  designation             text        NOT NULL CHECK (length(designation) BETWEEN 1 AND 200),
  asset_class             text        NOT NULL CHECK (length(asset_class) BETWEEN 1 AND 100),
  -- copied from the receipt (and the line's choice) when the asset is made
  supplier_name           text        CHECK (length(supplier_name) BETWEEN 1 AND 300),
  supplier_address        text        CHECK (length(supplier_address) BETWEEN 1 AND 300),
  acquisition_date        date        NOT NULL,
  in_service_date         date        NOT NULL,
  -- minor units of the base currency: net plus input tax that is not deductible
  cost                    bigint      NOT NULL CHECK (cost > 0),
  useful_life_years       integer     NOT NULL CHECK (useful_life_years BETWEEN 1 AND 100),
  method                  text        NOT NULL DEFAULT 'straight_line' CHECK (method IN ('straight_line')),
  -- the source: a receipt line, or (slice 4) the carry-over of an asset of the old system
  receipt_id              uuid,
  receipt_line_position   integer     CHECK (receipt_line_position >= 1),
  -- the entry that holds the cost; null once a draft was discarded
  journal_entry_id        uuid,
  state                   text        NOT NULL CHECK (state IN ('draft', 'active', 'void')),
  -- slice 3
  disposal_date           date,
  disposal_kind           text        CHECK (disposal_kind IN ('sold', 'scrapped', 'withdrawn')),
  disposal_proceeds       bigint      CHECK (disposal_proceeds >= 0),
  -- slice 4
  carried_over_on         date,
  carried_over_value      bigint      CHECK (carried_over_value >= 0),
  created_at              timestamptz NOT NULL DEFAULT now(),
  created_by_actor_type   text        NOT NULL DEFAULT app_actor_type(),
  created_by_actor_id     text        NOT NULL DEFAULT app_actor_id(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, receipt_id) REFERENCES receipt (organization_id, id),
  FOREIGN KEY (organization_id, journal_entry_id) REFERENCES journal_entry (organization_id, id),
  CONSTRAINT fixed_asset_source CHECK ((receipt_id IS NOT NULL AND receipt_line_position IS NOT NULL) OR carried_over_on IS NOT NULL),
  CONSTRAINT fixed_asset_entry CHECK (state = 'void' OR journal_entry_id IS NOT NULL),
  CONSTRAINT fixed_asset_carry_over_complete CHECK ((carried_over_on IS NULL) = (carried_over_value IS NULL)),
  CONSTRAINT fixed_asset_disposal_complete CHECK ((disposal_date IS NULL) = (disposal_kind IS NULL) AND (disposal_date IS NULL) = (disposal_proceeds IS NULL))
);
COMMENT ON TABLE fixed_asset IS 'The asset register (ADR-0028): one row per capitalised receipt line; its state follows the entry that holds the cost.';
-- one living asset per receipt line; a void one (discarded draft, reversed booking) makes room for the booking made again
CREATE UNIQUE INDEX fixed_asset_per_receipt_line ON fixed_asset (organization_id, receipt_id, receipt_line_position) WHERE state <> 'void';
CREATE INDEX fixed_asset_by_entry ON fixed_asset (organization_id, journal_entry_id) WHERE journal_entry_id IS NOT NULL;
CREATE INDEX fixed_asset_by_state ON fixed_asset (organization_id, state, id);

ALTER TABLE fixed_asset ENABLE ROW LEVEL SECURITY;
ALTER TABLE fixed_asset FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON fixed_asset USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
CREATE TRIGGER fixed_asset_truncate BEFORE TRUNCATE ON fixed_asset FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();

-- The record is write-once; only the state and the link to the entry move, and only along the entry (the triggers below).
--   draft  -> active | void
--   active -> void
CREATE FUNCTION fixed_asset_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'marie:fixed_asset_kept: an asset of the register is never deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.state = 'void' THEN
      RAISE EXCEPTION 'marie:fixed_asset_transition: an asset starts as a draft or active' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.organization_id, NEW.designation, NEW.asset_class, NEW.supplier_name, NEW.supplier_address, NEW.acquisition_date, NEW.in_service_date,
      NEW.cost, NEW.useful_life_years, NEW.method, NEW.receipt_id, NEW.receipt_line_position,
      NEW.disposal_date, NEW.disposal_kind, NEW.disposal_proceeds, NEW.carried_over_on, NEW.carried_over_value,
      NEW.created_at, NEW.created_by_actor_type, NEW.created_by_actor_id)
     IS DISTINCT FROM
     (OLD.id, OLD.organization_id, OLD.designation, OLD.asset_class, OLD.supplier_name, OLD.supplier_address, OLD.acquisition_date, OLD.in_service_date,
      OLD.cost, OLD.useful_life_years, OLD.method, OLD.receipt_id, OLD.receipt_line_position,
      OLD.disposal_date, OLD.disposal_kind, OLD.disposal_proceeds, OLD.carried_over_on, OLD.carried_over_value,
      OLD.created_at, OLD.created_by_actor_type, OLD.created_by_actor_id) THEN
    RAISE EXCEPTION 'marie:fixed_asset_kept: the record of an asset cannot be changed; reverse the booking and book again'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state THEN
    IF NOT ((OLD.state = 'draft' AND NEW.state IN ('active', 'void')) OR (OLD.state = 'active' AND NEW.state = 'void')) THEN
      RAISE EXCEPTION 'marie:fixed_asset_transition: a % asset cannot become %', OLD.state, NEW.state USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  ELSIF NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id THEN
    RAISE EXCEPTION 'marie:fixed_asset_transition: the entry of an asset changes only along with its state' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id AND NOT (OLD.state = 'draft' AND NEW.state = 'void' AND NEW.journal_entry_id IS NULL) THEN
    RAISE EXCEPTION 'marie:fixed_asset_transition: the link to the entry is released only when the draft is discarded' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER fixed_asset_guard BEFORE INSERT OR UPDATE OR DELETE ON fixed_asset
  FOR EACH ROW EXECUTE FUNCTION fixed_asset_guard();

-- The asset follows its entry. AFTER, so the posted row is what the checks see; the period lock and the filing lock of 0003 and 0006 run first.
CREATE FUNCTION journal_entry_asset_posted() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF NEW.reverses_entry_id IS NOT NULL THEN
    UPDATE fixed_asset SET state = 'void'
      WHERE organization_id = NEW.organization_id AND journal_entry_id = NEW.reverses_entry_id AND state IN ('draft', 'active');
  ELSE
    UPDATE fixed_asset SET state = 'active'
      WHERE organization_id = NEW.organization_id AND journal_entry_id = NEW.id AND state = 'draft';
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER journal_entry_asset_posted AFTER UPDATE ON journal_entry
  FOR EACH ROW WHEN (OLD.status = 'draft' AND NEW.status = 'posted')
  EXECUTE FUNCTION journal_entry_asset_posted();

CREATE FUNCTION journal_entry_asset_discarded() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  UPDATE fixed_asset SET state = 'void', journal_entry_id = NULL
    WHERE organization_id = OLD.organization_id AND journal_entry_id = OLD.id AND state = 'draft';
  RETURN OLD;
END
$$;
CREATE TRIGGER journal_entry_asset_discarded BEFORE DELETE ON journal_entry
  FOR EACH ROW WHEN (OLD.status = 'draft')
  EXECUTE FUNCTION journal_entry_asset_discarded();

GRANT SELECT, INSERT, UPDATE ON fixed_asset TO marie_app;
