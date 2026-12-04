-- 0050 bank fetch schedule: the list of connections the scheduled fetch looks at (ADR-0032, section 5).
--
-- The schedule of the server runs without a person and without an organization in its session: it has to find, across all organizations,
-- the connections that are due. The application role reads the rows of its own organization only (row-level security, 0048), so this adds
-- one narrow SECURITY DEFINER function, owned by the owner role (which has the `definer_select` policy of 0048):
--
--   * It returns the connections that are `active` and nothing but what the schedule decides on: the organization, the bank account, the first
--     day of the fetch, and when and how the last fetch ended (a short code). No connection data, no IBAN, no bank name, no consent date.
--   * The application role may run it (like the sign-in functions of 0009 and 0010 and unlike the key rotation of 0048): the server
--     needs it while it runs, with no operator in front of it. It gives that role the ids of the connections that are active across
--     organizations, and the time of their last fetch; the fetch itself then runs as an ordinary command inside the organization.
--
-- A renewal (`bank_connection.renew`) needs no change here: it replaces the sealed data, sets the status and the end of the consent, which
-- the guard of 0048 allows.

CREATE FUNCTION public.bank_connection_schedule()
RETURNS TABLE (organization_id uuid, bank_account_id uuid, fetched_from date, last_fetch_at timestamptz, last_fetch_result text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT c.organization_id, c.bank_account_id, c.fetched_from, c.last_fetch_at, c.last_fetch_result
  FROM public.bank_connection c
  WHERE c.status = 'active'
  ORDER BY c.last_fetch_at NULLS FIRST, c.id
$$;
COMMENT ON FUNCTION public.bank_connection_schedule() IS 'The active bank connections across organizations with when their last fetch ended; for the scheduled fetch of the server (ADR-0032). Returns no secret.';

REVOKE ALL ON FUNCTION public.bank_connection_schedule() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.bank_connection_schedule() TO marie_app;
