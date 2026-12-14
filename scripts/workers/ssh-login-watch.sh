#!/usr/bin/env bash
# PRIOR ART: none fits. fail2ban blocks FAILED logins and ignores successful ones; scripts/workers/attack-canary.mjs and
# the machines-heartbeat watch the web edge and liveness, not who logged into a box; security/STATUS.md (ops repo) has
# no reader of sshd's log. Looked in scripts/workers, scripts/audit, scripts/maintenance, infrastructure/.
#
# ssh-login-watch.sh (#2343): page Derek when someone logs into a job box in a way we have not seen before, and keep a
# copy of every notable login on the OTHER boxes, so an intruder with root here cannot erase the record by editing this
# box's journal. Installed at /root/bin/ssh-login-watch.sh by install-claude-job.sh; runs on main, cloudlayer, l7a, gex45.
#
#   install   write the systemd units (sl-ssh-watch.service + sl-ssh-watch-check.timer, hourly), run init if no
#             snapshot exists, start both. Idempotent.
#   init      snapshot the keys allowed right now (every authorized_keys on the box) and learn the networks each key
#             logged in from over the last 14 days. State: /var/lib/sl-ssh-watch. Re-run after a DELIBERATE key change;
#             that is what makes the change stop paging. SSH_WATCH_SEED_SKIP="187.13 10.1" leaves those networks out of
#             the seed, so their next login pages once.
#   run       follow sshd's journal. Each accepted login is written to /var/log/sl-logins/self.log and judged.
#   check     hourly: send a heartbeat with counts to the other boxes; page if a peer's copy here has gone quiet for
#             3 h, or if an authorized_keys file holds a key the snapshot does not.
#   test-line <journal line>   judge one line without following the journal (tests; prints the verdict).
#
# What pages (ntfy wake class security-canary), at most once per key + network per UTC day:
#   - a login by a key that is not in the snapshot, or any password / keyboard-interactive login (both are off here);
#   - a key pinned with from= logging in from elsewhere (sshd should refuse it, so this means sshd's config changed);
#   - an unpinned key (Derek's laptop, the CI deploy key) from a network (/16, IPv6 /32) it has not used. The network
#     is learned at once: the first login from a new hotel pages, the rest of the stay does not.
# Mesh and rsync keys (pinned) are counted, not copied line by line: each copy is itself a mesh login on the peer, and
# copying those would loop.
#
# The topic the page goes to can be read by others, so a page names the box, the key's label and the /16 network, and
# the full address only for a key we do not know.
set -u
STATE=${SSH_WATCH_STATE:-/var/lib/sl-ssh-watch}
LOGDIR=${SSH_WATCH_LOGDIR:-/var/log/sl-logins}
BOXSH=${SSH_WATCH_BOXSH:-/root/bin/box.sh}
KEYFILES=${SSH_WATCH_KEYFILES:-"/root/.ssh/authorized_keys /root/.ssh/authorized_keys2 $(ls /home/*/.ssh/authorized_keys /home/*/.ssh/authorized_keys2 2>/dev/null | tr '\n' ' ')"}
JOURNAL=${SSH_WATCH_JOURNAL:-journalctl}   # tests point this at a stub
NOPAGE=${SSH_WATCH_NOPAGE:-}               # tests: print the page instead of sending it
for NTFY_LIB in "$(dirname "$(readlink -f "$0")")/../lib/ntfy.sh" /root/sourcelibrary/scripts/lib/ntfy.sh /data/scratch/sl/sourcelibrary/scripts/lib/ntfy.sh; do [ -f "$NTFY_LIB" ] && break; done
mkdir -p "$STATE" "$LOGDIR" 2>/dev/null
HOST=$("$BOXSH" self 2>/dev/null || hostname)

