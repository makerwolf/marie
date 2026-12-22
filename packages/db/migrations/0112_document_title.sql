-- 0112 a document has a title (docs/adr/0068-title-of-a-document.md).
--
-- `document_title`: at most one title for a document (invoice, cancellation, estimate) or an archived invoice. It is no column of `document`: an issued
-- document is frozen by its guard, and the title is a name to find it by, which may change at any time. A row with an empty title means that a person
-- removed it: the import never fills that again. A title is set and changed, never deleted; it goes only with a discarded draft.

CREATE TABLE document_title (
  id                    uuid        NOT NULL DEFAULT uuidv7() PRIMARY KEY,
  organization_id       uuid        NOT NULL REFERENCES organization (id),
  document_id           uuid,
  archived_invoice_id   uuid,
  title                 text        CHECK (title IS NULL OR (char_length(title) BETWEEN 1 AND 200 AND title !~ '[\n\r\u2028\u2029]')),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  updated_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  updated_by_actor_id   text        NOT NULL DEFAULT app_actor_id(),
  CONSTRAINT document_title_one_target CHECK (num_nonnulls(document_id, archived_invoice_id) = 1),
  CONSTRAINT document_title_document_once UNIQUE (organization_id, document_id),
  CONSTRAINT document_title_archived_once UNIQUE (organization_id, archived_invoice_id),
  CONSTRAINT document_title_document_fk FOREIGN KEY (organization_id, document_id) REFERENCES document (organization_id, id) ON DELETE CASCADE,
  CONSTRAINT document_title_archived_fk FOREIGN KEY (organization_id, archived_invoice_id) REFERENCES archived_invoice (organization_id, id)
);

ALTER TABLE document_title ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_title FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON document_title USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());

GRANT SELECT, INSERT, UPDATE ON document_title TO marie_app;
