#!/usr/bin/env python3
# PRIOR ART: scripts/eval/estimator/heldout/heldout.py (#7878) — partially pooled logit over ROUTE k/n, no page, judge or
# repeat level; scripts/eval/estimator/pooled-quality/fit.py (#6557) — page verdicts with a book effect, page level not
# identifiable then, no route. Neither splits page, book, judge and repeat or gives a test design; this does (PREREG.md).
"""router-noise (#1782) part 1: variance components of page verdicts and the decision study for a two-route test.
Run with a Python that has numpy and scipy (on gex45: /root/pz/venv/bin/python):
  python scripts/eval/router-noise-1782/gstudy.py            -> $JOB_SCRATCH/router-noise/gstudy.json and stdout
Reads $JOB_SCRATCH/router-noise/frame.jsonl.gz (frame.py). Preregistered in PREREG.md before any of this ran.
"""
import gzip, json, os, math, hashlib, collections as C
import numpy as np
from scipy import optimize
from scipy.special import expit, log_expit, logsumexp

S = os.path.join(os.environ.get('JOB_SCRATCH', '/tmp'), 'router-noise')
RNG = np.random.default_rng(1782)
NBOOT = 1000
GROUPS = {'T': ('router-test',), 'Q': ('qa-pfc-uniform', 'qa-pfc-risk', 'qa-pfc-repeat', 'qa-pfc-other', 'qa-other'),
          'Q-uniform': ('qa-pfc-uniform',), 'L': ('live-sampler',)}
JUDGE_USD, CAND_USD = 0.117, 0.02


def load():
    X = [json.loads(l) for l in gzip.open(f'{S}/frame.jsonl.gz')]
    X.sort(key=lambda x: (str(x['at']), x['id']))
    return X


def first_per_text(rows):
    seen, out = set(), []
    for x in rows:
        # a verdict is one judged text of one route: arms can share a page-level hash, and a row with no hash is its own text
        k = (x['page'], x['text'] or x['id'], x['task'], x['route'])
        if k in seen: continue
        seen.add(k); out.append(x)
    return out


# ---------------- nested ANOVA (Henderson I) from book-level sufficient statistics ----------------
def book_stats(rows, val):
    """rows -> arrays per book: cell index, n, sum, sumsq."""
    g = C.OrderedDict()
    for x in rows:
        v = val(x)
        if v is None: continue
        k = (x['cell'], x['book'])
        s = g.setdefault(k, [0, 0.0, 0.0]); s[0] += 1; s[1] += v; s[2] += v * v
    if len(g) < 3: return np.zeros(0, int), np.zeros(0), np.zeros(0), np.zeros(0), np.zeros(0, int)
    cells = {c: i for i, c in enumerate(sorted({k[0] for k in g}))}
    bk = {b: i for i, b in enumerate(sorted({str(k[1]) for k in g}))}
    cid = np.array([cells[k[0]] for k in g]); arr = np.array(list(g.values()), float)
    # a "book" in the ANOVA is a book within a cell; bid is the real book, the bootstrap's resampling unit
    return cid, arr[:, 0], arr[:, 1], arr[:, 2], np.array([bk[str(k[1])] for k in g])


def nested(cid, n, s, ss):
    """cell > book > obs. Returns dict of sigma2 cell, book, within, and the mean."""
    N = n.sum(); a = len(np.unique(cid)); nb = len(n)
    if nb < 3 or N - nb < 2: return None
    Ni = np.bincount(cid, n); Si = np.bincount(cid, s); keep = Ni > 0
    ybar = s.sum() / N; yi = np.where(keep, Si / np.where(keep, Ni, 1), 0)
    yb = s / n
    SSW = (ss - s * s / n).sum(); dfW = N - nb
    SSB = (n * (yb - yi[cid]) ** 2).sum(); dfB = nb - a
    SSA = (Ni[keep] * (yi[keep] - ybar) ** 2).sum(); dfA = a - 1
    MSW = SSW / dfW
    n2_in_cell = np.bincount(cid, n * n)
    n0 = (N - (n2_in_cell[keep] / Ni[keep]).sum()) / dfB if dfB > 0 else np.nan
    sb = (SSB / dfB - MSW) / n0 if dfB > 0 else np.nan
    if dfA > 0:
        n0p = ((n2_in_cell[keep] / Ni[keep]).sum() - (n * n).sum() / N) / dfA
        n0pp = (N - (Ni[keep] ** 2).sum() / N) / dfA
        sa = (SSA / dfA - MSW - n0p * sb) / n0pp
    else:
        sa = np.nan
    return dict(cell=sa, book=sb, within=MSW, mean=ybar, N=int(N), books=int(nb), cells=int(a))


