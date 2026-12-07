#!/usr/bin/env python3
# PRIOR ART: scripts/eval/mss-thinking-6544/score.py (`fold`, `reads`, `text_of`, `clean_lite`, EXCLUDE_A) and
# replicate-6547/textmetrics.py (`lev`) are imported unchanged, so the gold CER here is #6544's `cd`/`cl` letter CER.
# replicate-6547/disagree.py finds disputed SPANS between two reads; it gives no per-reader error. Nothing in
# scripts/eval/lib solves the pairwise-disagreement system (#1770 prereg).
"""Method B of #1770: reader error from pairwise disagreement (three-cornered hat; Gray & Allan 1974;
Platanios, Blum & Mitchell 2014). If errors fall in different places, d(r,s) ~ e_r + e_s.

  python3 method_b.py gold  --root $JOB_SCRATCH/arch/mss-thinking-6544 --out results/method-b-gold.json
No `apply` mode: the prereg allowed one only after `gold` passed, and it failed (2026-12-03 record).
"""
import argparse, collections, itertools, json, os, random, statistics, sys

HERE = os.path.dirname(os.path.abspath(__file__))
EVAL = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(EVAL, 'mss-thinking-6544'))
from score import fold, reads, EXCLUDE_A, load  # noqa: E402
from textmetrics import lev  # noqa: E402

READERS = ['lite', 'f38l', 'f38h', 'pro', 'opus']


def letters(t):
    return fold(t).replace(' ', '')


def solve(A, b):
    n = len(A)
    M = [row[:] + [b[i]] for i, row in enumerate(A)]
    for c in range(n):
        p = max(range(c, n), key=lambda r: abs(M[r][c]))
        if abs(M[p][c]) < 1e-12:
            return None
        M[c], M[p] = M[p], M[c]
        for r in range(n):
            if r != c:
                f = M[r][c] / M[c][c]
                M[r] = [x - f * y for x, y in zip(M[r], M[c])]
    return [M[i][n] / M[i][i] for i in range(n)]


def nnls_pairs(R, d):
    """min sum_(r<s) (d[r,s] - e_r - e_s)^2, e >= 0, by enumerating the free set (k <= 6 readers)."""
    k = len(R); pairs = list(itertools.combinations(range(k), 2))
    best = None
    for mask in range(1, 1 << k):
        free = [i for i in range(k) if mask >> i & 1]
        A = [[0.0] * len(free) for _ in free]; b = [0.0] * len(free)
        for (i, j) in pairs:
            row = [1.0 if f in (i, j) else 0.0 for f in free]
            y = d[(R[i], R[j])]
            for a in range(len(free)):
                b[a] += row[a] * y
                for c in range(len(free)):
                    A[a][c] += row[a] * row[c]
        x = solve(A, b)
        if x is None or min(x) < 0:
            continue
        e = [0.0] * k
        for f, v in zip(free, x):
            e[f] = v
        sse = sum((d[(R[i], R[j])] - e[i] - e[j]) ** 2 for i, j in pairs)
        if best is None or sse < best[0] - 1e-15:
            best = (sse, e)
    sse, e = best
    return {R[i]: e[i] for i in range(k)}, sse


def triads(R, d):
    out = collections.defaultdict(list)
    for a, b, c in itertools.combinations(R, 3):
        for x, y, z in ((a, b, c), (b, a, c), (c, a, b)):
            out[x].append((d[(x, y) if (x, y) in d else (y, x)] + d[(x, z) if (x, z) in d else (z, x)] - d[(y, z) if (y, z) in d else (z, y)]) / 2)
    return {r: [min(v), max(v)] for r, v in out.items()}


def page_stats(texts, R, ref=None):
    """texts: {reader: text} for one page. Returns lev between every pair, L (median length), gold dist/len."""
    L = {r: letters(texts[r]) for r in R}
    s = {'L': statistics.median(len(L[r]) for r in R), 'pair': {}}
    for r, q in itertools.combinations(R, 2):
        s['pair'][(r, q)] = lev(L[r], L[q])
    if ref is not None:
        rf = letters(ref)
        s['gold'] = {r: lev(L[r], rf) for r in R}; s['reflen'] = len(rf)
    return s


def estimate(stats, R):
    den = sum(s['L'] for s in stats)
    d = {}
    for r, q in itertools.combinations(R, 2):
        d[(r, q)] = sum(s['pair'][(r, q)] for s in stats) / den
    e, sse = nnls_pairs(R, d)
    out = {'est': e, 'sse': sse, 'd': {f'{a}~{b}': v for (a, b), v in d.items()}, 'triads': triads(R, d)}
    if stats and 'gold' in stats[0]:
        rl = sum(s['reflen'] for s in stats)
        out['gold'] = {r: sum(s['gold'][r] for s in stats) / rl for r in R}
        out['len_ratio'] = den / rl
    return out


def kendall(a, b, R):
    conc = disc = 0
    for x, y in itertools.combinations(R, 2):
        s = (a[x] - a[y]) * (b[x] - b[y])
        conc += s > 0; disc += s < 0
    n = len(R) * (len(R) - 1) / 2
    return (conc - disc) / n, disc


