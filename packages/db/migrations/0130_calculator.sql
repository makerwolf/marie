-- 0130 The calculator (ADR-0079, slice 2): its setting, the calculations and the questions to a model.
--
--   * calculation_setting: at most one row per organization; none, or `state` 'off': no model is asked. Provider, address and network are a copy of those of
--     `extraction_setting` when the calculator was turned on, so that a consent withdrawn there leaves this one. `send` holds the kinds of data that go to a model, chosen for
--     `send_host`; the consent for a public host names the same kinds. The surcharge and the reserve (hundredths of a percent) and the rules in words hold with and without a model.
--   * calculation: a working paper, no part of the books. It can be changed and deleted. Purchase prices and surcharges stay in `lines`.
--   * calculation_run: one question to a model, with where it went and which kinds of data went along. `waiting` and `working` rows are the queue, so a restart loses nothing.
--     A run outlives its calculation (without its text, which was never in it): the tokens of the month stay right, and what went to a host stays known.

CREATE TABLE calculation_setting (
  organization_id       uuid        PRIMARY KEY REFERENCES organization (id),
  state                 text        NOT NULL DEFAULT 'off' CHECK (state IN ('off', 'on')),
  provider              text        CHECK (provider IN ('ollama', 'openai_compatible')),
  url                   text        CHECK (length(url) BETWEEN 1 AND 500),
  trusted_network       boolean     NOT NULL DEFAULT false,
  model                 text        CHECK (length(btrim(model)) BETWEEN 1 AND 300),
  reasoning_effort      text        CHECK (reasoning_effort ~ '^[a-z][a-z_-]{0,31}$'),
  send                  text[]      NOT NULL DEFAULT '{}' CHECK (send <@ ARRAY['item_names', 'item_descriptions', 'item_prices', 'rules', 'percentages']),
  send_host             text        CHECK (length(send_host) BETWEEN 1 AND 253),
  consent               jsonb       CHECK (jsonb_typeof(consent) = 'object'),
  consent_at            timestamptz,
  consent_by            text        CHECK (length(consent_by) BETWEEN 1 AND 200),
  surcharge_bp          integer     NOT NULL DEFAULT 0 CHECK (surcharge_bp BETWEEN 0 AND 100000),
  reserve_bp            integer     NOT NULL DEFAULT 0 CHECK (reserve_bp BETWEEN 0 AND 100000),
  rules                 text[]      NOT NULL DEFAULT '{}' CHECK (cardinality(rules) <= 30),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  updated_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  updated_by_actor_id   text        NOT NULL DEFAULT app_actor_id(),
  CONSTRAINT calculation_setting_shape CHECK (
    (state = 'on' AND provider IS NOT NULL AND url IS NOT NULL AND model IS NOT NULL)
    OR (state = 'off' AND provider IS NULL AND url IS NULL AND model IS NULL AND reasoning_effort IS NULL AND NOT trusted_network)
  ),
  CONSTRAINT calculation_setting_consent_whole CHECK (num_nonnulls(consent, consent_at, consent_by) IN (0, 3))
);
COMMENT ON TABLE calculation_setting IS 'How the organization calculates: which model is asked, what it may see, and surcharge, reserve and rules (ADR-0079). No row: not set up.';

CREATE TABLE calculation (
  id                    uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id       uuid        NOT NULL REFERENCES organization (id),
  title                 text        CHECK (length(title) BETWEEN 1 AND 200),
  told                  text        NOT NULL CHECK (length(told) BETWEEN 1 AND 8000),
  version               integer     NOT NULL DEFAULT 1 CHECK (version >= 1),
  lines                 jsonb       NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(lines) = 'array'),
  -- lines of the model that the person took out: they do not come back in the next round
  removed               jsonb       NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(removed) = 'array'),
  -- names of lines of the last answer that were not taken over, because the person's own line stands or they took it out
  left_out              text[]      NOT NULL DEFAULT '{}',
  questions             jsonb       NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(questions) = 'array'),
  -- a price for the whole project that stands in the text, in cents; it changes no line
  told_total            bigint      CHECK (told_total > 0),
  surcharge_bp          integer     NOT NULL CHECK (surcharge_bp BETWEEN 0 AND 100000),
  reserve_bp            integer     NOT NULL CHECK (reserve_bp BETWEEN 0 AND 100000),
  estimate_id           uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  created_by_actor_id   text        NOT NULL DEFAULT app_actor_id(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, estimate_id) REFERENCES document (organization_id, id) ON DELETE SET NULL (estimate_id)
);
CREATE INDEX calculation_newest ON calculation (organization_id, id DESC);
CREATE INDEX calculation_estimate ON calculation (organization_id, estimate_id) WHERE estimate_id IS NOT NULL;
COMMENT ON TABLE calculation IS 'A project told in words and the lines calculated from it (ADR-0079). A working paper: no part of the books, can be deleted.';

