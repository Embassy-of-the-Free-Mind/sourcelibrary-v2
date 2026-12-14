#!/bin/bash
# Step 1 of infrastructure/hetzner-down.md: rent the rescue box at Scaleway Amsterdam, from the laptop.
#   BUNDLE=... WORK=... bash rent.sh
# Makes: a security group (inbound drop, tcp/22 from this machine's address only), one 700 GB block volume at 15K
# iops, one 16 vCPU / 64 GB server with Ubuntu 24.04, and a one-off ssh key that reaches the box through cloud-init
# (never added to the account). Writes the ids to $WORK/ids.env as it goes; teardown.sh reads them.
# Costs about $0.78 an hour (2026-12 list prices). Starting it is Derek's word (runbook, "The trigger").
# Optional: ZONE (default nl-ams-2: nl-ams-1 was short of stock on both runs), LEASE_HOURS (default 12), NAME.
# PRIOR ART: scripts/gpu/ rents Scaleway GPU instances through the `scw` CLI with a key file on a Hetzner box; this
# runs on a laptop with nothing but curl, jq and the bundle's key.
set -euo pipefail
. "$(dirname "$0")/lib.sh"
ZONE=${ZONE:-nl-ams-2}; NAME=${NAME:-hetzner-down-$(date -u +%Y%m%d)}
# a full time, never a bare date: a bare date reads as 00:00 UTC and can already be expired (BSD date, then GNU date)
LEASE=$(date -u -v+"${LEASE_HOURS:-12}"H +%FT%TZ 2>/dev/null || date -u -d "+${LEASE_HOURS:-12} hours" +%FT%TZ)
[ -f "$WORK/ids.env" ] && { echo "$WORK/ids.env exists: a box is already rented from this directory (teardown.sh first)" >&2; exit 1; }
# The account key's own project: the default security group of a zone names it. The bundle holds the secret key
# without its access key id, and this needs neither that id nor the organisation id.
PROJECT=$(scwapi GET "/instance/v1/zones/nl-ams-1/security_groups" | jq -r '[.security_groups[] | select(.project_default)][0].project // empty')
[ -n "$PROJECT" ] || { echo "the Scaleway key in the bundle was refused, or it has no project" >&2; exit 1; }
STOCK=$(scwapi GET "/instance/v1/zones/$ZONE/products/servers/availability?per_page=100" | jq -r '.servers["POP2-16C-64G"].availability // "unknown"')
[ "$STOCK" = shortage ] && { echo "no POP2-16C-64G in $ZONE: try ZONE=nl-ams-1 or ZONE=nl-ams-3" >&2; exit 1; }
MYIP=$(curl -4 -sS -m 15 https://api.ipify.org)
[[ "$MYIP" =~ ^[0-9.]+$ ]] || { echo "could not read this machine's public IPv4" >&2; exit 1; }
[ -f "$WORK/id_rescue" ] || ssh-keygen -q -t ed25519 -N '' -C "$NAME" -f "$WORK/id_rescue"
stamp "rent: start ($ZONE, stock $STOCK, lease until $LEASE)"
TAGS=$(jq -n --arg n "$NAME" --arg l "lease-until=$LEASE" '[$n, $l, "owner=hetzner-down"]')

SG=$(scwapi POST "/instance/v1/zones/$ZONE/security_groups" "$(jq -n --arg p "$PROJECT" --arg n "$NAME" --argjson t "$TAGS" \
  '{name:$n, project:$p, stateful:true, inbound_default_policy:"drop", outbound_default_policy:"accept", tags:$t}')" | jq -r '.security_group.id // empty')
[ -n "$SG" ] || { echo "security group not created" >&2; exit 1; }
printf 'ZONE=%s\nNAME=%s\nPROJECT=%s\nSG=%s\n' "$ZONE" "$NAME" "$PROJECT" "$SG" > "$WORK/ids.env"
scwapi POST "/instance/v1/zones/$ZONE/security_groups/$SG/rules" "$(jq -n --arg ip "$MYIP/32" \
  '{protocol:"TCP", direction:"inbound", action:"accept", ip_range:$ip, dest_port_from:22, dest_port_to:22, position:1, editable:true}')" >/dev/null

VOL=$(scwapi POST "/block/v1alpha1/zones/$ZONE/volumes" "$(jq -n --arg p "$PROJECT" --arg n "$NAME-data" --argjson t "$TAGS" \
  '{name:$n, project_id:$p, perf_iops:15000, from_empty:{size:700000000000}, tags:$t}')" | jq -r '.id // empty')
[ -n "$VOL" ] || { echo "data volume not created (teardown.sh removes the security group)" >&2; exit 1; }
echo "VOL=$VOL" >> "$WORK/ids.env"
for _ in $(seq 1 30); do [ "$(scwapi GET "/block/v1alpha1/zones/$ZONE/volumes/$VOL" | jq -r .status)" = available ] && break; sleep 2; done

SRV_JSON=$(scwapi POST "/instance/v1/zones/$ZONE/servers" "$(jq -n --arg p "$PROJECT" --arg n "$NAME" --arg sg "$SG" --arg vol "$VOL" --argjson t "$TAGS" \
  '{name:$n, project:$p, commercial_type:"POP2-16C-64G", image:"ubuntu_noble", dynamic_ip_required:true, security_group:$sg, tags:$t,
    volumes:{"0":{size:30000000000, volume_type:"sbs_volume"}, "1":{id:$vol, volume_type:"sbs_volume"}}}')")
SRV=$(echo "$SRV_JSON" | jq -r '.server.id // empty')
[ -n "$SRV" ] || { echo "server not created: $(echo "$SRV_JSON" | jq -c '{message,type}') (teardown.sh removes the volume and the group)" >&2; exit 1; }
printf 'SRV=%s\nROOTVOL=%s\n' "$SRV" "$(echo "$SRV_JSON" | jq -r '.server.volumes["0"].id')" >> "$WORK/ids.env"

KEY=$(cat "$WORK/id_rescue.pub")
curl -sS -m 60 -X PATCH -H @<(printf 'X-Auth-Token: %s' "$(bget SCALEWAY_SECRET_KEY)") -H 'Content-Type: text/plain' \
  --data-binary @<(printf '#cloud-config\ndisable_root: false\nssh_authorized_keys:\n  - %s\nusers:\n  - name: root\n    ssh_authorized_keys:\n      - %s\n' "$KEY" "$KEY") \
  "https://api.scaleway.com/instance/v1/zones/$ZONE/servers/$SRV/user_data/cloud-init" -o /dev/null
scwapi POST "/instance/v1/zones/$ZONE/servers/$SRV/action" '{"action":"poweron"}' >/dev/null
IP=
for _ in $(seq 1 60); do
  J=$(scwapi GET "/instance/v1/zones/$ZONE/servers/$SRV"); IP=$(echo "$J" | jq -r '.server.public_ip.address // empty')
  [ "$(echo "$J" | jq -r .server.state)" = running ] && [ -n "$IP" ] && break; sleep 5; done
[ -n "$IP" ] || { echo "the server did not reach running with an address in 5 min (teardown.sh removes it)" >&2; exit 1; }
echo "IP=$IP" >> "$WORK/ids.env"
up=0
for _ in $(seq 1 40); do
  ssh -i "$WORK/id_rescue" -o IdentitiesOnly=yes -o ControlPath=none -o BatchMode=yes -o ConnectTimeout=5 -o StrictHostKeyChecking=accept-new \
    -o UserKnownHostsFile="$WORK/known_hosts" "root@$IP" 'echo "ssh ok: $(nproc) cores"' 2>/dev/null && { up=1; break; }; sleep 5; done
[ "$up" = 1 ] || { echo "no ssh after 200 s: is this machine's address still $MYIP?" >&2; exit 1; }
stamp "rent: ssh up ($NAME)"
echo "Next: bash $(dirname "$0")/restore.sh. Renew or end the lease before $LEASE (runbook, Lease)."
