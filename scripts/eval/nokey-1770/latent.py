#!/usr/bin/env python3
# PRIOR ART: none fits — scripts/eval/lib/agreement-stats.mjs (kappa, alpha, Wilson) and paired-stats.mjs (paired
# bootstrap) measure agreement but fit no latent-class model; router-optimization-paper.md's PPI plug-in needs a
# calibration set; `git grep -i "hui.walter|latent class|dawid"` on main found nothing (#1770 prereg). Pure Python
# because this box has no numpy.
"""Two-judge latent-class model with no gold (Hui & Walter 1980), fitted by EM.

Each item has two binary verdicts (accept = 1) and belongs to a population g. A latent truth T (1 = acceptable)
has prevalence pi_g. Under conditional independence, P(a1,a2 | T) = prod of each judge's Se (T=1) or 1-Sp (T=0).
With `dependent=True`, the 2x2 joint of (a1,a2) within each latent class is free (3 parameters a class): that is
Se1, Se2 and a covariance per class, the Dendukuri-Joseph dependence model.
"""
import math, random

CELLS = [(1, 1), (1, 0), (0, 1), (0, 0)]


def _indep_joint(se1, se2):
    return {(1, 1): se1 * se2, (1, 0): se1 * (1 - se2), (0, 1): (1 - se1) * se2, (0, 0): (1 - se1) * (1 - se2)}


def _clip(x, lo=1e-6, hi=1 - 1e-6):
    return min(hi, max(lo, x))


def fit(tables, dependent=False, starts=50, seed=1770, iters=3000, tol=1e-10, init=None):
    """tables: {g: {(a1,a2): count}}. Returns dict with pi, se1, sp1, se2, sp2, joint_pos, joint_neg, ll, g2, df."""
    rng = random.Random(seed)
    G = list(tables)
    best = None
    inits = []
    if init:
        inits.append(init)
    for _ in range(starts):
        inits.append({'pi': {g: rng.uniform(0.05, 0.95) for g in G}, 'se1': rng.uniform(0.5, 0.99), 'sp1': rng.uniform(0.5, 0.99),
                      'se2': rng.uniform(0.5, 0.99), 'sp2': rng.uniform(0.5, 0.99)})
    for st in inits:
        pi = dict(st['pi'])
        jp = _indep_joint(st['se1'], st['se2'])            # P(cell | T=1)
        jn = _indep_joint(1 - st['sp1'], 1 - st['sp2'])    # P(cell | T=0): accept prob = 1-Sp
        prev = -1e300
        for _ in range(iters):
            # E step
            wp = {c: 0.0 for c in CELLS}; wn = {c: 0.0 for c in CELLS}; ll = 0.0
            newpi = {}
            for g in G:
                tp = 0.0; tot = 0
                for c in CELLS:
                    n = tables[g].get(c, 0)
                    if not n:
                        continue
                    p1 = pi[g] * jp[c]; p0 = (1 - pi[g]) * jn[c]; s = p1 + p0
                    r = p1 / s if s > 0 else 0.5
                    ll += n * math.log(max(s, 1e-300))
                    wp[c] += n * r; wn[c] += n * (1 - r); tp += n * r; tot += n
                newpi[g] = _clip(tp / tot) if tot else 0.5
            # M step
            sp_ = sum(wp.values()); sn_ = sum(wn.values())
            if dependent:
                jp = {c: _clip(wp[c] / sp_, 1e-9, 1) for c in CELLS}; jn = {c: _clip(wn[c] / sn_, 1e-9, 1) for c in CELLS}
                zp = sum(jp.values()); zn = sum(jn.values()); jp = {c: v / zp for c, v in jp.items()}; jn = {c: v / zn for c, v in jn.items()}
            else:
                se1 = _clip((wp[(1, 1)] + wp[(1, 0)]) / sp_); se2 = _clip((wp[(1, 1)] + wp[(0, 1)]) / sp_)
                fa1 = _clip((wn[(1, 1)] + wn[(1, 0)]) / sn_); fa2 = _clip((wn[(1, 1)] + wn[(0, 1)]) / sn_)
                jp = _indep_joint(se1, se2); jn = _indep_joint(fa1, fa2)
            pi = newpi
            if abs(ll - prev) < tol:
                break
            prev = ll
        se1 = jp[(1, 1)] + jp[(1, 0)]; se2 = jp[(1, 1)] + jp[(0, 1)]
        sp1 = 1 - (jn[(1, 1)] + jn[(1, 0)]); sp2 = 1 - (jn[(1, 1)] + jn[(0, 1)])
        cand = {'pi': pi, 'se1': se1, 'sp1': sp1, 'se2': se2, 'sp2': sp2, 'joint_pos': jp, 'joint_neg': jn, 'll': ll}
        # label-switch rule (prereg): both judges better than chance (Se + Sp > 1)
        if se1 + sp1 <= 1 or se2 + sp2 <= 1:
            continue
        if best is None or ll > best['ll'] + 1e-9:
            best = cand
    if best is None:
        return None
    # G^2 against the saturated multinomial per population
    g2 = 0.0
    for g in G:
        tot = sum(tables[g].values())
        for c in CELLS:
            n = tables[g].get(c, 0)
            if n:
                e = tot * (best['pi'][g] * best['joint_pos'][c] + (1 - best['pi'][g]) * best['joint_neg'][c])
                g2 += 2 * n * math.log(n / max(e, 1e-300))
    k = len(G) + (6 if dependent else 4)
    best['g2'] = g2; best['df'] = 3 * len(G) - k
    best['cov_pos'] = best['joint_pos'][(1, 1)] - best['se1'] * best['se2']
    best['cov_neg'] = best['joint_neg'][(1, 1)] - (1 - best['sp1']) * (1 - best['sp2'])
    return best


