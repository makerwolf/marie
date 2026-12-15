-- 0085 organization_logo_file: which stored files were stored as a logo (review finding C-2).
--
-- Until now `logoFile(fileId)` returned any row of `file`, so a receipt's image could be named as a "logo" (layout.preview embedded it in
-- the returned PDF, layout.update made the logo route serve it) without `files:read` and without a row in the file access log. A file is
-- deduplicated by its hash within an organization, so the same bytes can be a receipt and a logo: the marker is a row of its own, not a
-- column that says what the file "is". `organization_logo.store` writes it; a file is a logo only while it is marked.
--
-- The backfill marks every file that a profile version or a layout version names as its logo today (an issued document's organization
-- snapshot names a logo of a profile version, so it is covered by the profile versions).

CREATE TABLE organization_logo_file (
  organization_id uuid        NOT NULL REFERENCES organization (id),
  file_id         uuid        NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, file_id),
  FOREIGN KEY (organization_id, file_id) REFERENCES file (organization_id, id)
);

-- The migration owner is subject to row-level security on the tables it reads and fills, hence NO FORCE for the backfill (as 0075 did).
ALTER TABLE organization_profile NO FORCE ROW LEVEL SECURITY;
ALTER TABLE document_layout_version NO FORCE ROW LEVEL SECURITY;

INSERT INTO organization_logo_file (organization_id, file_id)
SELECT organization_id, logo_file_id FROM organization_profile WHERE logo_file_id IS NOT NULL
UNION
SELECT organization_id, logo_file_id FROM document_layout_version WHERE logo_file_id IS NOT NULL;

ALTER TABLE organization_profile FORCE ROW LEVEL SECURITY;
ALTER TABLE document_layout_version FORCE ROW LEVEL SECURITY;

ALTER TABLE organization_logo_file ENABLE ROW LEVEL SECURITY;
ALTER TABLE organization_logo_file FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON organization_logo_file USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
GRANT SELECT, INSERT ON organization_logo_file TO marie_app;
