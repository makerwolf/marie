#!/usr/bin/env bash
# Creates a Debian 13 VM on this Proxmox VE host (8 or 9, amd64) and installs MARIE in it. Run as root on the host.
# One file: download it, read it, run it. It changes nothing before you confirmed the summary and never touches
# a guest it did not create.
#
#   create-vm.sh                       asks for everything, with defaults
#   create-vm.sh --dry-run             prints the plan and the qm commands, changes nothing
#   create-vm.sh --yes --access lan --domain marie.example.lan     no questions
#   create-vm.sh --follow 120          follows the installation of VM 120 again (after Ctrl-C or a lost connection)
#
# Options (each is also asked): --name --id --storage --bridge --cores --memory (MB) --disk (GB)
#   --ip dhcp|ADDRESS/PREFIX [--gateway ADDRESS] [--dns ADDRESS[,ADDRESS]]  --ssh-key FILE
#   --access tailscale|lan|public  --domain NAME  --version TAG  --source-archive FILE
#   --yes  --dry-run  --follow ID  --help
#
# How it works: the cloud image of Debian 13 (checked against the SHA512SUMS of Debian) becomes the disk; the source
# of the chosen MARIE release goes with the answers onto a small cloud-init disk (label cidata, no secret on it);
# the VM installs itself on its first start and this script follows it through the QEMU guest agent.
set -euo pipefail
set -E

IMAGE_URL="${MARIE_IMAGE_URL:-https://cloud.debian.org/images/cloud/trixie/latest/debian-13-generic-amd64.qcow2}"
IMAGE_SUMS_URL="${MARIE_IMAGE_SUMS_URL:-https://cloud.debian.org/images/cloud/trixie/latest/SHA512SUMS}"
RELEASES_URL="${MARIE_RELEASES_URL:-https://api.github.com/repos/makerwolf/marie/releases?per_page=30}"
DOWNLOAD_BASE="${MARIE_DOWNLOAD_BASE:-https://github.com/makerwolf/marie/archive/refs/tags}"
TTY="${MARIE_INSTALLER_TTY:-/dev/tty}"
POLL_SECONDS="${MARIE_POLL_SECONDS:-5}"
FOLLOW_TIMEOUT="${MARIE_FOLLOW_TIMEOUT:-1800}"
MARKER=marie-installer

# Values; empty means "not given yet".
o_name='' o_id='' o_storage='' o_bridge='' o_cores='' o_memory='' o_disk='' o_ip='' o_gateway='' o_dns='' o_ssh_key=''
o_access='' o_domain='' o_version='' o_source='' o_follow=''
yes=0 dry_run=0
ssh_pub=''
workdir=''
phase=start     # start -> created -> following -> done
vm_id_created=''

say() { printf '%s\n' "$*"; }
warn() { printf '%s\n' "$*" >&2; }
die() { warn "Error: $*"; exit 1; }

usage() { sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; }

# ---------------------------------------------------------------- validation
# Every value ends up in YAML, in a shell word or in a qm argument: only plain characters pass. [[ =~ ]] with
# ^...$ does not let a newline through.
re_name='^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$'
re_id='^[1-9][0-9]{2,8}$'
re_word='^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$'
re_uint='^[0-9]{1,7}$'
re_ip4='^(25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])(\.(25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])){3}$'
re_domain='^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$'
re_tag='^v[0-9]{4}\.[0-9]{1,2}\.[0-9]+(-(alpha|beta)\.[0-9]+)?$'
re_key='^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) [A-Za-z0-9+/]+=*( [A-Za-z0-9@._:+=,-]+)*$'

