#!/usr/bin/env python3
# PRIOR ART: scripts/eval/estimator/router-table/stop_sim.py — fixed-look paired stop rule (arm c here; its exact
# p_within and joint() are imported, not copied); v3_sim.py — false picks at a fixed n with one look. Neither reads the
# rule every night, and nothing on file has an anytime-valid (martingale) test.
"""Step 2 of v3 #1783 (prereg scripts/eval/experiments/2026-12-03-router-rule-prereg-1783.md). Stdlib only, no Mongo.

  python3 step2.py sim [--reps 4000] > sim.json         the truth grid: boundary / tie / clearly worse
  python3 step2.py replay [--orders 1000] > replay.json the stored paired tables (rules.json cells[].paired and
                                                        production-pairs.json) under random arrival orders, 5 pages a night

d = candidate accepted - reference accepted on one page, in {-1, 0, +1}; margin m = 0.05 (decision_rule.accept_floor.within).
Arms (looks from 10 pages, cap 100; no decision at the cap = HOLD):
  a      live acceptance floor read nightly (every 5 pages): PASS the first night P(d >= -m) >= 0.5; never WORSE
  a90    the same at p = 0.9
  a1_30  one look at 30 pages, P >= 0.5 (the fixed-n reading, for reference); a1_100: one look at 100
  b      betting confidence sequence, read after every page (sim) / every night (replay): PASS when the wealth against
         H0: E[d] <= -m reaches 1/0.05; WORSE when the wealth against H0: E[d] >= -m reaches 1/0.10. Each wealth is the mean
         of 20 constant-bet martingales, bets 0.9 x j/20 of the largest that keeps wealth >= 0 (Waudby-Smith & Ramdas,
         JRSS-B 2024, doi:10.1093/jrsssb/qkad009; Ville's inequality).
  c      paired Dirichlet posterior at fixed looks 20, 30, ..., 100: PASS at P(d >= -m) >= 0.99, WORSE at P(d < -m) >= 0.90
"""
import functools, importlib.util, json, math, os, random, sys

HERE = os.path.dirname(os.path.abspath(__file__))
RT = os.path.join(HERE, '..', 'estimator', 'router-table')
_spec = importlib.util.spec_from_file_location('stop_sim', os.path.join(RT, 'stop_sim.py'))
SS = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(SS)
arg = lambda f, d=None: sys.argv[sys.argv.index(f) + 1] if f in sys.argv else d

M = 0.05
START, CAP, NIGHT = 10, 100, 5
A_PASS, A_WORSE = 0.05, 0.10
J = 20
LAM_P = [0.9 * j / J / (1 - M) for j in range(1, J + 1)]   # PASS test: x = d + m >= -(1 - m)
LAM_W = [0.9 * j / J / (1 + M) for j in range(1, J + 1)]   # WORSE test: x = -m - d >= -(1 + m)


@functools.lru_cache(maxsize=None)
def pw(co, ro, n):
    return SS.p_within(co, ro, n, M)


@functools.lru_cache(maxsize=None)
def wealth(co, ro, n):
    """(PASS wealth, WORSE wealth) after co pages d = +1, ro pages d = -1, n - co - ro pages d = 0."""
    z = n - co - ro
    wp = sum((1 + l * (1 + M)) ** co * (1 + l * M) ** z * (1 - l * (1 - M)) ** ro for l in LAM_P) / J
    ww = sum((1 - l * (1 + M)) ** co * (1 - l * M) ** z * (1 + l * (1 - M)) ** ro for l in LAM_W) / J
    return wp, ww


def run_path(path, every_page_b=True):
    """path: list of d in {-1, 0, 1}. Returns {arm: (outcome, pages)}; outcome PASS / WORSE / HOLD."""
    res = {}
    co = ro = 0
    for i, d in enumerate(path, 1):
        co += d == 1; ro += d == -1
        night = i >= START and i % NIGHT == 0
        if night:
            p = pw(co, ro, i)
            if 'a' not in res and p >= 0.5: res['a'] = ('PASS', i)
            if 'a90' not in res and p >= 0.9: res['a90'] = ('PASS', i)
            if i == 30: res['a1_30'] = ('PASS' if p >= 0.5 else 'HOLD', i)
            if i == CAP: res['a1_100'] = ('PASS' if p >= 0.5 else 'HOLD', i)
        if 'b' not in res and i >= START and (every_page_b or night):
            wp, ww = wealth(co, ro, i)
            if wp >= 1 / A_PASS: res['b'] = ('PASS', i)
            elif ww >= 1 / A_WORSE: res['b'] = ('WORSE', i)
        if 'c' not in res and i >= 20 and i % 10 == 0:
            p = pw(co, ro, i)
            if p >= 0.99: res['c'] = ('PASS', i)
            elif 1 - p >= 0.90: res['c'] = ('WORSE', i)
        if len(res) == 6 and i >= CAP: break
    n = len(path)
    for k in ('a', 'a90', 'b', 'c', 'a1_30', 'a1_100'): res.setdefault(k, ('HOLD', n))
    return res


ARMS = ('a', 'a90', 'a1_30', 'a1_100', 'b', 'c')


