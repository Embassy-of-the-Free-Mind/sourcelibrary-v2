---
stage: ocr
measure: [judged]
languages: [es, fr, la]
scripts: [Latn]
canons: []
n_books: 30
n_pages: 30
verdict: "Fails the preregistered gate, on the comparison with agy only. gemini-3.1-flash-lite (paid API, thinking 0), correcting the same stored GPU drafts with the same prompt and image, gave 27/30 clean pages, 0 wrong text, 0 invented (bar: 24/30 and 0). agy Flash-low on the same pages gave 30/30. Flash-Lite lost 3 pages to agy and gained none (bar: at most 2), and its fidelity was 0.33 lower, 95% CI -0.70 to -0.03 (bar: -0.25). All 3 losses are misleads, not wrong text: one guard-refused write, show-through described as a diagram, a dropped decorated initial. The raw GPU draft alone gave 20/30, with 4 wrong-text pages (Latin PERO 1/7). Wrong-page controls rejected 6/6; plants caught 2/2; repeat flips 1/5. $0.063 for 30 pages; $2.09 per 1,000 pages at list price, $1.04 on Batch."
status: undecided
decision: "Gate FAIL: no lane switched on, no routing change. The European GPU-draft lanes stay off on this evidence. Next step recommended on v3 #1915: a preregistered stage 2 on about 60 UNSELECTED stored drafts (pilot pages drawn whatever agy did with them), which removes this sample's selection and decides whether the gap to agy is real. Restarting a lane is a DECISION there (default: not before stage 2)."
feeds: route
supersedes: []
superseded_by: null
issue: [1915]
router_evidence: "none — the European GPU-draft lanes (ocr-filler euro-draft + cli-ocr-lane armc, the JCB campaign) are outside router_cells; the router table is not edited (brief)"
defect_rates: scripts/eval/route-judge-6740/results/eurolite-1915/defect-rates.json
---
## 2026-12-07 · Can Gemini 3.1 Flash-Lite correct our GPU drafts as well as agy did? (#1915)

Part of v3 #1915.

PRIOR ART: `2026-11-07-euro-route-gate-6871.md` and `2026-11-07-euro-gpu-agy-cells-6871.md` (Spanish and French
1800-1929: GPU draft > agy Flash-low, gated), `2026-11-04-jcb-pre1600-first-read-cell-8049.md` (JCB pre-1600 Latin on
PERO and French on LightOnOCR, gated). Their pages, drafts, agy outputs and verdicts are reused here. The corrector is the
only new thing. Harness: `scripts/eval/route-judge-6740/eurolite-1915/run.mjs`. Judge: `judge.mjs judge`, unchanged.
Recipe check: `paired-arm.mjs check`, which passed before judging.

**Preregistration:** `scripts/eval/route-judge-6740/results/eurolite-1915/PREREG.md`, commit 97369f470. It names the
30 pages, the arms, the judge and the gate, and was pushed before the first model call.

### Design
- **Pages.** 30, one page per book, drawn (seeded) from the pages that passed: Spanish 1800-1929 (8), French 1800-1929
  (8), JCB pre-1600 Latin (7), JCB pre-1600 French (7). Every page's prompt hashes to the prompt agy was sent (30/30),
  and every image hashes to the bytes agy read (30/30). The Flash-Lite arm got agy's input byte for byte, apart from
  agy's `@./file` image reference: the image went as an inline part instead.
- **Selection: every drawn page is one agy got right.** The JCB agy outputs survive only where the cell test wrote
  them, which it did only for judge-accepted reads; the 16 gate pages drawn all carried an accepting verdict. On these
  pages agy can only tie or lose to a fresh judgement, and Flash-Lite cannot beat it. So the paired test is strict. The
  same selection cuts the other way on the absolute bar: pages agy read cleanly are probably easier than the cells'
  pages at large, so Flash-Lite's 27/30 is likely better than it would score on unselected pages. **Neither arm's rate
  here is a population rate**, and Flash-Lite has no measurement on unselected pages yet.