valid_name() { [[ $1 =~ $re_name ]]; }
valid_id() { [[ $1 =~ $re_id ]] && [ "$1" -le 999999999 ]; }
valid_word() { [[ $1 =~ $re_word ]]; }
valid_int_between() { [[ $1 =~ $re_uint ]] && [ "$1" -ge "$2" ] && [ "$1" -le "$3" ]; }
valid_ip4() { [[ $1 =~ $re_ip4 ]]; }
valid_cidr() {
  local a="${1%/*}" p="${1#*/}"
  [ "$a/$p" = "$1" ] && valid_ip4 "$a" && valid_int_between "$p" 8 30
}
valid_dns() {
  local list="$1" one
  [[ $list =~ ^[0-9.,]+$ ]] || return 1
  local IFS=,
  local n=0
  for one in $list; do valid_ip4 "$one" || return 1; n=$((n + 1)); done
  [ "$n" -ge 1 ] && [ "$n" -le 3 ]
}
valid_domain() { [[ $1 =~ $re_domain ]] && [ "${#1}" -le 253 ]; }
valid_tag() { [[ $1 =~ $re_tag ]]; }
valid_key() { [[ $1 =~ $re_key ]] && [ "${#1}" -le 2000 ]; }
valid_access() { case "$1" in tailscale|lan|public) return 0 ;; *) return 1 ;; esac; }
valid_ip_choice() { [ "$1" = dhcp ] || valid_cidr "$1"; }

# check VALIDATOR VALUE WHAT: stops with a sentence when the value is not plain.
check() { "$1" "$2" || die "Invalid $3."; }

# ---------------------------------------------------------------- helpers
have() { command -v "$1" >/dev/null 2>&1; }
sha512_of() { if have sha512sum; then sha512sum "$1" | cut -d' ' -f1; else shasum -a 512 "$1" | cut -d' ' -f1; fi; }
sha256_of() { if have sha256sum; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
fetch() { curl -fsSL --proto '=https' --tlsv1.2 "$@"; }

# A command of qm that changes something: printed in a dry run, run otherwise.
mut() {
  if [ "$dry_run" = 1 ]; then
    printf '  '; printf '%q ' "$@"; printf '\n'
  else
    "$@"
  fi
}

# JSON from qm with perl (JSON::PP is part of every PVE host). json_field NAME: the string value of a top-level key.
json_field() {
  perl -MJSON::PP -e '
    local $/; my $t = <STDIN>; my $d = eval { decode_json($t) } or exit 0;
    my $v = $d->{$ARGV[0]}; print defined $v ? $v : "";' "$1"
}

cleanup() {
  [ -z "$workdir" ] || rm -rf "$workdir"
}

on_error() {
  local rc=$?
  trap - ERR
  if [ "$phase" = created ]; then
    warn ""
    warn "A step failed after VM $vm_id_created was created (exit code $rc). The VM was left as it is."
    warn "To remove it, with its disks:"
    warn "  qm stop $vm_id_created; qm destroy $vm_id_created --purge 1 --destroy-unreferenced-disks 1"
  elif [ "$phase" = following ]; then
    warn ""
    warn "An error while following (exit code $rc). VM $vm_id_created keeps installing by itself. Follow it again with:"
    warn "  $0 --follow $vm_id_created"
  fi
  exit "$rc"
}

on_interrupt() {
  trap - INT TERM
  warn ""
  if [ "$phase" = created ]; then
    warn "Stopped while VM $vm_id_created was being created. It may be incomplete. To remove it, with its disks:"
    warn "  qm stop $vm_id_created; qm destroy $vm_id_created --purge 1 --destroy-unreferenced-disks 1"
  elif [ "$phase" = following ]; then
    warn "Stopped. The installation inside VM $vm_id_created goes on without this script. Follow it again with:"
    warn "  $0 --follow $vm_id_created"
  else
    warn "Stopped before anything was created."
  fi
  exit 130
}

# ---------------------------------------------------------------- questions
tty_open=
# The terminal is opened once (fd 8); prompts go to stderr so that a pipe on stdout does not hide them.
tty_ok() {
  [ -n "$tty_open" ] && return 0
  [ -r "$TTY" ] || return 1
  exec 8<"$TTY" || return 1
  tty_open=1
}

# ask VAR PROMPT DEFAULT VALIDATOR: keeps a value that was given as an option or when --yes is set.
ask() {
  local var="$1" prompt="$2" default="$3" validator="$4" current answer
  current="${!var}"
  if [ -n "$current" ]; then
    "$validator" "$current" || die "Invalid ${prompt%%:*}."
    return 0
  fi
  if [ "$yes" = 1 ]; then
    [ -n "$default" ] || die "${prompt%%:*} has no default: give it as an option."
    printf -v "$var" '%s' "$default"
    return 0
  fi
  tty_ok || die "No terminal to ask on. Give the values as options and use --yes."
  while :; do
    if [ -n "$default" ]; then printf '%s [%s]: ' "$prompt" "$default" >&2; else printf '%s: ' "$prompt" >&2; fi
    IFS= read -r answer <&8 || die "No answer."
    [ -n "$answer" ] || answer="$default"
    if [ -n "$answer" ] && "$validator" "$answer"; then printf -v "$var" '%s' "$answer"; return 0; fi
    printf 'That does not fit. Try again.\n' >&2
  done
}

confirm() {
  local answer
  [ "$yes" = 1 ] && return 0
  tty_ok || die "No terminal to ask on."
  printf '%s [y/N]: ' "$1" >&2
  IFS= read -r answer <&8 || return 1
  case "$answer" in y|Y|yes|Yes|j|J|ja|Ja) return 0 ;; *) return 1 ;; esac
}

