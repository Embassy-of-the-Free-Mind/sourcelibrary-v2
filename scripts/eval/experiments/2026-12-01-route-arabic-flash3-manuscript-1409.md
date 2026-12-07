---
stage: ocr
measure: judged
languages: [ar]
scripts: [Arab]
canons: []
n_books: 30
n_pages: 30
verdict: "No route decided for arabic-flash3/manuscript, but the Opus correction is far ahead. On 30 flagged manuscript pages (30 books), the stored Flash 3 text was accepted on 6/30 with wrong text on 20. Opus correcting it was accepted on 23/30 (better on 24 pages, worse on 0; accept gained 17, lost 0). Gemini 4 Hydrogen low correcting it was accepted on 9/30 (better 12, worse 0, sign test p 0.25). Opus against Hydrogen on the same pages: 15 accepted by Opus only, 1 by Hydrogen only (p < 0.001). The router still holds the cell, because two Opus reads carry a page-order defect (I6, a right-to-left spread read in the wrong order), and that class blocks a route under the hard floor."
status: undecided
decision: "The cell stays HOLD, now for 'hard floor: no measured route clears it' instead of '< 10 pages a route'. rules.json carries the new k/n for 3flash, 3flash>opus (route 3flash>opus-correct) and a new route row 3flash>agy-h4-low (route 3flash>hydrogen-low). current.json and ocr-routing-table.json are untouched. 20 pages got the Opus read (each accepted, better than the stored text, no wrong text) and 19 of them were re-translated on the live translation route. #1409."
feeds: "route"
supersedes: []
superseded_by: null
issue: [1409]
router_evidence: [arabic-flash3]
defect_rates: "scripts/eval/route-judge-6740/results/route-arabic-flash3-manuscript-2026-12-01/defect-rates.json"
---
PRIOR ART: `2026-10-28-router-tests-agy-flash-low-gpu-draft-7263.md`, the cell's earlier test (arabic-flash3: 3flash 10/30, 3flash>agy-flash-low 13/29), which drew printed pages only (handwritten pages were excluded). That left the manuscript split with fewer than 10 pages a route. `2026-12-01-route-latin-flash3-print-1409.md` is the same day's spare-route test of latin-flash3/print, and this run copies its design step for step.

## 2026-12-01 · Which route repairs the 411 flagged Arabic manuscript pages in arabic-flash3/manuscript? (#1409)

**Why.** The QA streams flagged 411 pages in router cell `arabic-flash3/manuscript`. The cell binds no route, so the repair queue (`scripts/eval/error-zoo/repair-queue.mjs`) gives them the status `no-route` and no repair wave can touch them. This spare-lane test used the account's expiring weekly quota to try to settle the route and to repair the pages it judged.