def boot(cid, n, s, ss, bid, fn, reps=NBOOT):
    """Cluster bootstrap: resample REAL books (bid) with replacement and keep all of each book's groups, so two cells
    or two route pairs of one book are never counted as independent (#1806 read)."""
    members = C.defaultdict(list)
    for j, b in enumerate(bid): members[b].append(j)
    ub = np.array(sorted(members)); idx = [np.array(members[b]) for b in ub]
    out = []
    for _ in range(reps):
        pick = RNG.integers(0, len(ub), len(ub))
        i = np.concatenate([idx[p] for p in pick])
        r = fn(cid[i], n[i], s[i], ss[i])
        if r: out.append(r)
    return out


def with_books(est, bid):
    if est: est['distinct_books'] = int(len(np.unique(bid)))
    return est


def ci(vals, lo=5, hi=95):
    v = np.array([x for x in vals if x is not None and np.isfinite(x)])
    return [round(float(np.percentile(v, lo)), 5), round(float(np.percentile(v, hi)), 5)] if len(v) > 10 else None


# ---------------- repeat, judge and engine-run levels ----------------
def repeat_level(rows, same_instrument=True):
    """Same page text, same judge (and instrument version unless same_instrument=False), more than once: mean within-group variance (n-1 divisor). Per book for bootstrap."""
    g = C.defaultdict(list)
    for x in rows:
        if x['text']: g[(x['page'], x['text'], x['task'], x['route'], x['judge'], x['instrument'] if same_instrument else '')].append(x)
    per = []
    for v in g.values():
        if len(v) < 2: continue
        y = np.array([x['y'] for x in v], float)
        per.append((v[0]['book'], y.var(ddof=1), int(y.min() != y.max())))
    return per


def judge_level(rows):
    g = C.defaultdict(dict)
    for x in rows:
        if x['text']: g[(x['page'], x['text'], x['task'], x['route'])].setdefault(x['judge'], x['y'])
    return [(k, v['opus'], v['opus-agy-high']) for k, v in g.items() if 'opus' in v and 'opus-agy-high' in v]


def engine_run_level(rows):
    g = C.defaultdict(dict)
    for x in rows:
        if x['route'] and x['text']: g[(x['page'], x['task'], x['route'])].setdefault(x['text'], x['y'])
    return [list(v.values())[:2] for v in g.values() if len(v) >= 2]


def kappa(a, b):
    a, b = np.array(a), np.array(b)
    po = (a == b).mean(); pa, pb = a.mean(), b.mean(); pe = pa * pb + (1 - pa) * (1 - pb)
    return (po - pe) / (1 - pe) if pe < 1 else float('nan')


# ---------------- route x book interaction from pages judged under two routes ----------------
def route_pairs(rows):
    g = C.defaultdict(dict)
    for x in rows:
        if x['route']: g[(x['page'], x['task'])].setdefault(x['route'], (x['y'], x['book'], x['test'], x['text']))
    d = []
    for (page, task), rv in g.items():
        rs = sorted(rv)
        for i in range(len(rs)):
            for j in range(i + 1, len(rs)):
                (ya, b, ta, xa), (yb, _, tb, xb) = rv[rs[i]], rv[rs[j]]
                if xa and xa == xb: continue  # the same text under two names is a re-read, not a route comparison
                d.append(dict(key=(task, rs[i], rs[j]), book=b, page=page, d=ya - yb, task=task, test=ta if ta == tb else 'mixed'))
    return d


def one_pair_per_page(d):
    by = C.defaultdict(list)
    for x in d: by[x['page']].append(x)
    out = []
    for p in sorted(by):
        v = sorted(by[p], key=lambda x: x['key']); out.append(v[int(hashlib.sha256(f'1782|{p}'.encode()).hexdigest(), 16) % len(v)])
    return out


