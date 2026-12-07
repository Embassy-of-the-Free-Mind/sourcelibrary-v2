#!/usr/bin/env python3
"""
PRIOR ART: scripts/eval/route-judge-6740/judge.mjs score writes score.json but builds `paired` blocks only for its own
built-in cells (cells.latin/chinese/tibetan); test 2 (results/persian-cell2-851/score.json) added its block by hand.
paired-arm.mjs score reports better/worse per pair, not the both/a_only/b_only/neither counts build.py reads
(build.py `paired` evidence, #7701). This adds those counts so a hand edit is not needed.

Adds cells[cell].paired["a|b"] = {n, books, both, a_only, b_only, neither} (Opus judge accept, item rows only, pages
both arms read) to DIR/score.json.

  python3 scripts/eval/persian-makhzan-851/add_paired.py --out=DIR --pairs=two-read|makhzan,two-read|makhzan>opus
"""
import json, sys

arg = {a.split('=', 1)[0]: a.split('=', 1)[1] for a in sys.argv[1:] if '=' in a}
D = arg['--out']
pairs = [p.split('|') for p in arg['--pairs'].split(',')]
key = json.load(open(f'{D}/key.json'))
ver = {}
for line in open(f'{D}/verdicts-opus.jsonl'):
    r = json.loads(line)
    if r.get('verdict'):
        ver[r['id']] = r['verdict']
acc = {}  # (cell, route, page_id) -> (accept, book_id)
for k in key:
    if k['kind'] != 'item' or k['judged_as'] not in ver:
        continue
    acc[(k['cell'], k['route'], k['page_id'])] = (bool(ver[k['judged_as']].get('accept')), k['book_id'])
sc = json.load(open(f'{D}/score.json'))
for cell in sc['cells']:
    for a, b in pairs:
        pages = sorted({p for (c, r, p) in acc if c == cell and r == a} & {p for (c, r, p) in acc if c == cell and r == b})
        if not pages:
            continue
        o = {'n': len(pages), 'books': len({acc[(cell, a, p)][1] for p in pages}), 'both': 0, 'a_only': 0, 'b_only': 0, 'neither': 0}
        for p in pages:
            x, y = acc[(cell, a, p)][0], acc[(cell, b, p)][0]
            o['both' if x and y else 'a_only' if x else 'b_only' if y else 'neither'] += 1
        sc['cells'][cell].setdefault('paired', {})[f'{a}|{b}'] = o
        print(cell, f'{a}|{b}', o)
json.dump(sc, open(f'{D}/score.json', 'w'), indent=1, ensure_ascii=False)
