#!/usr/bin/env python3
# PRIOR ART: scripts/eval/estimator/heldout/heldout.py (#7878) scores held-out log density of ROUTE k/n with a pooled
# prior; prior-weight-7263 (fit_prior.py) learns what the CELL prior is worth in pages. Neither predicts a BOOK's own
# held-out pages from its first k judged pages, nor replays a per-book route pick against the cell's. PREREG.md part 2.
"""router-noise (#1782) part 2: does a book's own first k judged pages predict its other pages better than its cell,
and would routing each book on them have picked routes with more accepted pages? The replay picks on accept alone:
route prices in the router tables are channel-native units, not dollars (PREREG deviation, see the record); the
dollar figures are the judging rule's own cost ($0.117 judge + $0.02 candidate per page), not route prices.
  python3 scripts/eval/router-noise-1782/bybook.py      -> $JOB_SCRATCH/router-noise/bybook.json and stdout
Stdlib only. Reads frame.jsonl.gz (frame.py) and pages.jsonl.gz / books.jsonl.gz (pull.mjs).
"""
import gzip, json, os, math, random, hashlib, statistics, collections as C

S = os.path.join(os.environ.get('JOB_SCRATCH', '/tmp'), 'router-noise')
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '../../..'))
RT = os.path.join(ROOT, 'scripts/eval/estimator/router-table')
STRATA = {'T': ('router-test',), 'Q': ('qa-pfc-uniform', 'qa-pfc-risk', 'qa-pfc-repeat', 'qa-pfc-other', 'qa-other'),
          'Q-uniform': ('qa-pfc-uniform',), 'Q-risk': ('qa-pfc-risk',), 'L': ('live-sampler',)}
KS = (1, 3, 5)
NBOOT = 2000
JUDGE_USD, CAND_USD = 0.117, 0.02
EPS = 1e-3
rd = lambda p: [json.loads(l) for l in gzip.open(p) if l.strip()]


def seed_of(*k): return int(hashlib.sha256(('1782|' + '|'.join(map(str, k))).encode()).hexdigest()[:12], 16)


def first_per_text(rows):
    seen, out = set(), []
    for x in sorted(rows, key=lambda x: (str(x['at']), x['id'])):
        k = (x['page'], x['text'] or x['id'], x['task'], x['route'])
        if k in seen: continue
        seen.add(k); out.append(x)
    return out


def ll(p, y):
    p = min(max(p, EPS), 1 - EPS)
    return -(math.log(p) if y else math.log(1 - p))


def betabin_logpmf(a, n, al, be):
    return (math.lgamma(n + 1) - math.lgamma(a + 1) - math.lgamma(n - a + 1)
            + math.lgamma(a + al) + math.lgamma(n - a + be) - math.lgamma(n + al + be)
            + math.lgamma(al + be) - math.lgamma(al) - math.lgamma(be))


def fit_kappa(groups, cellmean):
    """One beta-binomial concentration for books within cells, by marginal likelihood on a log grid then golden search."""
    data = [(sum(g['y']), len(g['y']), cellmean[g['cell']]) for g in groups]
    def nll(lk):
        k = math.exp(lk); s = 0.0
        for a, n, m in data:
            m = min(max(m, 0.01), 0.99); s -= betabin_logpmf(a, n, k * m, k * (1 - m))
        return s
    grid = [x / 4 for x in range(-8, 41)]
    best = min(grid, key=nll)
    lo, hi = best - 0.25, best + 0.25
    for _ in range(40):
        a, b = lo + (hi - lo) * 0.382, lo + (hi - lo) * 0.618
        if nll(a) < nll(b): hi = b
        else: lo = a
    return math.exp((lo + hi) / 2)


def ece(preds):
    """preds: list of (p, y, weight). 10 equal-width bins."""
    bins = C.defaultdict(lambda: [0.0, 0.0, 0.0])
    for p, y, w in preds:
        b = bins[min(int(p * 10), 9)]; b[0] += w * p; b[1] += w * y; b[2] += w
    W = sum(b[2] for b in bins.values())
    return sum(abs(b[0] - b[1]) for b in bins.values()) / W if W else None


