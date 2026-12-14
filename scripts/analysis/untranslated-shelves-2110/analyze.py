#!/usr/bin/env python3
# PRIOR ART: scripts/analysis/translation-gap-paper-954/ — census frames over clusters, not subject cells; none of it
# tabulates per subject × language. This reads the #2110 sample, verdicts and web second source.
"""Gap table for #2110: share of works with any English translation, per subject × source-language cell.

usage: python3 analyze.py <JOB_SCRATCH>   -> <JOB_SCRATCH>/gap-table.json and prints markdown tables.

Inputs (all in JOB_SCRATCH): sample.jsonl, sample-verdicts.json (Opus judge over WorldCat+Open Library candidates),
sample-judge/auto-none.json (no candidates at all), webcheck/batch*.json + result*.json (blind web second source:
every judge "known:" claim plus a seeded 60 of the plain "no"s), counts.jsonl.
Counting: n excludes out_of_frame. found = yes+partial from the catalogue search. known = judge said no but named a
translation it knew (web-confirmed 63/66). any = found + known. adjusted = any + r * (n - any - unsure), where r is the
web check's residual rate of English among plain "no"s.
"""
import json, math, re, sys
from collections import defaultdict

D = sys.argv[1]
Z = 1.959964


def wilson(k, n):
    if n == 0:
        return (0.0, 0.0, 0.0)
    p = k / n
    den = 1 + Z * Z / n
    c = (p + Z * Z / (2 * n)) / den
    h = Z * math.sqrt(p * (1 - p) / n + Z * Z / (4 * n * n)) / den
    return (p, max(0.0, c - h), min(1.0, c + h))


sample = {}
for l in open(f'{D}/sample.jsonl'):
    r = json.loads(l)
    sample[f"{r['cell']}#{r['idx']}"] = r
ver = json.load(open(f'{D}/sample-verdicts.json'))
auto = set(json.load(open(f'{D}/sample-judge/auto-none.json')))

# web second source
truth, res = {}, {}
for i in range(4):
    for x in json.load(open(f'{D}/webcheck/batch{i}.json')):
        truth[x['key']] = x
    for x in json.load(open(f'{D}/webcheck/result{i}.json')):
        res[x['key']] = x
kn = [k for k, t in truth.items() if t['kind'] == 'known']
kn_ok = sum(res[k]['english'] in ('yes', 'partial') for k in kn)
no = [k for k, t in truth.items() if t['kind'] == 'no']
no_eng = sum(res[k]['english'] in ('yes', 'partial') for k in no)
no_uns = sum(res[k]['english'] == 'unsure' for k in no)
r_resid = no_eng / len(no)


def classify(k):
    v = ver.get(k)
    if v is None:
        return dict(oof=False, cls='no', origin='unclassified')
    note = (v.get('note') or '').lower()
    e = v['english']
    if e in ('yes', 'partial'):
        cls = 'found'
    elif e == 'unsure':
        cls = 'unsure'
    elif 'known' in note:
        cls = 'known'
    else:
        cls = 'no'
    return dict(oof=bool(v.get('out_of_frame')), cls=cls, origin=v.get('origin'))


def year(rec):
    m = re.search(r'1[4-8]\d\d', rec.get('date') or '')
    return int(m.group()) if m else None


def century(y):
    if y is None:
        return 'undated'
    return '1450-1500' if y <= 1500 else '1501-1600' if y <= 1600 else '1601-1700' if y <= 1700 else '1701-1800'


cells = defaultdict(lambda: defaultdict(int))
totals = {}
items = []
for k, r in sample.items():
    c = classify(k)
    totals[r['cell']] = r['cell_total']
    if c['oof']:
        cells[r['cell']]['oof'] += 1
        continue
    cells[r['cell']]['n'] += 1
    cells[r['cell']][c['cls']] += 1
    em = c['origin'] != 'older'
    if em:
        cells[r['cell']]['em_n'] += 1
        cells[r['cell']]['em_any'] += c['cls'] in ('found', 'known')
    items.append(dict(cell=r['cell'], subject=r['subject'], cls=c['cls'], em=em, century=century(year(r['rec']))))


