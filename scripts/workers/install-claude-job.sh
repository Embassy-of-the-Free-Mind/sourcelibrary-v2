#!/usr/bin/env bash
# Put the repo's job wrapper in place on a job host: scripts/workers/claude-job.sh -> /root/bin/claude-job.sh (#6358).
# Runs after every pull (main box: auto-pull.sh; guest hosts: a crontab line after the hourly ff-pull), and does
# nothing when the installed file is already this one.
#
# Atomic on purpose: a new file is written beside the target and renamed over it. bash reads a running
# script incrementally, and live jobs are executing the installed wrapper for hours, so editing or
# overwriting it in place changes the script under them. A rename leaves them on the old file.
# The wrapper is copied, not symlinked into the checkout: a checkout can be dirty or mid-rebase.
#
#   install-claude-job.sh [target]     default target /root/bin/claude-job.sh
# Also installs box-rpc.sh and box.sh beside it (the box mesh, #6360), and the pace guard where it is installed.
# Keeps <target>.bak-6358 (the last hand-maintained wrapper, written once) and <target>.prev (the one before this install).
set -u
here=$(cd "$(dirname "$0")" && pwd)
say() { echo "[install-claude-job] $(date -u +%FT%TZ) $*"; }
# The box mesh (#6360) installs the same way: box-rpc.sh is the forced command other boxes' keys run,
# box.sh the client. Each goes to /root/bin/<name> beside the wrapper.
install_one() {  # $1 file in this directory, $2 target path
  local src="$here/$1" dst="$2"
  [ -f "$src" ] || { say "no $src"; return 1; }
  if cmp -s "$src" "$dst"; then [ -f "$dst.commit" ] || git -C "$here" log -1 --format=%h -- "$1" > "$dst.commit" 2>/dev/null; return 0; fi
  case "$src" in
    *.py) python3 -c 'import ast,sys; ast.parse(open(sys.argv[1]).read())' "$src" || { say "REFUSED: $src does not parse"; return 1; } ;;
    *) bash -n "$src" || { say "REFUSED: $src does not parse"; return 1; } ;;
  esac
  # Install only what is committed: a half-edited script in a dirty checkout must not reach live jobs.
  if [ -z "${INSTALL_UNCOMMITTED:-}" ] && [ -n "$(git -C "$here" status --porcelain -- "$1" 2>&1)" ]; then
    say "REFUSED: $src is not the committed file (INSTALL_UNCOMMITTED=1 to install it anyway)"; return 1
  fi
  mkdir -p "$(dirname "$dst")"
  if [ -f "$dst" ]; then
    [ "$1" = claude-job.sh ] && { [ -e "$dst.bak-6358" ] || cp -p "$dst" "$dst.bak-6358"; }
    cp -p "$dst" "$dst.prev"
  fi
  local tmp="$dst.new.$$" c
  cp "$src" "$tmp" && chmod 755 "$tmp" && mv -f "$tmp" "$dst" || { rm -f "$tmp"; say "FAILED to write $dst"; return 1; }
  c=$(git -C "$here" log -1 --format=%h -- "$1" 2>/dev/null); echo "$c" > "$dst.commit"
  say "installed $c -> $dst (previous kept as $dst.prev)"
}
dst="${1:-/root/bin/claude-job.sh}"; bin=$(dirname "$dst"); rc=0
install_one claude-job.sh "$dst" || rc=1
install_one box-rpc.sh "$bin/box-rpc.sh" || rc=1
install_one box.sh "$bin/box.sh" || rc=1
install_one claude-login-read.py "$bin/claude-login-read.py" || rc=1   # the per-box Claude login reader box-rpc.sh `usage` runs (v3#945)
install_one job-ledger.sh "$bin/job-ledger.sh" || rc=1   # the job ledger (#8606)
install_one ssh-login-watch.sh "$bin/ssh-login-watch.sh" || rc=1   # SSH login alarm + copies to the other boxes (#2343); `ssh-login-watch.sh install` sets up its units
install_one situation.sh "$bin/situation" || rc=1         # one-read briefing of every box (scripts/maintenance/situation.mjs)
node "$here/lanes-crontab.mjs" --check 2>&1 || true   # the lane table (#70): CHECK ONLY. Logs what this box's crontab block would change; writes nothing
# agent-guard (#8614): project rules + a redacted log of every Claude tool call, as a PreToolUse hook in each Claude
# config dir on the box. Shadow mode unless /etc/agent-guard.mode says enforce. `install` is idempotent.
install_one agent-guard.py "$bin/agent-guard.py" && python3 "$bin/agent-guard.py" install || rc=1
# Remote Control launchers (2026-11-09): the always-on server (claude-rc.sh, started by cron where wanted)
# and phone-visible agent jobs (claude-rc-job.sh). Installing them starts nothing.
install_one claude-rc.sh "$bin/claude-rc.sh" || rc=1
install_one claude-rc-job.sh "$bin/claude-rc-job.sh" || rc=1
# The phone-session workspace's instructions (claude-rc.sh runs its servers in /root/work). Not a script, so plain copy.
mkdir -p /root/work && { cmp -s "$here/claude-rc-workspace.md" /root/work/CLAUDE.md || cp "$here/claude-rc-workspace.md" /root/work/CLAUDE.md; }
# The Claude pace guard (#7869), only where it is already the box's `claude` (claude-pace-guard.sh --install made
# the link): it was hand-copied once on 2026-10-27 and never updated, so a fix to it reached no box.
[ "$(readlink /usr/local/bin/claude 2>/dev/null)" = /root/claude-pace/claude-pace-guard.sh ] && \
  { install_one claude-pace-guard.sh /root/claude-pace/claude-pace-guard.sh || rc=1; }
# agy-guard (#7075), only where `agy-guard.sh --install` has already put it: until v3 #70 it reached a box by hand,
# so a merged change to it reached none. The copy is what /usr/local/bin/agy and the PATH line point at.
[ -f /root/bin/agy-guard/agy ] && { install_one agy-guard.sh /root/bin/agy-guard/agy || rc=1; }
[ "$(hostname)" = gex45-1 ] && { install_one gpu-queue.sh "$bin/gpu-queue.sh" || rc=1; }  # GPU task queue, gex45 only (#6871)
exit $rc
