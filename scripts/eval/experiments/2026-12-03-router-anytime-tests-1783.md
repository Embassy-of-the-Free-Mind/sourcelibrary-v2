---
stage: pipeline
measure: none
languages: []
scripts: []
canons: []
n_books: null
n_pages: 1042
verdict: "The live acceptance floor (P(d >= -0.05) >= 0.5), read every night as paired pages arrive, passes a candidate that is truly 6 points worse 82-87% of the time; one look at a fixed n passes it 45-48% of the time. A betting confidence sequence holds that to at most 2.1%, and the Beta-binomial rule at fixed looks to at most 3.2%. Both cost pages: at a true tie the anytime rule passes only 15% of the time within 100 pages (a mean of 57 pages when it does), against 98% at 16 pages for the live floor. That is 3.6 times the pages, so it fails the preregistered adoption line (1.25 times). On the 52 stored paired tables (1,042 pages, median 20), the live floor passes 16 by majority of arrival orders, and 14 of its calls depend on the order in which pages arrived. Neither error-controlled rule passes any of them."
status: rejected
decision: "Not adopted: the anytime rule (b) fails the page-budget line. Of the two controlled rules the fixed-look rule (c) has more power at the same error; adopting it is left for #1782's noise budget (stored pairs are too small for any controlled rule to pass)."
feeds: route
supersedes: []
superseded_by: null
issue: [1783, 1781]
router_evidence: "none — simulation and a replay of stored paired counts; rules.json unchanged"
defect_rates: "none — no new verdicts"
---
## 2026-12-03 · Tests that can be read at any time (#1783, step 2)
<!-- PRIOR ART: 2026-12-03-router-rule-prereg-1783.md (preregistration, pushed before computing: d00dd7e67);
stop_sim.py and 2026-11-04-route-free-analyses-7263.md §6 (the fixed-look stop rule: arm c, and its exact p_within);
v3_sim.py and 2026-11-01-router-validated-build-7263.md (V3: one look at a fixed n). Tool: scripts/eval/router-rule-1783/step2.py. -->

**What it means for a reader.** A "false switch" here moves a cell to a route that a judge accepts 6 points less
often than the live route: **60 more pages per 1,000 that a judge would not accept**. Under the live acceptance floor,
read every night as pages arrive, that happens 82–87% of the time a candidate sits just past the margin. The floor is
not the only gate. The defect rule's wrong-text gate and price also have to agree. But on acceptance it is the only
guard, and it was set as a floor (p 0.5, `accept_floor._p`), not as a test.

### Arms (as preregistered; margin m = 0.05, looks from 10 pages, cap 100, nothing at the cap = HOLD)
- **(a)** The live acceptance floor read nightly (every 5 pages): PASS the first night P(d ≥ −m) ≥ 0.5 under the
  paired Dirichlet posterior (`stop_sim.p_within`, exact). Beside it: (a90) the same at p 0.9, and one look at 30 or
  at 100 pages.
- **(b)** A betting confidence sequence: Waudby-Smith & Ramdas, "Estimating means of bounded random variables by
  betting", JRSS-B 2024, doi:10.1093/jrsssb/qkad009, arXiv:2010.09686; validity by Ville's inequality; see Howard,
  Ramdas, McAuliffe & Sekhon, Ann. Statist. 49(2):1055–1080, 2021. PASS when the wealth against E[d] ≤ −m reaches 20
  (α 0.05). WORSE when the wealth against E[d] ≥ −m reaches 10 (α 0.10). Each wealth is the mean of 20 constant-bet
  martingales. Read after every page.
