---
stage: ocr
measure: [judged_vs_reference]
languages: [la, de, fr, en, it, grc, zh]
scripts: [Latn, Grek, Hani]
canons: []
n_books: 92
n_pages: 92
verdict: "FULL (120 of 122 planned calls, cap): controls 20/20; 897 of 912 places asked, 668 settled (432 patched, 236 uphold the reference), 52 settled but conflict, 177 still unsettled, 15 unasked; on v2.1 B rejects 62/83 bad pages (0.747 < bar 0.769: does not keep its catch rate); false rejections B 12 vs A 18; 7 of the 11 newly-bad pages stay bad. Unchanged from the partial run on whole pages"
status: informational
decision: "Paper #571 version 2 and the lane-judge question of #1052: settle the places #1052's two families disagreed on, with a third reading on a close crop, and re-apply #1052's decision rule on v2.1. No router change."
feeds: [judge, figure]
superseded_by: null
issue: [1127, 1052, 571, 623, 765]
router_evidence: "none — adjudicates disputed places in reference texts on page crops and re-scores stored judge verdicts; no OCR or translation is written, no page verdict"
defect_rates: "none — reference faults and re-scored judge verdicts, not a route comparison"
---
## 2026-11-26 · Settling the 912 disputed places of the v2 reference set on close crops, then re-scoring (#1127)

Part of #571 (the paper, version 2). Lands #1127.

