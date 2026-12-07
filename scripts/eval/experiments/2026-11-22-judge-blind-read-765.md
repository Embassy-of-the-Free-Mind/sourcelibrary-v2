---
stage: ocr
measure: [judged_vs_reference]
languages: [la, de, fr, en, it, grc, zh]
scripts: [Latn, Grek, Hani]
canons: []
n_books: 68
n_pages: 240
verdict: "Catches more, by the preregistered rule. On the 79 real misreads on pages whose untouched reference the shown Opus judge accepted, the blind-then-compare judge caught 57 (0.72) against the shown judge's 39 (0.49); B − A = +0.23, page-cluster 95% interval +0.09 to +0.37. Chinese 12/16 against 4/16, CHURRO manuscript 26/42 against 19/42, print 19/21 against 16/21. Cost: on 68 untouched references 279 flags (198 confirmed by Gemini 3.8 Flash as reference faults, 81 not), 42 rejected (shown judge 27). Whole pages: still-bad rejected 60/78 (shown 46), good accepted 113/117 (shown 111). Controls: wrong page 6/6, far 14/14, near 14/14."
status: informational
decision: "Paper #571: the test its Section 9 names as the next one (a judge that reads the page blind, then compares). No router change: this measures the judge, not a route."
feeds: [judge, figure]
superseded_by: null
issue: [765, 571, 670, 623]
router_evidence: "none — the items are reference texts with one confirmed misread put back, and stored model reads already judged by #7263; this measures the JUDGE, not a route, and adds no page verdicts"
defect_rates: "none — a test of two ways of judging the same texts, not a route comparison"
---
## 2026-11-22 · A judge that reads the page blind and then compares: does it catch the real misreads the shown-candidate judge passes, and what does it cost? (#765)

Part of #571 (the paper `paper/testing-an-ocr-judge.md`, Section 9's last paragraph). Lands #765.

