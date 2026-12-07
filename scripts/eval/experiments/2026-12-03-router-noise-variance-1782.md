---
stage: ocr
measure: [judged, stability]
languages: []
scripts: []
canons: []
n_books: 6443
n_pages: 77317
verdict: "Where the noise in page verdicts sits, from 77,317 stored Opus verdicts on 6,443 books (no new judging). Inside a cell, books hold about 0.35 of the OCR variance in accept in the QA draws (3,673 books; print 0.34, manuscript 0.33; the #7866 figure holds for OCR) but only 0.19 to 0.24 of the translation variance. Of ALL the variance, cells hold about a third, books a quarter, pages the rest. The judge adds no noise we can see beyond its own repeat noise: Opus re-reading the same text flips 4% (route judge) to 7-9% (paired-fifths) of verdicts, and on 600 paired-fifths pages Opus-agy-high agreed with Opus-CLI (kappa 0.89-0.91) as well as Opus agrees with itself; no two-judge pages exist on the route judge, and both judges are Opus. A rubric version change flips 11%. For a test of two routes on the same pages, one page per book with one Opus judge and one read: about 130 to 175 books (260 to 350 judged pages, about $36 to $47 at list) find a 10-point difference, 520 to 690 books a 5-point one; the range is the interval on the paired-difference total. Today's habit, 30 pages, finds only about 22 points. How the route x book term splits from route x page is not identified (OCR [-0.08, +0.065], 1,072 pages); it does not move the one-page design."
status: informational
feeds: [judge, cost]
decision: "None taken here (#1781 is out of scope for rules.json). Recommended: size two-route tests at about 175 paired books for 10 points (the safe end of 130 to 175), not 30 pages; read the same pages under both arms (pairing halves the books); a second Opus judge or a repeat read is not worth paying for on these data, which hold Opus judges only. Route x book for OCR is unmeasured: a test reading 3 pages a book under both routes would measure it."
superseded_by: null
issue: [1782, 1781]
router_evidence: "none — re-analyses verdicts already in lane_judge_verdicts; adds no judged page and moves no cell"
defect_rates: "none — re-analyses stored severities only; no new judging (variance of defects per 1,000 words is in scripts/eval/router-noise-1782/results/gstudy.json)"
---
## 2026-12-03 · Where is the noise in a judged page: cell, book, page, judge or repeat? And how big must a two-route test be? (#1782 part 1)

PRIOR ART: `2026-11-01-hierarchical-heldout-7263` (pools ROUTE k/n; no page, judge or repeat level), `2026-11-04-pooled-quality-model-6557` (page verdicts with a book effect; page level not identifiable then: "almost no page is read twice"; no route, so no route x book term), `2026-10-28-router-backfill-all-and-prior-weight-7263` (the prior is worth 7 pages), `2026-10-31-confidence-validation-7866` (ICC 0.38 on 160 books x 5 pages), `2026-11-19-agy-opus-judge-results-553` (book-level kappa 0.74), #7818 (route-judge test-retest kappa 0.87, 29/30). **New here:** the paired-fifths runs since 11-13 re-read about 3,300 page texts under the same judge and 600 under two Opus judges, so the repeat and judge levels are identifiable for the first time; the route x book interaction is estimated from 1,072 router-test OCR pages (1,042 books) and 308 translation pages read under two or more routes, one route pair per page; and a design table for two-route tests. Searched `gh issue list --search "variance components OR generalizability OR route by book"`, `gh pr list --search "variance book judge"`: nothing.

Preregistered in `scripts/eval/router-noise-1782/PREREG.md`, committed b44658a4b before any estimate. Code: `pull.mjs` (read-only Mongo), `frame.py`, `gstudy.py`. Results: `scripts/eval/router-noise-1782/results/gstudy.json`. No model calls.

### The two answers
1. **A test of two routes:** read the same pages under both routes, one page per book, one Opus judge, one read. **About 130 to 175 books (260 to 350 judged pages, about $36 to $47 at list) to find a 10-point difference in accept; 520 to 690 books ($142 to $190) to find 5 points.** The range is the interval on the paired-difference total (one pair per page up to all pairs); plan for 175. Today's 30 pages find only about 22 points.
2. Route by book: see the part 2 record (`2026-12-03-route-by-book-1782.md`).