- **Arms.** `gpu-draft`, the stored draft as is. `gpu>agy-flash-low`, the stored agy correction as written.
  `gpu>flash-lite-api`: the same draft, prompt and image sent to `gemini-3.1-flash-lite` through
  `scripts/lib/gemini-script-client.mjs` (`thinkingBudget: 0`, temperature 0), one page a call, one re-read on a
  malformed reply (none was needed).
- **What Flash-Lite would write.** Its replies go through the text guards of `cli-ocr.mjs apply --diff-guard=gpu-draft
  --print-only`, mirrored in `run.mjs guardWrite`. The mirror checks out: run on agy's raw replies for the 16 gate
  pages, it reproduces agy's written text exactly, 16/16. Flash-Lite: 29/30 written. One page was refused because "a
  diff-guard flag is not a like-for-like substitution".
- **Judge.** Blind Opus (`claude -p`), one output a call, image attached, 102 calls. 3 arms × 30 pages (89 items:
  Flash-Lite had 29), 2 wrong-page controls an arm, 5 Flash-Lite repeats, and 2 plants in Flash-Lite outputs (one
  French, one Latin).

### Results

| arm | clean / 30 | written | wrong-text pages | invented | mean fidelity | misleads / 1k words | wrong-page controls |
|---|---:|---:|---:|---:|---:|---:|---|
| GPU draft alone | 20 | 30 | 4 | 2 | 4.07 | 4.21 | 2/2 rejected |
| GPU > agy Flash-low (stored) | **30** | 30 | 0 | 0 | 4.67 | 0.59 | 2/2 rejected |
| GPU > Flash-Lite API | **27** | 29 | 0 | 0 | 4.45 | 1.04 | 2/2 rejected |

By stratum (clean / drawn):

| stratum | draft | agy | Flash-Lite | Flash-Lite lost to agy |
|---|---:|---:|---:|---|
| Spanish 1800-1929 (LightOnOCR) | 6/8 | 8/8 | 7/8 | 1: the guard refused its write (the page stays unread) |
| French 1800-1929 (LightOnOCR) | 8/8 | 8/8 | 7/8 | 1: faint show-through described as a "large diagram" on a nearly blank page (I4, misleads) |
| JCB Latin pre-1600 (PERO) | 1/7 | 7/7 | 6/7 | 1: the decorated initial "O" opening a poem left out (O5, misleads) |
| JCB French pre-1600 (LightOnOCR) | 5/7 | 7/7 | 7/7 | 0 |

**Paired with agy, on all 30 pages:** 3 lost and 0 gained. Accept difference −10 points (95% bootstrap CI −23.3 to 0).
Fidelity difference −0.33 (95% CI −0.70 to −0.03). `withinMargin`: P(within 5 points) 0.18, stop-fail. Counting only
the 29 written pages, `paired-arm.mjs` gives −6.9 points (CI −16.1 to +2.3), P(within 5) 0.34, "extend to 60".

Where Flash-Lite scored a 4 and agy a 5, the slips were single words: *De el granizo* for *Del granizo*, *Tezcucu* for
*Tezcuco*, *allaist* for *allast*, *dessu* for *dessus*, *venenos* for *veneno;*. Accents and old spellings were
modernised (*toujours* for *tousiours*). A handwritten binding strip was tagged as the running head. The judge
accepted all of these pages, and none of these slips is wrong text.

**Controls.** Wrong-page controls: 6/6 rejected with fidelity ≤ 2. Plants: 2/2 caught, both rejected (a dropped line in
each). Noise floor: on the 5 Flash-Lite repeats, accept flipped once (mean fidelity difference 0.2). So a one-page
difference is within the judge's own noise. A three-page, one-direction difference with a fidelity interval that
excludes 0 is not.

### Gate (as preregistered)

