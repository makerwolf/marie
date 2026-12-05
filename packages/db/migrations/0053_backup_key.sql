-- 0053 backup_key: the backup key of the installation, its owner and the record of finished backups (ADR-0034).
--
--   * installation: one row. It names the person who owns the installation (the one who set it up). Only that person may create a backup key.
--     The migration enters the oldest user if there is one; the first-run setup enters the person it creates (`installation_owner_set_initial`).
--     Nothing changes it afterwards (no transfer is built).
--   * backup_key: the keys that encrypt backup archives, each stored sealed with MARIE_SECRET_KEY like the other secrets (layout checked as in 0051).
--     Append-only: a key is never deleted and never changed except by the re-seal of the operator command (the sealed value only, compare and set).
--     The newest key (highest seq) is the current one; older ones stay so that older archives can still be opened.
--   * backup_run: one row per finished backup, written by the script on the host (`backup-recorded`). Append-only.
--   * These tables belong to the installation, not to an organization. Like the sign-in tables of 0009 the application role has no privilege on them:
--     row-level security is forced and only the migration owner (thereby its SECURITY DEFINER functions) has a policy. The application reaches them through
--     `installation_*` and `backup_*` functions; those that hand out sealed keys raise unless the given user is the installation owner. The functions of
--     the operator commands (`backup_key_sealed_list`, `backup_key_reseal`, `backup_run_record`) are for the owner role only (revoked from marie_app and
--     PUBLIC, as in 0051).

