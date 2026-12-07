# PRIOR ART: none — census.py's own shards; nothing else writes this shape (#1771).
"""Merge census.py shard outputs: per page, the best three (text, window) entries across shards by cov.
  python3 merge_census.py out.jsonl.gz shard0.jsonl.gz shard1.jsonl.gz ..."""
import gzip, json, sys
out, ins = sys.argv[1], sys.argv[2:]
fs = [gzip.open(f, "rt") for f in ins]
with gzip.open(out, "wt") as o:
    for rows in zip(*fs):
        rs = [json.loads(r) for r in rows]
        assert len({(r["id"], r["decoy"]) for r in rs}) == 1
        r = rs[0]
        r["best"] = sorted((b for x in rs for b in x["best"]), key=lambda b: -b["cov"])[:3]
        o.write(json.dumps(r, ensure_ascii=False) + "\n")
