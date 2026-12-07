#!/bin/bash
# certbot deploy hook (#346 stage 2): copy the renewed listener certificate to the members that run the listener
# and reload haproxy there (a reload keeps open connections). Runs on main.
# PRIOR ART: none — no other certificate is pushed from main.
# Members: /root/.sl-db/listener.env  LISTENER_SSH="<addr> <addr>"  (addresses stay on main, not in the repo)
set -euo pipefail
. /root/.sl-db/listener.env
LIVE=${RENEWED_LINEAGE:-/etc/letsencrypt/live/sl-db-listener}
for a in $LISTENER_SSH; do
  cat "$LIVE/fullchain.pem" "$LIVE/privkey.pem" | timeout 60 ssh -o BatchMode=yes root@"$a" \
    'umask 077; cat > /etc/haproxy/certs/listener.pem.new && mv /etc/haproxy/certs/listener.pem.new /etc/haproxy/certs/listener.pem && chown root:haproxy /etc/haproxy/certs/listener.pem && chmod 640 /etc/haproxy/certs/listener.pem && { systemctl is-active -q haproxy && systemctl reload haproxy || true; }'
  echo "$(date -u +%FT%TZ) pushed listener cert to one member"
done
