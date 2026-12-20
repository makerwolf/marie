#!/usr/bin/env bash
# The first installation of MARIE inside a VM made by create-vm.sh. cloud-init starts it as root; it is safe to
# run again after a failure (`marie-install`, as root): finished steps are skipped.
#
# Reads /var/lib/marie-install/answers.env and source.tar.gz (both copied from the seed disk), unpacks the source
# like ship.sh does, installs Docker and the nightly backup (install.sh), sets up access (Tailscale, local network
# or public), writes the configuration and starts MARIE.
#
# /var/lib/marie-install/status   the current state as key=value lines (written whole, then renamed)
# /var/log/marie-install.log      everything, mode 600. The setup token is never written to it.
set -euo pipefail
umask 077
# Started through the link /usr/local/sbin/marie-install: the files beside this one lie where the link points.
here="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
# shellcheck source=release-lib.sh
. "$here/release-lib.sh"

state_dir="${MARIE_INSTALL_DIR:-/var/lib/marie-install}"
log_file="${MARIE_INSTALL_LOG:-/var/log/marie-install.log}"
target="$(marie_target)"
status_file="$state_dir/status"
poll="${MARIE_BOOTSTRAP_POLL:-5}"
export HOME="${HOME:-/root}" DEBIAN_FRONTEND=noninteractive   # systemd-run sets no HOME
tailscale_wait_seconds="${MARIE_TAILSCALE_WAIT:-86400}"

mkdir -p "$state_dir"
touch "$log_file"; chmod 600 "$log_file"
exec >>"$log_file" 2>&1

# One writer at a time (flock is part of util-linux; not on a Mac, where only the tests run).
if command -v flock >/dev/null 2>&1; then
  exec 9>"$state_dir/lock"
  flock -n 9 || { echo "Another run of the installer is active."; exit 1; }
fi

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }

# status_set key value ...: changes or adds keys, keeps the others, one line each, atomically.
status_set() {
  local tmp="$status_file.new" key value
  [ -f "$status_file" ] || : > "$status_file"
  cp "$status_file" "$tmp"
  while [ $# -ge 2 ]; do
    key="$1"; value="$(printf '%s' "$2" | tr -d '\r\n')"; shift 2
    grep -v "^$key=" "$tmp" > "$tmp.2" || true
    printf '%s=%s\n' "$key" "$value" >> "$tmp.2"
    mv "$tmp.2" "$tmp"
  done
  mv "$tmp" "$status_file"
}

current_step=starting
step() { current_step="$1"; log "== $2"; status_set state running step "$1" message "$2"; }

on_exit() {
  local rc=$?
  if [ "$rc" != 0 ]; then
    status_set state failed step "$current_step" message "Failed at step '$current_step' (exit code $rc). See $log_file; after fixing the cause run marie-install again."
    log "FAILED at step $current_step (exit code $rc)"
  fi
}
trap on_exit EXIT

# --- answers: only lines of the form NAME=value with safe characters are read, nothing is executed.
answers="$state_dir/answers.env"
[ -f "$answers" ] || { log "No $answers."; current_step=answers; exit 1; }
answer() { sed -n "s/^$1=//p" "$answers" | tail -n 1; }
if grep -Evq '^(#.*|[A-Z_]+=[A-Za-z0-9._:/-]*)?$' "$answers"; then
  log "$answers holds a line that is not NAME=value with plain characters."; current_step=answers; exit 1
fi
name="$(answer MARIE_NAME)" access="$(answer MARIE_ACCESS)" domain="$(answer MARIE_DOMAIN)" release_name="$(answer MARIE_RELEASE)"
grep -Eq '^[a-z0-9]([a-z0-9-]*[a-z0-9])?$' <<<"$name" || { log "Bad MARIE_NAME."; exit 1; }
case "$access" in tailscale|lan|public) ;; *) log "Bad MARIE_ACCESS."; exit 1 ;; esac
marie_valid_release_name "$release_name" || { log "Bad MARIE_RELEASE."; exit 1; }
if [ "$access" != tailscale ]; then
  grep -Eq '^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$' <<<"$domain" || { log "MARIE_DOMAIN is needed for $access."; exit 1; }
fi
log "Installing release $release_name, access $access."

# After a later update.sh this installer has nothing to do: going on would switch back to its older release.
installed="$(marie_installed_release)"
if [ -f "$target/marie.env" ] && [ -n "$installed" ] && [ "$installed" != "$release_name" ]; then
  log "Release $installed is installed, not $release_name of this installer. Nothing was changed; use update.sh."
  exit 0
fi

# --- 1. source
step unpack "Unpacking the source of $release_name"
marie_unpack_release "$state_dir/source.tar.gz" "$release_name"
marie_switch_current "$release_name"
deploy="$target/current/deploy"
status_set release "$release_name"

# --- 2. Docker and the nightly backup
# The first start of Debian runs its own apt jobs, which hold the locks that install.sh needs.
waited=0
while grep -Eq '^(active|activating)$' <<<"$(systemctl show -p ActiveState --value apt-daily.service apt-daily-upgrade.service 2>/dev/null || true)"; do
  [ "$waited" != 0 ] || step apt "Waiting for Debian's own package update to end"
  [ "$waited" -lt 900 ] || { log "apt is still busy after 15 minutes."; exit 1; }
  sleep 5; waited=$((waited + 5))
