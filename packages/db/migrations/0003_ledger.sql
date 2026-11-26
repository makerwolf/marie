-- 0003 ledger: accounts, fiscal periods, journal entries and lines (DATA_MODEL 8, ADR-0009, ADR-0010).
--
-- Rules enforced here, not only in application code:
--   * entries are created as drafts; posting is the draft -> posted transition;
--   * posting assigns sequence_no from a per-organization counter row (gapless:
--     the counter is rolled back with the transaction, nothing is skipped);
--   * posted entries and their lines can never be updated or deleted;
--   * lines of a posted entry sum to zero per currency (deferred, checked at
--     commit, so entry and lines can be written in one transaction);
--   * a reversal mirrors the original line by line and an entry is reversed once;
--   * posting into a closed fiscal period is rejected.

-- account: a category (income/expense) or a ledger account. Never deleted; archived via active.
CREATE TABLE account (
  id              uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid        NOT NULL REFERENCES organization (id),
  key             text        NOT NULL CHECK (key ~ '^[a-z0-9][a-z0-9_.:-]{0,63}$'),
  name            text        NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  kind            text        NOT NULL CHECK (kind IN ('asset', 'liability', 'equity', 'income', 'expense')),
  active          boolean     NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, key)
);

-- fiscal_period: minimal. A year without a row counts as open.
CREATE TABLE fiscal_period (
  id              uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid        NOT NULL REFERENCES organization (id),
  year            integer     NOT NULL CHECK (year BETWEEN 1900 AND 9999),
  status          text        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, year)
);

-- journal_head: per-organization counter for sequence_no. Locked by the posting trigger.
CREATE TABLE journal_head (
  organization_id  uuid   PRIMARY KEY REFERENCES organization (id),
  last_sequence_no bigint NOT NULL DEFAULT 0 CHECK (last_sequence_no >= 0)
);

CREATE FUNCTION journal_head_create() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS
$$
DECLARE
  previous text := coalesce(current_setting('app.organization_id', true), '');
BEGIN
  -- Runs as the owner, for whom row-level security is forced: bind the new tenant for
  -- the insert, then restore whatever the caller had set.
  PERFORM set_config('app.organization_id', NEW.id::text, true);
  INSERT INTO journal_head (organization_id) VALUES (NEW.id);
  PERFORM set_config('app.organization_id', previous, true);
  RETURN NEW;
END
$$;
CREATE TRIGGER organization_journal_head AFTER INSERT ON organization
  FOR EACH ROW EXECUTE FUNCTION journal_head_create();

CREATE TABLE journal_entry (
  id                   uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id      uuid        NOT NULL REFERENCES organization (id),
  entry_date           date        NOT NULL,
  description          text        NOT NULL CHECK (length(description) BETWEEN 1 AND 500),
  source_type          text        NOT NULL DEFAULT 'manual'
                       CHECK (source_type IN ('manual', 'allocation', 'receipt', 'document', 'fixed_asset', 'opening', 'import')),
  source_id            uuid,
  status               text        NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted')),
  reverses_entry_id    uuid,
  fiscal_period_id     uuid,
  sequence_no          bigint,
  posted_at            timestamptz,
  posted_by_actor_type text,
  posted_by_actor_id   text,
  created_by_actor_id  text        DEFAULT app_actor_id(),
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, sequence_no),
  -- an entry can be reversed only once (NULLs are distinct, so ordinary entries do not collide)
  CONSTRAINT journal_entry_reverses_once UNIQUE (organization_id, reverses_entry_id),
  FOREIGN KEY (organization_id, reverses_entry_id) REFERENCES journal_entry (organization_id, id),
  FOREIGN KEY (organization_id, fiscal_period_id) REFERENCES fiscal_period (organization_id, id),
  CHECK (reverses_entry_id IS NULL OR reverses_entry_id <> id),
  CONSTRAINT journal_entry_posting_fields CHECK (
    (status = 'draft' AND sequence_no IS NULL AND posted_at IS NULL
       AND posted_by_actor_type IS NULL AND posted_by_actor_id IS NULL)
    OR
    (status = 'posted' AND sequence_no IS NOT NULL AND posted_at IS NOT NULL
       AND posted_by_actor_type IS NOT NULL AND posted_by_actor_id IS NOT NULL)
  )
);

