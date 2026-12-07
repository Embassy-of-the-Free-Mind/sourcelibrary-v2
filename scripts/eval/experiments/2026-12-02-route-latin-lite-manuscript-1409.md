---
stage: ocr
measure: judged
languages: [la]
scripts: [Latn]
canons: []
n_books: 30
n_pages: 30
verdict: "No route bound for latin-lite/manuscript: the hard floor blocks every rated route, but the Opus correction leads clearly. On 30 flagged manuscript pages (30 books), the stored Flash-Lite text was accepted on 3/30, with wrong text on 21. Opus correcting it was accepted on 25/30, with wrong text on 4 (better than the stored text on 29 pages, worse on 0; accept gained 22, lost 0). Gemini 4 Hydrogen low correcting it: 17/30, wrong text 13. Hydrogen low reading the image fresh: 16/30, wrong text 10. Opus beat each Hydrogen arm on the same pages (accept 9 to 1 and 10 to 1). Repeat pairs: 0/8 accept flips."
status: undecided
decision: "The cell moves from switch → agy-flash-low-read (an unmeasured default) to HOLD (hard floor: no rated route clears it) → lite>opus. rules.json carries the new k/n for lite, lite>opus (route lite>opus-correct) and two new routes, lite>agy-h4-low and agy-h4-low-read, with a manuscript-only copy in evidence/by-script/. current.json and ocr-routing-table.json are untouched. Whether to plan lite>opus for this cell, as #380 did for arabic-lite and greek-lite manuscripts, is left to Derek. 25 pages got their best read and were re-translated on the live translation route. #1409."
feeds: "route"
supersedes: []
superseded_by: null
issue: [1409]
router_evidence: [latin-lite]
defect_rates: "scripts/eval/route-judge-6740/results/route-latin-lite-manuscript-2026-12-02/defect-rates.json"
---
PRIOR ART: `2026-12-01-route-latin-flash3-manuscript-1409.md` is the same lane's test of the 3 Flash half of Latin manuscripts, and its design is replicated here (same queue frame, fc template, `correct.mjs`, one output a judge call). The arms are this cell's earlier router-test arms (`router-tests-2026-10-26`, #5924's 250 pages): lite, lite>opus-correct, lite>agy-flash-low, agy-flash-low read fresh. Before this test the cell's manuscript evidence came only from those book-grouped pilot pages (lite 7/9, lite>opus 8/9, lite>agy-flash-low 8/9; `2026-11-13-flash3-8632` table), under the 10-page minimum, so the build fell back to an unmeasured agy default.

## 2026-12-02 · Which route repairs the 226 flagged Latin manuscript pages in latin-lite/manuscript? (#1409)

**Why.** The QA streams flagged 226 pages in router cell `latin-lite/manuscript`. The cell binds no route, so the repair queue (`scripts/eval/error-zoo/repair-queue.mjs`) gives them the status `no-route`, and no repair wave can touch them. This spare-lane test used the account's expiring weekly quota to measure the candidate routes and to repair the pages it judged.

**Design.** This is a route question with four arms, all on the same 30 pages:
- lite: the stored Flash-Lite text.
- lite>opus-correct: Opus correcting the stored text (`correct.mjs`, `claude -p` on this box).
- lite>hydrogen-low: agy correcting the stored text (the fc template).
- hydrogen-low: a fresh agy read of the image, one page a call.

The baseline is lite. The pages are 30 of the cell's no-route pages, one per book, from the most-read books first (`spare-route-test.mjs pages`). One book was dropped because it is held. No page was human-edited or rewritten since the queue was built (2026-11-30). The judge is Opus through `claude -p` (`judge.mjs --judge=claude-p`). It was blind, had the image open and saw one page per call. Each arm had a wrong-page control, and every control passed. There were 8 repeat pairs and 135 verdicts in all. No quota or 429 answer cut the run short. The score file is `scripts/eval/route-judge-6740/results/route-latin-lite-manuscript-2026-12-02/paired-score.json`.

**The sample was flagged, not random.** Every page had already been flagged by a QA stream, so these rates are for suspect pages, not for the cell as a whole. The books are medieval and early modern hands: Clavicula Salomonis copies, Picatrix, Trithemius, Ficino manuscripts, Avicenna's Canon, Hildegard's Scivias, a Bible, a book of hours, a rithmomachia treatise, scholastic commentaries.

**latin-lite/manuscript, judge Opus.**

| arm | accept | by-book 95% | wrong text | fidelity | control | misleads/1k | wrong text/1k |
|---|---|---|---|---|---|---|---|
| lite | 3/30 | 0.000–0.200 | 21/30 | 2.80 | pass | 14.69 | 9.04 |
| lite>opus-correct | 25/30 | 0.700–0.967 | 4/30 | 4.27 | pass | 1.85 | 0.48 |
| lite>hydrogen-low | 17/30 | 0.400–0.733 | 13/30 | 3.67 | pass | 4.31 | 6.16 |
| hydrogen-low | 16/30 | 0.367–0.733 | 10/30 | 3.83 | pass | 5.64 | 3.30 |

- lite → lite>opus-correct: on 30 shared pages, the Opus correction was better on 29 and worse on 0. Accept gained 22 and lost 0 (sign test p < 0.001).
- lite → lite>hydrogen-low: better on 23 and worse on 1. Accept gained 15 and lost 1 (p < 0.001).
- lite → hydrogen-low: better on 25 and worse on 0. Accept gained 13 and lost 0 (p < 0.001).
- Opus against Hydrogen on the same pages: Opus was accepted where the Hydrogen correction was not on 9 pages, and the reverse on 1 (p 0.02). Against the Hydrogen fresh read it was 10 to 1 (p 0.01).
- Noise floor: when the same arm's output was judged twice, accept flipped on 0 of 8 pages, and fidelity did not change.
- The stored text's main faults are misread words that change the sense (O6, 17/30), dropped lines (O5, 10/30) and repeated lines (O4, 5/30). Both Hydrogen arms keep many of the misreadings (O6 on 11/30 and 10/30). Opus leaves O6 on 4/30.

**Judge caveat.** The Opus judge fails the self-preference check on OCR of manuscripts (`rules.json` judge_validity `ocr/manuscript`: DBG +0.43, 95% 0.20–0.66), so the Opus arm's margin over the Hydrogen arms may be overstated. No second-family judge was run. The margin over the stored text (25/30 against 3/30) is too large for that bias to explain.

**Router.** The new k/n is in `rules.json` as evidence for cell latin-lite, with a manuscript-only copy in `evidence/by-script/route-latin-lite-manuscript-2026-12-02--score.json`. Two new routes, `lite>agy-h4-low` and `agy-h4-low-read`, carry the Hydrogen arms. A scratch `build.py` rebuild moves the cell from **switch → agy-flash-low-read** (the "unmeasured here" agy default, under the 10-page manuscript minimum) to **HOLD (hard floor: no rated route clears it) → lite>opus**. With 33/39 pooled, lite>opus is the best route measured. It still has wrong text on 4 of 30 pages, and the floor blocks a route when P(that rate > 0.02) ≥ 0.9. Binding it would be a planned route (rules.json `script_split.planned`), the way #380 planned lite>opus for arabic-lite/manuscript and greek-lite/manuscript, and that is a person's call. The live table (`2026-11-01-validated-7263`) is not changed.

**What was written.** Each page keeps its best read. A read qualified when the judge accepted it, found no wrong text in it, and rated it higher in fidelity than the stored text. 25 pages qualified: 21 Opus reads, 3 Hydrogen fresh reads and 1 Hydrogen correction (`write-selection.json`).
- OCR: `cli-ocr.mjs apply --only --by-eye`, run id `spare-route-20261202-main-ocr`, with the normal writer guards and a page_revisions snapshot.
  - The 40% shared-words guard held back 6 Opus reads, because the stored text was too garbled to share words with the correct read. Their by-eye rows are the blind judge's acceptance with the image open (`byeye-written.jsonl`), as on 12-01.
  - The 50%-changed guard refused 2 Hydrogen corrections, and a by-eye row does not lift that guard. Each of those pages took its next qualifying read instead: the Hydrogen fresh read (fidelity 5) on one and the Opus read (fidelity 4) on the other.
- Translation: the 25 pages were re-translated on the live route: gemini-4-hydrogen-low through agy, rows latin-cli-agy4 (22) and bph-cli-agy (3). Run id `spare-route-20261202-main`. The stale flags were cleared.
- Undo: `scripts/maintenance/revert-run.mjs --run-id spare-route-20261202-main-ocr` and `--run-id spare-route-20261202-main`. Both dry runs list 25 books.
- Not contained: 3 stored pages are still wrong after this run: Avicenna's Canon p.524, Liber Metaphisice p.71 and Commentarii super librum sapientie p.37. Each has fidelity 2, with repeated and dropped lines in dense abbreviated hands. No arm reached the bar on them. The Opus correction came closest on p.524 (fidelity 4, one wrong-text misreading). These are misreadings of the page's own text, not text from elsewhere, so they are a finding for the repair queue, not a containment (the line the 12-01 test drew).

**Taken.**
- 3.8 Flash low was withdrawn from the agy lanes (#1472), so Gemini 4 Hydrogen low stands in for it, as in the 12-01 tests. lite>hydrogen-low stands for lite>agy-flash-low, and hydrogen-low for agy-flash-low-read.
- lite>agy-flash-low+diffqa was not run. Its span judge is 3.8 Flash high, which was also withdrawn, and its read-off prompt is written for printed pages.
- gpu>agy-flash-low was not run. Its draft is a stock GLM-OCR read on gex45, and that would have needed a second job on another box for a reader never tried on medieval hands.

### Replicated?

Partly. The direction matches the cell's pilot pages (lite>opus 8/9 then, 25/30 now) and the 12-01 latin-flash3 manuscript test, where the Opus correction also led. The Opus correction does far better here: 25/30 on lite drafts against 16/30 on 3 Flash drafts, on a different set of books. The stored text does far worse than on the pilot (3/30 against 7/9), which fits a flagged sample rather than a random one.
