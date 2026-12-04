# Deployment

How to run MARIE as an installation, on a Mac with Apple silicon (Docker) or
on Proxmox. Both use [deploy/compose.yaml](../deploy/compose.yaml). What was
tested and what was not is listed in
[spikes/0033](spikes/0033-deployment-notes.md).

> MARIE is at an early stage and nothing in it has been reviewed by a tax
> advisor. See the [README](../README.md).

## What runs

| Service | Task |
|---|---|
| `postgres` | PostgreSQL 18 |
| `migrate` | applies new migrations at every start, then ends |
| `reseal` | at every start after `migrate`: checks the stored authenticator secrets and mail passwords against the secret keys and seals or re-seals them, then ends; `marie` starts only after it succeeded |
| `marie` | web app, API, MCP endpoint; port 3950 on this host only (inside: 3940) |
| `caddy` | HTTPS, only when set up with `--domain` |

The data lives in two Docker volumes, `marie-app_db` and `marie-app_files`. A
third one, `marie-app_import`, holds the exports of another system for the
import (see "The import folder"); it is not data of MARIE.
The server connects as the application role only; the owner role of the
database is known to `migrate`, to `reseal` (both end before `marie` starts) and
to the password reset. The application role cannot read the sealed secrets of
all users in bulk (migration 0047).

An installation is separate from the development setup
(`docker-compose.dev.yml`, port 54329, `pnpm server` on 3940). Both can run
on one machine.

## The configuration file and the secret keys

`deploy/setup.sh` writes `deploy/.env` (on a VM: `/opt/marie/marie.env`) with
random passwords, `MARIE_SECRET_KEY`, and `MARIE_BACKUP_KEY`.

**The backups do not contain this file.** Copy it to a password manager right
after the setup. Without `MARIE_BACKUP_KEY` encrypted backups (`.tar.enc`)
cannot be decrypted, and without `MARIE_SECRET_KEY` the stored authenticator
secrets, signing keys, and other encrypted database values cannot be read
after a restore. `MARIE_BACKUP_KEY` is only used by `deploy/marie backup` /
`restore` and is not exposed to the running `marie` container. To rotate
`MARIE_BACKUP_KEY`, place the previous key in `MARIE_BACKUP_KEY_PREVIOUS` until
old backups age out. `deploy/marie backup --unencrypted` writes a plain `.tar`
for local debugging when explicitly requested.

**Changing `MARIE_SECRET_KEY`.** Put the new key into `MARIE_SECRET_KEY` and the
old one into `MARIE_SECRET_KEY_PREVIOUS` (several old keys: comma-separated),
then run `deploy/marie up` (an update does the same). The `reseal` service
opens every stored authenticator secret and mail password with these keys and
seals them again with the new one; the server does the same for its signing keys
at start. If a value does not open with any configured key, `reseal` ends with
an error (counts only, no values), `marie` does not start, and the log of
`reseal` (`deploy/marie logs reseal`) says so. Remove
`MARIE_SECRET_KEY_PREVIOUS` after one successful start. In a development setup
run `pnpm secrets:reseal` after changing the key (needs
`MARIE_DATABASE_OWNER_URL`, the owner role, as `pnpm db:migrate` does).

## macOS (Apple silicon)

Needed: Docker Desktop, with "Start Docker Desktop when you sign in" switched
on, and this repository.

```bash
deploy/setup.sh
```

```bash
deploy/marie up
```

```bash
deploy/marie setup-token
```

Open <http://localhost:3950> and create the first user with the token. Use
`localhost`, not `127.0.0.1`: the server accepts requests of its configured
origin only. This setup is reachable from this Mac only, over plain HTTP. For
phones or other computers, set it up with HTTPS (below).

Update after changing the source (a backup is made first):

```bash
deploy/marie update
```

Use `update` after every change of the source: `up` does not rebuild an
existing image. Backups are encrypted by default (`MARIE_BACKUP_KEY`); for an
installation created before encrypted backups existed, add a key to
`deploy/.env` first (and copy it to your password manager):

```bash
echo "MARIE_BACKUP_KEY=$(openssl rand -base64 32)" >> deploy/.env
```

Backups on macOS are **not scheduled**. Run `deploy/marie backup <directory>`
and keep a copy away from this Mac.

Connect Claude Code (a second name beside the development server):

```bash
claude mcp add --transport http --client-id marie-local-agent --callback-port 43111 marie-app http://localhost:3950/mcp
```

## Proxmox

