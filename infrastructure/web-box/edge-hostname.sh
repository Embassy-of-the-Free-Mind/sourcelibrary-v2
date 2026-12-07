#!/bin/bash
# The web boxes' shared public name, box-edge.sourcelibrary.org (v3 #1111, Derek's option A, 2026-11-26).
# Run on main, not on a box: it talks to Cloudflare's API and reaches both web boxes over ssh.
#
# PRIOR ART: infrastructure/postgres-selfhost/front/tunnel.sh (#976) — the same API calls for one tunnel per box
# and a CNAME to the routed one. It does not fit as is: here ONE tunnel has a connector on EACH box (so one name,
# and so one zone-cache copy of a page, serves both), the ingress must send Caddy's site name as Host and SNI, and
# there is a purge test of the shared copy. The per-box tunnels and VPC services (#920, README "Reached through a
# Cloudflare Tunnel") are not touched: they stay the Worker's fallback.
#
#   edge-hostname.sh                 dry run: read what exists, say what --apply would create or change
#   edge-hostname.sh --apply         create the tunnel, its ingress, a connector on each box, the DNS name
#   edge-hostname.sh --check         read every piece back; through the name: no secret -> refused, secret -> box
#   edge-hostname.sh --purge-test    a box static file through the name: MISS, HIT, purgeUrls(), MISS
#   edge-hostname.sh --undo          stop and remove both connectors, delete the DNS name, delete the tunnel
#
# What it creates: tunnel `sl-web-edge` (remotely managed); its ingress `box-edge.sourcelibrary.org` ->
# https://127.0.0.1:<port> on the box with Host/SNI = the box's SL_BOX_SITE name (Caddy matches its site on it;
# certificate check off: Caddy's internal CA, loopback hop, as the VPC services); everything else 404.
# `cloudflared-sl-web-edge.service` on sl-web-2 and sl-web-3 with the tunnel token in
# /etc/cloudflared/sl-web-edge.token; a proxied CNAME box-edge.sourcelibrary.org -> <tunnel>.cfargotunnel.com.
# NOT created here: the edge rule that refuses the name without the origin secret. The token on main cannot read
# or write WAF rules, and the zone is at its 20 custom-rule limit (#976), so it is a clause Derek adds in the
# dashboard; --check says whether it is in place (a request with no secret must get Cloudflare's block page,
# not Caddy's empty 403). See workers/web-origin/README.md, "The shared copy".
#
# Needs CF_TOKEN and CF_ZONE (default /root/.sl-db/cf.env, or --cf-env <file>): Account > Cloudflare One
# Connector: cloudflared > Edit, Zone > DNS > Edit. --purge-test also needs CLOUDFLARE_API_TOKEN/CLOUDFLARE_ZONE_ID
# in the env (node --env-file style; default /root/sourcelibrary/.env.production.local). Box addresses come from
# the Hetzner API (as scripts/audit/web-box-errors.mjs), or SL_WEB_2_ADDR / SL_WEB_3_ADDR.
# Nothing secret is printed: tokens and the box secret never enter argv or output (curl reads them from a pipe),
# the tunnel token goes by pipe to each box and is checked by a hash prefix at both ends, and no address is printed.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
NAME=box-edge.sourcelibrary.org
TUNNEL=sl-web-edge
BOXES=(sl-web-2 sl-web-3)
MODE=dry; CF_ENV=/root/.sl-db/cf.env; APP_ENV=/root/sourcelibrary/.env.production.local
while [ $# -gt 0 ]; do
  case "$1" in
    --apply) MODE=apply ;;
    --dry-run) MODE=dry ;;
    --check) MODE=check ;;
    --purge-test) MODE=purge ;;
    --undo) MODE=undo ;;
    --cf-env) CF_ENV="$2"; shift ;;
    --app-env) APP_ENV="$2"; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done
die() { echo "edge-hostname.sh: $*" >&2; exit 1; }
say() { echo "  $*"; }
[ -r "$CF_ENV" ] || die "$CF_ENV not readable"
set -a; . "$CF_ENV"; set +a
[ -n "${CF_TOKEN:-}" ] && [ -n "${CF_ZONE:-}" ] || die "CF_TOKEN / CF_ZONE missing in $CF_ENV"
API=https://api.cloudflare.com/client/v4

