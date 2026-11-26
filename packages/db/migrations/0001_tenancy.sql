-- 0001 tenancy: organizations, users, memberships, tax profile history, agent grants.
--
-- Isolation rules used by every tenant table in all migrations:
--   * a row carries organization_id;
--   * row-level security is ENABLED and FORCED (the owner is subject to it too);
--   * the single policy compares organization_id with app_current_org(), which
--     reads the transaction-local setting app.organization_id. Without that
--     setting app_current_org() is NULL, so nothing is visible and nothing can
--     be written (fail closed);
--   * foreign keys between tenant tables are composite (organization_id, id),
--     so a row can never point at another tenant's row.

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'marie_app') THEN
    RAISE EXCEPTION 'role marie_app does not exist; run packages/db/bootstrap/roles.sql as superuser first';
  END IF;
END
$$;

-- Needed for the "no overlapping tax periods per organization" exclusion constraint.
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- The organization the current transaction acts for; NULL when none is set.
CREATE FUNCTION app_current_org() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE AS
$$ SELECT nullif(current_setting('app.organization_id', true), '')::uuid $$;

-- The actor the current transaction acts for (set by the application with SET LOCAL semantics).
CREATE FUNCTION app_actor_type() RETURNS text
LANGUAGE sql STABLE PARALLEL SAFE AS
$$ SELECT nullif(current_setting('app.actor_type', true), '') $$;

CREATE FUNCTION app_actor_id() RETURNS text
LANGUAGE sql STABLE PARALLEL SAFE AS
$$ SELECT nullif(current_setting('app.actor_id', true), '') $$;

-- organization: the business whose books are kept. Its own id is the tenant key.
CREATE TABLE organization (
  id            uuid        PRIMARY KEY DEFAULT uuidv7(),
  name          text        NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  legal_form    text,
  country       char(2)     NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
  base_currency char(3)     NOT NULL CHECK (base_currency ~ '^[A-Z]{3}$'),
  locale        text        NOT NULL DEFAULT 'de-AT',
  time_zone     text        NOT NULL DEFAULT 'Europe/Vienna',
  settings      jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE organization ENABLE ROW LEVEL SECURITY;
ALTER TABLE organization FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON organization USING (id = app_current_org()) WITH CHECK (id = app_current_org());

-- app_user: a person who can log in. Global (one person can belong to several
-- organizations), so it has no organization_id. Visible only while it is a
-- member of the current organization. Inserting needs an organization context.
CREATE TABLE app_user (
  id           uuid        PRIMARY KEY DEFAULT uuidv7(),
  email        text        NOT NULL CHECK (email = lower(email) AND position('@' IN email) > 1),
  display_name text        NOT NULL CHECK (length(display_name) BETWEEN 1 AND 200),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (email)
);

-- membership: links a user to an organization with a role.
CREATE TABLE membership (
  id              uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid        NOT NULL REFERENCES organization (id),
  user_id         uuid        NOT NULL REFERENCES app_user (id),
  role            text        NOT NULL CHECK (role IN ('owner', 'member', 'accountant_readonly')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, user_id)
);
ALTER TABLE membership ENABLE ROW LEVEL SECURITY;
ALTER TABLE membership FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON membership USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());

ALTER TABLE app_user ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_user FORCE ROW LEVEL SECURITY;
CREATE POLICY member_of_current_org ON app_user FOR SELECT
  USING (EXISTS (SELECT FROM membership m WHERE m.user_id = app_user.id AND m.organization_id = app_current_org()));
CREATE POLICY insert_in_org_context ON app_user FOR INSERT WITH CHECK (app_current_org() IS NOT NULL);
CREATE POLICY update_member ON app_user FOR UPDATE
  USING (EXISTS (SELECT FROM membership m WHERE m.user_id = app_user.id AND m.organization_id = app_current_org()))
  WITH CHECK (EXISTS (SELECT FROM membership m WHERE m.user_id = app_user.id AND m.organization_id = app_current_org()));

-- tax_profile_period: the tax status as a dated history. Half-open [valid_from, valid_to);
-- valid_to NULL = open end. The exclusion constraint forbids overlaps per organization.
CREATE TABLE tax_profile_period (
  id                    uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id       uuid        NOT NULL REFERENCES organization (id),
  valid_from            date        NOT NULL,
  valid_to              date,
  vat_scheme            text        NOT NULL,
  vat_basis             text        NOT NULL CHECK (vat_basis IN ('cash', 'accrual')),
  vat_filing_frequency  text        NOT NULL CHECK (vat_filing_frequency IN ('monthly', 'quarterly', 'none')),
  profit_method         text        NOT NULL CHECK (profit_method IN ('cash_basis', 'double_entry')),
  profit_vat_treatment  text        NOT NULL CHECK (profit_vat_treatment IN ('gross', 'net')),
  flat_rate_scheme      text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  CHECK (valid_to IS NULL OR valid_to > valid_from),
  CONSTRAINT tax_profile_period_no_overlap EXCLUDE USING gist (
    organization_id WITH =,
    daterange(valid_from, valid_to, '[)') WITH &&
  )
);
ALTER TABLE tax_profile_period ENABLE ROW LEVEL SECURITY;
ALTER TABLE tax_profile_period FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tax_profile_period USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());

-- agent_grant: an OAuth grant from a user to an MCP client for one organization.
CREATE TABLE agent_grant (
  id                   uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id      uuid        NOT NULL REFERENCES organization (id),
  client_id            text        NOT NULL,
  client_name          text        NOT NULL,
  granted_by_user_id   uuid        NOT NULL REFERENCES app_user (id),
  scopes               text[]      NOT NULL DEFAULT '{}',
  confirmation_policy  jsonb       NOT NULL DEFAULT '{}'::jsonb,
  expires_at           timestamptz,
  revoked_at           timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id)
);
ALTER TABLE agent_grant ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_grant FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON agent_grant USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());

-- Privileges of the application role: no TRUNCATE anywhere, DELETE only where rows may vanish.
GRANT USAGE ON SCHEMA public TO marie_app;
GRANT SELECT, INSERT, UPDATE ON organization, app_user, tax_profile_period, agent_grant TO marie_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON membership TO marie_app;
