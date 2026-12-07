#!/usr/bin/env python3
# PRIOR ART: flag_diff.py (this directory: which cells change between two builds; reused for the cell list);
# scripts/eval/estimator/router-table/decision_diff.py (decision class only, no price or served-rate measure);
# fit_prior.py / pooled_prior.py there (they fit the ACCEPTANCE prior, not the invented-page rate). None of them gives
# a rule's operating characteristic or the price and flagged pages a change serves.
"""Step 1 of v3 #1783 (prereg scripts/eval/experiments/2026-12-03-router-rule-prereg-1783.md). Stdlib only, no Mongo.

  python3 step1.py fit <base.json>                       beta-binomial ML prior over every route's hard-floor (k, n)
  python3 step1.py oc [--prior a,b]                      P(block) by true rate x n, for base / binom / eb; certify bounds
  python3 step1.py measure <base.json> <variant.json>... per changed cell: decision, bound, hold, price per accepted page
                                                         (table units), expected flagged pages served; table totals per 1,000 pages
"""
import json, math, sys
import rate_test as R

T, P_, ALPHA = 0.02, 0.9, 0.10
RATES = [0.005, 0.01, 0.02, 0.05, 0.10]
NS = [2, 5, 10, 14, 20, 30, 40, 60]


def routes_kn(tbl):
    for row in tbl['rows']:
        for r in row.get('routes') or []:
            if r.get('inv') is not None and r.get('eff'):
                yield row['id'], r['id'], r['inv_eff'], r['eff'][1]


def fit(tbl):
    data = [(k, n) for _, _, k, n in routes_kn(tbl) if n > 0]
    lb = lambda x, y: math.lgamma(x) + math.lgamma(y) - math.lgamma(x + y)
    ll = lambda a, b: sum(lb(a + k, b + max(n - k, 0)) - lb(a, b) for k, n in data)
    best = max(((ll(a, b), a, b) for a in [math.exp(i / 10) for i in range(-50, 21)] for b in [math.exp(i / 10) for i in range(-10, 61)]))
    _, a, b = best
    for step in (0.05, 0.01, 0.002):  # coordinate refinement on the log scale
        for _ in range(200):
            moved = False
            for da, db in ((step, 0), (-step, 0), (0, step), (0, -step)):
                a2, b2 = a * math.exp(da), b * math.exp(db)
                if ll(a2, b2) > ll(a, b): a, b, moved = a2, b2, True
            if not moved: break
    return dict(a=round(a, 4), b=round(b, 4), mean=round(a / (a + b), 4), routes=len(data), loglik=round(ll(a, b), 2),
                jeffreys_loglik=round(ll(0.5, 0.5), 2), pooled_rate=round(sum(k for k, _ in data) / sum(n for _, n in data), 4),
                routes_with_zero=sum(1 for k, _ in data if k == 0))


def rules(prior):
    return {'base': lambda k, n: R.post_block(k, n, T, P_)[0],
            'binom': lambda k, n: R.binom_block(k, n, T, ALPHA)[0],
            'eb': lambda k, n: R.post_block(k, n, T, P_, prior)[0]}


def oc_table(prior):
    out = {}
    for name, rule in rules(prior).items():
        out[name] = {'first_k_that_blocks': {n: next((k for k in range(1, n + 1) if rule(k, n)), None) for n in NS},
                     'p_block': {f'{r:g}': {n: round(R.oc(rule, n, r), 3) for n in NS} for r in RATES}}
    # what zero flags certify: the one-sided 90% upper bound (Clopper-Pearson), and per 1,000 pages
    out['zero_flags_certify_per_1k'] = {n: round(1000 * (1 - ALPHA ** (1 / n)), 1) for n in NS}
    out['reader_per_1k_at_rate'] = {f'{r:g}': round(1000 * r) for r in RATES}
    return out


def served(row):
    rid = row.get('bound_route') or row.get('live') or row.get('current')
    return next((r for r in row.get('routes') or [] if r['id'] == rid), None), rid


