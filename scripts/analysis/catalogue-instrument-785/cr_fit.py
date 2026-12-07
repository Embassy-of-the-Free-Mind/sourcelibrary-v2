"""#785 step 5: three-source capture-recapture per language (log-linear, pairwise dependence terms, AIC), beside the
two-source Chapman figure from #783/#784.

Sources: A = first web instrument (Gemini/agy), B = second web instrument (Claude), C = catalogue lookup (this issue).
Only verified positives enter the tables (final == 'translated' after the Opus checks), so false positives are already
removed; what capture-recapture estimates is the positives that all three missed.

Models (Fienberg 1972; Cormack 1989): Poisson GLM on the 7 observed cells, log mu = b0 + main effects + chosen
pairwise terms; the unobserved cell is exp(b0). The eight hierarchical models without the three-way term are fitted and
ranked by AIC. The saturated pairwise model [AB,AC,BC] has zero residual df and is reported but not selected unless
it is the only finite one. Intervals: non-parametric bootstrap over the language's works (B reps, the AIC-best model
re-selected by AIC each time), as #783 did for its two-source figure; plus a profile-likelihood interval for the
missed count given the sample (Cormack 1992), which carries no sampling error.

Latin: the n=1,000 was drawn in two strata defined by a translation_catalogs title match ('translated' 300 of 6,744,
'gap' 700 of 158,737), so the catalogue instrument is fitted within each stratum and the share is the pool-weighted sum.

PRIOR ART: scripts/analysis/translation-share-two-instrument.mjs (#783) — two-source Chapman + bootstrap; reused for
the comparison figure and the bootstrap shape. No three-source fit exists in the repo (git grep loglinear / log-linear).

Usage: python3 -I cr_fit.py <works.jsonl> <out.json> [--reps 2000] [--class any|N]
works.jsonl rows: {key, lang, stratum?, final: translated|not_found|unsure, origin, A, B, C}
"""
import json, sys, math, random
from collections import defaultdict

WORKS, OUT = sys.argv[1], sys.argv[2]
REPS = int(sys.argv[sys.argv.index('--reps') + 1]) if '--reps' in sys.argv else 2000
CLS = sys.argv[sys.argv.index('--class') + 1] if '--class' in sys.argv else 'any'
POOLS = {'german': 221931, 'french': 124168, 'italian': 68819, 'spanish': 59582, 'dutch': 74378,
         ('latin', 'translated'): 6744, ('latin', 'gap'): 158737}
CELLS = [(a, b, c) for a in (0, 1) for b in (0, 1) for c in (0, 1) if a or b or c]
TERMS = {'AB': (0, 1), 'AC': (0, 2), 'BC': (1, 2)}
MODELS = [[], ['AB'], ['AC'], ['BC'], ['AB', 'AC'], ['AB', 'BC'], ['AC', 'BC'], ['AB', 'AC', 'BC']]
name = lambda m: '[' + ','.join(['A', 'B', 'C'] if not m else [*m, *[x for x in 'ABC' if not any(x in t for t in m)]]) + ']'

def solve(M, v):
    n = len(v); M = [row[:] + [v[i]] for i, row in enumerate(M)]
    for i in range(n):
        p = max(range(i, n), key=lambda r: abs(M[r][i]))
        if abs(M[p][i]) < 1e-12: return None
        M[i], M[p] = M[p], M[i]
        for r in range(n):
            if r != i:
                f = M[r][i] / M[i][i]
                for c in range(i, n + 1): M[r][c] -= f * M[i][c]
    return [M[i][n] / M[i][i] for i in range(n)]

def design(model):
    X = []
    for cell in CELLS:
        row = [1.0, cell[0], cell[1], cell[2]] + [cell[i] * cell[j] for t in model for (i, j) in [TERMS[t]]]
        X.append([float(x) for x in row])
    return X

def fit(counts, model):
    """Poisson IRLS. Returns dict(N0, loglik, k, aic, ok) or ok=False when the MLE diverges (a zero cell)."""
    X = design(model); y = [counts[c] for c in CELLS]; k = len(X[0])
    if k > len(CELLS): return {'ok': False}
    beta = [math.log(max(sum(y) / len(y), 0.5))] + [0.0] * (k - 1)
    for it in range(200):
        eta = [sum(b * x for b, x in zip(beta, row)) for row in X]
        if max(eta) > 30 or min(eta) < -30: return {'ok': False}
        mu = [math.exp(e) for e in eta]
        z = [e + (yy - m) / m for e, yy, m in zip(eta, y, mu)]
        XtWX = [[sum(X[r][i] * mu[r] * X[r][j] for r in range(len(X))) for j in range(k)] for i in range(k)]
        XtWz = [sum(X[r][i] * mu[r] * z[r] for r in range(len(X))) for i in range(k)]
        nb = solve(XtWX, XtWz)
        if nb is None: return {'ok': False}
        if max(abs(a - b) for a, b in zip(nb, beta)) < 1e-9: beta = nb; break
        beta = nb
    else:
        return {'ok': False}
    if beta[0] > 12: return {'ok': False}
    mu = [math.exp(sum(b * x for b, x in zip(beta, row))) for row in X]
    ll = sum(yy * math.log(m) - m - math.lgamma(yy + 1) for yy, m in zip(y, mu))
    return {'ok': True, 'N0': math.exp(beta[0]), 'loglik': ll, 'k': k, 'df': len(CELLS) - k, 'aic': 2 * k - 2 * ll}

