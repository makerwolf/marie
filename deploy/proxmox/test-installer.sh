#!/usr/bin/env bash
# Tests of create-vm.sh, bootstrap.sh, update.sh, update-agent.sh, install-units.sh and release-lib.sh without network, Proxmox or root: the tools
# they call (qm, pvesh, curl, genisoimage, tailscale ...) are stubs in a PATH directory that record their calls.
# Runs on Linux and macOS (bash 3.2). Usage: deploy/proxmox/test-installer.sh
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
export COPYFILE_DISABLE=1
BIN="$T/bin"; mkdir -p "$BIN"
fails=0 total=0

ok() { total=$((total + 1)); printf '  ok   %s\n' "$1"; }
bad() { total=$((total + 1)); fails=$((fails + 1)); printf '  FAIL %s\n' "$1"; [ -z "${2:-}" ] || printf '%s\n' "$2" | sed 's/^/       | /' | head -n 25; }
group() { printf '%s\n' "$1"; }
# expect_true DESCRIPTION CMD...: CMD succeeds
expect() { local d="$1"; shift; if "$@" >/dev/null 2>&1; then ok "$d"; else bad "$d"; fi; }
has() { grep -Eq -- "$1" "$2"; }
hasnt() { ! grep -Eq -- "$1" "$2"; }
assert_has() { if has "$2" "$3"; then ok "$1"; else bad "$1" "$(cat "$3")"; fi; }
assert_not() { if hasnt "$2" "$3"; then ok "$1"; else bad "$1" "$(grep -E -- "$2" "$3")"; fi; }

# ------------------------------------------------------------------ stubs
cat >"$BIN/qm" <<'EOF'
#!/usr/bin/env bash
echo "qm $*" >> "$STUB_LOG"
S="$STUB_STATE"
case "$1" in
  status) [ -e "$S/vm-$2" ] || exit 2; echo "status: ${STUB_VMSTATUS:-running}" ;;
  create)
    id="$2"
    touch "$S/vm-$id"
    case "$*" in *marie-installer*) printf 'name: x\ndescription: marie-installer%%20seed-scsi1\nscsi0: local-lvm:vm-%s-disk-0,size=3G\nscsi1: local-lvm:vm-%s-disk-1,size=1M\n' "$id" "$id" > "$S/config-$id" ;; esac
    [ -z "${STUB_FAIL_CREATE:-}" ] || exit 1 ;;
  resize) [ -z "${STUB_FAIL_RESIZE:-}" ] || { echo "resize failed" >&2; exit 1; } ;;
  start|set) ;;
  config) [ -e "$S/config-$2" ] || { [ -e "$S/vm-$2" ] && echo "name: foreign"; exit 0; }; cat "$S/config-$2" ;;
  disk) [ -z "${STUB_FAIL_UNLINK:-}" ] || exit 1 ;;
  agent) [ -z "${STUB_NO_AGENT:-}" ] || exit 255 ;;
  guest)
    # qm guest exec ID -- CMD ARGS
    shift 2; id="$1"; shift 2   # now: CMD ARGS
    cmd="$1"; out=
    case "$cmd" in
      cat)
        n=$(cat "$S/reads" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$S/reads"
        f="$S/status.$n"; [ -e "$f" ] || f="$(ls "$S"/status.* | sort | tail -n 1)"
        out="$(cat "$f")" ;;
      tail) out="$(cat "$S/guestlog" 2>/dev/null)" ;;
      hostname) out="192.0.2.77 " ;;
      */marie) out="https://marie.example.ts.net/setup#token=TESTTOKEN" ;;
    esac
    printf '%s' "$out" | perl -MJSON::PP -e 'local $/; print encode_json({exited=>1, exitcode=>0, "out-data"=>scalar <STDIN>}), "\n"' ;;
esac
exit 0
EOF
cat >"$BIN/pvesh" <<'EOF'
#!/usr/bin/env bash
echo "pvesh $*" >> "$STUB_LOG"
if [ "${3:-}" = --vmid ]; then
  [ -e "$STUB_STATE/vm-$4" ] || [ -e "$STUB_STATE/ct-$4" ] || [ -e "$STUB_STATE/other-$4" ] && { echo "VM $4 already exists" >&2; exit 2; }
  echo "$4"
else
  echo "\"${STUB_NEXTID:-120}\""
fi
EOF
cat >"$BIN/pvesm" <<'EOF'
#!/usr/bin/env bash
echo "pvesm $*" >> "$STUB_LOG"
echo "Name Type Status Total Used Available %"
printf '%s\n' "${STUB_STORAGES:-local-lvm lvmthin active 1 1 1 1%}"
EOF
cat >"$BIN/pct" <<'EOF'
#!/usr/bin/env bash
echo "pct $*" >> "$STUB_LOG"
[ "$1" = status ] && [ -e "$STUB_STATE/ct-$2" ] && exit 0
exit 2
EOF
cat >"$BIN/curl" <<'EOF'
#!/usr/bin/env bash
echo "curl $*" >> "$STUB_LOG"
out=; url=
while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift 2 ;; -*) shift ;; *) url="$1"; shift ;; esac; done
src=
case "$url" in
  *api.github.com*releases*) src="$STUB_FIX/releases.json" ;;
  *SHA512SUMS) src="$STUB_FIX/SHA512SUMS" ;;
  *.qcow2) src="$STUB_FIX/image.qcow2"; [ -z "${STUB_BAD_IMAGE:-}" ] || src="$STUB_FIX/image-bad.qcow2" ;;
  *.tar.gz)
    [ -z "${STUB_NO_TARBALL:-}" ] || exit 22
    src="$STUB_FIX/source.tar.gz"; [ -z "${STUB_OLD_TARBALL:-}" ] || src="$STUB_FIX/old.tar.gz"
    [ -z "${STUB_GARBAGE_TARBALL:-}" ] || src="$STUB_FIX/garbage" ;;
  *) exit 22 ;;