done
step docker "Installing Docker and the nightly backup (a few minutes)"
"$deploy/proxmox/install.sh"

# --- 3. access and configuration
backup_dir="${MARIE_INSTALL_BACKUP_DIR:-/var/backups/marie}"
step configure "Preparing the configuration"
mkdir -p "$backup_dir"; chmod 700 "$backup_dir"
configured=0
[ -f "$target/marie.env" ] && configured=1

# setup_marie ARGS...: writes marie.env, only when there is none (an existing one holds the secret key).
setup_marie() {
  if [ "$configured" = 1 ]; then
    log "$target/marie.env exists; it is kept."
  else
    "$deploy/setup.sh" "$@" --backup-dir "$backup_dir"
  fi
}

# Starts MARIE. The line "First setup: open <link>" holds the setup token and stays out of the log.
start_marie() {
  step start "Building and starting MARIE (the first build takes several minutes)"
  "$deploy/marie" up 2>&1 | sed '/First setup:/d'
}

case "$access" in
  lan)
    step configure "Writing the configuration (local network, $domain)"
    setup_marie --domain "$domain" --tls internal
    start_marie
    status_set address "https://$domain" ;;
  public)
    step configure "Writing the configuration (public address, $domain)"
    setup_marie --domain "$domain"
    start_marie
    status_set address "https://$domain" ;;
  tailscale)
    # The sequence that worked by hand on a real VM (docs/spikes/0033): sign in, wait for the certificate name,
    # configure MARIE with it, start, then `tailscale serve`.
    if ! command -v tailscale >/dev/null 2>&1; then
      step tailscale "Installing Tailscale"
      # shellcheck disable=SC1091
      . /etc/os-release
      codename="${VERSION_CODENAME:-trixie}"
      curl -fsSL "https://pkgs.tailscale.com/stable/debian/$codename.noarmor.gpg" -o /usr/share/keyrings/tailscale-archive-keyring.gpg
      curl -fsSL "https://pkgs.tailscale.com/stable/debian/$codename.tailscale-keyring.list" -o /etc/apt/sources.list.d/tailscale.list
      apt-get update
      apt-get install -y tailscale
    fi
    systemctl enable --now tailscaled

    ts_json() { tailscale status --json 2>/dev/null || true; }
    # json_get FIELD: BackendState or the first of CertDomains; nothing when it is not there.
    json_get() {
      ts_json | python3 -I -c '
import json, sys
try:
    d = json.load(sys.stdin)
except Exception:
    sys.exit(0)
f = sys.argv[1]
if f == "state":
    print(d.get("BackendState", ""))
elif f == "domain":
    c = d.get("CertDomains") or []
    print(c[0] if c else "")
' "$1"
    }

    if [ "$(json_get state)" != Running ]; then
      step tailscale-login "Waiting for you to sign in to Tailscale"
      up_out="$state_dir/tailscale-up.out"
      : > "$up_out"
      tailscale up --hostname="$name" --accept-dns=false >"$up_out" 2>&1 &
      up_pid=$!
      shown=
      waited=0
      while [ "$(json_get state)" != Running ]; do
        link="$(grep -Eo 'https://[A-Za-z0-9./_-]+' "$up_out" | head -n 1 || true)"
        if [ -n "$link" ] && [ "$link" != "$shown" ]; then
          shown="$link"; log "Sign-in link for Tailscale: $link"
          status_set tailscale_login "$link" message "Waiting for you to open the sign-in link of Tailscale"
        fi
        if ! kill -0 "$up_pid" 2>/dev/null && [ "$(json_get state)" != Running ]; then
          wait "$up_pid" || { log "tailscale up failed:"; cat "$up_out"; exit 1; }
        fi
        waited=$((waited + poll)); [ "$waited" -le "$tailscale_wait_seconds" ] || { log "Nobody signed in to Tailscale."; exit 1; }
        sleep "$poll"
      done
      wait "$up_pid" 2>/dev/null || true
    fi
    status_set tailscale_login ""

    step tailscale-https "Waiting for HTTPS certificates in the Tailscale admin console"
    hinted=0 cert_domain='' waited=0
    while :; do
      cert_domain="$(json_get domain)"
      [ -z "$cert_domain" ] || break
      if [ "$hinted" = 0 ]; then
        status_set https_hint "Switch on MagicDNS and HTTPS Certificates in the Tailscale admin console (DNS page). The installation continues by itself afterwards."
        log "No CertDomains yet: HTTPS certificates are not switched on in the Tailscale admin console."
        hinted=1
      fi
      waited=$((waited + poll)); [ "$waited" -le "$tailscale_wait_seconds" ] || { log "No certificate name appeared."; exit 1; }
      sleep "$poll"
    done
    status_set https_hint ""
    grep -Eq '^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$' <<<"$cert_domain" || { log "Unexpected certificate name from Tailscale."; exit 1; }
    log "Certificate name: $cert_domain"

    step configure "Writing the configuration (Tailscale, $cert_domain)"
    setup_marie --behind-proxy "https://$cert_domain"
    start_marie
    step serve "Publishing MARIE inside your tailnet"
    tailscale serve --bg 3950
    status_set address "https://$cert_domain" ;;
esac

status_set state "done" step "done" message "MARIE is installed."
log "Done."
