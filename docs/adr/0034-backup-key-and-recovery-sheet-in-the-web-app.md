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
- The owner's installation of 2026-11-30 has no `MARIE_BACKUP_KEY`
  (it was set up before encrypted backups); `deploy/marie update` then
  fails at its backup. Adding the key means editing a file on the
  server, which the owner called impractical for the YAXI key already
  (ADR-0032, section 1, amended).
- The server cannot run the backup itself: it has no access to Docker
  or to the database's dump tools, and it connects as the application
  role only.

## Decision

1. **A page "Sicherung" under settings**, for the owner of the
   installation (people only, never an agent). It shows whether a backup
   key exists and when the last backup was made, as far as the server
   can know it.
2. **The backup key is created in the web app** and stored sealed with
   `MARIE_SECRET_KEY`, like the other secrets, and is part of
   `pnpm secrets:reseal`. `deploy/marie backup` and `restore` read it
   from there (through a small command in the image, with the owner role
   that the script already has) and still accept `MARIE_BACKUP_KEY` from
   the environment file, which wins when set, so existing installations
   and a restore on an empty machine keep working.
3. **A recovery sheet** (the owner's decision): the page offers a
   document with both keys, the backup key and `MARIE_SECRET_KEY`, with
   the date, the installation's address and the steps of a restore. It
   is for the password manager or for print.
4. **Showing a key or the sheet needs a fresh confirmation** with the
   authenticator code, is written to the audit log (that it happened and
   who, never a value), and the response is not cached. The keys are
   never part of a command output an agent can reach, and never logged.
5. **The backup stays with the script on the host.** The page explains
   the command and, on a VM, the schedule; it does not start a backup.
6. Replacing the backup key keeps the old one for reading older
   archives (as `MARIE_BACKUP_KEY_PREVIOUS` does today) and tells the
   person to make a new sheet.

## Open, to settle when it is built

- Who the "owner of the installation" is where an installation has
  several organizations: the keys belong to the installation, the
  settings pages so far to an organization.
- How the server learns the time of the last backup (the script could
  record it; nothing does today).
- The format of the sheet (a PDF from the existing renderer, or a text
  file).

## Consequences

- `MARIE_SECRET_KEY` leaves the server through the web app for the
  first time. Who can sign in as the owner and pass the authenticator
  can take the key that opens every sealed value. The alternative the
  owner turned down was to show the backup key only and to say that
  `deploy/.env` must be kept apart.
- The backup key lies in the database that the backup contains. That is
  safe only because it is sealed with `MARIE_SECRET_KEY`, which is not
  in the backup; the sheet is what makes a restore possible.
- A person who never opens the page has no usable backup key; the
  set-up list of
  [ADR-0033](0033-guided-start-with-the-move-from-sevdesk-and-the-bank-connection.md)
  should name it.

## Alternatives considered

- **Leave both keys in the file and document it:** nothing to build;
  the state the owner found impractical.
- **Show the backup key only:** `MARIE_SECRET_KEY` never leaves the
  server, but a restore still depends on a file nobody is led to copy.
- **Let the server make the backup:** one button, but it needs the dump
  tools, a role that reads everything and a place to write to; a larger
  change of the deployment, not needed for the key.