| | bar | result | |
|---|---|---|---|
| 1. clean | ≥ 24/30 | 27/30 | pass |
| 2. invented | 0 | 0 | pass |
| 3. not worse than agy | lost − gained ≤ 2, and fidelity diff ≥ −0.25 | 3, and −0.33 | **fail** |
| 4. controls | all rejected | 6/6 | pass |
| **gate** | | | **FAIL** |

For reference, the earlier gates' own rule (≥ 10 judged, wrong text ≤ 4%, P(acc ≥ 0.8) ≥ 0.9 under Beta(1+k, 1+n−k)
over written pages) gives 27/29 written, 0 wrong text, P = 0.956: a pass. Counting the unwritten page as rejected,
as PREREG gate 1 does, gives 27/30, P = 0.893: a fail, just under 0.9. And the pages are selected (above), so this does not
show that Flash-Lite meets the bar agy met on unselected pages. **On these pages Flash-Lite is measurably below agy.**

**The FAIL turns on one page.** Page `6aa35d38…` (Spanish) was not written: the mirrored guard refused it (a diff-guard
flag that is not a like-for-like substitution). Scored as unwritten, it counts as lost with fidelity 1. Had it been
written and judged at fidelity 4 or 5, lost would be 2 and the fidelity difference about −0.23: both inside the bars.
The mirror reproduces agy's written text on all 16 gate pages (`run.mjs mirror`). It could not be checked on the 14
JCB pages, where agy's raw replies were not kept. Refusing a page is also what the lane would do, so the page stays in.
But the result is one guard decision from the other side.

### Cost (measured)
30 pages, 30 calls, 0 re-reads. On average 5,139 input tokens and 535 output tokens a page. No thinking tokens
(`thinkingBudget: 0`). The test cost **$0.063** at list price ($0.25 per M input tokens, $1.50 per M output). That is
**$2.09 per 1,000 pages tried and $2.16 per 1,000 pages written, standard; $1.04 / $1.08 on Batch.** Google returned
one 503 ("high demand"), which was retried. agy reported about 33K input tokens a page for the same prompt, because of
its agent overhead; the API sends about 5K.

### What it means for the lanes
- **The draft alone is not servable,** as before: 20/30 clean and 4 wrong-text pages, and PERO Latin 1/7. Every lane
  needs a corrector.
- **Flash-Lite writes no wrong text in 29 written pages, but on these pages it is not agy's equal:** paired fidelity −0.33
  (CI −0.70 to −0.03). It makes about
  1.8× agy's misleading slips per 1,000 words (1.04 against 0.59). Its slips are in word endings, accents and furniture,
  and it once described show-through as content.
- **Per cell.** No stratum loses 2 pages, and no stratum has wrong text from Flash-Lite. JCB French tied agy at 7/7.
  Spanish, French 1800-1929 and JCB Latin each lost one page. The preregistered pooled gate failed, so no cell is recommended
  on. What would decide it is a stage 2 on unselected pages: the pilot runs kept 500 GPU drafts (Spanish 290,
  French 210), 213 of which agy left unwritten. Drawn whatever agy did with them, they give Flash-Lite a population rate
  to set against the gate bar, at about $0.15 API.
- **Out of scope:** that stage 2 (it needs its own preregistration); Flash-Lite with thinking on or a higher media
  resolution; other prompts.
- **Writes:** none to pages. `callGemini` logged 30 `gemini_usage` rows (endpoint
  `scripts/eval/route-judge-6740/eurolite-1915/run.mjs`), as every metered call does.

### Files
`scripts/eval/route-judge-6740/results/eurolite-1915/`: `PREREG.md`; `sample.json` (pages, drafts, agy text, exact
prompts, stored verdicts); `reads/` (every Flash-Lite call: raw reply, tokens, thinking config, finish, $);
`written-lite.json` (what the guards would write, or why not); `packet.json`, `key.json`, `verdicts-opus.jsonl` (102
blind verdicts); `gate-score.json` (this gate); `paired-score.json` (paired-arm.mjs); `defect-rates.json`.
