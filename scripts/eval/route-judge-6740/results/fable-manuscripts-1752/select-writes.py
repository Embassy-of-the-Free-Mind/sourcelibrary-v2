#!/usr/bin/env python3
# PRIOR ART: scripts/eval/route-judge-6740/results/route-latin-lite-manuscript-2026-12-02/write-selection.json was built
# inline for one arm per page; here each page has three candidate reads and two judges, so the choice is a script.
"""python3 select-writes.py --dir <run dir> [--cells a,b] --out write-selection.json
Per page: the best read that BOTH judges accept with no wrong_text defect and that the Opus judge (the deciding,
conservative judge for a Fable arm: control/analysis.json) scores above the stored text's fidelity. Ties on the Opus
fidelity go to the higher Fable-judge fidelity, then to the row's own route (opus-correct), fable-correct, fable-read.
A page whose stored text the Opus judge accepts with no wrong_text at the same fidelity is left alone."""
import argparse, collections, json, os
ap = argparse.ArgumentParser(); ap.add_argument('--dir', required=True); ap.add_argument('--cells'); ap.add_argument('--out', required=True)
a = ap.parse_args()
key = [k for k in json.load(open(os.path.join(a.dir, 'key.json'))) if k['kind'] == 'item']
def verdicts(j):
    v = {}
    for l in open(os.path.join(a.dir, f'verdicts-{j}.jsonl')):
        r = json.loads(l)
        if r.get('verdict'): v[r['id']] = r['verdict']
    return v
VO, VF = verdicts('opus'), verdicts('fable')
wrong = lambda v: any(d.get('severity') == 'wrong_text' for d in v.get('defects') or [])
kind = lambda r: 'stored' if '>' not in r and r != 'fable-read' else 'opus-correct' if 'opus' in r else 'fable-correct' if 'fable-correct' in r else 'fable-read'
ORDER = {'opus-correct': 0, 'fable-correct': 1, 'fable-read': 2}
pages = collections.defaultdict(dict)
for k in key:
    if a.cells and k['cell'] not in a.cells.split(','): continue
    pages[(k['cell'], k['page_id'])][kind(k['route'])] = k
out, why = [], collections.Counter()
for (cell, pid), arms in pages.items():
    st = arms.get('stored'); so = VO.get(st['judged_as']) if st else None
    if not so: why['stored not judged by Opus'] += 1; continue
    cands = []
    for kd, k in arms.items():
        if kd == 'stored': continue
        o, f = VO.get(k['judged_as']), VF.get(k['judged_as'])
        if not o or not f: continue
        if not (o['accept'] and f['accept']) or wrong(o) or wrong(f): continue
        if o['fidelity'] <= so['fidelity']: continue
        cands.append((-o['fidelity'], -f['fidelity'], ORDER[kd], kd, k, o, f))
    if not cands: why['no read both judges accept above stored'] += 1; continue
    _, _, _, kd, k, o, f = sorted(cands, key=lambda c: c[:3])[0]
    out.append({'cell': cell, 'page_id': pid, 'book_id': k['book_id'], 'page_number': k['page_number'], 'arm': kd, 'route': k['route'], 'item': k['judged_as'],
                'stored': [so['accept'], so['fidelity'], wrong(so)], 'chosen_opus_judge': [o['accept'], o['fidelity'], wrong(o)], 'chosen_fable_judge': [f['accept'], f['fidelity'], wrong(f)]})
json.dump(out, open(a.out, 'w'), indent=1)
print(len(out), 'pages selected;', dict(why)); print(collections.Counter((r['cell'], r['arm']) for r in out))
