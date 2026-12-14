#!/bin/bash
# Monthly copy of the backup of record, kept 13 months (v3 #942). Copies the newest nightly fallback dump
# (fallback/<name>.archive.gz), its count manifest and its search-index definitions to monthly/YYYY-MM/ in the
# same bucket, in a cold storage class, server side (nothing is downloaded), and checks each copy by size and
# ETag against its source. The fallback dumps themselves are kept 7 days (fallback-dump.sh); these are the only
# copies of the database as it was weeks or months ago. The bucket's lifecycle rule `monthly-13-months` expires
# monthly/ after 396 days (README, Backups). Timer: sl-monthly-copy.timer (the 1st, 23:00 UTC, after that night's
# 22:30 dump; it waits while the dump still runs).
# Each dump and its count manifest then get a COMPLIANCE retention of LOCK_DAYS from the minute that object was
# copied (v3 #2246): until that date no key, ours or the owner's, can delete the version or shorten the lock. 390
# days ends 6 days before the lifecycle rule acts, so a lock never keeps a copy longer. The bucket must have Object
# Lock on (no default retention: nothing else in it is locked); without it this script fails and pages.
#   [MONTH=YYYY-MM] [CLASS=GLACIER] monthly-copy.sh
# Never overwrites: a month that already holds a dump is checked and left as it is.
# Reading a copy back: GLACIER objects must be restored first (aws s3api restore-object, hours); README, Backups.
# PRIOR ART: fallback-dump.sh (makes the dump; newest 7 kept), ship-logs.sh (same bucket, its own prefix and
# retention); Atlas's monthly snapshots (#833, "Backups on Atlas") are what this replaces. Nothing else copies
# within the bucket.
HERE=$(cd "$(dirname "$0")" && pwd)
. "${SL_BACKUP_LIB:-$HERE/common.sh}"
CLASS=${CLASS:-GLACIER}
LOCK_DAYS=390                    # not an override: a COMPLIANCE date can never be shortened. Keep it under the rule's 396
WAIT_S=${WAIT_S:-10800}          # how long to wait for a dump still running
MAX_AGE_H=${MAX_AGE_H:-26}       # an older newest dump means last night's failed: copying it would mislabel the month
t0=$(date +%s)
OUT=$STATE/last-monthly.json
stamp() { # stamp <ok> <note>
  python3 -c 'import json,sys;a=sys.argv;print(json.dumps({"at":a[1],"ok":a[2]=="true","note":a[3],"month":a[4],"backup":a[5],"size":int(a[6] or 0),"etag":a[7],"class":a[8],"secs":int(a[9])}))' \
    "$(date -u +%FT%TZ)" "$1" "$2" "${month:-}" "${name:-}" "${size:-0}" "${etag:-}" "$CLASS" "$(( $(date +%s) - t0 ))" > "$OUT.new" && mv "$OUT.new" "$OUT"; }
fail() { log "FAILED: $*"; stamp false "$*"; page 4 "monthly backup copy failed" "$*"; exit 1; }
head3() { $S3API head-object --bucket "$S3_BUCKET" --key "$1" --query '[ContentLength,ETag,StorageClass]' --output text 2>/dev/null | tr -d '"'; }

# 1. tonight's dump first. A Type=oneshot unit reads "activating", not "active", for its whole run, so
# `systemctl is-active -q` is false while the dump runs: on 2026-12-01 that skipped this wait and the copy took
# the day-old dump, which belonged to a month already held (v3 #346). Ask for the state by name.
running() { case "$(systemctl show -p ActiveState --value "$1" 2>/dev/null)" in active|activating|reloading) return 0;; esac; return 1; }
waited=0
while running sl-backup-fallback.service; do
  [ "$waited" -ge "$WAIT_S" ] && fail "the fallback dump was still running after $(( WAIT_S / 60 )) min"
  sleep 60; waited=$(( waited + 60 )); done

# 2. the newest dump that has its manifest (fallback-dump.sh writes the manifest after the archive)
listing=$($S3 ls "s3://$S3_BUCKET/fallback/") || fail "could not list fallback/"
name=""
for a in $(echo "$listing" | awk '{print $4}' | grep -E '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{6}Z\.archive\.gz$' | sort -r); do
  n=${a%.archive.gz}
  [ -n "$(head3 "manifests/fallback-$n.json")" ] && { name=$n; break; }
done
[ -n "$name" ] || fail "no fallback dump with a manifest in the bucket"
dumped=$(date -u -d "${name:0:10} ${name:11:2}:${name:13:2}:${name:15:2}" +%s) || fail "cannot read the time in $name"
[ $(( t0 - dumped )) -le $(( MAX_AGE_H * 3600 )) ] || fail "newest fallback dump $name is $(( (t0 - dumped) / 3600 )) h old ($MAX_AGE_H h allowed): last night's dump failed?"
# a timer run copies a dump of the month it runs in (the 1st's own dump); anything older is a missed dump, and
# filing it under the previous month would copy nothing and record "ok" (the 2026-12-01 run). Say so now, on
# the 1st, instead of leaving it to monthly-copy-missing on the 3rd. MONTH= overrides, for a hand-picked copy.
[ -n "${MONTH:-}" ] || [ "${name:0:7}" = "$(date -u -d "@$t0" +%Y-%m)" ] || \
  fail "newest finished dump $name is not from $(date -u -d "@$t0" +%Y-%m): this month's dump has not finished (or failed)"
