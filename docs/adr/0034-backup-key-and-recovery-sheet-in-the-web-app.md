# ADR-0034: The backup key and a recovery sheet in the web app

- Status: Accepted (built 2026-12-05; not tried on a real installation)
- Date: 2026-12-05
- Decided by: project owner (2026-12-05)

Adds to the deployment ([docs/DEPLOYMENT.md](../DEPLOYMENT.md),
[notes](../spikes/0033-deployment-notes.md)).

## Context

- `deploy/marie backup` runs on the host: it dumps the database, archives
  the files and encrypts the archive with `MARIE_BACKUP_KEY`
  (`packages/server/dist/backup-crypto.js`). The key is a line of
  `deploy/.env` and is not given to the running server.
- A restore on another machine needs two keys: `MARIE_BACKUP_KEY` to
  open the archive and `MARIE_SECRET_KEY` to open the sealed values in
  the database. Both live in `deploy/.env` only, and the backups do not
  contain that file.
- The owner's development installation of 2026-11-30 has no
  `MARIE_BACKUP_KEY` (it was set up before encrypted backups);
  `deploy/marie update` then fails at its backup. Adding the key means
  editing a file on the server, which the owner called impractical for
  the YAXI key already (ADR-0032, section 1, amended). No installation
  with real data exists yet.
- The server cannot run the backup itself: it has no access to Docker
  or to the database's dump tools, and it connects as the application
  role only.

## Decision

1. **A page "Sicherung" under settings**, for the owner of the
   installation (people only, never an agent). It shows whether a backup
   key exists, when it was set and when the last backup was made, as far
   as the server can know it.
2. **The backup key is created in the web app** and stored sealed with
   `MARIE_SECRET_KEY`, like the other secrets, and is part of
   `pnpm secrets:reseal`. `deploy/marie backup` reads it from the
   database (through a small command in the image, with the owner role
   and the secret key that the script already has).
3. **`MARIE_BACKUP_KEY` and `MARIE_BACKUP_KEY_PREVIOUS` leave
   `deploy/.env`** (the owner's decision of 2026-12-05: there is no
   installation to keep working). `deploy/setup.sh` no longer writes a
   backup key.
4. **A recovery sheet, shown once.** Creating the key shows a sheet with
   both keys, the backup key and `MARIE_SECRET_KEY`, the date, the
   installation's address and the steps of a restore, for the password
   manager or for print. The page says before and on the sheet that it
   cannot be shown again. No command returns a key afterwards.
5. **The fallback is a new key.** "Set a new backup key" creates a key
   and shows a new sheet, again once. Backups from then on use the new
   key. The keys before stay sealed in the database so that the script
   still reads older archives, and the new sheet lists them too, so that
   one sheet opens every archive that still exists. Without the sheet
   and without the running installation nothing opens a backup: that is
   the point of the key, and the page says so.
6. **Creating or replacing the key needs a fresh confirmation** with the
   authenticator code and is written to the audit log (that it happened
   and who, never a value). The response is not cached; the keys are
   never part of an output an agent can reach, and never logged.
7. **The backup stays with the script on the host.** The page explains
   the command and, on a VM, the schedule; it does not start a backup.
8. **A restore on an empty machine** has no database to read the key
   from: `deploy/marie restore` asks for the backup key at a prompt
   (never as an argument), and `deploy/setup.sh` takes the
   `MARIE_SECRET_KEY` of the sheet instead of creating one.
9. **Before a key exists** `deploy/marie backup` refuses unless it is
   called with `--unencrypted`, and `deploy/marie update` says that its
   backup is not encrypted and writes it so, instead of failing. The
   set-up list of
   [ADR-0033](0033-guided-start-with-the-move-from-sevdesk-and-the-bank-connection.md)
   names the missing key.

## As built (2026-12-05)

The four points left open, settled by the owner on 2026-12-05:

- **The owner of the installation** is the person who set it up. The
  table `installation` (migration 0053) names that person; the first-run
  setup enters them, the migration entered the oldest person of an
  existing installation. Nothing transfers it.
- **The sheet is a page in the browser**, to print or to copy as text.
  The server returns its data once and writes no file.
- **Older keys are never removed.** Every new sheet lists all of them.
- **The time of the last backup** comes from the script, which records
  each finished archive (`backup_run`).

What was built:

- `backup_key` holds the keys sealed, append-only; the newest is the
  current one. A key is shown by its fingerprint, the first eight hex
  characters of its SHA-256. The application role reaches these tables
  through functions only; those that hand out sealed keys refuse anyone
  but the installation owner.
- `GET /api/installation/backup` (the status, no secrets, any signed-in
  person) and `POST /api/installation/backup-key` (the installation
  owner, with the current password and a code, throttled like a
  sign-in; `Cache-Control: no-store`). Both are routes of the session,
  not commands: an agent's token does not reach them and no command
  returns a key. The audit log of the person's organization gets
  `installation.backup_key_create` with the fingerprint.
- The page `settings/backup` ("Sicherung"): the status for everybody,
  the form for the installation owner, the sheet with both keys, the
  earlier backup keys and the steps of a restore. The sheet lives in the
  page's state only; leaving before "Ich habe das Blatt gesichert" asks
  first. The set-up list shows "Backup-Schlüssel" to the installation
  owner while none exists.
- The operator commands `backup-key-exists`, `backup-encrypt`,
  `backup-decrypt` and `backup-recorded` of `admin-main.js`, with the
  owner role; `reseal` includes the backup keys. No operator command
  creates a key.
- `deploy/marie backup` encrypts with the stored key and refuses without
  one unless `--unencrypted`; `deploy/marie update` then writes a plain
  archive and says so. `deploy/marie restore` uses `MARIE_BACKUP_KEY`
  of the process environment if set, else the stored keys, else it asks
  at a prompt without echo. `deploy/setup.sh --recovery` takes
  `MARIE_SECRET_KEY` at a prompt or from the process environment and
  writes no backup key in any case.
- `deploy/smoke-test.sh` covers the path before a key, a key made
  through the API, the recorded run, a restore with the stored keys and
  one onto an empty installation with the key of the sheet.

Known limits:

- Storing the key and writing the audit entry are two steps. If the
  second fails, the key is stored and current, the person sees an error
  and no sheet, and must set another key.
- Two quick requests create two keys; the later sheet lists both.
- `deploy/marie update` makes its backup with the old image. When that
  image cannot be asked for a key (one from before this change, or a
  database that was never migrated), the backup is written plain with a
  notice. Read from the script, not run against such an image.
- A restore falls back to the typed key for every failure of the stored
  keys, also for a wrong `MARIE_SECRET_KEY`. A wrong key and a damaged
  archive look the same to `backup-decrypt`.
- The prompts of `restore` and `setup.sh --recovery` were not tried at a
  terminal (the smoke test passes the keys through the environment);
  the print layout of the sheet was not looked at in a print preview,
  and the sheet not on a phone.
- The date on the sheet is the day of the server's time in UTC.
- The set-up list leaves the item out when the status cannot be read.
- `MARIE_BACKUP_KEY_PREVIOUS` is no longer read by `backup-crypto.js`
  (removed 2026-12-10; nothing passed it).
- The memory server has no backup key; the routes answer 404 there.

## Consequences

- `MARIE_SECRET_KEY` leaves the server through the web app for the
  first time, at the moments a key is created or replaced. Who can sign
  in as the owner and pass the authenticator can set a new backup key
  and so obtain the key that opens every sealed value. The alternative
  the owner turned down was to show the backup key only and to say that
  `deploy/.env` must be kept apart.
- A lost sheet is repaired only while the installation runs, by a new
  key. Lost sheet and lost installation together mean lost backups.
- The backup key lies in the database that the backup contains. That is
  safe only because it is sealed with `MARIE_SECRET_KEY`, which is not
  in the backup; the sheet is what makes a restore possible.
- The script depends on a running database to encrypt a backup, and a
  restore asks the person to type a key.
- Until a person creates the key, backups of an installation are not
  encrypted.

## Alternatives considered

- **Leave both keys in the file and document it:** nothing to build;
  the state the owner found impractical.
- **Show a key or the sheet again on request:** convenient, but every
  later sign-in as the owner could then read both keys; shown once, a
  key leaves the server only when it is made.
- **Show the backup key only:** `MARIE_SECRET_KEY` never leaves the
  server, but a restore still depends on a file nobody is led to copy.
- **Let the server make the backup:** one button, but it needs the dump
  tools, a role that reads everything and a place to write to; a larger
  change of the deployment, not needed for the key.