def boot_diff(per_book, key_a, key_b, reps=NBOOT, seed=1782):
    """per_book: list of dicts with per-book mean log loss per predictor. Returns mean diff (a - b) and 95% interval."""
    d = [x[key_a] - x[key_b] for x in per_book]
    if not d: return None
    n = len(d)
    # cluster bootstrap on the REAL book: one book in two cells is two groups but one resampling unit (#1806 read)
    members = C.defaultdict(list)
    for x, v in zip(per_book, d): members[x['book']].append(v)
    ub = sorted(members); rng = random.Random(seed); bs = []
    for _ in range(reps):
        vs = [v for _ in ub for v in members[ub[rng.randrange(len(ub))]]]
        bs.append(sum(vs) / len(vs))
    bs.sort()
    return dict(mean=sum(d) / n, ci95=[bs[int(0.025 * reps)], bs[int(0.975 * reps) - 1]], book_cell_groups=n,
                distinct_books=len(ub), share_groups_better=sum(1 for v in d if v < 0) / n)


def prediction_replay(rows, k, order='random', pageno=None):
    one = [x for x in first_per_text(rows) if x['route']]
    g = C.defaultdict(list)
    for x in one: g[(x['cell'], x['book'])].append(x)
    # cell totals over every book (for leave-book-out)
    tot = C.defaultdict(lambda: [0, 0])
    for (cell, b), v in g.items():
        t = tot[cell]; t[0] += sum(x['y'] for x in v); t[1] += len(v)
    grand = sum(t[0] for t in tot.values()) / max(1, sum(t[1] for t in tot.values()))
    groups = []
    for (cell, b), v in g.items():
        if len(v) < k + 1: continue
        if order == 'random':
            v = sorted(v, key=lambda x: x['page']); random.Random(seed_of(cell, b, k)).shuffle(v)
        else:
            v = sorted(v, key=lambda x: (pageno.get(x['page'], 10 ** 9), x['page']))
        tr, ho = v[:k], v[k:]
        oa, on = tot[cell][0] - sum(x['y'] for x in v), tot[cell][1] - len(v)
        mC = (oa + 0.5) / (on + 1) if on > 0 else grand
        groups.append(dict(cell=cell, book=b, y=[x['y'] for x in v], tr=[x['y'] for x in tr], ho=[x['y'] for x in ho], mC=mC,
                           book_pages=v[0].get('book_pages')))
    if len(groups) < 10: return None
    cellmean = C.defaultdict(float)
    for cell, t in tot.items(): cellmean[cell] = t[0] / t[1]
    kap = fit_kappa(groups, cellmean)
    per_book, cal = [], {'C': [], 'B': [], 'S': []}
    for G in groups:
        a = sum(G['tr'])
        p = dict(C=G['mC'], B=(a + 0.5) / (k + 1), S=(kap * G['mC'] + a) / (kap + k))
        w = 1 / len(G['ho'])
        row = {'book': G['book']}
        for m, pm in p.items():
            row[m] = sum(ll(pm, y) for y in G['ho']) / len(G['ho'])
            cal[m].extend((pm, y, w) for y in G['ho'])
        per_book.append(row)
    nb = len(per_book)
    out = dict(k=k, order=order, books=nb, book_cell_groups=nb, distinct_books=len({G['book'] for G in groups}), heldout_pages=sum(len(G['ho']) for G in groups), kappa=kap,
               pages_worth_of_cell=kap, logloss={m: sum(r[m] for r in per_book) / nb for m in ('C', 'B', 'S')},
               S_minus_C=boot_diff(per_book, 'S', 'C'), B_minus_C=boot_diff(per_book, 'B', 'C'),
               ece={m: ece(cal[m]) for m in cal})
    return out


# ---------------- decision replay ----------------
def route_prices():
    cur = json.load(open(os.path.join(RT, 'current.json')))
    tables = {cur['table']} | {v['table'] for v in (cur.get('cells') or {}).values() if isinstance(v, dict) and v.get('table')}
    units = C.defaultdict(list)
    for t in tables:
        p = os.path.join(RT, f'{t}.json')
        if not os.path.exists(p): continue
        for row in json.load(open(p)).get('rows', []):
            for r in row.get('routes', []):
                if r.get('units') is not None: units[r['id']].append(r['units'])
    return {k: statistics.median(v) for k, v in units.items()}, sorted(tables)


