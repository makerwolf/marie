# Notes: deployment for Docker on macOS and for Proxmox

2026-11-30. Instructions: [DEPLOYMENT.md](../DEPLOYMENT.md).

## Built

`deploy/`: one image (server, web build, migrations), one Compose file,
`setup.sh` (configuration and secrets), `marie` (start, update, backup,
restore, password reset), an optional Caddy for HTTPS, and for a Debian VM on
Proxmox `install.sh`, a nightly backup timer and `ship.sh`.

## Decisions

- **Debian VM on Proxmox, not LXC.** One path to support; see the source in
  DEPLOYMENT.md.
- **The target builds the image.** There is no registry and no remote. A
  registry with images built in CI would replace `ship.sh`.
- **`.dockerignore` is an allow list**, so that `private/`, `bench-private/`,
  `.env` and `.data` cannot reach a build context by omission.
- **Migrations are a separate one-shot service.** The server never gets the
  owner role's password.
- **Backup order:** database first, files second. The file store writes a file
  before its database record and never changes or deletes one, so MARIE can
  keep running.
- **The secret key is not in the backup**, so that an archive alone does not
  open the encrypted values.
- **`ship.sh` deletes nothing** on the VM: one directory per version and a
  link to the active one.

## Tested (on a Mac with Apple silicon, 2026-11-30)

- `deploy/smoke-test.sh` on arm64, with `/bin/bash` 3.2: passed. It includes
  one run of the nightly backup script (without systemd, and without an
  archive old enough to be removed).
- The amd64 image **under emulation**: build, start against PostgreSQL (the
  database ran as arm64), health, rendering of a sample hybrid invoice. The
  full smoke test did not run on amd64.
- HTTPS with `--tls internal` on `localhost`: health over HTTP/2, HSTS,
  redirect from HTTP, MCP metadata with the `https` origin, backup.
- `ship.sh` against a Debian 13 container standing in for SSH: repeated and
  failed transfers, the configuration through its link, nothing of `.env`,
  `private/` or `.data/` transferred.
- `install.sh` in a Debian 13 container with a stand-in for `systemctl`:
  Docker packages installed, units written.

## Tested on a real Proxmox VM (2026-12-20)

Debian 13.8 on amd64, 2 cores, 4 GB, Docker 29.10.2, Tailscale 1.106.6.

- `ship.sh`, `install.sh`, `setup.sh --behind-proxy` and the build on the VM
  over real SSH; an update with `ship.sh` that brought migration 0104 (47 s,
  installation still empty).
- `tailscale serve` as the reverse proxy: valid certificate, HTTP/2, HSTS, MCP
  metadata with the `https` origin, forged forwarding headers replaced, port
  3950 closed in the local network.
- A restart of the VM: MARIE answered again after 28 s, without help.
- `tailscale funnel` on the same VM (2026-12-30, Tailscale 1.106.6): the page
  and a valid certificate through the public relay address, 401 without a
  sign-in for the session, commands, backup page and MCP, forged forwarding
  headers replaced by the real address of the visitor, the tailnet way
  unchanged. Not tested: a restart of the VM with Funnel on, an upload of a
  large file, a person signing in from another network.
- The same day an update with `ship.sh` of the installation with its data
  (migrations 0128 to 0130, encrypted backup before, 138 s in all): Funnel
  stayed on. `unattended-upgrades` was installed, its dry run passed.
- The move of an installation from a Mac through the restore during the
  first-run setup (archive of about 400 MB, another `MARIE_SECRET_KEY`,
  migration 0104 applied on the way). Every file matched its checksum in the
  database; the owner signed in with the old credentials and set a new backup
  key.

## Not tested

- The nightly backup by its timer with a backup key, the removal of old
  archives, an update of an installation with data on the VM, Debian 12.
- A public certificate (ACME), another reverse proxy than Tailscale, trusting
  the local authority on a phone, an agent signed in over HTTPS.
- The bank fetch and the receipt recognition on the VM after the move.
- Going back to an older version.
- The new CI job (there is no remote).

## Open

- Backups are not scheduled on macOS; a failed nightly backup on the VM
  reports nothing.
- Backup archives are not encrypted.
- Old versions under `releases/` and old images accumulate.
- TrueNAS (ARCHITECTURE.md 7) is not covered. The optional services `formats`,
  `ocr` and `ollama` do not exist yet.
