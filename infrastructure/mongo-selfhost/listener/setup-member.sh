#!/bin/bash
# Prepare one Falkenstein member for the public TLS listener (#346 stage 2, option A of the 2026-11-17 plan).
# PRIOR ART: install-member.sh — builds a member; this adds the listener to one that is already in the set.
#
#   client --TLS (public certificate, SNI = this member's listener name)--> haproxy :LISTEN_PORT
#   haproxy --PROXY v2 header + TLS (SNI passed through)--> mongod proxyPort (127.0.0.1 / private address)
#
# Why each piece:
#  - haproxy, not mongod, faces the internet: it speaks only TLS, so a connection without TLS is refused at the
#    handshake. mongod itself stays `allowTLS`, so the private-network clients (members, follower, mongot, PBM,
#    backups, alarms) keep connecting exactly as before.
#  - haproxy routes the pipeline boxes' fixed addresses to mongod's private address and everyone else to
#    loopback; the pipeline user may sign in only on the private address (users.js). The PROXY header puts the
#    client's real address in mongod's log.
#  - TLS on the inner hop carries the SNI, and mongod picks the replica-set HORIZON from the SNI: a client that
#    came through the listener is told the members' listener names, not their private addresses.
#  - mongod's own certificate is self-signed (only haproxy on this box talks TLS to it); the public certificate
#    lives in haproxy and is renewed on main (listener/push-cert.sh).
# Reads /etc/sl-mongo/listener.env: LISTEN_NAME (this member's public name), LISTEN_PORT, PROXY_PORT, PIPELINE_SOURCES
# (the pipeline boxes' addresses, CIDRs, comma-separated) and PIPELINE_SERVER_ADDRESSES (every listener member's
# private address; users.js).
# Does NOT restart mongod (README, Listener: restart secondaries first, step the primary down last).
set -euo pipefail
. /etc/sl-mongo/listener.env
: "${LISTEN_NAME:?}" "${LISTEN_PORT:?}" "${PROXY_PORT:?}"
SRC=$(cd "$(dirname "$0")" && pwd)
# Not under /etc/sl-mongo: that directory is root-only and mongod runs as `mongodb`. sl-db-3 failed to start on
# it on 2026-11-20 ("Cannot read certificate file ... Permission denied"), down 3 minutes.
install -d -m 750 -o root -g mongodb /etc/mongod-tls
if [ ! -s /etc/mongod-tls/mongod.pem ]; then
  T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
  openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj "/CN=sl-mongod-behind-listener-$(hostname -s)" -keyout "$T/k.pem" -out "$T/c.pem" 2>/dev/null
  cat "$T/c.pem" "$T/k.pem" > /etc/mongod-tls/mongod.pem; cp "$T/c.pem" /etc/mongod-tls/ca.pem
  chown mongodb:mongodb /etc/mongod-tls/mongod.pem /etc/mongod-tls/ca.pem; chmod 400 /etc/mongod-tls/mongod.pem; chmod 444 /etc/mongod-tls/ca.pem
fi
# mongod.conf: add proxyPort and allowTLS under net:, once
if ! grep -q 'proxyPort:' /etc/mongod.conf; then
  cp /etc/mongod.conf /etc/mongod.conf.before-listener
  python3 - "$PROXY_PORT" <<'PY'
import sys, re
p = '/etc/mongod.conf'; s = open(p).read()
m = re.search(r'^net:\n(?:[ \t]+.*\n)+', s, re.M)
assert m, 'no net: block'
block = m.group(0) + (f"  proxyPort: {sys.argv[1]}   # haproxy (listener) only: PROXY header + TLS, #346\n"
  "  tls:\n    mode: allowTLS                 # private-network clients unchanged; the listener's hop is TLS\n"
  "    certificateKeyFile: /etc/mongod-tls/mongod.pem\n    CAFile: /etc/mongod-tls/ca.pem\n"
  "    allowConnectionsWithoutCertificates: true\n")
open(p, 'w').write(s[:m.start()] + block + s[m.end():])
PY
fi
PRIVATE_IP=$(ip -4 -o addr show | awk '$4 ~ /^10\./ {sub(/\/.*/, "", $4); print $4; exit}')
[ -n "$PRIVATE_IP" ] || { echo "no private-network (10.x) address on this box" >&2; exit 1; }
: "${PIPELINE_SOURCES:?}"
echo "$PIPELINE_SOURCES" | tr ',' '\n' | sed '/^$/d' > /etc/haproxy/pinned-sources.lst
sed -e "s/\${LISTEN_PORT}/$LISTEN_PORT/g" -e "s/\${PROXY_PORT}/$PROXY_PORT/g" -e "s/\${PRIVATE_IP}/$PRIVATE_IP/g" "$SRC/haproxy.cfg" > /etc/haproxy/haproxy.cfg
haproxy -c -f /etc/haproxy/haproxy.cfg
[ -s /etc/haproxy/certs/listener.pem ] || echo "WARNING: no /etc/haproxy/certs/listener.pem yet: run push-cert.sh on main"
echo "prepared $(hostname -s): restart mongod (secondary first), then: systemctl enable --now haproxy"
