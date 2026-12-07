#!/bin/bash
# PRIOR ART: scripts/workers/install-claude-job.sh copies one repo file onto a box; nothing installed the runner units'
# settings (they were set up by hand from the runner's svc.sh template). Box set-up files: infrastructure/systemd/.
#
# Install the v3#952 runner settings on this box (run as root, from a checkout of the repo):
#   install.sh files                 copy reap.sh and job-completed.sh to /usr/local/lib/sl-ci-runner/ and start the
#                                    5-minute idle reaper timer. Touches no runner.
#   install.sh unit <unit>           ONE runner: refuses while it runs a job (Runner.Worker in its cgroup, or busy at
#                                    GitHub) or while another runner on this box is offline at GitHub. Keeps the unit's
#                                    current settings in <unit>.d/ci-runner-952.previous, writes
#                                    <unit>.d/ci-runner-952.conf from infrastructure/systemd/ci-runner/<box>.conf,
#                                    restarts the unit and waits until GitHub lists it online again.
#   install.sh revert <unit>         put the unit back: remove the drop-in, daemon-reload, restart (refuses while busy).
#   install.sh status                each runner unit: drop-in or not, KillMode, MemoryMax, OOMPolicy, hook, GitHub state.
#   install.sh register <N>          a NEW runner <box>-<N> (v3#1121): creates the unprivileged `gha` account if missing
#                                    (no sudo, docker or adm group; refuses if it is in one), unpacks the pinned runner
#                                    release (sha256 checked) in /home/gha/runner-<N>, registers it with labels
#                                    self-hosted,sl + the arch label, installs its unit with svc.sh, writes the drop-in
#                                    and starts it. Reads the registration token on STDIN (never argv, never printed):
#                                      gh api -X POST repos/<repo>/actions/runners/registration-token --jq .token \
#                                        | ssh <box> '<checkout>/scripts/workers/ci-runner/install.sh register 1'
#                                    Run `install.sh files` first. Needs no gh login on the box.
# Options: --box=<cloudlayer|gex45|l7a|sl-web-4> (default from hostname), --force (unit/revert: skip the idle and online checks).
# The one-command put-back without this checkout:
#   rm /etc/systemd/system/<unit>.d/ci-runner-952.conf && systemctl daemon-reload && systemctl restart <unit>
set -u
HERE=$(cd "$(dirname "$(readlink -f "$0")")" && pwd)
REPO_ROOT=$(cd "$HERE/../../.." && pwd)
REPO=${CI_RUNNER_REPO:-Embassy-of-the-Free-Mind/sourcelibrary-v3}
LIB=/usr/local/lib/sl-ci-runner
NAME=ci-runner-952
case "$(hostname)" in earthai-live) BOX=cloudlayer ;; earthai-l7a) BOX=l7a ;; gex45*) BOX=gex45 ;; *) BOX=$(hostname) ;; esac
CMD=${1:-}; shift || true
UNIT=""; FORCE=0
for a in "$@"; do case "$a" in --box=*) BOX=${a#--box=} ;; --force) FORCE=1 ;; -*) echo "unknown option $a" >&2; exit 2 ;; *) UNIT=$a ;; esac; done
die() { echo "install.sh: $*" >&2; exit 1; }
# register: the runner release unpacked for a new runner (it updates itself afterwards). From the release notes of
# https://github.com/actions/runner/releases/tag/v2.338.2 (2026-11-26).
RUNNER_VERSION=2.338.2
RUNNER_SHA_ARM64=670adb2f268fe21dcbb58b3db0e0aa9d5b3bddfe2c651481336e561ff86de945
RUNNER_SHA_X64=baebf204307bac6193480852732f0aba2ae97b6c5597c244f4d5558390147c40
[ "$(id -u)" = 0 ] || die "run as root"

runner_name() {  # unit -> the runner's name at GitHub, from its .runner file
  local wd; wd=$(systemctl show -p WorkingDirectory --value "$1")
  sed 's/^\xEF\xBB\xBF//' "$wd/.runner" 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin)["agentName"])' 2>/dev/null
}
gh_runners() { gh api --paginate "repos/$REPO/actions/runners?per_page=100" --jq '.runners[] | "\(.name) \(.status) \(.busy)"' 2>/dev/null; }
worker_in() {  # unit -> pid of a Runner.Worker in its cgroup, if any
  local cg p; cg=$(systemctl show -p ControlGroup --value "$1"); [ -n "$cg" ] || return 1
  for p in $(find "/sys/fs/cgroup$cg" -name cgroup.procs -exec cat {} + 2>/dev/null); do
    [ "$(cat /proc/$p/comm 2>/dev/null)" = Runner.Worker ] && { echo "$p"; return 0; }
  done; return 1
}
units() { systemctl list-units --all --plain --no-legend 'actions.runner.*.service' | awk '{print $1}'; }
idle_checks() {  # $1 unit: 0 if it is idle and every other runner on this box is online
  local u=$1 name list w
  [ $FORCE = 1 ] && return 0
  w=$(worker_in "$u") && { echo "busy: $u runs a job (Runner.Worker $w)"; return 1; }
  name=$(runner_name "$u"); [ -n "$name" ] || { echo "cannot read the runner name of $u"; return 1; }
  list=$(gh_runners) || true; [ -n "$list" ] || { echo "cannot read the runner list at GitHub (gh)"; return 1; }
  echo "$list" | grep -q "^$name online false$" || { echo "not idle at GitHub: $(echo "$list" | grep "^$name " || echo "$name not listed")"; return 1; }
  for o in $(units); do
    [ "$o" = "$u" ] && continue
    on=$(runner_name "$o"); [ -n "$on" ] || continue
    echo "$list" | grep -q "^$on online " || { echo "another runner here is not online at GitHub ($on): not taking a second one down"; return 1; }
  done
  w=$(worker_in "$u") && { echo "busy: $u took a job just now"; return 1; }
  return 0
}
restart_and_wait() {  # $1 unit
  local u=$1 name i st
  systemctl daemon-reload
  systemctl restart "$u" || { systemctl kill -s KILL --kill-whom=all "$u"; systemctl reset-failed "$u"; systemctl start "$u"; }
  name=$(runner_name "$u")
  for i in $(seq 1 24); do
    sleep 5
    st=$(gh_runners | awk -v n="$name" '$1==n {print $2}')
    [ "$st" = online ] && { echo "$name online at GitHub after $((i*5)) s"; return 0; }
  done
  echo "WARNING: $name not online at GitHub 120 s after the restart (state: ${st:-unknown})"; return 1
}

