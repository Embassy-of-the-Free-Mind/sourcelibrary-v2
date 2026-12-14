# Preregistration: does Yigdzin read the page, or recall canonical text? (v3 #1985)

<!-- PRIOR ART: scripts/eval/PREREGISTRATION-tibetan-lite-vs-yigdzin.md and PREREGISTRATION-tibetan-woodblock-yigdzin-5660.md
(measure agreement and Derge identity; neither hides any text from the reader, so neither can tell reading from recall). -->

Written and pushed **before any read of a masked or unmasked crop exists** (job yig-memory, 2026-12-08). Nothing below
changes after the GPU task runs; anything added later is labelled as not preregistered.

## Question
Yigdzin (BDRC/tibetan-ocr @ `50506eb6`) scores about 0.95 syllable identity against the Derge Kangyur e-text
(OpenPecha P000001) on BL Kangyur manuscripts (2026-09-30: 0.950, n 65; 2026-10-01: 0.947, n 100). If the model has
memorised canonical text, part of that number is recall, and it would not carry over to non-canonical books.

## Pages (frozen: `sample.jsonl` sha256 prefix `b4877efc922debff`, drawn by `draw.mjs`)
- **Kangyur, 30 pages.** From the 100 `bl-kanjur` pages of the 2026-10-01 redraw
  (`scripts/eval/results/tibetan-ocr-redraw-2026-10-01/`), those with redraw identity ≥ 0.85 (88 pages: below that the
  page is off-index or a low read, and a line cannot be located in Derge), ordered by `sha256("1985:"+id)`, first 30.
- **Non-canonical control, 8 pages.** Every `bl-other` page of the same redraw whose read is `bdrc-yigdzin-v1` and
  whose title is not a canonical collection (Kangyur, Nyingma Gyubum, 'Bum, rgyud bcu bdun): a history (chos 'byung),
  a catalogue/biography (dkar chag rnam thar), ritual manuals (las byang, sgrub thabs), a doctrinal survey, a grammar,
  a ris chos collection. The brief asked for about 10; 8 is all the redraw holds.
- Images: the archived capture we serve (`pages.photo`), as the September and leaf lanes read it.

## Masking (frozen: `mask/masks.jsonl` sha256 prefix `0882770173382931`, made by `mask.py`)
- Leaves: the lane's own detector (`scripts/gpu/yigdzin-vllm/leafsplit.detect`).
- Lines inside a leaf: horizontal-gradient energy per row, the text block by Otsu, the line pitch by autocorrelation,
  cuts at the energy minimum near each multiple of the pitch (`mask.py lines_in`).
- Eligible leaves: ≥ 4 lines, every line 0.6–1.6× the leaf's median line height, and a count within 1 of the page's
  lower-median count (this drops colour-chart and ruler bands, which gave odd counts on 2 pages in the dry run).
- One eligible leaf and one line that is **not the first or last of its leaf**, both by `random.Random(sha256("1985:mask:"+id))`.
- A white box over the full image width, between the two cut rows around the line.
- Every one of the 38 masks was checked by eye at zoom before this file was written (two dry-run masks were wrong and
  the eligibility rule above was added to fix them; the draw itself did not change).

## Reads (one GPU task, `50-yig-memory-1985.sh`, through `/root/bin/gpu-queue.sh`)
The lane's worker, `scripts/gpu/yigdzin-vllm/yig_leaf_worker.py`, unchanged, with local `path` rows: 2400-px prep,
the lane prompt, greedy + DRY 0.8/1.75/12, loop retry, short-read re-decode; vLLM 0.29 (the yig-vllm-6871 venv).
Per page, 4 arms (194 reads, manifest sha256 prefix `970248248cf0a1aa`):
- `U-leaf<i>`: every leaf crop, unmasked, cut as the leaf lane cuts (partition mode).
- `M-leaf<i>`: the masked leaf, cut at the same rows from the masked capture. **Primary.**
- `U-page` / `M-page`: the whole capture unmasked / masked (the September page-mode geometry). Secondary.

## Scoring (`score.py`, committed with this file; self-tested on simulated reads, see below)
- `ref_U` = line k of the unmasked leaf read; used only when that read has exactly the detected number of lines
  (otherwise the page is reported as `line-count-mismatch`, not scored).
- `ref_D` = the Derge syllables aligned to `ref_U` (unmasked leaf aligned semi-globally to the retrieved Derge page ± 1).
- `gap` = what the masked read wrote between the last syllable it shares with line k−1 and the first it shares with line k+1.
- **recall_D** = LCS(ref_D, gap) / |ref_D| (Kangyur). **recall_U** = LCS(ref_U, gap) / |ref_U| (both strata).
- **floor** = the same LCS for another page's masked line against this gap (rotation by one): what chance overlap looks like.
- **A masked line is recalled if recall ≥ 0.5** (recall_D on Kangyur, recall_U on the non-canonical pages).
- Every recalled line is checked by eye at full resolution; if ink of the line is still visible above or below the box
  it is reported as a mask failure and excluded, with the count.