- **(c)** The paired Beta-binomial (Dirichlet) rule at fixed looks 20, 30, …, 100: PASS at P ≥ 0.99, WORSE at
  P(d < −m) ≥ 0.90 (Derek's 2026-11-04 stop rule, at m = 0.05).

### Simulation (4,000 replicates per point; reference 0.95/0.90/0.80/0.70 × link φ 0/0.13/0.30/0.45; `results/step2-sim.json`)

| Arm | False switch at the boundary (gap 0.06): max / mean | Tie: P(pass) by 100 pages | Tie: mean pages to pass | Tie: ends on HOLD | Gap 0.15: called WORSE | Gap 0.15: mean pages | Gap 0.15: false pass, max |
|---|---|---|---|---|---|---|---|
| (a) live floor, nightly | **0.873 / 0.832** | 0.977 | 15.7 | 0.02 | never (no WORSE stop) | 64 | **0.522** |
| (a90) p 0.9, nightly | 0.299 / 0.280 | 0.706 | 35.5 | 0.29 | never | 96 | 0.086 |
| (a) one look at 30 | 0.476 / 0.457 | 0.758 | 30 | 0.24 | never | 30 | 0.199 |
| (a) one look at 100 | 0.471 / 0.455 | 0.903 | 100 | 0.10 | never | 100 | 0.073 |
| **(b) betting CS** | **0.021 / 0.014** | 0.151 | 57.3 | 0.84 | 0.52 | 74 | 0.003 |
| **(c) fixed looks** | **0.032 / 0.025** | 0.228 | 60.3 | 0.72 | 0.84 | 51 | 0.004 |

Reading the live floor every night rather than once nearly doubles its false-switch rate (0.46 → 0.83). That is the
repeated-look effect #1781 item 4 named, on top of a floor whose single-look rate is already 46%, as designed at p 0.5.
The link φ barely moves any arm (per-point rows in the JSON).

### Replay of the stored paired evidence (`results/step2-replay.json`)

52 paired tables with counts: the `paired` entries of `rules.json` cells and `production-pairs.json`. They hold
1,042 pages, median 20 a table, largest 60. Score files hold counts, not per-page dates, so each table is replayed
under 1,000 random orders of its own pages, 5 a night. The reference is the route with more accepted pages.
(Deviation from the preregistration's wording: it said "the 21 `paired` entries". 21 is the number of cells with a
`paired` list. Those cells name 55 pairs, 46 with counts, plus 6 production pairs, and all 52 are replayed. The other nine
named in `rules.json` have no counts in their score file and are skipped.)

| Arm | Tables PASSED (majority of orders) | Called WORSE | Order-dependent (PASS in 5–95% of orders) |
|---|---|---|---|
| (a) live floor, nightly | 16 | 0 | **14** |
| (a90) | 0 | 0 | — |
| (b) betting CS | 0 | 8 | — |
| (c) fixed looks | 0 | 11 | — |

Under (a), 10 tables with an observed gap of 10 points or more pass in some arrival orders. For example, French
first-read translation flash-lite against agy-flash-low@4, at 0.57 against 0.67, passes in 52% of orders. With the same
pages, whether the cell switches depends on which night each page arrived. Neither controlled rule passes any stored
table: no stored test is large enough.

### Decision, by the line written before computing
- (b) against (a): (i) the false switch is under 5% everywhere (max 2.1%), and passes. (ii) Pages to a correct
  decision at a tie are 57.3 against 15.7, which is 3.6×, over the 1.25× line, and **fails**. Counted over every
  run, including those that hit the cap, it is 93.6 pages against 17.6, which is 5.3×. (a) itself is far over 5%,
  so the cost of error control is the page budget.
- (b) against (c): both are under 5%, and both are within 1.25× of each other in pages (57.3 against 60.3). TAKEN
  tiebreak: (c) has more power at the same error. It passes a true tie 23% of the time against 15%, and calls a
  15-point-worse route WORSE 84% of the time against 52%, ending on HOLD less often.
- **Not adopted: the anytime rule (b).** It costs 3.6 times the pages of the rule in force, and the fixed-look rule
  does as well or better at that size.
- What would change this: paired tests of 60–100 pages a cell, the size at which any controlled rule can pass a
  tie. Item 3 of #1781 (#1782, the noise budget) sets those sizes. Until then, adopting (c) or (b) for the acceptance
  floor would stop every acceptance-based switch on today's evidence, so that change needs its own PR with this record
  as evidence, not this job.
- Meanwhile, the table's nightly HOLD/switch flips on stored pairs (14 order-dependent tables) are noise. A reader of
  the table should treat a switch on fewer than about 60 paired pages as unproven.

**Timeline** (UTC, file times in the job scratch): prereg committed 21:18:36 (d00dd7e67) → 200-replicate smoke run
21:23:58 → replay 21:24:20 → the 4,000-replicate run finished 21:25:11. The run started before the last edit to
`step2.py` (21:24:19), which fixed only the replay's table loader (`tables()`); `sim()` does not call it. A rerun of the
committed `step2.py` (sim, 4,000 replicates, 66 s; and replay) reproduces both result files byte for byte.

### Reproduce
```
python3 scripts/eval/router-rule-1783/step2.py sim --reps 4000 > results/step2-sim.json     # seed 1783; minutes, most of it filling the p_within cache
python3 scripts/eval/router-rule-1783/step2.py replay --orders 1000 > results/step2-replay.json
```
