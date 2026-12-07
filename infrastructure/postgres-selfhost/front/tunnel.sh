#!/bin/bash
# The Cloudflare Tunnel and the public name of our Postgres API's front (v3 #976). Run on main, not on a box:
# it talks to Cloudflare's API and reaches the box over ssh.
# PRIOR ART: infrastructure/web-box/README.md "Reached through a Cloudflare Tunnel" (#920) — the same steps done by
# hand with `wrangler tunnel create`; this adds the ingress rule and the DNS name, which the web boxes do not have
# (their Worker reaches them through a VPC service, not a hostname).
#
#   front/tunnel.sh --box sl-pg-1 --ip <addr> --name <public name> --route on  [--apply]
#   front/tunnel.sh --box sl-pg-2 --ip <addr> --name <public name> --route off [--apply]
#
# One remotely-managed tunnel per box, named after the box. `--route on`: the tunnel's ingress sends <name> to
# http://127.0.0.1:<FRONT_PORT> (Caddy, which refuses a request without a key) and the DNS name is a proxied CNAME to
# this tunnel. `--route off` (the replica): the tunnel runs, its ingress answers 404 to everything, and the name
# never points at it. Failover = `--route on` on the replica's box once it is promoted (it rewrites the CNAME), then
# `--route off` on the old primary.
#
# Needs CF_TOKEN and CF_ZONE (default file /root/.sl-db/cf.env, or --cf-env <file>). The token needs, on the
# account: Cloudflare Tunnel Edit; on the zone: DNS Edit. Nothing secret is printed: the token never enters argv
# (curl reads its header from a pipe), and the tunnel's token goes by pipe to /etc/cloudflared/sl-pg.token on the
# box (root, 0600), checked by a hash prefix at both ends. No rate-limit or WAF rule is made here.
# Dry run (the default) reads only: what exists, what it would create or change.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
BOX=; IP=; NAME=; ROUTE=; MODE=dry; CF_ENV=/root/.sl-db/cf.env
while [ $# -gt 0 ]; do
  case "$1" in
    --box) BOX="$2"; shift ;;
    --ip) IP="$2"; shift ;;
    --name) NAME="$2"; shift ;;
    --route) ROUTE="$2"; shift ;;
    --cf-env) CF_ENV="$2"; shift ;;
    --apply) MODE=apply ;;
    --dry-run) MODE=dry ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done
die() { echo "front/tunnel.sh: $*" >&2; exit 1; }
say() { echo "  $*"; }
[ -n "$BOX" ] && [ -n "$IP" ] && [ -n "$NAME" ] || die "--box, --ip and --name are required"
case "$ROUTE" in on|off) ;; *) die "--route on|off" ;; esac
[ -r "$CF_ENV" ] || die "$CF_ENV not readable"
set -a; . "$CF_ENV"; set +a
[ -n "${CF_TOKEN:-}" ] && [ -n "${CF_ZONE:-}" ] || die "CF_TOKEN / CF_ZONE missing in $CF_ENV"
TUNNEL="$BOX"
SSH=(ssh -o BatchMode=yes "root@$IP")
API=https://api.cloudflare.com/client/v4

cf() { # cf METHOD PATH [JSON]: prints the response body; the token goes in through a pipe, never argv
  local m="$1" p="$2" data=()
  [ -n "${3:-}" ] && data=(--data "$3")
  printf 'Authorization: Bearer %s\n' "$CF_TOKEN" | curl -sS -X "$m" -H @- -H 'Content-Type: application/json' \
    "${data[@]}" "$API$p"
}
js() { python3 -I -c "import json,sys; d=json.load(sys.stdin); $1"; }
ok() { js 'sys.exit(0 if d.get("success") else (print("cloudflare refused:", [(e.get("code"), e.get("message")) for e in d.get("errors") or []], file=sys.stderr) or 1))'; }

echo "front/tunnel.sh: mode=$MODE box=$BOX route=$ROUTE name=$NAME"
ACC=$(cf GET "/zones/$CF_ZONE" | js 'print(d["result"]["account"]["id"])') || die "cannot read the zone"
ZONE_NAME=$(cf GET "/zones/$CF_ZONE" | js 'print(d["result"]["name"])')
case "$NAME" in *."$ZONE_NAME") ;; *) die "$NAME is not in the zone $ZONE_NAME" ;; esac

# 1. the tunnel
TID=$(cf GET "/accounts/$ACC/cfd_tunnel?is_deleted=false&name=$TUNNEL" | js 'r=d.get("result") or []; print(r[0]["id"] if r else "")')
if [ -n "$TID" ]; then say "tunnel $TUNNEL exists"
elif [ "$MODE" = dry ]; then say "would create tunnel $TUNNEL (remotely managed)"
else
  SEC=$(python3 -I -c 'import secrets,base64;print(base64.b64encode(secrets.token_bytes(32)).decode())')
  R=$(cf POST "/accounts/$ACC/cfd_tunnel" "{\"name\":\"$TUNNEL\",\"config_src\":\"cloudflare\",\"tunnel_secret\":\"$SEC\"}")
  unset SEC
  echo "$R" | ok || die "could not create the tunnel (the token needs Account > Cloudflare Tunnel > Edit)"
  TID=$(echo "$R" | js 'print(d["result"]["id"])')
  say "created tunnel $TUNNEL"