def decision_replay(rows, k, prices):
    one = [x for x in first_per_text(rows) if x['route']]
    tot = C.defaultdict(lambda: [0, 0]); g = C.defaultdict(list)
    for x in one:
        t = tot[x['cell']]; t[0] += x['y']; t[1] += 1
        g[(x['task'], x['lang'], x['script'], x['book'])].append(x)
    # kappa from the prediction frame of the same rows
    cg = C.defaultdict(list)
    for x in one: cg[(x['cell'], x['book'])].append(x['y'])
    cm = {c: t[0] / t[1] for c, t in tot.items()}
    kap = fit_kappa([dict(cell=c, y=v) for (c, b), v in cg.items() if len(v) >= 2], cm)
    unpriced, books = C.Counter(), []
    for key, v in g.items():
        byr = C.defaultdict(list)
        for x in v: byr[x['route']].append(x)
        ok = {}
        for r, xs in byr.items():
            if len(xs) < k + 1: continue
            # route prices: rules.json `units` are channel-native (agy calls, Claude points), not dollars, and most served
            # routes carry none, so the pick is on accept alone (PREREG deviation, logged in the record); price is not used.
            xs = sorted(xs, key=lambda x: x['page']); random.Random(seed_of(key, r, k)).shuffle(xs)
            cell = xs[0]['cell']
            oa, on = tot[cell][0] - sum(x['y'] for x in xs), tot[cell][1] - len(xs)
            if on <= 0: continue
            mC = (oa + 0.5) / (on + 1); a = sum(x['y'] for x in xs[:k])
            ok[r] = dict(u=0.0, pC=mC, pS=(kap * mC + a) / (kap + k), ho=[x['y'] for x in xs[k:]])
        if len(ok) < 2: continue
        rc = max(sorted(ok), key=lambda r: ok[r]['pC']); rb = max(sorted(ok), key=lambda r: ok[r]['pS'])
        h = {r: sum(o['ho']) / len(o['ho']) for r, o in ok.items()}
        books.append(dict(key=key, routes=len(ok), rc=rc, rb=rb, hc=h[rc], hb=h[rb], uc=ok[rc]['u'], ub=ok[rb]['u'],
                          pages=v[0].get('book_pages') or 0, rule_usd=k * len(ok) * (JUDGE_USD + CAND_USD)))
    if not books: return dict(k=k, books=0, unpriced=dict(unpriced))
    n = len(books); dis = [b for b in books if b['rc'] != b['rb']]
    right = sum(1 for b in dis if b['hb'] > b['hc']); wrong = sum(1 for b in dis if b['hb'] < b['hc'])
    gain = [1000 * (b['hb'] - b['hc']) for b in books]
    # one key per (task, lang, script, book): resampling keys is resampling books within a task
    rng = random.Random(1782); bs = sorted(sum(gain[rng.randrange(n)] for _ in range(n)) / n for _ in range(NBOOT))
    pairs = C.Counter(tuple(sorted((b['rc'], b['rb']))) for b in dis)
    med_pages = statistics.median([b['pages'] for b in books if b['pages']] or [0])
    def usd_per_acc(rule):
        u = sum(b['ub' if rule == 'book' else 'uc'] for b in books) / n
        h = sum(b['hb' if rule == 'book' else 'hc'] for b in books) / n
        extra = (sum(b['rule_usd'] for b in books) / n) / med_pages if rule == 'book' and med_pages else 0
        return dict(route_usd_per_page=u, accept=h, usd_per_accepted=(u + extra) / h if h else None, rule_usd_per_page=extra)
    extra_acc = (sum(gain) / n / 1000) * med_pages
    return dict(k=k, books=n, distinct_books=len({b['key'][3] for b in books}), kappa=kap, disagree=len(dis),
                disagree_route_pairs={'|'.join(p): c for p, c in pairs.most_common(10)}, book_pick_right=right, book_pick_wrong=wrong,
                rule_usd_per_extra_accepted_page=(sum(b['rule_usd'] for b in books) / n) / extra_acc if extra_acc > 0 else None,
                tie=len(dis) - right - wrong, accepted_per_1000_gain=dict(mean=sum(gain) / n, ci95=[bs[int(0.025 * NBOOT)], bs[int(0.975 * NBOOT) - 1]]),
                median_book_pages=med_pages, rule_usd_per_book=sum(b['rule_usd'] for b in books) / n,
                cell_rule=usd_per_acc('cell'), book_rule=usd_per_acc('book'), unpriced_routes=dict(unpriced))


