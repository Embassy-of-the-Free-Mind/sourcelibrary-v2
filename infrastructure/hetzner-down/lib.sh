#!/bin/bash
# Shared by the laptop-side scripts of the Hetzner-is-down kit (runbook: infrastructure/hetzner-down.md). Sourced, not run.
# PRIOR ART: none on the laptop side. infrastructure/mongo-selfhost/backup/common.sh and postgres-selfhost/backup/
# setup-repo.sh read their keys from files on Hetzner boxes; in this outage those boxes are gone, so every secret here
# comes from the offline recovery bundle. First run as the 2026-12-09 drill (v3 #902).
#
#   BUNDLE  the DECRYPTED recovery bundle: lines NAME<TAB>base64 (how to decrypt it: the private ops repo,
#           security/recovery/README.md, "To recover"). Keep it in a directory only you can read; delete it afterwards.
#   WORK    a private scratch directory (chmod 700). The box's ids, its one-off ssh key and known_hosts live there.
# No secret is printed, and none goes on a command line (ps shows argv): values travel by pipe or header file.
: "${BUNDLE:?set BUNDLE to the decrypted recovery bundle file}"
: "${WORK:?set WORK to a private scratch directory (chmod 700)}"
[ -r "$BUNDLE" ] || { echo "cannot read $BUNDLE" >&2; exit 1; }
mkdir -p "$WORK" && chmod 700 "$WORK"
bget() { # bget NAME -> the raw value on stdout. Pipe it; never let it reach the terminal.
  local v; v=$(awk -F'\t' -v k="$1" '$1==k{print $2}' "$BUNDLE")
  [ -n "$v" ] || { echo "the bundle has no $1" >&2; return 1; }
  printf '%s' "$v" | base64 -d; }
scwapi() { # scwapi METHOD PATH [json body]: the Scaleway API with the bundle's account key
  local m="$1" p="$2" b="${3:-}"
  if [ -n "$b" ]; then
    curl -sS -m 60 -X "$m" -H @<(printf 'X-Auth-Token: %s' "$(bget SCALEWAY_SECRET_KEY)") -H 'Content-Type: application/json' -d "$b" "https://api.scaleway.com$p"
  else
    curl -sS -m 60 -X "$m" -H @<(printf 'X-Auth-Token: %s' "$(bget SCALEWAY_SECRET_KEY)") "https://api.scaleway.com$p"
  fi; }
scwcode() { # scwcode METHOD PATH -> the HTTP status only (404 = gone)
  curl -sS -m 60 -o /dev/null -w '%{http_code}' -X "$1" -H @<(printf 'X-Auth-Token: %s' "$(bget SCALEWAY_SECRET_KEY)") "https://api.scaleway.com$2"; }
sshbox() { # sshbox <command>: ssh to the rescue box with its one-off key. ControlPath=none: no shared connection.
  # shellcheck disable=SC1091
  . "$WORK/ids.env"
  ssh -i "$WORK/id_rescue" -o IdentitiesOnly=yes -o ControlPath=none -o BatchMode=yes -o ConnectTimeout=15 \
    -o ServerAliveInterval=30 -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$WORK/known_hosts" "root@$IP" "$@"; }
stamp() { echo "$(date -u +%FT%TZ) $*" | tee -a "$WORK/timings.log"; }
