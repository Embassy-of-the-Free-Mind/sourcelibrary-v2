---
stage: ocr
measure: [judged_vs_reference]
languages: [la, de, fr, en, it, grc]
scripts: [Latn, Grek]
canons: []
n_books: 140
n_pages: 140
verdict: "Gemini catches more (preregistered rule): on the 73 bad CHURRO reads, Gemini 3.8 Flash (medium) caught 60 and Opus 30, a paired difference of +0.41 (95% CI +0.30 to +0.52). It pays for it on good pages: it accepted 46 of 67 good reads (Opus 66) and 25 of 70 untouched human transcriptions (Opus 57). Its misses are nested inside Opus's: every bad read Gemini passed, Opus passed too (13 both, against 7.7 if independent; ratio 1.70, 1.43 to 2.09), so the two-judge rule is the Gemini judge alone and loses 0.38 of good pages. Opus held to its own fidelity 5 reaches about the same point (57/73, 52/67, 25/70). No own-family preference for the Gemini judge (-0.05, -0.23 to +0.13); Opus's is +0.38. Gemini repeat flips 4/20 against Opus 1/20."
status: informational
decision: "No route or judge change. The two-judge rule fails the brief's bar (it must lose under 0.10 of good pages; it loses 0.30 of good reads and 0.46 of human transcriptions), so no issue proposing it is opened. For the paper (#571): a second family catches what Opus passes mostly by being stricter, and both pass the same small set of near-miss pages."
feeds: [judge]
superseded_by: null
issue: [642, 571]
router_evidence: "none — the items are CHURRO-DS pages, not pages a lane serves; this measures the JUDGE, not a route"
defect_rates: "none — a judge comparison against a human reference, not a route comparison"
---
## 2026-11-20 · A second judge from another family: Gemini 3.8 Flash (medium) against CHURRO-DS human transcriptions, beside Opus (#642)

Part of #642 and #571 (the judge paper). Job `judge-second-642`.

