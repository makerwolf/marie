-- 0002 audit: append-only, hash-chained audit log per organization (ADR-0010).
--
-- The application computes hash = sha256(seq \n prev_hash \n canonicalJson(entry))
-- exactly as packages/core/src/audit.ts does. The database cannot recompute that
-- (canonical JSON is an application format), but it enforces the linkage and the
-- append-only rule, so a buggy or hostile writer cannot fork or skip the chain.

-- audit_head: one row per organization. Appends lock it (FOR UPDATE), which
-- serialises writers per organization without any table lock. The application
-- role can read it but only change it through the SECURITY DEFINER functions below.
CREATE TABLE audit_head (
  organization_id uuid   PRIMARY KEY REFERENCES organization (id),
  last_seq        bigint NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
  last_hash       char(64) NOT NULL DEFAULT repeat('0', 64)
);
ALTER TABLE audit_head ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_head FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON audit_head USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());

-- Every new organization gets its head row.
CREATE FUNCTION audit_head_create() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS
$$
DECLARE
  previous text := coalesce(current_setting('app.organization_id', true), '');
BEGIN
  -- Runs as the owner, for whom row-level security is forced: bind the new tenant for
  -- the insert, then restore whatever the caller had set.
  PERFORM set_config('app.organization_id', NEW.id::text, true);
  INSERT INTO audit_head (organization_id) VALUES (NEW.id);
  PERFORM set_config('app.organization_id', previous, true);
  RETURN NEW;
END
$$;
CREATE TRIGGER organization_audit_head AFTER INSERT ON organization
  FOR EACH ROW EXECUTE FUNCTION audit_head_create();

-- Locks and returns the head of the current organization. The application calls
-- this first, computes the hash from the result, then inserts the event.
CREATE FUNCTION audit_head_lock() RETURNS TABLE (last_seq bigint, last_hash char(64))
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS
$$
BEGIN
  IF app_current_org() IS NULL THEN
    RAISE EXCEPTION 'marie:no_organization: app.organization_id is not set' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    SELECT h.last_seq, h.last_hash FROM audit_head h
    WHERE h.organization_id = app_current_org() FOR UPDATE;
END
$$;

-- audit_event: the log. entry holds the exact AuditEntry JSON that was hashed.
CREATE TABLE audit_event (
  id              uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid        NOT NULL REFERENCES organization (id),
  seq             bigint      NOT NULL CHECK (seq >= 1),
  prev_hash       char(64)    NOT NULL CHECK (prev_hash ~ '^[0-9a-f]{64}$'),
  hash            char(64)    NOT NULL CHECK (hash ~ '^[0-9a-f]{64}$'),
  entry           jsonb       NOT NULL,
  recorded_at     timestamptz NOT NULL DEFAULT now(),
  -- Query helpers derived from the hashed entry, so they cannot drift from it.
  command         text        GENERATED ALWAYS AS (entry ->> 'command') STORED,
  actor_type      text        GENERATED ALWAYS AS (entry ->> 'actorType') STORED,
  actor_id        text        GENERATED ALWAYS AS (entry ->> 'actorId') STORED,
  UNIQUE (organization_id, seq),
  UNIQUE (organization_id, hash)
);
ALTER TABLE audit_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_event FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON audit_event USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());

-- Insert guard: takes the head lock itself (so even a raw INSERT is serialised),
-- requires seq = last_seq + 1 and prev_hash = last_hash, then advances the head.
CREATE FUNCTION audit_event_before_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS
$$
DECLARE
  head audit_head%ROWTYPE;
BEGIN
  SELECT * INTO head FROM audit_head WHERE organization_id = NEW.organization_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'marie:audit_head_missing: no audit head for organization %', NEW.organization_id;
  END IF;
  IF NEW.seq <> head.last_seq + 1 THEN
    RAISE EXCEPTION 'marie:audit_seq_gap: expected seq %, got %', head.last_seq + 1, NEW.seq
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.prev_hash <> head.last_hash THEN
    RAISE EXCEPTION 'marie:audit_chain_broken: prev_hash does not match the previous event'
      USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.entry ->> 'organizationId') IS DISTINCT FROM NEW.organization_id::text THEN
    RAISE EXCEPTION 'marie:audit_org_mismatch: entry belongs to another organization'
      USING ERRCODE = 'check_violation';
  END IF;
  UPDATE audit_head SET last_seq = NEW.seq, last_hash = NEW.hash WHERE organization_id = NEW.organization_id;
  RETURN NEW;
END
$$;
CREATE TRIGGER audit_event_chain BEFORE INSERT ON audit_event
  FOR EACH ROW EXECUTE FUNCTION audit_event_before_insert();

-- Append-only: UPDATE, DELETE and TRUNCATE are rejected for every role, the owner
-- and superusers included. Only dropping or disabling the trigger removes the rule.
CREATE FUNCTION audit_event_reject() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  RAISE EXCEPTION 'marie:audit_append_only: audit_event is append-only (% rejected)', TG_OP
    USING ERRCODE = 'integrity_constraint_violation';
END
$$;
CREATE TRIGGER audit_event_no_update BEFORE UPDATE ON audit_event
  FOR EACH ROW EXECUTE FUNCTION audit_event_reject();
CREATE TRIGGER audit_event_no_delete BEFORE DELETE ON audit_event
  FOR EACH ROW EXECUTE FUNCTION audit_event_reject();
CREATE TRIGGER audit_event_no_truncate BEFORE TRUNCATE ON audit_event
  FOR EACH STATEMENT EXECUTE FUNCTION audit_event_reject();

-- Cheap linkage check done inside the database: returns the seq of the first event whose
-- seq or prev_hash does not follow its predecessor, or the first missing seq if the
-- tail is shorter than the head says. NULL = linkage intact. (The full hash check
-- needs the canonical JSON code and lives in the application: PgAuditLog.verifyChain.)
CREATE FUNCTION audit_verify_linkage(org uuid) RETURNS bigint
LANGUAGE sql STABLE AS
$$
  WITH walk AS (
    SELECT seq, prev_hash, hash,
           seq <> coalesce(lag(seq) OVER w, 0) + 1 AS bad_seq,
           prev_hash <> coalesce(lag(hash) OVER w, repeat('0', 64)) AS bad_link
    FROM audit_event WHERE organization_id = org
    WINDOW w AS (ORDER BY seq)
  ), tail AS (
    SELECT coalesce(max(seq), 0) AS last_seq, (array_agg(hash ORDER BY seq DESC))[1] AS last_hash FROM walk
  )
  SELECT coalesce(
    (SELECT min(seq) FROM walk WHERE bad_seq OR bad_link),
    (SELECT tail.last_seq + 1 FROM tail, audit_head h
       WHERE h.organization_id = org
         AND (h.last_seq <> tail.last_seq OR h.last_hash <> coalesce(tail.last_hash, repeat('0', 64))))
  )
$$;

GRANT SELECT ON audit_head TO marie_app;
GRANT SELECT, INSERT ON audit_event TO marie_app;
GRANT EXECUTE ON FUNCTION audit_head_lock() TO marie_app;
