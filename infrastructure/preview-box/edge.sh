#!/bin/bash
# The previews' public side (#1988): Cloudflare Access application, tunnel, the box's connector, DNS name.
# Run on main (it reaches the preview box over ssh), with a Cloudflare token that can do all four (below).
#
# PRIOR ART: infrastructure/web-box/edge-hostname.sh (#1111) — the same tunnel, ingress, connector and CNAME calls for
# box-edge.sourcelibrary.org, whose gate is a secret header. It does not fit as is: here the gate is Cloudflare Access
# (an application and its policy, created FIRST), and the tunnel's ingress carries `access.required` with that
# application's audience, so cloudflared itself refuses a request without a valid Access token.
#
#   edge.sh --emails-file F            dry run: read what exists, say what --apply would do
#   edge.sh --apply --emails-file F    create, in this order: Access app + policy, tunnel + ingress (access.required),
#                                      the connector on the box, and last the DNS name
#   edge.sh --check                    read every piece back; through the name without a login: Access's sign-in
#   edge.sh --undo                     DNS name, connector, tunnel, Access application: all removed
#   options: --wildcard (also *.preview.sourcelibrary.org: needs an edge certificate for two-level names, which the
#            zone's free one is not; README "One name"), --email-domain D (allow a whole domain as well as the
#            emails), --cf-env FILE (default /root/.sl-db/cf.env), --box NAME (default sl-web-4)
#
# The order is the point: no moment exists in which the name resolves to the box and Access is not in front of it.
# --apply stops before the DNS name if the Access application, its policy or the ingress's access.required cannot be
# read back as written.
#
# Needs CF_TOKEN and CF_ZONE in --cf-env: Account > Access: Apps and Policies > Edit, Account > Access: Organizations
# > Read, Account > Cloudflare One Connector: cloudflared > Edit, Zone > DNS > Edit. The emails file holds one address
# per line (# comments allowed); it lives in the private ops repo, never in this one. No address and no token is
# printed: only counts. The tunnel token goes by pipe to the box and is checked by a hash prefix at both ends.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
NAME=preview.sourcelibrary.org
TUNNEL=sl-preview
APP_NAME="Source Library previews"
BOX=sl-web-4
MODE=dry; CF_ENV=/root/.sl-db/cf.env; EMAILS=""; EMAIL_DOMAIN=""; WILDCARD=0
while [ $# -gt 0 ]; do
  case "$1" in
    --apply) MODE=apply ;;
    --dry-run) MODE=dry ;;
    --check) MODE=check ;;
    --undo) MODE=undo ;;
    --wildcard) WILDCARD=1 ;;
    --emails-file) EMAILS="$2"; shift ;;
    --email-domain) EMAIL_DOMAIN="$2"; shift ;;
    --cf-env) CF_ENV="$2"; shift ;;
    --box) BOX="$2"; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done
die() { echo "edge.sh: $*" >&2; exit 1; }
say() { echo "  $*"; }
[ -r "$CF_ENV" ] || die "$CF_ENV not readable"
set -a; . "$CF_ENV"; set +a
[ -n "${CF_TOKEN:-}" ] && [ -n "${CF_ZONE:-}" ] || die "CF_TOKEN / CF_ZONE missing in $CF_ENV"
API=https://api.cloudflare.com/client/v4
NAMES=("$NAME"); [ "$WILDCARD" = 1 ] && NAMES+=("*.$NAME")

cf() { # cf METHOD PATH [JSON]: the response body; the token goes in through a pipe, never argv
  local m="$1" p="$2" data=()
  [ -n "${3:-}" ] && data=(--data "$3")
  printf 'Authorization: Bearer %s\n' "$CF_TOKEN" | curl -sS -X "$m" -H @- -H 'Content-Type: application/json' \
    "${data[@]}" "$API$p"
}
js() { python3 -I -c "import json,sys; d=json.load(sys.stdin); $1"; }
ok() { js 'sys.exit(0 if d.get("success") else (print("cloudflare refused:", [(e.get("code"), e.get("message")) for e in d.get("errors") or []], file=sys.stderr) or 1))'; }

