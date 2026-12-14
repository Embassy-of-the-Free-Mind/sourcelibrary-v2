#!/bin/bash
# Destroy the rescue box and everything rent.sh made, then read back from the Scaleway API that it is gone
# (runbook step 7.5, and the end of every drill). The copy holds accounts and emails: it must not outlive the outage.
#   BUNDLE=... WORK=... bash teardown.sh
# Reads $WORK/ids.env. Safe to run again: a thing already gone counts as gone. Exit 1 if anything is left.
# PRIOR ART: scripts/maintenance/gpu-lease-watchdog.mjs stops an instance whose lease expired; it runs at Hetzner
# (down in this outage), and stopping leaves the volumes billed. This deletes, and proves it.
set -uo pipefail
. "$(dirname "$0")/lib.sh"
# shellcheck disable=SC1091
. "$WORK/ids.env"
I="/instance/v1/zones/$ZONE"; B="/block/v1alpha1/zones/$ZONE"
stamp "teardown: start"
if [ -n "${SRV:-}" ] && [ "$(scwcode GET "$I/servers/$SRV")" != 404 ]; then
  # terminate deletes the server with its attached volumes and releases its dynamic address
  scwapi POST "$I/servers/$SRV/action" '{"action":"terminate"}' >/dev/null
  for _ in $(seq 1 60); do [ "$(scwcode GET "$I/servers/$SRV")" = 404 ] && break; sleep 5; done
fi
for v in ${VOL:-} ${ROOTVOL:-}; do
  [ "$(scwcode GET "$B/volumes/$v")" = 404 ] || { scwcode DELETE "$B/volumes/$v" >/dev/null; sleep 3; }
done
[ -n "${SG:-}" ] && scwcode DELETE "$I/security_groups/$SG" >/dev/null
ok=1
for pair in "server:$I/servers/${SRV:-none}" "data volume:$B/volumes/${VOL:-none}" "root volume:$B/volumes/${ROOTVOL:-none}" "security group:$I/security_groups/${SG:-none}"; do
  c=$(scwcode GET "${pair#*:}")
  if [ "$c" = 404 ]; then echo "  ${pair%%:*}: gone (HTTP 404)"; else echo "  ${pair%%:*}: STILL THERE (HTTP $c)"; ok=0; fi
done
# and by name, in every Amsterdam zone: nothing of this rental may be left under another id
for z in nl-ams-1 nl-ams-2 nl-ams-3; do
  n=$(scwapi GET "/instance/v1/zones/$z/servers?name=$NAME" | jq '.servers | length')
  v=$(scwapi GET "/block/v1alpha1/zones/$z/volumes?name=$NAME" | jq '.volumes | length')
  s=$(scwapi GET "/instance/v1/zones/$z/security_groups?name=$NAME" | jq '.security_groups | length')
  p=$(scwapi GET "/instance/v1/zones/$z/ips?per_page=100" | jq --arg n "$NAME" '[.ips[] | select((.tags // []) | index($n))] | length')
  echo "  $z by name: servers $n, block volumes $v, security groups $s, tagged addresses $p"
  [ "$n$v$s$p" = 0000 ] || ok=0
done
[ "$ok" = 1 ] || { stamp "teardown: SOMETHING IS LEFT (the lines above say what; it is still billed)"; exit 1; }
stamp "teardown: all gone, read back"
echo "Now delete $BUNDLE, and $WORK/id_rescue with it."
