-- 0063 the owner's private IBANs on the organization profile (ADR-0040, section 4).
--
-- A bank transaction to or from one of them is proposed as a private withdrawal or deposit (never booked by itself). Stored normalised (no spaces, upper case);
-- the command checks shape and checksum and allows at most 10. Not copied into invoice snapshots.

ALTER TABLE organization_profile ADD COLUMN private_ibans text[] NOT NULL DEFAULT '{}';
ALTER TABLE organization_profile ADD CONSTRAINT organization_profile_private_ibans_max CHECK (cardinality(private_ibans) <= 10);
