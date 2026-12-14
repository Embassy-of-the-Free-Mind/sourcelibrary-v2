#!/usr/bin/env bash
# sl-ssh — one way into every machine in infrastructure/machines.json, by its name (v3 #2154).
#
# PRIOR ART: scripts/workers/box.sh — reaches only the four job boxes, and only as the mesh's forced command
#   (box-rpc.sh verbs), never a shell. infrastructure/web-box/rollback-all.sh, ship-logs-from-main.sh and
#   scripts/audit/db/lib/targets.mjs each carry their own `addr()` (Hetzner API by name) for their own boxes.
#   scripts/maintenance/machines-heartbeat.mjs ssh's a fixed probe only. None of them took a machine name and
#   gave a shell, from the laptop as well as from main; this is that one entry point, for the session on duty.
#
#   sl-ssh.sh <name> [command ...]     a shell on <name>, or run the command there (stdin passes through; the
#                                      words are joined and run by the far shell, as with plain ssh)
#   sl-ssh.sh list                     every machine: canonical name, provider, how it is reached from HERE
#   sl-ssh.sh check [name ...]         reach each one (`true`), print ok/FAIL and the time; exit 1 on any FAIL
#   sl-ssh.sh tunnel <name> <local-port> [remote-port]
#                                      forward 127.0.0.1:<local-port> on main to the box's loopback (default the
#                                      same port; MongoDB 27017, Postgres 5432); main only; Ctrl-C closes it
#
# <name> is the row's name or any alias (sl-db-2, clawdbot, earthai-live, gex45-1 ...). Routes, by where you are:
#   on main      Hetzner Cloud boxes: their address from the Hetzner API at run time (HCLOUD_TOKEN, /root/.hcloud.env),
#                looked up by the row's provider_id, so nothing is stored here. gex45: box.sh's table. Storage boxes:
#                port 23 with the account in /root/.storage-box-masters*.env (a restricted shell: ls, df, md5sum...).
#                cloudlayer and l7a are earthlove's boxes: main reaches them through the mesh only (box.sh verbs).
#   elsewhere    (the laptop) the four job boxes directly, as box.sh lists them; every other box through main,
#                by running this same script on main (the web, database and Postgres boxes take ssh from main only).
# Every hop: BatchMode, ConnectTimeout=8, keepalives, ControlPath=none (a stale multiplexed master never answers
# for a dead box), and three tries with backoff on a connection failure (exit 255): main drops new ssh
# connections under load (v3 #2154), and one retry is usually enough. Addresses are never printed by this script.
#
# A job on a box uses box.sh verbs for routine work (JOB-HOSTS.md, "the mesh verbs, not a root ssh"); this is for
# reading a box that is not in the mesh, and for incidents (infrastructure/INCIDENTS.md).
set -u
here=$(dirname "$(readlink -f "$0")")
REG=""
for f in "${SL_MACHINES_JSON:-}" "$here/../../infrastructure/machines.json" /root/sourcelibrary/infrastructure/machines.json; do
  [ -n "$f" ] && [ -f "$f" ] && { REG=$f; break; }
done
[ -n "$REG" ] || { echo "sl-ssh: no infrastructure/machines.json (set SL_MACHINES_JSON)" >&2; exit 2; }
BOXSH=""
for f in "$here/box.sh" /root/bin/box.sh /root/sourcelibrary/scripts/workers/box.sh; do [ -f "$f" ] && { BOXSH=$f; break; }; done
MAIN_SCRIPT=${SL_SSH_MAIN_SCRIPT:-/root/sourcelibrary/scripts/workers/sl-ssh.sh}
SSHO=(-o BatchMode=yes -o ConnectTimeout=8 -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o ControlPath=none -o ControlMaster=no)
BACKOFF=${SL_SSH_BACKOFF:-3}          # seconds; tries wait BACKOFF, then 2*BACKOFF
MESH_ONLY_FROM_MAIN="cloudlayer l7a"   # main's root key is refused there (the earthlove boxes take the mesh key only)

die() { echo "sl-ssh: $*" >&2; exit 2; }

