#!/bin/bash
# The edge rule that refuses box-edge.sourcelibrary.org without the origin secret (v3 #1111, deploy step 1).
# Run on main, not on a box: it reads the secret on the web boxes over ssh and talks to Cloudflare's API.
#
# PRIOR ART: infrastructure/web-box/edge-hostname.sh (#1111) — made the name, the tunnel and the connectors, and
# left this rule to a dashboard click because main's token cannot touch WAF rules. Typing the box secret into a
# browser is what this script replaces (a secret goes from file to API by pipe, never through a person or a GUI).
# Kept separate because it needs a different token (Zone > WAF > Edit) and edge-hostname.sh reads the tunnel
# and both box addresses before any mode runs.
#
#   edge-rule.sh            dry run: list the zone's custom rules, say which Block rule gets the clause and why
#   edge-rule.sh --apply    back up that rule, add the clause, read it back
#   edge-rule.sh --undo     put the rule's expression back from the newest backup (only if it still has the clause)
#   --rule-id <id>          use this Block rule instead of the default pick (the enabled Block rule with the
#                           shortest expression: the least to read when someone opens it in the dashboard)
#
# The clause:  (http.host eq "box-edge.sourcelibrary.org" and not any(http.request.headers["x-sl-origin-secret"][*] eq "<secret>"))
# It is OR-ed onto an existing Block rule because the zone is at its 20 custom-rule limit (#976).
#
# Needs: CF_WAF_TOKEN in /root/.config/cf-waf.env (600; a token with Zone > WAF > Edit on sourcelibrary.org only)
# and CF_ZONE in /root/.sl-db/cf.env. The secret is SL_BOX_SECRET in /etc/sl-web/caddy.env, read on sl-web-2 and
# sl-web-3 and required to be the same on both (compared by hash). Nothing secret is printed: the token goes to
# curl through a file descriptor, the secret only inside the request body on stdin, and every expression shown
# here has the secret masked. Backups (the rule as it was, which holds no secret) go to /root/.sl-web/edge-rule/.
#
# After --apply: infrastructure/web-box/edge-hostname.sh --check must show the no-secret request refused by
# Cloudflare (403 with Cloudflare's block page), not by Caddy. Then workers/web-origin/README.md "The shared copy".
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
HOSTNAME_GUARDED=box-edge.sourcelibrary.org
HEADER=x-sl-origin-secret
MODE=dry; RULE_ID=''; WAF_ENV=/root/.config/cf-waf.env; CF_ENV=/root/.sl-db/cf.env
BACKUPS=/root/.sl-web/edge-rule
SECRET_FILE=''   # tests only: read the secret from this file instead of the boxes
API="${CF_API_BASE:-https://api.cloudflare.com/client/v4}"
while [ $# -gt 0 ]; do
  case "$1" in
    --apply) MODE=apply ;;
    --dry-run) MODE=dry ;;
    --undo) MODE=undo ;;
    --rule-id) RULE_ID="$2"; shift ;;
    --waf-env) WAF_ENV="$2"; shift ;;
    --cf-env) CF_ENV="$2"; shift ;;
    --backups) BACKUPS="$2"; shift ;;
    --secret-file) SECRET_FILE="$2"; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done
die() { echo "edge-rule.sh: $*" >&2; exit 1; }
say() { echo "  $*"; }
for f in "$WAF_ENV" "$CF_ENV"; do [ -r "$f" ] || die "$f not readable"; done
set -a; . "$WAF_ENV"; . "$CF_ENV"; set +a
[ -n "${CF_WAF_TOKEN:-}" ] || die "CF_WAF_TOKEN missing in $WAF_ENV"
[ -n "${CF_ZONE:-}" ] || die "CF_ZONE missing in $CF_ENV"

cf() { # cf METHOD PATH: request body (if any) on stdin; the token goes in through a file descriptor, never argv
  local m="$1" p="$2" body=()
  [ "$m" != GET ] && body=(--data-binary @-)
  curl -sS -X "$m" -H @<(printf 'Authorization: Bearer %s\n' "$CF_WAF_TOKEN") \
    -H 'Content-Type: application/json' ${body[@]+"${body[@]}"} "$API$p"
}
py() { python3 -I -c "$1" "${@:2}"; }

# 1. The zone's custom-rules ruleset.
EP=$(cf GET "/zones/$CF_ZONE/rulesets/phases/http_request_firewall_custom/entrypoint" </dev/null)
printf '%s' "$EP" | py 'import json,sys
d=json.load(sys.stdin)
if not d.get("success"):
    print("edge-rule.sh: cloudflare refused the ruleset read:", [(e.get("code"),e.get("message")) for e in d.get("errors") or []], file=sys.stderr)
    print("  (a 403 / \"not authorized\" means the token lacks Zone > WAF > Edit on this zone)", file=sys.stderr); sys.exit(1)' || exit 1
