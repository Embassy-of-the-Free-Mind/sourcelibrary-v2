#!/usr/bin/env bash
# Weekly Book Map rebuild (#559): build the next version from live data, check it, publish it to R2 as
# book-map/vN/, point book-map/latest.json at it (the page reads that pointer, so no deploy), and keep
# the newest three scheduled versions. v1-v3 were built by hand on the laptop and are never pruned.
#
# PRIOR ART: scripts/maps/build-book-map.py (the build) and scripts/maps/upload-map-data.mjs (the R2
# side); this file only strings them together for cron. Runs on l7a (infrastructure/l7a-crontab).
#
# A build that fails a gate (under 90% of the last version's books, a measure 3+ points worse, too few
# clusters) or any step that errors publishes nothing and pages ntfy. The page keeps the old version.
#
# Reads per run: Supabase book_embeddings ~230 MB (not Atlas); Mongo books + book_indexes terms ~150 MB
# from Atlas = ~0.6 GB a month at $0.09/GB. Gemini: query embeddings are cached, so $0 most weeks.
#
#   scripts/maps/book-map-weekly.sh            build, check, publish
#   scripts/maps/book-map-weekly.sh --dry-run  build and check only
set -uo pipefail

REPO=${BOOK_MAP_REPO:-/data/scratch/sl/sourcelibrary}
PY=${BOOK_MAP_PYTHON:-/data/scratch/sl/venvs/book-map/bin/python}
ENVF=${BOOK_MAP_ENV:-/root/sourcelibrary/.env.production.local}
WORK=${BOOK_MAP_WORK:-/data/scratch/sl/book-map}
DRY=0; [ "${1:-}" = "--dry-run" ] && DRY=1
mkdir -p "$WORK/out"
cd "$REPO" || exit 1
log() { echo "[$(date -u +%FT%TZ)] $*"; }
fail() {
  log "FAILED: $*"
  bash scripts/lib/ntfy.sh -s -m 20 -H "Title: Book Map weekly rebuild did not publish" -H "Priority: default" -H "Tags: world_map" \
    -d "$* — the map keeps its current version. Log: $WORK/weekly.log on l7a (#559)" >/dev/null 2>&1 || true
  exit 1
}
[ -x "$PY" ] || fail "no python venv at $PY (see the header of scripts/maps/build-book-map.py)"

up() { node --no-warnings --env-file="$ENVF" scripts/maps/upload-map-data.mjs "$@"; }
LATEST=$(up --latest book-map) || fail "could not read book-map/latest.json from R2"
echo "$LATEST" | head -1 > "$WORK/previous.json"
N=$(echo "$LATEST" | tail -1)
[ "$N" -ge 4 ] 2>/dev/null || fail "bad next version '$N'"
OUT="$WORK/out/v$N"
rm -rf "$OUT"
log "building v$N (previous: $(cat "$WORK/previous.json"))"

RUN=(nice -n 10 "$PY" scripts/maps/build-book-map.py --out "$OUT" --version "$N" --cache "$WORK/cache" --previous "$WORK/previous.json")
# Inside the capped slice on a box that has one (cloudlayer, l7a): the map must never crowd out the box's own service.
if systemctl list-units --type=slice 2>/dev/null | grep -q sourcelibrary.slice; then
  RUN=(systemd-run --quiet --scope --slice=sourcelibrary.slice "${RUN[@]}")
fi
"${RUN[@]}"; rc=$?
[ $rc -eq 3 ] && fail "v$N failed its checks: $(tr '\n' ' ' < "$OUT/FAILED")"
[ $rc -eq 0 ] || fail "the build of v$N exited $rc"

if [ $DRY -eq 1 ]; then log "dry run: v$N built in $OUT, not published"; exit 0; fi
up "$OUT" "book-map/v$N" || fail "upload of v$N failed"
up --point "book-map/v$N" --meta "$OUT/meta.json" || fail "could not point latest.json at v$N"
up --prune book-map --keep 3 --from 4 || log "prune failed (not fatal)"
# Local copies: the newest three.
ls -d "$WORK"/out/v* 2>/dev/null | sort -V | head -n -3 | xargs -r rm -rf
log "published v$N: $(python3 -c "import json;m=json.load(open('$OUT/meta.json'));print(m['books'],'books,',m['regions'],'regions,',m['sub_regions'],'sub-regions,',m['measures'])")"
