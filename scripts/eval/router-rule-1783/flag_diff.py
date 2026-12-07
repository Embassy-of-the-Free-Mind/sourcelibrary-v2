#!/usr/bin/env python3
# PRIOR ART: scripts/eval/estimator/router-table/decision_diff.py — diffs decision class + route only; this also diffs the
# bound route and the served-sample hold, and names the flagged counts behind each change. Reuses its class rule.
"""Diff flag_replay.py outputs: base vs a variant, per commit (v3 #1783 step 0). Stdlib only.

  python3 scripts/eval/router-rule-1783/flag_diff.py <out dir> [<variant> ...] > diff.json

<out dir> holds one sub-directory per commit, each with base.json and <variant>.json. For every cell whose decision
class, route, bound route or served-sample hold differs, prints the change and each route's flagged count
(hard floor: invented or wrong-leaf pages raw / judged, book-scaled; CER: invented lines).
"""
import json, os, sys

cls = lambda d: d.split(' (')[0].strip()
out, variants = sys.argv[1], sys.argv[2:] or ['all3']


def view(r):
    return dict(decision=cls(r['decision']), route=r['route'], bound=r.get('bound_route'), hold=r.get('hold'))


def flags(r):
    f = []
    for x in r.get('routes', []):
        if x.get('inv') and x['inv'].split('/')[0] != '0':
            f.append(f"{x['id']}: floor {x['inv']} (eff {x.get('inv_eff')} of {x.get('eff') and x['eff'][1]}, P {x.get('p_inv_over_floor')})")
        if (x.get('cer') or {}).get('invented_lines'):
            f.append(f"{x['id']}: CER invented lines {x['cer']['invented_lines']} on {x['cer'].get('floor_pages')} pages")
        s = x.get('served_sample')
        if s and s.get('inv'):
            f.append(f"{x['id']}: served {s['inv']}/{s['pages']} (P {s.get('p_inv_over_floor')})")
    return f


res = []
for c in sorted(os.listdir(out)):
    try: base = {r['id']: r for r in json.load(open(f'{out}/{c}/base.json'))['rows']}
    except FileNotFoundError: continue
    for v in variants:
        p = f'{out}/{c}/{v}.json'
        if not os.path.exists(p): continue
        for r in json.load(open(p))['rows']:
            b = base.get(r['id'])
            if not b: continue
            vb, vv = view(b), view(r)
            if vb != vv:
                res.append(dict(commit=c, variant=v, cell=r['id'], pages_waiting=r.get('pages_waiting'), base=vb, variant_view=vv,
                                changed=[k for k in vb if vb[k] != vv[k]], flags=flags(b)))
json.dump(res, sys.stdout, indent=1, ensure_ascii=False)
print()
