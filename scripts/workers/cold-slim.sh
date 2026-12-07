#!/usr/bin/env bash
# PRIOR ART: disk-steward.sh archive_one (writes an archive once and never revisits it); drop-image-copies.py stream
#   (the filter this drives). Nothing rewrote an archive that already exists.
#
# Rewrites this box's cold archives without their copies of library page images (#1586; Derek 2026-12-03: "yes",
# to slimming the 797 GB of R2 cold/, 95-99% of it page-image copies). One archive at a time:
#   1. old store → zstd -d → drop-image-copies.py stream → zstd → the Hetzner store, as <key minus .tar.zst>-slim.tar.zst
#      (Derek 2026-12-02, #367: keep it all on Hetzner);
#   2. read the new object back in full: its sha256 and bytes must match the upload, and its entry count must equal
#      what the filter wrote;
#   3. write cold/SLIMMED/<old key minus cold/>.json in the Hetzner store (old and new store, key, sha256, bytes, what
#      was dropped). disk-steward.sh restore reads it when a pointer's old key is gone;
#   4. rewrite every pointer on this box that names the old key (the old values stay as slimmed_from_* lines).
# An archive with nothing to drop is left as it is. The old object is removed only by a later --delete-old run, and
# only when its record and the new object are both there.
#   cold-slim.sh [--apply] [--delete-old] [--store r2|hetzner] [--limit N] [--key cold/<box>/…]
# Without --apply it lists what it would do. Log: /var/log/sourcelibrary/cold-slim.log (when run from the line below).
#   nohup scripts/workers/cold-slim.sh --apply >> /var/log/sourcelibrary/cold-slim.log 2>&1 &
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
SL=${DISK_STEWARD_SL:-/root/sourcelibrary}
ENVF=${DISK_STEWARD_ENV:-$SL/.env.production.local}
APPLY=""; DELETE_OLD=""; STORES="r2 hetzner"; LIMIT=0; ONLY=""
while [ $# -gt 0 ]; do
  case "$1" in
    --apply) APPLY=1 ;; --delete-old) DELETE_OLD=1 ;;
    --store) STORES=$2; shift ;; --limit) LIMIT=$2; shift ;; --key) ONLY=$2; shift ;;
    *) echo "unknown argument $1"; exit 2 ;;
  esac; shift
done
case "$(hostname)" in clawdbot) BOX=main ;; earthai-live) BOX=cloudlayer ;; earthai-l7a) BOX=l7a ;; gex45-1) BOX=gex45 ;; *) BOX=$(hostname -s) ;; esac
cold() { local store=$1; shift; env COLD_STORE="$store" node --env-file="$ENVF" "$here/cold-r2.mjs" "$@"; }
now() { date -u +%FT%TZ; }
HBUCKET=$(cold hetzner where | python3 -c 'import json,sys; print(json.load(sys.stdin)["bucket"])') || { echo "no Hetzner store"; exit 2; }

# Every pointer on this box, by the key it names: "<store>:<key>\t<pointer file>".
PTRS=$(mktemp)
for m in $(df --output=target -x tmpfs -x devtmpfs -x overlay -x squashfs | tail -n +2 | grep -v '^/boot\|^/sys'); do
  find "$m" -xdev -name '*.IN-R2.txt' 2>/dev/null
done | sort -u | while IFS= read -r p; do
  k=$(sed -n 's/^key=//p' "$p" | head -1); s=$(sed -n 's/^store=//p' "$p" | head -1)
  [ -n "$k" ] && printf '%s:%s\t%s\n' "${s:-r2}" "$k" "$p"
done > "$PTRS"
echo "$(now) cold-slim box=$BOX $([ -n "$APPLY" ] && echo --apply || echo --dry-run)${DELETE_OLD:+ --delete-old} stores=[$STORES] pointers=$(wc -l < "$PTRS")"