def summarize(outs):
    s = {}
    for k in ARMS:
        o = [x[k] for x in outs]
        npass = sum(1 for r, _ in o if r == 'PASS'); nw = sum(1 for r, _ in o if r == 'WORSE')
        s[k] = dict(p_pass=round(npass / len(o), 4), p_worse=round(nw / len(o), 4), p_hold=round(1 - (npass + nw) / len(o), 4),
                    mean_pages_to_pass=round(sum(p for r, p in o if r == 'PASS') / npass, 1) if npass else None,
                    mean_pages_to_worse=round(sum(p for r, p in o if r == 'WORSE') / nw, 1) if nw else None,
                    mean_pages_any=round(sum(p for _, p in o) / len(o), 1))
    return s


def sim(reps):
    rng = random.Random(1783)
    refs, phis = [0.95, 0.90, 0.80, 0.70], [0.0, 0.13, 0.30, 0.45]
    gaps = {'boundary': M + 0.01, 'tie': 0.0, 'worse': 0.15}
    grid = []
    for pr in refs:
        for phi in phis:
            for g, gap in gaps.items():
                pc = pr - gap
                p11, p10, p01, _ = SS.joint(pr, pc, phi)        # (both, cand only, ref only, neither)
                outs = []
                for _ in range(reps):
                    path = []
                    for _ in range(CAP):
                        u = rng.random()
                        path.append(1 if p11 <= u < p11 + p10 else -1 if p11 + p10 <= u < p11 + p10 + p01 else 0)
                    outs.append(run_path(path))
                grid.append(dict(ref=pr, phi=phi, truth=g, cand=round(pc, 3), arms=summarize(outs)))
                sys.stderr.write(f"{pr} {phi} {g} " + ' '.join(f"{k}:{grid[-1]['arms'][k]['p_pass']}" for k in ARMS) + '\n')
    agg = {}
    for k in ARMS:
        b = [r['arms'][k] for r in grid if r['truth'] == 'boundary']
        t = [r['arms'][k] for r in grid if r['truth'] == 'tie']
        w = [r['arms'][k] for r in grid if r['truth'] == 'worse']
        agg[k] = dict(false_switch_max=max(x['p_pass'] for x in b), false_switch_mean=round(sum(x['p_pass'] for x in b) / len(b), 4),
                      tie_pass_mean=round(sum(x['p_pass'] for x in t) / len(t), 4),
                      tie_pages_to_pass_mean=round(sum(x['mean_pages_to_pass'] or 0 for x in t) / len(t), 1),
                      tie_pages_any_mean=round(sum(x['mean_pages_any'] for x in t) / len(t), 1),
                      tie_hold_mean=round(sum(x['p_hold'] for x in t) / len(t), 4),
                      worse_correct_mean=round(sum(x['p_worse'] for x in w) / len(w), 4),
                      worse_false_pass_max=max(x['p_pass'] for x in w),
                      worse_pages_any_mean=round(sum(x['mean_pages_any'] for x in w) / len(w), 1),
                      worse_hold_mean=round(sum(x['p_hold'] for x in w) / len(w), 4))
    return dict(margin=M, reps=reps, start=START, cap=CAP, night=NIGHT, aggregate=agg, grid=grid)


def tables():
    P = json.load(open(os.path.join(RT, 'rules.json')))
    out = []
    for cell in P['cells']:
        for pe in cell.get('paired', []):
            try: c = json.load(open(os.path.join(HERE, '..', '..', '..', pe['score'])))['cells'][pe['cell']].get('paired', {}).get(pe['pair'])
            except (FileNotFoundError, KeyError): c = None
            if not c or not c.get('n'): continue   # a pair named in rules.json with no counts in its score file
            out.append(dict(source='rules.json', cell=cell['id'], routes=pe['routes'], **{k: c[k] for k in ('n', 'books', 'both', 'a_only', 'b_only', 'neither')}))
    pp = json.load(open(os.path.join(RT, 'production-pairs.json')))
    for cid, v in pp['cells'].items():
        for c in v['paired'].values():
            out.append(dict(source='production-pairs', cell=cid, routes=c['routes'], **{k: c[k] for k in ('n', 'books', 'both', 'a_only', 'b_only', 'neither')}))
    return out


def replay(orders):
    rng = random.Random(1783)
    res = []
    for t in tables():
        acc_a, acc_b = t['both'] + t['a_only'], t['both'] + t['b_only']
        ref_is_a = acc_a >= acc_b
        cand_only, ref_only = (t['b_only'], t['a_only']) if ref_is_a else (t['a_only'], t['b_only'])
        pages = [1] * cand_only + [-1] * ref_only + [0] * (t['n'] - cand_only - ref_only)
        outs = []
        for _ in range(orders):
            rng.shuffle(pages)
            outs.append(run_path(list(pages), every_page_b=False))
        s = {k: {o: round(sum(1 for x in outs if x[k][0] == o) / orders, 3) for o in ('PASS', 'WORSE', 'HOLD')} for k in ('a', 'a90', 'b', 'c')}
        res.append(dict(t, reference=t['routes'][0 if ref_is_a else 1], candidate=t['routes'][1 if ref_is_a else 0],
                        acc_ref=round(max(acc_a, acc_b) / t['n'], 3), acc_cand=round(min(acc_a, acc_b) / t['n'], 3), arms=s))
    return res


if __name__ == '__main__':
    if sys.argv[1] == 'sim': print(json.dumps(sim(int(arg('--reps', 4000))), indent=1))
    elif sys.argv[1] == 'replay': print(json.dumps(replay(int(arg('--orders', 1000))), indent=1))