esac
if [ -n "$out" ]; then cp "$src" "$out"; else cat "$src"; fi
EOF
cat >"$BIN/genisoimage" <<'EOF'
#!/usr/bin/env bash
echo "genisoimage $*" >> "$STUB_LOG"
out=; while [ $# -gt 1 ]; do case "$1" in -output) out="$2" ;; esac; shift; done
dir="$1"; rm -rf "$STUB_STATE/seed"; cp -R "$dir" "$STUB_STATE/seed"; echo ISO > "$out"
EOF
chmod +x "$BIN"/*

# ------------------------------------------------------------------ fixtures
FIX="$T/fix"; mkdir -p "$FIX"
export STUB_FIX="$FIX"
printf 'fake image bytes\n' > "$FIX/image.qcow2"
printf 'tampered\n' > "$FIX/image-bad.qcow2"
sha512_of() { if command -v sha512sum >/dev/null 2>&1; then sha512sum "$1" | cut -d' ' -f1; else shasum -a 512 "$1" | cut -d' ' -f1; fi; }
printf '%s  debian-13-generic-amd64.qcow2\n%s  debian-13-genericcloud-amd64.qcow2\n' "$(sha512_of "$FIX/image.qcow2")" "deadbeef" > "$FIX/SHA512SUMS"
cat > "$FIX/releases.json" <<'EOF'
[{"tag_name":"v2026.12.0-alpha.99","draft":true},{"tag_name":"v2026.12.0-alpha.9","draft":false,"prerelease":true},{"tag_name":"v2026.12.0-alpha.4","draft":false}]
EOF
printf 'not an archive\n' > "$FIX/garbage"

# A source tree like a GitHub tarball: one top directory. The real installer files go in; the rest are stubs.
make_tree() { # DIR VERSIONLABEL
  local d="$1/makerwolf-marie-abc123"; mkdir -p "$d/deploy/proxmox"
  : > "$d/deploy/compose.yaml"
  cp "$here/bootstrap.sh" "$here/release-lib.sh" "$here/update.sh" "$d/deploy/proxmox/"
  cat > "$d/deploy/proxmox/install-units.sh" <<'EOF2'
#!/usr/bin/env bash
echo "install-units.sh ($(basename "$(dirname "$(dirname "$(cd "$(dirname "$0")" && pwd -P)")")"))" >> "$STUB_LOG"
EOF2
  cat > "$d/deploy/proxmox/install.sh" <<'EOF'
#!/usr/bin/env bash
echo "install.sh" >> "$STUB_LOG"
[ -z "${STUB_FAIL_INSTALL:-}" ] || { echo "docker failed" >&2; exit 1; }
EOF
  cat > "$d/deploy/setup.sh" <<'EOF'
#!/usr/bin/env bash
cd "$(dirname "$0")"
echo "setup.sh $*" >> "$STUB_LOG"
[ ! -e .env ] || exit 1
echo "MARIE_SECRET_KEY=zzz" > .env
EOF
  cat > "$d/deploy/marie" <<'EOF'
#!/usr/bin/env bash
echo "marie $* ($(basename "$(dirname "$(cd "$(dirname "$0")" && pwd -P)")"))" >> "$STUB_LOG"
case "$1" in
  update)
    # What the real one does for the update service: names its parts in the step file; the state file is copied while a part runs.
    if [ -n "${MARIE_UPDATE_STEP_FILE:-}" ]; then
      printf '%s\n' "${STUB_FAIL_STEP:-building}" > "$MARIE_UPDATE_STEP_FILE"
      if [ -n "${STUB_UPDATE_DIR:-}" ]; then sleep 1; cp "$STUB_UPDATE_DIR/state.json" "$STUB_STATE/seen-building.json"; fi
    fi
    [ -z "${STUB_FAIL_UPDATE:-}" ] || exit 1 ;;
  up) echo "MARIE: https://x"; echo "First setup: open https://x/setup#token=SECRETTOKEN123" ;;
esac
EOF
  chmod +x "$d/deploy/proxmox/"*.sh "$d/deploy/setup.sh" "$d/deploy/marie"
}
mkdir -p "$T/tree"; make_tree "$T/tree"
tar -czf "$FIX/source.tar.gz" -C "$T/tree" makerwolf-marie-abc123
# git archive style: no top directory
tar -czf "$FIX/source-flat.tar" -C "$T/tree/makerwolf-marie-abc123" .
mkdir -p "$T/old/makerwolf-marie-old"; echo old > "$T/old/makerwolf-marie-old/README"
tar -czf "$FIX/old.tar.gz" -C "$T/old" makerwolf-marie-old

# ------------------------------------------------------------------ case helpers
case_no=0
new_case() {
  case_no=$((case_no + 1))
  export STUB_STATE="$T/state$case_no" STUB_LOG="$T/state$case_no/log"
  mkdir -p "$STUB_STATE"; : > "$STUB_LOG"
  unset STUB_BAD_IMAGE STUB_NO_TARBALL STUB_OLD_TARBALL STUB_GARBAGE_TARBALL STUB_FAIL_CREATE STUB_FAIL_RESIZE \
    STUB_FAIL_UNLINK STUB_NO_AGENT STUB_VMSTATUS STUB_STORAGES STUB_NEXTID STUB_FAIL_INSTALL STUB_FAIL_UPDATE STUB_FAIL_STEP STUB_UPDATE_DIR
  printf 'state=running\nstep=unpack\nmessage=Unpacking\n' > "$STUB_STATE/status.1"
  printf 'state=running\nstep=tailscale-login\nmessage=Waiting for you to sign in\ntailscale_login=https://login.example/a/xyz\n' > "$STUB_STATE/status.2"
  printf 'state=running\nstep=tailscale-https\nmessage=Waiting for certificates\nhttps_hint=Switch on HTTPS Certificates in the console\n' > "$STUB_STATE/status.3"
  printf 'state=done\nstep=done\nmessage=MARIE is installed.\naddress=https://marie.example.ts.net\n' > "$STUB_STATE/status.4"
  OUT="$STUB_STATE/out"
}
cvm() { # ARGS: runs create-vm.sh with stubs; sets RC, output in $OUT
  PATH="$BIN:$PATH" MARIE_INSTALLER_ANY_HOST=1 MARIE_POLL_SECONDS=0 MARIE_INSTALLER_TTY=/nonexistent "$here/create-vm.sh" "$@" >"$OUT" 2>&1 </dev/null
  RC=$?
}
created() { has '^qm create ' "$STUB_LOG"; }

# ------------------------------------------------------------------ create-vm.sh
group "create-vm.sh: defaults and a complete run"
new_case
cvm --yes --access tailscale
[ "$RC" = 0 ] && ok "a run with defaults succeeds" || bad "a run with defaults succeeds (rc $RC)" "$(cat "$OUT")"
assert_has "newest non-draft release is taken" 'MARIE +v2026\.12\.0-alpha\.9' "$OUT"
assert_has "id from nextid" '^qm create 120 --name marie ' "$STUB_LOG"
assert_has "2 cores, 4096 MB, agent, onboot, scsihw" '--cores 2 --memory 4096.*--agent 1 --onboot 1 --scsihw virtio-scsi-single' "$STUB_LOG"
assert_has "disk by import-from with discard" '--scsi0 local-lvm:0,import-from=/.*debian\.qcow2,discard=on' "$STUB_LOG"
assert_has "seed by import-from, raw" '--scsi1 local-lvm:0,import-from=/.*seed\.iso,format=raw' "$STUB_LOG"
assert_has "serial console" '--serial0 socket' "$STUB_LOG"
assert_has "resize to 32G" '^qm resize 120 scsi0 32G' "$STUB_LOG"
assert_has "started" '^qm start 120' "$STUB_LOG"
assert_has "seed has label cidata" 'genisoimage .*-volid cidata' "$STUB_LOG"
assert_has "seed holds the answers" 'MARIE_RELEASE=v2026\.12\.0-alpha\.9' "$STUB_STATE/seed/answers.env"
assert_has "seed holds the archive" '.' "$STUB_STATE/seed/marie-source.tar.gz"
assert_not "no password and no ssh_pwauth in user-data" 'passwd|ssh_pwauth|chpasswd' "$STUB_STATE/seed/user-data"
assert_has "user-data starts with #cloud-config" '^#cloud-config' "$STUB_STATE/seed/user-data"
assert_has "network is DHCP" 'dhcp4: true' "$STUB_STATE/seed/network-config"
assert_has "login link shown" 'https://login\.example/a/xyz' "$OUT"
assert_has "https hint shown" 'Switch on HTTPS Certificates' "$OUT"
assert_has "seed disk removed at the end" '^qm disk unlink 120 --idlist scsi1 --force 1' "$STUB_LOG"
assert_has "setup link printed" 'setup#token=TESTTOKEN' "$OUT"
assert_has "three things remain" 'Three things remain' "$OUT"
assert_has "no key: password hint" 'qm guest passwd 120 root' "$OUT"
assert_has "update hint" 'proxmox/update\.sh' "$OUT"
assert_not "no destroy ever" '^qm destroy' "$STUB_LOG"
assert_not "no secret on the seed" 'SECRET|password' "$STUB_STATE/seed/answers.env"

group "create-vm.sh: ssh key, static network, lan"
new_case
printf 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIabc user@example\n' > "$STUB_STATE/key.pub"
cvm --yes --access lan --domain marie.example.lan --ip 192.0.2.10/24 --gateway 192.0.2.1 --ssh-key "$STUB_STATE/key.pub" --name marie2 --id 130 --cores 4 --memory 8192 --disk 64 --bridge vmbr1
[ "$RC" = 0 ] && ok "succeeds" || bad "succeeds (rc $RC)" "$(cat "$OUT")"
assert_has "ssh key in user-data" 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIabc user@example' "$STUB_STATE/seed/user-data"
assert_has "root user" 'name: root' "$STUB_STATE/seed/user-data"
assert_has "static address" 'addresses: \[192\.0\.2\.10/24\]' "$STUB_STATE/seed/network-config"
assert_has "default route" 'via: 192\.0\.2\.1' "$STUB_STATE/seed/network-config"
assert_has "dns defaults to the gateway" 'addresses: \[192\.0\.2\.1\]' "$STUB_STATE/seed/network-config"
assert_has "answers: lan and domain" 'MARIE_ACCESS=lan' "$STUB_STATE/seed/answers.env"
assert_has "answers: domain" 'MARIE_DOMAIN=marie\.example\.lan' "$STUB_STATE/seed/answers.env"
assert_has "options reach qm" '^qm create 130 --name marie2 .*--cores 4 --memory 8192 .*bridge=vmbr1' "$STUB_LOG"
assert_has "resize 64G" '^qm resize 130 scsi0 64G' "$STUB_LOG"
assert_not "key given: no password hint" 'qm guest passwd' "$OUT"
# MARIE_TEST_KEEP_SEED=dir keeps this seed (static address, key) for a check with `cloud-init schema`.
[ -z "${MARIE_TEST_KEEP_SEED:-}" ] || { mkdir -p "$MARIE_TEST_KEEP_SEED"; cp -R "$STUB_STATE/seed/." "$MARIE_TEST_KEEP_SEED/"; }

group "create-vm.sh: --dry-run"
new_case
cvm --dry-run --yes --access tailscale
[ "$RC" = 0 ] && ok "dry run succeeds" || bad "dry run succeeds (rc $RC)" "$(cat "$OUT")"
assert_not "dry run creates nothing" '^qm (create|resize|start|set|disk)' "$STUB_LOG"
assert_not "dry run downloads no image" 'qcow2|SHA512SUMS|tar\.gz' "$STUB_LOG"
assert_not "dry run builds no iso" 'genisoimage' "$STUB_LOG"
assert_has "dry run prints the qm create command" 'qm create 120 --name marie' "$OUT"
assert_has "dry run prints user-data" '#cloud-config' "$OUT"

group "create-vm.sh: refusals"
new_case; touch "$STUB_STATE/vm-120"
cvm --yes --access tailscale --id 120
[ "$RC" != 0 ] && ok "an existing VM id is refused" || bad "an existing VM id is refused"
assert_has "says the id is in use" 'in use' "$OUT"
assert_not "nothing created, nothing changed" '^qm (create|destroy|stop|set)' "$STUB_LOG"
new_case; touch "$STUB_STATE/ct-121"
cvm --yes --access tailscale --id 121
[ "$RC" != 0 ] && ! created && ok "an existing container id is refused" || bad "an existing container id is refused"
new_case; touch "$STUB_STATE/other-122"
cvm --yes --access tailscale --id 122
[ "$RC" != 0 ] && ! created && ok "an id of another node is refused" || bad "an id of another node is refused"

bad_value() { # DESCRIPTION ARGS...
  local d="$1"; shift
  new_case; cvm --yes --access tailscale "$@"
  if [ "$RC" != 0 ] && ! created; then ok "refused: $d"; else bad "refused: $d (rc $RC)" "$(cat "$OUT")"; fi
}
bad_value "newline in name" --name "$(printf 'a\nb')"
bad_value "quote in name" --name 'a"b'
bad_value "command substitution in name" --name '$(id)'
bad_value "upper case and dot in name" --name 'My.Vm'
bad_value "bad id" --id 12
bad_value "bad bridge" --bridge 'vmbr0;x'
bad_value "zero cores" --cores 0
bad_value "memory too small" --memory 100
bad_value "disk not a number" --disk abc
bad_value "disk with newline" --disk "$(printf '32\n1')"
bad_value "address with bad octet" --ip 10.0.0.300/24 --gateway 10.0.0.1
bad_value "prefix too large" --ip 10.0.0.5/33 --gateway 10.0.0.1
bad_value "address without prefix" --ip 10.0.0.5 --gateway 10.0.0.1
bad_value "command substitution as address" --ip '$(id)/24' --gateway 10.0.0.1
bad_value "static address without gateway" --ip 10.0.0.5/24
bad_value "bad dns" --ip 10.0.0.5/24 --gateway 10.0.0.1 --dns '1.1.1.1;x'
bad_value "bad version" --version 'v1;rm'
bad_value "version without v" --version 2026.12.0
bad_value "unknown access" --access everywhere
bad_value "unknown option" --frobnicate
bad_value "unknown storage" --storage nowhere
bad_value "lan without domain" --access lan
bad_value "domain with substitution" --access lan --domain '$(id).lan'
bad_value "domain with quote" --access lan --domain 'a"b.lan'
printf 'ssh-ed25519 AAAA key\nssh-rsa BBBB two\n' > "$T/two.pub"
bad_value "two keys in a file" --ssh-key "$T/two.pub"
bad_value "key with an injected line" --ssh-key 'ssh-ed25519 AAAA" ]; evil: [ "'
printf 'not a key\n' > "$T/notkey.pub"
bad_value "a file that is no key" --ssh-key "$T/notkey.pub"
bad_value "version and archive together" --version v2026.12.0-alpha.4 --source-archive "$FIX/source-flat.tar"

group "create-vm.sh: image and release problems stop before qm create"
new_case; export STUB_BAD_IMAGE=1
cvm --yes --access tailscale
[ "$RC" != 0 ] && ! created && ok "checksum mismatch stops before qm create" || bad "checksum mismatch stops before qm create" "$(cat "$OUT")"
assert_has "names the checksum" 'checksum' "$OUT"
new_case; export STUB_OLD_TARBALL=1
cvm --yes --access tailscale --version v2026.12.0-alpha.4
[ "$RC" != 0 ] && ! created && ok "a release without the installer is refused" || bad "a release without the installer is refused"
assert_has "advises --source-archive" 'source-archive' "$OUT"
new_case; export STUB_NO_TARBALL=1
cvm --yes --access tailscale --version v2026.12.0-alpha.4
[ "$RC" != 0 ] && ! created && ok "a missing release is refused" || bad "a missing release is refused"

group "create-vm.sh: several storages"
new_case; STUB_STORAGES="$(printf 'local-lvm lvmthin active 1 1 1 1%%\nfast zfspool active 1 1 1 1%%\nbroken dir inactive 1 1 1 1%%')"; export STUB_STORAGES
cvm --yes --access tailscale --storage fast
assert_has "the chosen storage is used" '--scsi0 fast:0,import-from' "$STUB_LOG"
new_case; STUB_STORAGES="$(printf 'local-lvm lvmthin active 1 1 1 1%%\nfast zfspool active 1 1 1 1%%\nbroken dir inactive 1 1 1 1%%')"; export STUB_STORAGES
cvm --yes --access tailscale --storage broken
[ "$RC" != 0 ] && ! created && ok "an inactive storage is refused" || bad "an inactive storage is refused"

group "create-vm.sh: a failure after qm create leaves the VM"
new_case; export STUB_FAIL_RESIZE=1
cvm --yes --access tailscale
[ "$RC" != 0 ] && ok "a failed resize fails the run" || bad "a failed resize fails the run"
created && ok "the VM was created" || bad "the VM was created"
assert_has "names the id and the removal command" 'qm destroy 120 --purge 1' "$OUT"
assert_not "does not destroy by itself" '^qm (destroy|stop)' "$STUB_LOG"
[ -e "$STUB_STATE/vm-120" ] && ok "the VM is still there" || bad "the VM is still there"

group "create-vm.sh: a failed installation and --follow"
new_case
printf 'state=failed\nstep=docker\nmessage=Failed at step docker\n' > "$STUB_STATE/status.1"
for i in 2 3 4; do cp "$STUB_STATE/status.1" "$STUB_STATE/status.$i"; done
printf 'line one\ndocker failed badly\n' > "$STUB_STATE/guestlog"
cvm --yes --access tailscale
[ "$RC" != 0 ] && ok "a failed installation fails the run" || bad "a failed installation fails the run"
assert_has "shows the end of the log" 'docker failed badly' "$OUT"
assert_has "names the follow command" '\-\-follow 120' "$OUT"
assert_not "the seed disk is kept for a retry" '^qm disk unlink' "$STUB_LOG"
assert_not "nothing destroyed" '^qm (destroy|stop)' "$STUB_LOG"

new_case
printf 'name: x\ndescription: marie-installer%%20seed-scsi1\nscsi1: local-lvm:vm-120-disk-1,size=1M\n' > "$STUB_STATE/config-120"; touch "$STUB_STATE/vm-120"
cvm --follow 120
[ "$RC" = 0 ] && ok "--follow of our VM runs to the end" || bad "--follow of our VM runs to the end (rc $RC)" "$(cat "$OUT")"
assert_has "follow prints the setup link" 'setup#token=TESTTOKEN' "$OUT"
assert_has "follow removes the seed" '^qm disk unlink 120' "$STUB_LOG"
assert_not "follow creates nothing" '^qm create' "$STUB_LOG"
new_case; touch "$STUB_STATE/vm-200"
cvm --follow 200
[ "$RC" != 0 ] && ok "--follow of a foreign VM is refused" || bad "--follow of a foreign VM is refused"
assert_not "foreign VM untouched" '^qm (set|disk|destroy|stop|start)' "$STUB_LOG"
new_case
cvm --follow 201
[ "$RC" != 0 ] && ok "--follow of a missing VM is refused" || bad "--follow of a missing VM is refused"

new_case; export STUB_NO_AGENT=1
PATH="$BIN:$PATH" MARIE_INSTALLER_ANY_HOST=1 MARIE_POLL_SECONDS=0 MARIE_FOLLOW_TIMEOUT=0 "$here/create-vm.sh" --yes --access tailscale >"$OUT" 2>&1 </dev/null
RC=$?
[ "$RC" = 0 ] && ok "a timeout is not an error: the VM goes on" || bad "a timeout is not an error (rc $RC)"
assert_has "timeout names --follow" '\-\-follow 120' "$OUT"
assert_not "timeout removes nothing" '^qm (destroy|stop|disk)' "$STUB_LOG"

group "create-vm.sh: a source archive"
new_case
cvm --yes --access tailscale --source-archive "$FIX/source-flat.tar"
[ "$RC" = 0 ] && ok "a local archive is used" || bad "a local archive is used (rc $RC)" "$(cat "$OUT")"
assert_not "no release is downloaded" 'archive/refs/tags|api\.github' "$STUB_LOG"
assert_has "release name is local-<12 hex>" '^MARIE_RELEASE=local-[0-9a-f]{12}$' "$STUB_STATE/seed/answers.env"
new_case
tar -czf "$T/nobootstrap.tar.gz" -C "$T/old" makerwolf-marie-old
cvm --yes --access tailscale --source-archive "$T/nobootstrap.tar.gz"
[ "$RC" != 0 ] && ! created && ok "an archive without bootstrap.sh is refused" || bad "an archive without bootstrap.sh is refused"
new_case
cvm --yes --access tailscale --source-archive "$T/missing.tar"
[ "$RC" != 0 ] && ! created && ok "a missing archive is refused" || bad "a missing archive is refused"

group "create-vm.sh: no terminal and no --yes"
new_case
cvm --access tailscale
[ "$RC" != 0 ] && ! created && ok "asks on a terminal only" || bad "asks on a terminal only"

group "create-vm.sh: questions on a terminal"
new_case
printf 'mymarie\n\n\n\n\n\ndhcp\n\ntailscale\ny\n' > "$STUB_STATE/answers"
PATH="$BIN:$PATH" MARIE_INSTALLER_ANY_HOST=1 MARIE_POLL_SECONDS=0 MARIE_INSTALLER_TTY="$STUB_STATE/answers" "$here/create-vm.sh" >"$OUT" 2>&1 </dev/null
RC=$?
[ "$RC" = 0 ] && ok "answers are read" || bad "answers are read (rc $RC)" "$(cat "$OUT")"

# ------------------------------------------------------------------ release-lib.sh and update.sh
group "versions"
# shellcheck source=release-lib.sh
. "$here/release-lib.sh"
vc() { local got; got="$(marie_version_cmp "$1" "$2")"; [ "$got" = "$3" ] && ok "$1 vs $2 is $3" || bad "$1 vs $2 is $3 (got $got)"; }
vc v2026.12.0-alpha.4 v2026.12.0-alpha.4 0
vc v2026.12.0-alpha.4 v2026.12.0-alpha.10 -1
vc v2026.12.0-alpha.10 v2026.12.0-alpha.9 1
vc v2026.12.0-alpha.9 v2026.12.0-beta.1 -1
vc v2026.12.0-beta.1 v2026.12.0 -1
vc v2026.12.0 v2026.12.1-alpha.1 -1
vc v2026.9.0 v2026.12.0-alpha.1 -1
vc v2027.1.0 v2026.12.9 1
vc v2026.12.0 v2026.12.0-alpha.4 1
marie_version_cmp banana v2026.12.0 >/dev/null 2>&1 && bad "a bad tag is refused" || ok "a bad tag is refused"

install_fake() { # TARGET TAG: an installed release with the layout of ship.sh
  local target="$1" tag="$2" r="$1/releases/$2"
  mkdir -p "$r/deploy" "$target/backups"
  : > "$r/deploy/compose.yaml"
  cat > "$r/deploy/marie" <<'EOF'
#!/usr/bin/env bash
case "$1" in update-dir) [ -n "${STUB_UPDATE_DIR:-}" ] && echo "$STUB_UPDATE_DIR"; exit ;; esac
echo "marie $*" >> "$STUB_LOG"
EOF
  chmod +x "$r/deploy/marie"
  echo "$tag" > "$r/REVISION"
  ln -sfn "releases/$tag" "$target/current"
  echo "MARIE_SECRET_KEY=x" > "$target/marie.env"
}
upd() { # ARGS
  PATH="$BIN:$PATH" MARIE_TARGET_DIR="$TG" "$here/update.sh" "$@" >"$OUT" 2>&1 </dev/null; RC=$?
}
cur() { basename "$(readlink "$TG/current")"; }

group "update.sh"
new_case; TG="$T/t$case_no"; install_fake "$TG" v2026.12.0-alpha.4
upd --check
assert_has "--check names installed and newest" 'Installed: v2026\.12\.0-alpha\.4' "$OUT"
assert_has "--check newest" 'Newest: +v2026\.12\.0-alpha\.9' "$OUT"
[ "$(cur)" = v2026.12.0-alpha.4 ] && ok "--check changes nothing" || bad "--check changes nothing"

upd
[ "$RC" = 0 ] && ok "update to the newest succeeds" || bad "update to the newest succeeds" "$(cat "$OUT")"
[ "$(cur)" = v2026.12.0-alpha.9 ] && ok "current points to the new release" || bad "current points to the new release ($(cur))"
[ -L "$TG/releases/v2026.12.0-alpha.9/deploy/.env" ] && [ "$(readlink "$TG/releases/v2026.12.0-alpha.9/deploy/.env")" = ../../../marie.env ] && ok "the env link is as ship.sh makes it" || bad "the env link is as ship.sh makes it"
[ "$(readlink "$TG/releases/v2026.12.0-alpha.9/backups")" = ../../backups ] && ok "the backups link is as ship.sh makes it" || bad "the backups link"
[ -d "$TG/releases/v2026.12.0-alpha.4" ] && ok "the old release stays" || bad "the old release stays"
assert_has "deploy/marie update ran from the new release" '^marie update \(v2026\.12\.0-alpha\.9\)' "$STUB_LOG"
[ "$(cat "$TG/releases/v2026.12.0-alpha.9/REVISION")" = v2026.12.0-alpha.9 ] && ok "REVISION is written" || bad "REVISION is written"

: > "$STUB_LOG"; upd
[ "$RC" = 0 ] && has 'Nothing to do' "$OUT" && ok "the installed tag: nothing to do" || bad "the installed tag: nothing to do" "$(cat "$OUT")"
assert_not "nothing to do runs no update" '^marie update' "$STUB_LOG"

upd v2026.12.0-alpha.4
[ "$RC" != 0 ] && [ "$(cur)" = v2026.12.0-alpha.9 ] && ok "an older release is refused" || bad "an older release is refused"
assert_has "the refusal speaks of the database schema" 'database schema' "$OUT"
upd --force v2026.12.0-alpha.4
[ "$RC" = 0 ] && [ "$(cur)" = v2026.12.0-alpha.4 ] && ok "--force goes back" || bad "--force goes back" "$(cat "$OUT")"

new_case; TG="$T/t$case_no"; install_fake "$TG" v2026.12.0-alpha.4
export STUB_GARBAGE_TARBALL=1; upd v2026.12.0-alpha.9
[ "$RC" != 0 ] && [ "$(cur)" = v2026.12.0-alpha.4 ] && ok "a broken archive leaves current alone" || bad "a broken archive leaves current alone" "$(cat "$OUT")"
assert_not "no update was run" '^marie update' "$STUB_LOG"
unset STUB_GARBAGE_TARBALL
export STUB_NO_TARBALL=1; upd v2026.12.0-alpha.9
[ "$RC" != 0 ] && [ "$(cur)" = v2026.12.0-alpha.4 ] && ok "a failed download leaves current alone" || bad "a failed download leaves current alone"
unset STUB_NO_TARBALL
export STUB_OLD_TARBALL=1; upd v2026.12.0-alpha.9
[ "$RC" != 0 ] && [ "$(cur)" = v2026.12.0-alpha.4 ] && ok "an archive without deploy/ leaves current alone" || bad "an archive without deploy/ leaves current alone"
unset STUB_OLD_TARBALL
upd 'v1;rm'
[ "$RC" != 0 ] && ok "a bad tag is refused" || bad "a bad tag is refused"
new_case; TG="$T/t$case_no"; install_fake "$TG" 4d152d6afc9a
upd
[ "$RC" != 0 ] && [ "$(cur)" = 4d152d6afc9a ] && has 'cannot be told' "$OUT" && ok "a version from ship.sh is not replaced without --force" || bad "a version from ship.sh is not replaced without --force" "$(cat "$OUT")"
upd --force v2026.12.0-alpha.9
[ "$RC" = 0 ] && [ "$(cur)" = v2026.12.0-alpha.9 ] && ok "--force moves from a ship.sh version to a release" || bad "--force moves from a ship.sh version to a release" "$(cat "$OUT")"
new_case; TG="$T/t$case_no"; install_fake "$TG" v2026.12.0-alpha.4
upd v2026.12.0-alpha.9
assert_has "the units are installed again from the new source" 'install-units\.sh \(v2026\.12\.0-alpha\.9\)' "$STUB_LOG"
awk '/^install-units\.sh/{u=NR} /^marie update/{m=NR} END{exit !(u && m && m < u)}' "$STUB_LOG" && ok "units come after deploy/marie update" || bad "units come after deploy/marie update"
for reached in backup building; do
  new_case; TG="$T/t$case_no"; install_fake "$TG" v2026.12.0-alpha.4
  export STUB_FAIL_UPDATE=1 STUB_FAIL_STEP=$reached; upd v2026.12.0-alpha.9
  [ "$RC" = 1 ] && [ "$(cur)" = v2026.12.0-alpha.4 ] && has 'try again: .*/update\.sh v2026\.12\.0-alpha\.9' "$OUT" && ok "failed in $reached: current stays, the message says to try again" || bad "failed in $reached ($RC $(cur))" "$(cat "$OUT")"
  assert_not "failed in $reached: no units of the new source" '^install-units\.sh' "$STUB_LOG"
  unset STUB_FAIL_UPDATE STUB_FAIL_STEP
  upd v2026.12.0-alpha.9
  [ "$RC" = 0 ] && [ "$(cur)" = v2026.12.0-alpha.9 ] && ok "failed in $reached: the same release can be tried again" || bad "retry after $reached ($RC)" "$(cat "$OUT")"
done
new_case; TG="$T/t$case_no"; install_fake "$TG" v2026.12.0-alpha.4
export STUB_FAIL_UPDATE=1 STUB_FAIL_STEP=starting; upd v2026.12.0-alpha.9
[ "$RC" = 1 ] && [ "$(cur)" = v2026.12.0-alpha.9 ] && has 'run: .*/current/deploy/marie update' "$OUT" && ok "failed in starting: current is switched and the finish command named" || bad "failed in starting ($RC $(cur))" "$(cat "$OUT")"
assert_has "failed in starting: the units are installed" '^install-units\.sh \(v2026\.12\.0-alpha\.9\)' "$STUB_LOG"
unset STUB_FAIL_UPDATE STUB_FAIL_STEP
sf="$T/step$case_no"
new_case; TG="$T/t$case_no"; install_fake "$TG" v2026.12.0-alpha.4
upds() { PATH="$BIN:$PATH" MARIE_TARGET_DIR="$TG" MARIE_UPDATE_STEP_FILE="$sf" "$here/update.sh" "$@" >"$OUT" 2>&1 </dev/null; RC=$?; }
upds v2026.12.0-alpha.9
[ "$RC" = 0 ] && [ "$(cat "$sf")" = building ] && ok "with the step file: the steps are named (last one from deploy/marie)" || bad "with the step file: the steps are named ($RC $(cat "$sf"))"
new_case; TG="$T/t$case_no"; install_fake "$TG" v2026.12.0-alpha.4
export STUB_NO_TARBALL=1; upds v2026.12.0-alpha.9; [ "$RC" = 10 ] && [ "$(cat "$sf")" = downloading ] && ok "status 10: the download failed" || bad "status 10 ($RC)"; unset STUB_NO_TARBALL
export STUB_GARBAGE_TARBALL=1; upds v2026.12.0-alpha.9; [ "$RC" = 11 ] && ok "status 11: unpacking failed" || bad "status 11 ($RC)"; unset STUB_GARBAGE_TARBALL
export STUB_FAIL_UPDATE=1; upds v2026.12.0-alpha.9; [ "$RC" = 12 ] && ok "status 12: deploy/marie update failed" || bad "status 12 ($RC)"; unset STUB_FAIL_UPDATE
upds v1\;rm; [ "$RC" = 1 ] && ok "anything else is status 1" || bad "status 1 ($RC)"
new_case; TG="$T/t$case_no"; install_fake "$TG" v2026.12.0-alpha.4
export STUB_NO_TARBALL=1; upd v2026.12.0-alpha.9; [ "$RC" = 1 ] && ok "without the step file the status stays 1" || bad "status stays 1 ($RC)"; unset STUB_NO_TARBALL
rm "$TG/marie.env"; upd
[ "$RC" != 0 ] && has 'marie.env is missing' "$OUT" && ok "refuses without marie.env" || bad "refuses without marie.env"

# ------------------------------------------------------------------ bootstrap.sh
group "bootstrap.sh"
cat >"$BIN/tailscale" <<'EOF'
#!/usr/bin/env bash
echo "tailscale $*" >> "$STUB_LOG"
S="$STUB_STATE"
case "$1" in
  up)
    printf '\nTo authenticate, visit:\n\n\thttps://login.tailscale.com/a/abc123\n'
    sleep 1; echo Running > "$S/ts-state" ;;
  status)
    st=$(cat "$S/ts-state" 2>/dev/null || echo NeedsLogin)
    n=0; if [ "$st" = Running ]; then n=$(cat "$S/ts-reads" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$S/ts-reads"; fi
    certs='[]'; [ "$n" -lt "${STUB_CERT_AFTER:-4}" ] || certs='["marie.tail-test.ts.net"]'
    printf '{"BackendState":"%s","CertDomains":%s}\n' "$st" "$certs" ;;
esac
exit 0
EOF
for t in systemctl apt-get; do printf '#!/usr/bin/env bash\necho "%s $*" >> "$STUB_LOG"\n' "$t" > "$BIN/$t"; done
chmod +x "$BIN"/*

boot() { # sets RC; env: ACCESS DOMAIN
  PATH="$BIN:$PATH" MARIE_INSTALL_DIR="$ID" MARIE_INSTALL_LOG="$ID/install.log" MARIE_TARGET_DIR="$TG" MARIE_BOOTSTRAP_POLL=0 MARIE_INSTALL_BACKUP_DIR="$TG/bk" \
    "${BOOT:-$here/bootstrap.sh}" >"$OUT" 2>&1 </dev/null
  RC=$?
}
prep_boot() { # ACCESS DOMAIN
  new_case; TG="$T/b$case_no"; ID="$T/i$case_no"; mkdir -p "$ID" "$TG"
  cp "$FIX/source.tar.gz" "$ID/source.tar.gz"
  printf 'MARIE_NAME=marie\nMARIE_ACCESS=%s\nMARIE_DOMAIN=%s\nMARIE_RELEASE=v2026.12.0-alpha.9\n' "$1" "$2" > "$ID/answers.env"
}
sval() { sed -n "s/^$1=//p" "$ID/status" | tail -n 1; }

prep_boot lan marie.example.lan
boot
[ "$RC" = 0 ] && ok "lan: first run succeeds" || bad "lan: first run succeeds" "$(cat "$ID/install.log")"
[ "$(sval state)" = "done" ] && ok "status says done" || bad "status says done ($(sval state))"
[ "$(sval address)" = https://marie.example.lan ] && ok "address in the status" || bad "address in the status ($(sval address))"
[ "$(basename "$(readlink "$TG/current")")" = v2026.12.0-alpha.9 ] && ok "current switched" || bad "current switched"
assert_has "install.sh ran" '^install\.sh' "$STUB_LOG"
assert_has "setup.sh with domain, internal TLS and the backup dir" '^setup\.sh --domain marie\.example\.lan --tls internal --backup-dir .*/bk' "$STUB_LOG"
assert_has "marie up ran" '^marie up' "$STUB_LOG"
[ -f "$TG/marie.env" ] && ok "marie.env written through the link" || bad "marie.env written through the link"
assert_not "the setup token is not in the log" 'SECRETTOKEN' "$ID/install.log"
assert_not "the setup token is not in the output" 'SECRETTOKEN' "$OUT"
case "$(ls -l "$ID/install.log" | cut -c1-10)" in -rw-------) ok "the log is mode 600" ;; *) bad "the log is mode 600" ;; esac
n_setup=$(grep -c '^setup\.sh' "$STUB_LOG")
boot
[ "$RC" = 0 ] && ok "second run succeeds" || bad "second run succeeds" "$(cat "$ID/install.log")"
[ "$(grep -c '^setup\.sh' "$STUB_LOG")" = "$n_setup" ] && ok "setup.sh is not run again (marie.env kept)" || bad "setup.sh is not run again"
[ "$(grep -c '^marie up' "$STUB_LOG")" = 2 ] && ok "marie up runs again" || bad "marie up runs again"
[ "$(ls -A "$TG/releases" | wc -l | tr -d ' ')" = 1 ] && ok "no leftovers in releases" || bad "no leftovers in releases" "$(ls -A "$TG/releases")"
[ "$(grep -c '^MARIE_SECRET_KEY' "$TG/marie.env")" = 1 ] && ok "marie.env not rewritten" || bad "marie.env not rewritten"

