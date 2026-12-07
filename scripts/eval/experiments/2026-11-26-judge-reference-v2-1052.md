---
stage: ocr
measure: [judged_vs_reference]
languages: [la, de, fr, en, it, grc, zh]
scripts: [Latn, Grek, Hani]
canons: []
n_books: 240
n_pages: 240
verdict: "v2 key corrects 521 places on 95/123 references (59 >1% wrong); on it blind-then-compare (B) rejects 64/88 bad pages (0.727 < bar 0.769: does not keep its catch rate) vs shown A 48/88; false rejections B 17 vs A 20"
status: informational
decision: "Paper #571 version 2 and the lane-judge question of #1052: a corrected reference set (v2) from two model families, and both judges re-scored on it. No router change: this measures the judges and their answer key, not a route."
feeds: [judge, figure]
superseded_by: null
issue: [1052, 571, 765, 623, 670]
router_evidence: "none — adjudicates places in reference texts against the page image and re-scores stored judge verdicts; no OCR or translation is written, no page verdict"
defect_rates: "none — reference faults and re-scored judge verdicts, not a route comparison"
---
## 2026-11-26 · A corrected answer key for the judge panels (v2), and both judges re-scored on it (#1052)

Part of #571 (the paper, version 2). Lands #1052 (steps 1 and 2; step 3, the router test, is a separate issue).