# ---------------------------------------------------------------- host
preflight() {
  if [ "${MARIE_INSTALLER_ANY_HOST:-}" != 1 ]; then
    [ "$(id -u)" = 0 ] || die "Run as root on the Proxmox host."
    [ "$(uname -m)" = x86_64 ] || die "Only amd64 hosts are covered (found $(uname -m))."
  fi
  local tool
  for tool in qm pvesh pvesm pct perl curl tar; do
    have "$tool" || die "$tool not found. This script runs on a Proxmox VE host."
  done
}

guest_exists() {
  qm status "$1" >/dev/null 2>&1 || pct status "$1" >/dev/null 2>&1 || ! pvesh get /cluster/nextid --vmid "$1" >/dev/null 2>&1
}

is_ours() { local c; c="$(qm config "$1" 2>/dev/null || true)"; grep -q "$MARKER" <<<"$c"; }

storages() {
  pvesm status --content images 2>/dev/null | awk 'NR > 1 && $3 == "active" { print $1 }'
}

next_free_id() { pvesh get /cluster/nextid 2>/dev/null | tr -d '"[:space:]'; }

newest_release() {
  fetch "$RELEASES_URL" | perl -MJSON::PP -e '
    local $/; my $d = eval { decode_json(<STDIN>) } or exit 1;
    for my $r (@$d) { next if $r->{draft}; print $r->{tag_name}; exit 0 } exit 1;'
}

