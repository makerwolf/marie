-- 0061 The file access log also records the reading of the import context (ADR-0038, section 7).
--
-- An agent that reads the context of the import mappings (supplier and customer names, texts of positions of the open years) reads no stored file, but it
-- sees personal data of third parties, so the read is logged like the read of a file: kind `import_context`, no file and no owner record. The content is
-- never part of the entry. Every other kind keeps its file and exactly one owner.

ALTER TABLE file_access_log ALTER COLUMN file_id DROP NOT NULL;
ALTER TABLE file_access_log DROP CONSTRAINT file_access_log_kind_check;
ALTER TABLE file_access_log
  ADD CONSTRAINT file_access_log_kind_check CHECK (kind IN ('view', 'download', 'agent', 'export', 'send', 'import_context'));
ALTER TABLE file_access_log DROP CONSTRAINT file_access_log_one_owner;
ALTER TABLE file_access_log
  ADD CONSTRAINT file_access_log_one_owner CHECK (
    CASE WHEN kind = 'import_context'
      THEN file_id IS NULL AND num_nonnulls(receipt_id, document_id, bank_statement_id) = 0
      ELSE file_id IS NOT NULL AND num_nonnulls(receipt_id, document_id, bank_statement_id) = 1
    END
  );
