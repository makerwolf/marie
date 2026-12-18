-- 0101 themes of a person (ADR-0061, slice 1): a theme is a file of colours that belongs to the person, not to an organization.
--   * `user_theme` holds the parsed theme file (the server checks format, colours and contrast before it stores);
--   * `app_user.theme_choice` is the person's choice: NULL (nothing chosen), 'builtin:<key>' or the uuid of an own theme.
-- Like the sessions, the table is reached through SECURITY DEFINER functions only: marie_app has no policy and no grant on it.

CREATE TABLE user_theme (
  id         uuid        PRIMARY KEY DEFAULT uuidv7(),
  user_id    uuid        NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
  name       text        NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  theme      jsonb       NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX user_theme_by_user ON user_theme (user_id, created_at, id);

ALTER TABLE app_user ADD COLUMN theme_choice text CHECK (theme_choice IS NULL OR length(theme_choice) <= 64);

DO $$
DECLARE
  owner_role name := current_user;
BEGIN
  ALTER TABLE user_theme ENABLE ROW LEVEL SECURITY;
  ALTER TABLE user_theme FORCE ROW LEVEL SECURITY;
  EXECUTE format('CREATE POLICY definer_only ON user_theme TO %I USING (true) WITH CHECK (true)', owner_role);
END
$$;

CREATE FUNCTION auth_theme_list(p_user_id uuid) RETURNS TABLE (id uuid, name text, theme jsonb, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT t.id, t.name, t.theme, t.created_at FROM public.user_theme t WHERE t.user_id = p_user_id ORDER BY t.created_at, t.id
$$;

CREATE FUNCTION auth_theme_choice_get(p_user_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT u.theme_choice FROM public.app_user u WHERE u.id = p_user_id
$$;

-- NULL when the person already has p_limit themes. The person's row is locked so that two uploads at once cannot pass the limit.
CREATE FUNCTION auth_theme_create(p_user_id uuid, p_name text, p_theme jsonb, p_limit integer) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  new_id uuid;
BEGIN
  PERFORM 1 FROM public.app_user u WHERE u.id = p_user_id FOR UPDATE;
  IF (SELECT count(*) FROM public.user_theme t WHERE t.user_id = p_user_id) >= p_limit THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.user_theme (user_id, name, theme) VALUES (p_user_id, p_name, p_theme) RETURNING public.user_theme.id INTO new_id;
  RETURN new_id;
END
$$;

-- The name column and the name inside the file stay one.
CREATE FUNCTION auth_theme_rename(p_user_id uuid, p_id uuid, p_name text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  UPDATE public.user_theme SET name = p_name, theme = jsonb_set(theme, '{name}', to_jsonb(p_name)) WHERE id = p_id AND user_id = p_user_id;
  RETURN FOUND;
END
$$;

-- Deleting the chosen theme leaves nothing chosen.
CREATE FUNCTION auth_theme_delete(p_user_id uuid, p_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  DELETE FROM public.user_theme WHERE id = p_id AND user_id = p_user_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  UPDATE public.app_user SET theme_choice = NULL WHERE id = p_user_id AND theme_choice = p_id::text;
  RETURN true;
END
$$;

-- A built-in key is checked by the server; an own theme must exist and belong to the person.
CREATE FUNCTION auth_theme_choice_set(p_user_id uuid, p_choice text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF p_choice IS NOT NULL AND p_choice NOT LIKE 'builtin:%'
     AND NOT EXISTS (SELECT 1 FROM public.user_theme t WHERE t.user_id = p_user_id AND t.id::text = p_choice) THEN
    RETURN false;
  END IF;
  UPDATE public.app_user SET theme_choice = p_choice WHERE id = p_user_id;
  RETURN true;
END
$$;

REVOKE ALL ON FUNCTION auth_theme_list(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_theme_choice_get(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_theme_create(uuid, text, jsonb, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_theme_rename(uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_theme_delete(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_theme_choice_set(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_theme_list(uuid) TO marie_app;
GRANT EXECUTE ON FUNCTION auth_theme_choice_get(uuid) TO marie_app;
GRANT EXECUTE ON FUNCTION auth_theme_create(uuid, text, jsonb, integer) TO marie_app;
GRANT EXECUTE ON FUNCTION auth_theme_rename(uuid, uuid, text) TO marie_app;
GRANT EXECUTE ON FUNCTION auth_theme_delete(uuid, uuid) TO marie_app;
GRANT EXECUTE ON FUNCTION auth_theme_choice_set(uuid, text) TO marie_app;
