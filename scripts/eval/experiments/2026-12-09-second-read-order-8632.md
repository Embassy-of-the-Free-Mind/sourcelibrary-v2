---
stage: ocr
measure: [judged]
languages: [la, de, fa, zh, sa, fr, it, es]
scripts: [Latn, Arab, Hani, Deva]
canons: []
n_books: 61
n_pages: 187
status: adopted
feeds: detector
landed: scripts/eval/error-zoo/repair-queue.mjs
superseded_by: null
router_evidence: "none — orders which flagged pages the Gemini second read takes, no route compared"
defect_rates: "none — confirmation rates of a second reader on flagged pages, not a library rate"
verdict: "The needs-second-read backlog grew in every digest (7, 1,801, 2,766, 4,091) while the weekly Gemini second read takes 80 pages, and confirms only about 30% of them (24/80 on 11-23 and on 11-30). On the 187 second reads on file, a flagged page with two or more distinct serious classes was confirmed 56/105 times (0.53 [0.44, 0.63]); a one-class page 10/82 (0.12 [0.07, 0.21]). Each week went the same way (15/19 vs 3/8, 22/43 vs 2/37, 19/43 vs 5/37). Class count scores confirmation at AUC 0.77. Book readership, the draw's only order until now, scores 0.35: it points away from confirmation. Taking 2+ class pages first raises the expected confirmations per 80-page draw from 30.3 to 45.6 on the 2026-12-07 queue (26.9 → 37.9 on 11-23, 25.0 → 35.4 on 11-30). The median book readership of the draw falls from 193 to 111."
decision: "Adopted: second-read.mjs build takes needs-second-read rows through repair-queue.mjs secondReadPick: pages with two or more serious classes first, then the most-read books. One-class pages are not dropped; they wait. The draw size (80) and the reader are unchanged."
---

PRIOR ART: `scripts/eval/error-zoo/second-read.mjs` (the draw this reorders; it took the most-read books first);
`2026-11-25-risk-stratum-table-refit-8632.md` (the same finding one step earlier: readership pointed away from errors in
the paired-fifths risk draw, AUC 0.44); `2026-11-14-second-read-199.md` (a second reader on route outputs, not on
audit flags).

## 2026-12-09 · The second read's queue grows, and most of what it reads does not confirm (v2#8632 weekly reflection)

Script: `scripts/eval/error-zoo/second-read-order-replay.mjs`. Inputs: the weekly loop's directories under
`/mnt/HC_Volume_105839809/jobs/convergent-audit-6420/loop/<date>/repair-queue.json` (2026-11-16 to 12-07) and its
ledger `second-reads.jsonl` (187 verdicts from the `gem-second` reader). Files only: no Mongo, no model, no spend.

**The pattern, across four digests.**

| digest | needs-second-read | second reads that week | confirmed |
|---|---|---|---|
| 2026-11-16 | 7 | 27 | 18 (67%) |
| 2026-11-23 | 1,801 | 80 | 24 (30%) |
| 2026-11-30 | 2,766 | 80 | 24 (30%) |
| 2026-12-07 | 4,091 | 0: the agy account was suspended (v3 #182) | — |

Four-fifths of the 12-07 rise (1,732 rows) is `latin-flash3/print`, which now binds a route: those rows moved out
of no-route. The rest of the backlog grows by inflow. 80 reads a week cannot keep pace with that, so which 80 are
taken decides how many repairs the gate releases.

**What predicts a confirmation.** Each verdict is joined to the queue row it was drawn from.

| | 2+ serious classes | 1 class |
|---|---|---|
| 2026-11-16 | 15/19 | 3/8 |
| 2026-11-23 | 22/43 | 2/37 |
| 2026-11-30 | 19/43 | 5/37 |
| all | **56/105, 0.53 [0.44, 0.63]** | **10/82, 0.12 [0.07, 0.21]** |

- The 187 pages come from 61 books. A book-level bootstrap (2,000 draws) puts the difference, 2+ classes minus
  one class, at +0.41 [+0.26, +0.56].
- Class count scores confirmation at AUC 0.771. Book readership, the draw's only order until now, scores 0.351.
- Language confounds part of it. German pages, mostly one-class, confirm at 10/96. Within Latin, the trend holds:
  1 class 4/12, 2 classes 15/27, 3 or more 30/40.
- The feature was found by looking at all three weeks together. The per-week rows above are the check that it is
  not one week's accident. No threshold was tuned: "two or more" is the first cut.

**The change and its replay.** `secondReadPick` takes pages with 2+ classes first and keeps the queue's readership
order inside each group. The expected confirmations per 80-page draw come from per (Latin / German / other × 1, 2,
3+ classes) rates, shrunk toward each bucket's pooled rate (k = 5). The old order's expectation matches what was
observed in-sample: 26.9 expected vs 24 observed on 11-23, 25.0 vs 24 on 11-30.

| queue | pool | 2+ classes in pool | old order: expected / one-class / median book reads | 2+ first: expected / one-class / median book reads |
|---|---|---|---|---|
| 2026-11-23 | 1,793 | 1,154 | 26.9 / 32 / 96 | 37.9 / 0 / 80 |
| 2026-11-30 | 2,759 | 1,732 | 25.0 / 39 / 74 | 35.4 / 0 / 65 |
| 2026-12-07 | 4,073 | 2,047 | 30.3 / 49 / 193 | 45.6 / 0 / 111 |

**What it costs.**
- The draw moves toward less-read books. On 12-07 the median falls from 193 to 111 book reads.
- One-class pages wait while 2,047 multi-class rows remain. At 80 a week, that is effectively until inflow slows.
  They are not marked not-confirmed and are not dropped from the queue.
- The confirmation rate the digest will report rises because of the order, not because the pages got worse. The
  second read's rate was never a library rate; read it per class bucket from now on.

**Caveats.**
- 187 verdicts from one Gemini reader. "Confirmed" means the second family agreed, not that the error is real.
  Gemini may miss single real errors more often than it misses pages with many errors.
- The expected counts are a model fitted on the same 187 verdicts. The "other languages" buckets rest on 12 pages.
- The 12-07 queue's top rows are all Latin, where the class count's effect is best measured.

**Next.** The first week drawn with the new order gives an out-of-sample check: the replay predicts about 46 of
80 confirmed. It also needs the agy account back (v3 #182); the 12-07 read did not run.
