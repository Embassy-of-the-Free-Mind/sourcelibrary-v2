---
stage: ocr
measure: [agreement, judged]
languages: []
scripts: []
canons: []
n_books: 30
n_pages: 300
verdict: "PASS. Opus through agy (claude-opus-5-5-high) agrees with claude -p Opus on 26 of 30 book verdicts (86.7%, kappa 0.74); fix rate 26.7% vs 30.0% (−3.3 pts, 95% −13.3 to +6.7); controls carry_over 10/10, wrong_leaf 10/10, page_defect 9/10."
status: adopted
decision: "The paired-fifths check may read on agy's Claude Opus pool with --judge=agy-opus. Calibration rows stay out of library rates (frame.stratum agy-calibration-553, reader_warning false)."
feeds: judge
landed: scripts/eval/paired-fifths-check.mjs
superseded_by: null
issue: [553]
router_evidence: "none — the judge is calibrated, no route is compared"
defect_rates: "none — book verdicts compared between two readers, not corpus defect rates"
---
PRIOR ART: `2026-11-19-agy-opus-judge-prereg-553.md` (the preregistration this scores, same PR), and
`2026-11-09-callshape-prereg-8478.md` / `-results-8478.md` (the P5 call shape and the controls, first run on `claude -p`).

## 2026-11-19 · Opus through agy judges the paired-fifths check as `claude -p` Opus does: PASS (#553)

**Question.** Can the paired-fifths book check (`scripts/eval/methods/paired-fifths-check.md`, v2, P5 call shape) read
on agy's Claude Opus pool instead of `claude -p`, without changing what a verdict means?

**Design** (preregistered, committed before any agy call). 30 books from the uniform stratum of the spare lane, each
already judged by `claude -p` Opus; the same ten pages (five facing pairs) and the same images, judged again by
`paired-fifths-check.mjs --judge=agy-opus` under run id `agy-cal-553-uniform`. Model: `claude-opus-5-5-high` (the
newest Opus in agy's model list on 2026-11-19). Three Ultra accounts, two calls at a time per account. Controls: 10
planted carry-overs, 10 wrong leaves, 10 planted English errors (`page_defect`), built as on #8478. Verdict per book
by `summariseRow` (`scripts/audit/spare-paired-fifths.mjs`), as the spare lane reads it.

**Results.** All 30 books complete in both readers, all on identical pages. 150 study calls + 30 control calls, none failed.

| | `claude -p` | agy |
|---|---|---|
| show / caveat / fix | 3 / 18 / 9 | 2 / 20 / 8 |
| fix rate | 30.0% | 26.7% |
| serious pages (of 300) | 182 | 188 |
| OCR / English / break findings | 110 / 170 / 57 | 112 / 176 / 70 |

- Agreement 26/30 = **86.7%** (book bootstrap 95% 73.3–96.7%); Cohen's kappa **0.74**.
- Fix-rate difference agy − `claude -p` **−3.3 points** (paired bootstrap 95% −13.3 to +6.7; 10,000 resamples, seed 553).
- Confusion (`claude -p`→agy): caveat→caveat 17, fix→fix 7, show→show 2, fix→caveat 2, caveat→fix 1, show→caveat 1.
- Controls: carry_over **10/10**, wrong_leaf **10/10**, page_defect **9/10** (`claude -p` was 8/10 on #8478). The miss
  was a planted numeral in the English of an Arabic manuscript page (book `6953b56577f38f6761bd979d`, p. 18).

**Where verdicts diverged** (4 books):

| book | language / hand | `claude -p` → agy | serious pages | counts |
|---|---|---|---|---|
| `69b52c8c3dd6d942302811ac` | Latin / ms | fix → caveat | 10 → 10 | OCR 9 → 9, breaks 0 → 0: same pages flagged, the fix line crossed by one reader only |
| `6a08a3b78fae3d3f19b79057` | Japanese / print | fix → caveat | 10 → 10 | OCR 6 → 6, breaks 4 → 10 |
| `69f33eb5876dd827cbc60679` | Japanese / print | caveat → fix | 10 → 10 | OCR 10 → 10, breaks 9 → 10 |
| `6956956c8c9559f6c2db0f42` | English / print | show → caveat | 0 → 1 | one English finding on one page |

By hand: print 21/24 agree (fix 5 vs 5), manuscript 5/6 (fix 4 vs 3). Three of the four divergences are books where
both readers flag all ten pages and differ only on whether the worst finding crosses the fix line; none is a book one
reader passes and the other fails outright. Japanese diverges in both directions, so it is not a lean.

**Decision.** PASS on every preregistered bar (≥25 books, agreement ≥85%, carry_over and wrong_leaf ≥9/10, fix-rate
difference within ±10 points on the point estimate). `--judge=agy-opus` may carry the check.

**Cost.** About 1% of an account's weekly Claude pool and 2% of its 5-hour bucket per call; a book is five calls. The
180 calls here took `main` from 96% to 63% weekly. Roughly 90 calls an account a week before the 10% floor, so
about 50 books a week across three accounts, on top of `claude -p`.

**Known limits.** One `claude -p` reading as baseline, with no test-retest of `claude -p` against itself, so part of
the 13% disagreement is the noise of one reader read twice. Agreement's lower bound (73%) is under the bar; the bar
was set on the point estimate. 30 books; the fix verdicts come almost all from non-Latin scripts (Arabic, Persian, Hebrew, Korean, Japanese), so agreement on Latin-script print rests mostly on caveat books.

**Data.** `scripts/eval/agy-judge-calibration-553/` (`sample.json`, `books.jsonl`, `controls.json`, `result.json`,
`evidence/agy-cal-553-uniform.json`); `book_checks` rows `run_id: agy-cal-553-uniform` (30), `reader.via: agy`,
`frame.stratum: agy-calibration-553`, `reader_warning: false`.
