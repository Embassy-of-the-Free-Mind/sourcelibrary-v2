#!/usr/bin/env python3
# PRIOR ART: scripts/eval/judge-second-642/results/rows.jsonl (#642) is read as committed: both judges' verdicts and
# the gold `bad` flag per item; nothing redrawn or rejudged. latent.py (this folder) is the model. The keyless cells'
# verdicts are the committed route-judge-6740/results/<run>/{key.json,verdicts-*.jsonl[.gz]}.
"""Method A of #1770: Hui-Walter latent class on two judges, checked against CHURRO-DS gold.

  python3 method_a.py gold  [--boot 2000] --out results/method-a-gold.json
No `apply` mode: the prereg allowed one only after `gold` passed, and it failed (2026-12-03 record).
Judge 1 = Opus, judge 2 = Gemini. Positive = accept. Truth positive = acceptable (order-free CER <= 1% for CHURRO).
"""
import argparse, collections, json, os, random, sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from latent import fit, fit_fixed_cov  # noqa: E402

EVAL = os.path.dirname(HERE)
ROWS = os.path.join(EVAL, 'judge-second-642', 'results', 'rows.jsonl')
CLEAN = os.path.join(EVAL, 'judge-misses-by-kind-623', 'results', 'pages.jsonl')


def tables_of(items, pop):
    t = collections.defaultdict(collections.Counter)
    for it in items:
        t[pop(it)][(int(it['a1']), int(it['a2']))] += 1
    return {g: dict(c) for g, c in t.items()}


def gold_of(items, pop):
    acc = [i for i in items if i['truth']]; bad = [i for i in items if not i['truth']]
    f = lambda xs, k: sum(i[k] for i in xs) / len(xs) if xs else None
    by = collections.defaultdict(list)
    for i in items:
        by[pop(i)].append(i['truth'])
    return {'se1': f(acc, 'a1'), 'sp1': 1 - f(bad, 'a1') if bad else None, 'se2': f(acc, 'a2'), 'sp2': 1 - f(bad, 'a2') if bad else None,
            'pi': {g: sum(v) / len(v) for g, v in by.items()}, 'n': len(items), 'n_acc': len(acc), 'n_bad': len(bad)}


def summarise(m):
    if m is None:
        return None
    out = {k: round(m[k], 4) for k in ('se1', 'sp1', 'se2', 'sp2', 'll') if k in m}
    out['pi'] = {g: round(v, 4) for g, v in m['pi'].items()}
    for k in ('g2', 'df', 'cov_pos', 'cov_neg', 'frac'):
        if k in m:
            out[k] = round(m[k], 4) if isinstance(m[k], float) else m[k]
    return out


def boot(items, pop, cluster, B, dependent=False, seed=1770, point=None):
    by = collections.defaultdict(list)
    for i in items:
        by[i[cluster]].append(i)
    keys = list(by)
    rng = random.Random(seed)
    draws = []
    for b in range(B):
        s = [x for _ in keys for x in by[keys[rng.randrange(len(keys))]]]
        t = tables_of(s, pop)
        init = None
        if point:
            init = {'pi': {g: point['pi'].get(g, 0.5) for g in t}, **{k: point[k] for k in ('se1', 'sp1', 'se2', 'sp2')}}
        m = fit(t, dependent=dependent, starts=4, seed=seed + b, init=init)
        if m:
            draws.append(m)
    def ci(get):
        v = sorted(x for x in (get(d) for d in draws) if x is not None)
        if not v:
            return None
        return [round(v[int(0.025 * len(v))], 4), round(v[min(len(v) - 1, int(0.975 * len(v)))], 4)]
    out = {k: ci(lambda d, k=k: d[k]) for k in ('se1', 'sp1', 'se2', 'sp2')}
    gs = set(g for d in draws for g in d['pi'])
    out['pi'] = {g: ci(lambda d, g=g: d['pi'].get(g)) for g in sorted(gs)}
    out['B_ok'] = len(draws); out['B'] = B
    return out


def bar(est, gold):
    """Prereg bar: |Se,Sp - gold| <= 0.10 for both judges; |pi - gold| <= 0.10 per population; judge order kept."""
    if est is None:
        return {'pass': False, 'why': 'no admissible fit'}
    errs = {k: round(est[k] - gold[k], 4) for k in ('se1', 'sp1', 'se2', 'sp2') if gold[k] is not None}
    perr = {g: round(est['pi'][g] - gold['pi'][g], 4) for g in gold['pi']}
    sgn = lambda x: (x > 0) - (x < 0)
    order = {'se1-se2': [sgn(est['se1'] - est['se2']), sgn(gold['se1'] - gold['se2'])] if gold['se1'] is not None and gold['se2'] is not None else None,
             'sp2-sp1': [sgn(est['sp2'] - est['sp1']), sgn(gold['sp2'] - gold['sp1'])] if gold['sp1'] is not None and gold['sp2'] is not None else None}
    ok = all(abs(v) <= 0.10 for v in errs.values()) and all(abs(v) <= 0.10 for v in perr.values()) and \
        all(o is None or o[0] == o[1] for o in order.values())
    return {'pass': ok, 'err': errs, 'pi_err': perr, 'order_est_vs_gold': order}


