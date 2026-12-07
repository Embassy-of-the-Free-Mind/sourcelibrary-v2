#!/usr/bin/env python3
"""v3#1548: the judged set. Drops the drawn books the live lane's image-set gate (v3#466) refuses (their stored images
sit one leaf off their rows; the lane does not read them), fills each cell back to its n from the top-up draw in its
seeded order, and copies both arms' reads and call logs of the kept pages into OUT. Stdlib only.
  python3 scripts/eval/haiku-cell-1548/assemble.py RUN TOPUP OUT
PRIOR ART: none — haiku-uses-1397/ocr-cells.mjs packet reads one draw dir; no earlier run topped a draw up after a gate.
"""
import json, os, shutil, sys
RUN, TOP, OUT = sys.argv[1:4]
N = {'latin-lite/print': 32, 'latin-flash3/print': 28, 'english-lite/print': 60}
GATED = ('shifted', 'mixed', 'stopped')
def load(d):
    m = [json.loads(l) for l in open(f'{d}/manifest.jsonl') if l.strip()]
    s = json.load(open(f'{d}/reads-hydrogen/image-set.json'))
    return m, s
def has(d, arm, pid):
    f = f'{d}/reads-{arm}/{pid}.txt'
    return os.path.exists(f) and open(f).read().strip() != ''
os.makedirs(f'{OUT}/reads-hydrogen', exist_ok=True); os.makedirs(f'{OUT}/reads-haiku', exist_ok=True)
kept, dropped = [], []
for d, tag in ((RUN, 'draw'), (TOP, 'topup')):
    m, s = load(d)
    for x in m:
        v = (s.get(x['book_id']) or {}).get('verdict')
        have = sum(1 for y in kept if y['cell'] == x['cell'])
        if v in GATED: dropped.append({**{k: x[k] for k in ('cell', 'page_id', 'book_id')}, 'from': tag, 'why': f'image-set {v}'}); continue
        if have >= N[x['cell']]: continue
        x = {**x, 'from': tag, 'image_set': v,
             'read_hydrogen': has(d, 'hydrogen', x['page_id']), 'read_haiku': has(d, 'haiku', x['page_id'])}
        kept.append(x)
        for arm in ('hydrogen', 'haiku'):
            for ext in ('.txt', '.meta.json'):
                f = f'{d}/reads-{arm}/{x["page_id"]}{ext}'
                if os.path.exists(f): shutil.copy(f, f'{OUT}/reads-{arm}/')
# call logs: every call of both runs (the hydrogen calls carry the block's other 3 pages, priced per page)
for arm in ('hydrogen', 'haiku'):
    with open(f'{OUT}/calls-{arm}.jsonl', 'w') as o:
        for d, tag in ((RUN, 'draw'), (TOP, 'topup')):
            for l in open(f'{d}/reads-{arm}/calls.jsonl'):
                if l.strip(): o.write(json.dumps({**json.loads(l), 'run': tag}) + '\n')
with open(f'{OUT}/manifest.jsonl', 'w') as o:
    for x in kept: o.write(json.dumps(x) + '\n')
json.dump(dropped, open(f'{OUT}/gated.json', 'w'), indent=1)
for c in N: print(c, sum(1 for x in kept if x['cell'] == c), 'hyd', sum(1 for x in kept if x['cell'] == c and x['read_hydrogen']), 'haiku', sum(1 for x in kept if x['cell'] == c and x['read_haiku']))
print('gated', len(dropped))