mkdir -p "$TG/releases/v2026.12.0-alpha.10"; ln -sfn releases/v2026.12.0-alpha.10 "$TG/current"
boot
[ "$RC" = 0 ] && [ "$(basename "$(readlink "$TG/current")")" = v2026.12.0-alpha.10 ] && ok "a run after a later update does not go back" || bad "a run after a later update does not go back"

prep_boot lan marie.example.lan
ln -s "$here/bootstrap.sh" "$T/marie-install"
BOOT="$T/marie-install" boot
[ "$RC" = 0 ] && [ "$(sval state)" = "done" ] && ok "started through a link, as in the VM" || bad "started through a link, as in the VM" "$(cat "$OUT")"

prep_boot public marie.example.com
boot
assert_has "public: setup.sh with the domain only" '^setup\.sh --domain marie\.example\.com --backup-dir' "$STUB_LOG"
assert_not "public: no internal TLS" 'tls internal' "$STUB_LOG"

prep_boot tailscale ''
export STUB_CERT_AFTER=6
boot
unset STUB_CERT_AFTER
[ "$RC" = 0 ] && ok "tailscale: run succeeds" || bad "tailscale: run succeeds" "$(cat "$ID/install.log")"
assert_has "tailscale up with hostname and no DNS change" '^tailscale up --hostname=marie --accept-dns=false' "$STUB_LOG"
assert_has "the sign-in link is logged" 'login\.tailscale\.com/a/abc123' "$ID/install.log"
assert_has "the missing certificates are said" 'HTTPS certificates are not switched on' "$ID/install.log"
assert_has "setup.sh behind the proxy with the certificate name" '^setup\.sh --behind-proxy https://marie\.tail-test\.ts\.net --backup-dir' "$STUB_LOG"
assert_has "tailscale serve after marie up" '^tailscale serve --bg 3950' "$STUB_LOG"
awk '/^marie up/{u=NR} /^tailscale serve/{s=NR} END{exit !(u && s && u < s)}' "$STUB_LOG" && ok "serve comes after marie up" || bad "serve comes after marie up"
[ "$(sval address)" = https://marie.tail-test.ts.net ] && ok "tailscale: address" || bad "tailscale: address ($(sval address))"
[ -z "$(sval tailscale_login)" ] && [ -z "$(sval https_hint)" ] && ok "tailscale: hints are cleared at the end" || bad "tailscale: hints are cleared"
assert_not "tailscale: no token in the log" 'SECRETTOKEN' "$ID/install.log"

prep_boot lan marie.example.lan
export STUB_FAIL_INSTALL=1; boot; unset STUB_FAIL_INSTALL
[ "$RC" != 0 ] && [ "$(sval state)" = failed ] && ok "a failing step is written as failed" || bad "a failing step is written as failed ($(sval state))"
[ "$(sval step)" = docker ] && ok "the failed step is named" || bad "the failed step is named"
boot
[ "$RC" = 0 ] && [ "$(sval state)" = "done" ] && ok "a rerun after the failure finishes" || bad "a rerun after the failure finishes" "$(cat "$ID/install.log")"

prep_boot lan marie.example.lan
printf 'MARIE_NAME=marie\nMARIE_ACCESS=lan\nMARIE_DOMAIN=x$(id).lan\nMARIE_RELEASE=v2026.12.0-alpha.9\n' > "$ID/answers.env"
boot
[ "$RC" != 0 ] && ok "an answers file with shell syntax is refused" || bad "an answers file with shell syntax is refused"
prep_boot lan marie.example.lan; cp "$FIX/source-flat.tar" "$ID/source.tar.gz"
boot
[ "$RC" = 0 ] && [ -f "$TG/releases/v2026.12.0-alpha.9/deploy/compose.yaml" ] && ok "an archive without a top directory unpacks" || bad "an archive without a top directory unpacks" "$(cat "$ID/install.log")"

# ------------------------------------------------------------------ install-units.sh
group "install-units.sh"
new_case; TG="$T/t$case_no"; install_fake "$TG" v2026.12.0-alpha.4
mkdir -p "$TG/releases/v2026.12.0-alpha.4/deploy/proxmox" "$T/units$case_no"
cp "$here"/marie-backup.* "$here"/marie-update.* "$here"/install-units.sh "$here"/release-lib.sh "$TG/releases/v2026.12.0-alpha.4/deploy/proxmox/"
iu() { PATH="$BIN:$PATH" MARIE_TARGET_DIR="$TG" MARIE_UNIT_DIR="$T/units$case_no" "$TG/current/deploy/proxmox/install-units.sh" >"$OUT" 2>&1 </dev/null; RC=$?; }
iu
[ "$RC" = 0 ] && ok "units are installed" || bad "units are installed" "$(cat "$OUT")"
ls "$T/units$case_no" | tr '\n' ' ' > "$T/ls$case_no"
assert_has "all four units are there" '^marie-backup.service marie-backup.timer marie-update.service marie-update.timer $' "$T/ls$case_no"
assert_not "no placeholder is left" '@DEPLOY@' "$T/units$case_no/marie-update.service"
assert_has "the units point to current, not to the release" "ExecStart=$TG/current/deploy/proxmox/update-agent.sh" "$T/units$case_no/marie-update.service"
assert_has "the backup unit points to current" "ExecStart=$TG/current/deploy/proxmox/nightly-backup.sh" "$T/units$case_no/marie-backup.service"
assert_has "the update unit has no start timeout" '^TimeoutStartSec=infinity' "$T/units$case_no/marie-update.service"
assert_has "the update timer: every minute after the last run" '^OnUnitInactiveSec=1min' "$T/units$case_no/marie-update.timer"
assert_has "the update timer: after boot" '^OnBootSec=2min' "$T/units$case_no/marie-update.timer"
assert_has "systemd reloads and starts both timers" '^systemctl enable --now marie-backup.timer marie-update.timer' "$STUB_LOG"
iu; [ "$RC" = 0 ] && ok "a second run is fine" || bad "a second run is fine"

# ------------------------------------------------------------------ update-agent.sh
group "update-agent.sh"
agent_case() { # TAG-INSTALLED
  new_case; TG="$T/t$case_no"; install_fake "$TG" "$1"
  UD="$T/ud$case_no"; mkdir -p "$UD"; export STUB_UPDATE_DIR="$UD"
  LOGF="$T/update$case_no.log"
}
agent() { PATH="$BIN:$PATH" MARIE_TARGET_DIR="$TG" MARIE_UPDATE_NO_LOCK=1 MARIE_UPDATE_LOG="$LOGF" MARIE_UPDATE_POLL=0.2 "$here/update-agent.sh" >"$OUT" 2>&1 </dev/null; RC=$?; }
# stamp SECONDS-AGO: an ISO time in UTC
stamp() { python3 -I -c 'import sys, datetime; print((datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(seconds=int(sys.argv[1]))).strftime("%Y-%m-%dT%H:%M:%S.123Z"))' "$1"; }
UUID1=3f2b8a52-6c2d-4b0a-9f3e-1a2b3c4d5e6f
mkreq() { # TAG AGE ALLOW [ID]
  printf '{"id":"%s","tag":"%s","requestedAt":"%s","allowUncomparable":%s}' "${4:-$UUID1}" "$1" "$(stamp "$2")" "$3" > "$UD/request.json"
}
jget() { python3 -I -c 'import json, sys; v = json.load(open(sys.argv[1])).get(sys.argv[2]); print("" if v is None else v)' "$1" "$2"; }
state() { jget "$UD/state.json" "$1"; }
no_update_ran() { ! grep -Eq '^marie update' "$STUB_LOG"; }

agent_case v2026.12.0-alpha.4
agent
[ "$RC" = 0 ] && ok "no request: the run succeeds" || bad "no request: the run succeeds" "$(cat "$OUT")"
[ "$(jget "$UD/host.json" installed)" = v2026.12.0-alpha.4 ] && [ "$(jget "$UD/host.json" agent)" = 1 ] && ok "heartbeat: installed release and agent 1" || bad "heartbeat" "$(cat "$UD/host.json")"
assert_has "heartbeat: time in UTC ISO 8601" '"at": "[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z"' "$UD/host.json"
case "$(ls -l "$UD/host.json" | cut -c1-10)" in -rw-r--r--) ok "host.json is mode 644" ;; *) bad "host.json is mode 644" ;; esac
[ ! -e "$UD/state.json" ] && ok "no request: no state" || bad "no request: no state"
[ "$(ls -A "$UD" | wc -l | tr -d ' ')" = 1 ] && ok "no temporary file is left" || bad "no temporary file is left" "$(ls -A "$UD")"

