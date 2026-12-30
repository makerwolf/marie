# ADR-0064: Updates from the web app: the server looks for a release, a service on the host installs it

- Status: Accepted (the owner, 2026-12-20: "ADR und bauen"); slice 1 built
  the same day, see "As built (2026-12-20)". Never run on a real
  installation.
- Decided by: the owner, on a proposal of the main session
- Date: 2026-12-20
- Builds on: [ADR-0034](0034-backup-key-and-recovery-sheet-in-the-web-app.md) (the backup before an update;
  the service `backup` and its files as the pattern for work the server
  must not do itself), docs/spikes/0033 (the layout `/opt/marie/releases`,
  `update.sh`)

## Context

An installation is updated on its host: `deploy/proxmox/update.sh` asks
GitHub for the releases of `makerwolf/marie`, downloads the source of one,
unpacks it under `/opt/marie/releases/<tag>`, switches `current` and runs
`deploy/marie update` (backup, build of the image, migrations, restart). A
person who runs MARIE and never opens a shell does not learn that a release
exists and cannot install it.

The owner wants MARIE to find out by itself whether there is an update and
to be able to start it.

The image is built on the host from the source. Whoever installs an update
therefore needs Docker on the host, which is the same as root there. The
server (`marie`) runs with the application role, without capabilities and
without a tool; that must stay so.

## Decision

1. **The server looks, the host installs.** Two parts with a narrow
   contract between them: the server finds out which release is newest and
   takes the person's wish; a service on the host, outside every container,
   carries it out with `update.sh`. No container gets the Docker socket.

2. **Looking.** The server asks
   `https://api.github.com/repos/makerwolf/marie/releases` (the releases are
   the tags of the repository; the image has no git and needs none): at its
   start, then once in 24 hours, and when the owner of the installation
   presses "Jetzt prüfen" (at most once a minute). The newest release that
   is no draft counts, pre-releases included, as in `update.sh`. The call
   carries no data of the installation (a fixed `User-Agent: marie`, no
   version, no token), runs through the gate of external calls with a
   deadline and reads a bounded answer. The result (tag, name, notes,
   address of the release, time) lives in the server's memory. A setting of
   the installation switches the looking off (`update_setting`, on by
   default; the page says what leaves the server: one request to GitHub, so
   the address of the server).

3. **Comparing.** The installed version is `MARIE_VERSION` of the image.
   A release tag is compared as in `release-lib.sh` (alpha < beta <
   release). An installed version that is no tag (`local-…` of `ship.sh` or
   a source archive, or none in development) cannot be compared: the page
   shows both names and says so.

4. **The contract is files in a volume of their own** (`update`,
   `MARIE_UPDATE_DIR`, `/data/update`, mounted into `marie` only; the host
   service reaches it through the mount point of the volume). Files, as for
   backups, because the server is replaced in the middle of the job.

   - `host.json`, written by the host service every minute:
     `{ "at": <ISO time>, "installed": <name of the release>, "agent": 1 }`.
     The server offers the button only while this file is younger than
     three minutes.
   - `request.json`, written by the server (a temporary file, then a
     rename): `{ "id": <uuid>, "tag": <release tag>, "requestedAt": <ISO
     time>, "allowUncomparable": <boolean> }`.
   - `state.json`, written by the host service:
     `{ "id", "tag", "from", "step", "error", "startedAt", "endedAt" }`
     with `step` one of `downloading`, `backup`, `building`, `starting`,
     `done`, `failed` and `error` a code (`download_failed`,
     `unpack_failed`, `refused`, `update_failed`), never the output of a
     tool. The output goes to a log on the host.

5. **The host service trusts nothing it reads.** It takes a request only
   if all of this holds, and else writes `failed` with `refused`:
   the id is a uuid; the tag has the form of a release tag; the request is
   younger than 15 minutes (a click that nobody picked up does not turn
   into an update days later); the tag is newer than the installed
   release, or the installed one is no tag and the request says
   `allowUncomparable` (the service checks that itself and only then
   passes `--force`); no update is running. The repository and the
   download address are fixed in the script. So a server that was taken
   over can ask for a real, newer release of MARIE and nothing else. An
   older release is never installed from the web app.

