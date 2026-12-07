---
stage: ocr
measure: judged
languages: [la]
scripts: [Latn]
canons: []
n_books: 30
n_pages: 30
verdict: "No route decided for latin-flash3/print; no difference shown between the two corrections. On 30 flagged pages (30 books), the stored Flash 3 text was accepted on 24/30 with wrong text on 2. Opus correcting it was accepted on 30/30 (better on 24 pages, worse on 0, sign test p 0.03); Gemini 4 Hydrogen low correcting it on 29/30 (better 8, worse 0, p 0.06). Opus against Hydrogen (30/30 against 29/30) is inside the noise floor (1 of 6 repeat pairs flips accept)."
status: undecided
decision: "The cell stays HOLD. rules.json carries the new k/n for 3flash, 3flash>opus (route 3flash>opus-correct) and 3flash>agy-h4-low (route 3flash>hydrogen-low); a scratch rebuild still gives HOLD, because no rated route has defect rates that pass. current.json and ocr-routing-table.json are untouched. 24 pages got the Opus read (each better than the stored text, no wrong text) and were re-translated on the live translation route. #1409."
feeds: "route"
supersedes: []
superseded_by: null
issue: [1409]
router_evidence: [latin-flash3]
defect_rates: "scripts/eval/route-judge-6740/results/route-latin-flash3-print-2026-12-01/defect-rates.json"
---
PRIOR ART: `2026-11-13-flash3-cell-tests-8632.md` and `2026-11-12-latin-flash3-live-route-8632.md` (the same cell's earlier test, whose design this replicates: 3flash 30/40, 3flash>agy-flash-low 33/38, 3flash>opus 29/30), `2026-11-14-hydrogen-paired-run-218.md` (3flash>hydrogen-low 24/29 on this cell), and `2026-10-26-router-tests-idle-quota-6740.md` (3flash 21/30, 3flash>agy-flash-low 23/30).

## 2026-12-01 · Which route repairs the 1,682 flagged Latin print pages in latin-flash3/print? (#1409)

**Why.** The QA streams flagged 1,682 pages in router cell `latin-flash3/print`. The cell binds no route, so the repair queue (`scripts/eval/error-zoo/repair-queue.mjs`) gives them the status `no-route` and no repair wave can touch them. This spare-lane test used the account's expiring weekly quota to settle the route and repair the pages it judged.

**Design.** This is a route question, with arms 3flash (the stored text), 3flash>opus-correct and 3flash>hydrogen-low, and 3flash as baseline. The pages are 30 of the cell's no-route pages, one per book, taken from the most-read books first (`spare-route-test.mjs pages`); human-edited pages and pages rewritten since they were flagged were dropped. The judge is Opus through agy-opus (`judge.mjs --judge=agy-opus`), blind, with the image open and one page per call. Each arm had a wrong-page control and every control passed. There were 6 repeat pairs for the noise floor and 88 verdicts in all, and no quota or 429 answer cut the run short. The score file is `scripts/eval/route-judge-6740/results/route-latin-flash3-print-2026-12-01/paired-score.json` (paired-arm.mjs).

**The sample was flagged, not random.** Every page had already been flagged by a QA stream, so the stored text's 24/30 is a floor for this cell, not its accept rate. The gains below are gains on pages that were suspected bad.

**latin-flash3, judge Opus.**

| arm | accept | by-book 95% | wrong text | fidelity | control | misleads/1k |
|---|---|---|---|---|---|---|
| 3flash | 24/30 | 0.667–0.933 | 2/30 | 4.03 | pass | 3.29 |
| 3flash>opus-correct | 30/30 | 1–1 | 0/30 | 4.83 | pass | 0.09 |
| 3flash>hydrogen-low | 29/30 | 0.9–1 | 0/30 | 4.30 | pass | 1.51 |

- 3flash → 3flash>opus-correct: on 30 shared pages, better on 24 and worse on 0. Accept gained 6 and lost 0 (sign test p 0.03).
- 3flash → 3flash>hydrogen-low: on 30 shared pages, better on 8 and worse on 0. Accept gained 5 and lost 0 (sign test p 0.06).
- Opus against Hydrogen on accept, 30/30 against 29/30, is one page apart, which is inside the noise floor. Opus fidelity is higher (4.83 against 4.30), and Opus was rated better than the stored text on three times as many pages.
- Noise floor: when the same arm is judged twice, accept flips on 1 of 6 pages.

**Router.** The new k/n is in `rules.json` as evidence for cell latin-flash3, with a script-level copy in `evidence/by-script/route-latin-flash3-print-2026-12-01--score.json`. A scratch `build.py` rebuild gives HOLD for this cell both before and after the evidence: no rated route passes the defect rule. The live 3flash>opus route gains k/n (pooled mean .979), but it still has no defect rates. Those come from the `lane_judge_verdicts` store through route-evidence.mjs, and this flagged sample was not ingested there, because that ingest would act on the router. 3flash>agy-h4-low pools to a mean of .877 (p80 .949), also with no defect rates, and its stage is off the menu (`menu.off_menu_stages`; #1472 owns that). The live table (`2026-11-01-validated-7263`) already says HOLD, so nothing moves.

**What was written.** Each page keeps its best read. 25 pages qualified because the judge accepted an arm's read with higher fidelity than the stored text and no wrong text: 24 were Opus reads and 1 was a Hydrogen read.
- OCR: the 24 Opus reads were written with `cli-ocr.mjs apply --only`, under run id `spare-route-20261201-main-ocr`. The normal writer guards applied and a page_revisions snapshot was taken.
- The one Hydrogen read (page `6959afa11dfc1806c080bd3a`) was refused by the guard "more transcription headers than the draft" and keeps its stored text.
- Translation: the 24 pages were re-translated on the live translation route (gemini-4-hydrogen-low through agy, rows latin-cli-agy4 ×16 and bph-cli-agy ×8), under run id `spare-route-20261201-main`. Their stale flags are cleared.
- Undo: `scripts/maintenance/revert-run.mjs --run-id spare-route-20261201-main-ocr` and `--run-id spare-route-20261201-main` (both dry runs listed 24 pages).
- The full write log is `write-runs.json` and `write-selection.json` in the results directory.

**Taken.** The brief's third arm, 3flash>agy-flash-low, could not be run, because 3.8 Flash low was withdrawn from the agy lanes (#1472). Its replacement, gemini-4-hydrogen-low, was run as the third arm instead. The correction prompt template was copied into the results directory (`fc-correct-prompt.txt`), because `fc-prompt.mjs` refuses the moved prompt path.

### Replicated?

Partly. The direction matches the cell's earlier tests: 3flash>opus was 29/30 there and is 30/30 here, and 3flash>hydrogen-low was 24/29 there and is 29/30 here. But this is one flagged draw with one judge family. Deciding the cell needs defect rates for the live route, which means judged lane verdicts in `lane_judge_verdicts`. A second flagged draw would not provide them.
