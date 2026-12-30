# ADR-0034: The backup key and a recovery sheet in the web app

- Status: Accepted (built 2026-12-05; amended 2026-12-19, 2026-12-20 and 2026-12-30; the restore during the setup used on a real installation on 2026-12-20)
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

## Amendment (2026-12-19): backups and restores from the web app

Decided by the project owner on 2026-12-19: a backup is started and
downloaded on the page "Sicherung", and the installation is restored from an
archive there. This replaces point 7 of the decision and the last
alternative ("Let the server make the backup"); the script on the host stays
and does what it did.

1. **A service of its own makes them.** The Compose service `backup` (the
   same image, `backup-worker-main.js`) holds the admin and owner roles of
   the database and `MARIE_SECRET_KEY`, and runs `pg_dump`, `pg_restore`,
   `psql` and `tar`. The server (`marie`) keeps the application role and
   gets no tool and no credential.
2. **The two talk through files** on the volume `backups`
   (`MARIE_BACKUP_DIR`, `/data/backups`): the server writes a request
   (`jobs/<id>.json`), the worker writes its state (`state/<id>.json`), a
   heartbeat and the archives (`archives/`). Files, not a table, because a
   restore replaces the database in the middle of the job. A state holds
   an id, a step and an error code, never a key or the output of a tool.
3. **Archives made here are always encrypted**, with the current backup
   key, in the format of the script (`deploy/marie restore` reads them).
   Without a key no backup starts.
4. **Only the owner of the installation** starts, downloads, uploads,
   deletes and restores, through routes of the session (no command, no
   agent). A restore needs the current password and an authenticator code.
5. **A restore here takes only an encrypted archive that a stored backup
   key opens.** A plain archive, one of another installation and an empty
   machine stay with `deploy/marie restore`.
6. **Nothing of the installation is touched before everything is
   checked.** The worker opens the archive (checksums, only files and
   directories with relative paths), makes a backup of the current state
   (`marie-before-restore-…`), restores the dump into a database beside the
   live one, refuses a dump with migrations this version does not know,
   applies the missing migrations, opens every sealed value with the
   configured key (an archive of another `MARIE_SECRET_KEY` is refused
   here), ends the sign-in sessions and records the restore
   (`restore_run`, migration 0102), and extracts the files beside the live
   ones. Then it waits for the server.
7. **The server goes quiet, the worker swaps, the server starts again.**
   When the state says `waiting_for_server`, the server answers 503
   `maintenance` to everything but the health check and the status of the
   restore, lets requests and work in flight end, ends its database
   connections and writes `quiet/<id>`. The worker moves the files and
   renames the databases, with the roll-back of the script. When the job
   has ended the server exits and Docker starts it again. A server that
   starts while a restore is at this step starts in maintenance without
   using the database.

### As built (2026-12-19)

- Routes: `GET /api/installation/backup` (adds `server` with the archives
  and the newest job, and `lastRestore`; the archives, the job, the import
  folder and `lastRestore` for the installation owner only, since 2026-12-30),
  `POST /api/installation/backups`,
  `GET` and `DELETE /api/installation/backups/<name>`,
  `POST /api/installation/backups/upload`, `POST /api/installation/restore`,
  `GET /api/installation/restore/<job id>` (no session: the id is the
  secret, and the sessions are replaced during the job).
- Audit events in an organization the person owns:
  `installation.backup_start`, `backup_download`, `backup_delete`,
  `backup_upload`, `restore_start`. The last one lies in the database that
  is replaced; it survives in the backup made before the restore, and the
  restored database holds the row of `restore_run`.
- The image carries the PostgreSQL 18 client from the PGDG repository.
- The development server (`pnpm server`) has no worker: the page shows
  what it showed before.
- `deploy/smoke-test.sh` makes a backup through the API, downloads and
  uploads it, restores it and restores the worker's archive with the
  script.

Known limits:

- The archives lie on the machine of the installation, on a volume of
  their own; nothing copies them elsewhere. (Old ones are removed since the
  amendment of 2026-12-30, if the owner sets a number of days.)
  The nightly script of the VM writes to its own folder, which the page
  does not show.
- The worker is a long-lived container with the admin role of the
  database. Who takes over the server can write a request file, but an
  archive is restored only if a stored backup key opens it.
- If the worker stops for good while a restore waits for the server or
  swaps, the server stays in maintenance; a restore stopped in the swap
  ends as `interrupted` and leaves the previous files in
  `.restore-old-<id>` and the previous database as `marie_restore_old`,
  named in the worker's log only.