done_n=0; saved=0
for STORE in $STORES; do
  LIST=$(mktemp)
  if [ -n "$ONLY" ]; then cold "$STORE" head "$ONLY" >/dev/null 2>&1 && printf '%s\t%s\n' "$ONLY" "$(cold "$STORE" head "$ONLY" | python3 -c 'import json,sys; print(json.load(sys.stdin)["bytes"])')" > "$LIST"
  else cold "$STORE" list "cold/$BOX/" > "$LIST" || { echo "  cannot list $STORE cold/$BOX/"; continue; }; fi
  while IFS=$'\t' read -r -u 3 KEY BYTES; do
    case "$KEY" in *-slim.tar.zst) continue ;; *.tar.zst) ;; *) continue ;; esac
    NK="${KEY%.tar.zst}-slim.tar.zst"; REC="cold/SLIMMED/${KEY#cold/}.json"
    if cold hetzner head "$REC" >/dev/null 2>&1; then
      if [ -n "$DELETE_OLD" ] && [ -n "$APPLY" ]; then
        if cold hetzner head "$NK" >/dev/null 2>&1; then cold "$STORE" rm "$KEY" && echo "  removed the original $STORE:$KEY ($((BYTES / 1000000)) MB); slim copy hetzner:$NK"
        else echo "  KEPT $STORE:$KEY: its record exists but hetzner:$NK does not"; fi
      fi
      continue
    fi
    [ -n "$DELETE_OLD" ] && continue
    if [ -z "$APPLY" ]; then echo "  would slim $STORE:$KEY ($((BYTES / 1000000)) MB)"; continue; fi
    [ "$LIMIT" -gt 0 ] && [ "$done_n" -ge "$LIMIT" ] && break
    sum=$(mktemp); put=$(mktemp); back=$(mktemp); err=$(mktemp)
    cold "$STORE" get "$KEY" 2>>"$err" | zstd -d -q | nice python3 "$here/drop-image-copies.py" stream --summary "$sum" 2>>"$err" \
      | zstd -T4 -3 -q | cold hetzner put "$NK" > "$put" 2>>"$err"
    st=("${PIPESTATUS[@]}")
    fail() { echo "  FAILED $STORE:$KEY: $1 $(grep -v '^ *at ' "$err" | head -c 300); nothing changed"; cold hetzner rm "$NK" 2>/dev/null; rm -f "$sum" "$put" "$back" "$err"; }
    if [ "${st[*]}" != "0 0 0 0 0" ]; then fail "pipeline ${st[*]}"; continue; fi
    read -r DROPPED OUT_N <<< "$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(d["dropped"]+d["transcript_images"], d["members_out"])' "$sum")"
    if [ "$DROPPED" = 0 ]; then echo "  nothing to drop in $STORE:$KEY; left as it is"; cold hetzner rm "$NK" 2>/dev/null; rm -f "$sum" "$put" "$back" "$err"; continue; fi
    n=$(cold hetzner get "$NK" --sum-to "$back" 2>>"$err" | zstd -d -q | tar -tf - | wc -l)
    read -r PSHA PBYTES <<< "$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(d["sha256"], d["bytes"])' "$put")"
    read -r GSHA GBYTES <<< "$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(d["sha256"], d["bytes"])' "$back" 2>/dev/null)"
    if [ "$PSHA" != "$GSHA" ] || [ "$PBYTES" != "$GBYTES" ]; then fail "read-back ${GSHA:-?}/${GBYTES:-?} != $PSHA/$PBYTES"; continue; fi
    if [ "$n" != "$OUT_N" ]; then fail "the new archive lists $n entries, the filter wrote $OUT_N"; continue; fi
    rec=$(python3 -c 'import json,sys
d=json.load(open(sys.argv[1]))
d.update(old_store=sys.argv[2], old_key=sys.argv[3], old_bytes=int(sys.argv[4]), new_store="hetzner", new_bucket=sys.argv[5], new_key=sys.argv[6], sha256=sys.argv[7], bytes=int(sys.argv[8]), at=sys.argv[9], issue="#1586")
print(json.dumps(d))' "$sum" "$STORE" "$KEY" "$BYTES" "$HBUCKET" "$NK" "$PSHA" "$PBYTES" "$(now)")
    if ! cold hetzner put-json "$REC" "$rec" 2>>"$err"; then fail "could not write the record $REC"; continue; fi
    np=0
    while IFS=$'\t' read -r _ ptr; do
      [ -f "$ptr" ] || continue
      python3 - "$ptr" "$NK" "$HBUCKET" "$PSHA" "$PBYTES" "$OUT_N" "$STORE" "$KEY" "$(now)" <<'PY'
import sys
p, nk, bucket, sha, nbytes, entries, ostore, okey, at = sys.argv[1:]
lines = open(p).read().split('\n')
old = {l.split('=', 1)[0]: l.split('=', 1)[1] for l in lines if '=' in l and not l.startswith('#')}
new = {'key': nk, 'store': 'hetzner', 'bucket': bucket, 'sha256': sha, 'bytes': nbytes, 'entries': entries}
out = []
for l in lines:
    k = l.split('=', 1)[0] if '=' in l and not l.startswith('#') else None
    out.append(f'{k}={new.pop(k)}' if k in new else l)
while out and out[-1] == '': out.pop()
out += [f'{k}={v}' for k, v in new.items()]
out += [f'slimmed_at={at}', f'slimmed_from_store={ostore}', f'slimmed_from_key={okey}',
        f'slimmed_from_sha256={old.get("sha256", "")}', '# slimmed: copies of library page images removed (#1586); listed in IMAGE-COPIES-DROPPED.tsv']
open(p + '.tmp', 'w').write('\n'.join(out) + '\n')
import os; os.replace(p + '.tmp', p)
PY
      np=$((np + 1))
    done < <(grep -F "$STORE:$KEY"$'\t' "$PTRS")
    done_n=$((done_n + 1)); saved=$((saved + BYTES - PBYTES))
    echo "  slimmed $STORE:$KEY $((BYTES / 1000000)) MB -> hetzner:$NK $((PBYTES / 1000000)) MB; $DROPPED copies dropped; $np pointer(s) rewritten"
    rm -f "$sum" "$put" "$back" "$err"
  done 3< "$LIST"
  rm -f "$LIST"
done
rm -f "$PTRS"
echo "$(now) cold-slim done: $done_n archive(s) slimmed, $((saved / 1000000000)) GB smaller"
