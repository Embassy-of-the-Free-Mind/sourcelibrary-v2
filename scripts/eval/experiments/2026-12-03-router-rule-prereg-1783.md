---
stage: pipeline
measure: none
languages: []
scripts: []
canons: []
n_books: 0
n_pages: 0
verdict: "Preregistration only, no result. Step 1 restates the router's zero- and one-tolerance rules as a tolerated rate with a stated error: an exact binomial test at 2%, alpha 0.10, as the primary proposal, and an empirical-Bayes prior as the alternative. Step 2 compares three ways of reading paired evidence that arrives night by night: the live acceptance floor read nightly, a betting confidence sequence, and the Beta-binomial stop rule at fixed looks. Read-only, no model calls."
status: undecided
decision: null
feeds: route
supersedes: []
superseded_by: null
issue: [1783, 1781]
router_evidence: "none — replays stored router evidence; rules.json and current.json do not change"
defect_rates: "none — no new verdicts"
---
## 2026-12-03 · Router decision rule: a stated tolerated rate, and tests that can be read at any time (#1783, prereg)
<!-- PRIOR ART: scripts/eval/router-rule-1783/results/step0-summary.md (step 0 of this issue, posted on #1783: the rules
and the 7 cells + ~10 test calls that turned on 1–2 flags); scripts/eval/estimator/router-table/v3_sim.py and
2026-11-01-router-validated-build-7263.md (V3: false picks at a FIXED n, one look); stop_sim.py and
2026-11-04-route-free-analyses-7263.md §6 (Derek's sequential stop rule, fixed looks, margin 0.08: arm (c) here reuses
its exact posterior p_within); build.py hard_floor_block / served_floor / cer_pass (the rules replayed). Nothing on
file simulates a rule read EVERY NIGHT, or states the hard floor as a test with a stated error. -->

Written and pushed before anything in steps 1 and 2 is computed. Step 0's numbers (already posted) are not changed by it.

### Step 1: a tolerated rate where one flag decides

**The rules in scope** (from step 0): the hard floor (`hard_floor_block`), the served-sample floor (`served_floor`, same
parameters), and the typed-edition CER rule's `invented_lines == 0`. The recitation line (#1126) is already a rate on an
upper bound, and the wrong-text gate (`wrong_text_delta_per_1k`) is a margin on a gamma-Poisson mean, not a flag count. For
both, the record reports what one event does at the n they are used with, and neither is replayed as a variant.

**The stated rate.** t = 2% of pages carrying invented or wrong-leaf text. That is the rate `rules.json` already names
(Derek, 2026-11-02), so this job keeps it. What it means for a reader: a route truly at 2% serves 20 such pages per 1,000.
For context, the record also gives readers' figures at 1% and 5%, and the rate each rule can certify at its n: the 90%
one-sided upper bound (Clopper–Pearson) after zero flags in n pages.