- A server restarted before the worker waits for it does not watch the
  job; the restore then ends with `server_not_quiet` and changes nothing.
- The row of `backup_run` for the backup made before a restore is in the
  replaced database; the archive itself stays in the list.
- An upload is limited by `MARIE_BACKUP_UPLOAD_MAX_MB` (20 GB), and a
  request may take an hour once the backup folder is set.
- No route has a test through the HTTP server; the worker has unit tests
  with stand-ins for the tools and the smoke test with the real ones.
- Not tried on a real installation; the page was not seen by the owner,
  on a phone, in dark mode or in English; the sentences were not read by
  the owner.

## Amendment (2026-12-20): restore during the first-run setup

Decided by the project owner on 2026-12-20: a new, empty installation is
restored from a backup on its setup page. This replaces "an empty machine
stays with `deploy/marie restore`" in point 5 of the amendment of 2026-12-19;
the script stays.

1. **The setup page offers both ways.** Above the account form stands "Aus
   einem Backup wiederherstellen" when the installation has a backup service.
   The person gives the setup token, an archive (uploaded, or one that lies
   on the volume) and two keys of the recovery sheet: the backup key and the
   `MARIE_SECRET_KEY` of the old installation.
2. **The new installation keeps its own `MARIE_SECRET_KEY`.** The worker opens
   every sealed value of the restored database with the old key, seals it
   with the new one, and then opens everything once more with the configured
   keys alone. This includes the signing keys of the authorization server,
   which would otherwise keep the server from starting.
3. **Only while setup is not complete.** The routes ask for the setup token
   (throttled). The boundary is in the worker: it reads the setup state of the
   live database itself, at the start and again when the server is quiet. A
   server that was taken over can therefore not replace a working
   installation with an archive of its own this way.
4. **The typed keys go to the worker sealed** with the installation's key and
   bound to the job, in the request file, which the worker removes when it
   takes the job. They are in no state file, log or audit entry.
5. **No backup before the restore:** there is nothing to keep. An abandoned,
   unconfirmed setup is replaced.
6. **The old sheet is outdated afterwards**, because it names the old
   `MARIE_SECRET_KEY`. The page "Sicherung" and the set-up list say so to the
   installation owner until a new backup key is set.

### As built (2026-12-20)

- Routes: `GET /api/setup` (adds `restore`: `none`, `starting`,
  `available`), `POST /api/setup/restore/archives`, `.../upload` (token in
  the header `X-Marie-Setup-Token`) and `POST /api/setup/restore`; the
  progress through `GET /api/installation/restore/<job id>`. Setup answers
  409 `backup_busy` while a restore runs. `GET /api/installation/backup`
  adds `sheetOutdated`.
- Migration 0104: `restore_run.secret_key_changed`.
- `pnpm secrets:reseal` and the container `reseal` now seal the signing keys
  again too.
- The recovery sheet names this way first and the command line second.
- `deploy/smoke-test.sh` restores onto an empty installation with another
  secret key, after two attempts with a wrong key.

Known limits:

- Archives from before the move belong to the old secret key: the page
  "Sicherung" of the new installation refuses them
  (`secret_key_mismatch`). They need another empty installation, or the
  script with the old key in the env file.
- The two keys are typed into a page. Over plain HTTP they cross the network
  readable; the page warns, it does not refuse.
- The start of such a restore has no audit entry (no organization exists);
  `restore_run` records it in the restored database.
- Retired signing keys stay sealed with the old key; nothing opens them.
- An uploaded archive stays on the volume, also after a failed attempt.
- Sheets printed before name the command line only.
- No e2e test; the sentences were not read by the owner. Used once on a real
  installation (2026-12-20,
  [notes](../spikes/0033-deployment-notes.md)).

## Amendment (2026-12-20, exports of the old system in a backup)

Asked for by the project owner on 2026-12-20: the exports of the old system
(the import folder, `MARIE_IMPORT_DIR`, for example fetched from sevdesk) are an
optional part of a backup. A document that is left out of the import exists
only there, and the old rule "an export can be fetched again" does not hold
for an account that was closed meanwhile.

1. **A fourth member, `import.tar`.** A tar of the import folder (`-C <folder>
   .`, without `.partial-*`, `.restore-new-*` and `.restore-old-*`), with its
   own line in `SHA256SUMS`. An archive without it stays valid and restores as
   before; so does every archive made earlier.
