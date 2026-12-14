# Run ON a backup-bucket box by scripts/audit/critical-activity-watch.mjs (over ssh from main, as stdin of
# `bash -s -- <queries json>`). Read only: list-objects-v2 under a prefix, or one small object read to stdout.
# Prints one JSON line per query: {"id", "out"} or {"id", "err"}. Never prints a key, a secret or an address.
# PRIOR ART: infrastructure/mongo-selfhost/alarms/watch-bucket-versions.sh measure() — the s3.env preamble is its,
# unchanged; it measures versions, this lists the newest products.
f=/etc/sl-mongo/s3.env; [ -r "$f" ] || f=/etc/sl-postgres/s3.env
set -a; . "$f"; set +a
export AWS_ACCESS_KEY_ID="${S3_KEY:-${AWS_ACCESS_KEY_ID:-}}" AWS_SECRET_ACCESS_KEY="${S3_KEY_SECRET:-${AWS_SECRET_ACCESS_KEY:-}}" AWS_DEFAULT_REGION="${S3_REGION:-nl-ams}"
case "$S3_ENDPOINT" in http*) E=$S3_ENDPOINT ;; *) E=https://$S3_ENDPOINT ;; esac
export E S3_BUCKET
python3 -I -c '
import json, os, subprocess, sys
E, B = os.environ["E"], os.environ["S3_BUCKET"]
for q in json.loads(sys.argv[1]):
    if q.get("key"):
        cmd = ["aws", "--endpoint-url", E, "s3", "cp", "--only-show-errors", "s3://%s/%s" % (B, q["key"]), "-"]
    else:
        cmd = ["aws", "--endpoint-url", E, "s3api", "list-objects-v2", "--bucket", B, "--prefix", q["prefix"], "--output", "json"]
        if q.get("delimiter"): cmd += ["--delimiter", q["delimiter"]]
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
        if r.returncode: print(json.dumps({"id": q["id"], "err": (r.stderr or "exit %d" % r.returncode).strip()[-300:]}))
        else: print(json.dumps({"id": q["id"], "out": r.stdout}))
    except Exception as e:
        print(json.dumps({"id": q["id"], "err": str(e)[:300]}))
' "$1"
