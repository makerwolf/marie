# ADR-0064: Updates from the web app: the server looks for a release, a service on the host installs it

- Status: Accepted (the owner, 2026-12-20: "ADR und bauen"); slice 1 is
  being built.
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
- A failed build leaves `current` on the new source while the old
  containers still run (`update.sh` as it is). The page says so and names
  the command.
- The first installation of the host service needs one run on the host
  (an update or `ship.sh` from a source that has it).