def row(c):
    n, f, kn_, u = c['n'], c['found'], c['known'], c['unsure']
    a = f + kn_
    p, lo, hi = wilson(a, n)
    adj = (a + r_resid * (n - a - u)) / n if n else 0
    return dict(n=n, found=f, known=kn_, unsure=u, any=a, p=p, lo=lo, hi=hi, adj=adj, upper_unsure=(a + u) / n if n else 0,
                em_n=c['em_n'], em_any=c['em_any'], oof=c['oof'])


out = {'cells': {}, 'subjects': {}, 'centuries': {}, 'web': dict(known_n=len(kn), known_confirmed=kn_ok, no_n=len(no),
       no_english=no_eng, no_unsure=no_uns, r_resid=r_resid, r_ci=wilson(no_eng, len(no))[1:])}
for cell, c in cells.items():
    out['cells'][cell] = dict(row(c), works=totals[cell])

# subject pooled: stratified by cell, weighted by grouped works in the cell
bysub = defaultdict(list)
for cell in out['cells']:
    bysub[cell.split('/')[0]].append(cell)
for s, cl in bysub.items():
    W = sum(out['cells'][c]['works'] for c in cl)
    p = sum(out['cells'][c]['works'] / W * out['cells'][c]['p'] for c in cl)
    var = sum((out['cells'][c]['works'] / W) ** 2 * out['cells'][c]['p'] * (1 - out['cells'][c]['p']) / max(1, out['cells'][c]['n']) for c in cl)
    adj = sum(out['cells'][c]['works'] / W * out['cells'][c]['adj'] for c in cl)
    n = sum(out['cells'][c]['n'] for c in cl)
    out['subjects'][s] = dict(works=W, n=n, p=p, lo=max(0, p - Z * math.sqrt(var)), hi=min(1, p + Z * math.sqrt(var)), adj=adj)

# by century (core vs adjacent), item weight = cell works / cell n
CORE = {'alchemy', 'hermetism', 'cabala', 'rosicrucians', 'astrology', 'magic'}
acc = defaultdict(lambda: [0.0, 0.0, 0])
for it in items:
    w = out['cells'][it['cell']]['works'] / out['cells'][it['cell']]['n']
    grp = 'core' if it['subject'] in CORE else 'adjacent'
    for key in ((grp, it['century']),):
        acc[key][0] += w
        acc[key][1] += w * (it['cls'] in ('found', 'known'))
        acc[key][2] += 1
for (g, cen), (w, a, n) in sorted(acc.items()):
    out['centuries'][f'{g}/{cen}'] = dict(n=n, p=a / w if w else 0)

json.dump(out, open(f'{D}/gap-table.json', 'w'), indent=1)

pc = lambda x: f'{100 * x:.0f}%'
print(f"web second source: judge 'known' claims confirmed {kn_ok}/{len(kn)}; plain 'no' with English {no_eng}/{len(no)} "
      f"(r={r_resid:.3f}, CI {wilson(no_eng, len(no))[1]:.3f}-{wilson(no_eng, len(no))[2]:.3f}), unsure {no_uns}")
print('\n| cell | works | n | found | +known | any English [95% CI] | +unsure | adjusted | early-modern origin |')
print('|---|---:|---:|---:|---:|---|---:|---:|---|')
for cell, x in out['cells'].items():
    print(f"| {cell} | {x['works']:,} | {x['n']} | {x['found']} | {x['known']} | {pc(x['p'])} [{pc(x['lo'])}–{pc(x['hi'])}] | "
          f"{x['unsure']} | {pc(x['adj'])} | {x['em_any']}/{x['em_n']} |")
print('\n| subject | works | n | any English [95% CI] | adjusted |')
print('|---|---:|---:|---|---:|')
for s, x in out['subjects'].items():
    print(f"| {s} | {x['works']:,} | {x['n']} | {pc(x['p'])} [{pc(x['lo'])}–{pc(x['hi'])}] | {pc(x['adj'])} |")
print('\n| group/century | n | any English (weighted) |')
for k, x in out['centuries'].items():
    print(f"| {k} | {x['n']} | {pc(x['p'])} |")