PRIOR ART:
- `scripts/eval/experiments/2026-11-26-judge-reference-v2-1052.md` and `scripts/eval/judge-reference-v2-1052/` (#1052): the 3,398 places, both families' answers, the status rule (`statusOf`, `readingOf`, `foldFor`), the patching, `build.mjs` `v2` and `score.mjs` `score`. All imported UNCHANGED. The only restatement is the mapping from a correction row back to its asked place and its two answers (it sits inside `build.mjs` `corrections`); `run.mjs setup` checks that it gives #1052's status on every row (done: 3,398 of 3,398).
- `scripts/eval/judge-misses-by-kind-623/` (#623): `adjudicationPrompt`, `parseAdjudication`, `plantLatin`, and `gallery.mjs crop` (a full-width band at the adjudicator's `y`, at least 900 px wide), imported or restated as below.
- `scripts/eval/route-judge-6740/judge.mjs` `opusCall` and `lane-judge-sampler.mjs` `claudeMeter` / `paceBlock`: reused, as #1052 used them.
- Searched `scripts/eval/INDEX.md` ("settle", "third reading", "arbiter", "crop"), `gh issue list --search "settle disputed places"` and `gh pr list --search "1127"` (all states): nothing re-asks disputed places.

Code: `scripts/eval/judge-reference-v2-settle-1127/` (`lib.mjs`: the two disputed readings, the crop reader's choice; `run.mjs`: setup, pending, adjudicate, settle, v2, score). Work files in `$JOB_SCRATCH/run`; #1052's scratch is read and never written.

**Licence.** As #1052: for CHURRO pages the repo holds ids, labels and counts, never words. Words only for EEBO-TCP, CAMENA and Kanripo.

### Preregistration (committed and pushed before the first model call)

**The places.** The 912 rows of #1052's `corrections.jsonl` with status `unsettled`, on 92 pages: different readings 691, one family says the reference is wrong and the other does not 99, overlapping corrections that disagree 58, unclear 49, unanswered 15.

**The two disputed readings (X and Y)** (`lib.mjs disputed`). The distinct readings the two families named, Opus first, then Flash. "same" names the reference's reading. When fewer than two are named (an "unclear", an unanswered call, an "other" with no letters), the reference's reading and then the other side's reading fill the pair. Readings are compared after #1052's fold. Which goes on X is drawn per place with seed 1127 (`lab:<call>:<n>`). Neither label says which is the reference.

**The crop** (`run.mjs writeCrops`). Every place gets its own image, `crop-NN.jpg`, cut from the study image at full resolution.
- Latin and Greek script: a full-width band from the place's stored `y` − 0.05 to `y` + 0.05 of the image height. If the image is under 900 px wide, the band is enlarged to 900. The stored `y` is Opus's answer for the place, else Flash's, else the place's text share (`at`). Margins are ±0.05, not gallery.mjs's ±0.03, because a model's `y` is a guess.
- Chinese: a vertical strip 40% of the image width, the full height, centred at 1 − `at` (columns run right to left), enlarged two times.
- The whole page is also in the workspace as `page.jpg`. The prompt tells the reader to read each place on its crop first and to open the page only when the place is not in the crop.

**The prompt.** #623's `adjudicationPrompt`, unchanged; the crop sentence goes in its `bands` slot. The answers are the same: "X", "Y", "same", "other", "unclear". **Opus** (`claude-opus-5-5`) runs through `claude -p` on this box's subscription (`opusCall`, Read only). The places of a page go in text order, split evenly into calls of at most 15.

**Run order.**
- Tier 0 comes first: the pages #1052 newly calls bad (bad on v2 and not on #623's key) under Opus or Flash classes, in seeded order. That is 20 pages, 106 places and 21 calls.
- Tier 1 follows: the other pages, nearest to the 1% line first (|Opus-class real rate − 0.01|). That is 72 pages, 806 places and 101 calls.
- Together that is 122 calls, more than the cap. The page with 145 places (real rate 0.27) comes last.

**Controls: 20.** Each is a near-glyph plant (`plantLatin`; for Chinese, another character of the same leaf). It goes in a word both texts agree on, within 10 tokens (Chinese: 5 to 20 characters) of a real place in the same call, outside every difference. It takes that place's crop height. There is one control a call, in the first calls with room in run order, one a page. The true word is on X in 10 controls and on Y in 10. A control is right when the answer names the true word. **If fewer than 18 of the 20 controls are right (under 0.9), or fewer than 20 controls are answered, the job stops, reports on #1127 and uses no answer.**

**Settled** (`run.mjs settle`). A place is settled when the crop reading names X or Y. "other", "unclear" and "same" leave it unsettled. All three answers are recorded per place (`results/settled.jsonl`).
- Settled on the reference's reading: status `stands`, not patched.
- Settled on the other reading: status `corrected`, patched with that reading.
- A new correction that overlaps another goes through #1052's overlap rule: identical or covered ones merge. If it conflicts with a v2 correction, the new one goes back to unsettled and the v2 correction stays.

**v2.1.** #1052's `build.mjs v2`, unchanged, on the v2.1 rows. v2 stays as it was (#1052's results and R2 key are not touched). The v2.1 per-page summary and licensed texts go to `results/v2.1/`.

**Re-score.** #1052's `score.mjs score`, unchanged, on v2.1. Both judges' stored verdicts, no new judge call. The families' classes on each place are #1052's. Only the key text changes, so a place settled on the other reading stops being a difference, and one settled on the reference stays charged as #1052 charges it. **#1052's decision rule applied unchanged:** (a) arm B rejects ≥ 60/78 (0.769) of bad pages and (b) B's false rejections ≤ A's → "goes forward to a router test"; (a) and not (b) → "the fix costs clean pages"; not (a) → "does not keep its catch rate". Opus classes are primary and Flash classes are reported beside. Also reported: how many of the 11 pages newly bad on v2 (Opus classes; 14 under Flash) stay bad on v2.1.

**Budget and stops.** The cap is 120 Opus calls, retries included (a reply that does not parse is retried up to 3 times). The run stops when this box's Claude weekly meter reaches 90%, or the 5-hour meter 95%. **At the start the weekly meter reads 89% (resets 2026-11-27 12:00 UTC), so this run is expected to stop on the meter after a part of the calls.** The places it does not reach are reported as `unasked` and stay unsettled. If the controls are complete and pass, v2.1 is built from the places asked and reported as **partial**, with the count of unasked places. The remaining calls go to a continuation after the meter resets. No paid API. No write to `pages`, `books` or any served collection; no page verdicts.

**Declared now.**
- The third reader is Opus, the family of one of the two earlier readers and of the judge. On a place where Opus and Flash disagreed, a second Opus reading can side with its own first answer. The record reports how often the crop sides with Opus's, Flash's, the reference's and the other side's reading.
- A model's `y` can miss the place. The page is in the workspace for that case. A wrong crop shows up as "unclear" or "other".

### Results (2026-11-27; full run, 120 calls; every number from `scripts/eval/judge-reference-v2-settle-1127/results/`)

**The run stopped on the call cap, as declared.** The continuation (job `settle-1127-cont`) started after the weekly meter reset (it read 0%) and made the remaining 63 calls, so 120 in all. All 120 parsed, and none was retried. Two planned calls were not made: `ch-c439053775407~1` (8 places) and `ch-c317cf08b7c8d~0` (7 places), both on tier 1 pages. Their 15 places are `unasked`. The partial section predicted that the two unmade calls would fall on the 145-place page. They did not: the run order put that page's calls earlier. No paid API was used.

**Controls: 20 of 20 right** (bar 0.9, all 20 answered; all were in the first 57 calls). The answers are used.

#### The places

| | asked | settled: other reading (patched) | settled: the reference | still unsettled (same / unclear / other) | settled, conflicts with a correction | unasked |
|---|---|---|---|---|---|---|
| CHURRO print | 75 | 32 | 22 | 17 (9 / 6 / 2) | 4 | 0 |
| CHURRO manuscript | 720 | 350 | 182 | 144 (72 / 16 / 56) | 44 | 15 |
| typed print | 32 | 20 | 6 | 4 (3 / 1 / 0) | 2 | 0 |
| Chinese | 70 | 30 | 26 | 12 (4 / 0 / 8) | 2 | 0 |
| **all** | **897** | **432** | **236** | **177 (88 / 23 / 66)** | **52** | **15** |

The crop reading settled 668 of the 897 places it was asked about (0.74). Another 52 named X or Y but conflict with a v2 correction, so they go back to unsettled.

**Whose reading the crop named.** It named X or Y at 720 places:
- 453 times a reading Opus alone had named;
- 210 times one Flash alone had named;
- 47 times one both had named (the conflict places);
- 10 times one neither had named (the filled-in side).

On the 583 settled or conflicting places where the two families had named different readings, the crop sided with Opus 413 times and with Flash 170 times (0.71; 0.76 on the partial run). The third reader is Opus, so as declared, this split cannot be told apart from a family preferring its own first answer.

#### v2.1 (v2 plus the 432 patches)

- 920 corrected places, up from 521 on v2, on 108 of 123 adjudicated references (95 on v2).
- The references' own error rate, pooled: 3.41%, up from 1.88% (median 1.58%). 75 of 123 are more than 1% wrong (59 on v2). By material, pooled: CHURRO manuscript 4.54%, Chinese 4.13%, CHURRO print 2.12%, typed print 1.21%.
- With nothing patched, the base write-back still gives the published truth on 240 of 240 pages.
- 398 of the 2,606 v2.1 differences are new splits after a patch (111 on v2, 157 on the partial run). They count as unadjudicated and are charged.

#### Re-score (#1052's step 2 code, unchanged)

**On whole pages nothing moved from the partial run.** Every page count, rejection and confidence interval below is the same as after 57 calls. The 63 later calls fell on tier 1 pages, which were already far over the 1% line, so the patches lowered no page below it.

Whole pages, Opus classes, page-cluster bootstrap 95%:

| | v2: n | v2: A | v2: B | v2.1: n | v2.1: A | v2.1: B | v2.1: B − A (paired) |
|---|---|---|---|---|---|---|---|
| bad pages rejected | 88 | 48 (0.545) | 64 (0.727) | 83 | 47 (0.566, 0.458–0.675) | **62 (0.747, 0.651–0.831)** | +0.181 (0.072 to 0.289) |
| good pages accepted | 152 | 142 (0.934) | 144 (0.947) | 157 | 146 (0.930, 0.885–0.968) | 147 (0.936, 0.898–0.975) | +0.006 (−0.051 to 0.064) |

**Flash classes on v2.1:**
- Bad pages: 85. A rejects 49 (0.576); B rejects 64 (0.753).
- Good pages: 155. A accepts 146; B accepts 147.

**By material, Opus classes on v2.1** (A / B), the same as on the partial run:

| | bad pages rejected | good pages accepted |
|---|---|---|
| CHURRO print | 4/9 vs 2/9 | 68/71 vs 67/71 |
| CHURRO manuscript | 23/45 vs 36/45 | 14/15 vs 12/15 |
| typed print | 7/10 vs 7/10 | 44/50 vs 48/50 |
| Chinese | 13/19 vs 17/19 | 20/21 vs 20/21 |

**Sensitivities, Opus classes:**
- Full pages only: bad 81, B rejects 61 (0.753).
- U charged: bad 86, A rejects 48, B rejects 63 (0.733).
- Under Flash classes: full pages only gives bad 83, B 63 (0.759); U charged gives bad 87, A 50, B 64 (0.736).

**The 68 untouched references on v2.1.** This is where the full run moved things. More of these references are now known to be more than 1% wrong: 44, against 38 on the partial run. 24 are within 1%, against 30.
- Correct rejections: A 20/44 (0.455), B 40/44 (0.909).
- False rejections: A 7/24, B 2/24 (partial run: A 8/30, B 7/30). Five of the references B rejected on the partial run turn out, after their places are settled, to be more than 1% wrong.

**The 11 pages newly bad on v2 (Opus classes): 7 stay bad on v2.1 and 4 turn good**, as on the partial run. No page goes from good to bad; over all pages, 5 go from bad to good (Flash classes: 7).
- Of the 7 that stay bad, A rejects 1 and B rejects 3.
- Under Flash classes, 9 of the 14 stay bad.

**Decision rule (#1052, unchanged).**
- Opus classes: (a) B rejects 62/83 = 0.747 of bad pages, under the 0.769 bar, so **(a) fails**. (b) B's false rejections are 12 (10 good reads + 2 references) against A's 18 (11 + 7), so (b) holds.
- Flash classes: (a) 64/85 = 0.753 fails; (b) B 10 (8 + 2) against A 16 (9 + 7).

**Reading (preregistered rule, full run):** on v2.1, arm B **does not keep its catch rate**. It catches 0.747 of bad pages against the 0.769 bar, 1.8 points short, or two pages out of 83. It catches 18 points more bad pages than A and makes 6 fewer false rejections.

### In plain words

A third look at a close-up of each disputed spot settled about three in four of the places it was asked about. It got all 20 planted test words right. The settled places make the answer key itself look worse than before: about 3.4% of its letters are wrong, against 1.9% on v2, mostly on manuscripts. Fixing them did not change how any judged page scores. The blind-then-compare judge still catches 75% of bad pages, 2 pages short of the 77% bar. It now wrongly rejects only 2 of the 24 clean reference pages, where the old judge rejects 7. Against a key that has been checked twice, it is still not quite good enough to promote under the rule we set.

### Results, partial (57 calls) (2026-11-26; every number from `scripts/eval/judge-reference-v2-settle-1127/results/`)

**The run stopped on the meter, as declared.** The Claude weekly meter went from 89% to 90% after 57 calls, all of which parsed, with none retried. All of tier 0 ran (21 of 21 calls). Of tier 1, 36 of 101 calls ran. Calls took 7 to 44 s each. No paid API was used. A continuation runs the remaining 65 calls under this same preregistration after the meter resets (job `settle-1127-cont`, systemd timer `settle-1127-cont-start` on this box, 2026-11-27 12:20 UTC). The cap leaves it 63 calls, so the last two calls of the 145-place page stay unasked.

**Controls: 20 of 20 right** (bar 0.9, all 20 answered). The answers are used.

#### The places

| | asked | settled: other reading (patched) | settled: the reference | still unsettled (same / unclear / other) | settled, conflicts with a correction | unasked |
|---|---|---|---|---|---|---|
| CHURRO print | 72 | 32 | 20 | 16 | 4 | 3 |
| CHURRO manuscript | 146 | 67 | 29 | 42 | 8 | 589 |
| typed print | 32 | 20 | 6 | 4 | 2 | 0 |
| Chinese | 23 | 5 | 13 | 5 | 0 | 47 |
| **all** | **273** | **124** | **68** | **67 (39 / 17 / 11)** | **14** | **639** |

**Whose reading the crop named.** Of the 206 places where it named X or Y:
- 125 times it was a reading Opus alone had named;
- 55 times one Flash alone had named;
- 20 times one both had named (the conflict places);
- 6 times one neither had named (the filled-in side).

On the 143 settled places where the two families had named different readings, the crop sided with Opus 109 times and with Flash 34 times (0.76). The third reader is Opus. This lopsided split is what a family preferring its own first answer would look like, and the controls cannot rule that out: they test reading on the crop, not self-agreement.

#### v2.1 (v2 plus the 124 patches)

- 631 corrected places, up from 521, on 104 of 123 adjudicated references (up from 95).
- The references' own error rate, pooled: 2.18%, up from 1.88% (median 1.25%). 67 of 123 are more than 1% wrong (59 on v2).
- With nothing patched, the base write-back still gives the published truth on 240 of 240 pages.
- 157 of the 2,662 v2.1 differences are new splits after a patch (111 on v2). They count as unadjudicated and are charged.

#### Re-score (#1052's step 2 code, unchanged)

Whole pages, Opus classes, page-cluster bootstrap 95%:

| | v2: n | v2: A | v2: B | v2.1: n | v2.1: A | v2.1: B | v2.1: B − A (paired) |
|---|---|---|---|---|---|---|---|
| bad pages rejected | 88 | 48 (0.545) | 64 (0.727) | 83 | 47 (0.566, 0.458–0.675) | **62 (0.747, 0.651–0.831)** | +0.181 (0.072 to 0.289) |
| good pages accepted | 152 | 142 (0.934) | 144 (0.947) | 157 | 146 (0.930, 0.885–0.968) | 147 (0.936, 0.898–0.975) | +0.006 (−0.051 to 0.064) |

**Flash classes on v2.1:**
- Bad pages: 85. A rejects 49 (0.576); B rejects 64 (0.753).
- Good pages: 155. A accepts 146; B accepts 147.

**By material, Opus classes on v2.1** (A / B):

| | bad pages rejected | good pages accepted |
|---|---|---|
| CHURRO print | 4/9 vs 2/9 | 68/71 vs 67/71 |
| CHURRO manuscript | 23/45 vs 36/45 | 14/15 vs 12/15 |
| typed print | 7/10 vs 7/10 | 44/50 vs 48/50 |
| Chinese | 13/19 vs 17/19 | 20/21 vs 20/21 |

**Sensitivities, Opus classes:**
- Full pages only: bad 81, B rejects 61 (0.753).
- U charged: bad 86, A rejects 48, B rejects 63 (0.733).

**The 68 untouched references on v2.1:** 38 are more than 1% wrong and 30 are within 1%.
- Correct rejections: A 19/38, B 35/38.
- False rejections: A 8/30, B 7/30.

**The 11 pages newly bad on v2 (Opus classes): 7 stay bad on v2.1 and 4 turn good.** No page goes from good to bad.
- Of the 7 that stay bad, A rejects 1 and B rejects 3.
- Each of the 7 stays above 1% because of charged differences other than the settled places: ref-upheld places, still-unsettled ones, conflicts and new splits. One of them (`ty-zh-6a3cbfedf9474f…`) had no unsettled place at all.
- Under Flash classes, 9 of the 14 stay bad.

**Decision rule (#1052, unchanged).**
- Opus classes: (a) B rejects 62/83 = 0.747 of bad pages, under the 0.769 bar, so **(a) fails**. (b) B's false rejections are 17 (10 good reads + 7 references) against A's 19 (11 + 8), so (b) holds.
- Flash classes: (a) 64/85 = 0.753 fails; (b) B 15 against A 17.

**Reading (preregistered rule, partial run):** on v2.1 arm B still **does not keep its catch rate**. It moves from 0.727 to 0.747, still under 0.769. It still beats A on bad pages by 18 points and makes fewer false rejections.

#### In plain words (partial, 57 calls)

A third look, at a close-up of each disputed spot, settled about two in three of the places it reached. It got all 20 planted test words right. Fixing those places in the answer key turned 4 of the 11 "newly bad" pages good again. The other 7 stay bad because of other errors on them. The blind-then-compare judge now catches 75% of bad pages, up from 73%, but not the 77% bar. About two thirds of the disputed places, almost all on manuscript pages far over the 1% line, were not reached before the weekly meter stopped the run. The rest run tomorrow.

### Limits

- 15 places on two tier 1 pages were not asked, because of the cap. 177 places are still unsettled after the crop reading, and 52 conflict with a v2 correction. All of them stay charged as #1052 charges them.
- Patching made 398 new splits (differences that no reader has adjudicated), and they are charged as certain errors. They sit on pages already far over 1%, so they move no page's verdict here. They would matter on a page near the line.
- The third reader is Opus. Where the families differed, it sided with Opus's earlier reading 71% of the time. No person looked.
- The families' classes are #1052's. Only the key text changes, as preregistered.
