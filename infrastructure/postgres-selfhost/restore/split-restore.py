#!/usr/bin/env python3
"""Replay a plain-format pg_dump from stdin into the local Postgres, leaving out the rows of personal-data
tables, and stop before the post-data section (indexes, constraints, triggers, policies, grants), which it
writes to <out>/post.sql so it can be run and timed on its own (v3 #632).

PRIOR ART: infrastructure/mongo-selfhost/backup/archive-tee.py (streams an archive while recording it) —
mongo-specific; scripts/workers/lib/verify-dump-stream.mjs reads a pg plain dump but only counts rows.

  restic dump <snap> supabase.sql | zstd -1 | ssh <box> 'unzstd | python3 -I split-restore.py --out DIR'

Writes DIR/progress.jsonl (one line per table: rows, bytes, seconds, skipped), DIR/load-errors.log
(psql's stderr for the schema + data part), DIR/post.sql, DIR/done.json.
"""
import argparse, json, os, re, subprocess, sys, time

# Rows left out: accounts, sessions, people's names/emails/IPs, students, comments, feedback, raw analytics.
# The tables themselves are still created, so the restore of the schema is complete.
SKIP_SCHEMAS = {"auth", "storage", "realtime", "vault"}
SKIP_TABLES = {
    "public.albert_users", "public.albert_login_tokens", "public.albert_comments", "public.albert_suggestion_log",
    "public.sp_users", "public.sp_students", "public.sp_google_accounts", "public.sp_responses", "public.sp_grades",
    "public.sp_classes", "public.sp_assignments", "public.sp_pages",
    "public.blog_comments", "public.donation_intentions", "public.feedback",
    "public.analytics_events", "public.analytics_pageviews", "public.loading_metrics",
    "public.quiz_answers", "public.volunteer_ratings",
}
DATA_TYPES = {b"TABLE DATA", b"SEQUENCE SET", b"BLOB", b"BLOBS", b"LARGE OBJECT"}
HDR = re.compile(rb"^-- (?:Data for )?Name: .*?; Type: ([A-Z ]+); Schema: ")
COPY = re.compile(rb"^COPY ([^ (]+)")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--db", default="postgres")
    ap.add_argument("--all", action="store_true",
                    help="keep every table's rows: the production copy (stage 1). Without it, the personal-data "
                         "rows above are left out, as on a scratch box. Row contents are never logged either way.")
    a = ap.parse_args()
    skip_schemas, skip_tables = (set(), set()) if a.all else (SKIP_SCHEMAS, SKIP_TABLES)
    os.makedirs(a.out, exist_ok=True)
    err = open(os.path.join(a.out, "load-errors.log"), "wb")
    prog = open(os.path.join(a.out, "progress.jsonl"), "a")
    psql = subprocess.Popen(["sudo", "-u", "postgres", "psql", "-X", "-q", "-v", "ON_ERROR_STOP=0", "-d", a.db],
                            stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=err, bufsize=1 << 20)
    w = psql.stdin
    inp = sys.stdin.buffer
    header, in_header = [], True
    seen_data = False
    post = None
    t0 = time.time()
    tables = 0
    for line in inp:
        if in_header:
            if line.startswith(b"-- Name:"):
                in_header = False
            else:
                header.append(line)
        if post is not None:
            post.write(line)
            continue
        m = HDR.match(line)
        if m and seen_data and m.group(1) not in DATA_TYPES:
            w.close()
            post = open(os.path.join(a.out, "post.sql"), "wb")
            post.writelines(header)
            post.write(b"--\n")
            post.write(line)
            continue
        c = COPY.match(line) if line.startswith(b"COPY ") else None
        if c is None:
            w.write(line)
            continue
        seen_data = True
        name = c.group(1).decode().replace('"', "")
        skip = name.split(".")[0] in skip_schemas or name in skip_tables
        ts, rows, nbytes = time.time(), 0, 0
        if not skip:
            w.write(line)
        for row in inp:
            if row == b"\\.\n":
                break
            rows += 1
            nbytes += len(row)
            if not skip:
                w.write(row)
        if not skip:
            w.write(row)
        tables += 1
        prog.write(json.dumps({"table": name, "rows": rows, "bytes": nbytes, "s": round(time.time() - ts, 1),
                               "skipped": skip, "at": round(time.time() - t0)}) + "\n")
        prog.flush()
    if post is None:
        w.close()
    else:
        post.close()
    rc = psql.wait()
    json.dump({"psql_exit": rc, "tables": tables, "all": a.all, "seconds": round(time.time() - t0), "post": post is not None},
              open(os.path.join(a.out, "done.json"), "w"))


if __name__ == "__main__":
    main()
