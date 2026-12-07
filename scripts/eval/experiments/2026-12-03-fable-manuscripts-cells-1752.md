---
stage: ocr
measure: judged
languages: [la, ar, grc, he]
scripts: [Latn, Arab, Grek, Hebr]
canons: []
n_books: 121
n_pages: 124
verdict: "On 124 flagged manuscript pages in five cells, every correction or fresh read was far better than the stored text (stored accepted 19/124 by the Opus judge; Opus correction 103/121, Fable correction 112/121, Fable fresh read 110/124). Fable against the Opus correction on the same pages: accept gained 13, lost 4 (sign test p 0.049) pooled; no single cell is decided. Fable leads on gothic cursive (11/12 against 8/12) and late Greek minuscule (11/12 against 8/11); Opus leads on Arabic naskh (fidelity -0.3, 95% -0.5 to -0.1). Against expert transcriptions (Set A, 69 pages) Fable's corrections had 1.6 points lower page error than Opus's (95% -2.5 to -0.8)."
status: undecided
decision: "No cell switches. rules.json carries the new k/n for the stored draft and the Opus correction in the five cells and two new rated, off-menu routes (draft>fable, fable-read; stages fable-img@1, fable-read@1). A scratch build leaves all five manuscript rows as they were (HOLD on the hard floor, greek planned). 101 pages were written with their best read; two books are held and two pages' English withheld (#1774). #1752."
feeds: "route"
supersedes: []
superseded_by: null
issue: [1752]
router_evidence: [latin-flash3, latin-lite, arabic-flash3, greek-flash3, hebrew-flash3]
defect_rates: "scripts/eval/route-judge-6740/results/fable-manuscripts-1752/defect-rates.json"
---
PRIOR ART: `2026-11-13-fable-manuscripts-92.md` measured Fable reading handwriting from the image alone against 73 expert-transcribed pages (7.0% page error against Opus's 9.4%); it did not test our own pages or the corrector's seat. `2026-12-01-route-latin-flash3-manuscript-1409.md` and `2026-12-02-route-latin-lite-manuscript-1409.md` tested the Opus correction on the same two Latin queues, and their design is replicated here (same queue frame, fc template, one output a judge call); pages they drew were excluded. `2026-11-13-fix-scripts-opus-fable-correction-199.md` ran Opus and Fable corrections on other scripts.

## 2026-12-03 · Does Fable read our handwritten pages better than the Opus route, as corrector or as bare reader? (#1752)

**Why.** Manuscript books get the weakest text we serve, and nearly every manuscript cell names an Opus correction that the evidence has not decided. #92 put Fable ahead of Opus on handwriting against expert references. Nobody had tested it on our pages or as a corrector.

**Design.** A route question, four arms on the same pages:
- stored: the text readers saw (3 Flash, or Flash-Lite in latin-lite).
- draft>opus-correct: the route the row names (fc template, `claude -p`, default effort).
- draft>fable-correct: the same prompt on `claude-fable-5-2`.
- fable-read: Fable reading the image with no draft (live OCR prompt, `claude-ocr.mjs --reread`).

Pages are the repair queue's no-route pages of each manuscript cell (built 2026-11-30), one a book, most-read books first, not drawn by the 12-01 or 12-02 tests, the stored text still the cell engine's. Every image was opened, print and blank leaves were dropped, and the hand was named (`hands.json`). Sizes: latin-flash3 30, latin-lite 27, arabic-flash3 30, greek-flash3 30, hebrew-flash3 7 (25 of Hebrew's queue books are held, #751). Three books appear in two cells (latin-flash3 and latin-lite share books), so 124 pages are 121 books.

The correctors refused 3 pages as CONTAIN (Greek 2, Hebrew 1): the draft was too far from the leaf to correct. Those pages have no correction arms.

**The sample is flagged, not random.** These are rates for pages a QA stream had already flagged, not for the cells.

**Judges.** Two arms are Fable and one is Opus, so both families judged: Opus and Fable, each through `claude -p`, same prompt, blind, the image open, one output a call. 547 verdicts a judge (490 items, 40 wrong-page controls, 20 repeats). Every control was rejected by both judges. `paired-arm.mjs check` passed R1 to R5 before judging. No Gemini judge ran: every agy pool was under its reserve.

**Which judge to believe: the positive control.** #6544 / #92 Set A has expert transcriptions. The four model arms were read again there (69 pages with all arms) and scored by character error:

| arm | mean page error |
|---|---|
| Fable correction | 7.5% |
| Fable fresh read | 7.3% |
| Opus correction | 9.1% |
| Opus fresh read | 8.4% |
| stored Gemini Pro draft | 14.1% |

Paired, Fable correction minus Opus correction: -1.6 points (95% -2.5 to -0.8, n=69). Fresh reads: -1.9 (-3.6 to -0.8, n=67). By group: medieval Latin -4.1 (-7.0 to -1.8), non-Latin -2.5 (-3.8 to -1.2), early modern and 18th-19th century English about 0. Corrector against reader seat: no difference for either model. This reproduces #92's order.

Both judges then scored 27 Set A pages x 4 arms. Where the two arms' error differed by 2 points or more and the judge picked a side, it picked the lower-error side every time (Fable judge 17/17, Opus judge 11/11). Fidelity against error, Spearman: Opus judge 0.57, Fable judge 0.42. The Fable judge rates Fable arms 0.33 fidelity points higher against Opus arms than the Opus judge does (95% 0.16 to 0.53). So the Opus judge is the conservative one for a Fable win. Results below are decided on it and the Fable judge is shown beside it.

**Result by cell, Opus judge (accept k/n, Wilson 95%).**

| cell | stored | opus-correct | fable-correct | fable-read | fable-correct against opus-correct |
|---|---|---|---|---|---|
| latin-flash3 | 4/30 (0.05–0.30) | 25/30 (0.66–0.93) | 28/30 (0.79–0.98) | 26/30 (0.70–0.95) | accept +3 −0 (p 0.25); fidelity +0.27 (0.03 to 0.50) |
| latin-lite | 2/27 (0.02–0.23) | 25/27 (0.77–0.98) | 27/27 (0.88–1.00) | 27/27 (0.88–1.00) | +2 −0 (p 0.5); +0.22 (−0.04 to 0.48) |
| arabic-flash3 | 10/30 (0.19–0.51) | 28/30 (0.79–0.98) | 26/30 (0.70–0.95) | 26/30 (0.70–0.95) | +0 −2 (p 0.5); −0.30 (−0.50 to −0.10) |
| greek-flash3 | 3/30 (0.04–0.26) | 20/28 (0.53–0.85) | 26/28 (0.77–0.98) | 25/30 (0.66–0.93) | +7 −1 (p 0.07); +0.26 (0.04 to 0.48) |
| hebrew-flash3 | 0/7 (0.00–0.35) | 5/6 (0.44–0.97) | 5/6 (0.44–0.97) | 6/7 (0.49–0.97) | +1 −1; +0.5 (0 to 1.17) |
| pooled | 19/124 | 103/121 | 112/121 | 110/124 | +13 −4 (p 0.049) |

Noise floor: of 20 same-output repeats, accept flipped on 1; mean fidelity change 0.2. The fidelity differences between Fable and Opus (0.2 to 0.3) are at that floor; the accept counts are the firmer evidence.

Fable judge, same pages: opus-correct 65/121, fable-correct 107/121, fable-read 107/124 (latin-flash3 16/30, 26/30, 27/30; latin-lite 20/27, 27/27, 26/27; arabic 20/30, 23/30, 27/30; greek 8/28, 26/28, 22/30; hebrew 1/6, 5/6, 5/7). It agrees on direction everywhere except Arabic and is much harsher on the Opus correction, as the control predicted.

Defects per 1,000 words (Opus judge; `defect-rates.json`): wrong text falls from 6–20 in the stored text to 0.3–1.3 with the Opus correction, 0–0.6 with the Fable correction and 0–0.35 with the Fable fresh read.

**Corrector or bare reader?** No difference shown. Fable fresh read against Fable correction on shared pages: accept +5 −8 pooled across cells, each cell inside noise; Set A shows the same. The fresh read had no wrong-text page in Latin-lite or Arabic and needs no draft, so it also covers pages whose draft is too wrong to correct (the 3 CONTAIN pages).

**By hand (Opus judge, accept k/n: stored | opus-correct | fable-correct | fable-read).**

| hand | n | stored | opus-correct | fable-correct | fable-read |
|---|---|---|---|---|---|
| gothic cursive (Latin) | 12 | 0 | 8 | 11 | 10 |
| humanist (Latin) | 16 | 2 | 15 | 16 | 16 |
| early modern cursive (Latin) | 14 | 2 | 13 | 13 | 13 |
| caroline (Latin) | 8 | 2 | 7 | 8 | 7 |
| textualis (Latin) | 6 | 0 | 6 | 6 | 6 |
| Greek late minuscule | 13 | 1 | 8/11 | 11/12 | 12 |
| Greek early minuscule | 8 | 0 | 5 | 6/7 | 5 |
| Greek majuscule | 5 | 1 | 4 | 5 | 4 |
| Greek renaissance | 4 | 1 | 3 | 4 | 4 |
| naskh (Arabic) | 16 | 4 | 14 | 12 | 14 |
| vocalized naskh | 9 | 5 | 9 | 9 | 9 |
| nastaliq | 3 | 1 | 3 | 3 | 2 |
| Hebrew semi-cursive | 4 | 0 | 4 | 3 | 4 |
| Hebrew square | 2 | 0 | 1 | 2 | 2 |

Fable's lead is in gothic cursive (fable-correct against opus-correct: accept +3 −0, fidelity +0.58, 95% 0.17 to 1.0) and late Greek minuscule. On humanist, early modern cursive, caroline and textualis hands both models are at or near the ceiling. On unvocalized naskh the Opus correction is ahead of the Fable correction and level with the Fable fresh read. This matches Set A, where the gain is in medieval Latin and non-Latin hands and nil on later ones.

**Hands no arm reads.** The Opus judge accepted no arm on five pages (`no-arm-pages.json`); nothing was written there:
- Liber chimico-medicus p.188 (early modern recipe cursive; the stored text is garbled).
- Rylands alchemical miscellany p.4 (a three-column index leaf).
- An Arabic naskh page (book `6a2032a018654bf8e19032e5` p.19): the stored text was judged sound by eye and no arm was better.
- Iliad scholia p.10 (abbreviated Byzantine minuscule; the stored text follows the leaf line by line but has filler and invented gloss structure).
- Gaster, Sword of Moses p.80 (a faint red facsimile plate; the stored Hebrew is mostly invented, contained in #1774).

Also the right-margin scholia of De Coelesti Hierarchia p.41 (invented in the stored text, contained in #1774).

**Cost and capacity.** List cost a page (`calls.jsonl`): Fable correction $0.28 (4,128 output tokens), Fable fresh read $0.224 (3,172), Opus correction $0.135 (3,827). At #1380's $20.80 list a weekly point, and Fable's scoped allowance of half an account-week, one account reads about 3,700 Fable corrections or 4,600 Fable fresh reads a week if nothing else uses Fable; five accounts about 18,000 to 23,000. Fable's own meter rate was not isolated here (the logins were shared with other jobs), so treat these as within a factor of two.
The five cells' flagged no-route pages are 2,028 (Greek 702, latin-flash3 643, Arabic 411, latin-lite 226, Hebrew 46): about half of one account's Fable week. The cells' whole manuscript columns are about 178,000 pages (router build: latin-flash3 76K, greek 47K, latin-lite 26K, hebrew 15K, arabic 14K): eight to ten weeks of all five accounts' Fable allowance with nothing else on it. Fable is a reserve for flagged pages and reader-requested books in gothic cursive and Greek minuscule, not a route for the cells.

**Router.** `rules.json` gains this test as evidence for the stored draft and the Opus correction in the five cells, with a manuscript-only copy in `evidence/by-script/fable-manuscripts-1752--score.json`, and two rated routes per cell, `<draft>>fable` (stage `fable-img@1`) and `fable-read` (stage `fable-read@1`), both in `menu.off_menu_stages`: rated, never picked. A scratch `build.py` rebuild leaves the five manuscript rows unchanged: latin-flash3, latin-lite, arabic-flash3 and hebrew-flash3 stay HOLD on the hard floor, greek-flash3 stays planned (3flash>opus). Pooled k/n now: latin-flash3 3flash>opus 41/60, 3flash>fable 28/30; latin-lite lite>opus 58/66, lite>fable 27/27; arabic 3flash>opus 51/60, 3flash>fable 26/30; greek 3flash>opus 20/28, 3flash>fable 26/28; hebrew 3flash>opus 18/35, 3flash>fable 5/6. Seven unrelated rows whose decision is "default: agy, unmeasured here" (german-lite, german-blank, french-blank and french-tr-first manuscript, german-tr-lite and latin-tr-first unknown, zh-paddle-dice-lt090 print) name a different agy variant in the scratch build than a build of main's rules does; they are tie-breaks among unmeasured routes that move with the random draws, and no table is rebuilt here. `current.json` and `ocr-routing-table.json` are untouched.

**What was written.** A page took its best read when both judges accepted that read with no wrong text, the Opus judge rated it above the stored text, and a five-place check against the image matched (`write-selection.json`, `byeye-results.json`; ties between arms went to the read the Fable judge also rated higher). 103 pages qualified; 101 were written: 52 Fable corrections, 23 Fable fresh reads, 26 Opus corrections. One Greek page failed the by-eye check (a dropped word) and one Hebrew page was refused by the image-set gate (v3#466).
- OCR: `cli-ocr.mjs apply --only --by-eye --mark-stale=fable-ms-1752`, run ids `fable-ms-1752-{latin-flash3,latin-lite,arabic-flash3,greek-flash3,hebrew-flash3}-ocr` (26, 26, 23, 23, 3 pages), a page_revisions snapshot each.
- `book_checks`: 101 by-eye rows, method `fable-manuscript-cell-1752`, run ids `fable-ms-1752-<cell>`.
- Translation: none written. The pages are stamped `translation_stale`, which the translate lane reads, so their English is made again by the normal route.
- Undo: `scripts/maintenance/revert-run.mjs --run-id fable-ms-1752-<cell>-ocr` (the OCR text only; the stale stamp, page tags and picture boxes are not put back).
- Limits of the check: about 40 of the written pages gained only +1 fidelity over the stored text, which is near the noise floor; every check was made by a model (the by-eye checker was Opus); the 26 Opus corrections were judged and checked by Opus, with the Fable judge as the outside reader.
- Contained (#1774): Gaster p.80 and De Coelesti Hierarchia p.41, books held `invented-ms-page-1774`, the two pages' English withheld. Three stored pages are flawed but follow their leaf and are not contained: Liber chimico-medicus p.188, Iliad scholia p.10, and Galeni Varia p.63 (rewritten here by a Fable read).

**Taken.**
- The Opus judge decides, the Fable judge is reported: the control showed the Fable judge favours Fable arms by 0.33 fidelity.
- No Gemini judge: the agy pools were under reserve.
- Opus correction at one page a call (the fc template), not the lane's 10 a call, so all arms see the same call shape.

### Replicated?

Partly. The control reproduces #92's order on expert references. The Opus correction's rate on Latin matches 12-02 (25/30 then, 25/27 here on latin-lite) and is higher than 12-01's on latin-flash3 (16/30 then, 25/30 here, other books). The Fable lead over Opus is one pooled result at p 0.049 on a flagged sample with a same-family judge on one arm; it needs a second draw or a Gemini judge before a cell moves.
