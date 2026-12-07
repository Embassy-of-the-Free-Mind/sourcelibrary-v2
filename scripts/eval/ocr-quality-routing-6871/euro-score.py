#!/usr/bin/env python3
# PRIOR ART: scripts/eval/route-judge-6740/judge.mjs `score` (accept rate per cell x route for a router row). It has
# no notion of a flag or of the unflagged side. This applies PREREG-euro-edit-size.md's rule. Stdlib only.
"""euro-score.py <judge DIR> <gate-rows.json> > euro-edit-size-live.json"""
import json, sys, math
from collections import Counter

def wil(k, n, z=1.96):
    if n == 0: return None
    p = k / n; d = 1 + z * z / n; c = p + z * z / (2 * n); h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
    return {'k': k, 'n': n, 'rate': round(p, 3), 'ci': [round((c - h) / d, 3), round((c + h) / d, 3)]}

D = sys.argv[1]
key = json.load(open(f'{D}/key.json')); frame = json.load(open(f'{D}/frame.json'))
V = {}
for l in open(f'{D}/verdicts-opus.jsonl'):
    r = json.loads(l)
    if r.get('verdict'): V[r['id']] = r['verdict']
rows = []
for k in key:
    v = V.get(k['judged_as'])
    if not v: continue
    d = v.get('defects') or []
    rows.append({**k, 'accept': v['accept'], 'fidelity': v['fidelity'], 'wrong_text': any(x.get('severity') == 'wrong_text' for x in d),
                 'classes': [x.get('class') for x in d if x.get('severity') != 'cosmetic'], 'reader_note': v.get('reader_note')})
items = [r for r in rows if r['kind'] == 'item']; ctrl = [r for r in rows if r['kind'] == 'wrong_page']
gate = [r for r in json.load(open(sys.argv[2])) if r['change_share'] is not None and r['change_share'] < 0.27]
G = {g: [r for r in items if r['group'] == g] for g in ('EF', 'JF', 'JU')}
side = lambda s: {'rejected': wil(sum(not r['accept'] for r in s), len(s)), 'wrong_text': wil(sum(r['wrong_text'] for r in s), len(s)),
                  'classes_of_rejected': Counter(c for r in s if not r['accept'] for c in set(r['classes'])).most_common(8)}
def rule(fl, un):
    f, u = side(fl)['rejected'], side(un)['rejected']
    return {'quarter_of_flagged_bad': f['rate'] >= 0.25, 'twice_unflagged': (f['k'] > 0) if u['rate'] == 0 else f['rate'] >= 2 * u['rate'], }
def catchable(fr, f, u):  # share of all bad pages the flag holds, from flag rate and the two rates
    a = fr * f; b = (1 - fr) * u
    return round(a / (a + b), 3) if a + b else None
out = {'prereg': 'scripts/eval/ocr-quality-routing-6871/PREREG-euro-edit-size.md', 'judged_items': len(items), 'unjudged': len([k for k in key if k['judged_as'] not in V]),
       'controls': {'n': len(ctrl), 'rejected': sum(not r['accept'] for r in ctrl), 'fidelity': [r['fidelity'] for r in ctrl]}, 'frame': frame['frame'],
       'es_fr': {'flagged_EF': side(G['EF']), 'unflagged_route_gate': side(gate), 'rule': rule(G['EF'], gate)},
       'jcb': {'flagged_JF': side(G['JF']), 'unflagged_JU': side(G['JU']), 'rule': rule(G['JF'], G['JU'])}}
for k, fr, fl, un in (('es_fr', frame['frame']['es-fr']['flag_rate'], G['EF'], gate), ('jcb', frame['frame']['jcb']['flag_rate'], G['JF'], G['JU'])):
    out[k]['rule']['pass'] = all(out[k]['rule'].values())
    out[k]['share_of_bad_pages_the_flag_holds'] = catchable(fr, side(fl)['rejected']['rate'], side(un)['rejected']['rate'])
    out[k]['lane_bad_rate_implied'] = round(fr * side(fl)['rejected']['rate'] + (1 - fr) * side(un)['rejected']['rate'], 3)
out['by_lang'] = {f"{g}/{l}": wil(sum(not r['accept'] for r in G[g] if r['lang'] == l), sum(1 for r in G[g] if r['lang'] == l)) for g in G for l in ('es', 'fr', 'la')}
out['by_share_band'] = [{'share': [a, b], **(wil(sum(not r['accept'] for r in items if a <= r['change_share'] < b), sum(1 for r in items if a <= r['change_share'] < b)) or {})} for a, b in ((0, 0.05), (0.05, 0.1), (0.1, 0.27), (0.27, 0.5), (0.5, 0.8), (0.8, 1.01))]
out['rows'] = [{k: r.get(k) for k in ('judged_as', 'kind', 'group', 'lane', 'lang', 'page_id', 'book_id', 'page_number', 'change_share', 'accept', 'fidelity', 'wrong_text', 'classes', 'reader_note')} for r in rows]
print(json.dumps(out, indent=1, ensure_ascii=False))