def close(est, gold):
    return abs(est - gold) <= max(0.02, 0.25 * gold)


def boot(stats, cl, R, B=2000, seed=1770):
    by = collections.defaultdict(list)
    for s, c in zip(stats, cl):
        by[c].append(s)
    keys = list(by); rng = random.Random(seed); draws = collections.defaultdict(list); gd = collections.defaultdict(list)
    for _ in range(B):
        ss = [s for _ in keys for s in by[keys[rng.randrange(len(keys))]]]
        r = estimate(ss, R)
        for k, v in r['est'].items():
            draws[k].append(v)
            if 'gold' in r:
                gd[k].append(r['est'][k] - r['gold'][k])
    q = lambda v: [round(sorted(v)[int(0.025 * len(v))], 4), round(sorted(v)[int(0.975 * len(v)) - 1], 4)]
    return {k: q(v) for k, v in draws.items()}, ({k: q(v) for k, v in gd.items()} if gd else None)


def rounded(x):
    if isinstance(x, dict):
        return {k: rounded(v) for k, v in x.items()}
    if isinstance(x, list):
        return [rounded(v) for v in x]
    return round(x, 4) if isinstance(x, float) else x


def setA(root):
    P = [json.loads(l) for l in open(os.path.join(root, 'setA', 'pages.jsonl'), encoding='utf-8') if l.strip()]
    uids = [r['uid'] for r in P if r['uid'] not in EXCLUDE_A]
    T = {}; F = {}
    for a in READERS:
        T[a], F[a], _ = reads(a, load(os.path.join(root, 'setA', 'out', f'{a}.jsonl')), uids)
    keep = [u for u in uids if all(u in T[a] for a in READERS)]
    meta = {r['uid']: r for r in P}
    return keep, T, F, meta, uids


def gold_mode(a):
    keep, T, F, meta, uids = setA(a.root)
    stats = [page_stats({r: T[r][u] for r in READERS}, READERS, meta[u]['gt']) for u in keep]
    work = [meta[u]['dataset'] + '/' + meta[u]['work'] for u in keep]
    grp = [meta[u]['dataset'] for u in keep]
    rep = {'pages_scored_oct': len(uids), 'pages_all_five_read': len(keep), 'failed_reads': F, 'works': len(set(work)), 'readers': READERS}
    allr = estimate(stats, READERS)
    ci, dci = boot(stats, work, READERS, a.boot)
    tau, disc = kendall(allr['est'], allr['gold'], READERS)
    allr.update({'ci': ci, 'err_ci': dci, 'kendall_tau': tau, 'discordant_pairs': disc,
                 'close': {r: close(allr['est'][r], allr['gold'][r]) for r in READERS}})
    rep['pooled'] = allr
    rep['strata'] = {}
    for g in sorted(set(grp)):
        st = [s for s, x in zip(stats, grp) if x == g]; wk = [w for w, x in zip(work, grp) if x == g]
        r = estimate(st, READERS)
        r['ci'], r['err_ci'] = boot(st, wk, READERS, a.boot)
        r['n_pages'] = len(st); r['n_works'] = len(set(wk))
        r['close'] = {x: close(r['est'][x], r['gold'][x]) for x in READERS}
        r['kendall_tau'], r['discordant_pairs'] = kendall(r['est'], r['gold'], READERS)
        rep['strata'][g] = r
    bar1 = all(allr['close'].values()) and tau >= 0.8
    nstr = sum(all(r['close'].values()) for r in rep['strata'].values())
    rep['bar'] = {'pooled_close_all': all(allr['close'].values()), 'pooled_tau_ok': tau >= 0.8, 'strata_passing': nstr, 'strata': len(rep['strata']),
                  'pass': bar1 and nstr >= 3}
    rep['verdict'] = 'PASS' if rep['bar']['pass'] else 'FAIL'
    json.dump(rounded(rep), open(a.out, 'w'), indent=1)
    pc = lambda x: f'{100 * x:5.1f}'
    print(f"pages {len(keep)} of {len(uids)}, works {len(set(work))}")
    for name, r in [('POOLED', allr)] + list(rep['strata'].items()):
        print(f"== {name} tau {r['kendall_tau']:.2f} len_ratio {r['len_ratio']:.3f} sse {r['sse']:.2e}")
        for x in READERS:
            print(f"   {x:5s} est {pc(r['est'][x])} [{pc(r['ci'][x][0])},{pc(r['ci'][x][1])}] gold {pc(r['gold'][x])} triads {pc(r['triads'][x][0])}..{pc(r['triads'][x][1])} {'ok' if r['close'][x] else 'MISS'}")
    print('VERDICT', rep['verdict'], rep['bar'])


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('mode', choices=['gold'])
    ap.add_argument('--root', required=True)
    ap.add_argument('--boot', type=int, default=2000)
    ap.add_argument('--out', required=True)
    a = ap.parse_args()
    gold_mode(a)