def loglik8(counts, model, z):
    """Poisson log-likelihood of the model on all 8 cells with the unobserved cell set to z (Cormack 1992)."""
    X = [[1.0, 0.0, 0.0, 0.0] + [0.0] * len(model)] + design(model)
    y = [z] + [counts[c] for c in CELLS]; k = len(X[0])
    beta = [math.log(max(sum(y) / len(y), 0.5))] + [0.0] * (k - 1)
    for it in range(300):
        eta = [sum(b * x for b, x in zip(beta, row)) for row in X]
        if min(eta) < -40: break
        mu = [math.exp(e) for e in eta]
        zz = [e + (yy - m) / m for e, yy, m in zip(eta, y, mu)]
        nb = solve([[sum(X[r][i] * mu[r] * X[r][j] for r in range(8)) for j in range(k)] for i in range(k)],
                   [sum(X[r][i] * mu[r] * zz[r] for r in range(8)) for i in range(k)])
        if nb is None: return None
        done = max(abs(a - b) for a, b in zip(nb, beta)) < 1e-10; beta = nb
        if done: break
    mu = [math.exp(sum(b * x for b, x in zip(beta, row))) for row in X]
    return sum((yy * math.log(m) if yy > 0 else 0.0) - m - math.lgamma(yy + 1) for yy, m in zip(y, mu))

def profile_ci(counts, model, n0hat, crit=3.841, cap=100000):
    """95% profile-likelihood interval for the unobserved count: {z : 2(l(n0hat) - l(z)) <= crit}. 'hi' None = unbounded
    below cap (the data do not bound the estimate from above)."""
    lmax = loglik8(counts, model, n0hat)
    if lmax is None: return None
    g = lambda z: 2 * (lmax - (loglik8(counts, model, z) or -1e18)) - crit
    lo = 0.0
    if g(0.0) > 0:
        a, b = 0.0, n0hat
        for _ in range(60):
            m = (a + b) / 2; a, b = (m, b) if g(m) > 0 else (a, m)
        lo = b
    b = max(1.0, n0hat * 2 + 5)
    while g(b) <= 0:
        b *= 2
        if b > cap: return {'lo': lo, 'hi': None}
    a = n0hat
    for _ in range(60):
        m = (a + b) / 2; a, b = (m, b) if g(m) <= 0 else (a, m)
    return {'lo': lo, 'hi': a}

def tables(rows, sel):
    c = defaultdict(int)
    for r in rows:
        k = (int(r['A']), int(r['B']), int(r['C']))
        # a positive none of the three captured (found by #783's title propagation or a recall read) has no cell
        if r['final'] == 'translated' and sel(r) and any(k): c[k] += 1
    return c

def chapman(c):
    n1 = sum(v for k, v in c.items() if k[0]); n2 = sum(v for k, v in c.items() if k[1])
    m = sum(v for k, v in c.items() if k[0] and k[1]); obs_ab = sum(v for k, v in c.items() if k[0] or k[1])
    return (n1 + 1) * (n2 + 1) / (m + 1) - 1, obs_ab

def best(c):
    fits = []
    for m in MODELS:
        f = fit(c, m)
        if f['ok']: fits.append({'model': name(m), 'terms': m, **f})
    pick = [f for f in fits if f['df'] > 0] or fits
    if not pick: return None, fits
    b = min(pick, key=lambda f: f['aic'])
    amin = b['aic']
    wsum = sum(math.exp(-(f['aic'] - amin) / 2) for f in pick)
    for f in fits: f['aic_weight'] = math.exp(-(f['aic'] - amin) / 2) / wsum if f in pick else None
    return b, fits

def q(xs, p):
    s = sorted(xs); return s[min(len(s) - 1, int(p * len(s)))] if s else None