now() { date -u +%FT%TZ; }
net_of() {  # an address -> its network: IPv4 /16, IPv6 /32
  case "$1" in *:*) echo "$1" | cut -d: -f1-2 ;; *) echo "$1" | cut -d. -f1-2 ;; esac
}
# Every key line in the given files -> "fp<TAB>pinned|unpinned<TAB>label". Option-prefixed lines are handled.
keys_now() {
  local f line k fp pin lab
  for f in $KEYFILES; do
    [ -f "$f" ] || continue
    while IFS= read -r line; do
      case "$line" in ''|'#'*) continue ;; esac
      k=$(printf '%s\n' "$line" | grep -oE '(ssh-(ed25519|rsa|dss)|ecdsa-sha2-nistp[0-9]+|sk-[a-z0-9@.-]+) [A-Za-z0-9+/=]+( .*)?$') || continue
      fp=$(printf '%s\n' "$k" | ssh-keygen -lf - 2>/dev/null | awk '{print $2}') || continue
      [ -n "$fp" ] || continue
      case "$line" in *from=*) pin=pinned ;; *) pin=unpinned ;; esac
      lab=$(printf '%s\n' "$k" | cut -s -d' ' -f3- | tr -d '\n' | tr -c '[:alnum:]@._()#:-' '_' | cut -c1-60)
      printf '%s\t%s\t%s\n' "$fp" "$pin" "${lab:-key ${fp:7:8}}"
    done < "$f"
  done | sort -u
}
# One accepted-login journal line (journalctl -o short-iso: "<time> <host> sshd[pid]: Accepted <method> for <user> from
# <ip> port <n> ssh2[: <type> SHA256:<fp>]") -> "method user ip fp" (fp "-" without a key); nothing for any other line.
# FIXED POSITIONS, never a search: sshd logs the username a stranger types BEFORE authentication ("Invalid user ..."),
# so a stranger can put the words "Accepted password for root" in a line. Only field 3 (the program tag, which the
# client cannot write) and field 4 decide; an accepted login's user exists on the box and has no spaces.
PARSE_AWK='$3 ~ /^sshd(-session)?\[[0-9]+\]:$/ && $4 == "Accepted" && $6 == "for" && $8 == "from" && $10 == "port" {
    fp = "-"; if ($NF ~ /^SHA256:[A-Za-z0-9+\/]+$/) fp = $NF
    if ($9 !~ /^[0-9a-fA-F.:]+$/) next
    print $5, $7, $9, fp }'
parse() { echo "$1" | awk "$PARSE_AWK"; }
page() {  # $1 dedupe key, $2 title, $3 body
  local day k; day=$(date -u +%F); k="$day $1"
  grep -qxF "$k" "$STATE/paged" 2>/dev/null && return 0
  echo "$k" >> "$STATE/paged"
  echo "$(now) PAGE $2 | $3" >> "$LOGDIR/self.log"
  if [ -n "$NOPAGE" ]; then echo "PAGE: $2 | $3"; return 0; fi
  NTFY_WAKE=security-canary bash "$NTFY_LIB" -s -m 20 -H "Title: $2" -H "Priority: high" -H "Tags: rotating_light" -d "$3" >/dev/null 2>&1 \
    || echo "$(now) PAGE-FAILED $2" >> "$LOGDIR/self.log"
}
# The other boxes, by name, from box.sh's own table. (`box.sh others <verb>` runs a verb on each but never passes
# stdin, so it cannot carry a record: each peer is called by name instead.)
peers() { grep -m1 -oE '^BOXES="[^"]*"' "$BOXSH" 2>/dev/null | cut -d'"' -f2 | tr ' ' '\n' | cut -d= -f1 | grep -vxF -- "$HOST" | grep .; }
copy_to_peers() {  # stdin -> every other box's login-note (background, never blocks the watcher)
  local body b; body=$(cat)
  [ -x "$BOXSH" ] || return 0
  for b in $(peers); do
    ( printf '%s\n' "$body" | "$BOXSH" "$b" login-note >/dev/null 2>&1 || echo "$(now) copy to $b failed" >> "$LOGDIR/self.log" ) &
  done
}
# Judge one journal line. Prints the verdict word (ok-pinned, ok-known-net, new-net, unknown-key, password, pin-moved).
judge() {
  local p m u ip fp row pin label net verdict
  p=$(parse "$1"); [ -n "$p" ] || return 0
  read -r m u ip fp <<< "$p"
  net=$(net_of "$ip")
  # The raw record leaves the box first, before any judging or paging (a page can take 20 s): an intruder whose first
  # command stops this service must not win that race. Pinned mesh logins are not copied (each copy is a mesh login).
  local known; known=$(awk -F'\t' -v f="$fp" '$1==f {print $2; exit}' "$STATE/keys.tsv" 2>/dev/null)
  if [ "$known" != pinned ] || ! grep -qxF "$fp $net" "$STATE/nets" 2>/dev/null; then
    echo "$(now) $HOST login $m user=$u from=$ip key=$fp" | copy_to_peers
  fi
  if [ "$m" != publickey ]; then
    verdict=password
    page "pw $u $ip" "$HOST: $m login as $u" "A $m login as $u from $ip was ACCEPTED on $HOST. Password logins are meant to be off. Check sshd -T and who this is."
  else
    row=$(awk -F'\t' -v f="$fp" '$1==f' "$STATE/keys.tsv" 2>/dev/null | head -1)
    if [ -z "$row" ]; then
      verdict=unknown-key
      page "key $fp" "$HOST: login by an unknown key" "$u logged in to $HOST from $ip with key $fp, which was not among the keys allowed when the watch was set up. If you did not just add it, treat this as an intrusion."
    else
      pin=$(echo "$row" | cut -f2); label=$(echo "$row" | cut -f3)
      if [ "$pin" = pinned ]; then
        if grep -qxF "$fp $net" "$STATE/nets" 2>/dev/null; then verdict=ok-pinned
        else verdict=pin-moved
          echo "$fp $net" >> "$STATE/nets"
          page "pin $fp $net" "$HOST: pinned key from a new address" "$label (a key pinned to its box's address) logged in to $HOST from network $net.x, not where it has come from before. sshd should have refused it: check its from= option."
        fi
      elif grep -qxF "$fp $net" "$STATE/nets" 2>/dev/null; then verdict=ok-known-net
      else verdict=new-net
        echo "$fp $net" >> "$STATE/nets"
        page "net $fp $net" "$HOST: $label from a new network" "$label logged in to $HOST from network $net.x, which it has not used before. If that was you (new wifi, VPN, phone), ignore this: the network is now known. If not, someone has that key."
      fi
    fi
  fi
  [ "$verdict" = ok-pinned ] && { echo "${label:-?}" >> "$STATE/pinned-count"; echo "$verdict"; return 0; }
  local rec; rec="$(now) $HOST $verdict $m user=$u from=$ip key=${label:-$fp}"
  echo "$rec" >> "$LOGDIR/self.log"
  [ "$verdict" = ok-known-net ] || echo "$rec" | copy_to_peers   # the verdict too, when it is news
  echo "$verdict"
}