fi

# 2. its ingress. The port is read on the box and never printed.
PORT=$("${SSH[@]}" '. /etc/sl-postgres/front.env && echo "$FRONT_PORT"') || die "cannot read FRONT_PORT on $BOX"
[[ "$PORT" =~ ^[0-9]+$ ]] || die "FRONT_PORT on $BOX is not a port"
if [ "$ROUTE" = on ]; then
  CFG="{\"config\":{\"ingress\":[{\"hostname\":\"$NAME\",\"service\":\"http://127.0.0.1:$PORT\"},{\"service\":\"http_status:404\"}]}}"
else
  CFG='{"config":{"ingress":[{"service":"http_status:404"}]}}'
fi
if [ "$MODE" = dry ]; then say "would set the ingress: $([ "$ROUTE" = on ] && echo "$NAME -> Caddy on the box's loopback, else 404" || echo "404 for everything")"
else
  cf PUT "/accounts/$ACC/cfd_tunnel/$TID/configurations" "$CFG" | ok || die "could not set the ingress"
  say "ingress set ($ROUTE)"
fi

# 3. the connector on the box
if [ "$MODE" = apply ]; then
  "${SSH[@]}" 'command -v cloudflared >/dev/null' || die "cloudflared is not installed on $BOX (README of front/, Tunnel)"
  "${SSH[@]}" 'cat > /etc/systemd/system/cloudflared-sl-pg.service' < "$HERE/cloudflared-sl-pg.service"
  HERE_SUM=$(cf GET "/accounts/$ACC/cfd_tunnel/$TID/token" | js 'sys.stdout.write(d["result"])' | sha256sum | cut -c1-8)
  BOX_SUM=$(cf GET "/accounts/$ACC/cfd_tunnel/$TID/token" | js 'sys.stdout.write(d["result"])' \
    | "${SSH[@]}" 'umask 077; install -d -m 0700 /etc/cloudflared; cat > /etc/cloudflared/sl-pg.token; sha256sum /etc/cloudflared/sl-pg.token | cut -c1-8')
  [ "$HERE_SUM" = "$BOX_SUM" ] || die "the token on $BOX does not match what Cloudflare returned"
  say "token on $BOX (hash prefix matches)"
  "${SSH[@]}" 'systemctl daemon-reload && systemctl enable cloudflared-sl-pg >/dev/null 2>&1 && systemctl restart cloudflared-sl-pg'
  n=0; for _ in $(seq 1 30); do
    n=$("${SSH[@]}" 'journalctl -u cloudflared-sl-pg --since "-2min" --no-pager -o cat | grep -c "Registered tunnel connection"' || true)
    [ "${n:-0}" -ge 4 ] && break; sleep 2
  done
  [ "${n:-0}" -ge 1 ] || die "cloudflared on $BOX registered no connection (journalctl -u cloudflared-sl-pg)"
  say "cloudflared on $BOX: $n connections registered"
else
  say "would install cloudflared-sl-pg.service on $BOX, pipe the tunnel token to it, enable it"
fi

# 4. the name: a proxied CNAME to the routed tunnel only
REC=$(cf GET "/zones/$CF_ZONE/dns_records?name=$NAME" | js 'r=d.get("result") or []; print(" ".join([r[0]["id"], r[0]["type"], r[0]["content"]]) if r else "")')
TARGET="$TID.cfargotunnel.com"
if [ "$ROUTE" = on ]; then
  BODY="{\"type\":\"CNAME\",\"name\":\"$NAME\",\"content\":\"$TARGET\",\"proxied\":true,\"comment\":\"Postgres API front, tunnel $TUNNEL (v3 #976)\"}"
  if [ -z "$REC" ]; then
    if [ "$MODE" = dry ]; then say "would create $NAME (proxied CNAME to tunnel $TUNNEL)"
    else cf POST "/zones/$CF_ZONE/dns_records" "$BODY" | ok || die "could not create $NAME"; say "created $NAME"; fi
  elif [ "$(echo "$REC" | cut -d' ' -f3)" = "$TARGET" ]; then say "$NAME already points at tunnel $TUNNEL"
  elif [ "$(echo "$REC" | cut -d' ' -f2)" != CNAME ] || [[ "$(echo "$REC" | cut -d' ' -f3)" != *.cfargotunnel.com ]]; then
    die "$NAME exists and is not a tunnel CNAME: refusing to overwrite it"
  elif [ "$MODE" = dry ]; then say "would repoint $NAME to tunnel $TUNNEL (failover)"
  else cf PUT "/zones/$CF_ZONE/dns_records/$(echo "$REC" | cut -d' ' -f1)" "$BODY" | ok || die "could not repoint $NAME"; say "repointed $NAME to tunnel $TUNNEL"; fi
else
  [ -n "$TID" ] && [ "$(echo "$REC" | cut -d' ' -f3)" = "$TARGET" ] && die "$NAME points at $TUNNEL, which you asked to route off: run --route on on the other box first"
  say "$NAME does not point at $TUNNEL (route off)"
fi
echo "done ($MODE). Close: on $BOX 'systemctl disable --now cloudflared-sl-pg'; or delete the DNS record $NAME."
