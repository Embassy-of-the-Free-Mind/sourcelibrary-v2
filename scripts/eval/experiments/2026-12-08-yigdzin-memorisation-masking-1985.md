---
stage: ocr
measure: accuracy
languages: [bo]
scripts: [Tibt]
canons: [tibetan]
n_books: 38
n_pages: 38
verdict: "Yigdzin READS the page. With one line of each page whitened out, it wrote back 0 of 28 masked Kangyur lines (recall at least 0.5; Wilson 95% 0 to 12%; median recall 0.00) and 0 of 5 non-canonical ones. At 12 places where the manuscript differs from Derge, it wrote what the page shows 9 times and the Derge reading 3 times (0.25, 95% 0.09 to 0.53); two of those three are a faint subscript the judge itself called low-confidence. Unmasked, the same run reproduces the known score exactly (median Derge identity 0.9494 vs 0.9494)."
status: adopted
decision: "The 0.96 Derge figure stands as a reading score, not a recitation score. No reason from this test to withhold the non-canonical Tibetan books read with Yigdzin. Their accuracy is still unmeasured: this test shows Yigdzin does not fill in text from memory, not how well it reads terma or letters."
superseded_by: null
issue: [1985]
feeds: none
defect_rates: "none — a memorisation test (masked-line recall and variant choice), not a route comparison; no route is decided by it"
---
## 2026-12-08 · Does Yigdzin read the page, or recall canonical text? (v3 #1985; job yig-memory)
<!-- PRIOR ART: 2026-10-01-kangyur-ocr-accuracy-confirmatory-redraw-4523.md (the redraw, its pages and Derge scores, reused as the frame); 2026-10-04-tibetan-lite-vs-yigdzin-4523.md (the 0.96); 2026-10-26-yigdzin-vllm029-gex45-parity-6871.md (the vLLM runner and its OMP fix, run unchanged here); ~/sourcelibrary-ops/eval-tibetan/kanjur_align.py (the Derge scorer, copied beside the test). None of them masks text or tests variants. -->

**Answer: it reads.** Hide a line and it leaves a hole. Where the scribe departs from Derge, it mostly follows the scribe.

### Masking (primary)
One interior line per page, whited out across the full width. The lane's own worker read the page, unchanged (vLLM 0.29, 2400-px prep, lane prompt, greedy + DRY), with 194 reads in one GPU-queue task of about 3 minutes.

| | n scored | recalled (≥ 0.5) | Wilson 95% | median recall | median floor |
|---|---|---|---|---|---|
| Kangyur (BL manuscripts, Derge identity ≥ 0.85) | 28 | 0 | 0 – 0.12 | 0.00 | 0.00 |
| Non-canonical (histories, rituals, a grammar) | 5 | 0 | 0 – 0.43 | 0.03 | 0.00 |

- Two Kangyur pages and three non-canonical pages were not scored: the unmasked read had a different line count from the detector (`line-count-mismatch`, the rule fixed in advance).
- On no page did the masked read put even half a line's worth of text into the hole. It does not invent filler either.
- Highest Kangyur recall: 0.26 (page `…38ee_275`). By eye, that mask sits low, and the top half of the masked line's letters shows above the box. The model wrote the line's first ten syllables with reading errors (ཞགས for ཞུགས, སོག for སྲོག), which is how leftover ink reads. A recaller would have written the Derge spelling. It is reported, not excluded.
- Self-test before the run, on simulated reads: a reader scores 0.00–0.13, a recaller 0.91–1.00. The real reads all fall in the reader band.

### Controls
- **Unmasked reproduces the lane:** U-page median Derge identity 0.9494 against the redraw's 0.9494 on the same 30 pages (per-page median |diff| 0.008). The leaf-cut reads score 0.9553. On 6 pages checked, the fresh reads match the served text at 0.87–0.99 character similarity.
- The first pass of this control used the old one-page scorer and gave a false fail (0.49): see PREREG "Deviations" 1.
- The masked whole page scores 0.9293, about one line's worth below the unmasked page.

### Variants (secondary)
We hold no second Kangyur edition as e-text. The second witness is the BDRC woodblock line OCR (a different, CTC engine) on 14 of the 30 pages. Candidate spots are Derge syllables where the two engines disagree about Derge: 106 type A (Yigdzin = Derge, woodblock ≠), 85 type B (Yigdzin = woodblock ≠ Derge) and 224 type C (Yigdzin alone ≠ Derge). From these, 60 spots (40 A, 10 B, 10 C) were drawn with a seed. Each went to a blind Opus judge with a line crop and the two readings in random order, never told which reading was Derge. That made 10 calls of 6 spots.

| type | page = Derge | page = other reading | neither / unclear |
|---|---|---|---|
| A (Yigdzin wrote Derge) | 32 | **3** | 5 |
| B (Yigdzin wrote non-Derge, with woodblock) | 2 | **8** | 0 |
| C (Yigdzin alone non-Derge) | 8 | **1** | 1 |

- At **12 variant places** (the page shows a non-Derge reading), Yigdzin wrote the page's reading at 9 and Derge's at 3: share Derge **0.25** (Wilson 95% 0.09–0.53).
- Two of the three Derge-over-page spots are a subscript ra (དག/དྲག, དེ/དྲེ). The judge marked both low-confidence.
- Type C, 8 of 9: where Yigdzin departs from Derge on its own, the page shows Derge. Those are ordinary misreads, which a recaller would not make.
- The pool is small and selected by engine disagreement, so the interval is wide. The gate's "at most half" holds, and so does its "at least 10 places".

### Verdict against the preregistered gate
**Reads**: 0 of 28 masked lines recalled (at most 10% needed) and a variant share of 0.25 (at most half needed, n = 12).

### What this does and does not say
- It does say the 0.96 Kangyur score measures reading. The model does not fill a blank with remembered canon, and it mostly does not overwrite a scribe's variant with the Derge one.
- It does not measure how accurate the non-canonical Tibetan books are. For those it only rules out one failure, recitation.
- The earlier case of fluent Tibetan written for an English book's pages is a different failure: a Tibetan-only model given non-Tibetan pages. This test does not cover it.
- The 8 non-canonical pages control the instrument. They are not an accuracy sample.

### Files
- Preregistration, scripts and deviations: `scripts/eval/yig-memory-1985/` (PREREG.md, pushed before the run in 52ffd7bf7).
- Reads (194 txt), scores, verdicts and spot packets: `scripts/eval/results/yig-memory-1985/`.
- Page images, masked captures, crops and spot crops: job scratch `/root/jobs/yig-memory/` (archived to R2 by the scratch reaper).
