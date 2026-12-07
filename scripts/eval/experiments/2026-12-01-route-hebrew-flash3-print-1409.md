---
stage: ocr
measure: judged
languages: [he]
scripts: [Hebr]
canons: []
n_books: 30
n_pages: 30
verdict: "No route decided for hebrew-flash3/print, but Opus correction is far ahead. On 30 flagged print pages (30 books), the stored Flash 3 text was accepted on 1/30, with wrong text on 26. Opus correcting it was accepted on 18/30 (better on 27 pages, worse on 1; accept gained 17 and lost 0). Gemini 4 Hydrogen low correcting it was accepted on 3/30 (better on 14, worse on 0; accept gained 3 and lost 1, sign test p 0.63). Opus still leaves wrong text on 8/30 pages, so the router holds the cell on the hard floor."
status: undecided
decision: "The cell stays HOLD. The reason changes from 'the live route 3flash>opus has no defect verdicts' to 'hard floor: no rated route clears it'. bound_route is still 3flash>opus. rules.json carries the new k/n for 3flash, for 3flash>opus (route 3flash>opus-correct) and for a new route row 3flash>agy-h4-low (route 3flash>hydrogen-low). current.json and ocr-routing-table.json are untouched. 17 pages got the Opus read (accepted, better than the stored text, no wrong text) and were re-translated on the live translation route. 5 pages with invented stored text that no arm repaired had their English withheld. #1409."
feeds: "route"
supersedes: []
superseded_by: null
issue: [1409]
router_evidence: [hebrew-flash3]
defect_rates: "scripts/eval/route-judge-6740/results/route-hebrew-flash3-print-2026-12-01/defect-rates.json"
---
PRIOR ART: `2026-10-28-router-tests-agy-flash-low-gpu-draft-7263.md` is the cell's first test. It found Hebrew 3 Flash 7/30 overall with invented text on 15/30, and 3flash>agy-flash-low 7/28. Its print slice is 4 pages (3flash 1/4, 3flash>agy-flash-low 0/4). `2026-11-13-hebrew-mss-cell-8632.md` tested the manuscript stratum, where 3flash>opus scored 13/29 corrected pages and opus-read 20/44. `2026-12-01-route-latin-flash3-print-1409.md` and `2026-12-01-route-arabic-flash3-manuscript-1409.md` are the same day's spare-route tests, and this run copies their design step for step.

## 2026-12-01 · Which route repairs the 240 flagged Hebrew print pages in hebrew-flash3/print? (#1409)

**Why.** The QA streams flagged 240 pages in router cell `hebrew-flash3/print`. The cell binds no route, so the repair queue (`scripts/eval/error-zoo/repair-queue.mjs`) gives them the status `no-route`, and no repair wave can touch them. This spare-lane test used the account's expiring weekly quota to try to settle the route and to repair the pages it judged.

