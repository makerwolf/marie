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

## Not tested

- A real Proxmox VM: boot, systemd, the timer, the removal of old archives,
  real SSH, `ship.sh` running the update there, Debian 12.
- A public certificate (ACME), a reverse proxy of your own, trusting the local
  authority on a phone, an agent connecting over HTTPS.
- First-run setup and sign-in in a browser against the container (the app's
  end-to-end tests run against the server outside Docker).
- An update that brings a new migration, and going back to an older version.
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
