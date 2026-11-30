#!/usr/bin/env bash
# From your computer: copies the committed source to the VM and, if MARIE is already configured there,
# updates it (backup, build, restart). There is no registry and no public repository yet, so the VM builds.
#
#   deploy/proxmox/ship.sh root@marie-vm [git ref]      (default ref: main)
set -euo pipefail
[ $# -ge 1 ] || { echo "Usage: deploy/proxmox/ship.sh root@host [git ref]" >&2; exit 2; }
host="$1" ref="${2:-main}"
target="${MARIE_TARGET_DIR:-/opt/marie}"
# MARIE_SSH is replaced in tests.
ssh_command="${MARIE_SSH:-ssh}"
cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
revision="$(git rev-parse --verify "$ref^{commit}")"
echo "Sending $ref (${revision:0:12}) to $host:$target. Uncommitted changes are not sent."

# Nothing is deleted on the VM. Each revision gets its own directory, `current` points to the active one,
# and the configuration lives outside them:
#   /opt/marie/marie.env            configuration and secrets (each release links to it)
#   /opt/marie/releases/<commit>/   source of one revision
#   /opt/marie/backups/             default place of the backups, shared by all releases
#   /opt/marie/current              link, switched only after a complete transfer
release="$target/releases/${revision:0:12}"
remote="set -eu
mkdir -p '$release' '$target/backups'
chmod 700 '$target/backups'
tar -xf - -C '$release'
test -f '$release/deploy/compose.yaml'
if [ ! -L '$release/deploy/.env' ]; then ln -s ../../../marie.env '$release/deploy/.env'; fi
if [ ! -L '$release/backups' ]; then ln -s ../../backups '$release/backups'; fi
echo '$revision' > '$release/REVISION'
if [ -e '$target/current' ] && [ ! -L '$target/current' ]; then echo '$target/current is not a link.' >&2; exit 1; fi
ln -sfn 'releases/${revision:0:12}' '$target/current'"

git archive --format=tar "$revision" | $ssh_command "$host" "$remote"
deploy="$target/current/deploy"
if $ssh_command "$host" "test -f '$target/marie.env'" </dev/null; then
  $ssh_command "$host" "'$deploy/marie' update" </dev/null
else
  echo "Source is in place. First installation: on the VM run"
  echo "  $deploy/proxmox/install.sh"
  echo "  $deploy/setup.sh --domain <name> [--tls internal] --backup-dir /var/backups/marie"
  echo "  $deploy/marie up"
fi
