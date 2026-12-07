#!/usr/bin/env python3
# PRIOR ART: scripts/eval/gpu-flash-vs-opus-7263/triggers.py (T3: the change-share trigger, scored on 4 bad pages of a
# 185-page Latin panel). This scores the same flag on every verdict the lanes and cell tests have produced since
# (pull-euro.mjs), both sides at one bar: bad rate among flagged AND among unflagged. Read-only; stdlib only.
"""score-euro.py euro-verdicts.json [gate-rows.json] > euro-edit-size.json"""
import json, sys, math
from collections import defaultdict

def wilson(k, n, z=1.96):
    if n == 0: return [None, None]
    p = k / n; d = 1 + z * z / n; c = p + z * z / (2 * n); h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
    return [round((c - h) / d, 3), round((c + h) / d, 3)]

def auroc(pos, neg):
    if not pos or not neg: return None
    s = 0.0
    for a in pos:
        for b in neg: s += 1.0 if a > b else 0.5 if a == b else 0.0
    return round(s / (len(pos) * len(neg)), 3)

rows = json.load(open(sys.argv[1]))
if len(sys.argv) > 2: rows += json.load(open(sys.argv[2]))
rows = [r for r in rows if r['change_share'] is not None and r['accept'] is not None]
BAR = 0.27  # the production check flag (Derek, 2026-10-28); fixed before this scoring

def group(r):
    if r['lane'].startswith('test:qa:euro-gpu-agy-cell') or r['lane'] == 'gate:euro-route-gate-6871': return 'A unbiased: cell tests + route gate (fr/es/it, LightOnOCR draft), one page a book'
    if r['stratum'] == 'flagged': return 'C flagged stratum (Latin, PERO draft; every page >= 27% judged)'
    if r['origin'] == 'live' and r['stratum'] in ('random', 'middle') and r.get('mode') != 'book-depth': return 'B unbiased: live-lane random draw (Latin + Italian)'
    return 'D other (book-depth, panels)'

def table(rs):
    o = {'n': len(rs), 'books': len({r['book_id'] for r in rs})}
    for name, bad in (('rejected', lambda r: not r['accept']), ('wrong_text', lambda r: r['wrong_text'])):
        fl = [r for r in rs if r['change_share'] >= BAR]; un = [r for r in rs if r['change_share'] < BAR]
        kb = sum(map(bad, rs)); kf = sum(map(bad, fl)); ku = sum(map(bad, un))
        o[name] = {
            'base': [kb, len(rs), round(kb / len(rs), 3)],
            'flag_rate': round(len(fl) / len(rs), 3),
            'bad_among_flagged': [kf, len(fl), wilson(kf, len(fl))],
            'bad_among_unflagged': [ku, len(un), wilson(ku, len(un))],
            'share_of_bad_caught': [kf, kb],
            'auroc': auroc([r['change_share'] for r in rs if bad(r)], [r['change_share'] for r in rs if not bad(r)]),
        }
    bands = [(0, 0.02), (0.02, 0.05), (0.05, 0.10), (0.10, 0.27), (0.27, 0.5), (0.5, 1.01)]
    o['bands_rejected'] = [[f'{a}-{b}', sum(1 for r in rs if a <= r['change_share'] < b and not r['accept']), sum(1 for r in rs if a <= r['change_share'] < b)] for a, b in bands]
    return o

G = defaultdict(list)
for r in rows: G[group(r)].append(r)
G['A+B pooled unbiased'] = [r for k, v in G.items() if k[0] in 'AB' for r in v]
out = {'bar': BAR, 'groups': {k: table(v) for k, v in sorted(G.items())}}
by = defaultdict(list)
for r in G['A+B pooled unbiased']: by[r['cell']].append(r)
out['unbiased_by_cell'] = {k: {'n': len(v), 'rejected': sum(1 for r in v if not r['accept']), 'flagged': sum(1 for r in v if r['change_share'] >= BAR), 'rejected_flagged': sum(1 for r in v if r['change_share'] >= BAR and not r['accept'])} for k, v in sorted(by.items())}
# what the rejected-but-unflagged pages are
cls = defaultdict(int)
for r in G['A+B pooled unbiased']:
    if not r['accept'] and r['change_share'] < BAR:
        for c in set(r['classes']) or {'none'}: cls[c] += 1
out['missed_classes'] = dict(sorted(cls.items(), key=lambda x: -x[1]))
cls = defaultdict(int)
for r in G.get('C flagged stratum (Latin, PERO draft; every page >= 27% judged)', []):
    if not r['accept']:
        for c in set(r['classes']) or {'none'}: cls[c] += 1
out['flagged_rejected_classes'] = dict(sorted(cls.items(), key=lambda x: -x[1]))
print(json.dumps(out, indent=1, ensure_ascii=False))