addr() { # the box's public address, never printed (as edge-hostname.sh)
  local var; var="$(echo "${1//-/_}" | tr a-z A-Z)_ADDR"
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
onbox() { ssh -o BatchMode=yes -o ConnectTimeout=10 "root@$BOX_ADDR" "$@"; }

# The policy's include rules, from the emails file (and --email-domain); never printed.
include_json() {
  python3 -I - "$EMAILS" "$EMAIL_DOMAIN" <<'PY'
import json, re, sys
path, domain = sys.argv[1], sys.argv[2]
rules = []
if path:
    for line in open(path, encoding='utf-8'):
        e = line.split('#', 1)[0].strip()
        if not e: continue
        if not re.fullmatch(r'[^@\s]+@[^@\s]+\.[^@\s]+', e): sys.exit(f'not an email address on a line of {path}')
        rules.append({'email': {'email': e}})
if domain:
    if not re.fullmatch(r'[a-z0-9.-]+\.[a-z]{2,}', domain): sys.exit('--email-domain is not a domain')
    rules.append({'email_domain': {'domain': domain}})
if not rules: sys.exit('no one to let in: give --emails-file (and/or --email-domain)')
print(json.dumps(rules))
PY
}

echo "edge.sh: mode=$MODE name=$NAME tunnel=$TUNNEL box=$BOX wildcard=$WILDCARD"
ACC=$(cf GET "/zones/$CF_ZONE" | js 'print(d["result"]["account"]["id"])') || die "cannot read the zone"
ZONE_NAME=$(cf GET "/zones/$CF_ZONE" | js 'print(d["result"]["name"])')
case "$NAME" in *."$ZONE_NAME") ;; *) die "$NAME is not in the zone $ZONE_NAME" ;; esac
APPS=$(cf GET "/accounts/$ACC/access/apps?per_page=1000") ; echo "$APPS" | ok || die "cannot read Access applications (the token needs Access: Apps and Policies)"
APP=$(echo "$APPS" | js "r=[a for a in d['result'] if a.get('domain')=='$NAME']; print(r[0]['id']+' '+r[0]['aud'] if r else '')")
APP_ID="${APP%% *}"; AUD="${APP#* }"
TEAM=$(cf GET "/accounts/$ACC/access/organizations" | js 'print((d.get("result") or {}).get("auth_domain","").split(".")[0])') || TEAM=""
TID=$(cf GET "/accounts/$ACC/cfd_tunnel?is_deleted=false&name=$TUNNEL" | js 'r=d.get("result") or []; print(r[0]["id"] if r else "")')
declare -A REC
for n in "${NAMES[@]}"; do
  REC[$n]=$(cf GET "/zones/$CF_ZONE/dns_records?name=$n" | js 'r=d.get("result") or []; print(" ".join([r[0]["id"], r[0]["type"], r[0]["content"], str(r[0]["proxied"])]) if r else "")')
done
BOX_ADDR=$(addr "$BOX"); [ -n "$BOX_ADDR" ] || die "no address for $BOX (Hetzner API, or ${BOX//-/_}_ADDR in upper case)"

ingress_ok() { # the live ingress sends every name to the proxy with access.required and this app's audience
  cf GET "/accounts/$ACC/cfd_tunnel/$TID/configurations" | python3 -I -c '
import json, sys
d = json.load(sys.stdin); aud, team, names = sys.argv[1], sys.argv[2], sys.argv[3:]
ing = (d.get("result") or {}).get("config", {}).get("ingress") or []
byname = {x.get("hostname"): x for x in ing if x.get("hostname")}
for n in names:
    a = (byname.get(n, {}).get("originRequest") or {}).get("access") or {}
    if not (a.get("required") is True and aud in (a.get("audTag") or []) and a.get("teamName") == team): sys.exit(1)
if any(x.get("hostname") not in names for x in ing if x.get("hostname")): sys.exit(1)
if not ing or ing[-1].get("hostname") or ing[-1].get("service") != "http_status:404": sys.exit(1)
' "$AUD" "$TEAM" "${NAMES[@]}"
}

if [ "$MODE" = undo ]; then
  for n in "${NAMES[@]}"; do
    r="${REC[$n]}"; [ -n "$r" ] || continue
    [ "$(echo "$r" | cut -d' ' -f3)" = "$TID.cfargotunnel.com" ] || die "$n does not point at $TUNNEL: refusing to delete it"
    cf DELETE "/zones/$CF_ZONE/dns_records/$(echo "$r" | cut -d' ' -f1)" | ok || die "could not delete $n"; say "deleted $n"
  done
  onbox 'systemctl disable --now cloudflared-sl-preview 2>/dev/null; rm -f /etc/cloudflared/sl-preview.token'
  say "$BOX: connector stopped, token removed"
  if [ -n "$TID" ]; then
    cf DELETE "/accounts/$ACC/cfd_tunnel/$TID/connections" >/dev/null || true
    cf DELETE "/accounts/$ACC/cfd_tunnel/$TID" | ok || die "could not delete tunnel $TUNNEL"; say "deleted tunnel $TUNNEL"
  fi
  if [ -n "$APP_ID" ]; then cf DELETE "/accounts/$ACC/access/apps/$APP_ID" | ok || die "could not delete the Access application"; say "deleted the Access application"; fi
  echo "done (undo). The previews still build on $BOX; nothing outside the box reaches them."
  exit 0
fi

