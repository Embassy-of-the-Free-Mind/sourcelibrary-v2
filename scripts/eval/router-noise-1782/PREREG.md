# Router noise and route-by-book: preregistration (#1782, part of #1781)

PRIOR ART: see "What is new" below; searched `gh issue list --search "variance components OR generalizability OR route by book"`,
`gh pr list --search "variance book judge"` (nothing open or merged does either part), `scripts/eval/INDEX.md` lib table,
`scripts/eval/experiments/` (2026-11-01-hierarchical-heldout-7263, 2026-11-04-pooled-quality-model-6557,
2026-10-28-router-backfill-all-and-prior-weight-7263, 2026-10-31-confidence-validation-7866,
2026-11-01-judge-calibration-7866-bar-7263, 2026-11-19-agy-opus-judge-results-553), `.claude/docs/router-optimization-paper.md`
(Statistical methods, Measurement considerations), `.claude/docs/eval-design.md`.

Written and committed 2026-12-03, after the inventory (counts only) and BEFORE any variance, rate or log loss was computed.
Job router-noise-1782 on gex45. No model calls, no new judging, read-only on Mongo.

## What is new against the prior art
- **hierarchical-heldout-7263** pools ROUTE acceptance across cells (engine, language, script) with book-scaled k of n; it has
  no page, judge or repeat level and never predicts a book from its own pages. Kept: its held-out log density scoring.
- **pooled-quality-model-6557** fits page verdicts with a book effect (scale 2.0 on the logit) and finds the page scale not
  identifiable ("almost no page is read twice"). Since then the paired-fifths runs re-read about 5,500 page texts under
  the same judge and 600 under Opus-CLI and Opus-agy-high: the repeat and judge levels are now identifiable. 6557 has no
  route, so it cannot give a route-by-book interaction, which is what a paired test's error depends on.
- **prior-weight-7263** learns the worth of the cell prior (7 pages; 5 in heldout). Part 2 here asks the inverse question:
  what a book's own k pages are worth against the cell, held out on the same book.
- **confidence-validation-7866** gives ICC 0.38 (160 books x 5 pages, one judge, one read) and the Spearman-Brown 0.75.
  Part 1 re-estimates the book share on 30x the books, by source, and separates page from repeat and judge.
- Nothing stored gives a design (books x pages x judges x repeats) for a test of two routes.

## Data (frozen by code, not by date)
- `pull.mjs`: every row of `lane_judge_verdicts` (82,700 on 2026-12-03T21:07Z) plus page metadata (script_type, the
  model and update time stamped on the OCR and the English; no text) and book language and size.