**Variants replayed** (on the 2026-12-03 tree, `c6b9d6599`'s build.py and rules.json; same tool as step 0, `flag_replay.py`):
- `base`: the rules as written. Beta(0.5, 0.5) prior; block when P(rate > 0.02) ≥ 0.9.
- `binom` (**primary proposal**): block only when the data reject "rate ≤ 2%" at α = 0.10 (exact one-sided binomial
  test on the book-scaled k and n, P(X ≥ k | n, 0.02) ≤ 0.10, computed as I_0.02(k, n − k + 1)). This applies to the
  hard floor and the served floor; for the CER rule it applies to invented lines over edition-matched pages, with lines
  counted as pages (an upper bound). The stated error: a route truly at the tolerated rate is blocked at most 10% of the
  time, at any n.
- `eb`: the rule as written, with the Jeffreys prior replaced by a Beta prior fitted by maximum likelihood (beta-binomial)
  to every route's (k, n) in the base table.
- For every variant: P(block) at true rates 0.5%, 1%, 2%, 5% and 10%, at n = 2, 5, 10, 14, 20, 30, 40 and 60 (exact,
  with no draws).

**Measured per changed cell**, as base → variant: the decision, the bound route and the served hold; the price per accepted
page (bound route's middle cost / its posterior mean acceptance); and the expected flagged pages served (pages waiting ×
the bound route's posterior-mean invented rate, Jeffreys), summed over cells and given per 1,000 pages.

**Pick rule.** Recommend `binom` if, over the n grid, it keeps P(block | 2%) ≤ 0.10 (by construction) and blocks a route
truly at 10% with probability ≥ 0.5 at n ≥ 30. Otherwise recommend `eb` if it meets the same two conditions. Otherwise
recommend nothing and say what n the floor needs. Any variant that blocks less than `base` in any cell is a LOOSENING and
goes to Derek as a DECISION line with these numbers. It is not merged here.

### Step 2: tests read at any time

**The question.** Paired evidence (two routes judged on the same pages) arrives a few pages a night. Production pairs
(#1381) are the clearest case: 32 pages in three days on German. The table is rebuilt every night. A rule tuned for one
look is read at every night's look.

**Arms.** All arms use the live margin m = 0.05 (`decision_rule.accept_floor.within`) on d = acc_candidate −
acc_reference. A page is a paired outcome (both / candidate only / reference only / neither). Looks start at 10 pages,
the cap is 100, and reaching the cap with no decision is HOLD.
- (a) **The live acceptance floor, read nightly.** PASS the first night P(d ≥ −m) ≥ 0.5 under the paired Dirichlet
  posterior (`stop_sim.p_within`, exact), with a look every 5 pages (TAKEN: 5 pages a night). It has no WORSE stop: the
  live rule only fails to pass. Reported beside it: (a') the same rule at p = 0.9 (the k/n gate's p), and (a1) a single
  look at the final n (the fixed-n rule as it was simulated).
- (b) **A betting confidence sequence** (Waudby-Smith & Ramdas, "Estimating means of bounded random variables by
  betting", JRSS-B 2024, doi:10.1093/jrsssb/qkad009, arXiv:2010.09686; validity by Ville's inequality; see Howard,
  Ramdas, McAuliffe & Sekhon, Ann. Statist. 49(2):1055–1080, 2021). PASS when the wealth of a test of H0: E[d] ≤ −m
  reaches 1/0.05. WORSE when the wealth of a test of H0: E[d] ≥ −m reaches 1/0.10. Each wealth is the average of 20
  constant-bet martingales on d + m (bets λ evenly spaced up to 0.9 of the largest that keeps wealth non-negative). An
  average of test martingales is a test martingale, so it can be read after every page.
- (c) **The Beta-binomial (paired Dirichlet) rule at fixed looks**: Derek's 2026-11-04 stop rule, re-run at m = 0.05.
  Start at 20, look every 10, PASS at P(d ≥ −m) ≥ 0.99, WORSE at P(d < −m) ≥ 0.90, cap 100.

**Simulation.** Truth grid: reference rate 0.95, 0.90, 0.80 or 0.70, by page link φ of 0, 0.13, 0.30 or 0.45 (the
stored effect sizes of `2026-11-04-route-free-analyses-7263` §1 and stop_sim's grid). Three gaps: boundary
(candidate = reference − m − 0.01), tie (gap 0), and clearly worse (gap 0.15). 4,000 replicates per point, fixed seed.
Reported for each arm:
- the false-switch rate: P(PASS) at the boundary;
- pages to a correct decision: mean pages to PASS at a tie, and to WORSE (or to the cap) at the clearly-worse gap;
- the HOLD rate: no decision by the cap.

**Replay in arrival order.** The stored paired tables (the 21 `paired` entries in `rules.json` cells, plus
`production-pairs.json`) hold counts, not dates per page. So each is replayed under 1,000 random orders of its own pages,
at 5 pages a night. Reported: each arm's final call (PASS / WORSE / not decided) and its share across orders. The
reference is the route with more accepted pages.

**Adoption line, written now.** The anytime rule (b) is recommended for the nightly table if (i) its false-switch rate is
< 5% at every grid point and (ii) its mean pages to a correct decision at a tie are ≤ 1.25 × arm (a)'s (the issue's
"about a quarter more pages"). If (a) itself is over 5% and (b) fails only (ii), the record says so: the cost of the
error control is the page budget. It then reports (b) against (c) on the same two conditions, and recommends the arm
that passes, or neither.

### Out of scope
No model calls, no new judging, no Mongo writes. `rules.json`, `current.json` and the routing tables do not change. A
recommended change is its own `tier:hold` PR with this replay as evidence; a loosening is Derek's word.
