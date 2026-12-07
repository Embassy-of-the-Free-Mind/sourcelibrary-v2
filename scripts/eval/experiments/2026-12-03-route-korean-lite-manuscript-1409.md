---
stage: ocr
measure: judged
languages: [ko]
scripts: [Hani, Hang]
canons: []
n_books: 29
n_pages: 29
verdict: "No route bound for korean-lite/manuscript, but the arms differ clearly. On 29 flagged Korean manuscript pages (29 books, 26 of them hanmun), the stored Flash-Lite text was accepted on 0/29, with wrong text on 27. Opus correcting it was accepted on 21/29, with wrong text on 6 (better than the stored text on 26 pages, worse on 0). Gemini 4 Hydrogen low reading the image fresh (standing in for agy-flash-low-read): 15/29, wrong text 11. Hydrogen low correcting the stored text: 10/29, wrong text 15. Repeat pairs: 0/8 accept flips."
status: undecided
decision: "The cell stays HOLD. The reason moves from 'the defect rates are not split by script type' to 'no defect verdicts: only lite is rated', because the Hydrogen stages are off the menu (#218, #1525) and Opus is the bar, not a candidate. rules.json carries the new k/n for lite and three new routes on the korean-lite row: lite>opus, lite>agy-h4-low and agy-h4-low-read. A manuscript-only copy is in evidence/by-script/. current.json and ocr-routing-table.json are untouched. Whether to plan lite>opus for this cell, as for the other manuscript cells, is left to Derek. 27 pages got their best read; 25 were re-translated on the live route. #1409."
feeds: "route"
supersedes: []
superseded_by: null
issue: [1409]
router_evidence: [korean-lite]
defect_rates: "scripts/eval/route-judge-6740/results/route-korean-lite-manuscript-2026-12-03/defect-rates.json"
---
PRIOR ART: `2026-12-02-route-latin-lite-manuscript-1409.md` is the same lane's test of the Latin Flash-Lite manuscript cell. Its design is replicated here: the same queue frame, the fc template copied from it, `correct.mjs`, one output a judge call, and its four arms. The korean-lite row's only earlier evidence is the #6553 untested-cells run (one interior page per live Korean book, a fresh Flash-Lite read at weight 0.5, and agy-flash-low-read). That evidence is not split by script type, so the manuscript cell had nothing to decide on.

## 2026-12-03 · Which route repairs the 164 flagged Korean manuscript pages in korean-lite/manuscript? (#1409)

**Why.** The QA streams flagged 164 pages in router cell `korean-lite/manuscript`. The cell binds no route, so the repair queue (`scripts/eval/error-zoo/repair-queue.mjs`) gives them the status `no-route`, and no repair wave can touch them. This spare-lane test used the account's expiring weekly quota to measure the candidate routes and to repair the pages it judged.

**Design.** This is a route question. The router row lists two candidate routes, lite and agy-flash-low-read. Two more arms were added, as in the 12-02 Latin test. All four arms ran on the same 29 pages:
- lite: the stored Flash-Lite text.
- lite>opus-correct: Opus correcting the stored text (`correct.mjs`, `claude -p` on gex45).
- lite>hydrogen-low: agy correcting the stored text (the fc template).
- hydrogen-low: a fresh agy read of the image, one page a call. It stands in for agy-flash-low-read.

