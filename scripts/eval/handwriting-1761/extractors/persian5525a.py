import importlib.util, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _persian as P
EXP = '2026-10-01-persian-ocr-vs-ganjoor-5525'

def rows(repo):
    sc = {r['id']: r for r in P.jl(os.path.join(repo, 'scripts/eval/results/persian-ganjoor-2026-10-01/scores-folded.jsonl'))}
    out = []
    for s in P.manuscripts(repo):
        r = sc[s['id']]
        scores = {}
        if r.get('status') == 'scored' and r.get('acc') is not None:
            scores['served'] = r['acc']
        note = 'sequence accuracy (1-ed/len ref, higher is better) vs Ganjoor, folded; served model %s; status %s' % (s.get('arm'), r.get('status'))
        if r.get('line_global') is not None:
            note += '; line_global %s (higher is better; order-free)' % r['line_global']
        if r.get('status') != 'scored':
            note += '; page not located in Ganjoor (no seq score)'
        out.append(P.base(EXP, s, scores, note))
    return out