if [ "$MODE" = check ]; then
  [ -n "$APP_ID" ] && say "Access application: present, $(cf GET "/accounts/$ACC/access/apps/$APP_ID/policies" | js 'r=d.get("result") or []; print(len(r), "policy(ies),", sum(len(p.get("include") or []) for p in r), "include rule(s)")')" || say "Access application: MISSING"
  [ -n "$TID" ] && cf GET "/accounts/$ACC/cfd_tunnel/$TID" | js 'r=d["result"]; print("  tunnel", r["name"], "status", r.get("status"), "connections", len(r.get("connections") or []))' || say "tunnel: MISSING"
  [ -n "$TID" ] && { ingress_ok && say "ingress: every name -> proxy with access.required (this app's audience), else 404" || say "ingress: NOT as written (access.required missing or different)"; }
  for n in "${NAMES[@]}"; do
    r="${REC[$n]}"
    [ -n "$r" ] && say "dns: $n -> $([ "$(echo "$r" | cut -d' ' -f3)" = "$TID.cfargotunnel.com" ] && echo "tunnel $TUNNEL" || echo OTHER) proxied=$(echo "$r" | cut -d' ' -f4)" || say "dns: $n missing"
  done
  say "$BOX: connector $(onbox 'systemctl is-active cloudflared-sl-preview' || true), proxy $(onbox 'systemctl is-active sl-preview-proxy' || true), builder timer $(onbox 'systemctl is-active sl-preview-build.timer' || true)"
  say "$BOX: proxy without an Access header answers $(onbox "curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:8450/" || true) (want 403)"
  # Through the name with no login: Access must answer (a redirect to its sign-in, or 401/403), never the box.
  out=$(curl -s -o /dev/null -D - --max-time 15 "https://$NAME/_preview/" | tr -d '\r' | awk 'NR==1{print $2} tolower($1)=="location:"{print $2}' | tr '\n' ' ')
  say "through $NAME without a login: $out (want 302 to <team>.cloudflareaccess.com, or 401/403)"
  echo "done (check)."
  exit 0
fi

# ── dry run / apply ──────────────────────────────────────────────────────────
INCLUDE=$(include_json) || die "the policy's include rules"
say "policy: $(echo "$INCLUDE" | js 'print(len(d), "include rule(s)")') from the emails file$([ -n "$EMAIL_DOMAIN" ] && echo " and the domain")"
[ -n "$TEAM" ] || die "cannot read the Zero Trust organization's team name (the token needs Access: Organizations Read)"

# 1. Access application and its policy: first, before anything can reach the box.
DOMAINS_JSON=$(python3 -I -c 'import json,sys; print(json.dumps(sys.argv[1:]))' "${NAMES[@]}")
APP_BODY="{\"name\":\"$APP_NAME\",\"type\":\"self_hosted\",\"domain\":\"$NAME\",\"self_hosted_domains\":$DOMAINS_JSON,\"session_duration\":\"24h\",\"app_launcher_visible\":false,\"auto_redirect_to_identity\":false,\"http_only_cookie_attribute\":true,\"same_site_cookie_attribute\":\"lax\"}"
if [ -n "$APP_ID" ]; then say "Access application exists; updating its domains"
  [ "$MODE" = apply ] && { cf PUT "/accounts/$ACC/access/apps/$APP_ID" "$APP_BODY" | ok || die "could not update the Access application"; }
elif [ "$MODE" = dry ]; then say "would create the Access application for ${NAMES[*]} (24 h sessions)"
else
  R=$(cf POST "/accounts/$ACC/access/apps" "$APP_BODY"); echo "$R" | ok || die "could not create the Access application"
  APP_ID=$(echo "$R" | js 'print(d["result"]["id"])'); AUD=$(echo "$R" | js 'print(d["result"]["aud"])')
  say "created the Access application"
fi
POL_BODY="{\"name\":\"Staff\",\"decision\":\"allow\",\"precedence\":1,\"include\":$INCLUDE}"
if [ "$MODE" = apply ]; then
  POL=$(cf GET "/accounts/$ACC/access/apps/$APP_ID/policies" | js 'r=[p for p in d.get("result") or [] if p.get("name")=="Staff"]; print(r[0]["id"] if r else "")')
  if [ -n "$POL" ]; then cf PUT "/accounts/$ACC/access/apps/$APP_ID/policies/$POL" "$POL_BODY" | ok || die "could not update the policy"; say "policy updated"
  else cf POST "/accounts/$ACC/access/apps/$APP_ID/policies" "$POL_BODY" | ok || die "could not create the policy"; say "policy created"; fi
  n=$(cf GET "/accounts/$ACC/access/apps/$APP_ID/policies" | js 'print(sum(1 for p in d.get("result") or [] if p.get("decision")=="allow" and p.get("include")))')
  [ "${n:-0}" -ge 1 ] || die "the Access application has no allow policy after writing one: stopping before the tunnel"
