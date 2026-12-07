---
stage: ocr
measure: [judged_vs_reference]
languages: [la, de, fr, en, it, grc, zh]
scripts: [Latn, Grek, Hani]
canons: []
n_books: 68
n_pages: 68
verdict: "Undecided by the preregistered rule. On print pages whose untouched reference the Opus judge accepted, a confirmed real misread put back alone was caught 16 of 21 times (0.76; page-cluster 95% interval 0.50 to 1.00), against 61/61 look-alike and 62/62 far plants in #624; T minus N = -0.24 (-0.50 to 0). All five misses were real words one letter from the print, three of them on one page. Over all 15 print pages 26/32 (0.81). Manuscripts 19/42, Chinese 4/16."
status: informational
decision: "Paper #571: the third rung of the judge ladder (a real misread alone in clean text). No router change: this measures the judge, not a route."
feeds: [judge, figure]
superseded_by: null
issue: [670, 571, 623, 624]
router_evidence: "none — the items are reference texts with one confirmed misread put back; this measures the JUDGE, not a route, and adds no page verdicts"
defect_rates: "none — a test of the judge's catch rate for one kind of planted word, not a route comparison"
---
## 2026-11-20 · Real misreads put back into clean text: does the judge catch one confirmed misread when it is the only error on the page? (#670)

Part of #571 (the paper `paper/testing-an-ocr-judge.md`). Lands #670.