# No volume: nothing happens
new_case; TG="$T/t$case_no"; install_fake "$TG" v2026.12.0-alpha.4; unset STUB_UPDATE_DIR; LOGF="$T/update$case_no.log"
agent
[ "$RC" = 0 ] && ok "no volume: exit 0" || bad "no volume: exit 0"

# A good request
agent_case v2026.12.0-alpha.4
mkreq v2026.12.0-alpha.9 60 false
agent
[ "$RC" = 0 ] && ok "a good request: the run succeeds" || bad "a good request: the run succeeds" "$(cat "$OUT") $(cat "$LOGF" 2>/dev/null)"
[ "$(state step)" = done ] && [ -z "$(state error)" ] && ok "state: done" || bad "state: done" "$(cat "$UD/state.json")"
[ "$(state id)" = "$UUID1" ] && [ "$(state tag)" = v2026.12.0-alpha.9 ] && [ "$(state from)" = v2026.12.0-alpha.4 ] && ok "state: id, tag and from" || bad "state: id, tag and from" "$(cat "$UD/state.json")"
[ -n "$(state startedAt)" ] && [ -n "$(state endedAt)" ] && ok "state: start and end" || bad "state: start and end"
[ ! -e "$UD/request.json" ] && ok "the request is gone" || bad "the request is gone"
[ "$(cur)" = v2026.12.0-alpha.9 ] && ok "current points to the new release" || bad "current points to the new release"
assert_has "update.sh ran deploy/marie update of the new release" '^marie update \(v2026\.12\.0-alpha\.9\)' "$STUB_LOG"
[ "$(jget "$UD/host.json" installed)" = v2026.12.0-alpha.9 ] && ok "the next heartbeat names the new release" || bad "the next heartbeat names the new release"
[ "$(jget "$T/ud$case_no/seen-building.json" step 2>/dev/null)" = "" ] || true
[ "$(jget "$STUB_STATE/seen-building.json" step)" = building ] && ok "the step of deploy/marie is mirrored into state.json while it runs" || bad "the step is mirrored" "$(cat "$STUB_STATE/seen-building.json" 2>&1)"
assert_has "the log has a header with id and tag" "update id=$UUID1 tag=v2026.12.0-alpha.9 from=v2026.12.0-alpha.4" "$LOGF"
assert_has "the output of update.sh is in the log" 'Active now: v2026\.12\.0-alpha\.9' "$LOGF"
assert_not "no output and no path in state.json" 'Active now|/opt|/tmp|Downloading' "$UD/state.json"
assert_not "--force is not passed for a comparable version" 'update\.sh .*--force' "$LOGF"