-- journal_line: signed amount (debit positive, credit negative) in minor units.
-- contact_id, receipt_id, document_id are plain uuids until those tables exist.
CREATE TABLE journal_line (
  id               uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id  uuid        NOT NULL REFERENCES organization (id),
  entry_id         uuid        NOT NULL,
  position         integer     NOT NULL CHECK (position >= 1),
  account_id       uuid        NOT NULL,
  amount           bigint      NOT NULL CHECK (amount <> 0),
  currency         char(3)     NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  tax_code         text,
  tax_rate_bp      integer     CHECK (tax_rate_bp BETWEEN 0 AND 100000),
  tax_base_amount  bigint,
  tax_amount       bigint,
  tax_point_date   date,
  contact_id       uuid,
  receipt_id       uuid,
  document_id      uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, entry_id, position),
  FOREIGN KEY (organization_id, entry_id) REFERENCES journal_entry (organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, account_id) REFERENCES account (organization_id, id),
  CONSTRAINT journal_line_tax_all_or_none CHECK (
    (tax_code IS NULL AND tax_rate_bp IS NULL AND tax_base_amount IS NULL AND tax_amount IS NULL AND tax_point_date IS NULL)
    OR (tax_code IS NOT NULL AND tax_rate_bp IS NOT NULL AND tax_base_amount IS NOT NULL AND tax_amount IS NOT NULL)
  )
);
CREATE INDEX journal_line_account ON journal_line (organization_id, account_id);