- The complete export of an organization as open formats (ARCHITECTURE.md 8)
  is something else than this backup and does not exist yet.

## Installer script (2026-12-20)

`deploy/proxmox/create-vm.sh` (on the Proxmox host), `bootstrap.sh` (inside
the VM, from cloud-init), `update.sh` (inside the VM), `release-lib.sh`
(unpacking, switching `current`, version order; shared by the last two) and
`test-installer.sh`.

Design: the Debian 13 `generic` cloud image (not `genericcloud`, whose kernel
lacks drivers) is imported with `--scsi0 STORAGE:0,import-from=...`; a
cloud-init NoCloud disk (label `cidata`, built with `genisoimage` or
`xorriso`) is imported the same way as `scsi1`, so any storage with content
`images` works and no snippet or storage setting of the host is touched. The
seed holds user-data, meta-data, network-config, the source archive and four
answers; no secret. The VM copies archive and answers off the seed, unmounts
it, and starts `bootstrap.sh` as the transient unit `marie-install`, so a
lost host connection or Ctrl-C does not stop it. Progress is the file
`/var/lib/marie-install/status` (`key=value`), read by the host through
`qm guest exec`. The seed disk is removed at the end, only when its VM
description carries the marker the script wrote.

Tested (2026-12-20):

- `test-installer.sh` (176 checks, about 8 s on macOS with bash 3.2, 3 s in a
  `debian:13` container): defaults, options, DHCP and fixed addresses, SSH
  key, `--dry-run` (nothing created, nothing downloaded), refusal of an id in
  use (VM, container, other node), about two dozen bad values (newline, quote, `$(...)`,
  bad CIDR, ...), checksum mismatch and a release without installer stop before
  `qm create`, a failure after `qm create` leaves the VM and names it, a failed
  installation shows the log's end, `--follow` (own and foreign VM), timeout,
  source archive, questions from a terminal; version order; `update.sh`
  (newest, same tag, older refused, `--force`, broken archive, failed download,
  missing `marie.env`); `bootstrap.sh` for lan, public and Tailscale (with a
  late certificate name), run twice, rerun after a failed step, the setup
  token never in the log. All with stand-ins for `qm`, `pvesh`, `curl`,
  `genisoimage`, `tailscale`, `systemctl`; the same file runs in CI.
- The user-data and the network-config (fixed address) passed
  `cloud-init schema` in a `debian:13` container; shellcheck (warnings) is
  clean on all scripts.

- One real boot (QEMU without Proxmox, the arm64 `generic` image, emulated,
  4 cores, 3 GB, access `lan`): cloud-init found the seed on its SCSI disk by
  the label and reported no error, the guest agent started, Docker was
  installed, the image built and MARIE answered over HTTPS after about ten
  minutes; `setup-link` worked and the log held no token.

Not tested, assumed:

- **Everything on a real Proxmox**: `qm create` with two `import-from` disks
  (the second with `format=raw`, on LVM-thin, ZFS, directory storage), `q35`
  with the generic image and SeaBIOS, the serial console, `qm guest exec` output
  keys (`out-data`, read as the Proxmox API documents them, not seen), `qm disk
  unlink` of a disk of a running VM, the order of `--boot`, the output of
  `pvesm status --content images`, `pvesh get /cluster/nextid --vmid`.
- The installation of Tailscale from its repository by `bootstrap.sh` (its
  steps are those that worked by hand on 2026-12-20), `--access public`.
- `update.sh` against GitHub (API list of releases, tarball path
  `archive/refs/tags/<tag>.tar.gz`); no checksum of the tarball exists beyond
  HTTPS. `deploy/marie update` of the new release switches `current` between the
  build and the start (since 2026-12-30): if the backup or the build fails, the old release
  stays; if the start fails, `current` is switched and the script names the
  command that finishes it. The `update.sh` that runs is the installed one, so
  this holds from the update after the one that brings it. A version from `ship.sh` or `--source-archive` cannot be
  compared with a release: `update.sh` then wants `--force`.
- No IPv6 and no VLAN tag; only IPv4 fixed addresses. The script checks amd64
  and root; PVE 8 or 9 is assumed, not checked.
- `--version` needs a release that contains the scripts (none does yet); until
  then `--source-archive` of `git archive`.