else say "would write the policy \"Staff\" (allow; the include rules above)"; fi

# 2. The tunnel and its ingress: every name -> the proxy, access.required with this application's audience.
if [ -n "$TID" ]; then say "tunnel $TUNNEL exists"
elif [ "$MODE" = dry ]; then say "would create tunnel $TUNNEL (remotely managed)"
else
  SEC=$(python3 -I -c 'import secrets,base64;print(base64.b64encode(secrets.token_bytes(32)).decode())')
  R=$(cf POST "/accounts/$ACC/cfd_tunnel" "{\"name\":\"$TUNNEL\",\"config_src\":\"cloudflare\",\"tunnel_secret\":\"$SEC\"}"); unset SEC
  echo "$R" | ok || die "could not create the tunnel"
  TID=$(echo "$R" | js 'print(d["result"]["id"])'); say "created tunnel $TUNNEL"
fi
if [ "$MODE" = apply ]; then
  CFG=$(python3 -I -c '
import json, sys
aud, team, names = sys.argv[1], sys.argv[2], sys.argv[3:]
acc = {"required": True, "teamName": team, "audTag": [aud]}
ing = [{"hostname": n, "service": "http://127.0.0.1:8450", "originRequest": {"access": acc}} for n in names]
print(json.dumps({"config": {"ingress": ing + [{"service": "http_status:404"}]}}))' "$AUD" "$TEAM" "${NAMES[@]}")
  cf PUT "/accounts/$ACC/cfd_tunnel/$TID/configurations" "$CFG" | ok || die "could not set the ingress"
  ingress_ok || die "the ingress does not read back with access.required: stopping before the connector and the name"
  say "ingress set: ${NAMES[*]} -> proxy, access.required"
else say "would set the ingress: ${NAMES[*]} -> 127.0.0.1:8450 on $BOX, access.required (team, this app's audience), else 404"; fi

# 3. The connector on the box.
if [ "$MODE" = dry ]; then say "would pipe the tunnel token to $BOX and enable cloudflared-sl-preview"
else
  onbox 'test -f /etc/systemd/system/cloudflared-sl-preview.service && systemctl is-active --quiet sl-preview-proxy' \
    || die "$BOX has no preview setup (infrastructure/preview-box/setup.sh) or its proxy is not running"
  HERE_SUM=$(cf GET "/accounts/$ACC/cfd_tunnel/$TID/token" | js 'sys.stdout.write(d["result"])' | sha256sum | cut -c1-8)
  BOX_SUM=$(cf GET "/accounts/$ACC/cfd_tunnel/$TID/token" | js 'sys.stdout.write(d["result"])' \
    | onbox 'umask 077; install -d -m 0700 /etc/cloudflared; cat > /etc/cloudflared/sl-preview.token; sha256sum /etc/cloudflared/sl-preview.token | cut -c1-8')
  [ "$HERE_SUM" = "$BOX_SUM" ] || die "the token on $BOX does not match what Cloudflare returned"
  onbox 'systemctl enable cloudflared-sl-preview >/dev/null 2>&1 && systemctl restart cloudflared-sl-preview'
  n=0; for _ in $(seq 1 30); do
    n=$(onbox 'journalctl -u cloudflared-sl-preview --since "-2min" --no-pager -o cat | grep -c "Registered tunnel connection"' || true)
    [ "${n:-0}" -ge 4 ] && break; sleep 2
  done
  [ "${n:-0}" -ge 1 ] || die "cloudflared-sl-preview on $BOX registered no connection"
  say "$BOX: token in place (hash prefix matches), $n connections registered"
fi

# 4. Last, the name(s): proxied CNAME to the tunnel.
for n in "${NAMES[@]}"; do
  r="${REC[$n]}"
  BODY="{\"type\":\"CNAME\",\"name\":\"$n\",\"content\":\"$TID.cfargotunnel.com\",\"proxied\":true,\"comment\":\"Previews behind Cloudflare Access: tunnel $TUNNEL to $BOX (v3 #1988)\"}"
  if [ -z "$r" ]; then
    if [ "$MODE" = dry ]; then say "would create $n (proxied CNAME to tunnel $TUNNEL)"
    else cf POST "/zones/$CF_ZONE/dns_records" "$BODY" | ok || die "could not create $n"; say "created $n"; fi
  elif [ "$(echo "$r" | cut -d' ' -f3)" = "$TID.cfargotunnel.com" ]; then say "$n already points at tunnel $TUNNEL"
  else die "$n exists and does not point at tunnel $TUNNEL: refusing to overwrite it"
  fi
done
echo "done ($MODE). Next: --check. Undo: --undo."