6. **Only the owner of the installation starts an update**, through routes
   of the session (no command, no agent), with the current password and an
   authenticator code as for a restore. The server writes the audit event
   `installation.update_start` (tag and installed version) before the
   request file. While a request or an update is open no second one is
   taken. The server does not go into maintenance by itself: `deploy/marie
   update` stops and starts it as it does today, and the backup before the
   update is the one `deploy/marie update` makes.

7. **The page "Aktualisierung"** (`/settings/update`, a row of the
   settings overview that names an available update): installed version,
   newest release with its notes as plain text (never as HTML) and a link,
   the time of the last look, the switch of point 2, and the button. During
   an update the page asks for the state, expects the server to be away for
   a while and says so, and shows the end: the new version, or the step
   that failed with what to do on the host. Where no host service answers
   (development, a plain Docker installation, a VM not yet set up for it)
   the page shows the command for the host instead of the button.

8. **The host service** is `deploy/proxmox/update-agent.sh`, run every
   minute by a systemd timer as a oneshot unit (so a run that updates is
   never started twice), installed with the other units and installed again
   by every update, so that a release can bring a newer one. It runs
   `update.sh`, which reports its steps.

## Slices

1. (this one) Points 1 to 8 for the layout `/opt/marie/releases`.
2. Later, each its own decision: a signature or checksum of a release
   (today HTTPS to GitHub is the only protection, as for `update.sh`);
   updates at night without a person, off by default and not before
   releases are signed; images built by a release workflow instead of on
   the host; a plain Docker installation from a git clone (`git fetch`,
   checkout of the tag).

## Alternatives

- **The Docker socket in a container** (the server, or a helper such as
  Watchtower): root on the host for whatever takes over that container.
  Refused.
- **The host looks too** (`update.sh --check` in the timer, the result in
  `host.json`): no call from the server, but an installation without the
  host service would never show a hint, and the notes would have to travel
  through the file. Not chosen; the looking can be switched off instead.
- **A table instead of files:** the migrations of the new version run in
  the middle of the job and the server is away; the host would need a
  database client. Files are what ADR-0034 chose for the same reason.
- **`git` in the image** to list tags: one more tool in the server for what
  one HTTPS request answers.

## Consequences

- There is no way back from the web app: migrations run forward only. The
  way back is the backup made before the update, restored with the older
  release on the host.
- A failed backup or build leaves `current` on the old release, and the
  same release can be asked for again. `current` is switched between the
  build and the start, because the migrations of the new image read files
  mounted through it. So after a failed start the new release is current
  (the database may be migrated); the page then names the command that
  finishes the update (2026-12-30; before, `update.sh` switched first).
- The first installation of the host service needs one run on the host
  (an update or `ship.sh` from a source that has it).

## As built (2026-12-20)

Slice 1, migration 0106 (`update_setting`). Server: `packages/server/src/update/`
(release checker, version order, the files, the service), routes
`GET /api/installation/update`, `PUT /api/installation/update-settings`,
`POST /api/installation/update/check`, `POST /api/installation/update`.
Web: `/settings/update`. Host: `deploy/proxmox/update-agent.sh`,
`install-units.sh`, `marie-update.service` and `.timer`, the volume
`update`, `deploy/marie update-dir`; `update.sh` and `deploy/marie update`
report their steps through `MARIE_UPDATE_STEP_FILE`. The host side is
described in docs/spikes/0033-deployment-notes.md.

Different from the decision, or settled while building:

- **The name the host reports decides the comparison** while the host
  service answers. `MARIE_VERSION` is the version of `package.json`: it has
  no `v`, and a source copied by `ship.sh` carries it too, although the host
  knows that installation as `local-…` and updates it only with the
  person's confirmation. Without a host service the server compares with
  `v` + `MARIE_VERSION` (point 3 said `MARIE_VERSION` alone).