# The row for a name or alias: "name provider provider_name provider_id" (one line), or nothing.
row() {
  python3 - "$REG" "$1" <<'PY'
import json, sys
reg, want = json.load(open(sys.argv[1])), sys.argv[2].lower()
for m in reg["machines"]:
    if want in [n.lower() for n in [m["name"], m.get("provider_name") or "", *m.get("aliases", [])] if n]:
        print(m["name"], m["provider"], m.get("provider_name") or "-", m.get("provider_id") or "-"); break
PY
}
names() { python3 -c 'import json,sys; [print(m["name"], m["provider"], m["project"]) for m in json.load(open(sys.argv[1]))["machines"]]' "$REG"; }

# The four job boxes' addresses live in box.sh (the public mirror scrubs exactly that table).
jobbox_ip() {
  [ -n "$BOXSH" ] || return 1
  sed -n 's/^BOXES="\(.*\)"/\1/p' "$BOXSH" | tr ' ' '\n' | sed -n "s/^$1=//p" | head -1
}
on_main() {
  [ "$(hostname)" = clawdbot ] && return 0
  local ip; ip=$(jobbox_ip main) || return 1
  [ -n "$ip" ] && case " $(hostname -I 2>/dev/null) " in *" $ip "*) return 0 ;; esac; return 1
}
hcloud_token() {
  [ -n "${HCLOUD_TOKEN:-}" ] && return 0
  [ -r /root/.hcloud.env ] && { set -a; . /root/.hcloud.env; set +a; }
  [ -n "${HCLOUD_TOKEN:-}" ]
}
hcloud_ip() {  # by provider id; the address goes to stdout for the caller only
  # The token goes in by a file descriptor, never in argv (where `ps` shows it to every user on the box).
  curl -s -m 20 -H @<(printf 'Authorization: Bearer %s\n' "$HCLOUD_TOKEN") "https://api.hetzner.cloud/v1/servers/$1" </dev/null \
    | python3 -c 'import json,sys; print(json.load(sys.stdin)["server"]["public_net"]["ipv4"]["ip"])' 2>/dev/null
}

# How <canonical name> is reached from here: prints one word (local|direct|storagebox|via-main|mesh-only|none) and a note.
route() {
  local name=$1 prov=$2
  if on_main; then
    [ "$name" = main ] && { echo "local this box"; return; }
    case " $MESH_ONLY_FROM_MAIN " in *" $name "*) echo "mesh-only main has no root key there: use box.sh $name health|where|tail|ls, or the laptop"; return ;; esac
    case "$prov" in
      hetzner-cloud) hcloud_token && echo "direct address from the Hetzner API" || echo "none no HCLOUD_TOKEN (/root/.hcloud.env)" ;;
      hetzner-robot) [ -n "$(jobbox_ip "$name")" ] && echo "direct address from box.sh" || echo "none not in box.sh" ;;
      hetzner-storage-box) echo "storagebox port 23, restricted shell (ls, df, md5sum, du)" ;;
      *) echo "none $prov: not reached from our boxes (its own project's tooling)" ;;
    esac
  else
    [ -n "$(jobbox_ip "$name")" ] && { echo "direct job box, address from box.sh"; return; }
    case "$prov" in
      hetzner-cloud|hetzner-storage-box) echo "via-main runs sl-ssh on main (these boxes take ssh from main only)" ;;
      *) echo "none $prov: not reached from our boxes" ;;
    esac
  fi
}

# ssh with retries on a connection failure (255). Args: target, then ssh args after the options.
ssh_retry() {
  local try rc=255 extra=()
  [ -t 0 ] && [ -t 1 ] && extra=(-t)
  for try in 1 2 3; do
    ssh "${SSHO[@]}" ${extra[@]+"${extra[@]}"} "$@"; rc=$?  # bash 3.2 (macOS) calls an empty "${a[@]}" unbound under set -u
    [ $rc -ne 255 ] && return $rc
    [ $try -lt 3 ] && { echo "sl-ssh: connection failed (try $try of 3); retrying in $((try * BACKOFF)) s" >&2; sleep $((try * BACKOFF)); }
  done
  return $rc
}