2. **A choice per backup.** The backup request carries `includeImport`
   (strictly a boolean, absent means no). The page "Sicherung" shows the
   checkbox "Exporte aus dem alten System mitsichern" (default on, remembered
   in the browser) when the server has an import folder. `deploy/marie
   backup` takes the folder along unless it is called with `--no-import`. The
   backup inside `deploy/marie update` passes `--no-import`: an update does not
   touch the folder, and the folder may be large. (Changed on 2026-12-20 by
   the next amendment: the nightly backup of the VM no longer takes the folder
   along by default; it follows a setting.)
3. **A restore replaces the exports only if the archive holds them.** The
   worker and the script extract `import.tar` beside the live folder
   (`<folder>/.restore-new-<id>`), swap it with the files in one swap (the old
   content to `.restore-old-<id>`, the new one in) and put both back when a
   later stage fails. An archive without `import.tar` leaves the folder as it
   is. The backup made before a restore holds the folder exactly when the
   archive being restored holds one. A restore during setup does the same.
4. **No import folder, no exports.** A server without `MARIE_IMPORT_DIR`
   refuses `includeImport` (409 `import_not_available`); a worker without it
   fails the job with that code, and refuses to restore an archive that holds
   exports before anything is changed.

### As built (2026-12-20, exports of the old system)

- `JobRequest.includeImport`, `BackupStep` `import` (between `files` and
  `encrypt`), `BackupWorkerOptions.importDirectory` (from the optional
  `MARIE_IMPORT_DIR` of the worker), `importFolder` in the server view of
  `GET /api/installation/backup`, `POST /api/installation/backups` takes
  `{ "includeImport": true | false }` (a body without it means no). The audit
  entry `installation.backup_start` names `includeImport`.
- The service `backup` of `deploy/compose.yaml` mounts the volume `import`.
- The restore reads the optional member with GNU tar's behaviour that a
  member named but absent ends with status 2 after extracting the others: the
  worker accepts that status only when `import.tar` is absent, and the
  checksums decide whether anything is missing. The script lists the members
  first.
- The server stays quiet while the folder is swapped: the maintenance of a
  restore stops the fetch and the run of the import (`quiesce`) and answers
  every request with 503 before it writes the quiet file. The names `.restore-*`
  in the root of the import folder are no organization id, so no listing shows
  them, and the clean-up at the start of the server removes only entries that
  begin with `.partial-`.
- `deploy/smoke-test.sh` puts a file into the import volume and checks the
  backup by hand, the backup of an update (without), the restore through the
  web app and the script (with the folder replaced and a stray file gone),
  an archive without exports (the folder stays), and the restore onto an
  empty installation and during setup.

Known limits:

- The archive list does not say which archive holds exports.
- The choice is per backup and per browser (`localStorage`); the page does
  not say what the last backup held.
- Exports of every organization of the installation go into the one archive.
- The checkbox is not offered on a server without an import folder, and the
  setup restore page has no choice (the archive decides).
- The size is the size of the exports (receipt files of a whole account);
  nothing limits it and no step shows a progress of its own.
- An export that a fetch is writing is left out (`.partial-*`); one finished
  while the tar runs may or may not be in.

## Amendment (2026-12-20, the nightly backup follows a setting)

Decided by the project owner on 2026-12-20: with the exports in every nightly
archive (kept 30 days), the VM would hold thirty full copies of them. The
nightly backup therefore takes the exports along only if the installation's
owner switched that on; the default is off.

1. **A setting of the installation**, `nightlyIncludeImport` (default false),
   in the table `backup_setting` (migration 0105; `installation` itself
   refuses every update, so it is a table of its own, one row at most). Same
   pattern as `installation` and `backup_key`: the application role has no
   privilege on it, row-level security is forced, the application reaches it
   through `backup_setting_get()` and `backup_setting_set(user, value, now)`;
   the setter raises unless the user owns the installation.
2. **The page.** For the installation owner, when the server has an import
   folder, "Exporte auch im nächtlichen Backup mitsichern" saves at once
   (`PUT /api/installation/backup-settings`, body `{ "nightlyIncludeImport":
   true | false }`, strictly a boolean; no password or code: it changes what a
   later archive holds, not who can read one). `GET /api/installation/backup`
   shows the value to the owner (false to everybody else). The audit entry is
   `installation.backup_settings_set`, with the new value.
3. **The script.** `deploy/marie backup --scheduled` asks the operator command
   `backup-nightly-includes-import` of the image (exit 0: on, 3: off) and takes
   the folder along only when it is on. If it cannot ask (an image from before
   this change), it leaves the folder out and says so on stderr. An explicit
   `--no-import` wins. Without `--scheduled` nothing changes: a backup by hand
   takes the folder along. `deploy/proxmox/nightly-backup.sh` passes
   `--scheduled`.

### As built (2026-12-20, the nightly backup follows a setting)

