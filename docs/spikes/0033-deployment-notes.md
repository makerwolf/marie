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