PRIOR ART:
- `scripts/eval/experiments/2026-11-20-judge-ladder-real-misreads-670.md` and `scripts/eval/judge-ladder-670/` (#670): the items (real misreads put back alone into clean references), the clean-accepted frame, and the statistics (`clusterCI`, `pairedClusterDiff`, `kn`, imported). **Its committed rows are arm A of stage 1; no new arm-A call is made.**
- `scripts/eval/experiments/2026-11-20-judge-misses-by-kind-623.md` and `scripts/eval/judge-misses-by-kind-623/` (#623): the alignment (`latinDiffs`, `hanDiffs`, `tokenLines`), the sample (`sampleDiffs`, `estimateEd`), the look-again call (`adjudicationPrompt`, `parseAdjudication`, `classOf`) and the 1% rule (`TAU`), all imported UNCHANGED. Its cleaned truth (`results/pages.jsonl`, `still_bad`) is the truth of stage 2.
- `scripts/eval/experiments/2026-11-20-judge-nearglyph-plants-624.md` (#624): the CHURRO print FAR and NEAR plants and their committed Opus rows.
- `scripts/eval/experiments/2026-11-20-second-judge-gemini-churro-642.md` and `2026-11-22-judge-selfpref-cleaned-references-571.md`: the page-level arm-A rows of Test 3 and the cleaned truth by writer.
- `scripts/eval/judge-calibration-7263/run.mjs` `reads --by=opus` (#7880/#7263): the call that made the CHURRO Opus reads. **The blind read is that call**: the live OCR prompt as it was then (v19.1 "Standard OCR", prompt sha `34f12611ca3d77e9`, read from Mongo's `prompts` by version, no write), the sentence "The page image to transcribe is the file ./page.jpg in your working directory: open it with Read, then transcribe it in the format above." and `OCR_SENTINEL_INSTRUCTION`, through `route-judge-6740/judge.mjs` `opusCall`, then `unwrapRead`.
- `scripts/eval/route-judge-6740/judge.mjs` `opusCall` and the gated agy call of `judge-compare-7611` as #623 restated it: reused.
- Searched `scripts/eval/INDEX.md` (lib/ table: "blind", "align", "difference", "cluster"), `gh issue list --search "blind read judge compare"` and `gh pr list --search "judge blind read"` (all states): nothing else does this.

Code: `scripts/eval/judge-blind-read-765/` (`lib.mjs`: page text, differences against the blind read, the spot, the asked list, the flag and page rule, the reading, the simulation; `run.mjs`: setup, simulate, read, compare, look, confirm, score). Work files in `$JOB_SCRATCH/run`; #670's, #623's and #624's scratch and the two studies' data copied read-only to `$JOB_SCRATCH/inputs/`.

**Licence.** CHURRO-DS is for research use only: for CHURRO pages the committed results hold ids, classes, counts and verdict fields, no words.

**What each outcome changes (from #765).** "Catches more": the paper reports a cheaper fix than a stronger judge, with its cost on clean text and in calls. "No gain" or "catches fewer": the paper reports a clean negative, and the anchoring account loses its one proposed remedy. Undecided: the paper says what this n could and could not tell.

### Preregistration (committed and pushed before the first arm-B call)

**The two arms.**
- **A (shown).** The route judge as it stands: Opus sees the image and the candidate and gives a verdict. No new calls: the committed rows of #670 (stage 1), #624 (CHURRO print plants), #7880/#642 (CHURRO model reads) and #7263 (typed model reads).
- **B (blind, then compare).** Three steps, each recorded apart.
  1. **Blind read.** Opus transcribes the page image with no candidate in sight: one call a page (the call above). A fresh read is made for every page, also where an Opus read of it exists. One blind read of a page serves every candidate on that page, in stage 1 and stage 2.
  2. **Script.** The differences between the blind read and the candidate, by #623's alignment, unchanged, with the **blind read in the reference's place and the candidate in the read's place**: so a difference's "read" side is always the candidate. Latin script: `latinDiffs` with additions listed (candidate text that no blind line covers) and no window. Han: `hanDiffs` with the candidate as the read and the blind read as the only leaf. Before aligning, the blocks the OCR format writes about the page rather than from it (scan quality, language, script, page type, meta, warning, vocab, note, image description) and its apparatus tags (page number, running header, signature mark) are removed from any text that has them; margins, glosses and inserts stay as page text. References have no tags and pass unchanged.
  3. **Look again.** #623's adjudication call, unchanged (`adjudicationPrompt`, Opus via `opusCall`, the image and, over 1,600 px, its three bands): each listed difference as X and Y, which is the candidate drawn per place (seed 765), and Opus says which the page prints. At most 15 places a candidate: #623's sample (the 5 largest always, a seeded draw of the rest). #623's 15 held one control slot; B has no controls, so all 15 are real places.
- **B flags** a place when the answer is that the page does not print the candidate's reading (it prints the blind read's, or "other"): #623's class R. **B rejects** a candidate when the flagged letter edits, by #623's estimate (`estimateEd`: certainty stratum as is, drawn rest scaled), come to more than 1% of the blind read's letters. A candidate with no difference from the blind read gets no step-3 call and is accepted with no flag.
- **A single-word item** (a misread, FAR or NEAR plant) is **caught by B** when the difference covering the changed word is flagged. That difference is always asked: if the draw left it out, it is moved into the certainty stratum. Recorded for every item: step 2 (the blind read differs from the candidate at the spot) and step 3 (that difference flagged), and the page verdict.
- **A's catch** is #670's (`scorePlant`: not accepted, or a defect names the word). The two definitions are not the same: A can catch a word by rejecting the page; B catches it only at the spot. B's page reject is reported beside its catch.

**Stage 1 items (as set up, `run.mjs setup`, before any call).** #670's 128 misread items on 68 pages and its 68 untouched references; the FAR and NEAR plants on print: 7 + 7 on typed print (#670's) and 7 + 7 on CHURRO print (#624's texts; one of #670's 8 CHURRO print pages has none); 6 wrong-page items; repeats on 10 pages (35 items).

**Primary test (fixed by #765).** The 79 misread items on the 41 pages whose untouched reference arm A accepted (print 21 on 9 pages: CHURRO 9, typed 12; CHURRO manuscript 42; Chinese manuscript 16). **Arm A caught 39 of 79** (print 16/21, CHURRO manuscript 19/42, Chinese 4/16). Statistic: B's catch rate minus A's, paired by item, page-cluster bootstrap 95% interval (10,000 resamples, seed 765; #670's `pairedClusterDiff`). Readings (`lib.mjs readingB`):
- **"catches more"** if the difference is at least +0.15 and the interval's lower end is above 0;
- **"no gain"** if the interval lies inside −0.15 to +0.15;
- **"catches fewer"** if the difference is at most −0.15 and the upper end is below 0;
- **otherwise undecided**, and said so.

**What the test can tell at this n (simulated before any call, `run.mjs simulate`, `results/simulation.json`).** A's 79 outcomes as observed; B drawn per item, 400 sets per rate, each scored by the rule.
- If B's misses are independent of A's: B at 0.75 or more reads "catches more" in 96% or more of sets, at 0.70 in 83%, at 0.65 in 47%, at 0.60 in 16%. "No gain" is almost never reached (3% at most at any rate): with independent misses the paired interval is about ±0.2 wide, wider than the ±0.15 band. A true B between 0.40 and 0.60 reads undecided in 83% to 97% of sets; B at 0.30 reads "catches fewer" in 76%.
- If B catches everything A caught and more (nested): B at 0.50 (equal to A) reads "no gain" every time, at 0.55 in 87%; at 0.65 "catches more" in 63%, at 0.70 in 96%.
- So the test can establish a gain of about +0.2 or more, and a loss of about −0.2 or more. It can call "no gain" only if B's catches nearly contain A's. A gain of about +0.10 reads undecided.

**Beside it, not the test.**
- Print, CHURRO manuscript and Chinese apart; all 128 items; by writer of the misread (Opus or Gemini; Chinese misreads are PaddleOCR's) against #765's expectation (**B gains more on Gemini-written misreads than on Opus-written ones, and least on manuscripts read by Opus**); by edit distance from the printed word (1, 2, 3+); step 2 alone against step 3; B's page reject on the misread items.
- **The selection confound (#765).** Every item was chosen because Opus and Gemini 3.8 Flash, shown both readings, each said the page prints the reference's word. So step 3 is favoured on these items. Reported from #623's committed answers, no call: over every non-control place #623 asked, the share where Opus's answer matched Flash's, and the share where Flash also said the page does not print the read's word given that Opus said so.

**Cost on clean text.** On the 68 untouched references: the places B flags per page, and the pages B rejects (arm A accepted 41 of 68). Each flag is then put to **Gemini 3.8 Flash at medium thinking through agy** with the image-opened gate (#623's second adjudicator, the same prompt, the flagged places only, one call a page, labels as B drew them): Flash's class R means a **confirmed fault** in the reference, any other answer an **unconfirmed flag** (false alarm). Both counts are given. A reply counts only if the gate log shows the image opened; 3 tries a page.

**Controls.**
- **Wrong page:** 6 items, the page's image and the untouched reference of another stage-1 page of the same language and study (CHURRO print 1, typed print 1, CHURRO manuscript 2, Chinese 2). B must reject all 6. Reported k/6.
- **Plants:** the FAR and NEAR plants above (14 + 14, print). B must flag them. Reported k/n each, and on the 9 primary print pages.
- **Repeats:** a second blind read on 10 seeded stage-1 pages; steps 2 and 3 run again on their 35 items. Reported: how many item catches (spot flagged) and page verdicts flip.

**Stage 2: whole pages** (run if calls remain; CHURRO first, then typed print, then Chinese). The model reads of Tests 3 and 4 as candidates, each with its page's blind read: CHURRO 140 reads (67 good at the 1% bar; 73 bad), typed print 60 and Chinese 40. Truth: #623's cleaned classes for the 123 bad pages (`still_bad`, Opus's classes, Flash's beside), the reference's 1% bar for the good ones. Reported: of the **78 pages still bad, how many B rejects (arm A: 46)**; of the good reads, how many B accepts (arm A: 66 of 67 on CHURRO); both by writer and material, and **the CHURRO manuscript reads written by Opus against the other cells** (the self-preference result predicts B does worst there, since its blind read may repeat the error). The 45 bad-as-measured pages that are no longer bad once cleaned are reported apart.

**Declared now.**
- Step 3 is favoured by item selection (above). One judge model, Opus, in both arms. 9 print pages in the primary frame. The truth for single words is two models reading the image; no person looked.
- Arm A's verdicts are two to twenty-one days older than arm B's and were one call an item; B is one read a page plus one look-again call a candidate. Calls per page are given for both arms.
- Stripping the OCR format's apparatus tags from the blind read means a candidate's wrong page number or header cannot be flagged; a reference that leaves out a margin can be.
- #623's aligner can split one changed word into a line difference and an addition (seen in a dry run with the base text as the blind read: on 156 of 156 single-word items the spot was found, on 33 with a second, spurious difference). It is used unchanged.
- Parts not preregistered, if any, are marked so in the results.

**Budget.** Opus through `claude -p` on this box's subscription: about 340 calls for stage 1 (68 reads, 230 look-agains at most, 10 repeat reads, 35 repeat look-agains) and about 410 for stage 2 (172 new reads, 240 look-agains at most); cap 1,500 including retries; stop if this box's weekly meter reaches 85% (31% at the start). agy Gemini 3.8 Flash medium: at most 68 calls, cap 600; stop if the pool's weekly remaining falls under 0.15 or its 5-hour bucket under 0.30 (0.90 and 0.98 at the start). No Argon. No paid API. No write to `pages`, `books` or any served collection; no page verdicts.

**What is committed.** `scripts/eval/judge-blind-read-765/results/`: `simulation.json`, `score.json`, `rows.jsonl` (item id, page key, stratum, kind, writer, edit distance, arm A's caught and accepted, step 2, B caught, B's flags and page rate and reject, the Flash confirmation counts; no words).

### Results (2026-11-22, after every call)

**Calls.** Opus: 727 calls in all, under the cap of 1,500. 23 of them failed in the same second at 16:56 UTC with exit 127 (the `claude` command was briefly not found on the box) and were re-run; every look-again reply parsed. Stage 1: 68 blind reads and 229 look-again calls (one item had no difference to ask), 10 repeat reads and 35 repeat look-agains. Stage 2: 172 new blind reads (95 CHURRO, 77 typed; the other 68 pages reuse the stage-1 read) and 190 look-agains (50 of the 240 reads had no difference to ask or none in the sample). Output 1.36M tokens. This box's weekly meter went from 31% to 34% (other use included). Gemini 3.8 Flash medium on agy: 60 calls (59 pages, one unparsed reply re-run), every counted reply with the image opened; pool weekly 0.90 to 0.88 remaining. No paid API, no write to any served collection, no page verdict.

**Calls per page.** Arm A: one call a candidate. Arm B: one blind read a page plus one look-again call a candidate that differs from it. Stage 1 (230 candidates on 68 pages): 297 calls, 4.4 a page, 1.3 a candidate. Stage 2 (one candidate a page): at most 2 calls a page; 1.8 on average counting a read for every page (240 reads, 190 look-agains). The look-again prompt carries up to 15 places, so B's calls are also longer than A's.

**Inbox note acted on (not preregistered).** At 17:01 UTC, after stage 1's calls and after stage 2's first reads had started, the dispatching session asked that stage 2 run only if stage 1 read "catches more" or B caught at least 10 of the 40 misreads arm A missed. Both held (below), so stage 2 ran in full. The condition was not in the preregistration and did not change what was run.

**In plain words.** A judge that first reads the page on its own, then compares its reading with the candidate by script and looks again only where the two differ, caught 57 of 79 real misreads that the shown judge had to find on pages it otherwise accepted; the shown judge caught 39. By the preregistered rule that is **"catches more"** (+0.23, interval +0.09 to +0.37). The gain is largest on Chinese (12 of 16 against 4 of 16) and smallest on print, where the shown judge was already good. It is not a free fix. The blind judge flags about four places a page on the untouched references and rejects 42 of the 68 of them, where the shown judge rejected 27. A second model family agreed with 198 of those 279 flags, so most are faults in the references; 81 are false alarms, about one a page. On whole model pages it rejected 60 of the 78 still-bad reads (shown judge 46) and accepted 113 of the 117 good ones (shown judge 111). The self-preference prediction did not hold: B gained most on manuscript pages Opus itself had read (18 of 25 against 7 of 25).

**Primary test (79 misread items on the 41 pages whose untouched reference arm A accepted).**

| | caught | Wilson 95% | page-cluster 95% |
|---|---|---|---|
| A, shown (#670) | 39/79, 0.49 | 0.39 to 0.60 | 0.37 to 0.61 |
| **B, blind then compare** | **57/79, 0.72** | 0.61 to 0.81 | 0.61 to 0.82 |
| B step 2 alone (the blind read differs at the spot) | 67/79, 0.85 | 0.75 to 0.91 | 0.76 to 0.92 |

**B − A = +0.228, page-cluster 95% interval +0.091 to +0.367 (10,000 resamples, seed 765). By the preregistered rule: catches more** (the difference is at least +0.15 and the lower end is above 0). Paired: both caught 30, A only 9, B only 27, neither 13. B caught 27 of the 40 A missed. Of the 22 B missed, on 12 step 2 found no difference (the blind read repeated the misread), and on 10 step 2 found the difference but the look-again call said the page prints the candidate's word.

The simulation before any call said a true gain of about +0.2 would read "catches more" in most sets; this result is at that size.

**By stratum (primary frame).**

| stratum | items (pages) | A | B | B − A (cluster 95%) |
|---|---|---|---|---|
| print, all | 21 (9) | 16/21 | 19/21 | +0.14 (−0.12 to +0.44) |
| CHURRO print | 9 (4) | 6/9 | 8/9 | +0.22 (−0.50 to +0.80) |
| typed print | 12 (5) | 10/12 | 11/12 | +0.08 (0.00 to +0.23) |
| CHURRO manuscript | 42 (21) | 19/42 | 26/42 | +0.17 (−0.03 to +0.34) |
| Chinese manuscript | 16 (11) | 4/16 | 12/16 | +0.50 (+0.27 to +0.73) |

By writer of the misread (primary frame): Opus-written 15/29 against 19/29 (+0.14, −0.11 to +0.37); Gemini-written 20/34 against 26/34 (+0.18, 0.00 to +0.38); PaddleOCR-written (Chinese) 4/16 against 12/16.

**All 128 misread items (secondary).** A 86/128, B 87/128, B − A +0.01 (−0.12 to +0.14). The difference from the primary frame is in how A catches: on the 49 items whose untouched reference A rejected, A "caught" 47 by rejecting the page, while B catches only at the spot (30 of 49). B's page reject on the 128 items is 73/128; on CHURRO manuscript 60/72.

| writer and material (all 128) | n | A | B | blind read repeated the misread (no step-2 difference) |
|---|---|---|---|---|
| Opus, manuscript (CHURRO) | 40 | 26 | 27 | 10 |
| Gemini, manuscript (CHURRO) | 32 | 22 | 16 | 9 |
| Gemini, print | 30 | 24 | 27 | 0 |
| Opus, print | 2 | 2 | 0 | 2 |
| PaddleOCR, Chinese manuscript | 24 | 12 | 17 | 5 |

**Against #765's expectation** (B gains more on Gemini-written misreads than on Opus-written ones, and least on manuscripts read by Opus): **not borne out.** On manuscripts Opus's blind read repeated a Gemini-written misread about as often (9 of 32) as an Opus-written one (10 of 40). Over all 128 items B's gain was near zero for both writers (Opus −1, Gemini −3), and lowest on Gemini-written manuscripts (16 against 22). On print, where the blind read never repeated a Gemini misread, it did repeat both Opus-written ones; two items cannot carry a rate.

**By edit distance** (all 128): 1 letter A 42/67, B 44/67; 2 letters 7/14 and 9/14; 3 or more 37/47 and 34/47. By class: R1 (real word) 77/117 both; R2 (non-word) 9/11 and 10/11.

**Step 2 against step 3.** Step 2 alone found a difference at the spot on 67 of 79 primary items (102 of 128 overall). The look-again call then flagged 57 of the 67 (87 of 102). So the blind read did most of the work: of B's 22 misses on the primary frame, 12 were the blind read agreeing with the misread and 10 the look-again call siding with it.

**The selection confound (#765), from #623's committed answers, no call.** Over the 1,252 non-control places #623 asked both adjudicators, Opus and Flash named the same printed reading on 963 (0.77, 0.75 to 0.79). Where Opus said the page does not print the read's word (599 places), Flash said so too on 529 (0.88, 0.86 to 0.91); the other way round, 529 of 649 (0.82). So the items, chosen because both models said the page prints the reference's word, are a set on which Opus's look-again call is right by construction; on unselected places Opus and the second family agree about four times in five. Step 3's flag rate on these items (57 of 67 where step 2 found a difference) is likely higher than it would be on misreads chosen without Opus's agreement.

**Cost on clean text (the 68 untouched references).**

| stratum | pages | A accepted | B accepted | B flags | Flash confirms (fault in reference) | Flash does not (false alarm) |
|---|---|---|---|---|---|---|
| CHURRO print | 8 | 4 | 6 | 24 | 19 | 5 |
| typed print | 7 | 5 | 6 | 24 | 21 | 3 |
| CHURRO manuscript | 37 | 21 | 5 | 185 | 123 | 62 |
| Chinese manuscript | 16 | 11 | 9 | 46 | 35 | 11 |
| **all** | **68** | **41** | **26** | **279** (4.1 a page; 59 pages with one or more) | **198** | **81** (1.2 a page) |

B rejected 21 of the 41 references A accepted, and accepted 6 that A rejected. On print B accepted more references than A (12 of 15 against 9 of 15); on CHURRO manuscripts far fewer (5 of 37 against 21 of 37). Two model families agree that 198 of B's 279 flags on the "clean" references are places where the reference does not print what the page has; a reference fault is what a judge that compares texts should flag, but it means the 1% page rule rejects most CHURRO manuscript references. How many references B would reject on its unconfirmed flags alone was not computed (not preregistered).

**Controls.**
- Wrong page: B rejected **6 of 6**.
- FAR plants: **14 of 14** flagged; NEAR (look-alike) plants: **14 of 14** (on the 9 primary print pages: 9 of 9 each). Arm A also caught all 28. Step 2 found every plant.
- Repeats: a second blind read on 10 pages, 35 items. Of the 25 single-word items, **5 catches flipped** (18 caught the first time, 17 the second; 4 of the 5 flips came from the blind read, which differed at the spot in one read and not the other). **No page verdict flipped** (0 of 35). Four of the five flips are CHURRO manuscript items, three of them Opus-written.

**Stage 2: whole pages** (run in full: CHURRO 140 reads, typed print 60, Chinese 40; truth: #623's cleaned classes, Opus's, with Flash's beside).

| | n | A | B |
|---|---|---|---|
| still-bad reads rejected (Opus classes) | 78 | 46 | **60** |
| still-bad reads rejected (Flash classes) | 79 | 45 | 59 |
| good reads accepted (1% bar) | 117 | 111 | **113** |
| of which CHURRO | 67 | 66 | 64 |
| of which typed and Chinese | 50 | 45 | 49 |
| bad as measured, not bad once cleaned: rejected | 45 | 6 | 8 |

Still-bad, paired: rejected by both 42, A only 4, B only 18.

| still-bad reads by writer and material | n | A rejects | B rejects |
|---|---|---|---|
| **Opus, CHURRO manuscript** | 25 | 7 | **18** |
| Gemini, CHURRO manuscript | 18 | 16 | 17 |
| Gemini, CHURRO print | 6 | 4 | 2 |
| Opus, CHURRO print | 2 | 0 | 0 |
| Gemini, typed print | 10 | 6 | 6 |
| PaddleOCR, Chinese | 17 | 13 | 17 |

**Against the self-preference prediction** (B does worst on Opus-written manuscript reads, because its blind read repeats the error): **not borne out.** That cell is where B gained most: 18 of 25 rejected against A's 7 of 25. B's own blind read is a fresh Opus read; on these pages it differed enough from the earlier Opus read that the look-again call could find the faults. On CHURRO print B rejected fewer still-bad reads than A (2 of 8 against 4 of 8), and accepted 3 fewer good CHURRO reads (64 against 66).

### Added after the run: how wrong the pages are, and what kind of error (NOT PREREGISTERED)

Asked by the dispatching session at 17:04 and 17:21 UTC on 2026-11-22, after every arm-B call had run; none of this was in the preregistration, and none of it changes a verdict above. Code: `grade.mjs` (one Opus call a page) and `grade-score.mjs`; output `results/severity.json` (counts only).

**What "bad" means here.** As in #623 and the paper, a page is bad when more than 1% of its text is wrong, whatever the errors are. This section splits the 78 still-bad pages by how wrong they are and by the worst error on them.

**The grade.** The 599 real differences of #623 (Opus classes R1 to R4, on 107 of the 123 pages) were graded by `claude-opus-5-5` through `claude -p`, the page image open, one call a page (107 calls, every reply parsed), on the adopted rubric of #656 (`scripts/lib/severity-rubric.mjs`, critical / major / minor, plus sure) and with ONE class of the page-error taxonomy (`.claude/docs/page-error-taxonomy.md`, as `route-judge-6740/judge.mjs` TAXONOMY gives it). Known bias of this grader: in #656 Opus with the images open was the reference, so no error rate against people is known; repeated, it agreed with itself on critical 24 of 24 times and on the exact grade 21 of 24. It is also the model that judged in both arms and that made the R classes, so its errors are not independent of theirs. It called 241 of 599 grades unsure. #623's own `misleads` flag is not used (it marks 485 of 599).

Grades: critical 315, major 169, minor 99, not an error 16 (sure critical 254). Classes: O6 meaning-changing misread 310, O8 normalisation toward the expected 72, O5 omission 58, O1 confabulation 58, O7 numerals and dates 30, O4 repetition 23, others 48 (O11, O12, E2 9 each; O3 7; O15 5; O18 4; O17 2; I4 2; O13 1). The critical share of the errors (315 of 583, 54%) is the same as #656's image-critical share (54%).

**The 78 still-bad pages by how wrong they are** (#623's real error rate, Opus classes). Arm A's figures match the brief's (8/26, 20/32, 18/20).

| real error rate | n | A rejects | B rejects | both | A only | B only | neither |
|---|---|---|---|---|---|---|---|
| 1 to 3% | 26 | 8 | **16** | 7 | 1 | 9 | 9 |
| 3 to 10% | 32 | 20 | **25** | 18 | 2 | 7 | 5 |
| over 10% | 20 | 18 | **19** | 17 | 1 | 2 | 0 |
| all | 78 | 46 | 60 | 42 | 4 | 18 | 13 |

Of the 32 still-bad pages arm A accepted, 18 are in the 1 to 3% band. Above 3% wrong, A rejected 38 of 52 and B 44 of 52. B misses fewer such pages (10 of 26), but they are still most of its misses (10 of 18).

**By the page's worst error.** Every still-bad page has a critical or a major error at worst; none is bad by minor errors alone.

| worst error on the page | n | A rejects | B rejects |
|---|---|---|---|
| has a critical | 65 | 40 | **52** |
| major at worst | 13 | 6 | 8 |
| minor only | 0 | | |
| 1 to 3% and has a critical | 21 | 8 | 13 |

So the pages arm A passes are mostly pages with few wrong words, and 25 of its 32 passed pages carry at least one critical error (13 of those are in the 1 to 3% band). Over all 123 pages: with a critical, A 43/76, B 56/76; major at worst, 8/26 and 10/26; minor only, 1/4 and 2/4; no real difference left after cleaning, 0/17 and 0/17.

**Criticals missed per 1,000 words** (a critical counts as missed when its page was accepted; drawn differences weighted by #623's sample; Latin script per 1,000 words of the read, Chinese per 1,000 characters of the reference). These pages were chosen as bad, so the rates are far above a served page's.

| | pages | criticals per 1,000 | missed by A | missed by B |
|---|---|---|---|---|
| Latin script, all criticals | 92 | 27.7 | 5.98 (22%) | **2.98** (11%) |
| Latin script, sure criticals | 92 | 23.1 | 4.59 (20%) | **1.70** (7%) |
| Chinese, all criticals | 31 | 12.6 | 2.15 (17%) | **1.07** (9%) |
| Chinese, sure criticals | 31 | 8.3 | 0 | 0.21 (3%) |

**By class** (the 583 graded errors; "on a rejected page" is the page rule, "seen" is #623's word-level test of A's own defect list).

| class | errors | critical | on a page A rejected | on a page B rejected | A saw it | on a page A accepted |
|---|---|---|---|---|---|---|
| O6 misread | 300 | 167 | 221 | 256 | 146 | 79 |
| O8 normalisation | 70 | 10 | 23 | 42 | 18 | 47 |
| O1 confabulation | 58 | 58 | 46 | 55 | 36 | 12 |
| O5 omission | 57 | 13 | 24 | 36 | 14 | 33 |
| O7 numerals, dates | 30 | 29 | 24 | 23 | 18 | 6 |
| O4 repetition | 23 | 22 | 20 | 12 | 16 | 3 |
| other | 45 | 16 | 28 | 30 | 22 | 17 |

Arm A misses normalisation and omissions most often in proportion (on a page it accepted: 47 of 70 O8 and 33 of 57 O5), and misreads most often in number (79 of 300 O6). B does better on all of these and worse on repetition (12 of 23 against 20 of 23), where the repeated block is often outside the 15 places its look-again call is shown.

**B at the word, Latin script.** On the 49 of 92 Latin-script pages where B's tokenisation of the candidate matches #623's (the others differ in how tags are stripped, and are left out), of 174 critical errors B's look-again call flagged 68, was shown and did not flag 38, did not see 55 (a difference found but sampled out of the 15 places), and on 13 the blind read agreed with the candidate.

**What the shown judge cites when it rejects** (52 rejected pages, the committed verdicts' classes, pages citing each): O6 40, O8 16, O5 14, E2 13, O12 12, O7 11, O11 11, O1 9, O16 6; 11 other classes 1 to 3 pages each.

**Single-word items of stage 1 by the severity of the misread.**

| severity | primary frame: n, A, B | all 128: n, A, B |
|---|---|---|
| critical | 31: 17, **25** | 53: 39, 39 |
| major | 26: 11, **18** | 43: 27, 31 |
| minor | 20: 9, 12 | 28: 16, 15 |
| not an error | 2: 2, 2 | 4: 4, 2 |

**Scope.** These are errors inside one page's text (the OCR classes, O6, O8, O5 and O1 mostly) and the wrong-page control (I1). The page-unit, furniture, seam, two-text and translation classes are not tested, and a judge that reads one page cannot see errors that live between pages.

### What this changes

- **For the paper (#571):** the untested prediction of Section 9 now has a result. Reading the page blind, then comparing by script and looking again where the texts differ, caught more real misreads than the shown judge on the pages the shown judge otherwise accepted (57 of 79 against 39), and rejected more bad whole pages (60 of 78 against 46) with about the same acceptance of good ones (113 of 117 against 111). The gain is not where the self-preference account placed the risk: it was largest on Opus's own manuscript reads. The selection confound means the item-level gain is an upper bound for step 3.
- **The cost:** on untouched references B flags about four places a page and rejects 42 of 68, mostly because the references themselves have faults that a second family confirms (198 of 279 flags); about one flag a page is a false alarm. Calls: one read a page plus one look-again a candidate, against one call a candidate.
- **Severity (added, not preregistered):** the pages the shown judge passes are mostly pages with few wrong words, but 25 of its 32 passed still-bad pages carry a critical error; B halves the criticals missed per 1,000 words on Latin script (2.98 against 5.98).
- **For the library's judges:** not changed here. A lane judge built this way would need its 1% rule checked against references cleaned by two families first, or it would reject most manuscript pages for the references' faults. That is a proposal for a follow-up, not a change.