def load_churro():
    items = []
    for l in open(ROWS):
        r = json.loads(l)
        if r.get('opus_j') is None or r.get('gem_j') is None:
            continue
        items.append({'id': r['id'], 'doc': r['doc'], 'kind': r['kind'], 'writer': r['reader'] or 'human', 'type': r['type'],
                      'stratum': r['stratum'], 'a1': bool(r['opus_j']), 'a2': bool(r['gem_j']), 'truth': not r['bad'],
                      'example': 'ch-' + r['id']})
    return items


def gold_mode(args):
    items = load_churro()
    reads = [i for i in items if i['kind'] == 'read']
    rep = {'n_items': len(items), 'n_reads': len(reads), 'judge1': 'opus (claude-opus-5-5)', 'judge2': 'gemini-3.8-flash-medium',
           'truth': 'order-free CER <= 1% against CHURRO-DS gold (#7263/#642)', 'fits': {}}
    typ = lambda i: i['type']
    # P1 primary: per writer family, populations print / handwriting
    p1_pass = True
    for fam in ('opus', 'agy-flash-low'):
        its = [i for i in reads if i['writer'] == fam]
        t = tables_of(its, typ); m = fit(t)
        g = gold_of(its, typ); b = bar(m, g)
        p1_pass = p1_pass and b['pass']
        rep['fits'][f'P1:{fam}'] = {'tables': {k: {f'{a}{c}': n for (a, c), n in v.items()} for k, v in t.items()}, 'est': summarise(m),
                                    'ci': boot(its, typ, 'doc', args.boot, point=m) if m else None, 'gold': g, 'bar': b}
    rep['verdict'] = 'PASS' if p1_pass else 'FAIL'
    # P2: four populations, one Se/Sp per judge
    wt = lambda i: f"{i['writer']}|{i['type']}"
    t = tables_of(reads, wt); m = fit(t); g = gold_of(reads, wt)
    rep['fits']['P2'] = {'est': summarise(m), 'ci': boot(reads, wt, 'doc', args.boot, point=m) if m else None, 'gold': g, 'bar': bar(m, g)}
    # S1: P2 + human transcriptions as two more populations
    t = tables_of(items, wt); m = fit(t); g = gold_of(items, wt)
    rep['fits']['S1'] = {'est': summarise(m), 'gold': g, 'bar': bar(m, g)}
    # S2: P2 with free within-class dependence
    t = tables_of(reads, wt); m = fit(t, dependent=True); g = gold_of(reads, wt)
    rep['fits']['S2:free-dependence'] = {'est': summarise(m), 'ci': boot(reads, wt, 'doc', args.boot, dependent=True, point=m) if m else None,
                                         'gold': g, 'bar': bar(m, g)}
    # gold within-class covariance, for reference
    def cov(xs):
        if not xs:
            return None
        p11 = sum(i['a1'] and i['a2'] for i in xs) / len(xs); p1 = sum(i['a1'] for i in xs) / len(xs); p2 = sum(i['a2'] for i in xs) / len(xs)
        return round(p11 - p1 * p2, 4)
    rep['gold_cov'] = {'acceptable': cov([i for i in reads if i['truth']]), 'not_acceptable': cov([i for i in reads if not i['truth']])}
    rep['fits']['S2:grid'] = {str(f): {'est': summarise(fit_fixed_cov(t, f)), } for f in (0.0, 0.25, 0.5, 0.75)}
    for f, v in rep['fits']['S2:grid'].items():
        v['bar'] = bar(v['est'], g)
    # P1 against #623's cleaned truth (bad reads re-labelled, Opus adjudicating)
    if os.path.exists(CLEAN):
        cl = {}
        for l in open(CLEAN):
            r = json.loads(l)
            if r.get('study') == 'churro' and r.get('opus'):
                cl[r['key']] = not r['opus']['still_bad']
        rep['clean623'] = {}
        for fam in ('opus', 'agy-flash-low'):
            its = [dict(i, truth=cl.get(i['example'], i['truth'])) for i in reads if i['writer'] == fam]
            m = fit(tables_of(its, typ)); g = gold_of(its, typ)
            rep['clean623'][fam] = {'relabelled': sum(1 for i in reads if i['writer'] == fam and i['example'] in cl and cl[i['example']] != i['truth']),
                                    'est': summarise(m), 'gold': g, 'bar': bar(m, g)}
    json.dump(rep, open(args.out, 'w'), indent=1, default=str)
    print(json.dumps({k: (v.get('bar'), v.get('est')) for k, v in rep['fits'].items() if isinstance(v, dict) and 'bar' in v}, indent=1, default=str))
    print('VERDICT', rep['verdict'])


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('mode', choices=['gold'])
    ap.add_argument('--boot', type=int, default=2000)
    ap.add_argument('--out', required=True)
    a = ap.parse_args()
    gold_mode(a)