- Names: table `backup_setting`, functions `backup_setting_get`,
  `backup_setting_set`, store methods `nightlyIncludeImport` and
  `setNightlyIncludeImport`, route `PUT /api/installation/backup-settings`,
  command `admin-main.js backup-nightly-includes-import`.
- Tests: the database test of the functions (owner, another person, default),
  the route test (refusal, strict boolean, audit), the command through its exit
  code, the component test of the switch, the harnesses of `--scheduled` and
  of `nightly-backup.sh` in `deploy-marie.test.ts`, and `deploy/smoke-test.sh`
  (the nightly archive holds no `import.tar` by default and holds it once the
  setting is on).

Known limits:

- The setting is read when the backup starts; it does not change an archive
  made before.
- It concerns the script on the host only. A backup started on the page
  decides by its own checkbox; a backup by hand by `--no-import`.
- A server whose nightly job is not the Proxmox script (a cron line of its
  own) is not affected unless it passes `--scheduled`.
- The page shows the switch only to the installation owner and only on a server
  with an import folder (the same condition as the other checkbox); the
  setting stays stored when the folder is gone.
- A restore brings the setting of the restored archive along (it is part of
  the database).
- Not seen in a browser, on a phone or in English; the sentences were not read
  by the owner.

## Amendment (2026-12-30, storage and the removal of old backups)

Asked for by the project owner on 2026-12-30: the page shows how much space the
backups take and how the storage of the system is used, and has a setting for
the days after which backups are cleaned up. The points below are the
session's choices.

1. **One number of days for every backup of the machine**, `keep_days` in
   `backup_setting` (migration 0131): for the archives of the page (made here,
   made before a restore, uploaded) and for those of the script. 0 means
   never. While nobody has chosen, nothing changes: the archives of the page
   stay, those of the script go after `MARIE_BACKUP_KEEP_DAYS` (default 30).
   An update never starts to delete by itself.
2. **The newest stays.** Of the page's archives the newest one made on this
   installation is kept whatever its age (an upload does not count as that one:
   no stored key need open it), of the script's folder the newest archive.
   When backups stop being made, the last one is not removed as well.
3. **Who removes.** The backup worker for the volume: at its start, after every
   job and every ten minutes, never while a request waits (it may be a restore
   of an old archive). `deploy/marie backup-cleanup` for the folder on the
   host; `nightly-backup.sh` calls it after a successful backup. If it cannot
   learn the days it removes nothing and says so. The server removes nothing.
4. **The page asks first** when the days it is about to save would delete
   archives, with their number and size. No password or code: the same person
   deletes archives on the page without one.
5. **The storage view** measures on request, for the installation owner:
   `statfs` of the file folder (in Docker the disk of the volumes), the sizes of
   the folders the server mounts, and `pg_database_size`. The rest of what is
   used is "other".
6. **The host reports its backup folder** into the volume `backups`
   (`host.json`: number, bytes, newest, oldest, size and free space of its
   disk, whether that is the disk of the volumes), because no container sees
   it. A file, not a table: it describes the machine, and a restore must not
   bring the numbers of another one.

### As built (2026-12-30)

- Routes: `GET /api/installation/storage` (403 for anybody but the installation
  owner) and `keepDays` (0 to 3650) in `PUT /api/installation/backup-settings`
  and `GET /api/installation/backup` (null for everybody else). Audit entry
  `installation.backup_settings_set` with the new value.
- Functions `backup_keep_days_get` and `backup_keep_days_set`; operator commands
  `backup-keep-days <fallback>` and `backup-folder-report …` of `admin-main.js`.
- `backup-retention.ts` (which archives go), `BackupWorker.cleanUp`,
  `web/storage-service.ts`, `StorageCard.tsx`.
- An archive goes when it is older than the days, counted in seconds; the
  script removed only after one day more before (`find -mtime`).

Known limits:

- The nightly archives are counted, not listed: the page cannot download or
  delete them.
- What was removed stands in the log of the worker and of the systemd unit, not
  in the audit log.
- A restore brings the setting of the restored archive along; a shorter time
  there applies within ten minutes.
- The age is the time of the file, so an archive copied into a folder without
  its time counts as new.
- The database is measured without its write-ahead log, which falls under
  "other", as do the images of Docker. On macOS the disk is that of Docker's
  virtual machine, and whether the backup folder lies on it is not known.
- A backup still does not check the free space before it starts.
- The report after `deploy/marie backup` is made only for the configured folder;
  the backup before an update reports nothing when the image is older.
- The sentences were not read by the owner; not used on a real installation.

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