# ---------------------------------------------------------------- the plan
collect() {
  local list count
  ask o_name "Name of the VM (also its host name)" marie valid_name
  if [ -z "$o_id" ]; then
    local free; free="$(next_free_id)"
    [ -n "$free" ] || free=
    ask o_id "VM id" "$free" valid_id
  else
    check valid_id "$o_id" "VM id"
  fi
  if guest_exists "$o_id"; then die "The id $o_id is in use (a VM or container). Nothing was changed."; fi

  list="$(storages)"
  count="$(printf '%s' "$list" | grep -c . || true)"
  [ "$count" -ge 1 ] || die "No active storage with content 'images' found."
  if [ -n "$o_storage" ]; then
    check valid_word "$o_storage" "storage name"
    grep -Fxq "$o_storage" <<<"$list" || die "Storage $o_storage does not hold disk images or is not active. Available: $(printf '%s' "$list" | tr '\n' ' ')"
  elif [ "$count" = 1 ]; then
    o_storage="$list"
  else
    ask o_storage "Storage for the disk ($(printf '%s' "$list" | tr '\n' ' '))" "$(printf '%s\n' "$list" | head -n 1)" valid_word
    grep -Fxq "$o_storage" <<<"$list" || die "Storage $o_storage is not in the list."
  fi

  ask o_bridge "Network bridge" vmbr0 valid_word
  ask o_cores "CPU cores" 2 valid_cores
  ask o_memory "Memory in MB" 4096 valid_memory
  ask o_disk "Disk in GB" 32 valid_disk
  ask o_ip "IP address: dhcp or ADDRESS/PREFIX (for example 192.0.2.10/24)" dhcp valid_ip_choice
  if [ "$o_ip" != dhcp ]; then
    ask o_gateway "Gateway" "" valid_ip4
    ask o_dns "DNS server(s), comma separated" "$o_gateway" valid_dns
  else
    [ -z "$o_gateway" ] || check valid_ip4 "$o_gateway" "gateway"
    [ -z "$o_dns" ] || check valid_dns "$o_dns" "DNS server"
  fi
  read_ssh_key
  ask o_access "Access: tailscale, lan or public" tailscale valid_access
  if [ "$o_access" != tailscale ]; then
    ask o_domain "Domain name that points to the VM" "" valid_domain
  else
    [ -z "$o_domain" ] || check valid_domain "$o_domain" "domain"
    o_domain=
  fi
  [ -z "$o_source" ] || [ -z "$o_version" ] || die "Use --version or --source-archive, not both."
  [ -z "$o_version" ] || check valid_tag "$o_version" "version (expected a tag such as v2026.12.0-alpha.4)"
  if [ -n "$o_source" ]; then
    [ -f "$o_source" ] && [ -r "$o_source" ] || die "Source archive $o_source not found."
    case "$o_source" in /*) ;; *) o_source="$PWD/$o_source" ;; esac
  fi
}
valid_cores() { valid_int_between "$1" 1 64; }
valid_memory() { valid_int_between "$1" 2048 262144; }
valid_disk() { valid_int_between "$1" 16 4096; }

# --ssh-key FILE, or asked: a file name or a pasted public key; may stay empty.
read_ssh_key() {
  local src="$o_ssh_key" line
  if [ -z "$src" ] && [ "$yes" != 1 ]; then
    tty_ok || die "No terminal to ask on. Give the values as options and use --yes."
    printf 'Public SSH key for root: a file name, the key itself, or empty for none []: ' >&2
    IFS= read -r src <&8 || src=
  fi
  [ -n "$src" ] || return 0
  if valid_key "$src"; then ssh_pub="$src"; return 0; fi
  [ -f "$src" ] && [ -r "$src" ] || die "SSH key: $src is neither a public key nor a readable file."
  [ "$(wc -l <"$src" | tr -d ' ')" -le 1 ] || die "SSH key file: it must hold exactly one public key."
  line="$(head -n 1 "$src" | tr -d '\r')"
  valid_key "$line" || die "SSH key file: not a plain public key line (ssh-ed25519 ..., ssh-rsa ...)."
  ssh_pub="$line"
}

resolve_source() {
  # Sets release_name and archive (a file; in a dry run only the plan).
  if [ -n "$o_source" ]; then
    case "$(tar -tf "$o_source" 2>/dev/null | grep -c 'deploy/proxmox/bootstrap\.sh$' || true)" in
      0) die "The source archive holds no deploy/proxmox/bootstrap.sh." ;;
    esac
    release_name="local-$(sha256_of "$o_source" | cut -c1-12)"
    archive="$o_source"
    return 0
  fi
  if [ -z "$o_version" ]; then
    o_version="$(newest_release)" || die "The list of releases of makerwolf/marie could not be fetched or is empty. Give --version or --source-archive."
    valid_tag "$o_version" || die "The newest release has an unexpected name. Give --version."
  fi
  release_name="$o_version"
  archive=
}

print_plan() {
  say ""
  say "Plan"
  say "  VM          $o_id \"$o_name\" on storage $o_storage, bridge $o_bridge"
  say "  Size        $o_cores cores, $o_memory MB memory, $o_disk GB disk"
  if [ "$o_ip" = dhcp ]; then say "  Network     DHCP"; else say "  Network     $o_ip via $o_gateway, DNS $o_dns"; fi
  if [ -n "$ssh_pub" ]; then say "  Root login  SSH key (no password)"; else say "  Root login  none yet: set a password afterwards with: qm guest passwd $o_id root"; fi
  case "$o_access" in
    tailscale) say "  Access      Tailscale (you sign in with a link that appears here)" ;;
    lan) say "  Access      local network, https://$o_domain with Caddy's own certificate authority" ;;
    public) say "  Access      public, https://$o_domain with a public certificate" ;;
  esac
  say "  MARIE       $release_name"
  say "  Image       Debian 13 \"trixie\" generic cloud image, checked against SHA512SUMS"
  say ""
}

# ---------------------------------------------------------------- seed
yaml_user_data() {
  cat <<YAML
#cloud-config
hostname: $o_name
manage_etc_hosts: true
disable_root: false
package_update: true
packages:
  - qemu-guest-agent
YAML
  if [ -n "$ssh_pub" ]; then
    cat <<YAML
users:
  - name: root
    ssh_authorized_keys:
      - "$ssh_pub"
YAML
  fi
  cat <<'YAML'
runcmd:
  - [systemctl, start, qemu-guest-agent]
  - |
    set -eu
    install -d -m 700 /var/lib/marie-install /mnt/marie-seed
    trap 'rc=$?; [ "$rc" = 0 ] || printf "state=failed\nstep=starting\nmessage=The installer could not be started; see /var/log/cloud-init-output.log\n" > /var/lib/marie-install/status' EXIT
    printf 'state=running\nstep=starting\nmessage=Reading the installer from the seed disk\n' > /var/lib/marie-install/status
    mount -o ro LABEL=cidata /mnt/marie-seed
    cp /mnt/marie-seed/marie-source.tar.gz /mnt/marie-seed/answers.env /var/lib/marie-install/
    umount /mnt/marie-seed
    install -d -m 700 /var/lib/marie-install/boot
    tar -xf /var/lib/marie-install/marie-source.tar.gz -C /var/lib/marie-install/boot
    bootstrap="$(find /var/lib/marie-install/boot -path '*/deploy/proxmox/bootstrap.sh' | head -n 1)"
    test -n "$bootstrap"
    mv /var/lib/marie-install/marie-source.tar.gz /var/lib/marie-install/source.tar.gz
    ln -sfn "$bootstrap" /usr/local/sbin/marie-install
    systemd-run --unit=marie-install --no-block /usr/local/sbin/marie-install
YAML
}