PRIOR ART:
- `scripts/eval/experiments/2026-11-01-judge-calibration-churro-7263.md` and `scripts/eval/judge-calibration-7263/`: the frame, the packet, the key (truth = order-free CER `cer_lines`), the images and the stored Opus verdicts (`results/rows.jsonl`). Reused as they are; nothing is redrawn or rescored. The data lives read-only on this box at `/root/jobs/judge-data-571/judge-cal-churro-7263/judge-cal-7263/`.
- `scripts/eval/route-judge-6740/judge.mjs`: `judgePrompt` and `parseVerdict`, imported UNCHANGED.
- `scripts/eval/judge-compare-7611/run.mjs` (records `2026-11-01-flash-tier-judge-7611.md`, `2026-10-30-gemini-vs-opus-lane-judge-7611.md`): the gated agy image call (`installToolGate`, `gateCalls`) and the rule that a verdict counts only if the gate log shows `read_file`/`view_file`; its `/quota` stop. Restated in `scripts/eval/judge-second-642/run.mjs` because they are not exported. That runner scores Gemini against an adjudicated Opus label on our pages and has no human reference, so it does not fit as is.
- `scripts/eval/experiments/2026-11-20-judge-planted-sites-578.md` (#578): the recent runner shape (resumable verdict file, meters). Its result (gross planted real-word swaps are caught at hard and easy sites alike) is cited, not redone. #623 (sorting the misses by kind) and #624 (near-glyph plants) are siblings and are not redone here.
- `scripts/eval/INDEX.md` `lib/` table read: `lib/agreement-stats.mjs` `wilson` and `lib/paired-stats.mjs` `makeRng` are imported; the document-cluster bootstrap is six lines in the runner, as in 7263's `clusterBoot`.

Code: `scripts/eval/judge-second-642/run.mjs` (`check`, `judge`, `score`). Committed results will be `scripts/eval/judge-second-642/results/` (`rows.jsonl`: item id, CHURRO example id, stratum, kind, writer, CER, both judges' accept, fidelity and defect class:severity; `score.json`). **CHURRO-DS is licensed for research use only: no page text, no image and no judge quote is committed.** Raw verdicts stay in `$JOB_SCRATCH/judge-second-642`.

### Preregistration (committed and pushed before the first judge call)

**Check first.** The committed Opus rows reproduce the study's numbers: bad reads caught 30/73, good reads accepted 66/67, untouched transcriptions accepted 57/70 (`run.mjs check`, run 2026-11-20: reproduces; 210 items, 210 images). Of the 43 bad reads Opus accepted, 14 list at least one defect it called misleading (`misleads` or `wrong_text`), 24 only cosmetic ones, 5 none: reproduces the brief's 14 / 24 / 5.

**Items.** The 210 items of the 7263 key that are a real read (140: 70 written by agy Gemini 3.8 Flash-low, 70 by Opus, on the live OCR prompt v19.1) or an untouched human transcription (70). The planted items, the wrong-page controls and the 7263 repeats are not judged. The item text and image are byte-identical to what the Opus judge saw (`packet.json` text, `img/` JPEG).

**Truth.** As in 7263: a read is *bad* when its order-free CER against the CHURRO gold (`cer_lines`) is above 1%, *good* otherwise; an untouched transcription is good by definition. 73 bad reads, 67 good reads, 70 transcriptions. A judge *catches* a bad read when it returns `accept: false`.

**Judge.** `gemini-3.8-flash-medium` through `agy -p` (default pool, `--mode plan`), one blind call per item: the prompt is `judgePrompt({task:'ocr', lang, text}, IMG)`, unchanged, where IMG is the agy phrasing of 7611 ("the file ./page.jpg in your working directory. Open it with read_file (or view_file) before you answer ...") instead of Opus's "open it with Read". Nothing in the prompt names the writer, the study or the other judge. The workspace holds only `page.jpg`, behind the tool gate.
- A verdict counts only if `parseVerdict` parses it AND the gate log shows the model opened the image (`read_file` or `view_file`).
- An item without a counted verdict is called again, at most **2 calls in all**. An item with none after two is **missing**: reported by stratum and kind, never counted as accepted or rejected.
- Call order: `sha256('order642'+id)`; concurrency 3.
- No Argon, no Gemini API, no Opus judge call: the Opus verdicts are the stored ones.

**Repeat noise.** After the 210 are done, the first 20 items in `sha256('rep642'+id)` order that have a counted verdict are judged once more (one call each). Reported: Gemini flips k/20; beside it the Opus study's own repeats, 1 flip in 20 overall, and 1 in the 12 that were reads or transcriptions.

**Budget and stops.** At most **260 agy calls** in all (210 + 20 + up to 30 retries; if the cap would be reached, the repeats are cut first and that is reported). The runner reads `agy /quota` at start and every 20 calls and stops when the pool's weekly or 5-hour share left is under 0.15; it stops when this box's Claude weekly meter reaches 85%. It is resumable from `verdicts-gemini.jsonl`.

**Primary test (stated before any call).** On the bad reads both judges have a verdict for: Δ = (share caught by Gemini) − (share caught by Opus), paired by item, 95% CI by a bootstrap over source documents (10,000 resamples, seed 642; one page per document in this frame, so this is an item bootstrap in effect).
- **"Gemini catches more"** if Δ ≥ +0.15 and the CI excludes 0.
- **"No difference"** if the CI lies inside −0.10 to +0.10.
- Otherwise **undecided**, and the record says so.

**What n = 73 can detect.** For a paired difference the standard error is about √(d − Δ²)/√n, where d is the share of discordant pairs. With d = 0.25 the 95% CI is about ±0.11 and the difference detectable with 80% power is about 0.16; with d = 0.40 it is ±0.15 and 0.21. So the +0.15 bar sits at the floor of what this frame can see, and a "no difference" call is reachable only if the judges disagree on fewer than about one bad read in five and the point estimate is near zero. A smaller real gain than about 0.16 will most likely come out undecided.

**Secondary, in this order.** Every catch rate is shown beside the same judge's good-pages-accepted rate, because a judge that rejects more of everything is not a better judge.
1. **Good pages accepted**: reads under 1%, and the untouched transcriptions, k/n with Wilson intervals, and the paired difference Gemini − Opus with the document bootstrap.
2. **Overlap of misses**: of the bad reads, how many both judges accepted, against the count expected if they missed independently (n × Opus miss rate × Gemini miss rate); the ratio observed/expected with a document-bootstrap interval, and φ. **Shared blind spot** is stated when the ratio's CI lies above 1; **independent misses** when it includes 1 and the both-accepted count is within the CI of the expected count; the record says plainly which, or that it cannot tell.
3. **Two-judge rule** (reject if either rejects): bad reads caught, good reads and transcriptions accepted, and its gain and loss against Opus alone, with intervals. If it catches at least 0.15 more bad reads and loses under 0.10 of good pages, one issue proposing it for the route judge is opened (no route change in this job).
4. **Catch rate by error band** (1–3%, 3–10%, ≥10% order-free CER) and by print against handwriting, for each judge and for the two-judge rule.
5. **Judge family by writer family** (2 by 2): share of bad reads accepted in each cell, with good reads accepted beside it, and each judge's own-family gap (accept own-family bad − accept other-family bad) with a bootstrap interval. About 35 bad reads per writer, so each cell is small; the writers' bad reads differ in kind (Opus's misses are mostly manuscripts), so the gap is not CER-matched.
6. **Defects on accepted bad reads**: of the bad reads each judge accepted, how many list at least one defect at `misleads` or `wrong_text`, how many only `cosmetic`, how many none. Opus: 14 / 24 / 5 of 43 (checked above).
Also reported: accept agreement and κ between the two judges on all 210, and the missing items by stratum and kind.

**Confounds, declared now.**
- **The reference has errors of its own.** 7263 confirmed one by a model's look at the image (a signature the leaf does not print); job #623 is sorting the misses by kind and will be cited if it has reported. Some "misses" of both judges may be the gold's fault, which would inflate the overlap of misses.
- **One judge prompt**, written for and tuned on the Opus judge. Gemini is scored with a prompt that was not tuned for it.
- **Gemini wrote half the reads** (Flash-low, a different thinking tier of the same model family as this judge), so the Gemini judge has an own-family cell, as Opus does.
- **Image access differs**: Opus opened the image with Read; agy opens it with a file tool behind a gate, and the gate may drop items unevenly. Drops are reported by stratum and kind.
- **Prior expectation (7611):** Flash-medium was much stricter than Opus on our pages (passed 116 of 360 where Opus passed 215). A higher catch rate bought by rejecting good pages is what secondary 1 is there to show.

### Results (judged 2026-11-20 15:53Z to 18:21Z, after this preregistration was pushed at 014048482)

**Calls.** 230 agy calls in all (cap 260): 210 items and 20 repeats, plus none retried. Every call opened the image (gate log `read_file`) and parsed: **0 missing items**, in every stratum and kind. Mean 114 s a call. The default pool read 0.676 weekly left at the start and 0.662 at the end (other lanes share it). No Opus judge call, no paid API, no write to any served collection. Inbox: no notes.

**Each judge on all 210 items** (k/n, Wilson 95% CI; truth = order-free CER against the CHURRO gold, bad above 1%):

| | bad reads caught | good reads accepted | human transcriptions accepted |
|---|---|---|---|
| Opus (stored, #7263) | 30/73, 0.41 (0.31 to 0.53) | 66/67, 0.99 (0.92 to 1.00) | 57/70, 0.81 (0.71 to 0.89) |
| Gemini 3.8 Flash medium | 60/73, 0.82 (0.72 to 0.89) | 46/67, 0.69 (0.57 to 0.78) | 25/70, 0.36 (0.26 to 0.47) |
| two-judge rule (reject if either rejects) | 60/73, 0.82 (0.72 to 0.89) | 46/67, 0.69 (0.57 to 0.78) | 25/70, 0.36 (0.26 to 0.47) |

**Primary test.** Gemini minus Opus, bad reads caught, paired: **+0.41 (95% CI +0.30 to +0.52)**, n = 73. Discordant pairs: 30 caught by Gemini only, 0 by Opus only. By the preregistered rule (≥ +0.15 and the CI excludes 0): **Gemini catches more.**

**Secondary 1: good pages accepted.** Gemini minus Opus, paired: good reads −0.30 (−0.40 to −0.19); human transcriptions −0.46 (−0.57 to −0.34). Gemini's higher catch rate is bought with good pages. Neither judge is better on both counts. On this frame Gemini's accept separates bad from good reads more (bad 13/73 accepted, good 46/67) than Opus's does (43/73, 66/67), but it rejects most human transcriptions, which Opus does not.

**Secondary 2: overlap of misses.**
- Bad reads both judges accepted: **13 of 73**, against **7.7** expected if they missed independently (Opus missed 43, Gemini 13).
- Ratio observed / expected **1.70 (1.43 to 2.09)**, φ 0.39. The CI lies above 1: by the preregistered rule, **the two judges share a blind spot.**
- The overlap is the largest the two miss rates allow: all 13 of Gemini's misses are among Opus's 43 (73/43 = 1.70 is the ceiling of the ratio). The misses are nested, not just correlated.
- The 13 are near misses: median order-free CER 2.3%, 10 of them manuscripts. Gemini called none of its defects on them misleading (secondary 6).

**Secondary 3: the two-judge rule** is the Gemini judge alone, because Opus never rejected a bad read Gemini accepted. Against Opus alone it gains +0.41 of bad reads (0.30 to 0.52) and loses 0.30 of good reads and 0.46 of human transcriptions: 0.38 of all good pages (0.29 to 0.47). The brief's bar for proposing it (gain ≥ 0.15, loss < 0.10) is not met, so no issue is opened.

**Secondary 4: by error band and by print against handwriting** (bad reads caught):

| | n | Opus | Gemini |
|---|---|---|---|
| 1 to 3% | 18 | 2/18 | 11/18 |
| 3 to 10% | 28 | 10/28 | 22/28 |
| 10% and over | 27 | 18/27 | 27/27 |
| print | 16 | 6/16 | 13/16 |
| manuscript | 57 | 24/57 | 47/57 |

Good pages beside them: print good reads Opus 63/64, Gemini 46/64; print transcriptions Opus 35/40, Gemini 19/40; manuscript transcriptions Opus 22/30, Gemini 6/30 (manuscript good reads: 3, Opus 3/3, Gemini 0/3). The Gemini judge rejects 24 of 30 manuscript transcriptions. Per stratum, bad reads caught by Opus and by Gemini: Latin print 2 and 5 of 7, German print 0 and 3 of 3, French print 2 and 3 of 4, English print 2 and 2 of 2, Italian MS 3 and 14 of 18, Greek MS 10 and 17 of 19, Latin MS 11 and 16 of 20.

**Secondary 5: judge family by writer family** (share of bad reads accepted; small cells):

| bad reads written by | n | Opus judge accepted | Gemini judge accepted |
|---|---|---|---|
| Opus | 34 | 27/34 | 7/34 |
| Gemini 3.8 Flash-low | 39 | 16/39 | 6/39 |

Good reads accepted beside them: Opus-written 36, Opus judge 36/36, Gemini judge 26/36; Gemini-written 31, Opus judge 30/31, Gemini judge 20/31. Own-family gap (accepts own-family bad minus other-family bad): Opus judge **+0.38 (+0.17 to +0.59)**; Gemini judge **−0.05 (−0.23 to +0.13)**. The Gemini judge treats the two writers' bad reads alike and does not favour its own family's text. The gaps are not CER-matched: Opus's bad reads are more often manuscripts.

**Secondary 6: defects on the bad reads each judge accepted.** Opus, 43 accepted: 14 list a misleading defect (`misleads` or `wrong_text`), 24 only cosmetic ones, 5 none (checked: as the brief). Gemini, 13 accepted: 0 misleading, 6 only cosmetic, 7 none. When the Gemini judge passes a bad read it has not seen a sense-changing error; Opus passes 14 pages on which it named one.

**Agreement and noise.** The two judges agree on 128 of 210 items, κ 0.30. Repeat: the Gemini judge flipped **4 of 20** (all four on good reads, three of them reject then accept); the Opus study's repeats flipped 1 of 20 (1 of the 12 that were reads or transcriptions). A fifth of Gemini's verdicts near its bar are noise.

### Exploratory (not preregistered)

**Opus at a stricter bar.** Counting an Opus accept only when it also gave fidelity 5: bad reads caught 57/73, good reads accepted 52/67, human transcriptions accepted 25/70. That is about Gemini's operating point (60/73, 46/67, 25/70). Most of what the second family adds here is a stricter bar, which the first judge's own fidelity score can already set. At matched strictness the misses still overlap more than chance: 9 bad reads passed by both, against 2.9 if independent; Gemini alone caught 7 that this stricter Opus passed, and Opus alone 4.

**Against #623's cleaned truth** (`scripts/eval/experiments/2026-11-20-judge-misses-by-kind-623.md`, its committed `results/pages.jsonl`: each bad CHURRO read re-labelled once reference faults and conventions are removed):
- Opus adjudicating: of 51 still bad, Opus caught 27 (0.53, 0.40 to 0.66) and Gemini **46 (0.90, 0.79 to 0.96)**, difference +0.37 (+0.24 to +0.51). Both missed 5, against 2.4 if independent.
- Gemini 3.8 Flash adjudicating (the same model as this judge, so not independent of it): of 54 still bad, Opus 27, Gemini 49; both missed 5.
- Of the 22 pages #623 found not really bad (Opus adjudicating), the Opus judge rejected 3 and the Gemini judge 14. Of the 13 joint misses above, 8 were not really bad by #623; the shared blind spot on real errors is **5 pages of 51**.

### Reading it

1. **Does another family catch more?** Yes, by a wide margin: 60 against 30 of 73, and 46 against 27 of the 51 that stay bad on #623's cleaned truth.
2. **Is it a better judge?** Not on this evidence alone. It rejects 21 of 67 good reads and 45 of 70 human transcriptions, and repeats flip 4 times in 20. Opus held to fidelity 5 sits at about the same point. Whether Gemini's rejections of human transcriptions are right is not measured here: #7263 found one gold wrong by a model's look at the image, and #623 shows the references carry other editions and conventions. Some of the 45 will be reference faults that Gemini sees and Opus forgives.
3. **Do they miss the same pages?** Yes. Gemini misses nothing that Opus catches. The pages both pass are near misses, mostly manuscripts, and on #623's truth five of them carry real errors that both judges read past. A second family adds sensitivity, but it does not reach a set of pages the first one cannot: it reaches further along the same order.
4. **Self-preference.** The Gemini judge shows none (−0.05) while Opus's own-family gap is +0.38 on the same reads. The Gemini judge rejected 27 of the 34 bad Opus-written reads, where the Opus judge rejected 7, and it is about as strict on Gemini-written ones (6 of 39 accepted). That supports reading Opus's manuscript gap (Section 7 of the paper) as preference rather than as better Opus reading.

### Limits

- One prompt, tuned on Opus, and one Gemini tier. The image instruction names `read_file` instead of Read.
- Truth is CER against a reference with its own errors; #623's re-labelling covers the bad reads only, not the good reads or the transcriptions.
- 16 bad print reads: the print rows are direction, not value.
- The Gemini judge is the same model family, at another thinking tier, as half the writers.
- Every verdict here is a model's; no person judged a page.

TAKEN: the exploratory rescore against #623 uses its committed per-page labels as they are; nothing of #623 is redone — why: it reported before this record was written and its labels address the declared reference confound directly (#642).