- The host service writes its heartbeat every 30 seconds while an update
  runs, and at its next run marks an update that was cut off (a reboot) as
  `failed` with `update_failed`.
- The host service removes `request.json` before it acts, whatever the
  answer; the server treats a state with the id of the request as its
  answer.
- `GET /api/installation/update` answers a person who is not the owner of
  the installation with `{ isInstallationOwner: false }`, as the backup
  status does; the other routes refuse.
- A change of the switch is in the audit log
  (`installation.update_settings_set`).
- The row of the settings overview does not say that an update is
  available (point 7).

Limits:

- Nothing ran on a real installation: not the timer, the lock (`flock`),
  the mount point of the volume as the host sees it, or a whole update
  from the click to the new version. The scripts were tested with
  stand-ins for Docker, curl and systemd; `deploy/smoke-test.sh` shows that
  the image and the Compose file with the new volume start.
- The checker never asked the real GitHub; a redirect is refused, so a
  renamed repository shows as a failed look.
- A VM set up before needs `deploy/proxmox/install-units.sh` once (`ship.sh`
  and `update.sh` from a source that has it run it).
- A build that hangs blocks the service until a person stops the unit (no
  time limit). The log `/var/log/marie-update.log` is not rotated.
- The page shows "MARIE startet neu …" from failed requests, it does not
  know the cause; the button to reload appears only on the page that saw
  the update run; a failed state stays on the page until the next update.
- The step `starting` covers the migrations and the restart.
- The page was seen in component tests only: not in a browser, on a phone,
  in dark mode or in English. The sentences were not read by the owner.
- No e2e; `shellcheck` was not run (not installed).

## The owner of the folder (2026-12-29)

On the first real server `/data/update` belonged to root, so the server
(`node`) could not have written `request.json`. No update was tried there;
the state of the folder was read.

**The cause**, shown with a Compose project of its own: Docker gives a volume
the owner of the folder in the image only while the volume is empty and only
if the image has the folder. `deploy/marie update` makes its backup with the
image from before the update. That one did not have `/data/update`, so the
volume was made for root. The host service, installed just before, then wrote
`host.json` into it while the new image was built, and the new image could
not set the owner any more. Without that file the owner is corrected at the
first start of the new image (as with `diagnostics` on the same server).

**The repair** is a service `data-folders` in `deploy/compose.yaml`. It runs
at every start, before `marie` and `backup`, as root with the capability
`CHOWN` alone and without a network, and gives every folder under `/data`
that belongs to root to `node`. An installation that has the fault is
repaired by its next update, whichever way it is started on the host
(`ship.sh`, `update.sh`, `deploy/marie update`), because all of them end in
`deploy/marie update` of the new source. `marie` and `data-folders` mount the
same list (`x-data-volumes`), so a volume added later is covered without a
further step.

- It changes the mount points and nothing in them: no `-R`. The container
  can write into the volumes and could leave a link there, but it cannot
  replace a mount point.
- Not in `update-agent.sh`: that runs on a VM with systemd only, would have
  to know the uid of the image, and knows this one folder only.
- Not by another order of the update (build first, then the backup): the
  backup would then run with the new program on a database that is not
  migrated yet.
- A failure is a line in `deploy/marie logs data-folders` and does not stop
  the start.

**What the person sees** where the server may not write into the folder: the
page shows the command for the host and the reason instead of the button
(`folderWritable` in the view), and a start is refused with 409
`update_folder_not_writable` before the password is asked for and before the
audit event. Before, the start would have ended in a general internal error
after both.

`deploy/smoke-test.sh` makes the fault with an image that lacks two folders
and updates from it; `test-installer.sh` runs the script with stand-ins. The
whole way from the click to the new version still has not run on a real
installation.
