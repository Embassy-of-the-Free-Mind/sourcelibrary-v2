#!/usr/bin/env python3
"""Queue pass 2 (#2110): drop the works the held/scope reader (held-prompt.md over held-packets.mjs output) found
held, out of scope, or translated from English; keep the rank.py order and renumber. Writes import-queue-v2.csv.
PRIOR ART: rank.py (pass 1, whose output this filters).
Usage: queue-v2.py <JOB_SCRATCH>"""
import csv, glob, json, sys
from collections import Counter
D = sys.argv[1]
ver = {}
for f in sorted(glob.glob(f'{D}/v2/held/h*.json')):
    for v in json.load(open(f)):
        ver[str(v['rank']).lstrip('R')] = v
rows = list(csv.DictReader(open(f'{D}/import-queue.csv')))
why, keep = Counter(), []
for r in rows:
    v = ver.get(r['rank'])
    if v is None:
        why['not judged'] += 1
        continue
    if v['held']:
        why['held'] += 1
    elif not v['in_scope']:
        why['out of scope'] += 1
    elif v.get('english_from'):
        why['translated from English'] += 1
    else:
        keep.append(r)
with open(f'{D}/import-queue-v2.csv', 'w', newline='') as f:
    w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
    w.writeheader()
    for i, r in enumerate(keep, 1):
        w.writerow(dict(r, rank=i))
print(len(rows), '->', len(keep), dict(why))
print(Counter(r['subject'].split(';')[0] for r in keep))
print(Counter(r['language'] for r in keep).most_common(8))
print(Counter(r['host'] for r in keep).most_common(12))
