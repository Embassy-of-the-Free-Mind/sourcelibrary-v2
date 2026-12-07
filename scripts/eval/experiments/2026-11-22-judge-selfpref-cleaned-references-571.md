---
stage: ocr
measure: [judged_vs_reference]
languages: [la, de, fr, en, it, grc]
scripts: [Latn, Grek]
canons: []
n_books: 73
n_pages: 73
verdict: "The Opus judge's own-family gap on manuscripts does not come from faulty references. Against the cleaned references of #623, of the manuscript reads that are still bad it accepted 18 of 25 written by Opus and 2 of 18 written by Gemini 3.8 Flash (Opus classes; gap +0.61, +0.37 to +0.82), and 20 of 27 against 4 of 20 by Gemini 3.8 Flash's classes (+0.54, +0.29 to +0.76). As measured it was 23 of 30 against 10 of 27 (+0.40). The Opus-written bad reads are less wrong (median real error 5.8% against 12.8%), but the gap holds inside the 3% to 10% band: 7 of 9 against 0 of 6. The Gemini judge shows no own-family gap on the same reads. Print has too few still-bad reads to say anything. Not preregistered."
status: informational
decision: "No route or judge change: the judge already does not decide a manuscript route written by its own model. For the paper (#571): the convention confound named in its self-preference section is tested and does not explain the gap."
feeds: [judge]
superseded_by: null
issue: [571]
router_evidence: "none — the items are CHURRO-DS pages, not pages a lane serves; this measures the JUDGE, not a route"
defect_rates: "none — a judge analysis against a human reference, not a route comparison"
---
## 2026-11-22 · Does the judge's own-family gap survive the cleaned references? A reanalysis of committed results (#571)

Part of #571 (the judge paper). No model calls and no spend: the script reads per-item results that are already committed.

PRIOR ART:
- `scripts/eval/experiments/2026-11-01-judge-calibration-churro-7263.md`: the self-preference result (manuscript DBG +0.43), measured against the human transcriptions as they stand.
- `scripts/eval/experiments/2026-11-20-second-judge-gemini-churro-642.md` and `scripts/eval/judge-second-642/results/rows.jsonl`: both judges' verdicts on the 73 bad reads, with the writer of each read. It splits by writer, against the references as they stand.
- `scripts/eval/experiments/2026-11-20-judge-misses-by-kind-623.md` and `scripts/eval/judge-misses-by-kind-623/results/pages.jsonl`: each bad page's real-error rate once reference faults (G) and conventions (C) are removed, by two adjudicators. It re-scores the catch rate and never splits by writer.
- This record joins the last two. Nothing is redrawn, re-judged or re-adjudicated.

Code: `scripts/eval/judge-misses-by-kind-623/selfpref-cleaned.py`. Result: `scripts/eval/judge-misses-by-kind-623/results/selfpref-cleaned.json` (counts only; no page text).

### Why

The paper's self-preference section says the manuscript gap is confounded: the judge's own model may regularise a manuscript in ways a diplomatic transcription does not, and the judge may be right to accept that. #623 then removed exactly those differences (conventions, class C) and the reference's own faults (class G) from every bad page. Koyama et al. (arXiv:2604.11589) report self-preference in multimodal judges both with and without a reference, which is a reason to ask whether ours depends on the reference being wrong. So: among the reads that are still bad against the cleaned references, does the Opus judge still accept more of the ones its own model wrote?

**Not preregistered.** The question was set after reading related work on 22 November 2026, with every result below already computable from committed files. Read it as a robustness check on a published number, not as a new test.

### Method

