#!/usr/bin/env bash
# On main: put every web box back on the release before the live one, or let them follow
# `release` again (#903 item b). main holds ssh to the boxes; their addresses come from the
# Hetzner API at run time, as in ship-logs-from-main.sh.
#
#   rollback-all.sh status           # each box: live release, hold, built releases
#   rollback-all.sh rollback [sha]   # every box to one release, then held there
#   rollback-all.sh resume           # holds off; each box's timer follows `release` within 5 min
#
# Who runs it: a person or a session on main, when a release is bad for readers of /book.
# How it fails: before any box is touched it checks that EVERY box has the release built
# (a rollback never builds, so it needs neither GitHub nor npm). If one box lacks it, nothing
# changes anywhere. Boxes go one after the other, so one box is always whole; if a box's roll
# fails the run stops there and says which box is on what.
#
# What it does not do: Vercel. Every page outside /book is still Vercel's, on the release the
# boxes were just taken off. Roll that back in Vercel (`npx vercel rollback`), and stop the next
# release window from putting the bad commit back (revert it on main first).
#
# Env: SL_WEB_BOXES (default "sl-web-2 sl-web-3"), HCLOUD_TOKEN (or /root/.hcloud.env).
# Tests replace the ssh hop: SSH_BOX is a command that takes <box> and the remote command.
set -uo pipefail
BOXES="${SL_WEB_BOXES:-sl-web-2 sl-web-3}"
SSHO=(-o BatchMode=yes -o ConnectTimeout=8 -o ServerAliveInterval=5)
[ -n "${HCLOUD_TOKEN:-}" ] || { set -a; . /root/.hcloud.env 2>/dev/null; set +a; }
addr() { curl -s -m 20 -H "Authorization: Bearer ${HCLOUD_TOKEN:-}" "https://api.hetzner.cloud/v1/servers?name=$1" </dev/null \
  | python3 -c 'import json,sys;print(json.load(sys.stdin)["servers"][0]["public_net"]["ipv4"]["ip"])' 2>/dev/null; }
onbox() {
  local box="$1"; shift
  if [ -n "${SSH_BOX:-}" ]; then $SSH_BOX "$box" "$*"; return; fi
  local a; a=$(addr "$box"); [ -n "$a" ] || { echo "$box: no address from the Hetzner API" >&2; return 1; }
  ssh "${SSHO[@]}" "root@$a" "$*" </dev/null
}
field() { sed -n "s/^$1: //p"; }

case "${1:-}" in
  status)
    rc=0
    for b in $BOXES; do echo "== $b"; onbox "$b" sl-web-deploy --status || { echo "$b: could not be read" >&2; rc=1; }; done
    exit $rc ;;
  resume)
    rc=0
    for b in $BOXES; do echo "== $b"; onbox "$b" sl-web-deploy --resume || { echo "$b: resume failed" >&2; rc=1; }; done
    echo "Each box builds and rolls what \`release\` points at within 5 minutes. Check: $0 status"
    exit $rc ;;
  rollback)
    TO="${2:-}"
    declare -A ST
    for b in $BOXES; do
      ST[$b]="$(onbox "$b" sl-web-deploy --status)" || { echo "$b: could not be read; nothing changed on any box" >&2; exit 1; }
    done
    if [ -z "$TO" ]; then
      first="${BOXES%% *}"
      live="$(echo "${ST[$first]}" | field live)"
      TO="$(echo "${ST[$first]}" | field built | tr ' ' '\n' | grep -v -x -e "$live" -e '' | head -1 || true)"
      [ -n "$TO" ] || { echo "$first has no built release other than the live one ($live); nothing changed" >&2; exit 1; }
    fi
    for b in $BOXES; do
      echo "${ST[$b]}" | field built | tr ' ' '\n' | grep -q -x "$TO" \
        || { echo "$b has not built $TO (built: $(echo "${ST[$b]}" | field built)); nothing changed on any box" >&2; exit 1; }
    done
    for b in $BOXES; do
      echo "== $b: $(echo "${ST[$b]}" | field live) -> $TO"
      onbox "$b" sl-web-deploy --rollback "$TO" || { echo "$b: the roll FAILED; boxes after it were not touched. Read: $0 status" >&2; exit 1; }
    done
    echo "Every box is on $TO and held. Vercel was not touched (see this script's header). To follow release again: $0 resume"
    ;;
  *) sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2 ;;
esac
