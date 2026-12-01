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
| `marie` | web app, API, MCP endpoint; port 3950 on this host only (inside: 3940) |
| `caddy` | HTTPS, only when set up with `--domain` |

The data lives in two Docker volumes, `marie-app_db` and `marie-app_files`.
The server connects as the application role only; the owner role of the
database is known to `migrate` and to the password reset.

An installation is separate from the development setup
(`docker-compose.dev.yml`, port 54329, `pnpm server` on 3940). Both can run
on one machine.

## The configuration file and the secret key

`deploy/setup.sh` writes `deploy/.env` (on a VM: `/opt/marie/marie.env`) with
random passwords and `MARIE_SECRET_KEY`.

**The backups do not contain this file.** Copy it to a password manager right
after the setup. Without the key, the stored authenticator secrets, signing
keys and the other encrypted values cannot be read after a restore.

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
existing image.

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

### The import folder

The import from another system in the web app (ADR-0024) reads a sealed export
from the folder named in `MARIE_IMPORT_DIR`: one directory per export, as
`scripts/sevdesk-export.mjs` writes it, with its `manifest.json`. The server
only reads there; a person puts the export in by hand. The export holds the
whole account of the old system: keep the folder owner-only, outside the
repository, and in the backup of the machine. Without the variable the import
commands are refused. `deploy/compose.yaml` does not mount such a folder yet:
a Docker installation needs a volume and the variable added to the `marie`
service first.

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

## Checking the deployment itself

```bash
deploy/smoke-test.sh
```

It uses its own Compose project, configuration and port (3961) and removes
them afterwards: setup, start, PDF rendering in the image, backup, restore
(also onto an empty installation), a damaged archive, update and the password
reset command.