- `frame.py`: keeps judged items (drops wrong-page, planted and draft controls, the Step-T scale with no accept, and
  non-random draws), and labels each with:
  - **source group** (segment by source; never pooled for a quoted number):
    T = router tests (`origin: test`, route-judge instrument); Q = QA served draws (`qa-pfc-uniform`, `qa-pfc-risk`,
    `qa-pfc-repeat`, `qa-pfc-other`, `qa-other`); L = the live lane sampler (exploitation data).
  - **analysis cell** = task | book language | script (print, manuscript, unknown) | route. The route is the row's own
    for T and L; for Q OCR the served-router route route-evidence.mjs stored (#1354), else its unmapped reason reduced to
    the engine, else the page's current OCR model (`route_basis` says which); for Q translation the English model stamped on
    the page if the English was not rewritten after the check, else none (dropped from cell-level work).
  - judge (opus | opus-agy-high), run (test id or lane), text hash, accept y, weighted defects (MQM 1/5/25), words where
    route-evidence's export measured them.
- Inventory before modelling (counts, 2026-12-03): 78,181 judged items. Q: 69,262 (paired-fifths 68,798, both stages per
  page); T: 6,170 (OCR 5,091 in 2,019 books; translation 1,079); L: 2,249. Judges: Opus 77,435, Opus-agy-high 746.
  Page texts judged more than once: 6,071 (same judge 5,471, two judges 600). Same page and route, two engine runs: 82.
  Pages judged under two or more routes: 1,583 in 1,331 books. Book-route groups with >= 6 judged pages: 5,633.
  Book-tasks with two routes each >= 4 pages: 270; each >= 6: 12.

## Part 1: where the noise is
**Outcomes.** (a) accept, 0/1. (b) D = 1000 x weighted defects / words, rows with words >= 50 only.
**Unit rules.** One verdict per (page, text, task) for the cell/book/page levels: the earliest. Repeats feed only the repeat
and judge levels.

**Primary estimator (probability scale; it is the scale of the D-study).** Unbalanced nested ANOVA (Henderson method I)
with cell > book > observation, per task x source group (and print / manuscript apart where >= 100 books):
- sigma2_cell, sigma2_book (book within cell), sigma2_within (pages within book).
- sigma2_rep: mean within-group variance of y over page texts read more than once by the same judge in different runs.
- sigma2_judge: from page texts read by both Opus judges, E[(y1 - y2)^2]/2 - sigma2_rep; the judges' mean difference is
  reported apart (a bias, not a variance).
- sigma2_page = sigma2_within - sigma2_rep - (share of rows from the second judge) x sigma2_judge, floored at 0 (said when).
- sigma2_run_engine: same page, same route, two different texts (82 pairs): E[(y1 - y2)^2]/2 - sigma2_rep. Reported with
  its n; it is the "repeat run" of the route, as distinct from a repeat of the judge.
- 90% intervals: 1,000 bootstrap resamples of books within the stratum (seed 1782). Shares = component / sum.

**Secondary (logit scale, accept only).** Nested random-intercept logistic: logit p = mu + c_cell + b_book + u_page,
each Gaussian, fitted by maximum likelihood with nested Gauss-Hermite quadrature (cell 15, book 15, page 9 nodes), on
the T and Q strata per task, with repeats included (they identify the page level). Shares on the latent scale use the
pi^2/3 residual. Intervals from the observed information on log sigma.

**Route interaction (what a paired test's error depends on).** On pages judged under two routes of the same task
(1,583 pages), d = y_A - y_B centred on the mean of its route pair; nested ANOVA of d with books in route pair gives
2 sigma2_route_x_book and 2 (sigma2_route_x_page + measurement). Measurement (repeat + judge) is taken from above.

**Decision study.** For a test of two routes, same pages, same judge on both arms:
SE^2 = 2 sigma2_rb / nb + 2 sigma2_rp / (nb np) + 2 (sigma2_judge / nj + sigma2_rep / (nj nr)) / (nb np).
Unpaired (different books per arm) adds 2 (sigma2_book / nb + sigma2_page / (nb np)).
- Detect a difference Delta in accept at two-sided alpha 0.05 with power 0.80: Delta / SE >= 2.80.
- Cost (TAKEN default): judge call $0.117 (median stored `cost.judge_list_usd` of the route judge), x 2 arms x nb np nj nr;
  candidate text $0.02 a page per arm; book overhead 0 (sensitivity: one judged page's cost per book).
- Grid nb 1..3000, np in {1, 2, 3, 5, 10}, nj in {1, 2}, nr in {1, 2}. Report the cheapest design for Delta = 10 and 5
  points, at the stratum's components (T, OCR is primary; Q and translation beside it), and the SE of today's habit
  (30 pages, one a book).
- **Checks against what we measured.** (i) the 0.38 book share (7866), recomputed on the 7866 lane rows alone and on each
  stratum, on the same scale 7866 used; (ii) judge agreement: item-level kappa Opus vs Opus-agy-high against 553's book-level
  0.74 and #7818's test-retest kappa 0.87 (29/30); (iii) the same-judge repeat disagreement against #7818. A disagreement
  of more than the intervals is reported as a finding with which number is right and why.

## Part 2: route by book
**Frame P (prediction).** Book x task x analysis-cell groups with >= k + 1 distinct judged pages, k in {1, 3, 5}; one
verdict per page text (the earliest). Per stratum (T, Q-uniform, Q-risk, L) and task.
- Training pages: k drawn uniformly at random within the group (seed 1782, by group key). Sensitivity: the first k by page
  number. Held-out: the rest.
- Predictors of each held-out page's accept:
  - (C) cell: the cell's rate on all OTHER books (beta-binomial mean), with Beta(0.5, 0.5); no other book -> the stratum's rate.
  - (B) book alone: (accepted + 0.5) / (k + 1).
  - (S) shrunk: (kappa m_C + accepted) / (kappa + k), m_C = (C), kappa the beta-binomial concentration of books in cells,
    fitted once per stratum x task by marginal likelihood (one parameter; the leakage is said, not fixed).
- Scores: held-out log loss per page, averaged within book, then over books (book-weighted); S - C and B - C with 95%
  bootstrap intervals over books (2,000 resamples). Calibration: 10 bins, book-weighted ECE.

**The preregistered stop.** Per-book prediction "beats the cell" when, at k = 5, S has lower book-weighted held-out log
loss than C and the 95% interval of S - C lies below 0, in Q-uniform OCR (the frame most like the books a lane meets).
If it does not, the record says so plainly, the decision replay is reported only as context, and #1781 item 1 is dropped.
T and translation are reported beside it and cannot rescue a failure in Q-uniform OCR.

**Decision replay (frame R).** Book x task with >= 2 routes of the same task, language and script, each with >= k + 1
judged pages; k = 3 primary (k = 5 has 12 books), k = 1 and 5 beside it.
- Price per raw page: `units` of that route in that cell row of the router table current.json names (a route with no price
  in the table is unpriced and drops out, counted).
- The cell rule picks the route with the lowest u / p_C (cost per accepted page, the router's objective); the book rule
  the lowest u / p_S from the book's own k training pages per route.
- On the held-out pages: how often the two disagree; of those, how often the book pick had the higher held-out accept
  rate; the held-out accepted pages per 1,000 and dollars per accepted page under each rule.
- The rule's own cost: k pages x routes x (judge $0.117 + candidate $0.02) per book, set against the gain over the book's
  pages (`pages_count`), reported per book and per accepted page, with 95% bootstrap intervals over books.

## What would change a decision
- Part 1: if sigma2_rb is near 0, a paired test should use more pages per book; if large, one page a book. The table says
  which and how many.
- Part 2: the stop above. A pass licenses a proposal (judge 3 to 5 pages of a book before binding its route), not a rule
  change: rules.json and live routes are untouched here (#1781 out of scope).