def price_rate(r):
    """(price per accepted page in the table's own unit, flagged rate). build.py publishes `cost` = subscription units
    (Claude points or agy calls) per ACCEPTED page and `api` = list dollars per accepted page; dollars at plan fees stay
    out of the repo, so units are not summed across routes."""
    if not r: return None, None
    c = (r.get('cost') or [None, None])[1]
    unit = 'pts' if r.get('channel') == 'claude' else 'agy calls'
    ppa = f"{c:.3g} {unit}" if c is not None else None
    if r.get('api'): ppa = (ppa + ' + ' if ppa else '') + f"API ${r['api']:.4f}"
    rate = (r['inv_eff'] + 0.5) / (r['eff'][1] + 1) if r.get('inv') is not None and r.get('eff') else None
    return ppa, rate


def totals(tbl):
    pw = flagged = pw_rate = 0.0
    for row in tbl['rows']:
        w = row.get('pages_waiting') or 0
        r, _ = served(row); ppa, rate = price_rate(r)
        if not w: continue
        pw += w
        if rate is not None: flagged += w * rate; pw_rate += w
    return dict(pages_waiting=int(pw), pages_with_rate=int(pw_rate), flagged_pages_expected=round(flagged),
                flagged_per_1k=round(1000 * flagged / pw_rate, 2) if pw_rate else None)


def measure(base_p, var_ps):
    cls = lambda d: d.split(' (')[0].strip()
    base = json.load(open(base_p)); bmap = {r['id']: r for r in base['rows']}
    res = dict(base=dict(file=base_p, totals=totals(base)), variants={})
    for vp in var_ps:
        v = json.load(open(vp)); cells = []
        for row in v['rows']:
            b = bmap.get(row['id'])
            if not b: continue
            vb = (cls(b['decision']), b['route'], b.get('bound_route'), b.get('hold'))
            vv = (cls(row['decision']), row['route'], row.get('bound_route'), row.get('hold'))
            if vb == vv: continue
            (rb, idb), (rv, idv) = served(b), served(row)
            (pb, qb), (pv, qv) = price_rate(rb), price_rate(rv)
            w = row.get('pages_waiting') or 0
            cells.append(dict(cell=row['id'], pages_waiting=w, base=dict(zip(('decision', 'route', 'bound', 'hold'), vb)),
                              variant=dict(zip(('decision', 'route', 'bound', 'hold'), vv)), served=[idb, idv],
                              price_per_accepted_page=[pb, pv], flagged_rate=[qb and round(qb, 4), qv and round(qv, 4)],
                              flagged_pages_expected=[qb and round(w * qb), qv and round(w * qv)],
                              blocked_routes=[[x['id'], x['inv'], x.get('p_inv_over_floor')] for x in b.get('routes') or [] if x.get('hard_floor_block')],
                              unblocked_in_variant=sorted({x['id'] for x in b.get('routes') or [] if x.get('hard_floor_block')} -
                                                          {x['id'] for x in row.get('routes') or [] if x.get('hard_floor_block')})))
        blocked = lambda t: sum(1 for rw in t['rows'] for x in rw.get('routes') or [] if x.get('hard_floor_block'))
        held = lambda t: sum(1 for rw in t['rows'] if rw.get('hold') == 'served-sample')
        res['variants'][vp] = dict(totals=totals(v), cells_changed=len(cells), pages_in_changed_cells=sum(c['pages_waiting'] or 0 for c in cells),
                                   routes_blocked=[blocked(base), blocked(v)], served_holds=[held(base), held(v)], cells=cells)
    return res


if __name__ == '__main__':
    cmd = sys.argv[1]
    if cmd == 'fit': print(json.dumps(fit(json.load(open(sys.argv[2]))), indent=1))
    elif cmd == 'oc':
        pr = tuple(float(x) for x in (sys.argv[sys.argv.index('--prior') + 1].split(',') if '--prior' in sys.argv else (0.5, 0.5)))
        print(json.dumps(dict(prior_eb=pr, **oc_table(pr)), indent=1))
    elif cmd == 'measure': print(json.dumps(measure(sys.argv[2], sys.argv[3:]), indent=1))
