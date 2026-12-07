---
stage: pipeline
measure: none
languages: []
scripts: []
canons: []
n_books: null
n_pages: null
verdict: "The hard floor states 2% and a 90% posterior, but under its Beta(0.5, 0.5) prior it blocks a route that is truly at 2% up to 25% of the time (at 14 books, the worst of the n checked), and one flagged page blocks at 14 books or fewer. An exact binomial test at 2%, alpha 0.10, holds that error to at most 10% at every n, and it passes the preregistered pick rule. A prior fitted to all 421 routes gives the same thresholds. On today's table it changes 7 cells and unblocks 21 of 68 blocked routes, but it changes the route served in only one cell: German translation over Flash-Lite print (137K pages waiting) stays on flash-lite (about 45 flagged pages per 1,000) instead of moving to the strongest model (about 32 per 1,000). Table-wide that is 34.9 → 35.3 flagged pages per 1,000 (Jeffreys posterior means over the 5.0M of 7.37M waiting pages that have a measured rate). Neither rule can tell a 2% route from a 5% route below about 250 books."
status: undecided
decision: null
feeds: route
supersedes: []
superseded_by: null
issue: [1783, 1781]
router_evidence: "none — replays the 2026-12-03 table (c6b9d6599) with stored verdicts; rules.json unchanged"
defect_rates: "none — no new verdicts"
---
## 2026-12-03 · A stated tolerated rate where one flag decides (#1783, step 1)
<!-- PRIOR ART: 2026-12-03-router-rule-prereg-1783.md (this step's preregistration, pushed before computing: d00dd7e67);
2026-12-03-router-single-flag-decisions-1783.md (step 0: where one or two flags decide); build.py hard_floor_block /
served_floor / cer_pass (the rules replayed); fit_prior.py / pooled_prior.py (they fit the acceptance prior, not this). -->

**What a reader meets.** At the tolerated rate the router names, 2%, a reader meets **20 pages per 1,000** that carry
invented text or text from another leaf. The routes the table serves or binds today run at about **35 per 1,000** on
the pages with a measured rate: 5.0M of the 7.37M pages waiting, using each route's posterior mean under the floor's
Jeffreys prior. The floor cannot certify 2% at the sample sizes it sees. Zero flags in n books only shows the rate is
under the one-sided 90% bound, per 1,000 pages:

| books judged | 2 | 5 | 10 | 14 | 20 | 30 | 40 | 60 |
|---|---|---|---|---|---|---|---|---|
| zero flags certifies at most | 684 | 369 | 206 | 152 | 109 | 74 | 56 | 38 |

### The rules, at the n they are used with

| Rule | What it does now | Flags that block at n = 10 / 14 / 20 / 30 / 40 / 60 |
|---|---|---|
| Hard floor (`hard_floor_block`) | Blocks when P(rate > 2%) ≥ 0.9 under Beta(0.5 + k, 0.5 + n − k). k and n are book-scaled | 1 / 1 / 2 / 2 / 2 / 3 |
| Served-sample floor (`served_floor`) | The same rule on served pages; n is often 2–5, where 1 flag holds | (n = 2: 1; n = 5: 1) |
| CER no invented line (`cer_pass`) | Any invented line fails | 1, at any n |
| Recitation line (#1126) | A 0.05 bar on the upper bound; a rate already | not replayed (prereg) |
| Wrong-text gate (`wrong_text_delta_per_1k`) | A 0.15 margin on a gamma-Poisson mean; not a flag count | not replayed (prereg) |

**The floor's error, exactly** (`step1.py oc`; P(block) summed over the binomial, no draws):

| true rate | rule | n = 2 | 5 | 10 | 14 | 20 | 30 | 40 | 60 |
|---|---|---|---|---|---|---|---|---|---|
| 2% (the tolerated rate) | as written | 0.04 | 0.10 | **0.18** | **0.25** | 0.06 | **0.12** | **0.19** | **0.12** |
| 2% | binomial test, α 0.10 | 0.04 | 0.10 | 0.02 | 0.03 | 0.06 | 0.02 | 0.05 | 0.03 |
| 5% | as written | 0.10 | 0.23 | 0.40 | 0.51 | 0.26 | 0.45 | 0.60 | 0.58 |
| 5% | binomial test | 0.10 | 0.23 | 0.09 | 0.15 | 0.26 | 0.19 | 0.32 | 0.35 |
| 10% | as written | 0.19 | 0.41 | 0.65 | 0.77 | 0.61 | 0.82 | 0.92 | 0.95 |
| 10% | binomial test | 0.19 | 0.41 | 0.26 | 0.42 | 0.61 | 0.59 | 0.78 | 0.86 |

The rule says it blocks at 90% posterior confidence that the rate exceeds 2%. Read as an error rate, it blocks a route
that truly sits at 2% up to a quarter of the time (n = 14). The cause is the Jeffreys prior Beta(0.5, 0.5), whose mean
is 50%: before any evidence it assumes half the pages are invented. The binomial test states its error: a route truly
at 2% is blocked at most 10% of the time, at any whole n (checked n = 1–399: max 0.0999). For the book-scaled,
fractional k and n the router uses, the test is the continuous extension I_t(k, n − k + 1). Its error there was not
separately verified. That protection costs power. At 30 books it catches a 10% route
59% of the time against 82% as written.

The **fitted prior** (beta-binomial maximum likelihood over all 421 routes with a hard-floor count: Beta(0.26, 4.75),
mean 5.2%; log-likelihood −1452 against −1870 for Jeffreys; `results/step1-eb-prior.json`) gives **the same blocking
thresholds as the binomial test** at every whole n in the grid. Two derivations, one rule.

**What it takes to tell 2% from 5%.** With either rule, the floor blocks a 5% route 80% of the time, and a 2% route
at most 10%, only at about **250 books** (binomial test: 0.07 at 2%, 0.88 at 5% at n = 250). The median route in the
table has 18 books. Below that, the floor separates 2% from 10%, and only roughly.

### Replay on today's table (`c6b9d6599`, `flag_replay.py --variant binom|eb`, `step1.py measure`)

Under the binomial test, 7 cells change, holding 445K waiting pages. Blocked routes drop from 68 to 47 and served-sample
holds from 11 to 9. The fitted prior changes the same cells, plus mhg-lite/manuscript's served hold, minus
hebrew-flash3/manuscript (51 routes blocked).

| Cell | Pages waiting | As written → binomial test | Route served | Expected flagged pages served |
|---|---|---|---|---|
| german-tr-lite/print | 137,171 | switch opus-cli → **HOLD**: agy-flash-low@1 and @4 (4/99, 4/100) are unblocked, and the defect rule's pick then moves with the misleads weight | **opus-cli → flash-lite** (the live route) | **4,378 → 6,124** (32 → 45 per 1,000) |
| german-tr-flash3/print | 201,915 | HOLD → switch agy-flash-low@4 (flash3 2/39 unblocked) | agy-flash-low@4 either way | unchanged |
| latin-flash3/manuscript | 76,402 | HOLD unbound → bound 3flash>opus (2/30) | 3flash>opus either way | unchanged (6,161) |
| hebrew-flash3/manuscript | 14,620 | the same (2/29) | the same | unchanged (1,218) |
| arabic-flash3/manuscript | 14,395 | the same (2/30) | the same | unchanged (1,161) |
| zh-lite/manuscript | 173 | served hold released (lite 2 of 4 served pages) | agy-flash-low-read either way | unchanged |
| spanish-lite/manuscript | 451 | served hold released (1 of 2 served pages, one book: book-scaled to 0.5 of 1) | agy-flash-low-read either way | unchanged |

**Price per accepted page** changes only in german-tr-lite/print. It goes from opus-cli's 0.00113 Claude points (list
equivalent $0.074) to flash-lite at no cost, because that draft is already made. Dollars at plan fees stay out of the
repo (build.py). Table-wide, **expected flagged pages served go from 34.94 to 35.29 per 1,000**. All of the rise is
that one cell.

The CER rule changes nothing: no route's typed-edition decision has one or two invented lines (step 0). The served
floor's two released holds rest on one or two served pages. The binomial test releases them because, under book
scaling, 1 of 2 pages from one book counts as half a page in one book. That is a property of book scaling, not of the
test.

### Decision

**The preregistered pick rule selects the binomial test.** It holds P(block | 2%) at or under 0.10 at every n, and
at n ≥ 30 it blocks a 10% route 0.59 to 0.86 of the time. It blocks less than the rule as written, so it is a
**loosening, and Derek's word**. It is not merged here.

**The recommendation departs from the pick rule, on the measure the preregistration also took.** The one route it
changes for readers moves 137K pages to a route with more flagged pages, not fewer. Its gain, a stated error, is real.
But on today's table it releases routes at 4 in 100 (about twice the tolerated rate), and at n ≈ 100 no test can call
those routes either safe or unsafe. Recommended: **keep the floor as written**, and state it in reader terms on the
router page: "blocks a route that is probably over 20 per 1,000; at fewer than about 250 books it cannot tell 20 from
50." Revisit when a route's floor count reaches about 250 books, which is item 3's noise budget (#1782).

Out of scope here, as preregistered: the wrong-text gate, a margin on a mean whose noise is step 2's subject, and the
recitation line, already a rate on its upper bound.

### Reproduce
```
python3 scripts/eval/router-rule-1783/step1.py fit <base.json>                    # results/step1-eb-prior.json
python3 scripts/eval/router-rule-1783/step1.py oc --prior 0.2577,4.7493           # results/step1-oc.json
python3 scripts/eval/router-rule-1783/flag_replay.py --root <git archive c6b9d6599 scripts/eval> --variant binom --out <dir>
python3 scripts/eval/router-rule-1783/flag_replay.py --root <same> --variant eb --prior 0.2577,4.7493 --out <dir>
python3 scripts/eval/router-rule-1783/step1.py measure <dir>/base.json <dir>/binom.json <dir>/eb.json   # results/step1-measure.json
```
