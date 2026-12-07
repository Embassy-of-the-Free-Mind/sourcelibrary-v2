#!/usr/bin/env python3
"""Split a schema-only post-data dump (pg_dump --section=post-data) for a logical-replication copy (v3 #969).

PRIOR ART: restore/split-restore.py splits a whole plain dump at the start of post-data, but keeps post-data in
one piece; a subscriber needs the primary keys and unique constraints BEFORE the copy (replica identity, and the
apply worker finds rows by them) and everything else AFTER it (every other index slows the copy; foreign keys
would reject a table copied before the one it points at).

  python3 -I split-post.py post-all.sql OUTDIR
Writes, each with the dump's SET header:
  keys.sql     CONSTRAINT entries that are PRIMARY KEY or UNIQUE                         (run before the copy)
  held.sql     everything else: indexes, foreign keys, triggers, policies, rules, ...   (run after every table is r)
  hnsw.sql     CREATE INDEX ... USING hnsw, rewritten CREATE INDEX CONCURRENTLY          (after held.sql)
  skipped.sql  PUBLICATION / PUBLICATION TABLE / EVENT TRIGGER: no publication on our side (#943, third DECISION
               open), and Supabase's event triggers belong to supabase_admin
Prints one JSON line of counts.
"""
import json, os, re, sys

src, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)
HDR = re.compile(r"^-- (?:Data for )?Name: (.*?); Type: ([A-Z ]+); Schema: ")
header, entries, cur = [], [], None
for line in open(src, encoding="utf-8"):
    m = HDR.match(line)
    if m:
        # the "--" line just before the header belongs to the new entry
        if cur is not None and cur["lines"] and cur["lines"][-1].strip() == "--":
            cur["lines"].pop()
        elif cur is None and header and header[-1].strip() == "--":
            header.pop()
        cur = {"name": m.group(1), "type": m.group(2).strip(), "lines": ["--\n", line]}
        entries.append(cur)
    elif cur is None:
        header.append(line)
    else:
        cur["lines"].append(line)

files = {k: open(os.path.join(out, k + ".sql"), "w", encoding="utf-8") for k in ("keys", "held", "hnsw", "skipped")}
for f in files.values():
    f.writelines(header)
counts = {k: 0 for k in files}
for e in entries:
    body = "".join(e["lines"])
    t = e["type"]
    if t in ("PUBLICATION", "PUBLICATION TABLE", "PUBLICATION TABLES IN SCHEMA", "EVENT TRIGGER"):
        k = "skipped"
    elif t == "CONSTRAINT" and re.search(r"\b(PRIMARY KEY|UNIQUE)\b", body):
        k = "keys"
    elif t == "INDEX" and re.search(r"\bUSING hnsw\b", body):
        k = "hnsw"
        body = re.sub(r"\bCREATE INDEX\b", "CREATE INDEX CONCURRENTLY", body, count=1)
    else:
        k = "held"
    files[k].write(body)
    counts[k] += 1
for f in files.values():
    f.close()
counts["entries"] = len(entries)
print(json.dumps(counts))
