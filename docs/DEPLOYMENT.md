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
| `data-folders` | at every start: gives data folders (volumes) that belong to root to the user of the server, then ends ([ADR-0064](adr/0064-updates-from-the-web-app.md), "The owner of the folder") |
| `marie` | web app, API, MCP endpoint; port 3950 on this host only (inside: 3940) |
| `caddy` | HTTPS, only when set up with `--domain` |

The data lives in two Docker volumes, `marie-app_db` and `marie-app_files`. A
third one, `marie-app_import`, holds the exports of another system for the
import (see "The import folder"); it is not data of MARIE, but a backup can take it along.
The server connects as the application role only; the owner role of the
database is known to `migrate`, to `reseal` (both end before `marie` starts) and
to the password reset. The application role cannot read the sealed secrets of
all users in bulk (migration 0047).

An installation is separate from the development setup
(`docker-compose.dev.yml`, port 54329, `pnpm server` on 3940). Both can run
on one machine.

## The configuration file and the secret keys

`deploy/setup.sh` writes `deploy/.env` (on a VM: `/opt/marie/marie.env`) with
random passwords and `MARIE_SECRET_KEY`. It writes no backup key.

**The backup key lives in the database.** A signed-in person creates it in the
web app, under settings, on the page "Sicherung" (ADR-0034). It is stored
sealed with `MARIE_SECRET_KEY`. `deploy/marie backup` reads it from the
database; it is not in the env file and not an argument of any command. No
command on the host creates or shows a key.

**What you must keep: the recovery sheet.** Creating the key shows a sheet once.
It holds the backup key and `MARIE_SECRET_KEY`, with the date and the address
of the installation. Put it in a password manager or print it. It cannot be
shown again; "Set a new backup key" makes a new key and a new sheet. The new
sheet lists the older keys too, so that one sheet opens every archive that still
exists.

**The backups do not contain the env file or the sheet.** Without
`MARIE_SECRET_KEY` the stored authenticator secrets, signing keys and other
sealed database values cannot be read after a restore. Without the backup key
an encrypted archive (`.tar.enc`) cannot be opened on a machine that has lost
its database. A copy of the env file alone is not a recovery: it holds no
backup key. If the sheet and the installation are both lost, the backups are
lost.

**Before a key exists.** `deploy/marie backup` refuses and names the page
"Sicherung". `deploy/marie backup --unencrypted` writes a plain `.tar`.
`deploy/marie update` does not fail: it says on stderr that its backup is not
encrypted and writes it plain. The nightly backup on a VM fails the same way as
`backup`, with a pointer to the page. Create the key right after the first
person.

After each backup the script tells the server (file name and, for an encrypted
one, the fingerprint of the key). The page "Sicherung" shows the last run. If
that call fails, the backup stays and the script warns on stderr.

**Backups and restores from the web app** (ADR-0034, amendment of 2026-12-19).
The Compose service `backup` makes them: it holds the admin and owner roles of
the database and `MARIE_SECRET_KEY`, the server holds neither. The owner of the
installation starts a backup on the page "Sicherung", downloads it, uploads an
archive and restores from one. The archives lie in the volume `backups`
(`/data/backups/archives` in both containers), not in the folder of
`deploy/marie backup`; they have the same format, so `deploy/marie restore`
reads them. Nothing removes old archives from the volume, and they are on the
same machine: download what should survive it.

