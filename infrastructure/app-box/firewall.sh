#!/usr/bin/env bash
# Host firewall for the app box (#1987). Idempotent; safe to re-run.
# PRIOR ART: infrastructure/web-box/firewall.sh, which also opens 443 to Cloudflare's ranges for the reader boxes'
# first stage. The app box never had a public port: the Worker reaches it only through its tunnel, which dials out.
# So: ssh (22) from ADMIN_IPS only (default: main), nothing else in. The private network to the database is
# outbound from here and needs no rule.
set -euo pipefail
ADMIN_IPS="${ADMIN_IPS:-203.0.113.3}"
# A reset drops every rule on the box. On a box that already hosts something (a CI runner, say) read `ufw status`
# first; the reset runs only with FIREWALL_RESET=1, otherwise the rules below are added to what is there.
if [ "${FIREWALL_RESET:-0}" = 1 ]; then ufw --force reset >/dev/null; else ufw status numbered | head -20; fi
ufw default deny incoming
ufw default allow outgoing
for ip in $ADMIN_IPS; do ufw allow from "$ip" to any port 22 proto tcp comment 'ssh admin'; done
ufw --force enable
ufw status numbered | head -5
echo "firewall: 22 from [$ADMIN_IPS], nothing else in"
