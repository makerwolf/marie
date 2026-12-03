#!/usr/bin/env bash
# Writes deploy/.env with fresh secrets. Never overwrites an existing one.
#
#   deploy/setup.sh                                   this computer only: http://localhost:3950
#   deploy/setup.sh --port 4000                       the same on another port
#   deploy/setup.sh --domain marie.example.com        HTTPS with a public certificate (Caddy)
#   deploy/setup.sh --domain marie.lan --tls internal HTTPS with Caddy's own authority, local network
#   deploy/setup.sh --behind-proxy https://marie.example.com   your own reverse proxy terminates TLS
set -euo pipefail
cd "$(dirname "$0")"

env_file="${MARIE_ENV_FILE:-.env}"
port=3950 domain= tls=acme proxy= backup_dir=
while [ $# -gt 0 ]; do
  case "$1" in
    --port) port="$2"; shift 2 ;;
    --domain) domain="$2"; shift 2 ;;
    --tls) tls="$2"; shift 2 ;;
    --behind-proxy) proxy="$2"; shift 2 ;;
    --backup-dir) backup_dir="$2"; shift 2 ;;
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

umask 077
{
  echo "# Created by deploy/setup.sh. Contains secrets: never commit it."
  echo "# MARIE_SECRET_KEY and MARIE_BACKUP_KEY are NOT part of the backups. Keep a copy of this file somewhere else (password manager)."
  echo "MARIE_SECRET_KEY=$(openssl rand -base64 32)"
  echo "MARIE_BACKUP_KEY=$(openssl rand -base64 32)"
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
echo "Copy it to your password manager now, then run: deploy/marie up"