MARIE runs in a **Debian 13 VM** with Docker (Debian 12 works too). A VM
rather than a container: Proxmox names nesting containers inside a QEMU VM as
a recommended practice where isolation and live migration matter
([Proxmox, Linux Container](https://pve.proxmox.com/pve-docs/chapter-pct.html),
read 2026-11-30). An LXC container with Docker is not covered here.

### 1. Create the VM

In the Proxmox web interface, from a Debian 13 installation image. Suggested
(not measured): 2 cores, 4 GB memory, 32 GB disk; the image is built on the
VM. Install the SSH server, give the VM a fixed address, and allow `root` to
sign in with your SSH key (`ssh-copy-id`, or add the key to
`/root/.ssh/authorized_keys`).

### 2. Send the source

There is no public repository or image registry yet, so the committed source
is copied from your computer and built on the VM. In the repository:

```bash
deploy/proxmox/ship.sh root@marie-vm
```

On the VM this creates:

```
/opt/marie/current -> releases/<commit>   the active version
/opt/marie/releases/<commit>/             one directory per shipped version
/opt/marie/marie.env                      configuration and secrets
/opt/marie/backups/                       default backup directory
```

Nothing is deleted on the VM; old directories under `releases` can be removed
by hand when no longer wanted.

### 3. Install, configure, start (on the VM, as root)

Docker and the nightly backup:

```bash
/opt/marie/current/deploy/proxmox/install.sh
```

Configuration (choose a way of HTTPS, see below):

```bash
/opt/marie/current/deploy/setup.sh --domain marie.lan --tls internal --backup-dir /var/backups/marie
```

```bash
/opt/marie/current/deploy/marie up
```

```bash
/opt/marie/current/deploy/marie setup-token
```

### Updates

If this installation was set up before encrypted backups existed, add
`MARIE_BACKUP_KEY` to `/opt/marie/marie.env` on the VM **before** updating (so
both the pre-update backup and the nightly job keep running), and copy the key
to your password manager:

```bash
echo "MARIE_BACKUP_KEY=$(openssl rand -base64 32)" >> /opt/marie/marie.env
```

The same command as in step 2. Where a configuration exists, it makes a
backup, builds and restarts:

```bash
deploy/proxmox/ship.sh root@marie-vm
```

### Backups on Proxmox

- `marie-backup.timer` makes an archive every night at about 02:30 and removes
  archives older than 30 days (`MARIE_BACKUP_KEEP_DAYS` in the configuration)
  after a successful run. Check with `systemctl list-timers marie-backup.timer`
  and `journalctl -u marie-backup.service`. A failed run sends no message.
- Archives on the same disk do not help when the disk is lost. Add the VM to a
  Proxmox backup job on another storage (it then includes `marie.env`; protect
  it accordingly), or copy the archives to another machine.

## HTTPS

Needed for everything beyond `localhost` (and for installing the web app and
using the camera on a phone). Choose one with `deploy/setup.sh`:

| Way | Option | Needs |
|---|---|---|
| Public certificate | `--domain marie.example.com` | the name resolves to the host, ports 80 and 443 reachable from the internet |
| Local network | `--domain marie.lan --tls internal` | the name resolves in your network; every device trusts Caddy's authority |
| Your own reverse proxy | `--behind-proxy https://marie.example.com` | a proxy that terminates TLS and **overwrites** `X-Forwarded-For` and `X-Forwarded-Proto` |

A public certificate makes the sign-in page reachable from the internet. If
only you use MARIE, prefer the local network, with a VPN for access from
outside.

**Local authority.** Fetch its root certificate and trust it on each device
(on iOS also under General → About → Certificate Trust Settings):

```bash
docker cp marie-app-caddy-1:/data/caddy/pki/authorities/local/root.crt marie-root.crt
```

**Own proxy on another machine.** Set `MARIE_LISTEN_ADDRESS` in the
configuration to the address of the MARIE host in your network, and make sure
only the proxy can reach the port: a client that reaches it directly could
choose the address the server sees. Ports published by Docker are not
filtered by `ufw`; use the Proxmox firewall.

## Operating

`deploy/marie help` lists the commands. On a VM they are under
`/opt/marie/current/`.

| Command | What it does |
|---|---|
| `deploy/marie status` | state of the services |
| `deploy/marie logs marie` | follow the server log |
| `deploy/marie backup [directory]` | database and files into one archive, while MARIE runs |
| `deploy/marie restore <archive>` | replaces database and files; asks first |
| `deploy/marie reset-user <email>` | new credentials for a locked-out user |
| `deploy/marie down` | stop; the data stays |

Never run `docker compose down --volumes` on an installation: it deletes the
data.

### Memory and PDFs

A PDF from outside is hostile input: a file of 1 MB can inflate to 1 GB. MARIE never parses one in its own process.
Reading the e-invoice of a captured PDF and showing a PDF to the extraction model each start a fresh child process
(`packages/server/src/pdf-child.ts`), at most two at once. The server reads the memory of each child every 25 ms
and kills it above `MARIE_PDF_MEMORY_MB` (default 512), and after 30 s. What fails then:

- a captured PDF counts as "no e-invoice" (the receipt stays in the inbox; the server log has one line,
  `[pdf] a PDF could not be read in isolation (memory_limit)`, without a file name);
- an extraction run fails like any other failed run.

A PDF that is legitimate and needs more than 512 MB is very rare; raise `MARIE_PDF_MEMORY_MB` in the configuration
file if the log shows `memory_limit` for a file you trust.

`deploy/compose.yaml` also limits the whole `marie` container to `MARIE_MEMORY_LIMIT` (default `2g`). It is the
backstop for what the polling misses (the child can grow 20 to 70 MB between two reads). On Linux the child sets its
own `oom_score_adj` to 1000, so that the kernel's out-of-memory killer picks the child before the server. On macOS
(development) there is no such backstop. Details and limits: [docs/spikes/0039](spikes/0039-pdf-isolation-notes.md).

### The import folder

The import from another system in the web app (ADR-0024) works on exports in
the folder named in `MARIE_IMPORT_DIR`: one directory per organization
(`<MARIE_IMPORT_DIR>/<organization-id>/<export-name>`), as
`scripts/sevdesk-export.mjs` writes it, with its `manifest.json`. In a Docker
installation the folder is the volume `marie-app_import`, mounted at
`/data/import` (`deploy/compose.yaml` sets `MARIE_IMPORT_DIR` there; the image
makes the folder owner-only). Two ways put an export in:

- **By hand**: copy a sealed export directory into `<MARIE_IMPORT_DIR>/<organization-id>/`.
- **From the web app**: a person types the API token of the old system in, and
  the server fetches the export itself into a new directory named
  `<organization-id>/sevdesk-YYYY-MM-DD-HHMM` (spike notes 0035). The token is used for that
  fetch only and is stored nowhere. Type it only when you reach MARIE over
  HTTPS (`--domain`) or on the machine itself: over plain HTTP on a network it
  travels in the clear. The server connects to `my.sevdesk.de` only, with GET
  only; the address is fixed in the program and is not a setting.

The export holds the **whole account of the old system in plain files** (every
contact, document and bank transaction, and the files of the receipts). Delete
it from the folder when the import is done and checked; the hash of its
manifest stays in the import run and the audit log. Without the variable the
import commands are refused. A fetch writes into a directory whose name starts
with a dot first and renames it when it is complete; a directory with such a
name that is left after a crash is removed when the server starts.

**Backup:** `deploy/marie backup` archives the database and the volume
`marie-app_files` only; the import folder is **not** in the archive. That is
deliberate: an export can be fetched again. A backup of the whole machine (a
Proxmox backup job) does include the Docker volumes and so the exports; then
treat that backup like the data it holds. In a development setup, the folder is
whatever `MARIE_IMPORT_DIR` in `.env` names.

An installation made before this volume existed gets it empty at the next
`deploy/marie up` or `update`; nothing is lost.

### Mail relay in the local network

By default, outbound SMTP refuses loopback, private (`10.0.0.0/8`,
`172.16.0.0/12`, `192.168.0.0/16`, `fc00::/7`), link-local (`169.254.0.0/16`,
`fe80::/10`), and shared CGNAT/Tailscale (`100.64.0.0/10`) targets so mail
settings cannot reach internal or cloud-metadata services. If your mail relay
lives on the host or inside a local or Tailscale network you control, set:

```bash
MARIE_MAIL_ALLOW_PRIVATE_ADDRESSES=1
```

in your env file (`deploy/.env`, or `/opt/marie/marie.env` on a VM) and run
`deploy/marie up`. It is off by default.

### Restore on a new machine

1. Install as above, but instead of `deploy/setup.sh` put your saved
   configuration file in place (`deploy/.env`, on a VM `/opt/marie/marie.env`),
   with mode 600.
2. Run `deploy/marie restore <archive>`.

A restore does not make a backup of what it replaces. If that is still worth
keeping, run `deploy/marie backup` first.

### Going back to the previous version

A newer version may have migrated the database, and older code refuses a newer
schema. Going back therefore means restoring the backup made before the
update; **what was entered since is lost.**

1. `deploy/marie down`
2. Switch the source back. VM:
   `ln -sfn releases/<commit> /opt/marie/current`. macOS: check out the older
   commit.
3. `docker image rm marie:local`, so that the older source is built.
4. `deploy/marie restore <backup made before the update>`

### Updating pinned base image digests

Every third-party image in [deploy/compose.yaml](../deploy/compose.yaml) (`postgres`,
`caddy`) and [deploy/Dockerfile](../deploy/Dockerfile) (`node`) is pinned by its
multi-architecture OCI index digest (`name:tag@sha256:...`), so both `linux/amd64`
(Proxmox) and `linux/arm64` (Apple silicon) resolve the exact same upstream release.

To update a pinned digest (for example after a security release of the same tag or a
tag bump):

1. Inspect the multi-architecture index digest of the target tag:

   ```bash
   docker buildx imagetools inspect postgres:18.7
   docker buildx imagetools inspect caddy:2.11
   docker buildx imagetools inspect node:24-bookworm-slim
   ```

   Use the top-level `Digest:` line (whose `MediaType` is `application/vnd.oci.image.index.v1+json`
   or `application/vnd.docker.distribution.manifest.list.v2+json`), **not** a single-architecture
   manifest digest under `Manifests:`.
2. Replace the `@sha256:...` digest in `deploy/compose.yaml` or `deploy/Dockerfile`.
3. Verify the change with `deploy/smoke-test.sh` before committing.

## Checking the deployment itself

```bash
deploy/smoke-test.sh
```

It uses its own Compose project, configuration and port (3961) and removes
them afterwards: setup, start, PDF rendering in the image, backup, restore
(also onto an empty installation), a damaged archive, update and the password
reset command.
