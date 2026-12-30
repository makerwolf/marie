-- 0134 the addresses of agents, closed further (ADR-0073; review of 2026-12-30).
--
--   * the functions that change a number take the hash of the key, not the id of the upload or download: who does not hold the key changes nothing;
--   * a number is claimed or taken only while its upload or download is open (neither cancelled nor expired), in the same statement;
--   * agent_upload_hold: after the body has arrived and before anything is stored, the caller shows that the claim is still its own and gets it anew. A
--     claim that ended and was taken over by a second upload stores nothing;
--   * agent_upload_finish uses up only the claim of its caller and says whether it did;
--   * the receipt of a used number is one of the same organization.

DROP FUNCTION agent_upload_claim(uuid, integer, timestamptz);
DROP FUNCTION agent_upload_finish(uuid, integer, timestamptz, uuid);
DROP FUNCTION agent_upload_release(uuid, integer, timestamptz);
DROP FUNCTION agent_download_take(uuid, integer, timestamptz);

ALTER TABLE agent_upload_file ADD FOREIGN KEY (organization_id, receipt_id) REFERENCES receipt (organization_id, id);

-- Atomic: of two callers one gets true.
CREATE FUNCTION agent_upload_claim(p_hash bytea, p_number integer, p_now timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  UPDATE public.agent_upload_file f SET claimed_at = p_now
  FROM public.agent_upload u
  WHERE u.key_hash = p_hash AND u.cancelled_at IS NULL AND u.expires_at > p_now
    AND f.upload_id = u.id AND f.number = p_number AND f.used_at IS NULL
    AND (f.claimed_at IS NULL OR f.claimed_at < p_now - interval '5 minutes');
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n = 1;
END
$$;

CREATE FUNCTION agent_upload_hold(p_hash bytea, p_number integer, p_claimed_at timestamptz, p_now timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  UPDATE public.agent_upload_file f SET claimed_at = p_now
  FROM public.agent_upload u
  WHERE u.key_hash = p_hash AND u.cancelled_at IS NULL AND u.expires_at > p_now
    AND f.upload_id = u.id AND f.number = p_number AND f.used_at IS NULL AND f.claimed_at = p_claimed_at;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n = 1;
END
$$;

CREATE FUNCTION agent_upload_finish(p_hash bytea, p_number integer, p_claimed_at timestamptz, p_now timestamptz, p_receipt_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  -- Also when the upload was cancelled or ended meanwhile: the file is stored.
  UPDATE public.agent_upload_file f SET used_at = p_now, receipt_id = p_receipt_id
  FROM public.agent_upload u
  WHERE u.key_hash = p_hash AND f.upload_id = u.id AND f.number = p_number AND f.used_at IS NULL AND f.claimed_at = p_claimed_at;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n = 1;
END
$$;

-- Gives a number back. Only the claim of the caller: one that was taken over after five minutes stays.
CREATE FUNCTION agent_upload_release(p_hash bytea, p_number integer, p_claimed_at timestamptz) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  UPDATE public.agent_upload_file f SET claimed_at = NULL
  FROM public.agent_upload u
  WHERE u.key_hash = p_hash AND f.upload_id = u.id AND f.number = p_number AND f.used_at IS NULL AND f.claimed_at = p_claimed_at
$$;

-- Atomic: of two callers one gets true, and nobody after that.
CREATE FUNCTION agent_download_take(p_hash bytea, p_number integer, p_now timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  UPDATE public.agent_download_file f SET used_at = p_now
  FROM public.agent_download d
  WHERE d.key_hash = p_hash AND d.cancelled_at IS NULL AND d.expires_at > p_now AND f.download_id = d.id AND f.number = p_number AND f.used_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n = 1;
END
$$;

DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN
    ('agent_upload_claim', 'agent_upload_hold', 'agent_upload_finish', 'agent_upload_release', 'agent_download_take') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO marie_app', f);
  END LOOP;
END
$$;
