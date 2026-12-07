---
stage: ocr
measure: judged
languages: []
scripts: []
canons: []
n_books: 1912
n_pages: 18687
verdict: "Two weeks of paired-fifths checks (uniform stratum, 11-13 to 11-27) all fit the zoo: every defect carries one of its codes. But 5 of 44 classes hold 70% of the sure-critical defects (O6 misread 39%, T7 fluent-over-garble 13%, T1 truncated 6%, O7 numerals 6%, T8 sense inverted 6%). Two-thirds are the 'reads what it expects' family. Three general diagnoses: (1) the English is mostly downstream of the transcription (95% of T7 pages and 66% of all pages with a critical English defect also carry a critical transcription defect); (2) the writing engine matters more than anything a repair can do page by page: within the same language, flash-lite transcriptions carry 2-5x the critical defects of agy 3.8 Flash-low (Latin 2.6 vs 0.5 a page, German 1.7 vs 0.5), and flash-lite wrote 22% of the pages drawn; (3) T1 truncation is a mechanical lane fault concentrated in Chinese (1,896 of 3,346), which a length check finds with no model."
status: informational
decision: "Fix by lane, not by page. Priority order: re-read flash-lite transcriptions on agy, then re-translate (the #383 blanket re-read and the router already exist; this measures what it is worth), finish the v2#5055 truncation census, and point the Opus repair waves (#930) at what a re-read cannot fix (wrong leaf, confabulated pages with 5+ critical defects). QA rounds stay paused (Derek 2026-11-28). Two rubric fixes for when they resume: give graders an explicit 'unclassed' code (E2 'the instruments lie' is being used as a catch-all: 3.7% of critical defects, almost none about an instrument), and split O6 by cause."
feeds: [route, repair]
supersedes: []
superseded_by: null
issue: [930, 383]
router_evidence: "none — engine x language rates from a uniform draw of served books; engine was not randomised, so no router cell is tested (the Latin cell test is #383)"
defect_rates: "none — a class census of paired-fifths QA rows, not a per-route judged run; per-page rates are in the file"
---
PRIOR ART: `2026-11-11-error-zoo-v2-all-labels-6420.md` (every label store, the predictor, the unclassed tail, before
paired-fifths rows carried `frame.stratum` and `severity_v2`); `scripts/eval/error-zoo/zoo-stats.py` (cross-tabs of
that gather). This file adds the uniform-stratum class census and the engine-within-language comparison.

## 2026-11-28 · Do the QA defects fit the error zoo, and what fixes them in general?

### Question

Derek, 2026-11-28, after pausing QA: are the problems found aligned with the error zoo, are there general diagnoses and
fixes, and can Jev help?

### Data

`book_checks` rows with `method_id: paired-fifths-check`, newest row per book, `frame.stratum == "uniform"`: 18,687
pages in 1,912 books, read 2026-11-13 to 11-27 by Opus against the page images. A defect counts when it is
`severity_v2: critical` with `severity_v2_sure: true` (55,016 defects). On the #656 calibration set, 119 of 159 such
grades stayed critical when re-graded with the image, 27 became major, 10 minor, 3 not an error.
Reproduce: `node --env-file=.env.production.local scripts/eval/error-zoo/pf-class-census.mjs pf.json`, then
`python3 -I scripts/eval/error-zoo/pf-class-census.py pf.json`.

### Results

**Fit to the zoo.** All 101,318 defects carry a zoo code, 44 of the 45 classes are used, and 26 classes each hold under
0.5% of the critical defects. The fit is partly by construction, because the reader must pick a code. Two signs that
the forced choice is bending: E2 ("the instruments lie", a measurement-lane class) takes 3.7% of critical defects, and
almost all of them are ordinary misreads or mistranslations ("long s read as f", "'yjada' mistranslated as 'jade'").
O6 is the bin for any wrong word, so it does not separate causes (look-alike glyphs, names, unfamiliar vocabulary).

| class | share of critical | layer |
|---|---|---|
| O6 meaning-changing misread | 39.0% | 88% transcription |
| T7 fluent over garble | 12.7% | English |
| T1 translation truncated | 6.1% | English (Chinese 1,896 of 3,346) |
| O7 numerals, dates, doses | 6.0% | 68% transcription |
| T8 sense inverted, OCR right | 5.8% | English |
| O5 silent omission | 5.7% | transcription |
| O1 confabulation | 4.8% | 87% transcription |
| E2 (used as "other") | 3.7% | both |
| T9 quiet omission | 3.5% | English |

By the taxonomy's mechanism families: the model reads what it expects 67%, page unit 1%, furniture 2%, seam 2%.

**Pages.** 69% of uniform pages carry at least one sure-critical defect, 23% carry five or more. The rubric counts a
single word a citer would copy wrong as critical, so the first number says how strict the standard is. The second
number says how many pages fail as a whole.

**English follows the transcription.** Of the 3,765 pages with a critical T7, 95% also carry a critical transcription
defect. Of the 11,711 pages with any critical English defect, 66% do. Re-translating over an unrepaired transcription
fixes at most a third of the English. The repair (`repairReason`) already sends a page to correction when any of
its wrong_text defects is on the transcription.

**Engine, within language.** Sure-critical transcription defects per page:

| language | agy 3.8 Flash-low | 3 Flash preview | 3.1 flash-lite (preview / GA) |
|---|---|---|---|
| Latin | 0.5 (n=579) | 1.4 (1,761) | 2.4 (348) / 2.6 (296) |
| German | 0.5 (653) | 0.8 (466) | 1.3 (206) / 1.7 (183) |
| French | 0.6 (99) | 0.5 (410) | 0.9 (182) / 1.9 (64) |
| Italian | – | 0.8 (439) | 1.5 (114) / 2.0 (77) |
| Arabic | – | 3.1 (595) | 4.0 (147) / 5.1 (88); Opus 0.4 (49) |
| Greek | – | 3.0 (1,186) | 5.6 (89) |

Flash-lite wrote 22% of the drawn pages. Which book got which engine was not randomised, so this is supporting
evidence for the router, not a cell test. For Latin print the paired test exists: #383 (2026-11-15,
`2026-11-15-latin-reread-lite-vs-agy-383.md`), 200 pages, blind Opus judge with the image, accepted 31% for the stored
flash-lite text against 72.5% for the agy re-read. The class census agrees with it from a different frame.

**Script.** Critical defects per page: Persian 8.0, Hebrew 6.8, Japanese 6.8, Korean 6.0, Arabic 5.4, Greek 5.1,
Sanskrit 4.9, against Latin 2.5, German 1.7, French 1.3, English 0.8.

### What Jev can and cannot do here

Jev answers yes/no questions about TEXT. It cannot see the image, so it cannot catch O6/O1/O5/O7 on the transcription,
which are about half the critical defects. It can rank OCR↔English pairs: the #5982 additions screen ran at AUC 0.80
on live pages for $0.00007 a page, and the #6062 reversal screen caught all planted flips but at a 96% false-alarm
rate. That covers the English-only third (T8, T10, T9, some T7) as a ranker for a judge, never a filter. For
whole-page text↔image mismatch (I1, O1 at 5+ defects), Clef, the image variant, verified pairs at AUC 0.996
(2026-10-04). Neither replaces the re-read, which removes defects instead of finding them.

### Limits

- One reader family (Opus) wrote both the defects and their grades. The #656 calibration is 240 defects.
- Engine and book are confounded (above). Language is controlled, period and typeface are not.
- The O6 cause split was tried with keyword buckets and is not reported: the grader's sentences ("reads X, not Y")
  defeat a keyword split.