def evsi(rb, rp_meas, k, delta):
    """EXPLORATORY (not preregistered). Two routes, cell gap delta = pA - pB >= 0 (the cell picks A). A book's own gap
    d ~ N(delta, 2 rb); its estimate from k judged pages per route has noise 2 rp_meas / k. Switch to B when the shrunk
    estimate is below 0. Expected gain in accept = E[-m 1(m < 0)], m ~ N(delta, v), v = tau^4 / (tau^2 + s^2)."""
    tau2, s2 = 2 * max(rb, 0.0), 2 * rp_meas / k
    if tau2 <= 0: return 0.0
    v = tau2 * tau2 / (tau2 + s2); sd = math.sqrt(v)
    phi = math.exp(-0.5 * (delta / sd) ** 2) / math.sqrt(2 * math.pi)
    Phi = 0.5 * math.erfc(delta / sd / math.sqrt(2))
    return sd * phi - delta * Phi


def run():
    X = rd(f'{S}/frame.jsonl.gz')
    pageno = {p['page']: (p['n'] if p['n'] is not None else 10 ** 9) for p in rd(f'{S}/pages.jsonl.gz')}
    res = dict(pred={}, decision={})
    for sname, fams in STRATA.items():
        for task in ('ocr', 'translation'):
            rows = [x for x in X if x['fam'] in fams and x['task'] == task]
            for k in KS:
                for order in ('random', 'first'):
                    r = prediction_replay(rows, k, order, pageno)
                    if not r: continue
                    res['pred'][f'{sname}|{task}|k{k}|{order}'] = r
                    s, b = r['S_minus_C'], r['B_minus_C']
                    print(f"{sname:9s} {task:11s} k={k} {order:6s} books={r['books']:5d} distinct={r['distinct_books']:5d} ho={r['heldout_pages']:6d} kappa={r['kappa']:.2f} "
                          f"LL C={r['logloss']['C']:.4f} B={r['logloss']['B']:.4f} S={r['logloss']['S']:.4f} "
                          f"S-C={s['mean']:+.4f}[{s['ci95'][0]:+.4f},{s['ci95'][1]:+.4f}] B-C={b['mean']:+.4f} "
                          f"ECE C={r['ece']['C']:.3f} S={r['ece']['S']:.3f}")
    prices, tables = route_prices()
    res['price_tables'] = tables
    for sname in ('T', 'Q', 'L'):
        for task in ('ocr', 'translation'):
            rows = [x for x in X if x['fam'] in STRATA[sname] and x['task'] == task]
            for k in KS:
                d = decision_replay(rows, k, prices)
                res['decision'][f'{sname}|{task}|k{k}'] = d
                print('decision', sname, task, json.dumps(d, default=str)[:900])
    gs = json.load(open(f'{S}/gstudy.json'))
    res['evsi'] = {}
    for key in ('T|ocr', 'Q|ocr', 'T|translation'):
        ri = gs['strata'].get(key, {}).get('route_interaction')
        if not ri: continue
        for lab, rb in (('point', ri['rb']), ('upper90', ri['ci90']['rb'][1])):
            # rb + rp_meas = the (tight) pair total: a higher rb means less page noise, not more (#1806 second read)
            rpm = ri['rp_meas'] if lab == 'point' else max(ri['total'] - rb, 1e-6)
            for k in KS:
                for delta in (0.0, 0.05, 0.10):
                    gpts = evsi(rb, rpm, k, delta)
                    rule = 2 * k * (JUDGE_USD + CAND_USD)
                    res['evsi'][f'{key}|{lab}|k{k}|gap{int(delta * 100)}'] = dict(rb=rb, rp_meas=rpm, gain_points=100 * gpts,
                        rule_usd_per_book=rule, usd_per_extra_accepted_page_300p=(rule / (gpts * 300)) if gpts > 0 else None)
                    print('evsi', key, lab, f'k={k} gap={delta:.2f} gain={100 * gpts:.2f} pts  rule ${rule:.2f}/book  '
                          f"${(rule / (gpts * 300)) if gpts > 0 else float('inf'):.3f} per extra accepted page (300-page book)")
    json.dump(res, open(f'{S}/bybook.json', 'w'), indent=1)
    print('wrote', f'{S}/bybook.json')


if __name__ == '__main__':
    run()
