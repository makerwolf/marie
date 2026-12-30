-- 0135 guards of rows that had none (review of 2026-12-30, M-7 and M-10).
--
--   * document_title (0112), record_note (0122, 0123): what a title or a note belongs to never changes, a note counts its versions one by one, and every
--     change is stamped with who made it and when, whatever the statement says.
--   * contact_person (0115): a person that a stored revision of an invoice names is not deleted. document_revision has no foreign key to the person, so the
--     database did not refuse it; restoring that revision would have failed later.
--   * extraction_token (0103), bank_erste_connect (0125), bank_fetch_key (0051): the actor `key-rotation` is a setting of the session, which the role of the
--     application can write too. The exception for the operator command now needs the owner role and keeps the stamps as they were.
--
-- Existing rows are not changed.

CREATE FUNCTION public.document_title_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS
$$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.id, NEW.organization_id, NEW.document_id, NEW.archived_invoice_id)
     IS DISTINCT FROM (OLD.id, OLD.organization_id, OLD.document_id, OLD.archived_invoice_id) THEN
    RAISE EXCEPTION 'marie:title_kept: a title stays with its document' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  NEW.updated_at := now();
  NEW.updated_by_actor_type := public.app_actor_type();
  NEW.updated_by_actor_id := public.app_actor_id();
  IF NEW.updated_by_actor_type IS NULL OR NEW.updated_by_actor_id IS NULL THEN
    RAISE EXCEPTION 'marie:actor_missing: changing a title needs app.actor_type and app.actor_id' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER document_title_guard BEFORE INSERT OR UPDATE ON document_title
  FOR EACH ROW EXECUTE FUNCTION public.document_title_guard();

CREATE FUNCTION public.record_note_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS
$$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.id, NEW.organization_id, NEW.journal_entry_id, NEW.receipt_id, NEW.bank_transaction_id, NEW.document_id, NEW.archived_invoice_id)
       IS DISTINCT FROM (OLD.id, OLD.organization_id, OLD.journal_entry_id, OLD.receipt_id, OLD.bank_transaction_id, OLD.document_id, OLD.archived_invoice_id) THEN
      RAISE EXCEPTION 'marie:note_kept: a note stays with its record' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.version <> OLD.version + 1 THEN
      RAISE EXCEPTION 'marie:note_version: a change of a note counts its version up by one' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  NEW.updated_at := now();
  NEW.updated_by_actor_type := public.app_actor_type();
  NEW.updated_by_actor_id := public.app_actor_id();
  IF NEW.updated_by_actor_type IS NULL OR NEW.updated_by_actor_id IS NULL THEN
    RAISE EXCEPTION 'marie:actor_missing: changing a note needs app.actor_type and app.actor_id' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER record_note_guard BEFORE INSERT OR UPDATE ON record_note
  FOR EACH ROW EXECUTE FUNCTION public.record_note_guard();

CREATE FUNCTION public.contact_person_delete_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS
$$
BEGIN
  IF EXISTS (SELECT FROM public.document_revision r WHERE r.organization_id = OLD.organization_id AND r.contact_person_id = OLD.id) THEN
    RAISE EXCEPTION 'marie:contact_person_in_use: a stored revision of an invoice names this person; archive the person instead' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN OLD;
END
$$;
CREATE TRIGGER contact_person_delete_guard BEFORE DELETE ON contact_person
  FOR EACH ROW EXECUTE FUNCTION public.contact_person_delete_guard();
CREATE INDEX document_revision_by_contact_person ON document_revision (organization_id, contact_person_id) WHERE contact_person_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.extraction_token_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS
$$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.organization_id <> OLD.organization_id THEN
    RAISE EXCEPTION 'marie:settings_kept: the organization of the extraction token cannot change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- A re-seal by the operator command (key rotation, owner role) changes the sealed value only: it keeps who set the token and when.
  IF TG_OP = 'UPDATE' AND public.app_actor_id() = 'key-rotation' AND current_user <> 'marie_app' THEN
    NEW.set_at := OLD.set_at;
    NEW.set_by_actor_type := OLD.set_by_actor_type;
    NEW.set_by_actor_id := OLD.set_by_actor_id;
    RETURN NEW;
  END IF;
  NEW.set_at := now();
  NEW.set_by_actor_type := public.app_actor_type();
  NEW.set_by_actor_id := public.app_actor_id();
  IF NEW.set_by_actor_type IS NULL OR NEW.set_by_actor_id IS NULL THEN
    RAISE EXCEPTION 'marie:actor_missing: changing the extraction token needs app.actor_type and app.actor_id' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION public.bank_erste_connect_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS
$$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.organization_id <> OLD.organization_id THEN
    RAISE EXCEPTION 'marie:settings_kept: the organization of the Erste Connect credentials cannot change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- A re-seal by the operator command (key rotation, owner role) changes the sealed value only: it keeps who set the credentials and when.
  IF TG_OP = 'UPDATE' AND NEW.environment = OLD.environment AND NEW.client_id = OLD.client_id AND NEW.certificate_until = OLD.certificate_until
     AND public.app_actor_id() = 'key-rotation' AND current_user <> 'marie_app' THEN
    NEW.set_at := OLD.set_at;
    NEW.set_by_actor_type := OLD.set_by_actor_type;
    NEW.set_by_actor_id := OLD.set_by_actor_id;
    RETURN NEW;
  END IF;
  NEW.set_at := now();
  NEW.set_by_actor_type := public.app_actor_type();
  NEW.set_by_actor_id := public.app_actor_id();
  IF NEW.set_by_actor_type IS NULL OR NEW.set_by_actor_id IS NULL THEN
    RAISE EXCEPTION 'marie:actor_missing: changing the Erste Connect credentials needs app.actor_type and app.actor_id' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION public.bank_fetch_key_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS
$$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.organization_id <> OLD.organization_id THEN
    RAISE EXCEPTION 'marie:settings_kept: the organization of the bank fetch key cannot change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- A re-seal by the operator command (key rotation, owner role) changes the sealed value only: it keeps who set the key and when.
  IF TG_OP = 'UPDATE' AND NEW.key_id = OLD.key_id AND NEW.provider = OLD.provider AND public.app_actor_id() = 'key-rotation' AND current_user <> 'marie_app' THEN
    NEW.set_at := OLD.set_at;
    NEW.set_by_actor_type := OLD.set_by_actor_type;
    NEW.set_by_actor_id := OLD.set_by_actor_id;
    RETURN NEW;
  END IF;
  NEW.set_at := now();
  NEW.set_by_actor_type := public.app_actor_type();
  NEW.set_by_actor_id := public.app_actor_id();
  IF NEW.set_by_actor_type IS NULL OR NEW.set_by_actor_id IS NULL THEN
    RAISE EXCEPTION 'marie:actor_missing: changing the bank fetch key needs app.actor_type and app.actor_id' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