def estimate(rows, sel, pool, rng):
    """rows = well-posed works of one language (or stratum)."""
    n = len(rows); c = tables(rows, sel); obs = sum(c.values())
    b, fits = best(c)
    ch, obs_ab = chapman(c)
    out = {'n': n, 'pool': pool, 'cells': {''.join(map(str, k)): c.get(k, 0) for k in CELLS}, 'observed': obs,
           'observed_web': obs_ab, 'catalogue_only': c.get((0, 0, 1), 0), 'catalogue_captures': sum(v for k, v in c.items() if k[2]),
           'chapman_AB': ch, 'models': [{k: f[k] for k in ('model', 'k', 'df', 'loglik', 'aic', 'aic_weight', 'N0')} for f in fits]}
    if b:
        out['best'] = {'model': b['model'], 'N': obs + b['N0'], 'N0': b['N0']}
    # bootstrap: resample works, refit the chosen model and the Chapman figure
    bs3, bs2, bso, bsa = [], [], [], []
    terms = b['terms'] if b else None
    for _ in range(REPS):
        x = [rows[rng.randrange(n)] for _ in range(n)]
        cc = tables(x, sel); o = sum(cc.values())
        bso.append(o / n)
        h, _ = chapman(cc); bs2.append(h / n)
        if terms is not None:
            f = fit(cc, terms)
            bs3.append((o + f['N0']) / n if f['ok'] else float('inf'))
            # model re-selected by AIC in every resample (model uncertainty included; no divergent rep)
            bb, _ = best(cc)
            bsa.append((o + bb['N0']) / n if bb else float('inf'))
    out['share_observed'] = {'p': obs / n, 'lo': q(bso, .025), 'hi': q(bso, .975)}
    out['share_chapman_AB'] = {'p': ch / n, 'lo': q(bs2, .025), 'hi': q(bs2, .975)}
    if b:
        pci = profile_ci(c, b['terms'], b['N0'])
        out['share_3source'] = {'p': (obs + b['N0']) / n,
                                # reported interval: bootstrap over works with the model re-selected by AIC each time
                                'lo': q(bsa, .025), 'hi': q(bsa, .975),
                                # the chosen model held fixed (a diverged rep counts as unbounded)
                                'fixed_lo': q(bs3, .025), 'fixed_hi': q(bs3, .975), 'fixed_diverged_reps': sum(1 for v in bs3 if v == float('inf'))}
        # profile-likelihood interval for the missed count alone, given this sample (Cormack 1992); hi None = unbounded
        out['missed_profile'] = {'N0': b['N0'], 'lo': pci['lo'] if pci else None, 'hi': pci['hi'] if pci else None}
        out['sens_C'] = out['catalogue_captures'] / (obs + b['N0']) if obs + b['N0'] else None
        out['sens_A'] = sum(v for k, v in c.items() if k[0]) / (obs + b['N0']) if obs + b['N0'] else None
        out['sens_B'] = sum(v for k, v in c.items() if k[1]) / (obs + b['N0']) if obs + b['N0'] else None
    return out

def main():
    rng = random.Random(785)
    rows = [json.loads(l) for l in open(WORKS)]
    sel = (lambda r: r.get('origin') == 'N') if CLS == 'N' else (lambda r: True)
    res = {'class': CLS, 'reps': REPS, 'per_language': {}}
    by = defaultdict(list)
    # a work the second web instrument never read (B is None: in German, French and Dutch #783 did not send part
    # of the periodical issues to Claude) has no B history, so it cannot sit in a three-way table; it is left out and counted
    res['b_unread'] = defaultdict(lambda: {'n': 0, 'positives': 0})
    for r in rows:
        if r['final'] not in ('translated', 'not_found'): continue
        if r['B'] is None:
            res['b_unread'][r['lang']]['n'] += 1; res['b_unread'][r['lang']]['positives'] += r['final'] == 'translated'
            continue
        by[r['lang']].append(r)
    for L, rs in sorted(by.items()):
        if L == 'latin':
            st = {}
            for s in ('translated', 'gap'):
                st[s] = estimate([r for r in rs if r['stratum'] == s], sel, POOLS[('latin', s)], rng)
            comb = {}
            for key in ('share_observed', 'share_chapman_AB', 'share_3source'):
                if all(key in st[s] for s in st):
                    tot = sum(POOLS[('latin', s)] for s in st)
                    # the strata's bootstrap draws are independent: combine the pool-weighted point; interval from the
                    # pool-weighted endpoints is conservative (it assumes the two strata's extremes coincide)
                    comb[key] = {k: (None if any(st[s][key][k] is None for s in st) else sum(st[s][key][k] * POOLS[('latin', s)] for s in st) / tot)
                                 for k in ('p', 'lo', 'hi')}
            res['per_language'][L] = {'strata': st, 'combined': comb, 'pool': sum(POOLS[('latin', s)] for s in ('translated', 'gap'))}
        else:
            res['per_language'][L] = estimate(rs, sel, POOLS.get(L), rng)
    json.dump(res, open(OUT, 'w'), indent=1, default=str)
    for L, o in res['per_language'].items():
        for tag, e in ([('', o)] if 'strata' not in o else [(f'/{s}', v) for s, v in o['strata'].items()]):
            b = e.get('best', {})
            f3 = e.get('share_3source', {})
            print(f"{L}{tag}: n {e['n']} obs {e['observed']} (web {e['observed_web']}, cat-only {e['catalogue_only']}, cat {e['catalogue_captures']}) cells {e['cells']} "
                  f"| chapman {100*e['share_chapman_AB']['p']:.2f}% [{100*e['share_chapman_AB']['lo']:.2f}-{100*e['share_chapman_AB']['hi']:.2f}] "
                  f"| 3src {b.get('model')} {100*f3.get('p', float('nan')):.2f}% [{100*(f3.get('lo') or float('nan')):.2f}-{100*(f3.get('hi') or float('nan')):.2f}]")

if __name__ == '__main__': main()
