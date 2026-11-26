-- 0005 account_template: accounts installed from a chart template (DATA_MODEL 8, ARCHITECTURE 4).
--
-- An account may come from a country module's chart template: template_key says which
-- one (so installing the template again creates nothing), system_role says what the
-- posting rules use it for (at most one account per role and organization), and the rest
-- is what the cash-basis UI and the booking defaults need. The ledger stores these values
-- and never interprets them; the account key stays lower case, the template key keeps the
-- module's own spelling.
ALTER TABLE account
  ADD COLUMN template_key           text,
  ADD COLUMN system_role            text,
  ADD COLUMN default_tax_code       text,
  ADD COLUMN deductible_bp          integer NOT NULL DEFAULT 10000,
  ADD COLUMN visible_in_simple_mode boolean NOT NULL DEFAULT true,
  ADD COLUMN parent_id              uuid,
  ADD CONSTRAINT account_template_key_format CHECK (template_key ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$'),
  ADD CONSTRAINT account_system_role_format CHECK (system_role ~ '^[a-z][a-z0-9_]{0,39}$'),
  ADD CONSTRAINT account_default_tax_code_length CHECK (length(default_tax_code) BETWEEN 1 AND 100),
  ADD CONSTRAINT account_deductible_bp_range CHECK (deductible_bp BETWEEN 0 AND 10000),
  ADD CONSTRAINT account_parent_not_self CHECK (parent_id IS NULL OR parent_id <> id),
  -- the parent belongs to the same organization (the composite key carries the tenant)
  ADD CONSTRAINT account_parent_fk FOREIGN KEY (organization_id, parent_id) REFERENCES account (organization_id, id),
  -- NULLs are distinct in a UNIQUE constraint: accounts without a template key or role do not collide
  ADD CONSTRAINT account_organization_id_template_key_key UNIQUE (organization_id, template_key),
  ADD CONSTRAINT account_organization_id_system_role_key UNIQUE (organization_id, system_role);