**Design.** This is a route question. The arms are 3flash (the stored text), 3flash>opus-correct (`correct.mjs`, the live route's shape) and 3flash>hydrogen-low (agy correcting the stored read with the fc template, one page a call). The baseline is 3flash. The pages are 30 of the cell's 120 published no-route pages, one per book, taken from the most-read books first (`spare-route-test.mjs pages`). Three were dropped: a title page and two books held as wrong-leaf containments. No page was human-edited, and none had been rewritten since the queue was built. The judge was Opus through agy-opus (`judge.mjs --judge=agy-opus`): blind, with the image open and one page per call. Each arm had a wrong-page control, and every control passed. There were 6 repeat pairs for the noise floor and 98 verdicts in all. No quota or 429 answer cut the run short. The score file is `scripts/eval/route-judge-6740/results/route-arabic-flash3-manuscript-2026-12-01/paired-score.json` (paired-arm.mjs).

**The sample was flagged, not random.** Every page had already been flagged by a QA stream, so the stored text's 6/30 is a floor for this cell, not its accept rate.

**arabic-flash3 (manuscript), judge Opus.**

| arm | accept | by-book 95% | wrong text | fidelity | control | misleads/1k | wrong text/1k |
|---|---|---|---|---|---|---|---|
| 3flash | 6/30 | 0.067–0.333 | 20/30 | 3.23 | pass | 11.84 | 5.45 |
| 3flash>opus-correct | 23/30 | 0.6–0.9 | 2/30 | 4.23 | pass | 2.24 | 0.56 |
| 3flash>hydrogen-low | 9/30 | 0.133–0.467 | 12/30 | 3.67 | pass | 7.26 | 2.11 |

- 3flash → 3flash>opus-correct: on 30 shared pages, better on 24 and worse on 0. Accept gained 17 and lost 0.
- 3flash → 3flash>hydrogen-low: on 30 shared pages, better on 12 and worse on 0. Accept gained 3 and lost 0 (sign test p 0.25).
- 3flash>opus-correct against 3flash>hydrogen-low: 15 pages were accepted by Opus only and 1 by Hydrogen only (sign test p < 0.001). Opus fidelity was higher on 14 pages and lower on none.
- Noise floor: when the same arm is judged twice, accept flips on 2 of 6 pages. That is a wide floor, but a flip has no direction, so it cannot produce a 17–0 or 15–1 split.

**Why the router still holds.** In a scratch `build.py` rebuild with this evidence, the cell goes from "HOLD (< 10 pages a route)" to "HOLD (hard floor: no measured route clears it)". 3flash>opus pools to a mean of .76 (p80 .31). What blocks it is the hard floor (`rules.json hard_floor`: invented or wrong-leaf classes, rate 0.02). Two Opus reads (pages `6a2032e518654bf8e1903b99` and `6a20330518654bf8e1904031`) were tagged I6, "pages reversed". Both are unsplit two-page spreads of right-to-left Jawi/Arabic books, read left page first. Every arm made the same I6 error on those spreads: the stored read on 3 pages, Hydrogen on 3, Opus on 2. So this is a spread-order defect of the pages, not something one route adds. Splitting those spreads, or telling the corrector the reading order, would clear it; choosing a different route would not. Hydrogen is blocked the same way, and its stage is off the menu anyway (`menu.off_menu_stages`; #1472 owns that). The live table (`2026-11-01-validated-7263`) already says HOLD, so nothing moves.

**What was written.** Each page keeps its best read. 21 pages qualified because the judge accepted an arm's read with higher fidelity than the stored text and no wrong text. All 21 were Opus reads.
- OCR: 20 Opus reads were written with `cli-ocr.mjs apply --only`, under run id `spare-route-20261201-gex45-ocr`. The normal writer guards applied and a page_revisions snapshot was taken. The guard "letters outside the book's scripts" refused one, Picatrix p.20 (`695361879c494f9f9f042508`, 5 Hebrew letters in the read), and that page keeps its stored text.
- Translation: 19 of the 20 pages were re-translated on the live row `flash-measured-cli-agy` (gemini-4-hydrogen-low through agy), under run id `spare-route-20261201-gex45`. The door refused one (`absorbs-neighbour`), and that page is still marked `translation_stale` for the stale lane.
- Undo: `scripts/maintenance/revert-run.mjs --run-id spare-route-20261201-gex45-ocr` and `--run-id spare-route-20261201-gex45`. The dry runs listed 20 and 19 pages, with nothing changed since.
- The full write log is in `write-runs.json` and `write-selection.json` in the results directory.

**Not repaired.** The judge flagged two stored 3 Flash reads as contain candidates (`score.json contain_candidates`). One was Sharḥ Qānūn Āmulī p.58, with an invented clause and a reversed negation; the Opus read replaced it. The other is Rātib Rifāʿī Or. 7613 p.10 (`6a20330218654bf8e1904000`). There, the Burda verses follow the standard printed text rather than this scribe's wording, and all three arms did the same (O3, every arm rejected at fidelity 3). It keeps its stored text, and the page is named on #1409.

**Taken.** The brief's third arm, 3flash>agy-flash-low, could not be run, because 3.8 Flash low was withdrawn from the agy lanes (#1472). Its replacement, gemini-4-hydrogen-low, was run instead, as in the latin-flash3/print test the same day. The correction prompt template was copied from that test's results directory (`fc-correct-prompt.txt`), because `fc-prompt.mjs` refuses the moved prompt path. Its rules are written for Latin (expanding abbreviations), so the Hydrogen arm was measured on the same template as the cell's earlier agy evidence, not on a prompt tuned for Arabic.

### Replicated?

No. This is one flagged draw with one judge family. The direction matches the earlier print test, where the agy correction did little better than the stored read (13/29 against 10/30), and it matches the Opus correction's lead in every other flash3 cell. Deciding the cell needs two things: the spread-order defect resolved (split the RTL spreads, or rule I6 on unsplit spreads out of the hard floor's wrong-leaf classes), and defect rates for the live route in `lane_judge_verdicts`.