def interaction_report(d):
    """All pairs (pages with many arms weigh more), one random pair per page, and per test with >= 40 pages."""
    if not d: return None
    out = dict(all_pairs=interaction(d), one_pair_per_page=interaction(one_pair_per_page(d)),
               distinct_pages=len({x['page'] for x in d}), distinct_books=len({x['book'] for x in d}), by_test={})
    tc = C.Counter(x['test'] for x in d)
    out['pair_share_by_test'] = {t: round(c / len(d), 3) for t, c in tc.most_common(8)}
    for t in sorted(tc):
        sub = [x for x in d if x['test'] == t]
        if len({x['page'] for x in sub}) >= 40:
            r = interaction(one_pair_per_page(sub), 300)
            if r: out['by_test'][t] = {k: r[k] for k in ('rb', 'rp_meas', 'pages', 'distinct_books', 'ci90') if k in r}
    return out


def interaction(d, reps=NBOOT):
    """Centre d on its route pair; nested ANOVA book within pair. 2 s2_rb = (MSB - MSW)/n0, 2 s2_rp+meas = MSW."""
    if len(d) < 20: return None
    mu = C.defaultdict(list)
    for x in d: mu[x['key']].append(x['d'])
    mu = {k: np.mean(v) for k, v in mu.items()}
    g = C.OrderedDict()
    for x in d:
        k = (x['key'], x['book']); s = g.setdefault(k, [0, 0.0, 0.0]); v = x['d'] - mu[x['key']]
        s[0] += 1; s[1] += v; s[2] += v * v
    keys = sorted({k[0] for k in g}); ki = {k: i for i, k in enumerate(keys)}
    bk = {b: i for i, b in enumerate(sorted({str(k[1]) for k in g}))}
    bid = np.array([bk[str(k[1])] for k in g])
    cid = np.array([ki[k[0]] for k in g]); a = np.array(list(g.values()), float)
    n, s, ss = a[:, 0], a[:, 1], a[:, 2]

    def f(cid, n, s, ss):
        N, nb = n.sum(), len(n)
        if N - nb < 2: return None
        MSW = (ss - s * s / n).sum() / (N - nb)
        tot = (ss.sum() - s.sum() ** 2 / N) / (N - 1)
        n0 = (N - (n * n).sum() / N) / (nb - 1)
        MSB = (n * (s / n - s.sum() / N) ** 2).sum() / (nb - 1)
        return dict(rb=(MSB - MSW) / n0 / 2, rp_meas=MSW / 2, total=tot / 2, pages=int(N), books=int(nb),
                    pages_per_book=float(N / nb))
    est = f(cid, n, s, ss)
    if est is None: return None
    est['distinct_books'] = int(len(bk)); est['distinct_pages'] = len({x['page'] for x in d})
    bs = boot(cid, n, s, ss, bid, f, reps)
    est['ci90'] = {k: ci([b[k] for b in bs]) for k in ('rb', 'rp_meas', 'total')}
    est['pairs'] = len(keys)
    return est


# ---------------- logit: nested random intercepts by Gauss-Hermite ----------------
GH = {k: np.polynomial.hermite_e.hermegauss(k) for k in (9, 15)}