# Refusals
refuse() { # DESCRIPTION INSTALLED (the request is already written)
  local d="$1"
  agent
  if [ "$RC" = 0 ] && [ "$(state step)" = failed ] && [ "$(state error)" = refused ] && [ ! -e "$UD/request.json" ] && no_update_ran && [ "$(cur)" = "$2" ]; then ok "refused: $d"
  else bad "refused: $d (rc $RC)" "$(cat "$UD/state.json" 2>&1) $(cat "$OUT")"; fi
}
agent_case v2026.12.0-alpha.4; mkreq v2026.12.0-alpha.9 60 false 'not-a-uuid'; refuse "a bad uuid" v2026.12.0-alpha.4
[ -z "$(state id)" ] && ok "a bad id is not echoed into the state" || bad "a bad id is not echoed"
agent_case v2026.12.0-alpha.4; mkreq 'v1;rm -rf' 60 false; refuse "a bad tag" v2026.12.0-alpha.4
[ -z "$(state tag)" ] && ok "a bad tag is not echoed into the state" || bad "a bad tag is not echoed"
agent_case v2026.12.0-alpha.4; mkreq v2026.12.0-alpha.9 1000 false; refuse "a request older than 15 minutes" v2026.12.0-alpha.4
agent_case v2026.12.0-alpha.4; mkreq v2026.12.0-alpha.9 -400 false; refuse "a request more than 5 minutes in the future" v2026.12.0-alpha.4
agent_case v2026.12.0-alpha.9; mkreq v2026.12.0-alpha.4 60 false; refuse "an older tag" v2026.12.0-alpha.9
agent_case v2026.12.0-alpha.9; mkreq v2026.12.0-alpha.9 60 false; refuse "the same tag" v2026.12.0-alpha.9
agent_case v2026.12.0-alpha.9; mkreq v2026.12.0-alpha.4 60 true; refuse "an older tag, also with allowUncomparable" v2026.12.0-alpha.9
agent_case 4d152d6afc9a; mkreq v2026.12.0-alpha.9 60 false; refuse "an installed version that cannot be compared, without the flag" 4d152d6afc9a
agent_case v2026.12.0-alpha.4
printf '{"id":"%s","tag":"v2026.12.0-alpha.9","requestedAt":"%s","allowUncomparable":false,"extra":1}' "$UUID1" "$(stamp 60)" > "$UD/request.json"; refuse "an extra key" v2026.12.0-alpha.4
agent_case v2026.12.0-alpha.4
printf '{"id":"%s","tag":"v2026.12.0-alpha.9","requestedAt":"%s"}' "$UUID1" "$(stamp 60)" > "$UD/request.json"; refuse "a missing key" v2026.12.0-alpha.4
agent_case v2026.12.0-alpha.4
printf '{"id":"%s","tag":"v2026.12.0-alpha.9","requestedAt":"%s","allowUncomparable":"false"}' "$UUID1" "$(stamp 60)" > "$UD/request.json"; refuse "a string where a boolean belongs" v2026.12.0-alpha.4
agent_case v2026.12.0-alpha.4
printf '{"id":"%s","id":"%s","tag":"v2026.12.0-alpha.9","requestedAt":"%s","allowUncomparable":false}' "$UUID1" "$UUID1" "$(stamp 60)" > "$UD/request.json"; refuse "a duplicate key" v2026.12.0-alpha.4
agent_case v2026.12.0-alpha.4
printf '{"id":"%s","tag":"v2026.12.0-alpha.9","requestedAt":"yesterday","allowUncomparable":false}' "$UUID1" > "$UD/request.json"; refuse "a time that is no ISO time" v2026.12.0-alpha.4
agent_case v2026.12.0-alpha.4
python3 -I -c 'import sys; sys.stdout.write("{\"id\": \"" + "a" * 5000 + "\"}")' > "$UD/request.json"; refuse "an oversized file" v2026.12.0-alpha.4
agent_case v2026.12.0-alpha.4; printf 'this is not json' > "$UD/request.json"; refuse "a file that is no JSON" v2026.12.0-alpha.4
agent_case v2026.12.0-alpha.4; printf '[1,2]' > "$UD/request.json"; refuse "JSON that is no object" v2026.12.0-alpha.4
agent_case v2026.12.0-alpha.4; : > "$UD/request.json"; refuse "an empty file" v2026.12.0-alpha.4
agent_case v2026.12.0-alpha.4; ln -s /etc/hosts "$UD/request.json"; refuse "a link instead of a file" v2026.12.0-alpha.4
[ -e /etc/hosts ] && ok "the link target was not touched" || bad "the link target was not touched"
agent_case v2026.12.0-alpha.4; mkdir "$UD/request.json"; refuse "a directory instead of a file" v2026.12.0-alpha.4