cf() { # cf METHOD PATH [JSON]: prints the response body; the token goes in through a pipe, never argv
  local m="$1" p="$2" data=()
  [ -n "${3:-}" ] && data=(--data "$3")
  printf 'Authorization: Bearer %s\n' "$CF_TOKEN" | curl -sS -X "$m" -H @- -H 'Content-Type: application/json' \
    "${data[@]}" "$API$p"
}
js() { python3 -I -c "import json,sys; d=json.load(sys.stdin); $1"; }
ok() { js 'sys.exit(0 if d.get("success") else (print("cloudflare refused:", [(e.get("code"), e.get("message")) for e in d.get("errors") or []], file=sys.stderr) or 1))'; }

addr() { # the box's public address, never printed
  local var="SL_WEB_${1#sl-web-}_ADDR"
  if [ -n "${!var:-}" ]; then printf '%s' "${!var}"; return; fi
  node --input-type=module -e '
    import { readFileSync, existsSync } from "node:fs";
    const [repo, box] = process.argv.slice(1);
    if (!process.env.HCLOUD_TOKEN && existsSync("/root/.hcloud.env")) for (const l of readFileSync("/root/.hcloud.env", "utf8").split("\n")) { const m = l.match(/^\s*(?:export\s+)?HCLOUD_TOKEN=(.*)$/); if (m) process.env.HCLOUD_TOKEN = m[1].trim().replace(/^([\x27"])(.*)\1$/, "$2"); }
    const { hetznerAddresses } = await import(repo + "/scripts/maintenance/machines-heartbeat.mjs");
    const reg = JSON.parse(readFileSync(repo + "/infrastructure/machines.json", "utf8"));
    const id = String(reg.machines.find((m) => m.name === box)?.provider_id ?? "");
    process.stdout.write((await hetznerAddresses()).get(id) ?? "");' "$REPO" "$1"
}
onbox() { local a="$1"; shift; ssh -o BatchMode=yes -o ConnectTimeout=10 "root@$a" "$@"; }

echo "edge-hostname.sh: mode=$MODE name=$NAME tunnel=$TUNNEL"
ACC=$(cf GET "/zones/$CF_ZONE" | js 'print(d["result"]["account"]["id"])') || die "cannot read the zone"
ZONE_NAME=$(cf GET "/zones/$CF_ZONE" | js 'print(d["result"]["name"])')
case "$NAME" in *."$ZONE_NAME") ;; *) die "$NAME is not in the zone $ZONE_NAME" ;; esac
TID=$(cf GET "/accounts/$ACC/cfd_tunnel?is_deleted=false&name=$TUNNEL" | js 'r=d.get("result") or []; print(r[0]["id"] if r else "")')
REC=$(cf GET "/zones/$CF_ZONE/dns_records?name=$NAME" | js 'r=d.get("result") or []; print(" ".join([r[0]["id"], r[0]["type"], r[0]["content"], str(r[0]["proxied"])]) if r else "")')
declare -A ADDR
for b in "${BOXES[@]}"; do ADDR[$b]=$(addr "$b"); [ -n "${ADDR[$b]}" ] || die "no address for $b (Hetzner API, or SL_WEB_${b#sl-web-}_ADDR)"; done

# Curl through the public name. $1: a curl config on stdin is built here: the operator pass (so the edge's bot
# rules let a request from main through, #933) and the box secret read on the box. With $2 "nosecret" it sends
# NEITHER, as a stranger would: the operator-pass rule skips every later custom rule ("ruleset": "current"),
# the edge rule among them, so a no-secret probe that carried the pass reached Caddy and read `empty` with the
# rule in place (2026-11-27, #1111). Field 4 is cf-mitigated: `cf-page` beside `challenge` there is a bot
# challenge, not the edge rule; the rule's block leaves it `-`.
through() { # through PATH [nosecret] -> prints "status|cf-cache-status|x-sl-origin|cf-mitigated|bytes|cloudflare-page"
  local path="$1" mode="${2:-secret}" secret='' pass=''
  [ "$mode" = secret ] && pass=$(sed -n 's/^SL_EDGE_OPERATOR_PASS=//p' "$APP_ENV" 2>/dev/null | head -1 | tr -d '"'"'")
  [ "$mode" = secret ] && secret=$(onbox "${ADDR[sl-web-2]}" 'sed -n "s/^SL_BOX_SECRET=//p" /etc/sl-web/caddy.env | head -1 | tr -d "\n"')
  local hdr; hdr=$(mktemp); local body; body=$(mktemp)
  {
    [ -n "$pass" ] && printf 'header = "X-SL-Operator-Pass: %s"\n' "$pass"
    [ -n "$secret" ] && printf 'header = "X-SL-Origin-Secret: %s"\n' "$secret"
    printf 'url = "https://%s%s"\n' "$NAME" "$path"
  } | curl -sS -K - -o "$body" -D "$hdr" --max-time 20 -A 'sl-edge-hostname-check/1 (+v3#1111)' || true
  unset secret pass
  python3 -I - "$hdr" "$body" <<'PY'
import sys
h = {}; status = '000'
for line in open(sys.argv[1], encoding='latin-1'):
    line = line.rstrip('\r\n')
    if line.startswith('HTTP/'): status = line.split()[1]; h = {}
    elif ':' in line: k, v = line.split(':', 1); h[k.strip().lower()] = v.strip()
b = open(sys.argv[2], 'rb').read()
page = 'cf-page' if (b'cloudflare' in b.lower() and b'<html' in b.lower()) else ('empty' if not b else 'body')
print('|'.join([status, h.get('cf-cache-status', '-'), h.get('x-sl-origin', '-'), h.get('cf-mitigated', '-'), str(len(b)), page]))
PY
  rm -f "$hdr" "$body"
}

if [ "$MODE" = undo ]; then
  for b in "${BOXES[@]}"; do
    onbox "${ADDR[$b]}" 'systemctl disable --now cloudflared-sl-web-edge 2>/dev/null; rm -f /etc/cloudflared/sl-web-edge.token /etc/systemd/system/cloudflared-sl-web-edge.service; systemctl daemon-reload'
    say "$b: connector stopped and removed (cloudflared-sl-web left as it is)"
  done
  if [ -n "$REC" ]; then
    [[ "$(echo "$REC" | cut -d' ' -f3)" == "$TID.cfargotunnel.com" ]] || die "$NAME does not point at $TUNNEL: refusing to delete it"
    cf DELETE "/zones/$CF_ZONE/dns_records/$(echo "$REC" | cut -d' ' -f1)" | ok || die "could not delete $NAME"; say "deleted $NAME"
  fi
  if [ -n "$TID" ]; then
    cf DELETE "/accounts/$ACC/cfd_tunnel/$TID/connections" >/dev/null || true
    cf DELETE "/accounts/$ACC/cfd_tunnel/$TID" | ok || die "could not delete tunnel $TUNNEL"; say "deleted tunnel $TUNNEL"
  fi
  echo "done (undo). The Worker must not name $NAME any more: BOX_SHARED=0, or deploy without BOX_SHARED_ORIGIN."
  exit 0
fi

if [ "$MODE" = check ] || [ "$MODE" = purge ]; then
  [ -n "$TID" ] || die "tunnel $TUNNEL does not exist"
  cf GET "/accounts/$ACC/cfd_tunnel/$TID" | js 'r=d["result"]; print("  tunnel", r["name"], "status", r.get("status"), "connections", len(r.get("connections") or []), "connector(s)", len({c.get("client_id") for c in r.get("connections") or []}))'
  cf GET "/accounts/$ACC/cfd_tunnel/$TID/configurations" | js 'i=d["result"]["config"]["ingress"]; print("  ingress:", "; ".join((x.get("hostname") or "*") + " -> " + x["service"] + (" host/sni " + (x.get("originRequest") or {}).get("httpHostHeader","") if x.get("hostname") else "") for x in i))'
  [ -n "$REC" ] && say "dns: $NAME $(echo "$REC" | cut -d' ' -f2) -> $([ "$(echo "$REC" | cut -d' ' -f3)" = "$TID.cfargotunnel.com" ] && echo "tunnel $TUNNEL" || echo OTHER) proxied=$(echo "$REC" | cut -d' ' -f4)" || say "dns: $NAME MISSING"
  for b in "${BOXES[@]}"; do say "$b: edge connector $(onbox "${ADDR[$b]}" 'systemctl is-active cloudflared-sl-web-edge' || true), per-box tunnel $(onbox "${ADDR[$b]}" 'systemctl is-active cloudflared-sl-web' || true)"; done
  FILE=$(onbox "${ADDR[sl-web-2]}" 'cd /srv/sl-web/static && ls _next/static/chunks/*.js | head -1')
  FILE3=$(onbox "${ADDR[sl-web-3]}" "test -f /srv/sl-web/static/$FILE && echo yes || echo no")
  [ "$FILE3" = yes ] || die "the test file is not on sl-web-3 too; pick another release"
fi

if [ "$MODE" = check ]; then
  say "no secret:   $(through /book/edge-check-$$ nosecret)   (want 403 and 'cf-page' with field 4 '-': the edge rule refused it; 'empty' = only Caddy did; 'challenge' in field 4 = a bot rule answered, not the edge rule)"
  say "with secret: $(through "/_box/$FILE?check=$$")   (want 200, x-sl-origin box)"
  say "unknown path with secret: $(through /api/edge-check-$$)   (want 404: Caddy serves /book and /_box only)"
  echo "done (check)."
  exit 0
fi

if [ "$MODE" = purge ]; then
  # A content-hashed static file of the box build, under a query of our own so this test touches no copy a
  # reader could have: Cloudflare keeps .js by default (no Worker, no rule needed), and the query is in the key.
  P="/_box/$FILE?purge-test=$(date +%s)"
  say "1st: $(through "$P")   (want MISS)"
  say "2nd: $(through "$P")   (want HIT)"
  node --env-file="$APP_ENV" --input-type=module -e '
    const { purgeUrls } = await import(process.argv[1] + "/scripts/lib/cloudflare-purge.mjs");
    const r = await purgeUrls([process.argv[2]]);
    console.log("  purgeUrls:", JSON.stringify({ requested: r.requested, purged: r.purged, failed: r.failed }));' "$REPO" "https://$NAME$P"
  sleep 5
  say "3rd: $(through "$P")   (want MISS: the purge emptied the shared copy)"
  say "4th: $(through "$P")   (want HIT again)"
  # The gap the edge rule closes: Cloudflare answers a cache-eligible URL (.js here) from the shared copy before
  # Caddy's secret check. With the rule in place this must be Cloudflare's block page (403, cf-page); without it,
  # a HIT. Book pages are not eligible for a direct request (DYNAMIC), only for the Worker's cacheEverything fetch.
  say "5th, no secret: $(through "$P" nosecret)   (want 403 cf-page once the edge rule exists; a HIT means it does not)"
  echo "done (purge-test)."
  exit 0
fi

# ── dry run / apply ──────────────────────────────────────────────────────────
# 1. the tunnel
if [ -n "$TID" ]; then say "tunnel $TUNNEL exists"
elif [ "$MODE" = dry ]; then say "would create tunnel $TUNNEL (remotely managed)"
else
  SEC=$(python3 -I -c 'import secrets,base64;print(base64.b64encode(secrets.token_bytes(32)).decode())')
  R=$(cf POST "/accounts/$ACC/cfd_tunnel" "{\"name\":\"$TUNNEL\",\"config_src\":\"cloudflare\",\"tunnel_secret\":\"$SEC\"}")
  unset SEC
  echo "$R" | ok || die "could not create the tunnel (the token needs the account's cloudflared Edit)"
  TID=$(echo "$R" | js 'print(d["result"]["id"])')
  say "created tunnel $TUNNEL"
fi

# 2. its ingress: Caddy's site name and port, read on the box (the same on both, checked)
SITE=$(onbox "${ADDR[sl-web-2]}" 'sed -n "s/^SL_BOX_SITE=//p" /etc/sl-web/caddy.env')
SITE3=$(onbox "${ADDR[sl-web-3]}" 'sed -n "s/^SL_BOX_SITE=//p" /etc/sl-web/caddy.env')
[ "$SITE" = "$SITE3" ] || die "SL_BOX_SITE differs between the boxes; one name cannot serve both"
SITE_HOST="${SITE%:*}"; SITE_PORT="${SITE##*:}"
[[ "$SITE_PORT" =~ ^[0-9]+$ ]] && [[ "$SITE_HOST" =~ ^[a-z0-9.-]+$ ]] || die "SL_BOX_SITE is not host:port"
CFG="{\"config\":{\"ingress\":[{\"hostname\":\"$NAME\",\"service\":\"https://127.0.0.1:$SITE_PORT\",\"originRequest\":{\"httpHostHeader\":\"$SITE_HOST\",\"originServerName\":\"$SITE_HOST\",\"noTLSVerify\":true}},{\"service\":\"http_status:404\"}]}}"
if [ "$MODE" = dry ]; then say "would set the ingress: $NAME -> Caddy on each box's loopback (Host/SNI $SITE_HOST), else 404"
else cf PUT "/accounts/$ACC/cfd_tunnel/$TID/configurations" "$CFG" | ok || die "could not set the ingress"; say "ingress set"; fi

# 3. a connector on each box
for b in "${BOXES[@]}"; do
  a="${ADDR[$b]}"
  if [ "$MODE" = dry ]; then say "would install cloudflared-sl-web-edge.service on $b, pipe the tunnel token to it, enable it"; continue; fi
  onbox "$a" 'test -x /usr/bin/cloudflared' || die "cloudflared is not at /usr/bin/cloudflared on $b"
  onbox "$a" 'cat > /etc/systemd/system/cloudflared-sl-web-edge.service' < "$HERE/cloudflared-sl-web-edge.service"
  HERE_SUM=$(cf GET "/accounts/$ACC/cfd_tunnel/$TID/token" | js 'sys.stdout.write(d["result"])' | sha256sum | cut -c1-8)
  BOX_SUM=$(cf GET "/accounts/$ACC/cfd_tunnel/$TID/token" | js 'sys.stdout.write(d["result"])' \
    | onbox "$a" 'umask 077; install -d -m 0700 /etc/cloudflared; cat > /etc/cloudflared/sl-web-edge.token; sha256sum /etc/cloudflared/sl-web-edge.token | cut -c1-8')
  [ "$HERE_SUM" = "$BOX_SUM" ] || die "the token on $b does not match what Cloudflare returned"
  onbox "$a" 'systemctl daemon-reload && systemctl enable cloudflared-sl-web-edge >/dev/null 2>&1 && systemctl restart cloudflared-sl-web-edge'
  n=0; for _ in $(seq 1 30); do
    n=$(onbox "$a" 'journalctl -u cloudflared-sl-web-edge --since "-2min" --no-pager -o cat | grep -c "Registered tunnel connection"' || true)
    [ "${n:-0}" -ge 4 ] && break; sleep 2
  done
  [ "${n:-0}" -ge 1 ] || die "cloudflared-sl-web-edge on $b registered no connection"
  say "$b: token in place (hash prefix matches), $n connections registered; cloudflared-sl-web untouched ($(onbox "$a" 'systemctl is-active cloudflared-sl-web'))"
done

# 4. the name: a proxied CNAME to the tunnel
TARGET="$TID.cfargotunnel.com"
BODY="{\"type\":\"CNAME\",\"name\":\"$NAME\",\"content\":\"$TARGET\",\"proxied\":true,\"comment\":\"Web boxes, shared edge copy: tunnel $TUNNEL, a connector on each box (v3 #1111)\"}"
if [ -z "$REC" ]; then
  if [ "$MODE" = dry ]; then say "would create $NAME (proxied CNAME to tunnel $TUNNEL)"
  else cf POST "/zones/$CF_ZONE/dns_records" "$BODY" | ok || die "could not create $NAME"; say "created $NAME"; fi
elif [ "$(echo "$REC" | cut -d' ' -f3)" = "$TARGET" ]; then say "$NAME already points at tunnel $TUNNEL"
else die "$NAME exists and does not point at tunnel $TUNNEL: refusing to overwrite it"
fi
echo "done ($MODE). Next: --check, then the edge rule (README 'The shared copy'), then --purge-test. Undo: --undo."