case "$CMD" in
  files)
    install -d -m 755 "$LIB"
    install -m 755 "$HERE/reap.sh" "$HERE/job-completed.sh" "$LIB/"
    install -m 644 "$REPO_ROOT/infrastructure/systemd/ci-runner/sl-ci-runner-reap.service" "$REPO_ROOT/infrastructure/systemd/ci-runner/sl-ci-runner-reap.timer" /etc/systemd/system/
    # A box whose drop-in puts the runners in their own slice (sl-web-4) gets that slice's file too.
    sl=$(sed -n 's/^Slice=//p' "$REPO_ROOT/infrastructure/systemd/ci-runner/$BOX.conf" 2>/dev/null)
    if [ -n "$sl" ]; then
      [ -f "$REPO_ROOT/infrastructure/systemd/ci-runner/$sl" ] || die "$BOX.conf names $sl, which is not in infrastructure/systemd/ci-runner/"
      install -m 644 "$REPO_ROOT/infrastructure/systemd/ci-runner/$sl" /etc/systemd/system/; echo "installed /etc/systemd/system/$sl"
    fi
    systemctl daemon-reload && systemctl enable --now sl-ci-runner-reap.timer
    echo "installed $LIB/{reap.sh,job-completed.sh} and sl-ci-runner-reap.timer (commit $(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null))"
    systemctl list-timers sl-ci-runner-reap.timer --no-pager | sed -n 1,2p ;;
  unit)
    [ -n "$UNIT" ] || die "usage: install.sh unit <unit>"
    src="$REPO_ROOT/infrastructure/systemd/ci-runner/$BOX.conf"; [ -f "$src" ] || die "no drop-in for box $BOX ($src)"
    [ -x "$LIB/job-completed.sh" ] || die "run 'install.sh files' first"
    systemctl cat "$UNIT" >/dev/null 2>&1 || die "no unit $UNIT"
    why=$(idle_checks "$UNIT") || die "refused: $why"
    d=/etc/systemd/system/$UNIT.d; mkdir -p "$d"
    [ -f "$d/$NAME.previous" ] || { echo "# $UNIT before v3#952 ($(date -u +%FT%TZ)); put back: install.sh revert $UNIT"
      systemctl show "$UNIT" -p KillMode,MemoryMax,MemorySwapMax,MemoryHigh,OOMPolicy,Restart,RestartUSec,Environment,DropInPaths
      echo "# systemctl cat:"; systemctl cat "$UNIT" | sed 's/^/#   /'; } > "$d/$NAME.previous"
    install -m 644 "$src" "$d/$NAME.conf"
    echo "wrote $d/$NAME.conf (previous settings: $d/$NAME.previous); restarting $UNIT"
    restart_and_wait "$UNIT"
    systemctl show "$UNIT" -p KillMode,MemoryMax,MemorySwapMax,OOMPolicy,Restart -p ActiveState | tr '\n' ' '; echo ;;
  revert)
    [ -n "$UNIT" ] || die "usage: install.sh revert <unit>"
    d=/etc/systemd/system/$UNIT.d; [ -f "$d/$NAME.conf" ] || die "$UNIT has no $NAME.conf"
    why=$(idle_checks "$UNIT") || die "refused: $why (--force to revert anyway)"
    rm -f "$d/$NAME.conf"; echo "removed $d/$NAME.conf; restarting $UNIT"
    restart_and_wait "$UNIT" ;;
  status)
    list=$(gh_runners)
    for u in $(units); do
      name=$(runner_name "$u"); d=/etc/systemd/system/$u.d
      hook=$(tr '\0' '\n' < /proc/$(pgrep -f -o "$(systemctl show -p WorkingDirectory --value "$u")/bin/Runner.Listener" || echo 0)/environ 2>/dev/null | grep -c ACTIONS_RUNNER_HOOK_JOB_COMPLETED)
      printf '%-14s %-8s %s hook-in-listener=%s github=%s\n' "$name" "$( [ -f "$d/$NAME.conf" ] && echo dropin || echo none )" \
        "$(systemctl show "$u" -p KillMode,MemoryMax,OOMPolicy,MemoryCurrent | tr '\n' ' ')" "${hook:-0}" "$(echo "$list" | awk -v n="$name" '$1==n {print $2 (($3=="true")?"/busy":"/idle")}')"
    done
    systemctl is-active sl-ci-runner-reap.timer >/dev/null 2>&1 && echo "reaper timer: active" || echo "reaper timer: NOT installed" ;;
  register)
    N=$UNIT; case "$N" in ''|*[!0-9]*) die "usage: <token on stdin> install.sh register <N>" ;; esac
    [ -f "$REPO_ROOT/infrastructure/systemd/ci-runner/$BOX.conf" ] || die "no drop-in for box $BOX"
    [ -x "$LIB/job-completed.sh" ] || die "run 'install.sh files' first"
    [ -t 0 ] && die "the registration token goes on stdin"
    read -r TOKEN; [ -n "$TOKEN" ] || die "no registration token on stdin"
    case "$(uname -m)" in aarch64) ARCH=arm64; SHA=$RUNNER_SHA_ARM64 ;; x86_64) ARCH=x64; SHA=$RUNNER_SHA_X64 ;; *) die "arch $(uname -m)" ;; esac
    id gha >/dev/null 2>&1 || useradd --create-home --shell /bin/bash --user-group gha || die "useradd gha failed"
    for g in sudo admin wheel docker adm lxd; do id -nG gha | tr ' ' '\n' | grep -qx "$g" && die "gha is in group $g: not a CI account"; done
    chmod 750 /home/gha
    D=/home/gha/runner-$N; NAME_N=$BOX-$N
    [ -f "$D/.runner" ] && die "$D is already registered"
    T=/var/tmp/actions-runner-linux-$ARCH-$RUNNER_VERSION.tar.gz
    [ -s "$T" ] || curl -fsSL -o "$T" "https://github.com/actions/runner/releases/download/v$RUNNER_VERSION/actions-runner-linux-$ARCH-$RUNNER_VERSION.tar.gz" || die "download failed"
    echo "$SHA  $T" | sha256sum -c --quiet - || { rm -f "$T"; die "sha256 mismatch on $T"; }
    install -d -o gha -g gha -m 750 "$D"; runuser -u gha -- tar -xzf "$T" -C "$D" || die "unpack failed"
    "$D/bin/installdependencies.sh" >/dev/null || die "installdependencies.sh failed"
    # The runner reads ACTIONS_RUNNER_INPUT_<ARG> for any config.sh argument: the token stays out of argv (ps).
    # No --replace: a name that already exists at GitHub (a wrong --box, a reused N) fails here instead of taking over a live runner.
    (cd "$D" && ACTIONS_RUNNER_INPUT_TOKEN=$TOKEN runuser -u gha -w ACTIONS_RUNNER_INPUT_TOKEN -- ./config.sh --unattended \
      --url "https://github.com/$REPO" --name "$NAME_N" --labels sl --work _work) >/dev/null || die "config.sh failed for $NAME_N"
    unset TOKEN
    (cd "$D" && ./svc.sh install gha >/dev/null) || die "svc.sh install failed"
    u=$(cat "$D/.service"); d=/etc/systemd/system/$u.d; mkdir -p "$d"
    { echo "# $u as svc.sh wrote it ($(date -u +%FT%TZ)); put back: install.sh revert $u"; systemctl cat "$u" | sed 's/^/#   /'; } > "$d/$NAME.previous"
    install -m 644 "$REPO_ROOT/infrastructure/systemd/ci-runner/$BOX.conf" "$d/$NAME.conf"
    systemctl daemon-reload; systemctl enable --now "$u" >/dev/null 2>&1 || die "could not start $u"
    sleep 5; echo "registered $NAME_N as $u: $(systemctl show "$u" -p ActiveState,User,Slice,MemoryMax,KillMode | tr '\n' ' ')" ;;
  *) sed -n 2,30p "$0"; exit 2 ;;
esac