yaml_network_config() {
  if [ "$o_ip" = dhcp ]; then
    cat <<YAML
version: 2
ethernets:
  nic0:
    match:
      name: "en*"
    dhcp4: true
YAML
  else
    local dns="${o_dns//,/, }"
    cat <<YAML
version: 2
ethernets:
  nic0:
    match:
      name: "en*"
    dhcp4: false
    addresses: [$o_ip]
    routes:
      - to: default
        via: $o_gateway
    nameservers:
      addresses: [$dns]
YAML
  fi
}

write_seed_files() {
  local dir="$1" instance
  instance="marie-$o_id-$(date +%s)"
  mkdir -p "$dir"
  yaml_user_data >"$dir/user-data"
  yaml_network_config >"$dir/network-config"
  printf 'instance-id: %s\nlocal-hostname: %s\n' "$instance" "$o_name" >"$dir/meta-data"
  {
    printf 'MARIE_NAME=%s\n' "$o_name"
    printf 'MARIE_ACCESS=%s\n' "$o_access"
    printf 'MARIE_DOMAIN=%s\n' "$o_domain"
    printf 'MARIE_RELEASE=%s\n' "$release_name"
  } >"$dir/answers.env"
}

build_iso() {
  local dir="$1" out="$2"
  if have genisoimage; then
    genisoimage -quiet -output "$out" -volid cidata -joliet -rock "$dir"
  elif have xorriso; then
    xorriso -as mkisofs -quiet -o "$out" -V cidata -J -r "$dir"
  else
    die "Neither genisoimage nor xorriso found (apt install genisoimage)."
  fi
}

