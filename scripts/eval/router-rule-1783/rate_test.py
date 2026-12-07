#!/usr/bin/env python3
# PRIOR ART: scripts/eval/estimator/router-table/stop_sim.py ibeta() — the regularized incomplete beta reused here (imported,
# not copied); build.py hard_floor_block — the Beta-posterior floor this states as a test. Nothing on file computes the
# floor's exact operating characteristic or a binomial test against hard_floor.rate.
"""The tolerated-rate tests of v3 #1783 step 1. Stdlib only.

binom_block(k, n, t, alpha): block when the one-sided exact binomial test rejects "rate <= t": P(X >= k | n, t) <= alpha.
  P(X >= k) = I_t(k, n - k + 1), which also takes the book-scaled (non-integer) k and n build.py uses. k = 0 never blocks.
post_block(k, n, t, p, prior): build.py's rule, exactly: P(rate > t) >= p under Beta(prior + k, prior + n - k), k >= 1.
"""
import importlib.util, math, os, sys

_here = os.path.dirname(os.path.abspath(__file__))
_sp = os.path.join(_here, '..', 'estimator', 'router-table', 'stop_sim.py')
_spec = importlib.util.spec_from_file_location('stop_sim', _sp)
SS = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(SS)
ibeta, p_within = SS.ibeta, SS.p_within


def binom_tail(k, n, t):
    """P(X >= k), X ~ Binomial(n, t); continuous in k and n."""
    if k <= 0: return 1.0
    if k > n: return 0.0
    return ibeta(t, k, n - k + 1)


def binom_block(k, n, t, alpha):
    pv = binom_tail(k, n, t)
    return (k > 0 and pv <= alpha), pv


def post_block(k, n, t, p, prior=(0.5, 0.5)):
    if k <= 0: return False, None
    pr = 1 - ibeta(t, prior[0] + k, prior[1] + max(n - k, 0))
    return pr >= p, pr


def binom_pmf(k, n, r):
    return math.comb(n, k) * r ** k * (1 - r) ** (n - k)


def oc(rule, n, r):
    """P(block | true rate r, n judged pages): exact sum over k."""
    return sum(binom_pmf(k, n, r) for k in range(n + 1) if rule(k, n))


if __name__ == '__main__':
    print(binom_block(*map(float, sys.argv[1:3]), 0.02, 0.10))