The baseline is lite. The pages are 29 of the cell's no-route pages, one per book, from the most-read books first (`spare-route-test.mjs pages`). Four candidates were dropped:
- two books that are held (`loop_quarantine_hold` and `wrong-leaf-contain-627`);
- one map page;
- one book (Hanjung mallok, kwŏn 6) whose stored images sit one leaf off their page rows. The image-set gate (v3#466) refused it before any agy read, so the judge would have been reading the wrong image.

No page was human-edited or rewritten since the queue was built (2026-11-30).

The judge is Opus through `claude -p` (`judge.mjs --judge=claude-p`). It was blind, had the image open and saw one page per call. Each arm had a wrong-page control, and every control passed. There were 8 repeat pairs, and 129 judge calls covered the 132 key rows (an output two arms shared is judged once). One verdict did not parse the first time, and judging it again worked. No quota or 429 answer cut the run short. The score file is `scripts/eval/route-judge-6740/results/route-korean-lite-manuscript-2026-12-03/paired-score.json`.

**The sample was flagged, not random.** Every page had already been flagged by a QA stream, so these rates are for suspect pages, not for the cell as a whole. 26 of the 29 pages are hanmun (classical Chinese written in Korea): uigwe, munjip, letters, Buddhist sutra copies, temple records, and a 1549 examination roster. 3 are hangul.

**korean-lite-manuscript, judge Opus.**

| arm | accept | by-book 95% | wrong text | fidelity | control |
|---|---|---|---|---|---|
| lite | 0/29 | 0–0 | 27/29 | 2.66 | pass |
| lite>opus-correct | 21/29 | 0.552–0.862 | 6/29 | 4.28 | pass |
| lite>hydrogen-low | 10/29 | 0.172–0.517 | 15/29 | 3.62 | pass |
| hydrogen-low | 15/29 | 0.345–0.690 | 11/29 | 3.83 | pass |

- lite → lite>opus-correct: on 29 shared pages, the Opus correction was better on 26 and worse on 0. Accept gained 21 and lost 0 (sign test p < 0.001).
- lite → lite>hydrogen-low: better on 20 and worse on 0. Accept gained 10 and lost 0 (p 0.002).
- lite → hydrogen-low: better on 24 and worse on 0. Accept gained 15 and lost 0 (p < 0.001).
- Opus against Hydrogen on the same pages:
  - against the Hydrogen correction, Opus was accepted where Hydrogen was not on 15 pages, and the reverse on 4 (p 0.02);
  - against the Hydrogen fresh read it was 13 to 7 (p 0.26), which is not a difference at this n;
  - the Hydrogen fresh read against the Hydrogen correction was 9 to 4 (p 0.27).
- Noise floor: when the same arm's output was judged twice, accept flipped on 0 of 8 pages. Fidelity moved by 0.13 on average.
- The faults in the stored text are dropped characters or lines (O5, 20/29 pages with wrong text of that class) and misread characters that change the sense (O6, 19/29), with numerals (O7) on 9. Opus leaves wrong text of class O5 on 4/29 and no wrong-text O6. Both Hydrogen arms keep many of the misreadings (O6 on 6/29 and 5/29).
- The per-1,000-word rates in `defect-rates.json` count words by whitespace. Hanmun has no spaces, so there are about 45 "words" a page. Do not compare those rates with alphabetic cells. The page counts above are the measure.

**Judge caveat.** The Opus judge fails the self-preference check on OCR of manuscripts (`rules.json` judge_validity `ocr/manuscript`), so the Opus arm's margin over the Hydrogen arms may be overstated. No second-family judge was run. The margin over the stored text (21/29 against 0/29) is too large for that bias to explain.

**Router.** The new k/n is in `rules.json` as evidence for cell korean-lite, with a manuscript-only copy in `evidence/by-script/route-korean-lite-manuscript-2026-12-03--score.json`. Three new routes carry the new arms: `lite>opus`, `lite>agy-h4-low` and `agy-h4-low-read`. A scratch `build.py` rebuild leaves the cell at **HOLD**, with the bound route still lite. The reason changes to "no defect verdicts: only lite is rated: compared with nothing":
- the two Hydrogen stages are rated but off the menu (`menu.off_menu_stages`, #218, #1525);
- Opus is the bar, not a candidate;
- agy-flash-low-read has no manuscript evidence, and 3.8 Flash low is withdrawn (#1472).

The best route measured is lite>opus. Binding it would be a planned route (`script_split.planned`), as #380 did for the arabic-lite and greek-lite manuscript cells, and that is a person's call. The live table (`2026-11-01-validated-7263`) is not changed.

**What was written.** Each page keeps its best read. A read qualified when the judge accepted it, found no wrong text in it, and rated it higher in fidelity than the stored text. Where more than one qualified, the highest fidelity won, and Opus won a tie. 27 pages qualified: 21 Opus reads and 6 Hydrogen fresh reads (`write-selection.json`).
- OCR: `cli-ocr.mjs apply --only --by-eye`, run id `spare-route-20261203-gex45-ocr`, with the normal writer guards and a page_revisions snapshot. No guard refused a page. The by-eye rows are the blind judge's acceptance with the image open (`byeye-written.jsonl`).
- Translation: the 27 pages were re-translated on the live route, gemini-4-hydrogen-low through agy (row everything-cli-agy), under run id `spare-route-20261203-gex45`. 25 were written. The write door refused 2: Queen In Kyŏng uigwe p.84 (absorbs-neighbour) and T'onggam kugyŏl p.35 (runaway). Both were read again fresh, and the door refused them again. They keep `translation_stale` (lane spare-route-1409), so they still show their old English until the stale lane takes them.
- Undo: `scripts/maintenance/revert-run.mjs --run-id spare-route-20261203-gex45-ocr` (27 books in the dry run) and `--run-id spare-route-20261203-gex45` (25).
- Not written, 2 pages (`not-written.json`):
  - Kyŏngmong yogyŏl p.25: the stored text has no wrong text (fidelity 4, not accepted), and Opus answered UNCHANGED.
  - Koin sŏganchʻŏp p.40, a cursive letter album: the stored text has wrong text (fidelity 2). The best arm, the Opus correction, still had a wrong-text misreading (fidelity 4). These are misreadings of the page's own text, not text from elsewhere, so this is a finding for the repair queue, not a containment.

**Taken.**
- The two corrector arms were added beyond the row's two candidates, to replicate the 12-02 test. They were judged after the two candidate arms, so a quota stop could not have cut those.
- 3.8 Flash low was withdrawn from the agy lanes (#1472), so Gemini 4 Hydrogen low stands in for it, as in the 12-01 and 12-02 tests.
- The shifted-image book was dropped rather than replaced, so the test has 29 pages, not 30.

### Replicated?

Partly. The direction matches the four earlier manuscript spare-route tests, where the Opus correction also led: latin-lite 25/30, latin-flash3 16/30, arabic-flash3 23/30, and hebrew-flash3 print 18/30. The stored text does worst here (0/29). The Hydrogen fresh read does better against Opus here (13 to 7) than it did on Latin (10 to 1).