CREATE TABLE calculation_run (
  id               uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id  uuid        NOT NULL REFERENCES organization (id),
  calculation_id   uuid,
  state            text        NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'working', 'done', 'failed')),
  -- the person it is asked for
  requested_by     text        NOT NULL CHECK (length(requested_by) BETWEEN 1 AND 200),
  -- how often it was begun; a run that ended the server twice is not begun again
  starts           integer     NOT NULL DEFAULT 0 CHECK (starts >= 0),
  failure          text        CHECK (failure ~ '^[a-z][a-z_]{0,60}$'),
  provider         text        CHECK (length(provider) BETWEEN 1 AND 50),
  host             text        CHECK (length(host) BETWEEN 1 AND 253),
  model            text        CHECK (length(model) BETWEEN 1 AND 300),
  prompt_version   text        CHECK (length(prompt_version) BETWEEN 1 AND 40),
  sent             text[]      NOT NULL DEFAULT '{}',
  items_sent       integer     NOT NULL DEFAULT 0 CHECK (items_sent >= 0),
  items_total      integer     NOT NULL DEFAULT 0 CHECK (items_total >= 0),
  tokens_in        integer     NOT NULL DEFAULT 0 CHECK (tokens_in >= 0),
  tokens_out       integer     NOT NULL DEFAULT 0 CHECK (tokens_out >= 0),
  duration_ms      integer     CHECK (duration_ms >= 0),
  created_at       timestamptz NOT NULL DEFAULT now(),
  finished_at      timestamptz,
  FOREIGN KEY (organization_id, calculation_id) REFERENCES calculation (organization_id, id) ON DELETE SET NULL (calculation_id),
  CHECK ((state IN ('done', 'failed')) = (finished_at IS NOT NULL)),
  CHECK ((state = 'failed') = (failure IS NOT NULL))
);
CREATE UNIQUE INDEX calculation_run_one_open ON calculation_run (organization_id, calculation_id) WHERE state IN ('waiting', 'working');
CREATE INDEX calculation_run_of ON calculation_run (organization_id, calculation_id, id DESC);
COMMENT ON TABLE calculation_run IS 'One question of the calculator to a model: where it went, which kinds of data went along, how it ended (ADR-0079). Never the text or the answer.';

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['calculation_setting', 'calculation', 'calculation_run'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate()', t || '_truncate', t);
  END LOOP;
END
$$;
GRANT SELECT, INSERT, UPDATE ON calculation_setting TO marie_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON calculation TO marie_app;
GRANT SELECT, INSERT, UPDATE ON calculation_run TO marie_app;

CREATE FUNCTION public.calculation_setting_stamp() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS
$$
BEGIN
  NEW.updated_at := now();
  NEW.updated_by_actor_type := public.app_actor_type();
  NEW.updated_by_actor_id := public.app_actor_id();
  RETURN NEW;
END
$$;
CREATE TRIGGER calculation_setting_stamp BEFORE INSERT OR UPDATE ON calculation_setting FOR EACH ROW EXECUTE FUNCTION public.calculation_setting_stamp();

-- The queue is found across organizations when the server starts: the application role reads one organization at a time, so one narrow function of the owner role
-- returns ids and nothing else (as 0069).
DO $$
DECLARE
  owner_role name := current_user;
BEGIN
  EXECUTE format('CREATE POLICY definer_select ON public.calculation_run FOR SELECT TO %I USING (true)', owner_role);
END
$$;
CREATE FUNCTION public.calculation_open_runs() RETURNS TABLE (organization_id uuid, run_id uuid, requested_by text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT r.organization_id, r.id, r.requested_by FROM public.calculation_run r WHERE r.state IN ('waiting', 'working') ORDER BY r.id
$$;
COMMENT ON FUNCTION public.calculation_open_runs() IS 'The questions of the calculator that wait for a model, across organizations; for the job of the server (ADR-0079). Returns ids.';
REVOKE ALL ON FUNCTION public.calculation_open_runs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.calculation_open_runs() TO marie_app;
