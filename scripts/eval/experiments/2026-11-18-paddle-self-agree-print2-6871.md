---
stage: ocr
measure: judged
languages: [lzh]
scripts: [Hani]
canons: []
n_books: 351
n_pages: 1022
verdict: "PASS for both preregistered rules on 1,022 fresh Chinese print pages. A layout-on Paddle re-read that differs from the stored layout-off read by >= 20% (rule A, order-sensitive) flags 11.2% of pages, and Opus judged 27/45 of them material (60%, Wilson 45-73%), 3.0x the 20% (6/30) of pages neither rule flags. The order-insensitive rule B (bag >= 0.08) flags 11.1%: 24/46 material (52%), 2.6x. Controls 5/5. Together they flag 15% of pages at 57% precision and catch an estimated third of the materially wrong pages."
status: informational
decision: null
superseded_by: null
issue: [6871]
feeds: detector
router_evidence: "none — a wrong-page detector (Paddle vs Paddle disagreement) tested against blind Opus verdicts on the lane's stored text; it adds no route k/n, and a routing row using it is a pending decision"
defect_rates: "none — it measures a detector, not a route; verdicts are page-level material/minor, not defects per 1,000 words"
---
## 2026-11-18 · Stage 3: stricter self-agreement flags on fresh Chinese print (#6871)

PRIOR ART: stage 1 (`2026-11-17-paddle-self-agree-6871.md`, Siku, PASS) and stage 2
(`2026-11-17-paddle-self-agree-print-6871.md`, print at d ≥ 0.05, FAIL: too broad). Thresholds fixed on stage 2's pages,
tested here on new ones. Preregistration `scripts/eval/paddle-self-agree-6871/PREREG-print2.md`; data
`scripts/eval/results/paddle-self-agree-6871/print2/`.

**Design.** 1,022 pages from 351 books of the #6101 Chinese print lane, none drawn in stage 2. One GPU arm (layout on,
19 min on gex45). Rule A: symmetric Han CER between stored and re-read ≥ 0.20. Rule B: characters one read has and the
other lacks, over both lengths, ≥ 0.08. Judged blind by Opus against the image: 30 drawn from A, 30 from B, 30 from
neither, 5 planted controls. Each rule scored on every judged page it flags. $0.

**Result.**

| group | flags (of 1,022) | judged | clean | minor | material | material rate (Wilson) | vs neither |
|---|---|---|---|---|---|---|---|
| A: order ≥ 0.20 | 114 (11.2%) | 45 | 8 | 10 | 27 | 60% (45–73%) | 3.0x |
| B: bag ≥ 0.08 | 113 (11.1%) | 46 | 10 | 12 | 24 | 52% (38–66%) | 2.6x |
| neither | 866 | 30 | 12 | 12 | 6 | 20% (10–37%) | |
| controls | | 5 | | | 5 | 5/5 caught | |

- Both rules pass all three bars (≥ 50% material, ≥ 2x neither, controls).
- Overlap: 71 pages are flagged by both. Judged: both 17/31 material, A only 10/14, B only 7/15. The union flags 156
  pages (15.3%) at 34/60 = 57% material.
- **Recall is low.** With 20% of unflagged pages material, the union catches an estimated 34% of the materially wrong
  pages (rough: the neither-group rate rests on 30 pages). The flag finds the worst pages, not most bad ones.
- No page was judged unusable in any group.

**Reading it.** On Chinese print, a layout-flipped Paddle re-read is a usable high-precision first cut at ≥ 20%
disagreement: it sends about one page in nine to correction, and more than half of those need it. Rule A is the simpler
and slightly stronger of the two; B adds little beyond it. It does not replace a broader screen: most material errors
sit on pages the two Paddle reads agree on (the same model makes the same misreads). For those, only a different reader
(a second engine, or Opus) can see the error.

**Proposed use.** Route Chinese print pages with order-sensitive disagreement ≥ 0.20 to Opus correction of the stored
draft (the #6561 method). Cost of the flag: one layout-on re-read, about 0.7 s a leaf on gex45. A routing-table row and
the correction run are decisions, not taken here.
