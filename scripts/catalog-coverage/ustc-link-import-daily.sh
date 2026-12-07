#!/usr/bin/env bash
# PRIOR ART: scripts/catalog-coverage/ustc-link-import.mjs (the importer this runs, PR #1850) and
# ustc-link-sort.mjs / ustc-link-holdings.ts (the steps before it). This file only chains them once a
# day; it adds no matcher and no importer. scripts/iiif-discovery/import-wave.mjs is the wave path for
# import_candidates rows, which these links mostly are not (#1779 pilot report).
#
# Daily import pass for the USTC scan links (#1868, part of #1779).
#
# The standing harvest (`ustc-links-1779` on gex45) writes Mongo `ustc_holdings`. Once a day this
# imports what it has found since: Latin works we do not hold, one scan per work (the earliest edition
# with a good link), as HIDDEN catalogue-only books through insertBookIfNew(), USTC number at scope
# `unverified`, sweep `ustc-scan-links-1779`. Every step is incremental over one state directory: a link
# already checked is not fetched again, a work already imported (or declined by the gate) is not tried
# again.
#
#   sample      ustc_holdings rows with links → works (work map from the phase-11 graph)
#   sort        catalogue fields from Postgres ustc_editions, one row per link, classed by library
#   check       GET each importable link once (1 request/s per host). e-rara is not asked: it answered
#               403 and latched its stop on 2026-12-05 (v3#466); drop --skip=e-rara once it lets us back in
#   candidates  import_candidates lookup (read-only)
#   holdings    checkHoldings() per link: is the object or the edition already ours? Links last found
#               `new` are asked again each pass (another importer may have taken the work since)
#   select      one plan row per work not held by any check
#   import      at most MAX_PER_PASS works; a host that refuses twice is skipped until the next pass
#   reconcile   books vs sweep_log vs import.jsonl
#
# Stop:   touch /data/scratch/sl/ustc-import/STOP   (the pass logs "stopped" and exits 0; rm to resume)
# Lock:   flock on /tmp/sl-ustc-link-import.lock (a second pass exits at once)
# Page:   any failed step sends one ntfy page (scripts/lib/ntfy.sh) with the step and the log tail
# Test:   ustc-link-import-daily.sh --test-page   sends one page and does nothing else
# Log:    /data/scratch/sl/logs/ustc-link-import-daily.log (the crontab line appends there)
#
# Undo: every book is in $STATE/run/import.jsonl and in sweep_log (sweep ustc-scan-links-1779, action
# imported-catalogue-only); removal is a person's call, through deleteBookArchived().
set -uo pipefail

REPO=${USTC_IMPORT_REPO:-/data/scratch/sl/sourcelibrary}
STATE=${USTC_IMPORT_STATE:-/data/scratch/sl/ustc-import}
DIR=$STATE/run
MAP=$STATE/work-map.jsonl
MAX_PER_PASS=${MAX_PER_PASS:-500}
SWEEP=ustc-scan-links-1779
ENV=$REPO/.env.production.local
NTFY=$REPO/scripts/lib/ntfy.sh
STEPLOG=$(mktemp "${TMPDIR:-/tmp}/ustc-import-step.XXXXXX")
trap 'rm -f "$STEPLOG"' EXIT

page() {  # page <title> <body>
  bash "$NTFY" -s -m 20 -H "Title: $1" -H 'Priority: high' -H 'Tags: warning' -d "$2" >/dev/null
  echo "  ntfy: exit $?"
}

if [ "${1:-}" = "--test-page" ]; then
  page "USTC daily import: test page (#1868)" "Test of the ustc-link-import-daily page on $(hostname). Nothing is wrong; no import ran."
  exit 0
fi

echo "== $(date -u +%FT%TZ) ustc-link-import-daily"
if [ -e "$STATE/STOP" ]; then echo "stopped: $STATE/STOP exists ($(head -c 300 "$STATE/STOP"))"; exit 0; fi
[ -s "$MAP" ] || { [ -s "$MAP.gz" ] && gunzip -k "$MAP.gz"; }
if [ ! -s "$MAP" ]; then page "USTC daily import failed (#1868)" "No work map at $MAP on $(hostname)."; exit 1; fi

exec 9>/tmp/sl-ustc-link-import.lock
flock -n 9 || { echo "another pass holds the lock: exit"; exit 0; }
cd "$REPO" || exit 1

run() {  # run <step name> <command...>
  echo "-- $1"
  if ! "${@:2}" >"$STEPLOG" 2>&1; then
    cat "$STEPLOG"
    page "USTC daily import failed at $1 (#1868)" "$(hostname): step $1 exited non-zero. Log /data/scratch/sl/logs/ustc-link-import-daily.log. Stop: touch $STATE/STOP. Tail:
$(tail -n 15 "$STEPLOG")"
    exit 1
  fi
  tail -n 40 "$STEPLOG"
}

N="node --no-warnings --env-file=$ENV"
run sample     $N scripts/catalog-coverage/ustc-link-import.mjs sample --out="$DIR" --work-map="$MAP"
run sort       $N scripts/catalog-coverage/ustc-link-sort.mjs sort --sns-file="$DIR/sns.txt" --out="$DIR"
run check      $N scripts/catalog-coverage/ustc-link-sort.mjs check --out="$DIR" --only=importable --skip=e-rara
run candidates $N scripts/catalog-coverage/ustc-link-sort.mjs candidates --out="$DIR"
run holdings   npx tsx --env-file="$ENV" scripts/catalog-coverage/ustc-link-holdings.ts --out="$DIR" --recheck-new
run select     $N scripts/catalog-coverage/ustc-link-import.mjs select --out="$DIR" --sample="$DIR/sample.jsonl" --max=1000000
run import     $N scripts/catalog-coverage/ustc-link-import.mjs import --out="$DIR" --sweep="$SWEEP" --limit="$MAX_PER_PASS"
run reconcile  $N scripts/catalog-coverage/ustc-link-import.mjs reconcile --out="$DIR" --sweep="$SWEEP"
echo "== $(date -u +%FT%TZ) done"
