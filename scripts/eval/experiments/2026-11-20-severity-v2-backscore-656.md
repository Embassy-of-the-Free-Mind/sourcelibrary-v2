---
stage: ocr
measure: [agreement, judged]
languages: []
scripts: []
canons: []
n_books: 1152
n_pages: 10973
verdict: "127,700 stored paired-fifths defects re-graded on the adopted rubric (text only, gemini-3.8-flash-low). Against Opus with the page images open (n=240) it misses 10.4% of criticals [6.3, 16.7] and calls 38% of non-criticals critical [29, 48]. Corrected for that, the uniform stratum has 6.4 critical transcription errors per 1,000 words [5.2, 7.5] and 4.5 critical English errors [3.6, 5.4]; on the old scale, 7.7 and 5.7 misleads + wrong_text."
status: adopted
decision: "book_checks defects carry severity_v2 (method text-regrade-656); the repair queue selects transcription repairs on it (PR #685); the check grades on the rubric from v3 (PR #684)"
feeds: [repair, figure]
landed: "PR #685"
supersedes: []
superseded_by: null
issue: [656, 581, 627]
router_evidence: "none — stored findings re-graded; no route compared"
defect_rates: "none — the per-1,000-word rates are the stratum's, in the body, not per route"
---
PRIOR ART: `scripts/eval/error-zoo/SEVERITY-RUBRIC-PROPOSAL.md` (the rubric, adopted 2026-11-20) and the 80-row blind
re-grade in the ops repo (`quality/fix-exposure-2026-11-20/regrade80.jsonl`), which found 3/51 `misleads` and 17/29
`wrong_text` substantive; `2026-11-01-judge-calibration-7866-bar-7263.md` (the 1.45 / 1,000 words baseline on
human-typed editions).

## 2026-11-20 · Past paired-fifths checks re-stated on critical / major / minor (#656)

**Question.** The paired-fifths check (v2) graded defects `cosmetic` / `misleads` / `wrong_text`. The adopted rubric
grades consequence: critical / major / minor, plus sure / unsure. What do the stored findings come to on the new
scale, and can a text-only grader do the re-grade?

**Design.**
- **Back-score:** every stored `book_checks` defect, 127,700 in all: 84,783 `misleads` / `wrong_text` and all 42,917
  `cosmetic`. A cosmetic sample was meant to justify marking the rest minor by rule, but the image calibration below
  rules that out.
- **Grader:** graded from class, quote and the judge's `what`, text only, by `gemini-3.8-flash-low` on agy (subscription),
  40 defects per call, 3,166 calls. Script: `scripts/eval/error-zoo/severity-v2-backscore.mjs`.
- **Calibration:** 240 defects, 20 per old severity × stratum × layer cell, re-graded by `claude-opus-5-5-high` on agy
  with both page images open and blind to the text grade. Script: `severity-v2-calibration.mjs`.
- **Noise floor:** 12 judge calls repeated.
- **Gate:** stop if the text grader missed more than 15% of the image criticals.

**Calibration (n = 240).** The image reader is the reference. The noise floor agreed on critical 24/24 times and on
the exact grade 21/24.

| text grader | misses on image criticals | false criticals | critical share, weighted (text / image) |
|---|---|---|---|
| flash-low (used) | 14/135 = 10.4% [6.3, 16.7] | 40/105 = 38% [29, 48] | 67% / 54% |
| flash-medium | 15/135 = 9.9% [6.8, 17.5] | 18/105 = 17% [11, 26] | 56% / 54% |

Image-critical share by old label (both strata): `wrong_text` 39/40 (transcription) and 37/40 (English); `misleads` 24/40
and 24/40; `cosmetic` 7/40 and 4/40. On the rubric, then, an old `misleads` is critical about 60% of the time. The
80-row Sonnet re-grade put it at 3/51, but it asked only whether the English changes, a narrower test than the
rubric's, under which names, numbers and citations count as critical. A cosmetic is critical 10–20% of the time,
which is why the rule-minor shortcut was refused.

The gate passed. Low was kept for the whole pass: its misses match medium's, and medium takes ~16× the time
(32K thinking tokens per 40 defects, about 25 h for the corpus). The cost of keeping low is false criticals,
concentrated in old `misleads` and `cosmetic` defects (PPV 0.44 and 0.22 on uniform transcription). The headline
below corrects for this per cell. In the repair queue a false critical costs a second read, because a page is queued
only when two model families agree.

**Written.** 127,700 defects in `book_checks` now carry `severity_v2`, `severity_v2_sure` and
`severity_v2_by {model, method: 'text-regrade-656', prompt_version, at}`. No write was refused, and `severity` was
never overwritten.

| old → new | critical | major | minor |
|---|---|---|---|
| wrong_text | 34,455 | 1,537 | 168 |
| misleads | 36,849 | 10,414 | 1,360 |
| cosmetic | 15,495 | 11,016 | 16,406 |

**Headline, uniform stratum.** Frame: the latest v2 uniform row of each book: 1,152 books and 10,973 pages, with
3.31M transcription words and 3.66M English words. 429 pages whose text changed since the check are left out.
Bootstrap 95% intervals resample books and calibration findings together (1,000 draws).
Script: `severity-v2-headline.mjs`.

| per 1,000 words | transcription | English |
|---|---|---|
| criticals, corrected by the image calibration | **6.38** [5.18, 7.53] | **4.45** [3.57, 5.44] |
| sure criticals, corrected | 5.16 [4.10, 6.36] | 3.26 [2.50, 4.08] |
| criticals, text-only grade | 8.44 [7.90, 9.02] | 5.13 [4.88, 5.40] |
| majors, text-only grade | 1.48 [1.37, 1.60] | 1.79 [1.71, 1.87] |
| OLD misleads + wrong_text | 7.71 [7.16, 8.28] | 5.70 [5.41, 5.99] |
| OLD wrong_text | 3.36 [3.07, 3.67] | 2.51 [2.34, 2.70] |

| per page / book | value |
|---|---|
| pages with a sure critical, text-only (either pane) | 80.8% [79.4, 82.3] |
| — in the transcription | 64.4% [62.4, 66.5] |
| — in the English | 72.3% [70.4, 74.0] |
| OLD pages serious | 74.3% [72.5, 76.0] |
| books fix (rule unchanged: fidelity ≤ 2 or wrong leaf) | 39.3% [36.7, 42.1] |

**Reading it.**
- **Corrected rates.** The corrected critical rate is below the old misleads + wrong_text rate in both panes: 6.4 vs 7.7
  in the transcription and 4.5 vs 5.7 in the English. It is roughly twice the old wrong_text rate alone. For
  scale, human-typed editions under the same judge come to 1.45 [0.61, 2.67] misleads + wrong_text per 1,000 words.
- **The page share is not corrected.** "Pages with a sure critical" uses the text grade, which over-calls. The corrected
  per-page share is not computed here: a page-level correction needs the calibration per page, not per defect.
  Treat 80.8% as an upper bound.
- **The check from now on.** From v3 the check grades on the rubric with the page open (PR #684), so new rows need
  no re-grade.

**Out of scope.** No page text, hold or withheld page was touched. Re-grading the text-critical cosmetics with
flash-medium (~390 calls, ~5 h) would roughly halve the false criticals. It was not run.

Scratch (archived to R2 with the job): `$JOB_SCRATCH/backscore/` holds `grades.jsonl`, `calib/{draw,verdicts}.jsonl`,
`calib/score.txt`, `headline.json` and `apply.log`.