CREATE TABLE installation (
  singleton     boolean     PRIMARY KEY DEFAULT true CHECK (singleton),
  owner_user_id uuid        NOT NULL REFERENCES app_user (id),
  set_at        timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE installation IS 'The installation''s owner: the person who set it up (ADR-0034). Set once.';

CREATE TABLE backup_key (
  seq             bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  id              uuid        NOT NULL UNIQUE,
  -- 0x01 | key id (4) | nonce (12) | ciphertext | tag (16): the layout of a sealed value
  key_sealed      bytea       NOT NULL CHECK (length(key_sealed) >= 34 AND get_byte(key_sealed, 0) = 1),
  -- first 8 hex characters of the SHA-256 of the 32 key bytes, for display
  fingerprint     text        NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{8}$'),
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by_user uuid        NOT NULL REFERENCES app_user (id)
);
COMMENT ON TABLE backup_key IS 'Backup keys, sealed with MARIE_SECRET_KEY, append-only; the newest is the current one (ADR-0034).';

CREATE TABLE backup_run (
  seq             bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  finished_at     timestamptz NOT NULL DEFAULT now(),
  encrypted       boolean     NOT NULL,
  key_fingerprint text        CHECK (key_fingerprint ~ '^[0-9a-f]{8}$'),
  archive_name    text        NOT NULL CHECK (length(btrim(archive_name)) BETWEEN 1 AND 255),
  CHECK (encrypted = (key_fingerprint IS NOT NULL))
);
COMMENT ON TABLE backup_run IS 'Finished backups, recorded by the script on the host; append-only (ADR-0034).';

DO $$
DECLARE
  owner_role name := current_user;
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['installation', 'backup_key', 'backup_run'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', t);
    EXECUTE format('REVOKE ALL ON %I FROM marie_app', t);
    -- Only the migration owner (and thereby its definer functions) has a policy. marie_app has none and no grant.
    EXECUTE format('CREATE POLICY definer_only ON %I TO %I USING (true) WITH CHECK (true)', t, owner_role);
  END LOOP;
END
$$;

-- Append-only. A key row changes only in its sealed value (the re-seal of key rotation); nothing is deleted or truncated.
CREATE FUNCTION public.backup_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS
$$
BEGIN
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'backup_key' THEN
    IF NEW.seq = OLD.seq AND NEW.id = OLD.id AND NEW.fingerprint = OLD.fingerprint
       AND NEW.created_at = OLD.created_at AND NEW.created_by_user = OLD.created_by_user THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'marie:backup_append_only: % can only be appended to', TG_TABLE_NAME USING ERRCODE = 'P0001';
END
$$;
CREATE TRIGGER backup_key_guard BEFORE UPDATE OR DELETE ON backup_key FOR EACH ROW EXECUTE FUNCTION public.backup_append_only();
CREATE TRIGGER backup_key_truncate BEFORE TRUNCATE ON backup_key FOR EACH STATEMENT EXECUTE FUNCTION public.backup_append_only();
CREATE TRIGGER backup_run_guard BEFORE UPDATE OR DELETE ON backup_run FOR EACH ROW EXECUTE FUNCTION public.backup_append_only();
CREATE TRIGGER backup_run_truncate BEFORE TRUNCATE ON backup_run FOR EACH STATEMENT EXECUTE FUNCTION public.backup_append_only();

-- The owner is never changed or removed.
CREATE FUNCTION public.installation_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS
$$
BEGIN
  RAISE EXCEPTION 'marie:installation_owner_kept: the owner of the installation cannot change' USING ERRCODE = 'P0001';
END
$$;
CREATE TRIGGER installation_guard BEFORE UPDATE OR DELETE ON installation FOR EACH ROW EXECUTE FUNCTION public.installation_guard();
CREATE TRIGGER installation_truncate BEFORE TRUNCATE ON installation FOR EACH STATEMENT EXECUTE FUNCTION public.installation_guard();

-- An existing installation: the oldest user owns it.
INSERT INTO installation (owner_user_id)
SELECT u.id FROM app_user u ORDER BY u.created_at, u.id LIMIT 1;

-- ---------------------------------------------------------------------------------------------------------------
-- functions for the application role
-- ---------------------------------------------------------------------------------------------------------------

-- The first-run setup enters the person it creates, only while no owner is set. True if this call set it.
CREATE FUNCTION public.installation_owner_set_initial(p_user_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  INSERT INTO public.installation (owner_user_id) VALUES (p_user_id) ON CONFLICT (singleton) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n = 1;
END
$$;

-- The owner of the installation (no row: none is set).
CREATE FUNCTION public.installation_owner() RETURNS TABLE (user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT i.owner_user_id FROM public.installation i
$$;

-- What the page shows; no secrets. One row always.
CREATE FUNCTION public.backup_status()
RETURNS TABLE (key_count integer, key_set_at timestamptz, key_fingerprint text, last_finished_at timestamptz, last_encrypted boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT
    (SELECT count(*)::integer FROM public.backup_key),
    (SELECT k.created_at FROM public.backup_key k ORDER BY k.seq DESC LIMIT 1),
    (SELECT k.fingerprint FROM public.backup_key k ORDER BY k.seq DESC LIMIT 1),
    (SELECT r.finished_at FROM public.backup_run r ORDER BY r.seq DESC LIMIT 1),
    (SELECT r.encrypted FROM public.backup_run r ORDER BY r.seq DESC LIMIT 1)
$$;

-- Adds a key. Raises unless the user owns the installation.
CREATE FUNCTION public.backup_key_add(p_user_id uuid, p_id uuid, p_key_sealed bytea, p_fingerprint text, p_now timestamptz) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM public.installation i WHERE i.owner_user_id = p_user_id) THEN
    RAISE EXCEPTION 'marie:not_installation_owner: only the owner of the installation may set the backup key' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO public.backup_key (id, key_sealed, fingerprint, created_at, created_by_user) VALUES (p_id, p_key_sealed, p_fingerprint, p_now, p_user_id);
END
$$;

-- All sealed keys, newest first (for the recovery sheet). Raises unless the user owns the installation.
CREATE FUNCTION public.backup_key_list_for_owner(p_user_id uuid)
RETURNS TABLE (id uuid, key_sealed bytea, fingerprint text, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM public.installation i WHERE i.owner_user_id = p_user_id) THEN
    RAISE EXCEPTION 'marie:not_installation_owner: only the owner of the installation may read the backup keys' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY SELECT k.id, k.key_sealed, k.fingerprint, k.created_at FROM public.backup_key k ORDER BY k.seq DESC;
END
$$;

DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('installation_owner_set_initial', 'installation_owner', 'backup_status', 'backup_key_add', 'backup_key_list_for_owner') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO marie_app', f);
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- functions for the operator commands: the owner role only (see 0043, 0047, 0051)
-- ---------------------------------------------------------------------------------------------------------------

-- All sealed keys, newest first (the current one first).
CREATE FUNCTION public.backup_key_sealed_list() RETURNS TABLE (id uuid, key_sealed bytea, fingerprint text, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT k.id, k.key_sealed, k.fingerprint, k.created_at FROM public.backup_key k ORDER BY k.seq DESC
$$;

-- Compare-and-set: replaces key_sealed only while it still equals what was read. True if it did.
CREATE FUNCTION public.backup_key_reseal(p_id uuid, p_old_sealed bytea, p_new_sealed bytea) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  UPDATE public.backup_key SET key_sealed = p_new_sealed WHERE id = p_id AND key_sealed = p_old_sealed;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n = 1;
END
$$;

-- A finished backup, written by the script on the host.
CREATE FUNCTION public.backup_run_record(p_archive_name text, p_encrypted boolean, p_key_fingerprint text, p_now timestamptz) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  INSERT INTO public.backup_run (finished_at, encrypted, key_fingerprint, archive_name) VALUES (p_now, p_encrypted, p_key_fingerprint, p_archive_name)
$$;

DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('backup_key_sealed_list', 'backup_key_reseal', 'backup_run_record') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM marie_app', f);
  END LOOP;
END
$$;