# ---------------------------------------------------------------- following
# guest_cat ID FILE: the text of a file inside the guest, or nothing.
guest_cat() {
  qm guest exec "$1" -- cat "$2" 2>/dev/null | json_field out-data || true
}
guest_tail() {
  qm guest exec "$1" -- tail -n "$3" "$2" 2>/dev/null | json_field out-data || true
}
status_value() { printf '%s\n' "$2" | sed -n "s/^$1=//p" | tail -n 1; }

follow() {
  local id="$1" start=$SECONDS text state message last_msg='' shown_login='' shown_hint='' waiting_said=0 logtail
  while :; do
    if [ $((SECONDS - start)) -ge "$FOLLOW_TIMEOUT" ]; then
      warn "The 30 minutes of waiting are over. The installation inside VM $id goes on. Follow it again with:"
      warn "  $0 --follow $id"
      return 2
    fi
    if ! grep -q running <<<"$(qm status "$id" 2>/dev/null || true)"; then
      [ "$waiting_said" = vm ] || { say "Waiting: VM $id is not running (starting or restarting)."; waiting_said=vm; }
      sleep "$POLL_SECONDS"; continue
    fi
    if ! qm agent "$id" ping >/dev/null 2>&1; then
      [ "$waiting_said" = agent ] || { say "Waiting for the VM to start and install its guest agent ..."; waiting_said=agent; }
      sleep "$POLL_SECONDS"; continue
    fi
    text="$(guest_cat "$id" /var/lib/marie-install/status)"
    state="$(status_value state "$text")"; message="$(status_value message "$text")"
    if [ -z "$state" ]; then
      [ "$waiting_said" = status ] || { say "Waiting for the installer to start ..."; waiting_said=status; }
      sleep "$POLL_SECONDS"; continue
    fi
    if [ -n "$message" ] && [ "$message" != "$last_msg" ]; then say "[$(( (SECONDS - start) / 60 )) min] $message"; last_msg="$message"; fi
    local login hint
    login="$(status_value tailscale_login "$text")"; hint="$(status_value https_hint "$text")"
    if [ -n "$login" ] && [ "$login" != "$shown_login" ]; then
      say ""; say "  Sign in to Tailscale: open this link in a browser"; say "  $login"; say ""
      shown_login="$login"
    fi
    if [ -n "$hint" ] && [ "$hint" != "$shown_hint" ]; then
      say ""; say "  $hint"
      say "  (login.tailscale.com/admin/dns: MagicDNS, then HTTPS Certificates). The installation waits and goes on by itself."; say ""
      shown_hint="$hint"
    fi
    case "$state" in
      done) return 0 ;;
      failed)
        warn ""
        warn "The installation failed. Last lines of the log inside the VM:"
        logtail="$(guest_tail "$id" /var/log/marie-install.log 30)"
        [ -n "$logtail" ] || logtail="$(guest_tail "$id" /var/log/cloud-init-output.log 30)"
        printf '%s\n' "$logtail" >&2
        warn ""
        warn "After fixing the cause, run 'marie-install' inside the VM again (qm terminal $id, or ssh), then: $0 --follow $id"
        warn "To remove the VM: qm stop $id; qm destroy $id --purge 1 --destroy-unreferenced-disks 1"
        return 1 ;;
    esac
    sleep "$POLL_SECONDS"
  done
}