# Uncomparable with the flag
agent_case 4d152d6afc9a
mkreq v2026.12.0-alpha.9 60 true
agent
[ "$RC" = 0 ] && [ "$(state step)" = done ] && [ "$(cur)" = v2026.12.0-alpha.9 ] && ok "an installed version that cannot be compared: with the flag the update runs" || bad "uncomparable with the flag" "$(cat "$UD/state.json" 2>&1) $(cat "$LOGF")"
[ "$(state from)" = 4d152d6afc9a ] && ok "from names the version that was installed" || bad "from names the version that was installed"
[ ! -e "$UD/request.json" ] && ok "the request is gone (flag)" || bad "the request is gone (flag)"

# Failures of update.sh
failing() { # DESCRIPTION CODE
  agent
  if [ "$RC" = 0 ] && [ "$(state step)" = failed ] && [ "$(state error)" = "$2" ] && [ ! -e "$UD/request.json" ]; then ok "$1"; else bad "$1" "$(cat "$UD/state.json" 2>&1)"; fi
}
agent_case v2026.12.0-alpha.4; mkreq v2026.12.0-alpha.9 60 false; export STUB_NO_TARBALL=1; failing "a failed download: download_failed" download_failed; unset STUB_NO_TARBALL
[ "$(cur)" = v2026.12.0-alpha.4 ] && ok "the failed download left current alone" || bad "the failed download left current alone"
agent_case v2026.12.0-alpha.4; mkreq v2026.12.0-alpha.9 60 false; export STUB_GARBAGE_TARBALL=1; failing "a broken archive: unpack_failed" unpack_failed; unset STUB_GARBAGE_TARBALL
agent_case v2026.12.0-alpha.4; mkreq v2026.12.0-alpha.9 60 false; export STUB_FAIL_UPDATE=1; failing "a failing deploy/marie update: update_failed" update_failed; unset STUB_FAIL_UPDATE
[ "$(jget "$UD/host.json" installed)" = v2026.12.0-alpha.4 ] && [ "$(cur)" = v2026.12.0-alpha.4 ] && ok "after a failed build the heartbeat still names the old release" || bad "heartbeat after a failed build"
mkreq v2026.12.0-alpha.9 60 false; agent
[ "$(state step)" = done ] && [ "$(cur)" = v2026.12.0-alpha.9 ] && ok "the web app can ask for the same tag again after a failed build" || bad "retry from the web" "$(cat "$UD/state.json") $(cat "$LOGF")"
agent_case v2026.12.0-alpha.4; mkreq v2026.12.0-alpha.9 60 false; export STUB_FAIL_UPDATE=1 STUB_FAIL_STEP=starting; failing "a failed start: update_failed" update_failed; unset STUB_FAIL_UPDATE STUB_FAIL_STEP
[ "$(jget "$UD/host.json" installed)" = v2026.12.0-alpha.9 ] && ok "after a failed start the heartbeat names the new release" || bad "heartbeat after a failed start"

