---
stage: ocr
measure: [judged, accuracy]
languages: [ar]
scripts: [Arab]
canons: []
n_books: 162
n_pages: 2848
verdict: "ACDC (line labels from editions of commonly copied texts, OpenITI) on our Arabic manuscripts FAILS its preregistered bars. Editions cover a lot: 166 of 183 searched books have matching text. ACDC's own line rule is not selective here, though: it keeps 27.8% of lines against a WRONG book's text (bar 2%). The anchored rule of Amendment 1 is selective (0.54% on wrong text) and yields 9,055 lines from 122 books (65 with 20+ lines, 10+ libraries, 10th-20th c.), but only 97/120 labels are the line's exact words (0.81, Wilson 0.73-0.87; bar 0.90 / 0.80). Primary rule 0.52. Judge valid: 30/30 controls caught, 20/20 by-eye agreement. Most errors are the right line with a scribal variant (11/120) or a boundary two words off (7/120); only 4/120 are other text."
status: rejected
decision: "Not adopted as a typed key for arabic manuscripts. No router row, no evidence row, no training issue (the pass branch of the prereg). Labels kept in scripts/eval/acdc-arabic-1771/results/labels.jsonl.gz for any later noisy-label use, which would need its own preregistration. v3 #1771."
feeds: none
supersedes: []
superseded_by: null
issue: [1771]
router_evidence: "none — the method failed its precision bar, so no typed-key evidence row is proposed; the CER figures below are descriptive and change no cell"
defect_rates: "none — this run measures label precision, not page defects; CER of stored reads against the labels is in scripts/eval/acdc-arabic-1771/results/cer-secondary.json"
---
## 2026-12-04 · Can editions label our Arabic manuscript lines? ACDC pilot, result (#1771)
<!-- PRIOR ART: 2026-12-03-acdc-arabic-labels-prereg-1771.md (the preregistration and Amendment 1 this run follows);
scripts/eval/kraken-ft-5730/align_lines.py (line labels from the same edition's keyed page). -->

**For Derek, in plain words.** Editions can find the line, but they can't give its exact words reliably enough. Of
our 183 Arabic manuscript books with reads, 166 contain text that also exists in an OpenITI edition, so coverage is
not the problem. On 2,848 pages from 162 of those books, the best rule labels **9,055 lines from 122 books** (65 books
with 20+ lines, from 10+ libraries, 10th to 20th century). Read against the page images, though, **81 labels in 100**
are the line's exact words, and the bar was 90. About 96 in 100 sit on the right line. The rest of the misses are
the scribe's own wording, which differs from the printed edition by a word (about 9 in 100), or a label running two
words into the next line (about 6 in 100). ACDC's published rule is worse here: it keeps 28% of lines even against
the wrong book. **Recommendation: do not use these as a typed key or as ground truth for scoring routes.** They could
serve as *noisy* training data, which is what ACDC itself does, but that is a different question with its own bar
and needs its own preregistration. Training is out of scope here.

### What ran (prereg 2026-12-03, Amendment 1)
- **Census (step 2).** 25,896 pages of 183 books (≥120 letters of stored read) were searched blind against all 9,539
  OpenITI PV 2025.1.9 texts by exact 7-grams of folded letters. **13,134 pages in 166 books** match (`cov ≥ 0.10`).
  The decoy maximum was 0.0248 (2,878 reversed decoys), so the bar stayed at 0.10. Per book, library and century:
  `scripts/eval/acdc-arabic-1771/results/census-summary.json`.
- **Pages.** 2,858 matched pages drawn (≤30 a book, seed `acdc-1771`). Kraken 7.1.1 read them: default `blla`
  segmentation plus the OpenITI CC0 print model, `--base-dir R`. 2,848 pages gave lines, 67,870 lines with ≥5 letters.
- **Alignment** (`align.py`): each line is matched within its page's census window (edlib infix). Every line is also
  aligned against an equal-sized window from another book (the wrong-window control).

### Bars
| | primary (ACDC §4.2) | secondary (Amendment 1: + in order + anchored + ≥15 letters) | bar |
|---|---|---|---|
| labelled lines | 28,973 | **9,055** | ≥1,000 |
| projected over 13,134 matched pages | 133,614 | 41,759 | ≥5,000 |
| lines per aligned page, median (IQR) | 9 (4–14) | 1 (0–5) | — |
| wrong-window keep rate | **27.8%** (18,887 / 67,870) ✗ | **0.54%** (368 / 67,870) ✓ | ≤2% |
| judged precision | **0.52** (size-weighted: 0.808 × 9,055 + 0.383 × 19,918) ✗ | **0.808** (97/120, Wilson 0.729–0.869) ✗ | ≥0.90, lower ≥0.80 |
| books with ≥20 lines | 128 | 65 | ≥10 |
| libraries / centuries (books ≥20 lines) | 10+ / 13 | 10+ / 11 | ≥3 / ≥3 |

Yield and variety pass on both rules. **Precision fails on both**, and the primary rule also fails selectivity. Under
the prereg's decision rule, the method fails. The reason is that the alignment is too loose for an exact-words label,
and the editions differ from the manuscripts by a word often enough to matter on their own (below).

### Precision sample
210 items, blind, 15 per Opus subagent (`model: opus`): 120 secondary, 60 primary-only (at most 8 per book, 74
books), and 30 planted controls (a kept line shown with another kept line's label from the same book). The judge
called **30/30 controls WRONG** (bar ≥24), so its figures count. I opened the 20 seeded items myself, and **20/20 agree**
with the judge. One, item 173 (لابيه vs the edition's لابيبه), is a borderline one-letter case. Primary-only stratum:
23 RIGHT, 34 WRONG, 3 UNSURE (0.383, Wilson 0.27–0.51).

**Where the 23 secondary non-RIGHT labels go wrong.** I sorted them by the judge's notes. This sorting was not
preregistered.
- Right line, one word differs inside the line (scribal variant against the edition, or word order): 11
  (items 4, 7, 11, 23, 35, 54, 92, 141, 183, 187, 200).
- Right line, boundary two or more words off at one end: 7 (75, 78, 124, 153, 193, 198, 206).
- Other text, or the neighbouring line: 4 (36, 45, 51, 106). Unsure: 1 (160).
So the secondary rule puts the label on the right line about **115/120 (0.96)** of the time. Raising the match
threshold does not rescue exact-word precision (post hoc: match > 0.7 gives 77/87 = 0.885; > 0.8 gives 38/42 = 0.905
but keeps under half the lines). The variants are what keeps it low, and no alignment threshold removes them.

### Step 5: stored reads scored against the labels (descriptive; key precision 0.81)
For each page with ≥3 labels, each label is aligned infix into the page's stored read, and the letter-level CER is
pooled. **Edition floor:** about 19% of secondary labels are not the line's exact words (9% are scribal variants), so
part of every figure below is charged to the read for a variant it read correctly. Labels exist only where Kraken's
read was close to the edition, so these pages are easier than the average page. Models also sit on different books.
So this is not a model comparison.

| key | pages | books | pooled CER | median page CER |
|---|---|---|---|---|
| secondary labels | 1,060 | 96 | 0.116 | 0.087 |
| primary + in order | 2,178 | 147 | 0.152 | 0.157 |

By model on the secondary key (pages): gemini-3-flash-preview 0.089 (616), gemini-3.1-flash-lite-preview 0.188 (234),
gemini-3.1-flash-lite 0.106 (155), gemini-3.8-flash-low 0.056 (31), claude-opus-5-5 0.060 (13); the rest are under
10 pages (`results/cer-secondary.json`, by book too). For comparison, the judged figures of #1409
(arabic-flash3/manuscript: Flash 3 accepted 6/30 on flagged pages, Opus correction 23/30) and #7341 (Jābir
manuscripts: Flash-Lite 15/26 misleading, Opus 22/26 usable) were on flagged or hard pages. The labelled pages here are
the easy end, so a low CER here does not contradict them.

### Deviations from the prereg
- **Kraken ran on the GPU, not the CPU, for 2,833 of 2,858 pages.** Kraken's `--device` defaults to `auto`, and
  `kraken_pages.sh` did not pass `-d cpu` until the end of the run. This was not noticed until vLLM grew on the shared
  card and 84 pages failed with CUDA OOM. Most of those succeeded on a retry. The 25 still without a read were re-read with
  `-d cpu` (the script now forces it). Same model and weights, so the labels are unaffected apart from device numerics. But the shared card was
  used outside its queue, against the job's brief, at up to ~4 GB.
- Passim seriatim was re-implemented in numpy/edlib (it needs Spark), as stated in the prereg.

### Files
`scripts/eval/acdc-arabic-1771/`: `census.py`, `select_pages.py`, `kraken_pages.sh`, `align.py`, `arfold.py`,
`judge_sample.py`, `summarize.py`, `cer_reads.py`. Results: `labels.jsonl.gz` (28,973 primary-kept lines: page id,
line id, box, baseline, OpenITI URI and raw offsets, match, max gap, flags; **no edition text**, OpenITI is
CC BY-NC-SA, rebuild from the offsets), `yield.json`, `judge-verdicts.json` (key and verdicts; the judges' notes, which quote edition and manuscript words, are left out and kept in the job scratch),
`judge-eye-items.json`, `cer-*.json`, `census-summary.json`. Kraken ALTO, crops and the edition label text stay in the
job scratch (`/root/jobs/acdc-arabic-1771`, archived to R2).