- Frame: the 73 CHURRO-DS reads that are more than 1% from the human transcription (#7263), one page per source document: 57 manuscript reads and 16 print reads. Writers alternate within each stratum: Claude Opus 5.5 or Gemini 3.8 Flash.
- A read is *still bad* when its real misreads alone (classes R1 to R4 of #623) exceed 1% of the reference's letters. Two adjudicators made that call in #623, Claude Opus 5.5 and Gemini 3.8 Flash at medium thinking, and both are reported.
- Verdicts are the stored ones: the Opus judge of #7263 and the Gemini 3.8 Flash (medium) judge of #642. A judge's *own-family gap* is the share of still-bad reads it accepts among those its own family wrote, minus the same share among those the other family wrote.
- Intervals: Wilson for a share; for a gap, a bootstrap over pages (10,000 draws, seed 571). Pages are the unit because the frame has one page per source document.
- Check: the script stops unless the two files describe the same 73 reads and agree on every Opus verdict. They do.

### Result

Still-bad reads accepted, by who wrote the read:

| stratum | bad by | judge | Opus-written accepted | Gemini-written accepted | own-family gap |
|---|---|---|---|---|---|
| manuscript | reference as it stands | Opus | 23/30 | 10/27 | +0.40 (+0.15 to +0.62) |
| manuscript | cleaned, Opus classes | Opus | 18/25 | 2/18 | +0.61 (+0.37 to +0.82) |
| manuscript | cleaned, Gemini 3.8 Flash classes | Opus | 20/27 | 4/20 | +0.54 (+0.29 to +0.76) |
| manuscript | reference as it stands | Gemini 3.8 Flash | 5/30 | 5/27 | +0.02 (-0.18 to +0.23) |
| manuscript | cleaned, Opus classes | Gemini 3.8 Flash | 3/25 | 0/18 | -0.12 (-0.24 to 0.00) |
| manuscript | cleaned, Gemini 3.8 Flash classes | Gemini 3.8 Flash | 3/27 | 1/20 | -0.06 (-0.22 to +0.09) |

Cleaning the references does not shrink the Opus judge's gap on manuscripts. It widens it, because cleaning removes more Gemini-written reads from the accepted side: of the 10 Gemini-written manuscript reads the judge accepted, 8 are no longer bad by Opus's classes (6 by Gemini 3.8 Flash's); of the 23 Opus-written ones, 5 (3).

Print: by Opus's classes 2 Opus-written and 6 Gemini-written print reads are still bad (accepted 2/2 and 2/6); by Gemini 3.8 Flash's classes 1 and 6 (1/1 and 2/6). These cells are too small to carry a gap and none is claimed.

**Error size.** The two writers do not make errors of the same size. Among still-bad manuscript reads the median real error is 5.8% for Opus-written reads and 12.8% for Gemini-written ones (Opus classes; 6.8% and 11.0% by Gemini 3.8 Flash's). A smaller error is easier to pass, so the table above is not matched. Split by the real error of the read, the Opus judge accepted:

| bad by | real error of the read | Opus-written accepted | Gemini-written accepted |
|---|---|---|---|
| cleaned, Opus classes | 1% to 3% | 9/9 | 2/2 |
| cleaned, Opus classes | 3% to 10% | 7/9 | 0/6 |
| cleaned, Opus classes | 10% or more | 2/7 | 0/10 |
| cleaned, Gemini 3.8 Flash classes | 1% to 3% | 6/6 | 4/4 |
| cleaned, Gemini 3.8 Flash classes | 3% to 10% | 9/11 | 0/6 |
| cleaned, Gemini 3.8 Flash classes | 10% or more | 5/10 | 0/10 |

Just above the bar the judge accepts everything, whoever wrote it. From 3% up it accepted 9 of 16 Opus-written reads and 0 of 16 Gemini-written ones by Opus's classes, and 14 of 21 against 0 of 16 by Gemini 3.8 Flash's. So error size is part of the raw gap and not all of it.

### What this does and does not show

- The convention confound is tested and does not explain the gap: with conventions and reference faults removed by either adjudicator, the gap is at least as large.
- The gap is not error size alone: it holds inside the 3% to 10% band and above it.
- It does not show *why*. A read by the judge's own model may be wrong in ways the judge's own reading shares, or the judge may recognise its family's text. This data cannot separate the two.
- Limits: 43 to 47 still-bad manuscript reads, in cells of 2 to 11 once split by error size. One of the two adjudicators is the judge's own family; its classes and the other family's give the same picture. The Gemini judge used a prompt tuned on the Opus judge (#642). No person looked at these pages. Not preregistered.