def logit_fit(rows):
    """rows: all verdicts (repeats kept). cell > book > page; returns sigmas on the logit scale and latent shares."""
    pages = C.defaultdict(lambda: [0, 0])
    for x in rows:
        if not x['route']: continue
        p = pages[(x['cell'], x['book'], x['page'])]; p[0] += 1; p[1] += x['y']
    types = sorted({tuple(v) for v in pages.values()}); ti = {t: i for i, t in enumerate(types)}
    books = C.OrderedDict()
    for (c, b, _), v in pages.items():
        books.setdefault((c, b), np.zeros(len(types)))[ti[tuple(v)]] += 1
    cells = sorted({k[0] for k in books}); ci_ = {c: i for i, c in enumerate(cells)}
    bcell = np.array([ci_[k[0]] for k in books]); cnt = np.array(list(books.values()))
    T = np.array(types, float); m, k = T[:, 0], T[:, 1]
    zc, wc = GH[15]; zb, wb = GH[15]; zu, wu = GH[9]
    lwc, lwb, lwu = (np.log(w / w.sum()) for w in (wc, wb, wu))

    def nll(th):
        mu, sc, sb, su = th[0], *np.exp(th[1:])
        eta = mu + sc * zc[:, None, None] + sb * zb[None, :, None] + su * zu[None, None, :]       # (15,15,9)
        lp, lq = log_expit(eta), log_expit(-eta)
        Lt = logsumexp(k[:, None, None, None] * lp + (m - k)[:, None, None, None] * lq + lwu, axis=-1)  # (T,15,15)
        Sb = cnt @ Lt.reshape(len(types), -1)                                                  # (B,225)
        Bb = logsumexp(Sb.reshape(-1, 15, 15) + lwb[None, None, :], axis=-1)                    # (B,15)
        Cc = np.zeros((len(cells), 15)); np.add.at(Cc, bcell, Bb)
        return -logsumexp(Cc + lwc, axis=-1).sum()
    ybar = sum(v[1] for v in pages.values()) / sum(v[0] for v in pages.values())
    th0 = np.array([math.log(ybar / (1 - ybar)), 0.0, 0.0, -0.5])
    r = optimize.minimize(nll, th0, method='Nelder-Mead', options=dict(maxiter=4000, xatol=1e-4, fatol=1e-4))
    th = r.x; h = 1e-3; H = np.zeros((4, 4))
    for i in range(4):
        for j in range(i, 4):
            e_i, e_j = np.eye(4)[i] * h, np.eye(4)[j] * h
            H[i, j] = H[j, i] = (nll(th + e_i + e_j) - nll(th + e_i - e_j) - nll(th - e_i + e_j) + nll(th - e_i - e_j)) / (4 * h * h)
    try: se = np.sqrt(np.clip(np.diag(np.linalg.inv(H)), 0, None))
    except np.linalg.LinAlgError: se = np.full(4, np.nan)
    sig = {n: float(np.exp(th[i])) for i, n in ((1, 'cell'), (2, 'book'), (3, 'page'))}
    ci90 = {n: [float(np.exp(th[i] - 1.645 * se[i])), float(np.exp(th[i] + 1.645 * se[i]))] for i, n in ((1, 'cell'), (2, 'book'), (3, 'page'))}
    tot = sum(v * v for v in sig.values()) + math.pi ** 2 / 3
    return dict(sigma=sig, sigma_ci90=ci90, latent_share={n: v * v / tot for n, v in sig.items()} | {'residual (incl. repeat)': (math.pi ** 2 / 3) / tot},
                mu=float(th[0]), nll=float(r.fun), converged=bool(r.success), cells=len(cells), books=len(books), pages=len(pages))


# ---------------- the decision study ----------------
def dstudy(v, delta, paired=True, book_cost_pages=0.0, pages=(1, 2, 3, 5, 10)):
    """v: dict of sigma2 rb, rp, judge, rep (+ book, page for unpaired). Cheapest design with delta/SE >= 2.80."""
    best = None
    for np_ in pages:
        for nj in (1, 2):
            for nr in (1, 2):
                per_item = 2 * (v['judge'] / nj + v['rep'] / (nj * nr))
                a = 2 * v['rb'] + (2 * (v['book'] + v['rb']) if not paired else 0) - (2 * v['rb'] if not paired else 0)
                if not paired: a = 2 * (v['book'] + v['rb'])
                b = 2 * (v['rp'] + (0 if paired else v['page'])) + per_item
                # SE^2 = a/nb + b/(nb np)  ->  nb = (a + b/np) / (delta/2.80)^2
                nb = math.ceil((a + b / np_) / (delta / 2.80) ** 2)
                if nb > 3000: continue
                judged = 2 * nb * np_ * nj * nr
                usd = judged * JUDGE_USD + 2 * nb * np_ * CAND_USD + nb * book_cost_pages * JUDGE_USD * 2
                d = dict(books=nb, pages_per_book=np_, judges=nj, repeats=nr, judged_pages=judged, usd=round(usd, 2),
                         se_points=round(100 * math.sqrt((a + b / np_) / nb), 2))
                if best is None or d['usd'] < best['usd']: best = d
    return best


def habit_se(v, paired=True, nb=30, np_=1):
    a = 2 * v['rb'] if paired else 2 * (v['book'] + v['rb'])
    b = 2 * (v['rp'] + (0 if paired else v['page'])) + 2 * (v['judge'] + v['rep'])
    se = math.sqrt((a + b / np_) / nb)
    return dict(books=nb, pages_per_book=np_, se_points=round(100 * se, 2), detectable_points=round(100 * 2.80 * se, 1))


