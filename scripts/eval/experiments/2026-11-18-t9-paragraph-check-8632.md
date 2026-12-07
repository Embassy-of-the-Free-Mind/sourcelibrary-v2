---
stage: translation
measure: [judged]
languages: [la, en, grc, ar, sa, ko, de, it, fr, nl, es, ru]
scripts: [Latn, Grek, Arab, Deva, Hang, Cyrl]
canons: []
n_books: 348
n_pages: 1548
status: informational
feeds: [detector]
superseded_by: null
router_evidence: "none — deterministic check on stored text, no route compared"
defect_rates: "none — measures a detector against stored audit labels"
verdict: "Paragraph-aligned counts do not reach the bar set before the run. On the held-out half of books in the paired-fifths frame (160 T9 pages, 619 clean), the check finds 29% of T9 pages at 16% false flags, precision 0.04 at the 2.2-per-100 T9 rate, AUC 0.57 [0.51, 0.63] against a bar of 0.65. It does beat the page-level sentence ratio on that half (AUC +0.07 to +0.19), but not reliably on the other half (−0.02 to +0.13). A planted-loss control finds 92.5% of removed paragraphs and 77% of removed half-paragraphs, so the check works on losses of that size. The real T9 pages it misses are therefore probably smaller losses, and 39% of them could not be scored at all."
decision: "No guard and no predictor feature ships. The O5 half of v3#45's next test (ink density per book) needs page images and was not run."
---

PRIOR ART: `scripts/lib/ocr-english-checks.mjs` `sentenceShortfall` and `scripts/eval/error-zoo/detector-suite.mjs` (page-level sentence ratio, T9 AUC 0.55, the baseline here); `2026-11-12-free-ocr-english-checks-8632.md` (the suite this extends).

## 2026-11-18 · Do paragraph-aligned counts find silent omissions in the English? (v3#45, v2#8632)

Script: `scripts/eval/error-zoo/t9-paragraph-check.mjs`. Labels: the weekly loop's `labels.jsonl` of 2026-11-16. No model, no spend, no writes; the page text was a read-only fetch of 4,238 pages.

**Fixed before any page text was fetched.** Thresholds, frames, halves and both bars. A label counts only if it is not stale and the stored OCR and English still carry the timestamps the reader saw.

- **The check.** Align source and English paragraphs, then take the share of source characters in units whose English is short against the language's norm. Flag at 0.20 or more. Pages with fewer than two source paragraphs are unscored and count as not flagged.
- **Primary frame.** Paired-fifths checks only, so positives and clean pages come from one instrument.
- **Bars.** Predictor feature: held-out AUC of at least 0.65, with its lower bound above the baseline's AUC. Guard: precision of at least 0.5 at the T9 random rate.

**Result, paired-fifths frame.** Halves split by book id parity. B is the held-out read; nothing was tuned on A.

| | half A | half B (held out) |
|---|---|---|
| T9 pages / clean pages | 135 / 634 | 160 / 619 |
| recall [95%] | 0.26 [0.19, 0.34] | 0.29 [0.22, 0.36] |
| false flags on clean [95%] | 0.16 [0.14, 0.20] | 0.16 [0.13, 0.19] |
| precision at 2.2 per 100 | 0.03 | 0.04 |
| AUC, all pages [95%] | 0.56 [0.51, 0.62] | 0.57 [0.51, 0.63] |
| AUC, scored pages only | 0.63 | 0.64 |
| baseline AUC (page-level sentence ratio) | 0.50 | 0.44 |
| AUC gain over baseline [95%, book bootstrap] | −0.02 to +0.13 | +0.07 to +0.19 |

Both bars fail. With weekly-audit random pages as the clean set (56 and 63 pages), the held-out AUC is 0.54 [0.46, 0.61], which agrees.

**Control, added after the first read, so a diagnostic and not part of the fixed test.** On 816 clean pages with three or more English paragraphs:

| planted loss | flagged [95%] |
|---|---|
| longest English paragraph removed | 92.5% [90.5, 94.1] |
| second half of the longest paragraph removed | 77.3% [74.3, 80.1] |

**What this says.**
1. The alignment works. A loss of paragraph size is visible to it.
2. The real T9 pages it misses are probably smaller losses, such as a dropped line, poem or clause. This run did not measure the size of the real losses, so that is an inference from the control.
3. Paragraph counts are unlikely to be the route to T9. A check that could see a dropped line would have to compare the content of the two texts.

**Caveats.**
- 116 of the 295 T9 pages (39%) could not be scored. 77 are in languages with too few pages for a norm (CJK 25, Sanskrit 23, Hebrew 6, others 23), and 39 have a single source paragraph. The scored-only AUC row shows the check without that loss, and it still misses the bar.
- The clean pages are "no serious finding" from one reader, so some carry omissions the reader missed.
- The baseline's AUC counts unjudgeable pages as unflagged, which lowers it.
