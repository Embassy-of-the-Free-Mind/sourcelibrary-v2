---
stage: ocr
measure: [agreement, judged]
languages: []
scripts: []
canons: []
n_books: 30
n_pages: 300
verdict: "Preregistration only; results land in a later file of the same PR."
status: informational
decision: "None yet. The rule in §5 decides whether the paired-fifths check may read on agy's Claude Opus pool (--judge=agy-opus)."
feeds: judge
superseded_by: null
issue: [553]
router_evidence: "none — the judge is calibrated, no route is compared"
defect_rates: "none — book verdicts compared between two readers, not corpus defect rates"
---
PRIOR ART: `2026-11-09-callshape-prereg-8478.md` / `-results-8478.md` (the P5 call shape and its controls, which this
re-runs on a second reader), `scripts/eval/methods/paired-fifths-check.md` (the check), and
`2026-11-14-hydrogen-paired-run-218.md` (a re-judge of stored v2 rows' pages, with the transcription swapped, not the judge).

## 2026-11-19 · Does Opus through agy judge the paired-fifths check as `claude -p` Opus does? Preregistration (#553)

Committed before any agy call. Runner: `scripts/eval/agy-judge-calibration-553/run.mjs`; the study books are judged by
`scripts/eval/paired-fifths-check.mjs --judge=agy-opus` itself.

### 1. Question
agy's "Claude and GPT models" pool sits unused on all three Ultra accounts (2026-11-19 `/quota`: 100% weekly and 5-hour on
default, `.agy-james`, `.agy-milo`). Derek (2026-11-19) allowed quality judging there. Before a weekly round may use it,
does the agy reader give the same book verdicts as the `claude -p` reader the check was validated with?

### 2. Readers
- **Baseline:** the stored `book_checks` rows (method `paired-fifths-check` v2, `frame.stratum: uniform`, the spare-lane
  rounds 13–19 Nov), read by `claude -p --model opus` (`claude-opus-5-5`). Not re-run.
- **agy:** `claude-opus-5-5-high` (the newest Opus in `agy models` on 2026-11-19; `high` as the tier nearest `claude -p`'s
  default effort). Same prompt (`p5-8478`, `batchPrompt`, byte-identical), same two images as `./p01.jpg` and
  `./p02.jpg`, same `parseBatch` and `pairVerdicts`, one call per pair. The prompt goes on stdin; the call's workspace has
  the read-only tool gate and the `page-reader` agent (read_file only). A reply from a call that did not open both
  images is not a verdict. Accounts: every agy login on cloudlayer, at most 2 calls at once each, 4 at once in all (the
  box's agy slot cap). Each account's Claude group is read from `/quota` before every book and the account stops at 10%.

### 3. Sample (`scripts/eval/agy-judge-calibration-553/sample.json`, committed with this file)
Frame: the latest uniform v2 row of each book, read by `claude -p` Opus with 10 pages read, whose 10 pages' transcription
and English still hash to the row's `text_provenance`, and whose paired-fifths draw today reads the same 10 pages.
Seeded order: sha256(`553-<book_id>`) ascending; at most 2 books a cell; the first 30. Drawn: **30 books over 20 cells**
(6 manuscript books in 4 cells, 24 print books in 16 cells), baseline verdicts 21 caveat, 9 fix, 0 show. Not
eligible while walking the order: 46 rows read fewer than 10 pages, 5 had a page text changed, 2 drew other pages today.

Rows are written with run id `agy-cal-553-uniform`, `frame.stratum: agy-calibration-553` (so the quality-sample snapshot,
which reads `uniform`, never pools them), `reader.via: agy`, `reader.pool: <account>`, and `reader_warning: false` (kept
for measurement, no reader warning). The Monday loop (labels.mjs) reads every book_checks row: a serious OCR finding on a
served page waits there as needs-second-read until a Gemini read agrees.

### 4. Controls (`controls.json`)
The #8478 kinds, 10 each, on books of the same frame outside the sample (`control_pool`, seeded order, one control a
book), the planted pair only, through the same agy call: **carry_over** (`plantCarry`), **wrong_leaf** (page B's text
replaced by a page of another pool book, same language when there is one), **page_defect** (`plantPageDefect`: a numeral
+7, else a negation removed or added, in one page's English). Scored with #8478 `caught()`.

### 5. Measures and decision
Per book, the `summariseRow` verdict (spare-paired-fifths.mjs: an English finding counts only on a served English page;
untranslated-only reads as show), baseline vs agy. Books whose agy row read other pages (a text changed between draw and
call) are left out and counted.
- **Agreement** (show/caveat/fix), with a book-bootstrap 95% interval; **Cohen's kappa** (reported, not gating); the
  confusion table.
- **Fix-rate difference**, agy − claude -p, in points, with a paired book-bootstrap 95% interval (10,000 resamples, seed
  553).
- Serious pages, OCR / English / break findings, by reader; where verdicts diverge, by language and by hand (the cell's
  print/ms).

**PASS** when all hold: at least 25 books complete in both; agreement ≥ 85%; carry_over ≥ 9/10 and wrong_leaf ≥ 9/10;
fix-rate difference within ±10 points **on the point estimate** (with 30 books its interval is about ±15 points, so the
interval is reported, not required inside the band). page_defect is reported beside `claude -p`'s 8/10 on #8478 and does
not gate (the method already counts English findings as caveat evidence only). Under 25 complete books: NO DECISION.
Otherwise FAIL, and the pool stays off.

**Known limit.** The baseline is one `claude -p` reading; no test-retest of `claude -p` against itself exists for this
check, so part of any disagreement is the noise of one reader read twice, not a difference between the routes.
