#!/bin/bash
# Build the connection string one caller kind uses through the TLS listener (#346 stage 2), into a 600 file.
# PRIOR ART: infrastructure/web-box/make-env.mjs (builds the web box's env from BOX_MONGODB_URI; it takes a URI,
#   it does not make one). Nothing else assembles a URI from the per-caller password files.
#
#   make-uri.sh <web|pipeline|ci|lambda|laptop|probe>   -> /root/.sl-db/cutover/<kind>.uri (prints the path, never the URI)
# Reads /root/.sl-db/{listener.env,ports.env,<kind>.pw} on main. maxIdleTimeMS stays under haproxy's idle timeout
# (listener/haproxy.cfg) so a pool never keeps a socket the listener has already closed.
set -euo pipefail
K=${1:?kind}; S=/root/.sl-db; O=$S/cutover; mkdir -p "$O"; chmod 700 "$O"
[ -f "$S/$K.pw" ] || { echo "no password file for $K" >&2; exit 1; }
set -a; . "$S/listener.env"; . "$S/ports.env"; set +a
umask 077
python3 - "$K" "$S/$K.pw" "$LISTENER_HOSTS" "$LISTEN_PORT" > "$O/$K.uri" <<'EOF'
import sys, urllib.parse
k, pwf, hosts, port = sys.argv[1:]
pw = urllib.parse.quote(open(pwf).read().strip(), safe='')
seeds = ','.join(f'{h}:{port}' for h in hosts.split(','))
print(f'mongodb://{k}:{pw}@{seeds}/?tls=true&replicaSet=rs0&authSource=admin&maxIdleTimeMS=600000&retryWrites=true')
EOF
echo "$O/$K.uri"