# A directory in the place of a file the service writes
agent_case v2026.12.0-alpha.4; mkdir -p "$UD/state.json/sub" "$UD/host.json" "$T/keep$case_no"; : > "$T/keep$case_no/file"; ln -s "$T/keep$case_no" "$UD/state.json/link"
mkreq v2026.12.0-alpha.9 60 false
agent
[ "$RC" = 0 ] && [ "$(state step)" = done ] && [ "$(jget "$UD/host.json" agent)" = 1 ] && ok "a directory as host.json or state.json is replaced" || bad "a directory as state.json (rc $RC)" "$(cat "$OUT")"
[ -f "$T/keep$case_no/file" ] && ok "a link inside that directory was not followed" || bad "a link inside that directory was followed"
assert_not "no output of a tool in the state of a failure" 'docker|Downloading|/opt' "$UD/state.json"

# An update that was cut off (a reboot): the state that still says "building" ends as failed
agent_case v2026.12.0-alpha.4
printf '{"id":"%s","tag":"v2026.12.0-alpha.9","from":"v2026.12.0-alpha.4","step":"building","error":null,"startedAt":"2026-12-20T10:00:00Z","endedAt":null}' "$UUID1" > "$UD/state.json"
agent
[ "$(state step)" = failed ] && [ "$(state error)" = update_failed ] && [ -n "$(state endedAt)" ] && ok "a cut-off update ends as failed" || bad "a cut-off update ends as failed" "$(cat "$UD/state.json")"
[ "$(state id)" = "$UUID1" ] && [ "$(state tag)" = v2026.12.0-alpha.9 ] && [ "$(state startedAt)" = 2026-12-20T10:00:00Z ] && ok "it keeps id, tag and start" || bad "it keeps id, tag and start" "$(cat "$UD/state.json")"
no_update_ran && ok "and nothing is run" || bad "and nothing is run"
agent_case v2026.12.0-alpha.4
printf '{"id":"x; rm -rf /","tag":"../etc","from":"/opt","step":"starting","startedAt":"now"}' > "$UD/state.json"
agent
[ "$(state step)" = failed ] && [ -z "$(state id)$(state tag)$(state from)$(state startedAt)" ] && ok "a cut-off state with foreign values keeps none of them" || bad "foreign values in a cut-off state" "$(cat "$UD/state.json")"
agent_case v2026.12.0-alpha.4
printf '{"id":"%s","tag":"v2026.12.0-alpha.9","from":"v2026.12.0-alpha.4","step":"done","error":null,"startedAt":"2026-12-20T10:00:00Z","endedAt":"2026-12-20T10:05:00Z"}' "$UUID1" > "$UD/state.json"
agent
[ "$(state step)" = done ] && ok "a finished state stays as it is" || bad "a finished state stays as it is"

# Two runs never overlap, where flock exists
if command -v flock >/dev/null 2>&1; then
  agent_case v2026.12.0-alpha.4; mkreq v2026.12.0-alpha.9 60 false
  ( exec 8>"$T/lock$case_no"; flock 8; PATH="$BIN:$PATH" MARIE_TARGET_DIR="$TG" MARIE_UPDATE_LOCK="$T/lock$case_no" MARIE_UPDATE_LOG="$LOGF" "$here/update-agent.sh" >"$OUT" 2>&1 )
  [ -e "$UD/request.json" ] && ok "a run that finds the lock taken does nothing" || bad "a run that finds the lock taken does nothing"
else
  printf '  skip flock is not installed here (macOS); the lock was not tested\n'
fi
unset STUB_UPDATE_DIR

# ------------------------------------------------------------------ deploy/marie (backup folder, yaxi-archives)
group "deploy/marie: a linked backup folder, the diagnostic archives"
DM="$T/dm"; DBIN="$T/dbin"; mkdir -p "$DM/releases/r1/deploy" "$DBIN" "$DM/real"
cp "$here/../marie" "$DM/releases/r1/deploy/marie"; : > "$DM/releases/r1/deploy/compose.yaml"; ln -s releases/r1 "$DM/current"
ln -s "$DM/real" "$DM/linked"
printf 'MARIE_BACKUP_DIR=%s\n' "$DM/linked" > "$DM/env"
cat >"$DBIN/docker" <<'EOF'
#!/usr/bin/env bash
echo "docker $*" >> "$STUB_LOG"
case "$*" in
  *backup-keep-days*) echo 7 ;;
  *"--entrypoint sh"*)
    # STUB_TAR: what a taken-over container sends; else its script runs here, on STUB_DIAG.
    if [ -n "${STUB_TAR:-}" ]; then cat "$STUB_TAR"; else for a in "$@"; do script="$a"; done; sh -c "${script//\/data\/diagnostics/$STUB_DIAG}"; fi ;;
  "volume inspect"*) exit 1 ;;