case "${1:-}" in
  init)
    keys_now > "$STATE/keys.tsv.new" && mv -f "$STATE/keys.tsv.new" "$STATE/keys.tsv"
    : > "$STATE/nets.new"
    # one awk pass (cloudlayer has ~5,000 logins a day); same rules as parse() and net_of()
    "$JOURNAL" -u ssh -u sshd --since "14 days ago" -o short-iso --no-pager 2>/dev/null | awk "$PARSE_AWK" | awk '$1 == "publickey" && $4 != "-" {
      ip = $3; if (ip ~ /:/) { split(ip, a, ":"); net = a[1] ":" a[2] } else { split(ip, a, "."); net = a[1] "." a[2] }
      print $4, net }' | sort -u > "$STATE/nets.seed"
    for s in ${SSH_WATCH_SEED_SKIP:-}; do grep -v " $s\$" "$STATE/nets.seed" > "$STATE/nets.seed.t"; mv -f "$STATE/nets.seed.t" "$STATE/nets.seed"; done
    cat "$STATE/nets.seed" "$STATE/nets" 2>/dev/null | sort -u > "$STATE/nets.new"; mv -f "$STATE/nets.new" "$STATE/nets"; rm -f "$STATE/nets.seed"
    echo "init $HOST: $(grep -c . "$STATE/keys.tsv") keys ($(grep -c $'\tunpinned\t' "$STATE/keys.tsv") unpinned), $(grep -c . "$STATE/nets") key+network pairs known"
    echo "$(now) init keys=$(wc -l < "$STATE/keys.tsv") nets=$(wc -l < "$STATE/nets")" >> "$LOGDIR/self.log" ;;
  run)
    echo "$(now) $HOST watch started" >> "$LOGDIR/self.log"
    echo "$(now) $HOST watch started (pid $$)" | copy_to_peers
    "$JOURNAL" -u ssh -u sshd -f -n 0 -o short-iso --no-pager | while IFS= read -r l; do
      case "$l" in *Accepted*) judge "$l" >/dev/null ;; esac
    done
    echo "$(now) $HOST watch stopped: journal follow ended" | copy_to_peers; sleep 2; exit 1 ;;
  check)
    # 1. a key in an authorized_keys file that the snapshot does not hold
    keys_now | cut -f1 | sort -u > "$STATE/keys-now"
    cut -f1 "$STATE/keys.tsv" | sort -u | comm -13 - "$STATE/keys-now" | while read -r fp; do
      page "added $fp" "$HOST: a new key can log in as root" "$fp was added to an authorized_keys file on $HOST since the watch's snapshot. If that was deliberate, run ssh-login-watch.sh init there. If not, someone has given themselves a way in."
    done
    # 2. heartbeat with the pinned-key counts since the last one, to every peer
    counts=$(sort "$STATE/pinned-count" 2>/dev/null | uniq -c | awk '{printf "%s=%s ", $2, $1}'); : > "$STATE/pinned-count"
    systemctl is-active -q sl-ssh-watch 2>/dev/null && w=running || w=NOT-RUNNING
    hb="$(now) $HOST heartbeat watch=$w pinned-logins-last-hour: ${counts:-none}"
    echo "$hb" >> "$LOGDIR/self.log"
    # Not `| copy_to_peers`: the last stage of a pipeline runs in a subshell, so its background copies would not be this
    # shell's children, the `wait` below would not cover them, and systemd kills them when this oneshot exits. That is
    # how no heartbeat reached any peer from 2026-12-12 on (#2343); a peer looked alive only while logins kept its file fresh.
    copy_to_peers <<< "$hb"
    [ "$w" = running ] || page "self-down $HOST" "$HOST: login watch is not running" "sl-ssh-watch.service on $HOST is not active. Logins there are not being judged."
    # 3. a peer whose copy here has gone quiet (its watch or its box is down, or someone stopped it)
    for f in "$LOGDIR"/from-*.log; do
      [ -f "$f" ] || continue
      age=$(( $(date +%s) - $(stat -c %Y "$f") ))
      ip=$(basename "$f" .log | sed 's/^from-//'); peer=$(grep -oE "[a-z0-9-]+=$ip( |\")" "$BOXSH" 2>/dev/null | head -1 | cut -d= -f1)
      [ "$age" -gt 10800 ] && page "quiet $f" "$HOST: a peer stopped reporting logins" "${peer:-another box} has sent no heartbeat to $HOST for $((age / 3600)) h. Its login watch or the box itself is down, or someone stopped it."
    done
    wait ;;
  install)
    [ "$(id -u)" = 0 ] || { echo "install needs root" >&2; exit 2; }
    me=$(readlink -f "$0")
    cat > /etc/systemd/system/sl-ssh-watch.service <<EOF
