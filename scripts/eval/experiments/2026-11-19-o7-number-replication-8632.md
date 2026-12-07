---
stage: translation
measure: [judged]
languages: [la, de, en, fr, ru, ar, grc, it, nl, es, sa, zh]
scripts: [Latn, Cyrl, Arab, Grek, Deva, Hani]
canons: []
n_books: 350
n_pages: 1564
status: informational
feeds: [detector]
superseded_by: null
router_evidence: "none — deterministic check on stored text, no route compared"
defect_rates: "none — measures a detector against stored audit labels"
verdict: "The check for a number in the English that the source lacks does not hold up on an independent frame. On 347 paired-fifths pages with a serious O7 finding and 1,217 clean pages, it finds 33% of O7 pages [28, 38] at 20% false flags [18, 23], precision 0.05 at the 3.2-per-100 O7 rate, AUC 0.58 [0.53, 0.63], and 0.52 [0.48, 0.57] when pages are compared only within a language. The bar was 0.65 on both. Recall matches the 2026-11-12 result; false flags are about twice as high."
decision: "Do not add the check to the predictor for O7 and do not use it as a guard. The 2026-11-12 predictor lift (+0.012, interval spanning zero) and this replication agree. O7's remaining next test is a prompt rule, which is a DECISION on v3#46."
---

PRIOR ART: `scripts/eval/error-zoo/detector-suite.mjs` and `2026-11-12-free-ocr-english-checks-8632.md` (the first measurement of this check, on the frame its one fix round read); `2026-11-18-t9-paragraph-check-8632.md` (the label-freshness rule and fixed-bar shape reused here).

## 2026-11-19 · Does the O7 number check hold on pages it never saw? (v3#46, v2#8632)

Script: `scripts/eval/error-zoo/o7-number-replication.mjs`. Result: `scripts/eval/error-zoo/o7-number-replication-2026-11-19.json`. Inputs: the weekly loop's `labels.jsonl` of 2026-11-16 and the page text fetched read-only on 2026-11-18 for v3#45. No model, no Mongo, no spend, no writes.

**Fixed before scoring.** The frame, the threshold and the bars are in the script's header, committed (1cd05711e) before the first run.

- **Frame.** Paired-fifths checks, served, not stale, with the stored OCR and English still carrying the timestamps the reader saw. 3,217 of 4,149 labels qualify. None of them also has a weekly-audit label, so the frame the check was tuned on is not in this test.
- **Check.** `untracedNumbers(ocr, en).score >= 1`, the suite's threshold, unchanged.
- **Bars.** Predictor feature: AUC of at least 0.65 with a book-bootstrap lower bound above 0.50, both overall and within language. Guard: precision of at least 0.5 at 3.2 O7 pages per 100.

**Result.** 95% intervals; AUC intervals are a 1,000-draw bootstrap over books.

| comparison | O7 pages | other pages | recall | false flags | precision at 3.2/100 | AUC | AUC within language |
|---|---|---|---|---|---|---|---|
| **against clean pages (primary)** | 347 | 1,217 | 0.33 [0.28, 0.38] | 0.20 [0.18, 0.23] | 0.05 | 0.58 [0.53, 0.63] | 0.52 [0.48, 0.57] |
| against pages with another serious error | 347 | 1,653 | 0.33 | 0.16 | 0.06 | 0.60 [0.56, 0.64] | 0.55 [0.51, 0.59] |
| notes counted too, against clean | 347 | 1,217 | 0.42 | 0.35 | 0.04 | 0.57 [0.51, 0.62] | 0.52 [0.46, 0.58] |

Both bars fail. Recall falls inside the 2026-11-12 interval [0.31, 0.43]; false flags fall outside [0.08, 0.14].

**Where the signal is.**

| O7 finding made at | pages | recall | AUC | AUC within language |
|---|---|---|---|---|
| OCR | 175 | 0.27 | 0.55 | 0.49 |
| translation | 88 | 0.45 | 0.65 | 0.60 |
| both | 84 | 0.32 | 0.58 | 0.51 |

- **OCR digit misreads are invisible to this check**, as v3#46 predicted: the English carries the wrong digit faithfully.
- **The largest languages are at chance.** Latin AUC 0.52 (118 O7 pages), German 0.48 (23). Greek (0.76, 28 pages) and Sanskrit (0.73, 31) score higher on small samples.
- **The halves differ.** AUC 0.54 on half A and 0.60 on half B. Labels judged on or after 2026-11-13 give 0.62, or 0.52 within language.

**Diagnostic, added after reading the result, so it is not part of the fixed test.** The number parser reads no Devanagari or Arabic-Indic digits. All 14 clean Sanskrit pages with native digits are flagged, and 11 of 13 such Arabic pages. Teaching the parser those digits would remove false flags in those languages, but it cannot rescue the check: Latin and German have no native digits and are still at chance.

**Caveats.**
- The labels come from one Opus reader. Some clean pages will carry errors the reader missed.
- Paired fifths draws ten pages a book with equal books per language and form cell, so it over-weights small cells. These rates are not library rates.
- The predictor lift could not be rerun here, because `feats.json` is not on this box. The lift quoted above is the 2026-11-12 measurement.