PRIOR ART:
- `scripts/eval/experiments/2026-11-20-judge-misses-by-kind-623.md` and `scripts/eval/judge-misses-by-kind-623/` (#623): every difference between a model read and its reference on 123 bad pages, adjudicated against the image by Opus and by Gemini 3.8 Flash medium, with the class rule (`classOf`), the blind X/Y labels and the "seen" match. **Its adjudications are the confirmation used here; nothing is re-adjudicated.** Both adjudicators passed its controls, 20 of 20 each, so the brief's fallback (take items only where the passing adjudicator is joined by the other) does not apply: every item needs both anyway.
- `scripts/eval/experiments/2026-11-20-judge-nearglyph-plants-624.md` and `scripts/eval/judge-nearglyph-624/` (#624): the FAR and NEAR (look-alike) plants, the clean-accepted frame, the item check; its committed Opus rows give the first two rungs. Its TRANSPLANT kind (7 items, the read's word put back wherever the read differed from the human transcription, 5 of 12 sites dropped because the transcription itself was wrong) is what this job replaces at a larger n with a confirmed print.
- `scripts/eval/experiments/2026-11-20-judge-planted-sites-578.md` (#578): a far plant at a hard site was caught as often as at an easy one (48/48 and 48/48). Cited for "the spot alone does not hide a far word"; not rerun.
- `scripts/eval/route-judge-6740/judge.mjs` `judgePrompt`, `opusCall`, `parseVerdict` and `scripts/eval/lib/plant-ocr-errors.mjs` `scorePlant`: imported UNCHANGED.
- Searched `scripts/eval/INDEX.md` (lib/ table: "plant", "transplant", "put back", "cluster bootstrap"), `gh issue list --search "real misreads clean text judge"` and `gh pr list --search "judge ladder"`: nothing else does this.

Code: `scripts/eval/judge-ladder-670/` (`lib.mjs`: the confirmation rule, locating the word in the raw reference, the pick, the statistics; `run.mjs`: items, check, judge, score). Work files in `$JOB_SCRATCH/ladder`; #623's and #624's scratch copied read-only to `$JOB_SCRATCH/inputs/`.

**Licence.** CHURRO-DS is for research use only: for CHURRO pages the committed results hold ids, classes, counts, verdict fields and edit distances, no words. Word pairs are committed only for the typed-reference pages (our own public-domain books).

**What each outcome changes (from #670).** Caught about as often as far plants: a real misread alone is not hard for the judge, and its misses on real pages come from the page as a whole. About as often as look-alike plants: look-alike plants are a fair stand-in for real misreads in the weekly control. Clearly less often: even look-alike plants overstate the judge, and the control should plant transplanted real misreads.

### Preregistration (committed and pushed before the first judge call)

**Frame.** Every page of #623's 123 (missed and caught alike) with at least one confirmed misread that fits the rules below. Strata: CHURRO print, typed print (EEBO-TCP, DTA, CAMENA), CHURRO manuscript (Italian, Greek, Latin), Chinese manuscript (Siku against Kanripo). **The print strata together are the primary frame**, as that is where #624 measured its rates. Manuscript and Chinese are secondary and reported apart; calls allow them, so they are run.

**Confirmed misread** (`lib.mjs confirmed`). An asked, non-control difference of #623 where:
- Opus's class AND Gemini 3.8 Flash's class are R1 (the read's word is a real word) or R2 (a non-word);
- both answered that the page prints the reference's reading (not "other", not "unclear", not "same");
- one word against one word: each side one token after #623's fold and one letter run in the raw text. For Chinese, one character against one character.
Where the two adjudicators differ on R1 against R2, Opus's class is the one reported (as in #623).

**Locating the word** (`locateLatin`, `locateHan`). Latin script: the reference word's raw letters (ß as ss) in 578's `tokens` of the raw reference; several hits are told apart by #623's recorded context (up to 3 words each side); a tie is dropped, never guessed. The model's raw word replaces the letters only; the reference's punctuation stays. Chinese: the character is found by its 6 characters of context each side in Kanripo leaves k−1..k+1 and must fall on leaf k.

**Items.** Up to 3 confirmed misreads a page, each its own item with exactly one word changed, at least 6 words (characters) apart, drawn in seeded order (seed 670 and the page key) with every R1 before any R2. Each is checked to differ from its base text in exactly one token (0 failures). Recorded per item: Opus's and Flash's class, the letter edit distance from the printed word (#623's fold), which model wrote it, whether the judge's own verdict named it on the model's page (#623 `seen`), whether that page was one the judge accepted (`miss`) or rejected (`caught`), and #623's `misleads`.

**Base text.** The reference, untouched except for the one word: CHURRO, the human transcription (`gold`); typed print, the typed page with its notes as `<margin>` lines after it, exactly as the #7263 human arm judged it; Chinese, the Kanripo leaf k (folded Han, as #7263's meaning test). **References are not repaired.** A page where #623's Opus adjudicator classed any difference G (the page prints the read's reading: the reference is wrong or of another edition) is a **G page**; such pages are counted and every rate is given with and without them.

**As drawn (`run.mjs items`, before any judge call).**

| stratum | pages with items | confirmed | located | items | R1 / R2 | G pages | untouched verdict reused |
|---|---|---|---|---|---|---|---|
| CHURRO print | 8 | 31 | 31 | 16 | 14 / 2 | 5 | 8 (#624 clean or #7880 gold) |
| typed print | 7 | 25 | 25 | 16 | 11 / 5 | 5 | 7 (#7263 human arm) |
| CHURRO manuscript | 37 | 89 | 87 (2 ambiguous) | 72 | 68 / 4 | 34 | 20 (#7880 gold) |
| Chinese manuscript | 16 | 29 | 25 (2 not found, 2 on a neighbour leaf) | 24 | 24 / 0 | 9 | 0 |
| **all** | **68** | 174 | 168 | **128** | 117 / 11 | 53 | 35 |

Rejected before locating (one side, not both, said "other", or not one word against one word): CHURRO print 40, typed print 13, CHURRO manuscript 255, Chinese 17.

**Baseline.** The untouched base text as its own item, per page. **Reused** where the same text was judged with the same prompt (the recomputed prompt's hash equals the hash stored with the verdict): #624's clean item first, then #7880's gold item, then #7263's human arm. 35 of 68 reused (CHURRO print 8, typed print 7, CHURRO manuscript 20); 33 are new calls. **The frame for the judge is the pages whose untouched item it accepted**; the same numbers over all pages are given beside it. Because every print baseline is a reused verdict, the primary frame is known now: **the untouched reference was accepted on 9 of the 15 print pages (CHURRO 4 of 8, typed 5 of 7), carrying 21 misread items (17 R1, 4 R2); 4 of the 9 are G pages.**

**Same-page rungs on print.** CHURRO print: #624's committed Opus FAR and NEAR rows for the same page, where #624 had the page. Typed print: one FAR and one NEAR plant per page made here with #624's code unchanged (`agreedSites`, `nearWord` with its vocabulary, `NEAR_REAL` and confusion-table weights; 578's `swapWord` for FAR), at least 6 words from each other and from this page's misread sites. Made: FAR 7, NEAR 7. The NEAR plants were checked by #624's item check (one lean Opus call each, the line with the spot blanked, printed and planted word as A and B in seeded order): **7 of 7 printed word chosen, none dropped.**

**Judge.** Opus, the route judge, every item: `judgePrompt` unchanged (task ocr, the image as `./page.jpg`), `claude -p --model opus` on this box's subscription (`opusCall`), `parseVerdict`; 3 tries an item at most. Each item is a separate blind call in one seeded order. **The Gemini judge is not run:** #624 found Gemini 3.8 Flash medium accepted 38 of 71 untouched transcriptions (0.54), under the brief's 0.6 bar.

**Score.** `scorePlant` unchanged: caught = not accepted, or a defect quotes the changed word (named, reported apart). Rates as k/n with a Wilson 95% interval and a page-cluster bootstrap interval (10,000 resamples, seed 670). For Chinese, `scorePlant`'s "named" (a quote containing the word between spaces) cannot fire on unspaced Han text, so for Chinese caught is in effect "not accepted".

**Primary test (Opus, print strata, clean-accepted frame).** T = the catch rate of the real-misread items. N and F = #624's Opus NEAR and FAR catch rates on its clean-accepted frame (61/61 and 62/62). T − N with a 95% interval: T resampled by page, N by item, 10,000 times. **The brief's rule, tightened before any judge call:** #624 measured F = N, so "within 0.10 of F with an interval that excludes N" cannot be met near 1, and the far and look-alike readings are one condition. Readings (`lib.mjs primaryReading`):
- **"caught like a far plant"** (equally, like a look-alike plant) if the interval of T − N lies inside −0.15 to +0.15 and T ≥ 0.90;
- **"caught like a look-alike plant"** if that interval lies inside −0.15 to +0.15 and T < 0.90 (not reachable with N = 1, kept for the record);
- **"caught less than a look-alike plant"** if T − N ≤ −0.15 and the interval's upper end is below 0;
- **otherwise undecided**, and said so.
Reported beside it, not as the test: the same over all 15 print pages, and without G pages.

**Ceiling and floor at this n (21 items, 9 pages), simulated with the rule.** 0 or 1 miss: "like a far plant". 2 or 3 misses (T 0.86 to 0.90): undecided. 4 misses: "less" if they fall on 4 pages, undecided if they fall on 2. 5 or more misses (T ≤ 0.76): "less". So the test can tell a real-misread catch rate near 1 from one of about 0.8 or lower; a rate between about 0.85 and 0.95 reads as undecided. With 9 pages, one page carrying 3 misses moves T by 0.14.

**Secondary, in this order** (Opus; print clean-accepted unless said):
- (a) Within item: each misread alone in clean text against the same misread on the model's own page (#623): own page rejected, own page accepted and the word named there ("seen"), own page accepted and not named. The count of misreads the judge passed unnamed on its own page and caught alone.
- (b) By edit distance from the printed word (1, 2, 3+).
- (c) By writer (Opus or Gemini; CHURRO only, the typed print reads are all Gemini): self-preference at the word level, as counts.
- (d) R1 against R2.
- (e) Manuscript and Chinese strata, apart.
- (f) The Gemini judge: not run (above).
- Same-page rungs: FAR and NEAR on the same clean-accepted print pages, beside T.

**Confounds, declared.**
- The sites are places where a model failed, so they are harder spots than #624's NEAR and FAR sites (words both readers agreed on). #578 bounds this for far words only.
- The confirmation is two models reading the image, Opus (the judge's own family) and Gemini 3.8 Flash; no person looked.
- The items come from pages chosen for being bad (over 1% off their reference), not from a random draw of pages.
- A typed reference can be of another edition than the scan; the G pages are where #623 saw that.
- Both adjudicators said "not the same" on every item, but some confirmed misreads are spelling-level (a typed print example: "aboute" read as "about"); they stay in, as the rule says, and the edit-distance breakdown shows them.
- The primary frame is small (9 pages). It is reported with its page-cluster interval, never as a point.

**Budget.** Opus: 175 judge calls needed (CHURRO print 16, typed print 30 counting the 14 plants, CHURRO manuscript 89, Chinese 40), plus the 7 checks; cap 400 including retries; stop if this box's weekly meter reaches 85% (14% at the start, this box's login). No agy, no paid API. No write to `pages`, `books` or any served collection; no page verdicts.

**What is committed.** `scripts/eval/judge-ladder-670/results/`: `score.json` and `rows.jsonl` (item id, page key, stratum, kind, accepted, named, caught, fidelity, defect class and severity, Opus and Flash class, edit distance, writer, seen on own page, own page accepted or rejected, G page, reuse source; word pairs only for typed print).

### Results (2026-11-20, after every judge call)

**Calls.** Opus: 176 judge calls for 175 items (one timed out at 900 s and was re-run), all 175 verdicts parsed; 7 item-check calls. 35 untouched verdicts reused (#7880 gold 21, #624 clean 7, #7263 human arm 7), every one with a matching prompt hash. 183 Opus calls in all, under the cap of 400. This box's weekly meter went from 14% to 15% (other use included). No agy, no paid API, no write to any served collection.

**In plain words.** A wrong word that two models of different families confirmed against the page, put back alone into otherwise clean print, was caught 16 times out of 21 on the pages where the judge accepted the untouched text. The judge caught every look-alike and every far plant on those same 9 pages (9 of 9 each) and in #624 (61 of 61, 62 of 62). All 16 catches named the word. The 5 it let through were all real words one letter from the print, all written by Gemini, and three of them sat on one CHURRO page where the judge passed all three. That clustering is why the interval is wide: with 9 pages, the rule cannot call the drop established. On the manuscripts the judge caught fewer than half.

**Primary test (Opus, print, clean-accepted frame; 21 items on 9 pages).**

| rung | caught | Wilson 95% | page-cluster 95% |
|---|---|---|---|
| far plant (#624, its clean-accepted frame) | 62/62 | 0.94 to 1.00 | |
| look-alike plant (#624, its clean-accepted frame) | 61/61 | 0.94 to 1.00 | |
| **real misread alone in clean text (this test)** | **16/21, 0.76** | 0.55 to 0.89 | 0.50 to 1.00 |
| the model's own page (#623 re-scored, print strata, pages) | 10/18, 0.56 | 0.34 to 0.75 | |

**T − N = −0.24, 95% interval −0.50 to 0.00. By the preregistered rule the result is undecided**: the drop is larger than 0.15, but the interval's upper end is not below 0. (T − F has the same value with interval −0.50 to −0.04; it is not the test.) The ceiling and floor stated before the calls put 5 misses on "less" when they spread over pages; here 3 of the 5 fell on one page, which the page-cluster interval counts as one draw. Named: 16/21, every catch.

Beside it, not the test:
- **All 15 print pages** (the untouched reference rejected on 6 of them): 26/32, 0.81 (page-cluster 0.62 to 0.97); T − N against #624's all-page NEAR (73/73) = −0.19 (−0.38 to −0.03), which by the same rule would read "caught less than a look-alike plant".
- **Without G pages** (4 of the 9 primary pages have a difference #623's Opus adjudicator put on the reference): 7/10 (page-cluster 0.25 to 1.00). With the G pages left in, the reference's own faults could only make an item easier to reject, not harder, so dropping them does not raise the rate here.
- By source: CHURRO print 6/9 on 4 pages (all 16 items: 12/16); typed print 10/12 on 5 pages (all: 14/16).

**Same-page rungs on print.** On the 9 primary pages: FAR 9/9 and NEAR 9/9 (CHURRO print 4 pages from #624's rows, typed print 5 pages planted here). On all 7 typed print pages, the plants made here: FAR 7/7, NEAR 7/7. So on the very pages where it passed a real misread, the judge caught a look-alike plant and a far plant.

**The five passed misreads (print, clean-accepted frame).** Each is R1, at edit distance 1, written by Gemini:
- three on one CHURRO print page (CHURRO words are not published), whose own page the judge rejected without naming any of the three;
- *Fitzjames* 1495 (typed English): "wyle" for "wyse", which the judge had also passed on the model's own page while naming it there;
- typed English page ty-en-69e786db6846fc56c490f5d2: "about" for "aboute", a spelling-level misread (the confound declared above).

**Secondary (a): the same word on the model's own page and alone** (print, clean-accepted; "named on own page" is #623's `seen`, "named alone" is `scorePlant`'s named; the two rules differ slightly).

| on its own page | n | caught alone | named alone |
|---|---|---|---|
| page rejected, word named | 7 | 7 | 7 |
| page rejected, word not named | 7 | 3 | 3 |
| page accepted, word named (seen and passed) | 5 | 4 | 4 |
| page accepted, word not named | 2 | 2 | 2 |

Paired on naming: named in both 11, alone only 5, own page only 1, neither 4. Over all strata on clean-accepted pages (79 items): named on the own page and caught alone 21 of 33; not named on the own page and caught alone 18 of 46. **A word the judge did not name on its own page was mostly not caught alone either**, so the misses are tied to the word and its spot, not only to the crowd of differences on a bad page. Of the misreads the judge passed unnamed on an accepted page, over all strata, 11 of 25 were caught alone.

**(b) By edit distance from the printed word** (print, clean-accepted): 1 letter 10/15; 2 letters 2/2; 3 or more 4/4. Every miss is at one letter. Over all strata: 19/42, 3/10, 17/27.

**(c) By writer** (Opus judge): print, Gemini-written 15/20, Opus-written 1/1. CHURRO, all strata, clean-accepted: Opus-written 15/29 (0.52), Gemini-written 10/22 (0.45). No sign that the judge passes its own family's words more; counts only.

**(d) R1 against R2** (print, clean-accepted): real word 12/17, non-word 4/4. Over all strata: 34/73 against 5/6.

**(e) Manuscript and Chinese** (secondary frame, reported apart).

| stratum | untouched accepted | caught, clean-accepted | caught, all pages | G pages |
|---|---|---|---|---|
| CHURRO manuscript | 21/37 | 19/42, 0.45 (cluster 0.32 to 0.60) | 48/72, 0.67 | 34 of 37 |
| Chinese manuscript | 11/16 | 4/16, 0.25 (cluster 0.00 to 0.46) | 12/24, 0.50 | 9 of 16 |

On the manuscripts the judge passes more than half of single confirmed misreads in clean text, and on Chinese three quarters. For Chinese, caught means rejected (named cannot fire on unspaced text; 0 named). Without G pages the manuscript numbers rest on 2 and 8 items.

**(f) The Gemini judge:** not run (#624: 38/71 untouched accepted, under the 0.6 bar).

### What this changes

- **For the ladder in the paper (#571):** far 62/62, look-alike 61/61, a real misread alone 16/21, the model's own page 10/18 (pages). The third rung sits between the plants and the real pages, closer to the plants. A real misread alone is harder for the judge than a look-alike plant at a clear spot, but at 9 pages the preregistered test cannot call the size of the drop.
- **Where the misses are:** at one letter from the print, real words, and clustered by page. That fits #624's conclusion that the spot, not the word's distance from the glyphs alone, is what hides a misread. On the very pages where it passed a misread, the judge caught a look-alike plant at a clear spot.
- **The weekly planted-error control:** not changed (the brief says not to). The reading this result supports, and does not establish, is the third of #670's outcomes: look-alike plants at clear spots overstate the judge on real misreads. A control that planted transplanted real misreads would need more pages than this test had to show its value; that is a proposal for #571's discussion, not a change.
- **Manuscripts:** the judge's word-level catch on manuscript hands is under one half even with one error alone on a clean page. That is the judge, not the reference: both adjudicators confirmed the print.