[Unit]
Description=Judge every SSH login and copy notable ones to the other boxes (#2343)
After=network-online.target
[Service]
ExecStart=$me run
Restart=always
RestartSec=10
[Install]
WantedBy=multi-user.target
EOF
    cat > /etc/systemd/system/sl-ssh-watch-check.service <<EOF
[Unit]
Description=Hourly login-watch check: heartbeat to peers, quiet peers, added keys (#2343)
[Service]
Type=oneshot
ExecStart=$me check
EOF
    cat > /etc/systemd/system/sl-ssh-watch-check.timer <<EOF
[Unit]
Description=Hourly login-watch check (#2343)
[Timer]
OnCalendar=hourly
RandomizedDelaySec=300
Persistent=true
[Install]
WantedBy=timers.target
EOF
    [ -s "$STATE/keys.tsv" ] || "$0" init
    systemctl daemon-reload && systemctl enable --now sl-ssh-watch.service sl-ssh-watch-check.timer && systemctl restart sl-ssh-watch.service
    sleep 2; systemctl is-active sl-ssh-watch.service sl-ssh-watch-check.timer
    # Prove this box can page at all: a box with no NTFY_URL would install "active" and never page (quiet topic, no wake).
    if bash "$NTFY_LIB" -s -f -m 20 -H "Title: $HOST: login watch installed" -d "sl-ssh-watch is running on $HOST (#2343)." >/dev/null 2>&1; then
      echo "ntfy: test post ok"; else echo "ntfy: TEST POST FAILED: this box cannot page; fix NTFY_URL (scripts/maintenance/install-ntfy-env.sh)"; exit 1; fi ;;
  test-line)
    judge "$2" ;;
  *)
    sed -n '6,30p' "$0"; exit 2 ;;
esac
