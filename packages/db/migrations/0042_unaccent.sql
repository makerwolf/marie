-- 0042 unaccent: searches in lists ignore accents ("Muller" finds "Müller"). `unaccent` is a trusted extension of PostgreSQL's
-- contrib set (shipped in the official image); the owner role of the database may create it, as with btree_gist.
CREATE EXTENSION IF NOT EXISTS unaccent;
