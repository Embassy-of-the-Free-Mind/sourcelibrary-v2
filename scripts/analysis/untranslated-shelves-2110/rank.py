#!/usr/bin/env python3
"""Rank the #2110 import queue and write it as CSV. A work enters when: free scan (queue-free.py), not held
(notheld.py), and the English check found nothing: judge `no` with no "known:" note, or no English candidate at all.
`unsure`, `partial`, `yes`, known-translation and out-of-frame works are left out. Works sharing a WorldCat work id are
merged (the record with the most editions kept). Order: core subject (alchemy, hermetism, cabala, rosicrucians, magic,
astrology), then WorldCat edition count (work.count) high to low, then earliest date. Holding-library counts are not
available with this key's scope (/bibs-holdings 403), so they are not used.
PRIOR ART: none for ranking; inputs from queue-free.py and the judge packets (build-packets.py, judge-prompt.md).
Usage: rank.py <JOB_SCRATCH> -> <JOB_SCRATCH>/import-queue.csv and queue-excluded.json"""
import csv, glob, json, sys
from collections import Counter
D = sys.argv[1]
CORE = ['alchemy', 'hermetism', 'cabala', 'rosicrucians', 'magic', 'astrology']
works = [json.loads(l) for l in open(f'{D}/queue-free.jsonl')]
ver = {}
for f in glob.glob(f'{D}/q/judge/packets/p*.json'):
    for v in json.load(open(f)):
        ver[v['key']] = v
auto = set(json.load(open(f'{D}/q/judge/auto-none.json')))
excl = Counter()
keep = []
for w in works:
    k = w['key']
    if k in auto:
        reason = 'no English-language record by this author (WorldCat) and none in Open Library'
    else:
        v = ver.get(k)
        if v is None:
            excl['not judged'] += 1
            continue
        if v.get('out_of_frame'):
            excl['out of frame'] += 1
            continue
        note = (v.get('note') or '')
        if v['english'] != 'no':
            excl[f"english {v['english']}"] += 1
            continue
        if 'known' in note.lower():
            excl['judge knows a translation'] += 1
            continue
        reason = 'English records by this author checked (WorldCat, Open Library); none is this work'
    keep.append(dict(w, reason=reason))
# merge on WorldCat work id
byw = {}
for w in keep:
    wid = w.get('work_id') or w['key']
    if wid not in byw or (w.get('work_count') or 0) > (byw[wid].get('work_count') or 0):
        byw[wid] = w
excl['merged same WorldCat work'] = len(keep) - len(byw)
rows = sorted(byw.values(), key=lambda w: (CORE.index(w['subjects'][0]), -(w.get('work_count') or 0), w['year']))
with open(f'{D}/import-queue.csv', 'w', newline='') as f:
    c = csv.writer(f)
    c.writerow(['rank', 'work', 'author', 'title', 'date', 'language', 'subject', 'host', 'host_url', 'editions_count', 'reason'])
    for i, w in enumerate(rows, 1):
        c.writerow([i, w.get('work_id') or '', w['creator'], w['title'][:300], w['date'], w['language'], ';'.join(w['subjects']),
                    w['host'], w['url'], w.get('work_count') or '', w['reason'] + f"; free scan at {w['host']}; not held (holdings check incl. hidden)"])
json.dump(dict(excl), open(f'{D}/queue-excluded.json', 'w'), indent=1)
print(len(works), 'free works ->', len(rows), 'in queue; excluded', dict(excl))
print(Counter(w['subjects'][0] for w in rows))
print(Counter(w['language'] for w in rows).most_common(10))
