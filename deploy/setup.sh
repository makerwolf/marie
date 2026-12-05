#!/usr/bin/env bash
# Writes deploy/.env with fresh secrets. Never overwrites an existing one.
#
#   deploy/setup.sh                                   this computer only: http://localhost:3950
#   deploy/setup.sh --port 4000                       the same on another port
#   deploy/setup.sh --domain marie.example.com        HTTPS with a public certificate (Caddy)
#   deploy/setup.sh --domain marie.lan --tls internal HTTPS with Caddy's own authority, local network
#   deploy/setup.sh --behind-proxy https://marie.example.com   your own reverse proxy terminates TLS
#   deploy/setup.sh --recovery                        a restore on an empty machine: takes MARIE_SECRET_KEY from the recovery
#                                                     sheet of the web app (typed without echo, or from the environment
#                                                     variable MARIE_SECRET_KEY) instead of creating one; combines with the options above
#
# No backup key is written: it is created in the web app (settings, page "Sicherung") and lives in the database.
set -euo pipefail
cd "$(dirname "$0")"

env_file="${MARIE_ENV_FILE:-.env}"
port=3950 domain= tls=acme proxy= backup_dir= recovery=
while [ $# -gt 0 ]; do
  case "$1" in
    --port) port="$2"; shift 2 ;;
    --domain) domain="$2"; shift 2 ;;
    --tls) tls="$2"; shift 2 ;;
    --behind-proxy) proxy="$2"; shift 2 ;;
    --backup-dir) backup_dir="$2"; shift 2 ;;
    --recovery) recovery=1; shift ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done
[ -z "$domain" ] || [ -z "$proxy" ] || { echo "Use --domain or --behind-proxy, not both." >&2; exit 2; }
case "$tls" in acme|internal) ;; *) echo "--tls must be acme or internal." >&2; exit 2 ;; esac
case "$port" in ''|*[!0-9]*) echo "--port must be a number." >&2; exit 2 ;; esac
if [ -n "$domain" ] && ! printf '%s' "$domain" | grep -Eq '^[A-Za-z0-9.-]+$'; then
  echo "--domain is a host name only, such as marie.example.com." >&2; exit 2
fi
if [ -n "$proxy" ] && ! printf '%s' "$proxy" | grep -Eq '^https://[^/[:space:]]+$'; then
  echo "--behind-proxy takes the public address, such as https://marie.example.com (no path)." >&2; exit 2
fi
[ ! -e "$env_file" ] || { echo "$env_file exists already. It holds the secret key: edit it, do not replace it." >&2; exit 1; }
command -v openssl >/dev/null || { echo "openssl is required." >&2; exit 1; }

if [ -n "$recovery" ]; then
  # The key of the recovery sheet: a base64 text of 32 bytes. Never an argument of this command, never printed.
  secret_key="${MARIE_SECRET_KEY:-}"
  if [ -z "$secret_key" ]; then
    { : < /dev/tty; } 2>/dev/null || { echo "--recovery needs MARIE_SECRET_KEY of the recovery sheet: set it in the environment, or run this in a terminal." >&2; exit 1; }
    printf 'MARIE_SECRET_KEY of the recovery sheet (not shown while you type): ' >&2
    IFS= read -rs secret_key < /dev/tty || true
    echo >&2
  fi
  secret_key="$(printf '%s' "$secret_key" | tr -d '[:space:]')"
  if ! printf '%s' "$secret_key" | grep -Eq '^[A-Za-z0-9+/]{43}=$' \
    || [ "$(printf '%s' "$secret_key" | openssl base64 -d -A 2>/dev/null | wc -c | tr -d '[:space:]')" != 32 ]; then
    echo "That is not a MARIE_SECRET_KEY: it must be base64 text of 32 bytes (44 characters, ending in =). Nothing was written." >&2
    exit 1
  fi
else
  secret_key="$(openssl rand -base64 32)"
fi

umask 077
{
  echo "# Created by deploy/setup.sh. Contains secrets: never commit it."
  if [ -n "$recovery" ]; then
    echo "# MARIE_SECRET_KEY was taken from the recovery sheet of the web app. It is NOT part of the backups."
  else
    echo "# MARIE_SECRET_KEY is NOT part of the backups. The recovery sheet of the web app (settings, page \"Sicherung\") holds it and the backup key:"
    echo "# keep that sheet in a password manager. A copy of this file alone is not enough, and the backup key is not in this file."
  fi
  echo "MARIE_SECRET_KEY=$secret_key"
  echo "MARIE_DB_ADMIN_PASSWORD=$(openssl rand -hex 24)"
  echo "MARIE_DB_OWNER_PASSWORD=$(openssl rand -hex 24)"
  echo "MARIE_DB_APP_PASSWORD=$(openssl rand -hex 24)"
  echo "MARIE_HTTP_PORT=$port"
  if [ -n "$domain" ]; then
    echo "COMPOSE_PROFILES=https"
    echo "MARIE_DOMAIN=$domain"
    echo "MARIE_TLS=$tls"
    echo "MARIE_PUBLIC_ORIGIN=https://$domain"
    echo "MARIE_TRUSTED_PROXIES=1"
  elif [ -n "$proxy" ]; then
    echo "MARIE_PUBLIC_ORIGIN=$proxy"
    echo "MARIE_TRUSTED_PROXIES=1"
    echo "# The proxy must overwrite X-Forwarded-For and X-Forwarded-Proto. If it runs on another host, set the address"
    echo "# below and allow only the proxy to reach this port."
    echo "MARIE_LISTEN_ADDRESS=127.0.0.1"
  else
    echo "MARIE_PUBLIC_ORIGIN=http://localhost:$port"
  fi
  [ -z "$backup_dir" ] || echo "MARIE_BACKUP_DIR=$backup_dir"
} > "$env_file"
echo "Written: deploy/$env_file (readable by you only)."
if [ -n "$recovery" ]; then
  echo "Next: deploy/marie restore <archive>. It asks for the backup key of the recovery sheet, or reads MARIE_BACKUP_KEY from the environment."
else
  echo "Next: deploy/marie up, then create the first person. Then open settings, page \"Sicherung\", create the backup key and keep the recovery sheet:"
  echo "it holds MARIE_SECRET_KEY and the backup key, and it is shown once. This file alone is not a recovery."
fi
