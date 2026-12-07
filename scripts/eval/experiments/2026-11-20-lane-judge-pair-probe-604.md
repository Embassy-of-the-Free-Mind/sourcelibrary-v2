---
stage: ocr
measure: [agreement, judged]
languages: [la, it]
scripts: [Latn]
canons: []
n_books: 15
n_pages: 15
verdict: "A probe, not a test. The pair call agreed with the single-page verdict on 11 of 15 pages; all 4 flips went one way (single reject, pair accept: 4 of the 8 rejected pages). The pair call reads as the more lenient judge of a page's transcription."
status: superseded
decision: "Do not switch the nightly lane judge to the pair shape on this evidence: its accepts would not pool with the single-page router evidence. A switch needs a paired test with a noise floor first (DECISION on v3#604)."
feeds: judge
superseded_by: 2026-11-20-lane-judge-pair-604.md
issue: [604]
router_evidence: "none — no route is compared; two judge shapes are compared on the same stored text"
defect_rates: "none — 15 picked pages, 8 chosen because the single judge rejected them"
---
PRIOR ART: `2026-11-09-callshape-prereg-8478.md` / `-results-8478.md` (the pair shape validated against planted
errors; never compared with the single-page route-judge verdict of the same text) and
`2026-10-28-lane-judge-sampler-first-run-7611.md` (the single-page lane judge whose verdicts are re-read here).

## 2026-11-20 · Does judging a page with its facing neighbour keep the verdict the router uses? A 15-call probe (#604)

Runner: `scripts/eval/lane-judge-pair-probe-604/run.mjs` (`select`, `judge`, `report`). The 15 pages and the reading
rule were committed (59f5bf1d0) before the first call.

### Question
The nightly lane judge reads one page a call, a shape doctrine retired (`RETIRED_PATTERNS` single-page-qa). The
proposal on v3#604 is to judge the written page with its facing neighbour, by the paired-fifths pair call. The router
table uses one accept or reject per page. Does the pair call give the same one?

### Method
- Frame: 166 live `lane_judge_verdicts` of the random stratum (kind `item`, OCR task) with a parsed verdict.
- 15 pages, one a book, in the order of sha256(`604|page_id`): 8 the single judge rejected, 7 it accepted, each still
  holding the text it was judged on, each with a neighbour page that has text and an image.
- One Opus call a page (`claude -p`, this box's subscription): the paired-fifths prompt (`batchPrompt`) on the page
  and its neighbour, both scans. The page's own `accept` is compared with the stored single-page `accept`.
- 15 calls, none failed. No write to Mongo.

### Result
| | pair accept | pair reject |
|---|---|---|
| single accept (7) | 7 | 0 |
| single reject (8) | 4 | 4 |

Agreement 11 of 15. The rule fixed beforehand read 13 or more as "no sign of a change" and 10 or fewer as "different
instruments"; 11 falls between, and the direction settles it: every flip is a page the single call rejected and the
pair call accepted. The four that stayed rejected are all `latin-blank` / `agy-flash-low@4-written`; the four that
flipped are three `pero>agy-flash-low` pages and one `@4` page. One page of 15 got a material page-break defect from
the pair call (a dropped passage), on a page both calls accepted.

### What it does not show
- The single judge's repeat noise was not measured, so a flip mixes the neighbour's effect, the second layer the pair
  prompt asks about (the English), and judge noise. n is 15.
- The pair prompt gives the transcription with editorial wrappers stripped; the single prompt gives the stored text.
- Nothing about which judge is right: no page was read by eye.

### What follows
A switch of shape would make the lane judge's accepts higher than the single-page evidence already in the router
table for the same routes, for a reason that is not the routes. The pair shape may still be the better instrument (it
saw a break defect the single call cannot), but it has to enter as a new instrument with its own controls, after a
paired test of about 60 pages with repeat calls, not as a flag flip.
