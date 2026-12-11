-- 0077 inquiries (ADR-0048 sections 5 and 6): questions between the members of an organization and its tax advisors.
--
--   * `inquiry`: asked by one person from one side, about at most one thing (receipt, invoice, estimate, entry, bank transaction, asset, VAT
--     return) or about none. No foreign key to the thing: it is checked to exist when asking, and an inquiry is kept as long as the records are.
--     An inquiry is never deleted; only `done_at` and `done_by` change.
--   * `inquiry_post`: one text by one person. A sent post is never changed or deleted. A draft (an agent never sends) can be sent or deleted;
--     it gets its running number within the inquiry when it is sent, so a post sent later never sorts below a read mark that passed it.
--   * `inquiry_read_mark`: per person and inquiry the highest post number seen.
--   * `inquiry_mail_mark`: per person the newest `sent_at` a notification mail covered.
--   * `inquiry_notify`: when "notify now" was last used, per organization and side (at most once per ten minutes).
--   * `inquiry_mail_schedule()`: the organizations that have sent posts and mail set up, for the daily job of the server (as 0050 and 0069).

CREATE TABLE inquiry (
  id              uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid        NOT NULL REFERENCES organization (id),
  asked_by        uuid        NOT NULL REFERENCES app_user (id),
  asking_side     text        NOT NULL CHECK (asking_side IN ('organization', 'advisor')),
  subject_kind    text        CHECK (subject_kind IN ('receipt', 'invoice', 'estimate', 'journal_entry', 'bank_transaction', 'asset', 'vat_return')),
  subject_id      uuid,
  created_at      timestamptz NOT NULL,
  done_at         timestamptz,
  done_by         uuid        REFERENCES app_user (id),
  UNIQUE (organization_id, id),
  CHECK ((subject_kind IS NULL) = (subject_id IS NULL)),
  CHECK ((done_at IS NULL) = (done_by IS NULL))
);
CREATE INDEX inquiry_by_subject ON inquiry (organization_id, subject_kind, subject_id) WHERE subject_id IS NOT NULL;

CREATE TABLE inquiry_post (
  id              uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid        NOT NULL REFERENCES organization (id),
  inquiry_id      uuid        NOT NULL,
  author_id       uuid        NOT NULL REFERENCES app_user (id),
  -- the author's side at the time of writing
  side            text        NOT NULL CHECK (side IN ('organization', 'advisor')),
  body            text        NOT NULL CHECK (char_length(body) BETWEEN 1 AND 5000),
  state           text        NOT NULL CHECK (state IN ('draft', 'sent')),
  -- null while a draft
  number          integer     CHECK (number >= 1),
  created_at      timestamptz NOT NULL,
  sent_at         timestamptz,
  -- the grant of the agent that made the draft; the author is the person the agent acts for
  grant_id        uuid,
  FOREIGN KEY (organization_id, inquiry_id) REFERENCES inquiry (organization_id, id),
  CHECK ((state = 'draft' AND number IS NULL AND sent_at IS NULL) OR (state = 'sent' AND number IS NOT NULL AND sent_at IS NOT NULL)),
  UNIQUE (inquiry_id, number)
);
CREATE INDEX inquiry_post_by_inquiry ON inquiry_post (organization_id, inquiry_id, number);
CREATE INDEX inquiry_post_sent ON inquiry_post (organization_id, sent_at) WHERE state = 'sent';

CREATE TABLE inquiry_read_mark (
  organization_id uuid        NOT NULL REFERENCES organization (id),
  user_id         uuid        NOT NULL REFERENCES app_user (id),
  inquiry_id      uuid        NOT NULL,
  seen_number     integer     NOT NULL CHECK (seen_number >= 0),
  updated_at      timestamptz NOT NULL,
  PRIMARY KEY (organization_id, user_id, inquiry_id),
  FOREIGN KEY (organization_id, inquiry_id) REFERENCES inquiry (organization_id, id)
);

CREATE TABLE inquiry_mail_mark (
  organization_id uuid        NOT NULL REFERENCES organization (id),
  user_id         uuid        NOT NULL REFERENCES app_user (id),
  mailed_through  timestamptz NOT NULL,
  updated_at      timestamptz NOT NULL,
  PRIMARY KEY (organization_id, user_id)
);

CREATE TABLE inquiry_notify (
  organization_id uuid        NOT NULL REFERENCES organization (id),
  side            text        NOT NULL CHECK (side IN ('organization', 'advisor')),
  notified_at     timestamptz NOT NULL,
  PRIMARY KEY (organization_id, side)
);