PRIOR ART:
- `scripts/eval/experiments/2026-11-20-judge-misses-by-kind-623.md` and `scripts/eval/judge-misses-by-kind-623/` (#623): the 123 bad pages, the differences between each read and its reference, the sample of at most 15 a page (55 pages sampled), the two-family adjudication (`adjudicationPrompt`, `parseAdjudication`, `classOf`), the planted controls (`plantLatin`), the 1% rule (`TAU`) and the real-error estimate (`estimateEd`). All imported UNCHANGED. Its answers (`answers-opus.jsonl`, `answers-flash.jsonl`) are the first half of step 1. What #623 did not do: it removed reference faults page by page inside its own score and kept no corrected text, and each family's classes stood alone.
- `scripts/eval/experiments/2026-11-22-judge-blind-read-765.md` and `scripts/eval/judge-blind-read-765/` (#765): the blind-then-compare judge (arm B), its 279 flags on the 68 untouched references with Gemini 3.8 Flash's confirmation, and the stored verdicts of both arms on the 240 model reads (`results/rows.jsonl` `A_accepted`, `B_reject`). Imported: `pageText`, `pageRule`. Its flags and confirmations are the second half of step 1. #765 ended: "A lane judge built this way would need its 1% rule checked against references cleaned by two families first." This does that.
- `scripts/eval/experiments/2026-11-20-judge-ladder-real-misreads-670.md` and `scripts/eval/judge-ladder-670/` (#670): the 68 untouched references, arm A's verdicts on them (its own and the reused #624, #7880 and #7263 verdicts), and the statistics `clusterCI`, `pairedClusterDiff`, `kn`, imported. Its `confirmed` asks whether two adjudicators agree that a REFERENCE word is right; it does not name a shared printed reading, so the status rule below is new.
- `scripts/eval/judge-cal-7866bar-7263/` (`truthLatin`, `truthHan`) and `scripts/eval/judge-calibration-7263/` (`cerLines`): the truth functions, imported and re-run on the v2 texts.
- `scripts/eval/route-judge-6740/judge.mjs` `opusCall` and the gated agy call of `judge-compare-7611` as #623 restated it: reused.
- Searched `scripts/eval/INDEX.md` (lib table: "reference", "correct", "patch", "v2"), `gh issue list --search "corrected reference set"` and `gh pr list --search "reference set judge"` (all states): nothing else patches a reference text from adjudications.

Code: `scripts/eval/judge-reference-v2-1052/` (`lib.mjs`: #623's alignment restated with positions, the reading an answer names, the status rule, patching; `run.mjs`: setup, check, pending, adjudicate, corrections, v2, score). Work files in `$JOB_SCRATCH/run`; the two studies' scratch copied read-only to `$JOB_SCRATCH/inputs/`.

**Licence.** CHURRO-DS is for research use only: for CHURRO pages the repo holds ids, offsets, classes and counts, never words, and the v2 texts go to a private R2 key. Typed print and Chinese: per source, below.

### Preregistration (committed and pushed before the first model call)

**The references (240, one stored read each).** CHURRO 140 (print 80, manuscript 60), typed print 60 (DTA 20, EEBO-TCP 35, CAMENA 5), Chinese 40 (Siku manuscripts against Kanripo WYG leaves). Of these, 123 are #623's bad pages (adjudicated) and 68 of those also carry #765's flags. The other 117 references were never adjudicated (their reads were within 1%); their v2 text is the original.

**Check before any call (`run.mjs check`, done).** #623's alignment is restated only to keep each difference's position in the reference. On every page it gives exactly #623's differences (123 of 123 pages) and #765's (68 of 68), field by field.

#### Step 1. The correction rows

One row per adjudicated place: page key, stratum, source, place (line and token range in the reference for Latin script, character range in the Kanripo window for Chinese), the reference reading, the printed reading Opus names, Opus's class, Flash's class, status. Words only for sources whose licence allows (below); for CHURRO the row holds offsets, classes, edit sizes and status.

**The reading an answer names** (`lib.mjs readingOf`): "X" or "Y" names that label's reading; "other" names its `printed` letters (none if empty or "unclear"); "same" and "unclear" name none. Readings are compared after #623's fold (`normalizeForScript` v4 with ß folded, spaces out; Chinese: `foldHan`). In #623 the reference is the side that is not the read; in #765 the reference is the candidate (the read side) and the other side is Opus's blind read.

**Status** (`lib.mjs statusOf`), from Opus's and Flash's answers on the same place:
- **corrected**: both name a printed reading, the two are equal, and it is not the reference's. The reference is patched there with Opus's reading.
- **convention**: both answer "same" (class C). Recorded, not patched.
- **stands**: neither says the reference is wrong (each names the reference's reading or answers "same", not both "same"). Not patched. (A fourth status the brief did not list; it is needed for places where both families uphold the reference.)
- **unsettled**: anything else: either says "unclear", they name different readings, or one says the reference is wrong and the other does not. Not patched; the page is marked.
- Two corrected places from different calls that overlap in the reference with different readings both become unsettled (`conflict`). Identical ones are merged.

**#765's places.** Its 279 flagged places on the 68 untouched references: Opus's look-again answer and Flash's confirmation, same rules. A flagged place is one where Opus said the page does not print the reference's reading, so on these "stands" is impossible by construction and the place is either corrected or unsettled. #765's unflagged places had Opus only and are not rows.

**Finishing #623's 55 sampled pages (the only model calls).** Every difference #623 did not ask (1,867 places on 55 pages: CHURRO print 209, CHURRO manuscript 1,595, typed print 23, Chinese 40) is put to both families with `adjudicationPrompt` UNCHANGED, the image and, over 1,600 px, its three bands (#623's `writeImages`, restated). The places of a page go in text order, split evenly into calls of at most 15: **154 calls for each family**. X and Y are drawn per place with seed 1052 (`lab:<page>~<call>:<n>`); which is the read is never said.
- **Controls: 10**, planted as #623 did (`plantLatin`, a near-glyph letter in a 5+ letter word both texts agree on; for Chinese, one character of the same leaf), into 10 of the calls that hold fewer than 15 places, one a page, seeded: CHURRO 6, typed print 2, Chinese 2; reference altered on 5 (answer G), read altered on 5 (answer R). Score: the share where the adjudicator names the side that matches the page. **If either adjudicator scores under 0.8 on them, that goes at the top of the results.**
- **Opus**: `claude-opus-5-5` through `claude -p` on this box's subscription (`opusCall`, Read only). **Flash**: `gemini-3.8-flash-medium` through agy, workspace gated to `read_file` / `view_file`; a reply counts only if the gate log shows the image opened. Up to 3 tries a call; a reply that does not parse is retried. Concurrency 3 each.
- A page is **full** when every one of its differences has an answer from both families, otherwise **partial**.

**v2 texts** (`run.mjs v2`). The original reference with every corrected place patched. Latin script: written back line by line from #623's tokens (the reference's own raw tokens, hyphenation at line ends joined as #623's tokens join it), corrected token ranges replaced; a corrected addition (text the page prints and the reference lacks entirely) goes in as its own line at its position down the page. Typed print notes are kept as they are. Chinese: the Kanripo leaves k−1..k+1 patched at the corrected character ranges. The unpatched write-back is the base every v2 truth is compared with; its truth must equal the published truth on every page (checked, reported).

**Per-page summary** (`results/pages.jsonl`): differences, asked, corrected, unsettled, convention, stands, full or partial, and **the reference's own error rate**: corrected letter edits (between the reference's reading and the printed reading) over the reference's letters.

**Declared limit.** A reference is only checked where some read differs from it. A place where the reference and every read agree, and all are wrong, is not found.

#### Step 2. Both judges re-scored on v2 (no new judge calls)

**Truth on v2, per read.** The truth function the read was first scored with (CHURRO: `cerLines`; typed print: `truthLatin`, its `miss` and `extra` channels apart; Chinese: `truthHan`) is re-run with the v2 text. The read's differences against v2 (same aligner) inherit the classes of the original difference with the same read span and the same two readings; a v2 difference with no such match is **unadjudicated** (it arose from a patch, or its page was never adjudicated).
- **Charged** under a family's classes: that family's class is R (R1 to R4); or G (that family says the reference is wrong, but the two families did not agree, so the reference stands); or unadjudicated. **Not charged**: that family's class is C or U. Sensitivity: U charged.
- **Real rate** = the truth rate on v2 × the charged share of the v2 edit distance (#623's `estimateEd`: places asked by #623 in its certainty stratum count as they are, every other asked place counts as drawn, never-asked places on partial pages are scaled from the drawn ones; on full pages it is exact).
- **Bad on v2** = real rate above 1% (`TAU`), or #623's span rule on a charged difference (typed print: an addition of 10+ letters; Chinese: a run with 4+ read characters and 4+ edits). **Good** = not bad. On the 117 never-adjudicated references every difference is unadjudicated, so their truth is the plain truth on v2 (= on v1, as nothing is patched).
- Reported under **Opus classes and Flash classes side by side**, and on **full pages alone** (with the 117 never-adjudicated pages) as a sensitivity.

**Whole pages.** The 240 stored reads (CHURRO 140, typed print 60, Chinese 40), arm A's verdicts (shown judge, `A_accepted`) and arm B's (blind then compare, `B_reject`), both stored in #765's `rows.jsonl`. Reported: bad pages rejected k/n and good pages accepted k/n, each arm, page-cluster bootstrap 95% intervals (one read a page, so the cluster is the page; `clusterCI`, 10,000 resamples, seed 1052), and B − A on each, paired (`pairedClusterDiff`, seed 1052). By material (CHURRO print, CHURRO manuscript, typed print, Chinese) and against #765's figures on #623's truth (still-bad rejected A 46/78, B 60/78; good accepted A 111/117, B 113/117).

**The 68 untouched references as candidates against v2.** A reference is **bad under v2** when its own error rate (corrected letter edits over its letters) is above 1%. For each judge: rejections of bad-under-v2 references (correct rejections) and of references within 1% (false rejections), k/n. Flags per page: arm B's flags (#765's flagged places) that land on a corrected place, against elsewhere; arm A's defects (from its stored verdicts on the untouched reference: #670's own, or the reused #624, #7880 and #7263 verdicts, as #670's rows name them) located with #623's `seenBy` on the corrected places, against elsewhere.

**The decision rule (#1052) and how it is read.**
- **"Goes forward to a router test as the lane judge"** if, on v2 with Opus classes, (a) B's rejection rate of bad pages is at least #765's 60/78 (0.769), and (b) B's false rejections of correct text, counted as good reads rejected plus within-1% references rejected, are no more than A's (count).
- **"The fix costs clean pages"** if (a) holds and (b) does not: the paper's version 2 reports the number (B's false rejections minus A's, both counts, and per page).
- If (a) does not hold, the reading is that B **does not keep its catch rate** on the corrected key, and that is reported.
- The same rule is applied under Flash classes and reported beside; if the two readings differ, the record says so and Opus's stands as the primary (as in #623), since the paper's numbers were Opus-class.

**Declared now.**
- Both adjudicators are models reading the image; no person looked. Opus is the judge's own family, which is why a place needs both.
- The v2 key is conservative: it corrects only where both families name the same printed reading, so it under-corrects. Places one family alone calls a reference fault stay charged to the read.
- A difference split differently once a patch moves the alignment counts as unadjudicated and is charged. The number of such differences is reported.
- Arm A's and arm B's verdicts are #765's, made against no reference; only the truth changes.

**Budget.** Opus: 154 calls planned, cap 400 including retries, stop if this box's weekly Claude meter reaches 90% (it read 83% at the start, account of this box's login; the meter is shared with this session). Flash: 154 calls, cap 400, stop if the agy pool's weekly remaining falls under 0.15 (default pool 0.36 at the start). Subscription only: no paid API, no Argon. No write to `pages`, `books` or any served collection; no page verdicts.

**What is committed.** `scripts/eval/judge-reference-v2-1052/results/`: `corrections.jsonl` (no CHURRO words), `pages.jsonl`, `score.json`, and the v2 texts of the typed and Chinese pages whose licence allows redistribution.

### Results (2026-11-26; every number from `scripts/eval/judge-reference-v2-1052/results/score.json`)

**Controls.** Opus 10/10, Flash 9/10 (it missed one planted reference fault). Both are at or above 0.8.

**Calls.** 154 Opus and 154 Flash, none stopped. Flash: 152 parsed, 2 unparsed after retries (their places are `unanswered`). Claude weekly meter 83% → 85%; agy default pool weekly 0.34 → 0.28. No paid API.

#### Step 1. The corrected reference set

| places | corrected | stands | convention | unsettled |
|---|---|---|---|---|
| #623 (1,252) | 184 | 483 | 295 | 290 |
| #765 (279) | 147 | — | — | 132 |
| new, #1052 (1,867) | 242 | 701 | 434 | 490 |
| **all 3,398** | **573** | **1,184** | **729** | **912** |

Unsettled, why: the two families name different readings 691, one says the reference is wrong and the other does not 99, overlapping corrections that disagree 58, unclear 49, unanswered 15. 52 identical overlapping corrections were merged, which leaves 521 patched places.

Pages: 95 of the 123 adjudicated references are patched somewhere. 121 are **full** and 2 are **partial**. With nothing patched, the base write-back reproduces the published truth on 240 of 240 pages.

**How wrong the references were** (corrected letter edits over reference letters, adjudicated references only):

| stratum | pages | patched | > 1% wrong | pooled | median |
|---|---|---|---|---|---|
| CHURRO print | 16 | 12 | 4 | 1.80% | 0.51% |
| CHURRO manuscript | 57 | 46 | 32 | 2.17% | 1.14% |
| typed print | 19 | 16 | 6 | 0.85% | 0.28% |
| Chinese (Siku/Kanripo) | 31 | 21 | 17 | 2.43% | 1.28% |
| all | 123 | 95 | 59 | 1.88% | 0.91% |

The "> 1%" column counts all 123 adjudicated references. For the 68 untouched references alone, 35 are more than 1% wrong on v2.

**Licences, per source.** EEBO-TCP CC0 1.0, CAMENA CC BY-SA and Kanripo CC BY-SA 4.0: their patched texts are committed (`results/v2-texts.json`, 36 pages). DTA: each text has its own licence and some are non-commercial; the per-text manifest is only on R2, so DTA is not committed. CHURRO-DS is research use only, so the repo holds no words from it. All 240 v2 texts are in the private bucket `sl-corpus-snapshots`, key `eval-refs/reference-v2-1052/v2-texts.json.gz`, and the sha256 was checked by a full read-back (`results/r2.json`).

#### Step 2. Both judges re-scored on v2

**Whole pages, Opus classes** (240 reads; page-cluster bootstrap 95%):

| | n | arm A (shown) | arm B (blind, then compare) | B − A (paired) |
|---|---|---|---|---|
| bad pages rejected | 88 | 48 (0.545, 0.443–0.648) | 64 (0.727, 0.636–0.818) | +0.182 (0.080 to 0.284) |
| good pages accepted | 152 | 142 (0.934, 0.895–0.974) | 144 (0.947, 0.908–0.980) | +0.013 (−0.039 to 0.066) |

**Flash classes:** bad 92: A 51 (0.554, 0.457–0.652), B 65 (0.707, 0.609–0.793), B − A +0.152 (0.043 to 0.261). Good 148: A 141 (0.953), B 141 (0.953), B − A 0.000 (−0.047 to 0.047).

**By material, Opus classes, bad pages rejected, A / B:** CHURRO print 4/9 vs 2/9; CHURRO manuscript 23/48 vs 38/48; typed print 8/12 vs 7/12; Chinese 13/19 vs 17/19. Good pages accepted, A / B: 68/71 vs 67/71; 11/12 vs 11/12; 43/48 vs 46/48; 20/21 vs 20/21.

**Sensitivities.** Full pages only (238 pages, Opus classes): bad 86, A 47 and B 63 (0.733); good 152, A 142 and B 144. U charged (Opus classes): bad 90, A 49 and B 64 (0.711); good 150, A 141 and B 142.

**What moved against #623's truth** (descriptive, added after preregistration). Under Opus classes, 77 pages are bad on both keys: A rejects 46 and **B rejects 60 (0.779)**, the same pages as #765's 60/78. One page is bad only on #623's key and neither arm rejects it. **11 pages are bad only on v2**: A rejects 2 and B rejects 4. Eight of those 11 have at least one place where Opus calls the reference wrong but Flash names another reading or says it is fine. The preregistered rule leaves such a place unpatched and charges it to the read; #623's per-family truth did not. Under Flash classes the split is 78 bad on both keys (A 45, B 59), 1 bad only on #623's key, and 14 bad only on v2 (A 6, B 6). 111 of the 2,724 v2 differences are unadjudicated (new splits after a patch), and they are charged.

**The 68 untouched references as candidates against v2** (35 more than 1% wrong, 33 within 1%):

| | correct rejections (bad refs) | false rejections (refs within 1%) |
|---|---|---|
| arm A | 17/35 (0.486, 0.330–0.644) | 10/33 (0.303, 0.174–0.473) |
| arm B | 33/35 (0.943, 0.814–0.984) | 9/33 (0.273, 0.151–0.442) |

Flags: 171 of B's 279 flags land on a corrected place and 108 land elsewhere (1.59 a page). 122 of A's 260 defects land on a corrected place and 138 elsewhere (2.03 a page).

**Decision rule.** Opus classes: (a) B rejects 64/88 = 0.727 of bad pages, under the 0.769 bar, so **(a) fails**. (b) B's false rejections of correct text are 17 (8 good reads + 9 references), against A's 20 (10 + 10), so (b) holds. Flash classes give the same reading: (a) 65/92 = 0.707 fails; (b) B 16 against A 17.

**Reading (preregistered rule):** on the corrected key, arm B **does not keep its catch rate**. It catches 0.727 of bad pages, not 0.769. It still beats arm A on bad pages by 18 points and makes fewer false rejections (17 against 20). The drop comes entirely from pages the conservative key newly calls bad. On the pages both keys call bad, B catches the same 60 as before.

### In plain words

The answer keys had errors of their own. Where two different model families looked at the image and agreed on what the page prints, they corrected 521 places on 95 of 123 pages. About half the checked references (59 of 123) were more than 1% wrong. With the keys fixed, the blind-then-compare judge still catches far more bad pages than the shown judge (73% against 55%) and rejects fewer good ones. But it does not reach the 77% it was credited with. The new key counts some pages as bad because the two families disagreed about the reference, and the judge passes most of those.

### Limits

- A reference is only checked where some read differs from it. Places where the reference and every read agree, and are all wrong, were not found.
- Both adjudicators are models reading the image; no person looked. Opus is the judge's own family. Flash missed 1 of 10 planted controls.
- The key is conservative by design. It patches only where both families name the same reading, so 912 places stay unsettled. A place Opus alone calls a reference fault is charged to the read. That accounts for 8 of the 11 pages that turn bad under Opus classes, and so for the bar failing.
- Two pages are partial, and their unasked places are scaled as #623 did. 15 places are unanswered because 2 Flash replies never parsed.
- The 117 never-adjudicated references are unchanged. Their reads were within 1%, but they were never checked.
- The arms' verdicts are #765's single runs; nothing was re-judged.

### Changes after preregistration

(a) A fourth status, `stands`, was preregistered as an addition. (b) Latin-script patches are applied to the raw reference at character offsets (`patchLatinRaw`) instead of being written back from tokens, on all 200 Latin pages. The base check (240/240) held. (c) Overlap rule: a narrower corrected reading contained in a wider one is merged; otherwise both become unsettled (`conflict`). (d) The runners were moved to systemd units partway through. About 7 calls were lost and redone; Flash ran at concurrency 4, not 3. (e) `truth_moves.rejections` (A and B rejections inside each move category) was added to `score.mjs` after the result as a description; it does not enter the decision.

### What this changes

- **The paper (#571, version 2).** Report the v2 numbers and the reference error rates (1.88% pooled; 59 of 123 checked references more than 1% wrong). Report that B's advantage over A survives on the corrected key (+18 points on bad pages, fewer false rejections) but its catch rate falls to 0.727 under the preregistered rule.
- **Lane judge (#1052 step 3).** By its own rule, B does not go forward to a router test as-is. The open question is the 912 unsettled places. A third reader (a person, or a second Opus pass with a fresh draw) on the 8 pages where Opus alone calls the reference wrong would settle whether the bar truly fails or the key is too strict. That is a separate issue, not this PR.
- **Every eval scoring against these panels.** Score against v2 (R2 key above), not the original references. About half the checked references are more than 1% wrong.
