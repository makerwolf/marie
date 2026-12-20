#!/usr/bin/env bash
# Installs the systemd units of MARIE on the VM: the nightly backup and the update service of the web app (ADR-0064). Run as root;
# idempotent. install.sh calls it, update.sh calls it after switching `current`, ship.sh runs it on the VM. The units point to
# <target>/current/deploy, so they follow `current` when it is switched.
#
#   On a VM set up before the update service existed: /opt/marie/current/deploy/proxmox/install-units.sh
#
# MARIE_UNIT_DIR (default /etc/systemd/system) is replaced in tests.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=release-lib.sh
. "$here/release-lib.sh"
units="${MARIE_UNIT_DIR:-/etc/systemd/system}"

deploy="$(cd "$here/.." && pwd)"
target="$(marie_target)"
# Prefer the stable path through `current` when it is this very directory.
if [ -L "$target/current" ] && [ "$(cd "$target/current/deploy" 2>/dev/null && pwd -P)" = "$(cd "$deploy" && pwd -P)" ]; then
  deploy="$target/current/deploy"
fi

for unit in marie-backup.service marie-update.service; do
  sed "s|@DEPLOY@|$deploy|g" "$here/$unit" > "$units/$unit.new"
  mv "$units/$unit.new" "$units/$unit"
done
for unit in marie-backup.timer marie-update.timer; do
  cp "$here/$unit" "$units/$unit.new"
  mv "$units/$unit.new" "$units/$unit"
done
systemctl daemon-reload
systemctl enable --now marie-backup.timer marie-update.timer
echo "systemd units installed (pointing to $deploy)."