def fit_fixed_cov(tables, frac, starts=30, seed=1770):
    """Sensitivity: covariance in each class fixed at `frac` of its maximum positive value given Se1, Se2 (or 1-Sp).
    Profile likelihood by a coarse-to-fine grid over (Se1, Sp1, Se2, Sp2) with pi_g at its conditional MLE (EM step)."""
    G = list(tables)

    def joint(a, b):
        cmax = min(a * (1 - b), (1 - a) * b)
        c = frac * cmax
        return {(1, 1): a * b + c, (1, 0): a * (1 - b) - c, (0, 1): (1 - a) * b - c, (0, 0): (1 - a) * (1 - b) + c}

    def ll_of(th):
        se1, sp1, se2, sp2 = th
        jp = joint(se1, se2); jn = joint(1 - sp1, 1 - sp2)
        tot_ll = 0.0; pis = {}
        for g in G:
            p = 0.5
            for _ in range(200):  # EM for pi_g alone
                num = 0.0; tot = 0
                for c in CELLS:
                    n = tables[g].get(c, 0)
                    if n:
                        a = p * jp[c]; b = (1 - p) * jn[c]; num += n * a / max(a + b, 1e-300); tot += n
                np_ = _clip(num / tot)
                if abs(np_ - p) < 1e-9:
                    p = np_; break
                p = np_
            pis[g] = p
            for c in CELLS:
                n = tables[g].get(c, 0)
                if n:
                    tot_ll += n * math.log(max(p * jp[c] + (1 - p) * jn[c], 1e-300))
        return tot_ll, pis

    rng = random.Random(seed)
    best = None
    for _ in range(starts):
        th = [rng.uniform(0.55, 0.98) for _ in range(4)]
        cur, _p = ll_of(th); step = 0.1
        while step > 1e-4:
            improved = False
            for i in range(4):
                for d in (step, -step):
                    t2 = list(th); t2[i] = _clip(t2[i] + d, 0.001, 0.999)
                    if t2[0] + t2[1] <= 1 or t2[2] + t2[3] <= 1:
                        continue
                    v, _p = ll_of(t2)
                    if v > cur + 1e-12:
                        th, cur, improved = t2, v, True
            if not improved:
                step /= 2
        if best is None or cur > best[0]:
            best = (cur, th)
    ll, pis = ll_of(best[1])
    se1, sp1, se2, sp2 = best[1]
    return {'pi': pis, 'se1': se1, 'sp1': sp1, 'se2': se2, 'sp2': sp2, 'll': ll, 'frac': frac}
