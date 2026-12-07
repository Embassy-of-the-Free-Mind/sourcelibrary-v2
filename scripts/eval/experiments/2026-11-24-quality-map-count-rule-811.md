---
stage: ocr
measure: [judged, agreement]
languages: []
scripts: []
canons: []
n_books: 1222
n_pages: 11228
verdict: "The older label, \"changes the sense\", took in two things the check has graded apart since 21 November 2026: errors that would put something false in a reader's quotation (critical) and errors that mislead for a sentence (major). In printed Latin the older label comes to 3.9 per 1,000 words (53 books); the new grades come to 3.3 critical or major, of which 1.4 are counted (critical and sure; 109 books). In printed German: 3.0, then 1.5 and 0.4. A blind second reading of 72 findings agreed with the new grades on 19 of 20 counted and 16 of 18 uncounted findings in Latin, German and English print, and far less often in Chinese and Tibetan. Which squares of the /quality map are high does not depend on the rule (rank agreement 0.96 to 1.00); how high they are does, by up to four times."
status: undecided
decision: "Derek: redraw the /quality map on the scan-open count once it covers the squares, or publish it now on the older, stricter count (PR #815)"
feeds: [figure, judge]
supersedes: []
superseded_by: null
issue: [811, 656, 627]
router_evidence: "none — stored findings counted under different rules; no route compared"
defect_rates: "none — the per-1,000-word rates are the sample's under each counting rule, in the body, not per route"
---
PRIOR ART: `2026-11-20-severity-v2-backscore-656.md` (the stored v2 findings restated on critical / major / minor, one
rule, before any check graded on the rubric itself) and `scripts/eval/error-zoo/pooled-defects.py` (the map: one rule,
each draw scaled to the 7866 figure). Neither compares rules on the same pages or the two versions of the check in the
same cell.

## 2026-11-24 · Is the count behind the /quality map too harsh? (#811)

**Question.** The map on /quality gives "errors that change the sense per 1,000 words". Derek: "Is this based on
severity? I worry it is too harsh." What does the same sample come to under each rule for a counted error, and does the
check's own grade hold up when a second reader opens the scan?

**Design.** `scripts/eval/error-zoo/count-rules.py` over the paired-fifths uniform sample (served pages, 20+ words;
label rows to 2026-11-24 01:35Z): 11,228 pages of 1,222 books, of which 9,088 pages (989 books) were checked before
21 November (v2: the check labelled each finding cosmetic / misleads / wrong_text) and 2,140 pages (233 books) since
(v3: the check grades critical / major / minor, sure or unsure, with the scan open). The v2 findings also carry a
text-only rubric grade (#656); they are restated as scan-open grades through the #656 calibration (240 findings graded
by Opus with the scans, `severity-v2-calibration-656.json`). Rates are per 1,000 words of the transcription; intervals
resample books. Then a blind audit: 72 v3 findings (36 counted, 36 not counted from the kinds where a miss would
matter; one a book, in turn over the frame cells; `count-rule-audit-draw.py`) re-graded by the #656 image reader
(Opus-high on agy), which saw the scan and the finding but not the check's grade.

**Result 1: the rule moves the level, not the ranking.** All 11,228 pages, transcription / English:

| a counted error is | transcription | English |
|---|---|---|
| misleads + wrong_text, the old label (v2 rows only: 8.15 / 6.94) | 6.70 | 5.70 |
| wrong_text alone | 3.03 | 2.40 |
| the old label × the share a blind re-grade found substantive (#627: 3/51, 17/29) | 1.99 | 1.60 |
| critical, text-only grade as stored | 7.76 | 5.41 |
| critical, scan-open | 6.23 | 4.68 |
| critical and sure, scan-open (the rubric's counted error) | 4.88 | 3.65 |
| critical or major | 8.72 | 6.96 |

Leaving out normalised spelling, page furniture and the catch-all class (O8, O11, E2) changes the scan-open figures by
under 0.4, because nearly all of those findings are graded minor. Over the 73 squares of the map with 8+ pages and 4+ books
(v2 rows), the rank agreement between the old label and every other rule is 0.963 to 0.996.

**Result 2: the older label is the new critical and major together.** Different random books, same frame cell,
transcription layer, [95% interval, books resampled]:

| cell | v2, old label | v3, critical or major | v3, critical and sure (counted) |
|---|---|---|---|
| Latin / print | 3.88 [2.60, 5.41] (53 books) | 3.31 [2.44, 4.26] | 1.41 [0.86, 2.06] (109 books) |
| German / print | 3.01 [1.79, 4.77] (39) | 1.54 [1.03, 2.11] | 0.36 [0.19, 0.57] (38) |
| English / print | 2.01 [1.07, 3.04] (33) | 1.87 [0.85, 3.28] | 0.94 [0.33, 1.80] (20) |
| Chinese / print | 14.20 [9.29, 19.61] (14) | 15.42 [10.59, 20.54] | 7.57 [5.01, 10.71] (31) |
| Tibetan / print | 0.37 [0.21, 0.57] (18) | 0.56 [0.38, 0.73] | 0.00 (9) |
| other / print | 4.41 [2.74, 6.54] (50) | 5.49 [2.56, 9.41] | 2.24 [0.84, 4.13] (26) |

In five of the six cells the older label and the new critical-or-major total agree within their intervals (German is
lower under v3). The check finds as much as before (Latin print: 7.27 findings per 1,000 words in v2, 8.24 in v3). What
changed is that "changes the sense" is now split in two, and only the first half is counted. Over all v3 pages: 9,621
findings, 2,351 critical, 1,973 critical and sure (21%), 2,422 major, 4,848 minor. The share counted differs by cell
(a tenth of the old label in German, a half in Chinese), so no single factor converts one scale to the other. The
#656 calibration (v2 findings re-graded with the scans, all languages pooled) put 60% of `misleads` at critical; in
clean print the check and the audit below both put it lower, so the calibrated v2 figures (Latin print 2.66 critical
and sure) stay above v3.

**Result 3: the scan-open grade holds in European print and is unsteady in Chinese and Tibetan.** Blind re-grade of
72 v3 findings (`count-rule-audit-2026-11-24.json`):

| | counted by the check (36) | not counted (36) |
|---|---|---|
| second reader: critical | 28 | 11 |
| major | 4 | 16 |
| minor | 2 | 5 |
| not an error | 2 | 4 |

In Latin, German and English print: 19 of 20 counted findings confirmed, 2 of 18 uncounted ones raised to critical. In
Chinese, Tibetan and the other languages: 9 of 16 confirmed, 9 of 18 raised. Two of the eight unconfirmed counted
findings were false "duplicate scan" claims and one counted an empty English pane on a book already in English.
Opened by eye (image opened, served text read from the database) by the session: seven counted and four uncounted
findings, all as the check described; one counted finding ("Nov. Ist" for "Nov. 1st") changes a date by the rubric's
letter and would mislead no reader, and one (a negation added to the Latin of a 1476 page) left the English right.

**Reading.** The older label is the stricter one because it does not separate a slip a reader recovers from in the
same sentence from one that falsifies a quotation; it is not finding errors that are not there. The #627 re-grade had
already found 48 of 51 `misleads` flags not substantive. The count on the rubric is close to what a second reader
counts in European print. It is not yet settled for Chinese and Tibetan, where two scan-open readers disagree on about
half the findings. The rubric is stricter than "changes what the English says" in one respect: a transcription error
counts even when the English came out right.

**Not replicated.** One audit, 72 findings, one second reader of the same model family as the first reader. The v2
and v3 cells hold different books, so part of any one cell's gap is sampling (the intervals above). v3 covers three
days of checks.

**Artifacts.** `scripts/eval/error-zoo/count-rules.py`, `count-rules-2026-11-24.json`,
`severity-v2-calibration-656.json`, `count-rule-audit-draw.py`, `count-rule-audit-2026-11-24.json`.