def run():
    X = load()
    res = dict(generated_for='#1782', strata={})
    for gname, fams in GROUPS.items():
        for task in ('ocr', 'translation'):
            rows = [x for x in X if x['fam'] in fams and x['task'] == task]
            if len(rows) < 100: continue
            one = [x for x in first_per_text(rows) if x['route']]
            out = dict(items=len(rows), one_per_text=len(one))
            # accept
            for oname, val in (('accept', lambda x: x['y']),
                               ('defects_per_1000w', lambda x: 1000 * x['wsev'] / x['words'] if x['words'] and x['words'] >= 50 else None),
                               ('log1p_defects_per_1000w', lambda x: math.log1p(1000 * x['wsev'] / x['words']) if x['words'] and x['words'] >= 50 else None)):
                bst = book_stats(one, val)
                if len(bst[1]) < 30: continue
                est = with_books(nested(*bst[:4]), bst[4])
                if not est: continue
                bs = boot(*bst, nested)
                est['ci90'] = {k: ci([b[k] for b in bs]) for k in ('cell', 'book', 'within')}
                out[oname] = est
            for scr in ('print', 'manuscript'):
                sub = [x for x in one if x['script'] == scr]
                bst = book_stats(sub, lambda x: x['y'])
                if len(bst[1]) >= 100 and (est := with_books(nested(*bst[:4]), bst[4])):
                    bs = boot(*bst, nested, 300)
                    est['ci90'] = {k: ci([b[k] for b in bs]) for k in ('cell', 'book', 'within')}
                    out[f'accept_{scr}'] = est
            rep = repeat_level(rows)
            if rep:
                bk = np.array([r[1] for r in rep])
                bsr = [bk[RNG.integers(0, len(bk), len(bk))].mean() for _ in range(NBOOT)]
                out['repeat'] = dict(groups=len(rep), sigma2=float(bk.mean()), ci90=ci(bsr), disagree_share=float(np.mean([r[2] for r in rep])))
            rx = repeat_level(rows, same_instrument=False)
            if rx: out['repeat_any_instrument'] = dict(groups=len(rx), sigma2=float(np.mean([r[1] for r in rx])), disagree_share=float(np.mean([r[2] for r in rx])))
            jl = judge_level(rows)
            if jl:
                a = np.array([j[1] for j in jl]); b = np.array([j[2] for j in jl])
                half = (a - b) ** 2 / 2
                out['judge_pair'] = dict(pages=len(jl), half_msd=float(half.mean()), kappa=float(kappa(a, b)), agree=float((a == b).mean()),
                                         opus_minus_high=float(a.mean() - b.mean()),
                                         half_msd_ci90=ci([half[RNG.integers(0, len(half), len(half))].mean() for _ in range(NBOOT)]))
            er = engine_run_level(rows)
            if er:
                e = np.array([(p[0] - p[1]) ** 2 / 2 for p in er])
                out['engine_run'] = dict(pairs=len(er), half_msd=float(e.mean()), ci90=ci([e[RNG.integers(0, len(e), len(e))].mean() for _ in range(NBOOT)]))
            rep_ = interaction_report(route_pairs(first_per_text(rows)))
            out['route_interaction_report'] = rep_
            # the design uses one pair per page: a page with 12 arms must not count 66 times (#1806 read)
            out['route_interaction'] = rep_ and rep_['one_pair_per_page']
            res['strata'][f'{gname}|{task}'] = out
            print(gname, task, json.dumps({k: (v if not isinstance(v, dict) else {kk: vv for kk, vv in v.items() if kk in ('cell', 'book', 'within', 'mean', 'books', 'sigma2', 'kappa', 'half_msd', 'rb', 'rp_meas', 'pages', 'ci90')}) for k, v in out.items()}, default=str)[:1500])
    # pooled measurement levels (all strata): repeat from every same-judge repeat, judge from every two-judge page
    rep_all = repeat_level(X); jl_all = judge_level(X)
    s_rep = float(np.mean([r[1] for r in rep_all]))
    a = np.array([j[1] for j in jl_all]); b = np.array([j[2] for j in jl_all])
    s_judge = max(0.0, float(((a - b) ** 2 / 2).mean()) - s_rep)
    res['measurement'] = dict(rep_sigma2=s_rep, rep_groups=len(rep_all), rep_disagree=float(np.mean([r[2] for r in rep_all])),
                              judge_sigma2=s_judge, judge_pages=len(jl_all), judge_kappa=float(kappa(a, b)),
                              judge_raw_half_msd=float(((a - b) ** 2 / 2).mean()))
    # check (i): the 7866 draw alone, same scale as 7866 (accept here; 7866 used a bad-book defect rate)
    c7866 = [x for x in first_per_text(X) if x['test'] == 'confidence-7866' and x['route']]
    bst = book_stats(c7866, lambda x: x['y'])
    res['check_7866'] = with_books(nested(*bst[:4]), bst[4]) if len(bst[1]) > 10 else None
    # logit secondary
    res['logit'] = {}
    for key, fams in (('T|ocr', GROUPS['T']), ('Q|ocr', GROUPS['Q']), ('Q|translation', GROUPS['Q']), ('T|translation', GROUPS['T'])):
        task = key.split('|')[1]
        rows = [x for x in X if x['fam'] in fams and x['task'] == task]
        res['logit'][key] = logit_fit(rows)
        print('logit', key, res['logit'][key]['sigma'], res['logit'][key]['latent_share'])
    # decision study
    res['dstudy'] = {}
    for key in ('T|ocr', 'T|translation', 'Q|ocr', 'Q|translation'):
        st = res['strata'].get(key)
        if not st: continue
        ri = st.get('route_interaction') or res['strata']['T|ocr']['route_interaction']
        acc = st['accept']
        rep = res['measurement']['rep_sigma2']; jud = res['measurement']['judge_sigma2']
        v = dict(rb=max(ri['rb'], 0.0), rp=max(ri['rp_meas'] - rep, 0.0), judge=jud, rep=rep,
                 book=max(acc['book'], 0.0), page=max(acc['within'] - rep, 0.0))
        # The pair total is tight and rb + rp_meas = total: raising rb to its upper bound LOWERS route x page by the same
        # amount (#1806 second read). For a one-page-a-book design only the total matters, so its interval sets the range.
        rb_hi = max((ri['ci90']['rb'] or [0, ri['rb']])[1], 0.0)
        v_hi = dict(v, rb=rb_hi, rp=max(ri['total'] - rb_hi - rep, 0.0))
        tlo, thi = ri['ci90']['total'] or [ri['total'], ri['total']]
        v_tlo = dict(v, rb=0.0, rp=max(tlo - rep, 0.0)); v_thi = dict(v, rb=0.0, rp=max(thi - rep, 0.0))
        all_pairs = (st.get('route_interaction_report') or {}).get('all_pairs')
        v_all = dict(v, rb=0.0, rp=max(all_pairs['total'] - rep, 0.0)) if all_pairs else None
        res['dstudy'][key] = dict(components=v, interaction_from=('own' if st.get('route_interaction') else 'T|ocr'),
                                  paired={f'{d}pt': dstudy(v, d / 100) for d in (10, 5)},
                                  paired_upper_rb={f'{d}pt': dstudy(v_hi, d / 100) for d in (10, 5)},
                                  paired_total_ci90={f'{d}pt': [dstudy(v_tlo, d / 100, pages=(1,)), dstudy(v_thi, d / 100, pages=(1,))] for d in (10, 5)},
                                  paired_all_pairs_total={f'{d}pt': dstudy(v_all, d / 100, pages=(1,)) for d in (10, 5)} if v_all else None,
                                  paired_book_overhead={f'{d}pt': dstudy(v, d / 100, book_cost_pages=1) for d in (10, 5)},
                                  unpaired={f'{d}pt': dstudy(v, d / 100, paired=False) for d in (10, 5)},
                                  habit_30x1_paired=habit_se(v), habit_30x1_unpaired=habit_se(v, paired=False))
        print('dstudy', key, json.dumps(res['dstudy'][key]))
    json.dump(res, open(f'{S}/gstudy.json', 'w'), indent=1, default=float)
    print('wrote', f'{S}/gstudy.json')


if __name__ == '__main__':
    run()