finish() {
  local id="$1" text address link ip config
  text="$(guest_cat "$id" /var/lib/marie-install/status)"
  address="$(status_value address "$text")"
  # The seed disk has done its work. Only a disk this script marked as the seed is removed.
  config="$(qm config "$id" 2>/dev/null || true)"
  if grep -q 'seed-scsi1' <<<"$config" && grep -q '^scsi1:' <<<"$config"; then
    if qm disk unlink "$id" --idlist scsi1 --force 1 >/dev/null 2>&1; then
      qm set "$id" --description "$MARKER" >/dev/null 2>&1 || true
      say "The install seed disk was detached and removed."
    else
      warn "The seed disk (scsi1) could not be removed. It holds no secret. Remove it with: qm disk unlink $id --idlist scsi1 --force 1"
    fi
  fi
  link="$(qm guest exec "$id" -- /opt/marie/current/deploy/marie setup-link 2>/dev/null | json_field out-data | tr -d '\r\n' || true)"
  ip="$(qm guest exec "$id" -- hostname -I 2>/dev/null | json_field out-data | tr -d '\r\n' || true)"
  say ""
  say "MARIE is running in VM $id."
  [ -z "$address" ] || say "  Address:     $address"
  [ -z "$ip" ] || say "  VM address:  $ip"
  if [ -n "$link" ]; then
    say "  Setup link:  $link"
    say "               (opens the first-run setup; it carries a one-time token, keep it to yourself)"
  else
    say "  Setup link:  not available (is there a person already?). In the VM: /opt/marie/current/deploy/marie setup-link"
  fi
  say ""
  say "Three things remain:"
  say "  1. Create the first person with the setup link, or restore a backup from another installation"
  say "     (docs/DEPLOYMENT.md, \"Moving to another machine\")."
  say "  2. Create the backup key under Settings, \"Sicherung\" and keep the recovery sheet it shows apart from the"
  say "     archives. Without the key the nightly backup fails."
  say "  3. The nightly backups lie on the VM's own disk. Add VM $id to a Proxmox backup job on another storage."
  say ""
  say "Update later, inside the VM:  /opt/marie/current/deploy/proxmox/update.sh   (--check says what is newest)"
  if [ -n "$o_follow" ]; then
    say "If you gave no SSH key, set a root password through the guest agent:  qm guest passwd $id root"
  elif [ -z "$ssh_pub" ]; then
    say "There is no root login yet. Set a password through the guest agent:  qm guest passwd $id root"
  fi
}

# ---------------------------------------------------------------- main
parse_args() {
  while [ $# -gt 0 ]; do
    case "$1" in
      --name|--id|--storage|--bridge|--cores|--memory|--disk|--ip|--gateway|--dns|--ssh-key|--access|--domain|--version|--source-archive|--follow)
        [ $# -ge 2 ] || die "$1 needs a value."
        case "$1" in
          --name) o_name="$2" ;; --id) o_id="$2" ;; --storage) o_storage="$2" ;; --bridge) o_bridge="$2" ;;
          --cores) o_cores="$2" ;; --memory) o_memory="$2" ;; --disk) o_disk="$2" ;; --ip) o_ip="$2" ;;
          --gateway) o_gateway="$2" ;; --dns) o_dns="$2" ;; --ssh-key) o_ssh_key="$2" ;; --access) o_access="$2" ;;
          --domain) o_domain="$2" ;; --version) o_version="$2" ;; --source-archive) o_source="$2" ;; --follow) o_follow="$2" ;;
        esac
        shift 2 ;;
      --yes|-y) yes=1; shift ;;
      --dry-run) dry_run=1; shift ;;
      -h|--help) usage; exit 0 ;;
      *) die "Unknown option: $1 (see --help)." ;;
    esac
  done
}