-- Row-level security on every tenant table of this migration.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['account', 'fiscal_period', 'journal_head', 'journal_entry', 'journal_line'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
  END LOOP;
END
$$;

-- Organizations that already exist when this migration runs get their heads.
-- (RLS is switched off for the owner just for this backfill.)
ALTER TABLE organization NO FORCE ROW LEVEL SECURITY;
ALTER TABLE audit_head NO FORCE ROW LEVEL SECURITY;
ALTER TABLE journal_head NO FORCE ROW LEVEL SECURITY;
INSERT INTO audit_head (organization_id) SELECT id FROM organization ON CONFLICT DO NOTHING;
INSERT INTO journal_head (organization_id) SELECT id FROM organization ON CONFLICT DO NOTHING;
ALTER TABLE organization FORCE ROW LEVEL SECURITY;
ALTER TABLE audit_head FORCE ROW LEVEL SECURITY;
ALTER TABLE journal_head FORCE ROW LEVEL SECURITY;

-- Entries start as drafts; only the posting transition may produce a posted row.
CREATE FUNCTION journal_entry_before_insert() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF NEW.status <> 'draft' THEN
    RAISE EXCEPTION 'marie:not_a_draft: entries are created as drafts and then posted'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER journal_entry_insert BEFORE INSERT ON journal_entry
  FOR EACH ROW EXECUTE FUNCTION journal_entry_before_insert();

-- Updates: a posted entry is frozen. Draft -> posted checks the period, takes the next
-- gapless sequence number (row lock on journal_head serialises concurrent posters)
-- and records who and when. SECURITY DEFINER because the application role may not
-- touch journal_head directly.
CREATE FUNCTION journal_entry_before_update() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS
$$
DECLARE
  period fiscal_period%ROWTYPE;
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
CREATE TRIGGER journal_entry_update BEFORE UPDATE ON journal_entry
  FOR EACH ROW EXECUTE FUNCTION journal_entry_before_update();

-- Posted entries cannot be deleted, and nothing can be truncated.
CREATE FUNCTION journal_entry_before_delete() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF OLD.status = 'posted' THEN
    RAISE EXCEPTION 'marie:journal_immutable: posted journal entries cannot be deleted'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN OLD;
END
$$;
CREATE TRIGGER journal_entry_delete BEFORE DELETE ON journal_entry
  FOR EACH ROW EXECUTE FUNCTION journal_entry_before_delete();

CREATE FUNCTION journal_reject_truncate() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  RAISE EXCEPTION 'marie:journal_immutable: % cannot be truncated', TG_TABLE_NAME
    USING ERRCODE = 'integrity_constraint_violation';
END
$$;
CREATE TRIGGER journal_entry_truncate BEFORE TRUNCATE ON journal_entry
  FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_truncate();
CREATE TRIGGER journal_line_truncate BEFORE TRUNCATE ON journal_line
  FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_truncate();

-- Lines of a posted entry are frozen as well. The parent row is locked FOR SHARE, so a
-- line write cannot slip in while the entry is being posted in another transaction
-- (posting takes the row lock first, the line write then sees "posted" and fails).
CREATE FUNCTION journal_line_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  parent_status text;
  parent_id uuid;
BEGIN
  FOR parent_id IN
    SELECT DISTINCT x FROM unnest(ARRAY[
      CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN OLD.entry_id END,
      CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN NEW.entry_id END
    ]) AS x WHERE x IS NOT NULL
  LOOP
    SELECT e.status INTO parent_status FROM journal_entry e
      WHERE e.id = parent_id AND e.organization_id = coalesce(NEW.organization_id, OLD.organization_id)
      FOR SHARE;
    -- not found: the parent is being deleted (cascade of a draft); fine
    IF parent_status = 'posted' THEN
      RAISE EXCEPTION 'marie:journal_immutable: lines of a posted entry cannot be changed'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END LOOP;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
CREATE TRIGGER journal_line_frozen BEFORE INSERT OR UPDATE OR DELETE ON journal_line
  FOR EACH ROW EXECUTE FUNCTION journal_line_guard();

-- Deferred, checked at commit once entry and lines are all written: at least two lines,
-- every currency sums to zero, and a reversal mirrors its original account by account.
CREATE FUNCTION journal_entry_check_posted() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  line_count integer;
  bad record;
BEGIN
  SELECT count(*) INTO line_count FROM journal_line
    WHERE organization_id = NEW.organization_id AND entry_id = NEW.id;
  IF line_count < 2 THEN
    RAISE EXCEPTION 'marie:too_few_lines: posted entry % has % line(s), at least 2 needed', NEW.id, line_count
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT currency, sum(amount) AS total INTO bad FROM journal_line
    WHERE organization_id = NEW.organization_id AND entry_id = NEW.id
    GROUP BY currency HAVING sum(amount) <> 0 LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'marie:unbalanced: posted entry % sums to % in %', NEW.id, bad.total, bad.currency
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.reverses_entry_id IS NOT NULL THEN
    PERFORM 1 FROM (
      SELECT account_id, currency, sum(amount) AS total FROM journal_line
        WHERE organization_id = NEW.organization_id AND entry_id = NEW.id GROUP BY account_id, currency
    ) mine FULL JOIN (
      SELECT account_id, currency, sum(amount) AS total FROM journal_line
        WHERE organization_id = NEW.organization_id AND entry_id = NEW.reverses_entry_id GROUP BY account_id, currency
    ) original USING (account_id, currency)
    WHERE coalesce(mine.total, 0) <> -coalesce(original.total, 0) LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'marie:reversal_mismatch: entry % does not mirror the entry it reverses', NEW.id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER journal_entry_posted_check
  AFTER UPDATE ON journal_entry
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD.status = 'draft' AND NEW.status = 'posted')
  EXECUTE FUNCTION journal_entry_check_posted();

GRANT SELECT, INSERT, UPDATE ON account, fiscal_period TO marie_app;
GRANT SELECT ON journal_head TO marie_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON journal_entry, journal_line TO marie_app;
