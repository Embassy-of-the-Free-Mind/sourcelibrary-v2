#!/usr/bin/env python3
"""Queue works we do not hold (#2110). Reads queue-works.jsonl + queue-holdings.jsonl (holdings.ts) and writes
queue-notheld.jsonl. Held = any verdict other than `new`, except `related_title`, which counts as held only when a
candidate's author shares the work's author surname (a title match alone across authors is usually another book).
PRIOR ART: src/lib/holdings-check.ts gives the verdicts; this only applies the author rule to `related_title`.
Usage: notheld.py <JOB_SCRATCH>"""
import json, re, sys, unicodedata
D = sys.argv[1]
fold = lambda s: re.sub(r'[^a-z ]', ' ', unicodedata.normalize('NFKD', str(s or '')).encode('ascii', 'ignore').decode().lower())
works = {json.loads(l)['key']: json.loads(l) for l in open(f'{D}/queue-works.jsonl')}
hold = {json.loads(l)['key']: json.loads(l) for l in open(f'{D}/queue-holdings.jsonl')}
keep, held = [], 0
for k, h in hold.items():
    w = works[k]
    v = h['verdict']
    if v == 'related_title':
        toks = [t for t in fold(w['creator']).split() if len(t) > 3]
        v = 'held' if any(t in fold(c.get('author')) for c in h['candidates'] for t in toks) else 'new'
    if v in ('new',):
        keep.append(w)
    elif v == 'error':
        continue
    else:
        held += 1
with open(f'{D}/queue-notheld.jsonl', 'w') as f:
    for w in keep:
        f.write(json.dumps(w, ensure_ascii=False) + '\n')
print(f'checked {len(hold)} held {held} not held {len(keep)} errors {sum(h["verdict"] == "error" for h in hold.values())}')
