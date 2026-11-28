-- 0015 company logo: a profile version can name a stored image (PNG or JPEG, checked by the application) that is printed
-- on documents issued while that version is current. Profile versions stay immutable, so the logo of the day of issue is
-- part of the organization snapshot of the document. NULL means no logo (and is what every earlier version has).

ALTER TABLE organization_profile ADD COLUMN logo_file_id uuid;
ALTER TABLE organization_profile ADD CONSTRAINT organization_profile_logo_file
  FOREIGN KEY (organization_id, logo_file_id) REFERENCES file (organization_id, id);