month=${MONTH:-${name:0:7}}
dst=monthly/$month
log "newest dump $name -> $dst/ ($CLASS)"

# 3. never overwrite: a month that holds a dump already is only checked
have=$($S3 ls "s3://$S3_BUCKET/$dst/" | awk '{print $4}' | grep '\.archive\.gz$' | head -1)
if [ -n "$have" ] && [ "$have" != "$name.archive.gz" ]; then
  name=${have%.archive.gz}; log "$dst already holds $have; checking it, copying nothing"; fi

# 4. copy (server side; aws s3 cp makes a multipart copy with the same 128 MB parts the dump was uploaded in, so the
# ETag, an MD5 over the parts, must come out equal to the source's) and check each object
copied=0
for pair in "fallback/$name.archive.gz:$dst/$name.archive.gz" "manifests/fallback-$name.json:$dst/fallback-$name.json" \
            "manifests/search-defs-$name.json:$dst/search-defs-$name.json"; do
  src=${pair%%:*}; tgt=${pair#*:}
  read -r ssize setag _ <<< "$(head3 "$src")"
  read -r tsize tetag tclass <<< "$(head3 "$tgt")"
  if [ -z "$ssize" ] && [ -n "$tsize" ]; then
    # a rerun after the source was pruned (fallback dumps are kept 7 days): the copy was checked when it was made
    [ "$tclass" = "$CLASS" ] || fail "$tgt is in storage class ${tclass:-?}, not $CLASS"
    case "$tgt" in *.archive.gz) size=$tsize; etag=$tetag ;; esac
    log "ok $tgt: $tsize bytes, $tclass (its source is gone; checked against it when copied)"; continue; fi
  if [ -z "$ssize" ]; then
    case "$src" in manifests/search-defs-*) log "no $src beside the dump (fallback-dump.sh paged for it then); skipped"; continue ;; esac
    fail "source $src is missing"; fi
  if [ -z "$tsize" ]; then
    $S3 cp --only-show-errors --storage-class "$CLASS" "s3://$S3_BUCKET/$src" "s3://$S3_BUCKET/$tgt" || fail "copy of $src failed"
    copied=$(( copied + 1 ))
    read -r tsize tetag tclass <<< "$(head3 "$tgt")"
  fi
  [ "$tsize" = "$ssize" ] || fail "$tgt is $tsize bytes, its source $src $ssize"
  [ "$tetag" = "$setag" ] || fail "$tgt ETag $tetag differs from its source's $setag"
  [ "$tclass" = "$CLASS" ] || fail "$tgt is in storage class ${tclass:-?}, not $CLASS"
  case "$tgt" in *.archive.gz) size=$tsize; etag=$tetag ;; esac
  log "ok $tgt: $tsize bytes, ETag $tetag, $tclass"
done

# 5. lock the dump and its count manifest (v3 #2246). The date counts from the object's own LastModified, so a rerun
# computes the same one. An existing lock is only checked, never extended. Read back, or fail.
retention() { $S3API get-object-retention --bucket "$S3_BUCKET" --key "$1" --version-id "$2" --query 'Retention.[Mode,RetainUntilDate]' --output text 2>/dev/null; }
locked_until() { # locked_until <retention line>: the epoch of a COMPLIANCE lock, else nothing
  local mode at; read -r mode at <<< "$1"; [ "$mode" = COMPLIANCE ] && date -u -d "$at" +%s 2>/dev/null; }
for tgt in "$dst/$name.archive.gz" "$dst/fallback-$name.json"; do
  read -r made ver <<< "$($S3API head-object --bucket "$S3_BUCKET" --key "$tgt" --query '[LastModified,VersionId]' --output text 2>/dev/null)"
  case "${ver:-None}" in None|null) fail "$tgt has no version id: is versioning on?" ;; esac
  made_s=$(date -u -d "$made" +%s 2>/dev/null) && [ -n "$made" ] || fail "cannot read when $tgt was copied"
  want=$(( made_s + LOCK_DAYS * 86400 )); until=$(date -u -d "@$want" +%FT%TZ)
  if [ -z "$(locked_until "$(retention "$tgt" "$ver")")" ]; then
    $S3API put-object-retention --bucket "$S3_BUCKET" --key "$tgt" --version-id "$ver" \
      --retention "Mode=COMPLIANCE,RetainUntilDate=$until" || fail "$tgt is copied but could NOT be locked until $until"
  fi
  got=$(locked_until "$(retention "$tgt" "$ver")")
  [ "$got" = "$want" ] || fail "$tgt is copied but its lock reads '${got:+$(date -u -d "@$got" +%FT%TZ)}', not COMPLIANCE until $until"
  log "locked $tgt until $until"
done

# 6. the record: here for the alarm (check.sh, monthly-copy-missing) and in the bucket, readable without a restore
stamp true "$dst holds $name ($copied copied now)"
$S3 cp --only-show-errors --storage-class ONEZONE_IA "$OUT" "s3://$S3_BUCKET/$dst/copy.json" || page 3 "monthly backup copy" "could not write $dst/copy.json (the copy itself is checked)"
log "monthly $month: $name, $size bytes, $copied copied, $(( $(date +%s) - t0 )) s"