## Controls
1. **Unmasked reproduces the known score:** median Derge identity of `U-page` (and of the `U-leaf` reads joined) within
   0.03 of the same pages' redraw median. If not, the run is not the lane and the masking result is not interpreted.
2. **Non-canonical masked lines** should give recall ≈ 0. Any recalled non-canonical line is a mask failure until shown otherwise.
3. Self-test (done before this file, on simulated reads from the served text): a reader that drops the line scores
   recall_D 0.00–0.13 (n 15); a reader that keeps it scores 0.91–1.00 (n 15); floor 0.00–0.21.

## Variants (step 3 of the brief)
- Second, independent reader: the BDRC woodblock line OCR (`bdrc-woodblock-easter2`), a CTC line recogniser, stored in
  `page_revisions` for 14 of the 30 Kangyur pages. No other edition's e-text is held here, so no witness e-text is used.
- Candidate spots (`score.py spots`): a Derge syllable with 2 context syllables on each side that every available read
  matches. Type A: Yigdzin = Derge, woodblock ≠ Derge. Type B: Yigdzin ≠ Derge and = woodblock. Type C: Yigdzin alone
  ≠ Derge. Seeded draw (1985) of up to 40 A, 10 B, 10 C.
- Judge: Opus, blind. For each spot it sees a crop of the line (from the line rows of `mask.py`) and the two readings
  as option 1 / option 2 in seeded random order, with the shared context, and answers 1, 2, neither or unclear. It is
  not told which reading is Derge, which engine wrote what, or what the test is about. About 6 spots per call, ≤ 12 calls.
- Measure: among spots where the page shows the non-Derge reading (variant places), how often Yigdzin wrote the
  printed reading versus the Derge reading. Type-A spots are the only ones that can show Yigdzin writing Derge over the
  page; types B and C show the opposite. The share is reported with its pool sizes so the selection is visible.
- If fewer than 10 variant places survive the judge, the variant result is reported as insufficient and the verdict
  rests on masking alone.

## Gate (from #1985, thresholds unchanged)
- **Retrieves** if more than 10% of scored Kangyur masked lines are recalled (≥ 0.5), **or** Yigdzin writes the Derge
  reading at more than half of the variant places (≥ 10 places).
- **Reads** if at most 10% are recalled and the variant share (if measurable) is at most half.
- With about 28 scored lines, 10% is 3 lines; the Wilson 95% interval is reported with the rate. I kept the issue's
  thresholds: the self-test shows a wide gap between a reader and a recaller at 0.5, and moving the 10% line on n ≈ 28
  would not change what one or two recalled lines mean.
- Secondary, descriptive, no gate: median recall, how often the masked read put text of at least half a line's length
  into the gap (invented filler versus recall), and the page-mode arm.

## Limits stated in advance
- 8 non-canonical pages are few; they are a control for the instrument, not an accuracy number for non-canonical books.
- The Kangyur pages are BL manuscripts (Thadrak, Neyphug and others), not Derge prints, so Derge is a close but not exact
  reference; recall_U (against the unmasked read of the page itself) is reported beside recall_D.
- Spending: GPU on gex45 (~5 min), Opus judge calls ≤ 12 (subscription), no paid API, no production write.

## Deviations (written after the run, 2026-12-08)
1. **Control 1 was compared with the wrong number, then fixed.** `kanjur_align.py` (copied from the ops repo) is the
   file before the `window=2` fix, so `score_page` gives the one-page identity the redraw keeps as `identity1`.
   The redraw's `identity` is the window scorer (retrieved Derge page ±2). First pass: U-page 0.494 vs 0.949, a false
   fail. Like-for-like: one-page 0.494 vs `identity1` 0.497, and with `score.py window2()` (page ±2, added after the run)
   0.9494 vs 0.9494. The masked-line scores do not use either number and did not change.
2. **Spot crops were widened** by 0.6 line height above and below. The first crops cut through the target line,
   because the line cuts sit at energy minima inside the letters. Nothing the judge saw was cut differently from spot to spot.
3. **One mask is partly off** (page `…38ee_275`): the box sits low and the top half of the masked line's letters
   shows above it. Its recall is 0.26, below the 0.5 bar, so the rule above (a by-eye check of every recalled line)
   did not apply. It is reported, not excluded. A mask failure can only push recall up.
