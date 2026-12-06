-- 0060 Vehicles of the organization (ADR-0038, section 8).
--
-- A vehicle is a fact the person tells MARIE: a name, a kind and the period of use. The kind decides whether input tax on its costs may be deducted
-- (the country module knows how); today only the proposals of the import's account mapping read the rows. There is no link to the asset register.
-- Rows may be changed and deleted: the audit log of the commands keeps what was done.

CREATE TABLE vehicle (
  id                    uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id       uuid        NOT NULL REFERENCES organization (id),
  name                  text        NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 200),
  kind                  text        NOT NULL CHECK (kind IN ('passenger_car', 'zero_emission', 'light_truck', 'motorcycle')),
  -- both inclusive; used_until null: still in use
  used_from             date        NOT NULL,
  used_until            date,
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  created_by_actor_id   text        NOT NULL DEFAULT app_actor_id(),
  UNIQUE (organization_id, id),
  CHECK (used_until IS NULL OR used_until >= used_from)
);
COMMENT ON TABLE vehicle IS 'A vehicle the business uses, with its kind and the period of use (ADR-0038). The kind decides whether input tax on its costs may be deducted.';

ALTER TABLE vehicle ENABLE ROW LEVEL SECURITY;
ALTER TABLE vehicle FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON vehicle USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
CREATE TRIGGER vehicle_truncate BEFORE TRUNCATE ON vehicle FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();

GRANT SELECT, INSERT, UPDATE, DELETE ON vehicle TO marie_app;