**Design.** This is a route question with three arms: 3flash (the stored text), 3flash>opus-correct (`correct.mjs`, the live route's shape, run through `claude -p` on this box) and 3flash>hydrogen-low (agy correcting the stored read with the fc template `0601ef30e816f7a7`, one page a call). The baseline is 3flash. The pages are 30 of the cell's no-route pages, one per book, taken from the most-read books first (`spare-route-test.mjs pages`). None were dropped: no page was human-edited, rewritten since the queue was built, or under 300 characters. The judge was Opus through agy-opus (`judge.mjs --judge=agy-opus`), blind, with the image open and one output per call. Each arm had a wrong-page control, and every control passed. There were 6 repeat pairs for the noise floor and 99 verdicts in all. No quota or 429 answer cut the run short. The Opus judge passes self-preference on ocr/print (`rules.json` judge_validity). The score file is `scripts/eval/route-judge-6740/results/route-hebrew-flash3-print-2026-12-01/paired-score.json` (paired-arm.mjs).

**The sample was flagged, not random.** Every page had already been flagged by a QA stream, so the stored text's 1/30 is a floor for this cell, not its accept rate. The gains below are gains on pages that were already suspected bad.

**hebrew-flash3/print, judge Opus.**

| arm | accept | by-book 95% | wrong text | fidelity | control | misleads/1k | wrong text/1k |
|---|---|---|---|---|---|---|---|
| 3flash | 1/30 | 0–0.1 | 26/30 | 2.50 | pass | 10.05 | 13.92 |
| 3flash>opus-correct | 18/30 | 0.433–0.767 | 8/30 | 3.73 | pass | 3.37 | 0.91 |
| 3flash>hydrogen-low | 3/30 | 0–0.2 | 23/30 | 3.00 | pass | 10.82 | 9.48 |

- 3flash → 3flash>opus-correct: on 30 shared pages, better on 27 and worse on 1. Accept gained 17 and lost 0.
- 3flash → 3flash>hydrogen-low: on 30 shared pages, better on 14 and worse on 0. Accept gained 3 and lost 1 (sign test p 0.63).
- Noise floor: when the same arm is judged twice, accept flips on 0 of 6 pages.
- The defect classes most often named on the Opus correction are O6 (a meaning-changing misread, 20/30 pages), E2 (11/30) and O8 (silent normalisation, 8/30). The stored text carries O6 on 29/34 pooled pages. Hydrogen fixes surface errors but keeps the misreads (O6 27/30), which is why its fidelity rises while its accept rate barely moves.

**Router.** The new k/n is in `rules.json` as evidence for cell hebrew-flash3, with a script-level copy in `evidence/by-script/route-hebrew-flash3-print-2026-12-01--score.json`. A scratch `build.py` rebuild still gives HOLD for hebrew-flash3/print, now for "hard floor: no rated route clears it". 3flash and 3flash>agy-h4-low are blocked by the hard floor. The live 3flash>opus pools to 18/30 (mean .64, p80 .01) and still has no defect rates. Those come from the `lane_judge_verdicts` store through route-evidence.mjs, and this flagged sample was not ingested there, because that ingest would act on the router. The cell's `bound_route` stays 3flash>opus. Nothing in the live table moves.

**What was written.** Each page keeps its best read. 17 pages qualified because the judge accepted the Opus read, rated it above the stored text and found no wrong text in it. No Hydrogen read qualified on its own.
- OCR: the 17 Opus reads were written with `cli-ocr.mjs apply --only --by-eye` under run id `spare-route-20261201-l7a-ocr`. The by-eye rows record the blind judge's acceptance (`byeye-written.jsonl`). The normal writer guards applied, a page_revisions snapshot was taken, and 0 pages were skipped.
- Translation: the 17 pages were re-translated on the live translation route (gemini-4-hydrogen-low through agy, rows flash-measured-cli-agy ×11 and bph-cli-agy ×6) under run id `spare-route-20261201-l7a`. 17 were written and 0 skipped.
- Undo: `scripts/maintenance/revert-run.mjs --run-id spare-route-20261201-l7a-ocr` and `--run-id spare-route-20261201-l7a`.
- Contained: on 5 pages (5 books; `contained.tsv`), the judge found invented stored text (O1) and no arm was accepted. Those books are held under `--reason hebrew-flash3-invented-1409` (2 newly held, 3 already held for another reason), and the 5 pages' English was withheld (`withhold-stale-translations.mjs --by-eye-pages`). To undo: `restore-withheld-translation.mjs --book=<id>`, and `hold-pipeline-books.mjs --release-held --reason hebrew-flash3-invented-1409 --apply`.
- The full write log is in `write-runs.json` and `write-selection.json` in the results directory.

**Taken.** The brief's third arm, 3flash>agy-flash-low, could not be run, because 3.8 Flash low was withdrawn from the agy lanes (#1472). Its replacement, gemini-4-hydrogen-low, ran as the third arm instead. The correction prompt template was copied into the results directory (`fc-correct-prompt.txt`), because `fc-prompt.mjs` refuses the moved prompt path.

### Replicated?

Partly. The direction matches every earlier test of this cell and of its siblings: agy correction does not repair the stored 3 Flash Hebrew (0/4 on print on 2026-10-28, 3/30 here), and Opus correction does (13/29 on manuscripts, 18/30 here). But this is one flagged draw with one judge family. Opus still leaves wrong text on 8/30 print pages, so a route that clears the hard floor needs a better first read, not just a better corrector. Deciding the cell needs defect rates for the live route from `lane_judge_verdicts`, and a second flagged draw would not provide them.
