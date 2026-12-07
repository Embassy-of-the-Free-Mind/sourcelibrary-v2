---
stage: ocr
measure: judged
languages: [la]
scripts: [Latn]
canons: []
n_books: 30
n_pages: 30
verdict: "No route decided for latin-flash3/manuscript: every route is below the hard floor. On 30 flagged manuscript pages (30 books), the stored Flash 3 text was accepted on 4/30, with wrong text on 24. Opus correcting it was accepted on 16/30, with wrong text on 7 (better than the stored text on 21 pages and worse on 0; accept gained 14, lost 2). Gemini 4 Hydrogen low correcting it was accepted on 7/30, with wrong text on 17 (better 11, worse 1; accept gained 4, lost 1, p 0.38). The repeat pairs gave a noise floor of 0/6 accept flips."
status: undecided
decision: "The cell moves from UNTESTED to HOLD (hard floor: no measured route clears it). rules.json carries the new k/n for 3flash, 3flash>opus (route 3flash>opus-correct) and 3flash>agy-h4-low (route 3flash>hydrogen-low), with a script-level copy in evidence/by-script/. current.json and ocr-routing-table.json are untouched. 14 pages got the Opus read and were re-translated on the live translation route. One page whose stored text is mostly invented, and which no arm repaired, was contained. #1409."
feeds: "route"
supersedes: []
superseded_by: null
issue: [1409]
router_evidence: [latin-flash3]
defect_rates: "scripts/eval/route-judge-6740/results/route-latin-flash3-manuscript-2026-12-01/defect-rates.json"
---
PRIOR ART: `2026-12-01-route-latin-flash3-print-1409.md` is the same day's test of the print half of this cell, and its design is replicated here. Its own sources are `2026-11-13-flash3-cell-tests-8632.md` and `2026-11-14-hydrogen-paired-run-218.md`. The cell had no manuscript test before this one: rules.json listed it as UNTESTED (manuscript).

## 2026-12-01 · Which route repairs the 643 flagged Latin manuscript pages in latin-flash3/manuscript? (#1409)

**Why.** The QA streams flagged 643 pages in router cell `latin-flash3/manuscript`. The cell binds no route, so the repair queue (`scripts/eval/error-zoo/repair-queue.mjs`) gives them the status `no-route`, and no repair wave can touch them. This spare-lane test used the account's expiring weekly quota to measure the candidate routes and to repair the pages it judged.

**Design.** This is a route question. The arms are 3flash (the stored text), 3flash>opus-correct (`correct.mjs`, `claude -p` on this box) and 3flash>hydrogen-low (agy, the same fc template as the print test). The baseline is 3flash. The pages are 30 of the cell's no-route pages, one per book, from the most-read books first (`spare-route-test.mjs pages`). One page was dropped because its stored text was under 300 characters. No page was human-edited or rewritten since the queue was built. The judge is Opus through agy-opus (`judge.mjs --judge=agy-opus`). It was blind, had the image open and saw one page per call. Each arm had a wrong-page control, and every control passed. There were 6 repeat pairs and 100 verdicts in all. No quota or 429 answer cut the run short. The score file is `scripts/eval/route-judge-6740/results/route-latin-flash3-manuscript-2026-12-01/paired-score.json`.

**The sample was flagged, not random.** Every page had already been flagged by a QA stream, so these rates are for suspect pages, not for the cell as a whole. Most of these books are medieval hands with heavy abbreviation: herbals, geomancy, astrology, Ars notoria, Picatrix.

**latin-flash3/manuscript, judge Opus.**

| arm | accept | by-book 95% | wrong text | fidelity | control | misleads/1k | wrong text/1k |
|---|---|---|---|---|---|---|---|
| 3flash | 4/30 | 0.033–0.267 | 24/30 | 2.80 | pass | 10.38 | 9.91 |
| 3flash>opus-correct | 16/30 | 0.367–0.700 | 7/30 | 3.73 | pass | 4.33 | 0.68 |
| 3flash>hydrogen-low | 7/30 | 0.100–0.400 | 17/30 | 3.13 | pass | 9.56 | 5.31 |

- 3flash → 3flash>opus-correct: on 30 shared pages, the Opus correction was better on 21 and worse on 0. Accept gained 14 and lost 2 (sign test p < 0.001). `judge.mjs score` counts the loss differently, as worse on 2 with wrong text added on 1.
- 3flash → 3flash>hydrogen-low: better on 11 and worse on 1. Accept gained 4 and lost 1 (p 0.38), which is not a difference.
- Noise floor: when the same arm's output was judged twice, accept flipped on 0 of 6 pages.
- The stored text's main fault is misread words that change the sense (O6, on 20/30 pages), plus invented lines (O1, 5/30). Hydrogen keeps most of the misreadings (O6 on 15/30). Opus removes most of them (O6 on 4/30), and in one case it gave only one page of a two-page spread (I3).

**Router.** The new k/n is in `rules.json` as evidence for cell latin-flash3, with a manuscript-only copy in `evidence/by-script/route-latin-flash3-manuscript-2026-12-01--score.json`. A scratch `build.py` rebuild moves the cell from UNTESTED to **HOLD (hard floor: no measured route clears it)**. Each of the three routes has at least one invented or wrong-leaf page, and the floor blocks a route when P(that rate > 0.02) ≥ 0.9. The best route measured, 3flash>opus at 16/30, still leaves wrong text on about one page in four. On these hands no route measured so far is one the router can bind. The decision, if one is made, is whether Opus correction is good enough for manuscripts as a planned route (the way greek-flash3/manuscript is planned), and that is a person's call. The live table (`2026-11-01-validated-7263`) is not changed.

**What was written.** Each page keeps its best read. 14 pages qualified, meaning the judge accepted an arm's read with higher fidelity than the stored text and no wrong text. All 14 were Opus reads.
- OCR: `cli-ocr.mjs apply --only --by-eye`, run id `spare-route-20261201-cloudlayer-ocr`, with the normal writer guards and a page_revisions snapshot. The 40% shared-words guard held 6 of the 14 back, because the stored text was too garbled to share words with the correct read. Their by-eye rows are the blind judge's acceptance with the image open (`byeye-written.jsonl`), as #8632 did.
- Translation: the 14 pages were re-translated on the live route (gemini-4-hydrogen-low through agy, row latin-cli-agy4), run id `spare-route-20261201-cloudlayer`.
- Undo: `scripts/maintenance/revert-run.mjs --run-id spare-route-20261201-cloudlayer-ocr` and `--run-id spare-route-20261201-cloudlayer`. Both dry runs list 14 pages.
- Contained: page 2 of book `6990689d249ce014347d6f65` (a medical-astrological compendium). Most of its stored text is invented letter strings, and both corrections also failed (fidelity 2, wrong text). The book is held (`flash3-invented-1409`) and that page's English is withheld (`contained.tsv`). Four other stored pages had invented spans on an otherwise correct page. As in #8632, that is a finding, not a containment, and 1 of the 4 got its Opus read above.

**Taken.** The brief's third arm, 3flash>agy-flash-low, could not be run, because 3.8 Flash low was withdrawn from the agy lanes (#1472). Its replacement, gemini-4-hydrogen-low, was run instead, as in the print test.

### Replicated?

No. This is the cell's first manuscript test. The direction matches the print half (Opus correction > Hydrogen > stored), but every manuscript rate is far lower than its print counterpart. Opus correction is 16/30 here against 30/30 on print, and the stored text is 4/30 against 24/30. So the print result does not carry over to manuscripts.
