-- 0080 letter paper of a layout (ADR-0050, slice 6): a stored PNG or JPEG drawn over the whole page under the content.
--
--   * `letter_paper_file_id`: the image of the first page (it replaces the logo, the contact block and the footer on that page).
--   * `letter_paper_following_file_id`: the own image of the following pages, used when the layout data says `letterPaper.followingPages = 'own'`.
--
-- Both live on the version row, which is written once (the guard of 0078 holds for the new columns too): changing the paper is a new version.
-- A file is the same file object as a logo (`file`, same hash, same retention); the endpoint that serves logos serves these files too.

ALTER TABLE document_layout_version
  ADD COLUMN letter_paper_file_id uuid,
  ADD COLUMN letter_paper_following_file_id uuid,
  ADD FOREIGN KEY (organization_id, letter_paper_file_id) REFERENCES file (organization_id, id),
  ADD FOREIGN KEY (organization_id, letter_paper_following_file_id) REFERENCES file (organization_id, id);
CREATE INDEX document_layout_version_by_letter_paper ON document_layout_version (organization_id, letter_paper_file_id) WHERE letter_paper_file_id IS NOT NULL;
CREATE INDEX document_layout_version_by_letter_paper_following ON document_layout_version (organization_id, letter_paper_following_file_id) WHERE letter_paper_following_file_id IS NOT NULL;
