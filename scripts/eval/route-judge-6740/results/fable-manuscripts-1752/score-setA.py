#!/usr/bin/env python3
# PRIOR ART: scripts/eval/fable-mss-92/score-92.py — scores #92's FABLE/OPUS2/OPUSX bare-read arms (two draws) against
# Set A; its arm names and pair list are fixed. This file imports the same October scorer (mss-thinking-6544/score.py:
# fold, failed-read rules, page CER capped at 1.0, intervals resampled by work) and scores #1752's four arms, which add
# the CORRECTOR seat (Gemini Pro's stored draft corrected by Fable or Opus) at the lane's default effort.
"""python3 score-setA.py --stored <restored _shared-6544/mss-thinking-6544> --out <dir with FABLECORR-d1.jsonl ...> --json out.json"""
import argparse, importlib.util, json, os, statistics

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('sc', os.path.join(HERE, '..', '..', '..', 'mss-thinking-6544', 'score.py'))
sc = importlib.util.module_from_spec(spec); spec.loader.exec_module(sc)
ARMS = {'FABLECORR-d1': 'claude-fable-5-2', 'FABLEREAD-d1': 'claude-fable-5-2', 'OPUSCORR-d1': 'claude-opus-5-5', 'OPUSREAD-d1': 'claude-opus-5-5'}
BROKEN = {'rasam|BULAC_MS_ARA_417_0069'}
PAIRS = [('FABLECORR-d1', 'OPUSCORR-d1'), ('FABLEREAD-d1', 'OPUSREAD-d1'), ('FABLECORR-d1', 'FABLEREAD-d1'),
         ('OPUSCORR-d1', 'OPUSREAD-d1'), ('FABLECORR-d1', 'stored-pro'), ('OPUSCORR-d1', 'stored-pro'),
         ('FABLEREAD-d1', 'stored-pro'), ('OPUSCORR-d1', 'stored-corr-opus')]


def page(c):
    return min(1.0, c['cd'] / max(1, c['cl']))


def main():
    ap = argparse.ArgumentParser(); ap.add_argument('--stored', required=True); ap.add_argument('--out', required=True); ap.add_argument('--json')
    a = ap.parse_args()
    P = [json.loads(l) for l in open(os.path.join(a.stored, 'setA', 'pages.jsonl'), encoding='utf-8') if l.strip()]
    ref = {r['uid']: r['gt'] for r in P}
    work = {r['uid']: r['dataset'] + '/' + r['work'] for r in P}; group = {r['uid']: r['stratum'] for r in P}
    uids = [r['uid'] for r in P if r['uid'] not in sc.EXCLUDE_A and r['uid'] not in BROKEN]
    rows, C, fails = {}, {}, {}
    files = {n: os.path.join(a.out, n + '.jsonl') for n in ARMS}
    files['stored-pro'] = os.path.join(a.stored, 'setA', 'out', 'pro.jsonl')
    files['stored-corr-opus'] = os.path.join(a.stored, 'setA', 'out', 'corr-opus.jsonl')
    for n, f in files.items():
        if not os.path.exists(f):
            continue
        R = sc.load(f)
        for u, r in list(R.items()):
            m = ARMS.get(n)
            if m and r.get('text') and m not in (r.get('model_usage') or {}):
                R[u] = {**r, 'text': '', 'error': 'wrong_model'}
        T, F, S = sc.reads('x', R, uids)
        rows[n] = R; fails[n] = F
        C[n] = {u: sc.counts(t, ref[u]) for u, t in T.items()}
    rep = {'pages': len(uids), 'arms': {}, 'pairs': {}, 'pairs_by_group': {}, 'page_cer': {}}
    groups = sorted(set(group[u] for u in uids))
    for n, c in C.items():
        otok = [r['output_tokens'] for u, r in rows[n].items() if u in uids and r.get('output_tokens')]
        cost = [r['cost_usd_equiv'] for u, r in rows[n].items() if u in uids and r.get('cost_usd_equiv')]
        rep['arms'][n] = {'read': len(c), 'did_not_read': fails[n], 'mcer': sc.mean_ci(c, work),
                          'out_tokens_mean': statistics.mean(otok) if otok else None, 'usd_per_page': statistics.mean(cost) if cost else None,
                          'by_group': {g: {'read': len([u for u in c if group[u] == g]), 'mcer': sc.mean_ci({u: x for u, x in c.items() if group[u] == g}, work)} for g in groups}}
        rep['page_cer'][n] = {u: round(page(x), 4) for u, x in c.items()}
    for x, y in PAIRS:
        if C.get(x) and C.get(y):
            rep['pairs'][f'{x} − {y}'] = sc.paired_mean(C[x], C[y], work)
            for g in groups:
                cx = {u: v for u, v in C[x].items() if group[u] == g}; cy = {u: v for u, v in C[y].items() if group[u] == g}
                if set(cx) & set(cy):
                    rep['pairs_by_group'][f'{x} − {y} | {g}'] = sc.paired_mean(cx, cy, work)
    pc = lambda v: '—' if v is None else f'{100 * v:.1f}'
    ci = lambda c: '—' if not c or c[0] is None else f'{pc(c[0])} [{pc(c[1])}, {pc(c[2])}]'
    for n, v in rep['arms'].items():
        print(f"{n:17s} read {v['read']:2d} fail {v['did_not_read']} mCER {ci(v['mcer'])} otok {v['out_tokens_mean'] and round(v['out_tokens_mean'])} $ {v['usd_per_page'] and round(v['usd_per_page'], 3)}")
        print('                  ' + '  '.join(f"{g}: {pc(x['mcer'][0])} ({x['read']})" for g, x in v['by_group'].items()))
    for k, v in rep['pairs'].items():
        print(f'  {k:36s} {ci(v[:3])} n={v[3]}')
    for k, v in rep['pairs_by_group'].items():
        print(f'    {k:56s} {ci(v[:3])} n={v[3]}')
    if a.json:
        json.dump(rep, open(a.json, 'w'), ensure_ascii=False, indent=1)


if __name__ == '__main__':
    main()