main() {
  parse_args "$@"
  trap cleanup EXIT
  trap on_interrupt INT TERM
  preflight

  if [ -n "$o_follow" ]; then
    check valid_id "$o_follow" "VM id"
    qm status "$o_follow" >/dev/null 2>&1 || die "VM $o_follow does not exist."
    is_ours "$o_follow" || die "VM $o_follow was not created by this script. Nothing was changed."
    phase=following; vm_id_created="$o_follow"
    trap on_error ERR
    follow "$o_follow" || exit $?
    finish "$o_follow"
    exit 0
  fi

  collect
  resolve_source
  print_plan

  if [ "$dry_run" = 1 ]; then
    say "Dry run: nothing is downloaded or changed. These are the commands that would run:"
    say "  (download the image and SHA512SUMS from cloud.debian.org, check the checksum;"
    if [ -n "$archive" ]; then say "   use the source archive $archive;"; else say "   download $DOWNLOAD_BASE/$release_name.tar.gz;"; fi
    say "   build the cloud-init disk with label cidata from user-data, meta-data, network-config, the archive and answers.env)"
    local img=/path/to/debian-13-generic-amd64.qcow2 seed=/path/to/seed.iso
    qm_create_commands "$img" "$seed"
    say ""
    say "--- user-data (what the VM is told)"; yaml_user_data
    say "--- network-config"; yaml_network_config
    return 0
  fi

  confirm "Create the VM and install MARIE?" || die "Cancelled. Nothing was changed."

  workdir="$(mktemp -d /var/tmp/marie-vm.XXXXXX)"
  prepare_files
  create_and_start
  say "VM $o_id started. Following the installation (up to 30 minutes; Ctrl-C leaves it running)."
  phase=following
  follow "$o_id" || { rc=$?; [ "$rc" = 2 ] && exit 0; exit "$rc"; }
  finish "$o_id"
  phase="done"
}

prepare_files() {
  say "Downloading the Debian image (about 400 MB) ..."
  fetch -o "$workdir/debian.qcow2" "$IMAGE_URL" || die "The image could not be downloaded."
  fetch -o "$workdir/SHA512SUMS" "$IMAGE_SUMS_URL" || die "SHA512SUMS could not be downloaded."
  local expected actual file="${IMAGE_URL##*/}"
  expected="$(awk -v f="$file" '$2 == f || $2 == "*" f { print $1 }' "$workdir/SHA512SUMS" | head -n 1)"
  [ -n "$expected" ] || die "SHA512SUMS has no entry for $file."
  actual="$(sha512_of "$workdir/debian.qcow2")"
  [ "$expected" = "$actual" ] || die "The checksum of the image does not match SHA512SUMS. Nothing was created."
  say "The checksum of the image matches."

  if [ -z "$archive" ]; then
    say "Downloading MARIE $release_name ..."
    fetch -o "$workdir/source.tar.gz" "$DOWNLOAD_BASE/$release_name.tar.gz" || die "The download of $release_name failed. Does the release exist?"
    archive="$workdir/source.tar.gz"
    grep -q 'deploy/proxmox/bootstrap\.sh$' <<<"$(tar -tf "$archive" 2>/dev/null || true)" \
      || die "Release $release_name has no deploy/proxmox/bootstrap.sh: it is older than the installer. Use a newer release (--version) or --source-archive."
  fi
  mkdir -p "$workdir/seed"
  write_seed_files "$workdir/seed"
  cp "$archive" "$workdir/seed/marie-source.tar.gz"
  build_iso "$workdir/seed" "$workdir/seed.iso"
  img_path="$workdir/debian.qcow2"; seed_path="$workdir/seed.iso"
}

qm_create_commands() {
  local img="$1" seed="$2"
  mut qm create "$o_id" --name "$o_name" --ostype l26 --machine q35 --cpu host --cores "$o_cores" --memory "$o_memory" \
    --agent 1 --onboot 1 --scsihw virtio-scsi-single --net0 "virtio,bridge=$o_bridge" --serial0 socket \
    --tags marie --description "$MARKER seed-scsi1" \
    --scsi0 "$o_storage:0,import-from=$img,discard=on,iothread=1" \
    --scsi1 "$o_storage:0,import-from=$seed,format=raw" --boot order=scsi0
  mut qm resize "$o_id" scsi0 "${o_disk}G"
  mut qm start "$o_id"
}

create_and_start() {
  vm_id_created="$o_id"
  phase=created
  trap on_error ERR
  say "Creating VM $o_id ..."
  qm_create_commands "$img_path" "$seed_path"
}

main "$@"