go() {  # $1 name, rest command
  local want=$1; shift
  local r; r=$(row "$want"); [ -n "$r" ] || die "no machine named $want in $(basename "$REG") (sl-ssh.sh list)"
  set -- $r "$@"; local name=$1 prov=$2 pid=$4; shift 4
  local rt how; rt=$(route "$name" "$prov"); how=${rt%% *}
  case "$how" in
    local) if [ $# -gt 0 ]; then bash -c "$*"; else exec bash -l; fi ;;
    direct)
      local ip
      if [ "$prov" = hetzner-cloud ] && on_main; then hcloud_token && ip=$(hcloud_ip "$pid"); else ip=$(jobbox_ip "$name"); fi
      [ -n "$ip" ] || die "$name: no address (Hetzner API or box.sh)"
      ssh_retry "root@$ip" ${1+"$*"} 2> >(sed "s/$ip/<addr>/g" >&2) ;;
    storagebox)
      local f=/root/.storage-box-masters.env; [ "$name" = sl-masters-1 ] || f="/root/.storage-box-masters-${name##*-}.env"
      [ -r "$f" ] || die "$name: no account file $f"
      ( set -a; . "$f"; set +a; ssh_retry -p 23 "$STORAGE_BOX_MASTERS_USER@$STORAGE_BOX_MASTERS_HOST" ${1+"$*"} ) ;;
    via-main)
      local ip; ip=$(jobbox_ip main); [ -n "$ip" ] || die "no address for main in box.sh"
      # One quoting for main's shell: the script there gets the command as ONE argument and hands it on as ssh would.
      ssh_retry "root@$ip" "$MAIN_SCRIPT" "$(printf '%q' "$name")" ${1+"$(printf '%q' "$*")"} ;;
    *) die "$name: ${rt#* }" ;;
  esac
}

case "${1:-}" in
  ""|-h|--help) sed -n '2,29p' "$0"; exit 2 ;;
  list)
    printf '%-20s %-20s %-12s %-10s %s\n' NAME PROVIDER PROJECT ROUTE NOTE
    names | while read -r n p proj; do rt=$(route "$n" "$p"); printf '%-20s %-20s %-12s %-10s %s\n' "$n" "$p" "$proj" "${rt%% *}" "${rt#* }"; done ;;
  check)
    shift; [ $# -gt 0 ] && set -- "$@" || set -- $(names | awk '$3 == "sourcelibrary" || $1 == "small-web-1" { print $1 }')
    bad=0
    for n in "$@"; do
      r=$(row "$n"); [ -n "$r" ] || { printf '%-14s FAIL  not in machines.json\n' "$n"; bad=1; continue; }
      p=$(echo "$r" | cut -d' ' -f2); rt=$(route "$(echo "$r" | cut -d' ' -f1)" "$p")
      case "${rt%% *}" in mesh-only|none) printf '%-14s skip  %s\n' "$n" "${rt#* }"; continue ;; esac
      t0=$(date +%s%N)
      c='echo "$(hostname) load $(cut -d" " -f1-3 /proc/loadavg) up $(cut -d. -f1 /proc/uptime)s"'
      [ "${rt%% *}" = storagebox ] && c='df -h .'
      out=$(go "$n" "$c" </dev/null 2>&1 | tail -1)
      [ "${rt%% *}" = storagebox ] && out=$(echo "$out" | awk '{ print "size", $2, "used", $3, "avail", $4, $5 }')  # the first field is the account
      ms=$(( ($(date +%s%N) - t0) / 1000000 ))
      if [ -n "$out" ] && ! echo "$out" | grep -q -E '^sl-ssh:|Permission denied|timed out|refused|No route'; then printf '%-14s ok    %5d ms  %s\n' "$n" "$ms" "$out"
      else printf '%-14s FAIL  %5d ms  %s\n' "$n" "$ms" "$out"; bad=1; fi
    done; exit $bad ;;
  tunnel)
    [ $# -ge 3 ] || die "usage: sl-ssh.sh tunnel <name> <local-port> [remote-port]"
    on_main || die "tunnel runs on main (the database boxes take ssh from main only)"
    r=$(row "$2"); [ -n "$r" ] || die "no machine named $2"
    set -- $r "$3" "${4:-$3}"; [ "$2" = hetzner-cloud ] || die "$1 is not a Hetzner Cloud box"
    hcloud_token || die "no HCLOUD_TOKEN"; ip=$(hcloud_ip "$4"); [ -n "$ip" ] || die "$1: no address"
    echo "sl-ssh: 127.0.0.1:$5 -> $1 loopback:$6 (Ctrl-C closes)" >&2
    exec ssh "${SSHO[@]}" -N -o ExitOnForwardFailure=yes -L "127.0.0.1:$5:127.0.0.1:$6" "root@$ip" ;;
  *) go "$@" ;;
esac