## Updates from the web app, host side (2026-12-20, ADR-0064 slice 1)

Built, tested with stand-ins only (`test-installer.sh`, 245 checks; the new ones
cover the heartbeat, a good request, 20 refusals, a request with the flag for an
installed version that cannot be compared, the three failure codes, the units).

Parts:

- Volume `update` (`deploy/compose.yaml`), mounted into `marie` only at
  `/data/update` (`MARIE_UPDATE_DIR`); the Dockerfile creates the directory
  owned by `node`, mode 755 (the host reads, the server writes); where the
  volume got root as its owner, the service `data-folders` corrects it
  (ADR-0064, "The owner of the folder"). `deploy/marie
  update-dir` prints its mount point on the host (`docker volume inspect`),
  status 1 without output when the volume is missing.
- `update-agent.sh` (root, every minute, `flock` on `/run/marie-update.lock`):
  finds the folder through `update-dir` of `current` (none: exit 0), writes
  `host.json` (also every 30 s while an update runs, so that a long update does
  not look like a missing service), reads `request.json` and decides. The file
  is opened with `O_NOFOLLOW`, must be a regular file of at most 4 KB, strict
  JSON (no duplicate keys, no `NaN`) with exactly `id`, `tag`, `requestedAt`,
  `allowUncomparable`; the id is a uuid, the tag a release tag, the time not
  older than 15 minutes and not more than 5 in the future. The version rule
  runs in bash with `marie_version_cmp`: newer than installed; or the installed
  name is no tag and the request says `allowUncomparable` (then `--force`). The
  request file is removed before anything runs, in every case. A refusal writes
  `failed` / `refused`; the state holds an id or tag only if it has the right
  form. All files are written through `python3 -I` and `json.dumps` to a random
  temporary name in the same folder and renamed (mode 644), so a link planted
  by the server is replaced, not followed.
- `update.sh` with `MARIE_UPDATE_STEP_FILE`: writes `downloading`; `deploy/marie
  update` writes `backup`, `building`, `starting` to the same file; the agent
  polls it (`MARIE_UPDATE_POLL`, 1 s) and mirrors it into `state.json`. Exit
  status 10 (download), 11 (unpacking), 12 (`deploy/marie update`), else 1; the
  agent maps them to `download_failed`, `unpack_failed`, `update_failed`. Without
  the variable the status is 1 for all. After switching `current`,
  `update.sh` runs `install-units.sh` of the new source (a failure only warns).
- Units: `marie-update.service` (oneshot, no start timeout) and
  `marie-update.timer` (`OnBootSec=2min`, `OnUnitInactiveSec=1min`).
  `install-units.sh` installs all four units idempotently; the units point to
  `<target>/current/deploy`, so they follow `current` (as the backup unit did
  when installed through the link). `install.sh` calls it; `ship.sh` runs it on
  the VM before `deploy/marie update` (a failure only warns).

Limits, not tested:

- Nothing ran on a real VM: not `flock` (the test machine is macOS; the lock
  test is skipped there and ran nowhere), not systemd, not Docker's mount point,
  not a real update from the web app. A first real run must show: `systemctl
  list-timers` lists `marie-update.timer`; `host.json` appears in the folder of
  `deploy/marie update-dir` and its time moves every minute; a request written
  by the server leads to a `state.json` that walks through `downloading`,
  `backup`, `building`, `starting`, `done`; `/var/log/marie-update.log` holds
  the output; after the update the new release has the units pointing to
  `current` and the next heartbeat names it.
- `deploy/marie update` replaces the `marie` container in the middle of the
  job; the agent runs outside it and keeps writing, but the step `starting`
  covers migrations and the restart as a whole.
- The heartbeat stops only if the agent itself is stopped; the server's
  three-minute rule is its own. An update that needs longer than the unit
  allows does not exist (`TimeoutStartSec=infinity`); a hung build blocks the
  timer until someone stops the unit.
- A VM set up before needs `install-units.sh` once (or an update through
  `update.sh`/`ship.sh` from a source that has it); the volume `update` appears
  with the next `deploy/marie update`. A plain Docker installation has neither
  units nor agent: the page shows the command instead.
- A server that was taken over can write the volume: the worst it reaches is a
  real, newer release of `makerwolf/marie` from GitHub, as the ADR says; the
  download itself has no checksum beyond HTTPS.
