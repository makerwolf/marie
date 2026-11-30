#!/usr/bin/env bash
# Prepares a Debian 12 or 13 VM for MARIE: Docker from Docker's apt repository and a nightly backup.
# Run as root inside the VM: /opt/marie/current/deploy/proxmox/install.sh
# Steps for Docker: https://docs.docker.com/engine/install/debian/ (read 2026-11-30).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
[ "$(id -u)" = 0 ] || { echo "Run as root." >&2; exit 1; }
. /etc/os-release
case "${ID}-${VERSION_ID:-}" in
  debian-12|debian-13) ;;
  *) echo "Only Debian 12 and 13 are covered (found ${PRETTY_NAME:-unknown})." >&2; exit 1 ;;
esac

if ! docker compose version >/dev/null 2>&1; then
  for package in docker.io docker-compose docker-doc podman-docker containerd runc; do
    if dpkg -s "$package" >/dev/null 2>&1; then
      echo "The package $package conflicts with Docker's packages. Remove it first: apt remove $package" >&2; exit 1
    fi
  done
  apt-get update
  apt-get install -y ca-certificates curl openssl
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  cat > /etc/apt/sources.list.d/docker.sources <<SOURCES
Types: deb
URIs: https://download.docker.com/linux/debian
Suites: ${VERSION_CODENAME}
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
SOURCES
  apt-get update
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
command -v openssl >/dev/null || apt-get install -y openssl
command -v curl >/dev/null || apt-get install -y curl
systemctl enable --now docker

sed "s|@DEPLOY@|$(dirname "$here")|g" "$here/marie-backup.service" > /etc/systemd/system/marie-backup.service
cp "$here/marie-backup.timer" /etc/systemd/system/marie-backup.timer
systemctl daemon-reload
systemctl enable --now marie-backup.timer

echo "Ready. Next: $(dirname "$here")/setup.sh --domain <name> [--tls internal] --backup-dir /var/backups/marie"
