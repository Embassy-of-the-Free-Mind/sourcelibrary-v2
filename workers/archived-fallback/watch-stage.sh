#!/usr/bin/env bash
# Daily stage watch for the archived-fallback Worker (#1977). Runs probe.sh against the live domain, diffs it
# against the 2026-12-03 R2 record, drops the differences the README lists as expected for the current stage,
# checks the absent-key 404 and the relay canary, and posts ONE comment on #1977: clean, or the differences.
# Reads public URLs only: no keys, no writes except the comment. Stops by itself after WATCH_UNTIL.
#
# PRIOR ART: probe.sh (the probes and --normalise); scripts/workers/bot-scorecard.mjs (posts a comment on a
# schedule from the Hetzner box). Neither diffs against the record and reports, which is what this adds.
#
# Usage: bash workers/archived-fallback/watch-stage.sh [--post]   (without --post it prints the comment)
set -u
WATCH_UNTIL=${WATCH_UNTIL:-2026-12-16}
ISSUE=${ISSUE:-1977}
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
RECORD="$ROOT/tests/fixtures/archived-fallback/r2-domain-2026-12-03.txt"
BASE=https://images.sourcelibrary.org

today=$(date -u +%F)
if [[ "$today" > "$WATCH_UNTIL" ]]; then echo "watch ended $WATCH_UNTIL; nothing to do"; exit 0; fi

tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
bash "$HERE/probe.sh" > "$tmp/now.txt" 2> "$tmp/probe.err"
bash "$HERE/probe.sh" --normalise < "$RECORD" > "$tmp/rec.norm"
bash "$HERE/probe.sh" --normalise < "$tmp/now.txt" > "$tmp/now.norm"

# Expected differences (README, "Stage 2 result"): the pages row's cache-control, blank lines, vary gaining
# accept-encoding, and the e2-only control now served by the relay (checked separately below).
strip() {
  awk '/^### e2-only control/{skip=1} /^### /&&!/^### e2-only control/{skip=0} !skip' "$1" \
    | grep -v -E '^cache-control: public, max-age=(86400|604800)$|^vary: Origin(, accept-encoding)?$|^$'
}
unexpected=$(diff <(strip "$tmp/rec.norm") <(strip "$tmp/now.norm"))

fail=()
[ -n "$unexpected" ] && fail+=("probe.sh differs from the record beyond the README's expected differences")

absent=$(curl -s -o /dev/null -D - "$BASE/archived/69dc272039623978967d8df4/absent-watch-$(date +%s).jpg")
grep -q '^HTTP/2 404' <<<"$absent" && grep -qi '^x-sl-store: none' <<<"$absent" \
  || fail+=("absent key on the probe book did not answer 404 with x-sl-store: none")

ctl=$(curl -s "$BASE/archived/_e2-control/ctl-1637.jpg" | { md5sum 2>/dev/null || md5 -q; } | cut -d' ' -f1)
[ "$ctl" = 9a30150c910e4d149296e157535fc236 ] || fail+=("relay canary ctl-1637.jpg md5 $ctl, expected 9a30150c…")

master=$(curl -s -o /dev/null -D - "$BASE/archived/69dc272039623978967d8df4/4.jpg")
grep -qi '^x-sl-store: r2' <<<"$master" || fail+=("probe book master has no x-sl-store: r2 (Worker off the route?)")

if [ ${#fail[@]} -eq 0 ]; then
  body="Stage watch $today: **clean**. probe.sh matches the 2026-12-03 record apart from the README's expected differences; absent key 404 \`x-sl-store: none\`; relay canary md5 ok; probe-book master \`x-sl-store: r2\`. (watch-stage.sh, ends $WATCH_UNTIL)"
else
  body="Stage watch $today: **DIFFERENCE**.
$(printf -- '- %s\n' "${fail[@]}")

\`\`\`
$(printf '%s\n' "$unexpected" | head -40)
\`\`\`
Undo if readers are affected: comment the stage route out in workers/archived-fallback/wrangler.toml and redeploy, or \`npx wrangler delete\`. (watch-stage.sh)"
fi

if [ "${1:-}" = "--post" ]; then
  gh issue comment "$ISSUE" --repo Embassy-of-the-Free-Mind/sourcelibrary-v3 --body "$body"
else
  printf '%s\n' "$body"
fi
[ ${#fail[@]} -eq 0 ]