A restore from the web app takes an encrypted archive that a stored backup key
opens. It makes a backup of the current state first, prepares the database and
the files beside the live ones, and only then replaces them; the server
answers 503 for that time and restarts by itself. A plain archive, and one
of another installation once this one is set up, need `deploy/marie restore`.
A new machine restores during the first-run setup
([Restore on a new machine](#restore-on-a-new-machine)). If a
restore ends as "interrupted", look at `deploy/marie logs backup`: it names
where the previous files (`/data/files/.restore-old-<id>`) and the previous
database (`marie_restore_old`) are.

`MARIE_BACKUP_UPLOAD_MAX_MB` in the env file limits an uploaded archive
(default 20480).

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
deploy/marie setup-link
```

Open the link (it leads to <http://localhost:3950> and carries the setup token in the part after `#`, which no server or proxy log sees) and create the first user.
If the link cannot be used, `deploy/marie setup-token` prints the token to type into the setup page. Use
`localhost`, not `127.0.0.1`: the server accepts requests of its configured
origin only. This setup is reachable from this Mac only, over plain HTTP. For
phones or other computers, set it up with HTTPS (below).

Update after changing the source (a backup is made first):

```bash
deploy/marie update
```

Use `update` after every change of the source: `up` does not rebuild an
existing image. Backups are encrypted with the key of the page "Sicherung"
(see "The configuration file and the secret keys"); until it exists, the
backup of `update` is plain, and it says so.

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

### The installer script

`deploy/proxmox/create-vm.sh` makes the VM and installs MARIE in it, on the
Proxmox VE host (8 or 9, amd64, as root). **It was not tried on a real
Proxmox yet.** Its pieces were tested with stand-ins for `qm` and the network
(`deploy/proxmox/test-installer.sh`), and its cloud-init files were validated
with `cloud-init schema` and by one complete installation in an emulated VM
without Proxmox; see
[spikes/0033](spikes/0033-deployment-notes.md), "Installer script". A
release that contains the scripts must exist before `--version` works (the
newest release is the default); until then give a source archive made by
`git archive` with `--source-archive`.

Download the script, read it, then run it (do not pipe it into a shell):

```bash
curl -fsSLO https://raw.githubusercontent.com/makerwolf/marie/main/deploy/proxmox/create-vm.sh
less create-vm.sh
bash create-vm.sh --dry-run
bash create-vm.sh
```

It asks for name, id, storage, bridge, size, address (DHCP or fixed), a public
SSH key (optional) and the way of access (`tailscale`, `lan` or `public`, see
[HTTPS](#https)), shows a summary and asks before it creates anything. Every
question is also an option; `--yes` asks nothing. `--dry-run` prints the plan
and the `qm` commands and changes nothing.

What it does: downloads the Debian 13 `generic` cloud image and checks it
against `SHA512SUMS` of Debian; downloads the source of the chosen release;
puts the source and your answers (no secret) on a small cloud-init disk;
creates the VM from that; starts it. The VM installs Docker, sets up access,
writes the configuration and starts MARIE by itself. The script follows the
progress through the QEMU guest agent and shows the Tailscale sign-in link
(and a hint when HTTPS certificates are not switched on in the Tailscale
console). At the end it removes the cloud-init disk and prints the address and
the setup link. It never changes or removes a VM it did not create; if
something fails after the VM exists, the VM stays and the script names its id
and the command to remove it. Ctrl-C or a lost connection does not stop the
installation inside the VM; `create-vm.sh --follow 120` picks the progress up
again. The log inside the VM is `/var/log/marie-install.log` (mode 600, never
holds the setup token); after a failure fix the cause and run `marie-install`
there again.

Three things remain afterwards: create the first person (or restore, see
[Moving to another machine](#moving-to-another-machine)), create the backup key
and keep the recovery sheet, and add the VM to a Proxmox backup job on another
storage ([Backups on Proxmox](#backups-on-proxmox)).

Update inside the VM, as root:

```bash
/opt/marie/current/deploy/proxmox/update.sh --check   # installed and newest
/opt/marie/current/deploy/proxmox/update.sh           # the newest release
/opt/marie/current/deploy/proxmox/update.sh v2026.12.0-alpha.5
```

It downloads the release over HTTPS, unpacks it next to the others, runs
`deploy/marie update` of the new directory: a backup, the build, then `current`
is switched and the containers start. A failed download, unpacking, backup or build leaves the old
release active: fix the cause and update again. If the start fails, `current` is
switched already (the database may be migrated already), and the script
names the command that finishes the update. An older release than the installed one
is refused unless you add `--force`: a newer version may have changed the
database schema, and older code may not work with it. The same holds once for
an installation that came from `ship.sh` or `--source-archive`, because its
version cannot be compared with a release: make sure the release is newer,
then use `--force`.

**Updates from the web app (ADR-0064).** The VM runs a small service of its own,
`marie-update.timer` (every minute, as root), that talks to the web app through
the volume `update` only: it writes a heartbeat, and when the owner of the
installation asks for an update in the web app it checks the request (a real,
newer release tag; not older than 15 minutes) and runs `update.sh`. Its output
is in `/var/log/marie-update.log`. `deploy/marie update-dir` prints where the
volume lives on the host (it fails quietly while the volume does not exist).
The units are installed by `install.sh`, installed again by every `update.sh`
and by `ship.sh`; on a VM set up before this existed, once:

```bash
/opt/marie/current/deploy/proxmox/install-units.sh   # an update through update.sh or ship.sh does the same
systemctl status marie-update.timer
journalctl -u marie-update.service -n 20
```

The manual way follows; it is also the way for `ship.sh`, which sends the
source of your own checkout.

### 1. Create the VM (by hand)

Suggested: 2 cores, 4 GB memory, 32 GB disk; the image is built on the VM.
With these 2 cores and 4 GB the build and the start worked; memory under load
was not measured.

1. Proxmox brings no installation image. On the storage `local`, under "ISO
   Images", use "Download from URL" with the `amd64` `netinst` image of
   <https://cdimage.debian.org/debian-cd/current/amd64/iso-cd/> and compare
   the checksum (`SHA512SUMS` in the same directory).
2. "Create VM" (not "Create CT"). The type is "Linux"; Debian is not in that
   list and need not be. CPU type `host`, start at boot, QEMU agent on.
3. In the Debian installer choose the SSH server and the standard system
   utilities only, no desktop. Say yes to GRUB and choose the virtual disk
   (`/dev/sda` or `/dev/vda`).
4. The Proxmox console does not paste. Type provisional passwords without
   special characters and replace them over SSH afterwards. Create a normal
   user as well: Debian lets `root` in over SSH with a key only.

Then, from your computer (`marie` is the normal user, `marie-vm` the address of
the VM), copy your key to the user, from there to `root`, and set the final
passwords:

```bash
ssh-copy-id marie@marie-vm
```

```bash
ssh -t marie@marie-vm "su - -c 'install -d -m 700 /root/.ssh && cat /home/marie/.ssh/authorized_keys >> /root/.ssh/authorized_keys && chmod 600 /root/.ssh/authorized_keys'"
```

```bash
ssh -t root@marie-vm passwd
```

```bash
ssh -t root@marie-vm passwd marie
```

Debian takes its address by DHCP: reserve it in your router.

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

With Tailscale, set it up first ([Tailscale](#tailscale)) and use
`--behind-proxy` with its address instead.

```bash
/opt/marie/current/deploy/marie up
```

```bash
/opt/marie/current/deploy/marie setup-link
```

To move an installation that exists (from a Mac, for example), do not create a
person here: see [Moving to another machine](#moving-to-another-machine).

### Updates

Create the backup key on the page "Sicherung" before the first update, so that
the pre-update backup and the nightly job are encrypted. Without it the nightly
job fails and the pre-update backup is plain.

The same command as in step 2. Where a configuration exists, it makes a
backup, builds and restarts:

```bash
deploy/proxmox/ship.sh root@marie-vm
```

### Security updates of Debian

`install.sh` does not set them up. A VM that the internet can reach (a public
certificate, Funnel) should have them. On the VM, as root:

```bash
apt-get install -y unattended-upgrades
```

```bash
printf '%s\n' 'APT::Periodic::Update-Package-Lists "1";' 'APT::Periodic::Unattended-Upgrade "1";' > /etc/apt/apt.conf.d/20auto-upgrades
```

`unattended-upgrade --dry-run -v` shows what it would install. It takes
packages of Debian only: Docker and Tailscale need `apt-get upgrade` by hand
(an upgrade of Docker restarts MARIE). It does not restart the VM, so a new
kernel is in use only after a restart; `/var/run/reboot-required` exists while
one is due.

### Backups on Proxmox

- `marie-backup.timer` makes an archive every night at about 02:30 and removes
  old archives after a successful run (`deploy/marie backup-cleanup`): after
  the days set on the page "Backup" of the web app, or, while nothing is set
  there, after `MARIE_BACKUP_KEEP_DAYS` days of the configuration (default 30,
  0 = never). The newest always stays. Check with `systemctl list-timers marie-backup.timer`
  and `journalctl -u marie-backup.service`. A failed run sends no message.
- Archives on the same disk do not help when the disk is lost. Add the VM to a
  Proxmox backup job on another storage (it then includes `marie.env`; protect
  it accordingly), or copy the archives to another machine. Keep the recovery
  sheet apart from the archives.

## HTTPS

Needed for everything beyond `localhost` (and for installing the web app and
using the camera on a phone). Choose one with `deploy/setup.sh`:

| Way | Option | Needs |
|---|---|---|
| Public certificate | `--domain marie.example.com` | the name resolves to the host, ports 80 and 443 reachable from the internet |
| Local network | `--domain marie.lan --tls internal` | the name resolves in your network; every device trusts Caddy's authority |
| Tailscale | `--behind-proxy https://marie.<tailnet>.ts.net` | Tailscale on the host and on every device; nothing is open to the internet or the local network |
| Your own reverse proxy | `--behind-proxy https://marie.example.com` | a proxy that terminates TLS and **overwrites** `X-Forwarded-For` and `X-Forwarded-Proto` |

A public certificate makes the sign-in page reachable from the internet. If
only you use MARIE, prefer the local network, with a VPN for access from
outside.

### Tailscale

Used on a Debian 13 VM on 2026-12-20. MARIE stays on `127.0.0.1:3950`;
`tailscale serve` on the same host terminates TLS with a valid certificate. It
replaced forged `X-Forwarded-For` and `X-Forwarded-Proto` headers in a test
with version 1.106.6, as MARIE needs it.

1. Install Tailscale on the host ([Tailscale, Linux](https://tailscale.com/kb/1031/install-linux)),
   then sign it in and open the link it prints:

   ```bash
   tailscale up --hostname=marie --accept-dns=false
   ```

2. In the admin console of Tailscale switch on MagicDNS and "HTTPS
   Certificates" (the name of the machine then stands in a public certificate
   log), and "Disable key expiry" for this machine. Otherwise it drops out of
   the network when its key expires.
3. Configure MARIE with the full name (`tailscale status --json` shows it as
   `CertDomains`), start it, and publish it inside the tailnet. The setting of
   `serve` survives a restart of the machine:

   ```bash
   /opt/marie/current/deploy/setup.sh --behind-proxy https://marie.<tailnet>.ts.net --backup-dir /var/backups/marie
   ```

   ```bash
   /opt/marie/current/deploy/marie up
   ```

   ```bash
   tailscale serve --bg 3950
   ```

The first request took about half a minute, probably while the certificate was
issued. With `serve` a person you invite, such as a tax advisor, needs
Tailscale and access to this machine too.

**For a person without Tailscale: Funnel.** It opens the same address to the
internet, without a domain of your own and without an open port in the router
([Tailscale Funnel](https://tailscale.com/kb/1223/funnel), in beta, with
bandwidth limits you cannot change). Tailscale's relays pass the encrypted
connection on; TLS ends on the host. The address stays, so apps and agents
need no change. The sign-in page is then public: finish the first-run setup
before, and use strong passwords.

```bash
tailscale funnel --bg 3950
```

The first time it prints a link: an administrator of the tailnet has to allow
Funnel there, then run the command again. The public name can take some
minutes to appear. `tailscale serve --bg 3950` makes MARIE private again. The
last of the two commands counts, so do not run `serve` again while Funnel is
wanted.

### Other ways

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
| `deploy/marie backup [directory] [--unencrypted] [--no-import] [--scheduled]` | database, files and (unless `--no-import`) the exports of the old system into one archive, while MARIE runs; needs the backup key unless `--unencrypted`; `--scheduled` (the nightly job) takes the exports only if the setting of the page "Sicherung" is on |
| `deploy/marie restore <archive>` | replaces database and files; asks first; may ask for the backup key |
| `deploy/marie reset-user <email>` | new credentials for a locked-out user |
| `deploy/marie down` | stop; the data stays (`marie` gets 60 s to finish running commands and mail sends before Docker kills it) |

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

The text recognition of scans and photos (ADR-0059; since ADR-0060 slice 4 the rules read the recognised text of every photo and scan too, also without a model) runs in the same kind of child process, with a limit of
its own: `MARIE_OCR_MEMORY_MB` (default 1280) and 180 s. Above it the document stays unread (rules) or unchecked (model) and the log has the line
`[ocr] a document could not be read by the text recognition (memory_limit)`; the receipt is read all the same. A page
needed 630 to 970 MB in the measurements. Its model files are part of the image: the build fetches them from
`huggingface.co`, with fixed revisions and checksums, and fetches them again only when their list changes.

`deploy/compose.yaml` also limits the whole `marie` container to `MARIE_MEMORY_LIMIT` (default `2g`). It is the
backstop for what the polling misses (the child can grow 20 to 70 MB between two reads). On Linux the child sets its
own `oom_score_adj` to 1000, so that the kernel's out-of-memory killer picks the child before the server. On macOS
(development) there is no such backstop. Details and limits: [docs/spikes/0039](spikes/0039-pdf-isolation-notes.md).

### Reading receipts at an external service (optional)

An organization's owner can choose an external service for the receipt recognition (ADR-0063; web app, settings, receipt
recognition). The server then needs outbound HTTPS (port 443) to the chosen host, for the known destination
`inference.hetzner.com`; a firewall or proxy in front of the server must allow it. The pages of the receipts go to that
host, so the owner needs a data processing agreement with the provider. The token is stored sealed with the installation
key (`MARIE_SECRET_KEY`, see `pnpm secrets:reseal`) and is not part of the configuration file. Nothing is sent without the
owner's consent for exactly that host.

### Bank fetch through Erste Connect (optional)

Business customers of Erste Bank and Sparkassen in Austria can fetch directly from the bank (ADR-0077) instead of, or
beside, YAXI. There is no setting of the installation: a person enters the credentials and the client certificate of the
organization's own contract under settings (bank fetch), for the bank's sandbox or for production. They are stored sealed
with `MARIE_SECRET_KEY`, never shown again, never logged, and are part of the backups and of `pnpm secrets:reseal`.

- The server needs outbound HTTPS (port 443) to `webapi.developers.erstegroup.com` and `idp.developers.erstegroup.com`.
  A proxy that opens TLS breaks the client certificate.
- The bank does not send the browser back, so `MARIE_PUBLIC_ORIGIN` plays no part in connecting.
- When a person connects or fetches, the bank receives the IPv4 address their request came from. Behind a reverse proxy
  that is right only with the trusted-proxy setting.
- The schedule, the renewal and the rules of the fetch are those described for YAXI below.

### Bank fetch through YAXI (optional)

By default a bank statement reaches MARIE as a file you upload. An installation can instead fetch booked transactions
from the bank through the provider YAXI (ADR-0032). It is off for an organization until a person enters the key of the
organization's own YAXI account under settings, and the file import stays as it is.

**This is your contract, not MARIE's.** You register your own account at <https://yaxi.tech>, create a key and a person
enters its id and secret in the web app under settings (bank fetch; the secret is base64 text as the portal shows it).
The key belongs to the organization, not to the installation: nothing about it is in the configuration file. MARIE ships
no key and is no party to your contract with YAXI. Up to 1 000 service calls a
month are free; the terms do not exclude business use and do not name it either. Limit the key to the services
Accounts, Balances and Transactions where YAXI's portal allows it: MARIE asks for no other service and its code cannot
issue a ticket for a payment.

**The key.** Saving it makes one call to YAXI to check it and stores nothing if YAXI refuses it. The secret is stored
sealed with `MARIE_SECRET_KEY`, like the mail password; it is never shown again, never written to the audit log, part of
the backups and of `pnpm secrets:reseal`. Only a signed-in person (an owner) enters, replaces or removes it; an agent
cannot. Without a key every command of the fetch is refused with `bank_fetch_off` and the schedule skips the
organization.

The only setting of the fetch (`.env.example`; `deploy/compose.yaml` passes it to the `marie` container):

| Variable | Meaning |
|---|---|
| `MARIE_YAXI_ENVIRONMENT` | `production` (default). `integration` is for development with demo banks and a key of YAXI's integration environment |

**When connecting fails.** A line `[bank-yaxi]` in `deploy/marie logs marie` names the step and the kind of the error. MARIE also fetches YAXI's
diagnostic archive of that call and keeps it in the volume `diagnostics` (`MARIE_DIAGNOSTICS_DIR`), for 30 days and at most 20 for each organization, outside the
backups. The owner downloads them in the web app (settings, bank fetch); `deploy/marie yaxi-archives <dir>` copies all of them to the host. Only YAXI can decrypt an archive and it may hold personal data; MARIE sends it to
nobody. To get help, send the file unchanged to YAXI's support (support@yaxi.tech or the chat of its portal), with the consent of the person whose
account it is about. The fetch of transactions leaves no archive.

`MARIE_BANK_FETCH`, `MARIE_YAXI_KEY_ID` and `MARIE_YAXI_SECRET` of the first version are ignored; if one of them is still
set the start prints one warning naming it (never its value). An unknown `MARIE_YAXI_ENVIRONMENT` is reported at start and
leaves the fetch off.

**What you agree to.**

- Bank data (account names, IBANs, transactions, balances) passes through YAXI's servers on its way from your bank.
  YAXI says it can neither read nor store it; that statement is on its home page only.
- YAXI records every call; for up to seven years, by YAXI's own pages.
- YAXI's terms are "as is" and may change.
- YAXI's privacy policy (read on 2026-12-04, effective 2026-11-14) covers its website, its account portal and contact
  requests. It says nothing about bank data passing through the service, names no role as processor and offers no data
  processing agreement. You, as the operator, answer for passing bank data to a provider whose privacy policy is silent
  on it.
- Nothing stored in MARIE depends on YAXI. If YAXI ends or changes, end the connection and upload statement files again.

**Connecting.** On the bank page a person searches the bank and goes to the bank's own page to confirm access; the
sign-in details never pass through MARIE. Only banks that use such a redirect can be connected. The bank sends the
person's browser back to `MARIE_PUBLIC_ORIGIN/bank/connection/return`, so that origin must be reachable by the browser
of the person who connects. The connection asks for a
recurring consent of up to 180 days. The connection data YAXI returns is stored sealed with `MARIE_SECRET_KEY`, like the
mail password and the key; it is part of the backups and of `pnpm secrets:reseal`.

**The schedule.** The server looks about every 15 minutes for connections that are due and fetches each one in turn, as
the system actor `bank-fetch-schedule` (the audit log shows it so). A connection is due when its first day has come and
its last fetch is at least 12 hours old, so about twice a day. A fetch without a person is limited by the bank,
typically to four a day and 90 days back; after the bank refuses for that limit nothing more is asked before the next
UTC day, and after a busy provider, a timeout, a provider error or a failed store it is asked again after an hour. A
person's own "Fetch now" on the bank page tells the bank a person is present, which this limit does not cover; a fetch
by an agent or by the schedule counts against it.

**Renewal every 180 days.** From 14 days before the consent ends the bank page says so. When the bank asks for the person
again (the consent has ended or it wants a new confirmation) the connection pauses and the schedule leaves it alone;
"Renew connection" on the bank page goes to the bank again, keeps the connection and the first day of the fetch, and
the schedule then starts at once. For a gap longer than 90 days, end the connection, import statement files up to a day
and connect again from the day after.

**Switching it off.** A person removes the key of the organization under settings. The screens for connecting and fetching
and their commands are then refused (`bank_fetch_off`) and the schedule skips the organization; entering a key again
resumes the fetch. Connections that exist stay in the database, and ending one still works (it only clears the sealed
connection data and sets the last day, after which statement files take over). To remove the stored connection data as
well, end every connection before you remove the key or while it is gone.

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

**Backup:** the exports are an optional part of a backup (ADR-0034, "exports of
the old system"): a fourth member `import.tar` beside `database.dump` and
`files.tar`. A document that the import leaves out exists only in the export,
and the old account may be closed, so the exports are worth keeping.
`deploy/marie backup` takes the folder along; `deploy/marie backup --no-import`
leaves it out, and so does the backup that `deploy/marie update` makes first (an
update does not touch the folder). The nightly backup of the VM
(`deploy/proxmox/nightly-backup.sh`, which calls `deploy/marie backup
--scheduled`) takes it along only if the owner switched on "Exporte auch im
nächtlichen Backup mitsichern" on the page "Sicherung" (off by default: every
nightly archive, kept 30 days, would otherwise hold a full copy); if the script
cannot ask the setting, it leaves the folder out and says so.
On the page "Sicherung" a checkbox "Exporte aus dem alten System mitsichern"
(on by default) decides per backup. A restore replaces the folder only if the
archive holds `import.tar`; otherwise the folder stays as it is. The archive
then holds the whole account of the old system: treat it like the data it
holds. The service `backup` mounts the same volume
(`MARIE_IMPORT_DIR=/data/import`); an installation that was set up before has
it after `deploy/marie update`. In a development setup, the folder is whatever
`MARIE_IMPORT_DIR` in `.env` names.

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

You need the archive and the recovery sheet.

**In the browser.** Install and start MARIE as for a new installation
(`deploy/setup.sh`, `deploy/marie up`), open the setup link it prints
(`deploy/marie setup-link`) and choose "Aus einem Backup wiederherstellen"
above the setup form. Enter the archive (`.tar.enc`), and the backup key and
`MARIE_SECRET_KEY` of the sheet. The env file keeps its own, new
`MARIE_SECRET_KEY`: the restored secrets are sealed again with it. The old
sheet therefore no longer fits the new installation. Sign in as before, set a
new backup key for a new sheet and make a new backup. Keep the old sheet for
the old archives. The two keys are typed into the page: use HTTPS or the
machine itself. This works only until the setup is complete, and only with an
encrypted archive.

**On the command line:**

1. Install as above (Docker, the source), then create the configuration from
   the sheet instead of with fresh keys:

   ```bash
   deploy/setup.sh --recovery
   ```

   It asks for `MARIE_SECRET_KEY` of the sheet at a prompt that does not echo
   (or takes the environment variable `MARIE_SECRET_KEY`), checks that it is
   base64 of 32 bytes and writes it instead of creating one. Add your usual
   options (`--domain`, `--backup-dir`). Do not run `deploy/marie up` first.
2. Run `deploy/marie restore <archive>`. The new machine has no database to
   read the backup key from, so the command asks for the backup key of the sheet
   at a prompt that does not echo. Without a terminal, set `MARIE_BACKUP_KEY` in
   the environment of that one command instead:

   ```bash
   MARIE_BACKUP_KEY=... deploy/marie restore <archive>
   ```

   The key is never an argument and is not read from the env file.

On a machine whose installation still runs, `restore` needs no typed key: it
tries the keys stored in the database. It asks only when the database holds no
key or none of them opens the archive. A key in the environment is used as
given, and a wrong one is refused. The check happens before anything is
replaced. After the restore, the sign-in and the stored keys are those of the
backup; `MARIE_SECRET_KEY` in the env file must be the one of the sheet.

A restore does not make a backup of what it replaces. If that is still worth
keeping, run `deploy/marie backup` first.

### Moving to another machine

Done from a Mac to a Proxmox VM on 2026-12-20, with the restore in the browser.
You need the recovery sheet of the old installation.

1. Install and start MARIE on the new machine, with its final address. Do not
   create a person.
2. On the old machine make a backup on the page "Sicherung" and download it.
   Then stop MARIE there, so that nothing is entered twice and only one
   installation fetches from the bank. The data stays:

   ```bash
   deploy/marie down
   ```

3. On the new machine restore it in the browser, as described under
   [Restore on a new machine](#restore-on-a-new-machine).
4. Set a new backup key, keep the new sheet, and make a new backup.
5. Compare a few receipts, invoices and balances before you remove anything on
   the old machine.

What does not move or has to change:

- The import folder moves only when the backup was made with the exports of the
  old system.
- `host.docker.internal` as the address of Ollama works with Docker Desktop
  only. On a Linux host enter the network address of the machine Ollama runs
  on; Ollama must listen on it.
- Agents: remove the old entry (`claude mcp remove marie`), add it with the new
  address and sign in again.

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
them afterwards: setup, start, PDF rendering in the image, backup before and
after the first backup key (made through the HTTP API), the recorded run,
restore (with the stored keys, and onto an empty installation with the backup
key of the sheet in the environment), `setup.sh --recovery`, a damaged archive,
update and the password reset command.