RS=$(printf '%s' "$EP" | py 'import json,sys; print(json.load(sys.stdin)["result"]["id"])')

# Mask anything after `eq "` in a clause naming our header, so no expression shown here carries the secret.
MASK='import re
def mask(e): return re.sub(r"(\[\"'"$HEADER"'\"\]\[\*\] eq \")[^\"]*\"", "\\1<secret>\"", e)'

echo "edge-rule.sh: mode=$MODE host=$HOSTNAME_GUARDED ruleset=${RS:0:8}…"
echo "custom rules on the zone:"
printf '%s' "$EP" | py "$MASK"'
import json,sys
for r in json.load(sys.stdin)["result"].get("rules") or []:
    e=r["expression"]
    print("  %s  %-16s %-8s len %4d  %s%s" % (r["id"][:12], r["action"], "on" if r.get("enabled", True) else "off", len(e),
          (r.get("description") or "(no description)")[:60], "   <- HAS THE BOX-EDGE CLAUSE" if "'"$HOSTNAME_GUARDED"'" in e else ""))'

HOLDER=$(printf '%s' "$EP" | py 'import json,sys
print(" ".join(r["id"] for r in json.load(sys.stdin)["result"].get("rules") or [] if "'"$HOSTNAME_GUARDED"'" in r["expression"]))')

# --undo: restore the newest backup of the rule that holds the clause.
if [ "$MODE" = undo ]; then
  [ -n "$HOLDER" ] || { echo "no rule holds the clause; nothing to undo"; exit 0; }
  [ "$(wc -w <<<"$HOLDER")" -eq 1 ] || die "more than one rule names $HOSTNAME_GUARDED ($HOLDER); undo by hand"
  B=$(ls -1t "$BACKUPS"/*-"$HOLDER".json 2>/dev/null | head -1) || true
  [ -n "$B" ] || die "no backup for rule $HOLDER in $BACKUPS; remove the clause in the dashboard"
  say "restoring rule ${HOLDER:0:12} from $B"
  py 'import json,sys
r=json.load(open(sys.argv[1]))
for k in ("id","version","last_updated","ref"): r.pop(k,None)
print(json.dumps(r))' "$B" | cf PATCH "/zones/$CF_ZONE/rulesets/$RS/rules/$HOLDER" \
    | py 'import json,sys; d=json.load(sys.stdin); sys.exit(0 if d.get("success") else (print("cloudflare refused:", d.get("errors"), file=sys.stderr) or 1))'
  AFTER=$(cf GET "/zones/$CF_ZONE/rulesets/$RS" </dev/null)
  if printf '%s' "$AFTER" | grep -qF "$HOSTNAME_GUARDED"; then die "read back: a rule still names $HOSTNAME_GUARDED"; fi
  echo "undone: no rule names $HOSTNAME_GUARDED. The name is unguarded at the edge again (Caddy still demands the secret)."
  exit 0
fi

if [ -n "$HOLDER" ]; then
  echo "already in place: rule ${HOLDER:0:12} holds the clause. Nothing to do. (Check it: edge-hostname.sh --check)"
  exit 0
fi

# 2. Which Block rule gets the clause.
PICK=$(printf '%s' "$EP" | py 'import json,sys
want=sys.argv[1]
rules=[r for r in json.load(sys.stdin)["result"].get("rules") or [] if r["action"]=="block"]
if want:
    m=[r for r in rules if r["id"]==want or r["id"].startswith(want)]
    if len(m)!=1: print("", end=""); sys.exit(0)
    r=m[0]
else:
    on=[r for r in rules if r.get("enabled", True)]
    if not on: sys.exit(0)
    r=min(on, key=lambda r: len(r["expression"]))
print(r["id"])' "$RULE_ID")
[ -n "$PICK" ] || die "no Block rule to use (asked for: ${RULE_ID:-the default pick}). List above; pass --rule-id <id>."

# 3. The secret, read on both boxes; must match.
if [ -n "$SECRET_FILE" ]; then
  SECRET=$(head -1 "$SECRET_FILE" | tr -d '\n')
else
  addr() { # the box's public address, never printed (as edge-hostname.sh)
    node --input-type=module -e '
      import { readFileSync, existsSync } from "node:fs";
      const [repo, box] = process.argv.slice(1);
      if (!process.env.HCLOUD_TOKEN && existsSync("/root/.hcloud.env")) for (const l of readFileSync("/root/.hcloud.env", "utf8").split("\n")) { const m = l.match(/^\s*(?:export\s+)?HCLOUD_TOKEN=(.*)$/); if (m) process.env.HCLOUD_TOKEN = m[1].trim().replace(/^([\x27"])(.*)\1$/, "$2"); }
      const { hetznerAddresses } = await import(repo + "/scripts/maintenance/machines-heartbeat.mjs");
      const reg = JSON.parse(readFileSync(repo + "/infrastructure/machines.json", "utf8"));
      const id = String(reg.machines.find((m) => m.name === box)?.provider_id ?? "");
      process.stdout.write((await hetznerAddresses()).get(id) ?? "");' "$REPO" "$1"
  }
  read_secret() { ssh -o BatchMode=yes -o ConnectTimeout=10 "root@$1" 'sed -n "s/^SL_BOX_SECRET=//p" /etc/sl-web/caddy.env | head -1 | tr -d "\n\"'"'"'"'; }
  A2=$(addr sl-web-2); A3=$(addr sl-web-3)
  [ -n "$A2" ] && [ -n "$A3" ] || die "no address for a web box (Hetzner API)"
  SECRET=$(read_secret "$A2"); S3=$(read_secret "$A3")
  h() { printf '%s' "$1" | sha256sum | cut -c1-12; }
  [ "$(h "$SECRET")" = "$(h "$S3")" ] || die "SL_BOX_SECRET differs between sl-web-2 and sl-web-3 (hash $(h "$SECRET") vs $(h "$S3")); fix the boxes first"
  unset S3
fi
[ -n "$SECRET" ] || die "empty SL_BOX_SECRET"
# Only characters that cannot end the quoted string or start an escape in a rule expression.
[[ "$SECRET" =~ ^[A-Za-z0-9._~+/=-]{24,}$ ]] || die "SL_BOX_SECRET has characters this script will not put in a rule expression (or is under 24 long)"

# 4. The new rule: the old expression, OR the clause. Cloudflare's limit is 4,096 characters per expression.
RULE_JSON=$(printf '%s' "$EP" | py 'import json,sys
for r in json.load(sys.stdin)["result"]["rules"]:
    if r["id"]==sys.argv[1]: print(json.dumps(r)); break' "$PICK")
NEW=$(printf '%s\n%s' "$SECRET" "$RULE_JSON" | py 'import json,sys
secret=sys.stdin.readline().rstrip("\n"); r=json.loads(sys.stdin.read())
clause="(http.host eq \"'"$HOSTNAME_GUARDED"'\" and not any(http.request.headers[\"'"$HEADER"'\"][*] eq \"%s\"))" % secret
r["expression"]="(%s) or %s" % (r["expression"], clause)
for k in ("id","version","last_updated","ref"): r.pop(k,None)
print(json.dumps(r))')
LEN=$(printf '%s' "$NEW" | py 'import json,sys; print(len(json.load(sys.stdin)["expression"]))')
[ "$LEN" -le 4096 ] || die "the expression would be $LEN characters (limit 4096); pick a shorter rule with --rule-id"

say "rule to extend: ${PICK:0:12} ($(printf '%s' "$RULE_JSON" | py 'import json,sys; r=json.load(sys.stdin); print((r.get("description") or "no description")[:70])'))"
say "new expression ($LEN characters, secret masked):"
printf '%s' "$NEW" | py "$MASK"'
import json,sys; print("    " + mask(json.load(sys.stdin)["expression"]))'

if [ "$MODE" = dry ]; then
  echo "dry run: nothing changed. Run with --apply to back up rule ${PICK:0:12} and add the clause."
  exit 0
fi

# 5. Back up, patch, read back.
umask 077; mkdir -p "$BACKUPS"
B="$BACKUPS/$(date -u +%Y%m%dT%H%M%SZ)-$PICK.json"
printf '%s' "$RULE_JSON" > "$B"
say "backup of the rule as it was (no secret in it): $B"
printf '%s' "$NEW" | cf PATCH "/zones/$CF_ZONE/rulesets/$RS/rules/$PICK" \
  | py 'import json,sys; d=json.load(sys.stdin); sys.exit(0 if d.get("success") else (print("edge-rule.sh: cloudflare refused the change:", [(e.get("code"),e.get("message")) for e in d.get("errors") or []], file=sys.stderr) or 1))' \
  || die "nothing changed on Cloudflare (backup kept at $B)"
unset SECRET NEW
AFTER=$(cf GET "/zones/$CF_ZONE/rulesets/$RS" </dev/null)
printf '%s' "$AFTER" | py 'import json,sys
d=json.load(sys.stdin); pick=sys.argv[1]
r=[x for x in d["result"]["rules"] if x["id"]==pick]
ok=r and "'"$HOSTNAME_GUARDED"'" in r[0]["expression"] and r[0]["action"]=="block" and r[0].get("enabled", True)
print("  read back: rule %s is %s" % (pick[:12], "a live Block rule holding the clause" if ok else "NOT as expected"))
sys.exit(0 if ok else 1)' "$PICK" || die "read back failed; undo with --undo (backup $B)"
echo "done. Next: infrastructure/web-box/edge-hostname.sh --check (no-secret line must read 403|...|cf-page). Undo: --undo."
