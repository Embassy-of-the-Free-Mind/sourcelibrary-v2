#!/bin/bash
# certbot --manual DNS-01 hook for the listener certificate (#346 stage 2). Runs on main, which holds the
# Cloudflare token; the database boxes never see it. Called by certbot with CERTBOT_DOMAIN / CERTBOT_VALIDATION.
#   acme-dns-hook.sh auth     create _acme-challenge.<domain> TXT, wait until a public resolver sees it
#   acme-dns-hook.sh cleanup  delete it
# PRIOR ART: none — certbot on main had only standalone/webroot; the Caddy boxes (infrastructure/caddy) use HTTP-01,
# which would need port 80 open on the database boxes.
# Token: /root/.sl-db/cf.env (600): CF_TOKEN=..., CF_ZONE=...  (copied from .env.production.local, never printed)
set -euo pipefail
. /root/.sl-db/cf.env
API=https://api.cloudflare.com/client/v4/zones/$CF_ZONE/dns_records
NAME="_acme-challenge.$CERTBOT_DOMAIN"
cf() { curl -sS -m 30 -K <(printf 'header = "Authorization: Bearer %s"\n' "$CF_TOKEN") -H 'Content-Type: application/json' "$@"; }
case "${1:-}" in
  auth)
    cf -X POST "$API" --data "{\"type\":\"TXT\",\"name\":\"$NAME\",\"content\":\"$CERTBOT_VALIDATION\",\"ttl\":60,\"comment\":\"acme challenge, removed by the hook (#346)\"}" | grep -q '"success":true'
    for i in $(seq 1 40); do dig +short TXT "$NAME" @1.1.1.1 | grep -q -- "$CERTBOT_VALIDATION" && break; sleep 3; done ;;
  cleanup)
    for id in $(cf "$API?type=TXT&name=$NAME" | python3 -c 'import json,sys; print(" ".join(r["id"] for r in json.load(sys.stdin)["result"] if r["content"].strip("\"")==sys.argv[1]))' "$CERTBOT_VALIDATION"); do
      cf -X DELETE "$API/$id" >/dev/null; done ;;
  *) echo "usage: $0 auth|cleanup" >&2; exit 64 ;;
esac
