#!/usr/bin/env bash
# Probe the master read path on images.sourcelibrary.org and print every answer in the format of
# tests/fixtures/archived-fallback/r2-domain-2026-12-03.txt (#1664), so a run AFTER a deploy can be diffed
# against the record of R2's own domain BEFORE it. Read-only: GET, HEAD, OPTIONS, and three writes R2's domain
# refuses (PUT/POST/DELETE, 401). Sends nothing secret. Each probe name is a row of the Worker's test table.
#
#   bash workers/archived-fallback/probe.sh > /tmp/after.txt
#   diff <(bash workers/archived-fallback/probe.sh --normalise < tests/fixtures/archived-fallback/r2-domain-2026-12-03.txt) \
#        <(bash workers/archived-fallback/probe.sh --normalise < /tmp/after.txt)
#
# --normalise drops what differs between two runs of the same unchanged origin: the Worker's own x-sl-* labels,
# cf-cache-status (HIT/MISS depends on which data centre and how recently), the multipart boundary, the section
# headers, the random name of the absent key, and the order of headers within an answer. Anything left in the diff is a change a reader or lane sees.
set -euo pipefail

if [[ "${1:-}" == "--normalise" ]]; then
  grep -v -i -E '^(x-sl-[a-z-]+|cf-cache-status|date|cf-ray|server|alt-svc|nel|report-to|age|speculation-rules|cf-bgj|cf-polished):' \
    | grep -v -E '^(# |## |[0-9]{4}-[0-9]{2}-[0-9]{2}T)' \
    | sed -E 's/boundary=[0-9a-f]+/boundary=X/; s/absent-[0-9]+/absent-N/' \
    | tr -d '\r' \
    | awk '/^### |^HTTP\/|^$/ { close("sort"); print; next } { print | "sort" } END { close("sort") }'
  exit 0
fi

BASE="${BASE:-https://images.sourcelibrary.org}"
M_PATH=/archived/69dc272039623978967d8df4/4.jpg   # 148,455 bytes, md5 65d3479f909e7149d6cbcb25bf05a292 (in R2)
M="$BASE$M_PATH"
ETAG='"65d3479f909e7149d6cbcb25bf05a292"'
UA='sl-probe/1.0 (archived-fallback #1664)'

p() {
  local name="$1"; shift
  echo "### $name"
  curl -s --path-as-is -A "$UA" -D - -o /dev/null "$@" | tr -d '\r' \
    | grep -v -i -E '^(date|cf-ray|server|alt-svc|nel|report-to|age|speculation-rules|cf-bgj|cf-polished):' || true
}

date -u +%FT%TZ
echo '### body'
curl -s --path-as-is -A "$UA" "$M" -o "${TMPDIR:-/tmp}/probe-master.$$"
md5sum "${TMPDIR:-/tmp}/probe-master.$$" 2>/dev/null | cut -d' ' -f1 || md5 -q "${TMPDIR:-/tmp}/probe-master.$$"
echo "  $(wc -c < "${TMPDIR:-/tmp}/probe-master.$$" | tr -d ' ')"
rm -f "${TMPDIR:-/tmp}/probe-master.$$"
p 'GET' "$M"
p 'HEAD' -I "$M"
p 'range 0-99' -H 'Range: bytes=0-99' "$M"
p 'range -500' -H 'Range: bytes=-500' "$M"
p 'range 100000-' -H 'Range: bytes=100000-' "$M"
p 'range 0-' -H 'Range: bytes=0-' "$M"
p 'range 0-99999999' -H 'Range: bytes=0-99999999' "$M"
p 'range -999999' -H 'Range: bytes=-999999' "$M"
p 'range 200000- (past end)' -H 'Range: bytes=200000-' "$M"
p 'range multi' -H 'Range: bytes=0-1,5-6' "$M"
p 'if-none-match GET' -H "If-None-Match: $ETAG" "$M"
p 'if-none-match HEAD' -I -H "If-None-Match: $ETAG" "$M"
p 'if-modified-since 2100' -H 'If-Modified-Since: Fri, 01 Jan 2100 00:00:00 GMT' "$M"
p 'if-match nope' -H 'If-Match: "nope"' "$M"
p 'query ?x=1' "$M?x=1"
p 'origin' -H 'Origin: https://sourcelibrary.org' "$M"
p 'options preflight' -X OPTIONS -H 'Origin: https://sourcelibrary.org' -H 'Access-Control-Request-Method: GET' -H 'Access-Control-Request-Headers: range' "$M"
p 'absent key' "$BASE/archived/_e2-control/absent-$(date +%s).jpg"
p 'PUT' -X PUT --data x "$M"
p 'cache 1st' -I "$M"
p 'cache 2nd' -I "$M"
p 'encoded slash' "$BASE/archived%2F69dc272039623978967d8df4%2F4.jpg"
p 'pages display key (not routed)' "$BASE/pages/69dc272039623978967d8df4/0004.jpg"
echo
echo '## section 2'
date -u +%FT%TZ
p 'encoded a (%61rchived)' "$BASE/%61rchived/69dc272039623978967d8df4/4.jpg"
p 'encoded dot segment (%2E, curl --path-as-is)' "$BASE/archived/69dc272039623978967d8df4/%2E/4.jpg"
p 'double slash' "$BASE/$M_PATH"
p 'options no origin' -X OPTIONS "$M"
p 'origin not allowed' -H 'Origin: https://evil.example' "$M"
p 'range malformed' -H 'Range: bytes=abc' "$M"
p 'range at end (148455-)' -H 'Range: bytes=148455-' "$M"
p 'POST' -X POST --data x "$M"
p 'DELETE' -X DELETE "$M"
p 'e2-only control (absent from R2)' "$BASE/archived/_e2-control/ctl-1637.jpg"
