#!/bin/bash
# Once a day, comment on #968 how far the live copy fell behind Supabase in the last 24 hours (v3 #968).
# CUTOVER.md "Before the day" 1 asks for `behind` under 100 MB for 24 hours, through Supabase's 03:00-04:10 UTC
# pg_cron hour. The numbers are the guard's (guard.sh on sl-pg-1 reads Supabase's slot every 10 minutes into
# guard.jsonl); this only reads that file over ssh and adds up. It writes nothing on either database.
# PRIOR ART: finish.sh (same ssh and comment helpers); the tengyur watchdog's self-removing cron line (#6361).
#
#   behind-daily.sh [--dry-run]      # --dry-run prints the comment instead of posting it
# Installed on main as one crontab line marked `# behind-daily-968`, run at 05:10 UTC. After its run on or after
# UNTIL (default 2026-11-28) it removes its own line: three reports, then nothing.
set -uo pipefail
REPO=Embassy-of-the-Free-Mind/sourcelibrary-v3; ISSUE=968; UNTIL=${UNTIL:-2026-11-28}; MARK='# behind-daily-968'
ST=/root/.sl-pg/live-copy; mkdir -p "$ST"; LOG=$ST/behind-daily.log
DRY=0; [ "${1:-}" = --dry-run ] && DRY=1
box_ip() { ( set -a; . /root/.hcloud.env; set +a
  curl -s -m 20 -H "Authorization: Bearer $HCLOUD_TOKEN" "https://api.hetzner.cloud/v1/servers?name=sl-pg-1" \
    | python3 -c 'import json,sys;print(json.load(sys.stdin)["servers"][0]["public_net"]["ipv4"]["ip"])' ); }
P1=$(box_ip 2>/dev/null)
J=$(mktemp "$ST/guard.XXXXXX")
if ! timeout 120 ssh -o BatchMode=yes -o ConnectTimeout=15 "root@$P1" 'tail -n 400 /var/lib/sl-postgres/live-copy/guard.jsonl' > "$J" 2>/dev/null; then
  body="**Live copy (#968), daily \`behind\`: could not read the guard's log on sl-pg-1** ($(date -u +%FT%TZ)). Nothing was measured today; read \`/var/lib/sl-postgres/live-copy/guard.jsonl\` on the box."
else
  body=$(python3 -I - "$J" <<'PY'
import json, sys, datetime as dt
now = dt.datetime.now(dt.timezone.utc); since = now - dt.timedelta(hours=24)
rows = []
for line in open(sys.argv[1]):
    try: d = json.loads(line)
    except ValueError: continue
    at = dt.datetime.strptime(d["at"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=dt.timezone.utc)
    if at < since: continue
    b = None
    for s in (d.get("slots") or "").split():
        p = s.split(":")
        if p[0] == "sl_from_supabase" and len(p) >= 4 and p[3].isdigit(): b = int(p[3])
    rows.append((at, b, (d.get("slots") or "").split(":")[2] if d.get("slots") else "?"))
MB = 1024 * 1024
read = [(a, b) for a, b, _ in rows if b is not None]
over = sorted({a.strftime("%m-%d %H:00") for a, b in read if b > 100 * MB})
win = [(a, b) for a, b in read if a.time() >= dt.time(3, 0) and a.time() <= dt.time(4, 10)]
lost = [a for a, _, w in rows if w in ("lost", "unreserved")]
exp = 144
top = max(read, key=lambda x: x[1]) if read else None
lines = ["**Live copy (#968), daily `behind`, %s to %s UTC** (the guard's 10-minute samples of the slot on Supabase)." % (since.strftime("%m-%d %H:%M"), now.strftime("%m-%d %H:%M")), ""]
lines.append("- Samples read: **%d of %d** expected%s." % (len(read), exp, "" if len(read) >= exp - 2 else " (a gap: the guard did not run, or could not read Supabase; the highest value below may miss the worst moment)"))
if top:
    lines.append("- Highest `behind`: **%.1f MB** at %s UTC." % (top[1] / MB, top[0].strftime("%m-%d %H:%M")))
lines.append("- Hours with a sample over 100 MB: %s." % (", ".join(over) if over else "**none**"))
if win:
    lines.append("- Supabase's 03:00-04:10 pg_cron hour: %d samples, highest %.1f MB." % (len(win), max(b for _, b in win) / MB))
else:
    lines.append("- Supabase's 03:00-04:10 pg_cron hour: **no samples** in this window.")
if lost:
    lines.append("- **`wal_status` lost or unreserved** at %s: the copy may be broken (live-copy/README.md)." % ", ".join(a.strftime("%H:%M") for a in lost[:5]))
ok = read and len(read) >= exp - 2 and not over and win and not lost
lines += ["", "Runbook check (CUTOVER.md, Before the day 1): **%s**." % ("met for these 24 hours" if ok else "not shown for these 24 hours")]
print("\n".join(lines))
PY
)
fi
rm -f "$J"
echo "$(date -u +%FT%TZ) $(printf '%s' "$body" | tr '\n' ' ' | cut -c1-300)" >> "$LOG"
if [ "$DRY" = 1 ]; then printf '%s\n' "$body"; exit 0; fi
f=$(mktemp "$ST/comment.XXXXXX"); printf '%s\n\n<sub>behind-daily.sh on main, last run %s</sub>\n' "$body" "$UNTIL" > "$f"
gh api "repos/$REPO/issues/$ISSUE/comments" -F "body=@$f" --jq .html_url >> "$LOG" 2>&1 || echo "comment failed" >> "$LOG"
rm -f "$f"
if [ "$(date -u +%F)" \> "$UNTIL" ] || [ "$(date -u +%F)" = "$UNTIL" ]; then
  crontab -l 2>/dev/null | grep -vF "$MARK" | crontab - && echo "$(date -u +%FT%TZ) removed own cron line" >> "$LOG"
fi
