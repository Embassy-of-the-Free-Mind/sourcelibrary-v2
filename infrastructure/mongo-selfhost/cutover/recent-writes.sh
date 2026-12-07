#!/bin/bash
# Which collections took writes in the last N seconds, read from a follower journal on sl-db-1 (#346 stage 2).
# PRIOR ART: alarms/check.sh (last_event_t only: says THAT writes arrive, not which); scripts/workers/mirror-changelog.mjs
#   (its own change stream on Atlas; one more stream is what this avoids). The journal already holds every event.
#
#   recent-writes.sh [seconds=120] [journal dir=/var/lib/sl-follower/journal]
# Forward journal = writes on Atlas; /var/lib/sl-reverse/journal = writes on our set. During the writer pause the
# Atlas side should show only what the web app writes (analytics_*, sessions, feedback...); `pages`, `books`,
# `page_revisions` or a pipeline collection still moving means a writer is still pointed at Atlas.
set -euo pipefail
N=${1:-120}; J=${2:-/var/lib/sl-follower/journal}
since=$(( $(date +%s) - N ))
ls -1 "$J"/journal-*.ndjson | sort | tail -2 | xargs cat | node -e '
const since = Number(process.argv[1]); const c = {}; let n = 0, last = 0;
require("readline").createInterface({ input: process.stdin }).on("line", (l) => {
  let j; try { j = JSON.parse(l); } catch { return; }
  const t = j.ts?.[0] ?? 0; if (t < since) return;
  n++; last = Math.max(last, t); c[j.c || "?"] = (c[j.c || "?"] || 0) + 1;
}).on("close", () => {
  console.log(`${n} events in the last ${Math.round(Date.now() / 1000 - since)} s` + (n ? `, newest ${Math.round(Date.now() / 1000 - last)} s ago` : ""));
  for (const [k, v] of Object.entries(c).sort((a, b) => b[1] - a[1])) console.log(`  ${String(v).padStart(7)}  ${k}`);
});' "$since"