-- ---------------------------------------------------------------------------------------------------
CREATE FUNCTION inquiry_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'marie:inquiry_kept: an inquiry is never deleted'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (NEW.id, NEW.organization_id, NEW.asked_by, NEW.asking_side, NEW.subject_kind, NEW.subject_id, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.organization_id, OLD.asked_by, OLD.asking_side, OLD.subject_kind, OLD.subject_id, OLD.created_at) THEN
    RAISE EXCEPTION 'marie:inquiry_frozen: only the done marks of an inquiry change'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER inquiry_guard BEFORE UPDATE OR DELETE ON inquiry FOR EACH ROW EXECUTE FUNCTION inquiry_guard();

CREATE FUNCTION inquiry_post_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.state <> 'draft' THEN
      RAISE EXCEPTION 'marie:post_kept: a sent post is never deleted'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.state <> 'draft' THEN
      RAISE EXCEPTION 'marie:post_kept: a sent post is never changed'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.state <> 'sent'
       OR (NEW.id, NEW.organization_id, NEW.inquiry_id, NEW.author_id, NEW.side, NEW.body, NEW.created_at, NEW.grant_id)
          IS DISTINCT FROM (OLD.id, OLD.organization_id, OLD.inquiry_id, OLD.author_id, OLD.side, OLD.body, OLD.created_at, OLD.grant_id) THEN
      RAISE EXCEPTION 'marie:post_frozen: a draft can only be sent as it is, or deleted'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER inquiry_post_guard BEFORE UPDATE OR DELETE ON inquiry_post FOR EACH ROW EXECUTE FUNCTION inquiry_post_guard();

CREATE FUNCTION inquiry_reject_truncate() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  RAISE EXCEPTION 'marie:inquiry_kept: inquiries and their posts are never truncated'
    USING ERRCODE = 'integrity_constraint_violation';
END
$$;
CREATE TRIGGER inquiry_truncate BEFORE TRUNCATE ON inquiry FOR EACH STATEMENT EXECUTE FUNCTION inquiry_reject_truncate();
CREATE TRIGGER inquiry_post_truncate BEFORE TRUNCATE ON inquiry_post FOR EACH STATEMENT EXECUTE FUNCTION inquiry_reject_truncate();

-- ---------------------------------------------------------------------------------------------------
-- Tenant isolation and grants.
ALTER TABLE inquiry ENABLE ROW LEVEL SECURITY;
ALTER TABLE inquiry FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON inquiry USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
ALTER TABLE inquiry_post ENABLE ROW LEVEL SECURITY;
ALTER TABLE inquiry_post FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON inquiry_post USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
ALTER TABLE inquiry_read_mark ENABLE ROW LEVEL SECURITY;
ALTER TABLE inquiry_read_mark FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON inquiry_read_mark USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
ALTER TABLE inquiry_mail_mark ENABLE ROW LEVEL SECURITY;
ALTER TABLE inquiry_mail_mark FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON inquiry_mail_mark USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
ALTER TABLE inquiry_notify ENABLE ROW LEVEL SECURITY;
ALTER TABLE inquiry_notify FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON inquiry_notify USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());

GRANT SELECT, INSERT ON inquiry TO marie_app;
GRANT UPDATE (done_at, done_by) ON inquiry TO marie_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON inquiry_post TO marie_app;
GRANT SELECT, INSERT, UPDATE ON inquiry_read_mark, inquiry_mail_mark, inquiry_notify TO marie_app;

-- ---------------------------------------------------------------------------------------------------
-- The daily job finds the organizations with something to mail across organizations: one narrow SECURITY DEFINER function, as 0050 and 0069.
-- It returns organization ids and nothing else.
DO $$
DECLARE
  owner_role name := current_user;
BEGIN
  EXECUTE format('CREATE POLICY definer_select ON public.inquiry_post FOR SELECT TO %I USING (true)', owner_role);
END
$$;

CREATE FUNCTION public.inquiry_mail_schedule()
RETURNS TABLE (organization_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT DISTINCT p.organization_id
  FROM public.inquiry_post p
  WHERE p.state = 'sent'
    AND EXISTS (SELECT FROM public.mail_settings m WHERE m.organization_id = p.organization_id)
  ORDER BY p.organization_id
$$;
COMMENT ON FUNCTION public.inquiry_mail_schedule() IS 'The organizations that have sent inquiry posts and mail settings; for the daily mail job of the server (ADR-0048). Returns ids only.';
REVOKE ALL ON FUNCTION public.inquiry_mail_schedule() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.inquiry_mail_schedule() TO marie_app;
