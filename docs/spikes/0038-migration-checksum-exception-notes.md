# Notes: exception policy for edited released migrations (`LEGACY_MIGRATION_CHECKSUMS`)

2026-12-03. Context: [ADR-0016](../adr/0016-persistence.md), [migrate.ts](../../packages/db/src/migrate.ts), [0012_contact_business.sql](../../packages/db/migrations/0012_contact_business.sql).

## Rule and exception

- **Baseline rule:** Released SQL migrations are immutable. Applied files are recorded in `schema_migration` with their SHA-256 checksum; a checksum mismatch halts `migrate()` and `checkSchemaVersion()`. Fixes normally belong in a new forward migration.
- **Concrete case (`0012_contact_business.sql`):** Before `1b065d7`, `0012` backfilled `UPDATE contact SET is_business = (kind = 'company')` without temporarily disabling `FORCE ROW LEVEL SECURITY` (`NO FORCE ROW LEVEL SECURITY` / `FORCE ROW LEVEL SECURITY`). Because migrations run without `app.organization_id`, `0012` crashed on any database that already held at least one `contact` row, so a later forward migration could never unblock an upgrade through `0012`.
- **Legacy checksum entry:** `0012_contact_business.sql` was patched in `1b065d7`, and the previous SHA-256 (`5214137b8ce73f2b3c26864e248774d1cebbe06504b5831f21b113a969fa949d`) was added to `LEGACY_MIGRATION_CHECKSUMS` in [migrate.ts](../../packages/db/src/migrate.ts#L23-L25) (checked by both `migrate()` and [schema-version.ts](../../packages/db/src/schema-version.ts)).

## When a legacy checksum is allowed

Adding an entry to `LEGACY_MIGRATION_CHECKSUMS` is permitted only when **all** of the following hold:

1. A new forward migration cannot fix upgrades because the broken earlier migration itself fails to apply.
2. The earlier revision could only have succeeded on databases where the bug never triggered (here: zero `contact` rows), leaving the exact same schema and data state as the patched file.
3. No schema or data drift exists between installations that ran the old revision and installations that run the patched revision.

## Governance

- Only the project owner approves an addition to `LEGACY_MIGRATION_CHECKSUMS`.
- Each entry must document why the prior checksum could only have succeeded identically in [migrate.ts](../../packages/db/src/migrate.ts) and be covered by a test in [migrate.db.test.ts](../../packages/db/src/migrate.db.test.ts).