### Data (segmented by source; never pooled for a figure)
82,700 rows in `lane_judge_verdicts` (2026-12-03T21:07Z). After dropping controls (441), the Step-T scale with no accept (3,229), non-random draws (849) and the sampler's flagged stratum (864): **77,317 judged items, 6,443 books**.

| source | what it is | OCR items (books) | translation items (books) |
|---|---|---|---|
| T router tests | `origin: test`, the route judge | 5,091 (2,019) | 1,079 (339) |
| Q QA served draws | paired-fifths (uniform, risk, repeat), other book_checks | 34,977 (3,673) | 34,785 (2,931) |
| L live sampler | exploitation data, nightly lane sampler | 1,355 (324) | 30 |

- Judges: Opus 76,571, Opus through agy (high) 746. No other judge family is in the store: **judge x route family cannot be estimated from stored verdicts** (#7880's self-preference on manuscripts, +0.43, stays the only figure).
- The analysis cell is task | language | script | route. A Q page's route is the served-router route route-evidence.mjs stored (#1354), else its unmapped reason reduced to an engine, else the page's current model stamp (`route_basis` in the frame says which). Those sources name one engine up to three ways (`3flash`, `gemini-3-flash-preview`, `model:gemini-3-flash-preview`); `frame.py` maps them to one name (`canon`), and a pair of "routes" whose judged text is identical is dropped as a re-read.
- **"books" below means books within a cell** (the ANOVA unit; one book in two cells counts twice) unless the column says distinct. Every bootstrap resamples distinct books, keeping all of a book's cells or route pairs together.

### Variance of accept (probability scale; nested ANOVA, 90% intervals from resampling distinct books)
Within-cell book share = book / (book + within). Means are acceptance.

| stratum | items | book x cell groups (distinct books) | accept | cell | book | within book | book share in cell |
|---|---|---|---|---|---|---|---|
| T OCR | 5,037 | 4,886 (2,019) | 0.61 | 0.083 | 0.059 [0.020, 0.083] | 0.097 | 0.38 (thin, see below) |
| T translation | 1,049 | 966 (339) | 0.60 | 0.029 | 0.106 [0.062, 0.134] | 0.108 | 0.49 (thin) |
| Q OCR | 31,768 | 5,016 (3,673) | 0.66 | 0.078 | 0.053 [0.047, 0.053] | 0.094 | **0.36** |
| Q OCR print | | 2,513 (1,961) | 0.74 | 0.050 | 0.050 | 0.096 | 0.34 |
| Q OCR manuscript | | 1,163 (971) | 0.44 | 0.101 | 0.052 | 0.106 | 0.33 |
| Q-uniform OCR | 19,155 | 2,774 (1,960) | 0.66 | 0.082 | 0.052 [0.044, 0.052] | 0.094 | 0.36 |
| Q translation | 24,941 | 3,536 (2,931) | 0.50 | 0.055 | 0.040 [0.034, 0.039] | 0.156 | **0.20** |
| Q translation print / manuscript | | 1,597 / 731 (1,408 / 695) | 0.54 / 0.23 | 0.039 / 0.040 | 0.041 / 0.034 | 0.171 / 0.108 | 0.19 / 0.24 |
| L OCR | 1,355 | 601 (324) | 0.66 | 0.059 | 0.052 | 0.119 | 0.30 |

(Bootstrap intervals that do not contain the point estimate come from resampling books, which also moves cell means; they are a guide to spread.) **T stores 1.03 items per book-in-cell, so its book/page split rests on about 150 degrees of freedom, a third of them the same page re-run: T agreeing with Q is coincidence-grade evidence. Q (5 to 10 pages a book) carries the claim.**

**The levels inside "within book"** (pooled over strata unless named):

| level | how | n | value | what it means |
|---|---|---|---|---|
| repeat, same judge, same rubric | same text, same route, judged twice | 3,287 texts | sigma2 0.035; flips 7.8% | route judge (T): 2/54 = 3.7%; paired-fifths (Q): OCR 7.1%, translation 8.6% |
| repeat across a rubric version | paired-fifths @2 vs @3 on the same text | 2,076 texts (Q OCR) | flips 11.3% (Q-uniform OCR 27%) | a rubric change moves verdicts more than a rerun does |
| judge | Opus-CLI vs Opus-agy-high, same text | 600 | kappa 0.89 (OCR) / 0.91 (translation); half-MSD 0.025 < the repeat 0.035 | **no judge component beyond repeat noise** (set to 0) |
| engine re-run | same page, same route, two texts | 50 OCR, 30 translation | half-MSD 0.080 [0.04, 0.13] / 0.117 | after the judge's own 0.035: about 0.045 / 0.08 from the route itself; it is as large as the whole book component in Q |
| page | within book minus repeat | | Q OCR 0.058, Q translation 0.121 | the page is the largest single term |

**Logit scale (secondary; nested random intercepts by Gauss-Hermite).** Latent shares cell / book / page / residual: T OCR 0.50 / 0.33 / 0.13 / 0.04; Q OCR 0.36 / 0.37 / 0.21 / 0.06; Q translation 0.30 / 0.24 / 0.42 / 0.04. The scales are large (sigma 3 to 6 on the logit) and the page level is identified only by the repeats, so these shares are fragile; T translation did not converge to a usable book scale (interval collapsed). Use the probability-scale table.

**Weighted defects per 1,000 words** (MQM 1/5/25; rows whose words route-evidence measured; heavy-tailed, so on log(1 + D)): book share of the total, T OCR 0.37, Q OCR 0.26, Q-uniform OCR 0.26, T translation 0.34; the cell share is 0.39 to 0.40 for OCR. On the raw scale the book share of T OCR is 0.69: a few books carry most of the defect mass.

### Route x book: what a paired test's error depends on
On pages read under two routes, the book and page main effects cancel. What is left (difference d = yA - yB, centred on its route pair; half-variances). **One route pair per page** (seeded draw): a page read under 12 arms would otherwise count 66 times, and one Chinese test supplied 39% of all pairs. Intervals resample distinct books.

| stratum | pages (distinct books) | route x book | route x page + measurement | total |
|---|---|---|---|---|
| T OCR | 1,072 (1,042) | -0.003 [-0.081, +0.065] | 0.094 [0.028, 0.167] | 0.090 [0.083, 0.098] |
| T OCR, all pairs (pages weighted by arms) | 1,072 (1,042), 7,940 pairs | 0.008 [-0.040, +0.055] | 0.096 | 0.110 [0.104, 0.116] |
| T translation | 308 (278) | 0.051 [0.018, 0.082] | 0.054 | 0.104 [0.088, 0.121] |
| Q OCR | 65 (16) | not usable | 0.008 | 0.021 |

- Stored tests read one page a book, so the split between book and page is not identified there; the TOTAL is tight, and for a one-page-a-book design the total is what matters (route x book and route x page trade off inside it: the upper 0.065 of one mirrors the lower 0.028 of the other). **Route x book for OCR is unmeasured**: its interval runs from 0 to 0.065, and the upper end changes the answer to part 2.
- Q OCR: after mapping one engine to one name and dropping identical texts, 65 pages from 16 books remain, and their within term (0.008) is below the judge's own repeat noise (0.035): they are not independent reads, and no figure is taken from them. (Before the mapping this row read 134 pages and route x book 0.007; that was largely one engine under two names.)
- T translation: 67% of its pairs (all-pairs view) come from one Chinese route-matrix test (`zh-siku-route-matrix-7263`); its 0.051 is a lead for translation, not a general figure.

### Decision study: the cheapest test (paired, same judge on both arms, two-sided alpha 0.05, power 0.80)
SE^2 = 2 rb / nb + 2 rp / (nb np) + 2 (judge / nj + repeat / (nj nr)) / (nb np). Cost: Opus judge $0.117 a page (median stored list price), candidate $0.02 a page, both arms. Components from the one-pair-per-page fit.

| components from | 10 points | 5 points | 30 pages, one a book, finds |
|---|---|---|---|
| **T OCR, one pair per page (total 0.090 [0.083, 0.098])** | **147 books x 1 page, 1 judge, 1 read: 294 judged pages, $40 (130 to 154 over the total's interval)** | **588 books: 1,176 pages, $161 (519 to 616)** | 22 points |
| **T OCR, all pairs (total 0.110)** | **173 books, 346 pages, $47** | **692 books, $190** | |
| T OCR, route x book at its upper 90% bound with the total held | 157 books, $43 | 627 books, $172 | |
| T OCR, unpaired (other books per arm) | 336 books, $92 | 1,342 books, $368 | 33 points |
| T translation (one pair per page to all pairs) | 139 to 220 books, $38 to $60 | 555 to 879 books | 23 points |

- **Plan for about 175 books for 10 points.** The design range comes from the paired-difference total, which is tight; how it splits between route x book and route x page does not move a one-page-a-book design. (The first revision of this record raised route x book to its upper bound without lowering route x page, and quoted up to 250 books; that double-counted.)
- **No second judge or repeat read enters the cheapest design on these data**: the measured judge term is 0 and the repeat 0.035 is under the route x page term. Both judges measured are Opus, on the paired-fifths instrument; a non-Opus judge or the route judge may differ.
- **Pairing halves the books.** An unpaired comparison carries the book main effect.
- These are at an accept rate near 0.6. Near 0.9 the binary variance falls and fewer books are needed.
- The QA OCR design row of the first version (66 books, $18) is withdrawn: it rested on the Q OCR route pairs above.

### Checks against what we already measured
- **The 0.38 book share (#7866): about right for OCR, wrong for translation.** Within a cell: Q OCR 0.36 (3,673 books), print 0.34, manuscript 0.33; the #7866 lane rows alone give 0.33 on this frame (160 books); T OCR's 0.38 is thin (above). Translation: 0.19 to 0.24 in Q (2,931 books). Spearman-Brown on 5 pages is therefore 0.73 to 0.75 for OCR (as #7866 said) and **0.52 to 0.55 for translation**. "0.38 of the variance" is of the variance INSIDE a cell: of all the variance, books hold 0.22 to 0.25 and cells 0.35.
- **Judge agreement (#553, #7263):** item-level kappa 0.89 to 0.91 between Opus-CLI and Opus-agy-high agrees with #553's book-level 0.74 (a book verdict is a coarser call on fewer units); not a disagreement. The #7880 print kappa 0.64 is judge against gold, an accuracy figure; nothing in the store measures accuracy, and this record does not.
- **Repeat runs (#7818):** the route judge re-reading the same text disagrees on 2 of 54 (3.7%); #7818 found 1 of 30. They agree. The paired-fifths check is noisier (7 to 9%), and its rubric change (@2 to @3) moved 11%: a version change of the judge is a bigger event than a rerun, and evidence should be segmented by `judge.instrument`.
- **Repeat runs in `page_revisions`:** that corpus is engine re-reads, 40% of them of a different leaf (`page-revisions-corpus.md`); not comparable. The 50 clean same-route re-runs here flip about 16%, which agrees with whish147-stability (three reads of one leaf differ widely).

### Limits
- Every verdict is Opus. Judge bias shared by every Opus reader is invisible here.
- The QA check judges adjacent-leaf pairs in one Opus call; same-call neighbours agree 82.3% against 79.9% for other pages of a book, so the Q book share is slightly inflated.
- Q route labels for 9,405 OCR rows come from the page's current model stamp, not the stamp at check time; Q translation rows whose English was rewritten after the check (1,541) have no route and leave the cell-level work.
- The route x book term rests on one-page-a-book tests; a test reading 3 pages a book under both routes on 60 or more books would pin it down.
- Revised 2026-12-03 after an independent read of the first version: route names mapped to one per engine, identical-text pairs dropped, one pair per page, distinct-book counts and book-clustered intervals. The book shares moved by under 0.01; the design range and the route x book interval changed as above.