esac
EOF
chmod +x "$DBIN/docker"
dm() { PATH="$DBIN:$PATH" MARIE_ENV_FILE="$DM/env" "$DM/releases/r1/deploy/marie" "$@" >"$OUT" 2>&1 </dev/null; RC=$?; }

new_case
for n in 1 2 3; do echo old > "$DM/real/marie-backup-2020010${n}T000000Z-1.tar"; touch -t "2020010${n}0000" "$DM/real/marie-backup-2020010${n}T000000Z-1.tar"; done
dm backup-cleanup
[ "$RC" = 0 ] && [ "$(ls "$DM/real" | tr '\n' ' ')" = 'marie-backup-20200103T000000Z-1.tar ' ] && ok "a linked backup folder: old archives are removed, the newest stays" || bad "linked backup folder" "$(cat "$OUT") $(ls "$DM/real")"
assert_has "and the report counts what is in it" 'backup-folder-report 1 4 ' "$STUB_LOG"
assert_has "mounted files are named through current" "project-directory $DM/current/deploy " "$STUB_LOG"

# The migrations of the new image read files that are mounted through `current` (roles.sql), so the link has to be there before the start.
mkdir -p "$DM/releases/r2/deploy"; cp "$here/../marie" "$DM/releases/r2/deploy/marie"; : > "$DM/releases/r2/deploy/compose.yaml"; echo '{}' > "$DM/releases/r2/package.json"
sed '1a\
case " $* " in *" build "*|*" up "*) echo "$(basename "$(readlink "$DM_CURRENT")") $*" >> "$STUB_LOG.link" ;; esac\
case " $* " in *" $STUB_FAIL "*) exit 1 ;; esac
' "$DBIN/docker" > "$DBIN/docker.new" && mv "$DBIN/docker.new" "$DBIN/docker" && chmod +x "$DBIN/docker"
export DM_CURRENT="$DM/current" STUB_FAIL=none
new_case
PATH="$DBIN:$PATH" MARIE_UPDATE_SWITCH=1 MARIE_ENV_FILE="$DM/env" "$DM/releases/r2/deploy/marie" update >"$OUT" 2>&1 </dev/null; RC=$?
[ "$RC" = 0 ] && grep -q '^r1 .* build ' "$STUB_LOG.link" && grep -q '^r2 .* up ' "$STUB_LOG.link" && ! grep -q '^r1 .* up ' "$STUB_LOG.link" \
  && ok "update switches current after the build and before the start" || bad "current between build and start ($RC)" "$(cat "$OUT" "$STUB_LOG.link")"
ln -sfn releases/r1 "$DM/current"
STUB_FAIL=build PATH="$DBIN:$PATH" MARIE_UPDATE_SWITCH=1 MARIE_ENV_FILE="$DM/env" "$DM/releases/r2/deploy/marie" update >"$OUT" 2>&1 </dev/null; RC=$?
[ "$RC" != 0 ] && [ "$(readlink "$DM/current")" = releases/r1 ] && ok "a failed build leaves current alone" || bad "failed build ($RC)" "$(cat "$OUT")"
unset STUB_FAIL

yaxi() { rm -rf "$DM/out"; dm yaxi-archives "$DM/out"; }
new_case; export STUB_DIAG="$DM/diag$case_no"; mkdir -p "$STUB_DIAG"
echo sealed > "$STUB_DIAG/yaxi-1.txt"; ln -s "$DM/env" "$STUB_DIAG/yaxi-2.txt"
yaxi
[ "$RC" = 0 ] && [ "$(ls -A "$DM/out")" = yaxi-1.txt ] && ok "the container packs regular files only" || bad "regular files only" "$(cat "$OUT") $(ls -lA "$DM/out")"
rm -rf "$DM/out"; mkdir -p "$DM/out"; echo keep > "$DM/target"; ln -s "$DM/target" "$DM/out/yaxi-1.txt"
dm yaxi-archives "$DM/out"
[ "$RC" = 0 ] && [ "$(cat "$DM/target")" = keep ] && [ ! -L "$DM/out/yaxi-1.txt" ] && ok "a link in the target folder is replaced, not followed" || bad "link in the target folder" "$(cat "$OUT")"
bad_tar() { # DESCRIPTION: what the folder $S holds is refused, nothing is copied
  ( cd "$S" && tar -cf "$S.tar" -- * )
  export STUB_TAR="$S.tar"; yaxi; unset STUB_TAR
  [ "$RC" != 0 ] && [ -z "$(ls -A "$DM/out")" ] && ok "refused, nothing copied: $1" || bad "refused: $1 (rc $RC)" "$(cat "$OUT") $(ls -lA "$DM/out")"
}
new_case; S="$DM/s$case_no"; mkdir "$S"; echo x > "$S/yaxi-0.txt"; ln -s "$DM/env" "$S/yaxi-1.txt"; bad_tar "a symbolic link"
new_case; S="$DM/s$case_no"; mkdir "$S"; echo x > "$S/yaxi-0.txt"; ln "$S/yaxi-0.txt" "$S/yaxi-1.txt"; bad_tar "a hard link"
new_case; S="$DM/s$case_no"; mkdir "$S"; echo x > "$S/yaxi-0.txt"; echo x > "$S/authorized_keys"; bad_tar "another name"
new_case; S="$DM/s$case_no"; mkdir -p "$S/yaxi-d.txt"; bad_tar "a directory"
new_case; S="$DM/s$case_no"; mkdir -p "$S/yaxi-d"; echo x > "$S/yaxi-d/yaxi-1.txt"; bad_tar "a path with a slash"

# ------------------------------------------------------------------ data-folders (compose.yaml)
# The script of the service, taken out of the Compose file, with stand-ins for stat, chmod and chown (a test has no root). What Docker does with the
# owner of a volume is shown by deploy/smoke-test.sh.
group "data-folders: the owner of the data folders"
OWN="$T/own"; mkdir -p "$OWN"
awk '/^  data-folders:/ { s=1 } s && /^      - \|$/ { p=1; next } p && !/^        / { exit } p { print substr($0, 9) }' "$here/../compose.yaml" | sed 's/\$\$/$/g' > "$T/data-folders.sh"
expect "the script is in the Compose file" grep -q 'chown node:node' "$T/data-folders.sh"
cat >"$OWN/stat" <<'EOF'
#!/usr/bin/env bash
# stat -c %u PATH: root owns what STUB_ROOTED names, the server the rest
case " $STUB_ROOTED " in *" $(basename "$3") "*) echo 0 ;; *) echo 1000 ;; esac
EOF
printf '#!/usr/bin/env bash\necho "chmod $*" >> "$STUB_LOG"\n' >"$OWN/chmod"
printf '#!/usr/bin/env bash\necho "chown $*" >> "$STUB_LOG"\n[ -z "${STUB_FAIL_CHOWN:-}" ] || exit 1\n' >"$OWN/chown"
chmod +x "$OWN"/*
folders() { PATH="$OWN:$PATH" DATA_ROOT="$DR" sh "$T/data-folders.sh" >"$OUT" 2>&1 </dev/null; RC=$?; }
folder_case() { new_case; DR="$T/data$case_no"; mkdir -p "$DR/files" "$DR/update/sub" "$DR/later"; echo '{}' > "$DR/update/host.json"; ln -s /etc "$DR/update/link"; }

folder_case; export STUB_ROOTED="update host.json sub link"
folders
[ "$RC" = 0 ] && ok "the run succeeds" || bad "the run succeeds" "$(cat "$OUT")"
[ "$(cat "$STUB_LOG")" = "chmod 755 $DR/update
chown node:node $DR/update" ] && ok "the folder of root is given to the server, and nothing in it is touched (no -R, no link followed)" || bad "only the folder itself" "$(cat "$STUB_LOG")"
folder_case; export STUB_ROOTED="later"
folders
[ "$(cat "$STUB_LOG")" = "chmod 700 $DR/later
chown node:node $DR/later" ] && ok "a volume of a later version is covered, closed to others" || bad "a volume of a later version" "$(cat "$STUB_LOG")"
folder_case; export STUB_ROOTED="linked"; ln -s /etc "$DR/linked"
folders
[ "$RC" = 0 ] && [ ! -s "$STUB_LOG" ] && ok "right owners and a link in the place of a folder: nothing is done" || bad "nothing to do" "$(cat "$STUB_LOG")"
folder_case; export STUB_ROOTED="files update" STUB_FAIL_CHOWN=1
folders
[ "$RC" = 0 ] && [ "$(grep -c 'could not be given to the server' "$OUT")" = 2 ] && ok "a failure is said for each folder and does not stop the start" || bad "a failure does not stop the start (rc $RC)" "$(cat "$OUT")"
unset STUB_ROOTED STUB_FAIL_CHOWN

group "user-data and network-config in the seed are YAML"
if command -v python3 >/dev/null 2>&1 && python3 -c 'import yaml' 2>/dev/null; then
  new_case; cvm --yes --access tailscale --ssh-key 'ssh-ed25519 AAAAC3Nza user@example'
  python3 -I -c 'import sys, yaml; [yaml.safe_load(open(f)) for f in sys.argv[1:]]' "$STUB_STATE/seed/user-data" "$STUB_STATE/seed/network-config" && ok "YAML parses" || bad "YAML parses"
else
  printf '  skip PyYAML is not installed (cloud-init schema was checked by hand)\n'
fi

echo
if [ "$fails" = 0 ]; then echo "All $total checks passed."; else echo "$fails of $total checks FAILED."; exit 1; fi
