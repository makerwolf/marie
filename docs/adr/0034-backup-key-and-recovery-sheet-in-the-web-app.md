# ADR-0034: The backup key and a recovery sheet in the web app

- Status: Accepted (not built yet)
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

## Open, to settle when it is built

- Who the "owner of the installation" is where an installation has
  several organizations: the keys belong to the installation, the
  settings pages so far to an organization.
- How the server learns the time of the last backup (the script could
  record it; nothing does today).
- The format of the sheet (a PDF from the existing renderer, or a page
  to print).
- When an older key may be dropped from the database and the sheet.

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
