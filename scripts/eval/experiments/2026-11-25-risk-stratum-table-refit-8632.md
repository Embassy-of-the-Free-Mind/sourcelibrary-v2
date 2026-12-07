---
stage: ocr
measure: [judged]
languages: [la, en, de, fr, it, nl, es, ru, grc, he, ar, fa, zh, ja, ko, sa, bo]
scripts: [Latn, Cyrl, Grek, Hebr, Arab, Hani, Jpan, Kore, Deva, Tibt]
canons: []
n_books: 2751
n_pages: 26918
status: adopted
feeds: detector
landed: scripts/maintenance/book-check-priority.mjs
superseded_by: null
router_evidence: "none — compares ways of choosing books to audit, not routes"
defect_rates: "none — replays stored paired-fifths audit verdicts"
verdict: "The paired-fifths risk stratum read below the uniform stratum in both weekly digests (74% vs 76% on 11-16, 62% vs 71% on 11-23). Cause: the risk table (2026-10-13, 184 one-page reads) took five values between 0.32 and 0.46, so readership set the order, and readership points the wrong way (page AUC 0.44; risk books have median 8 reads, uniform 0). Refitting the table by language x form cell on the uniform stratum, checks after 2026-11-20 held out: page AUC on uniform books 0.710 → 0.747 (+0.037 [+0.021, +0.054], 967 books); book-grouped 5-fold cross-fit 0.695 → 0.755 (1,739 books). The deployed draw score (reads x risk): top-decile page rate 0.623 → 0.686 on all held-out books (+0.063 [−0.009, +0.110], 1,542), and 0.535 → 0.649 inside the risk stratum (+0.114 [+0.003, +0.194], 575)."
decision: "Adopted: book-check-priority.mjs scores risk from CELL_RATES, fit on all 1,739 uniform checks. The old table stays as riskOfV1 for the replay. Readership weighting is kept: the stratum aims at reader-weighted harm. The digest should still show the risk stratum below uniform, because the uniform draw over-weights the worst cells and the risk draw still weights read books. Refit when uniform checks double, with the same script."
---

PRIOR ART: `2026-11-12-audit-policy-replay-8632.md` (page-level draws on the single-page random stratum; it never
scored the paired-fifths book draw); `scripts/maintenance/book-check-priority.mjs` (the table under test).

## 2026-11-25 · Why does the risk stratum read below the uniform one? (v2#8632 weekly reflection)

Script: `scripts/eval/error-zoo/risk-table-replay.mjs`. It makes one `book_checks` read and one `books` read, with no
model calls and no writes. The OCR engine for the old score comes from the 2026-11-23 loop `labels.jsonl`. Report:
`scripts/eval/error-zoo/risk-table-replay-2026-11-25.json`.

**The pattern, two weeks running.** These are page rates with a finding, from the loop digests:

| digest | paired-fifths uniform | paired-fifths risk |
|---|---|---|
| 2026-11-16 | 76% of 722 | 74% of 481 |
| 2026-11-23 | 71% of 12,932 | 62% of 7,893 |

**Frame.** 2,751 paired-fifths book checks with stratum `uniform` (1,739) or `risk` (1,012), from 2026-11-13 to
2026-11-25. Each check reads 10 pages, and a page counts if it carries a finding (`loop-week.mjs`'s `serious`).
- **Fit:** uniform checks before 2026-11-20.
- **Evaluate:** every check from 2026-11-20 on, on books not in the fit.
- **Cell rate:** shrunk toward the pooled rate by 10 books.
- **Bar, fixed before the run:** the refit wins on held-out page AUC with a book-bootstrap 95% interval above 0 (400
  draws), and the top decile of the deployed draw score is no worse.

**Results** (held-out, from 2026-11-20):

| eval set | books | page rate | old table AUC | refit AUC | difference [95%] | readership alone |
|---|---|---|---|---|---|---|
| uniform books | 967 | 62% | 0.710 | 0.747 | +0.037 [+0.021, +0.054] | 0.499 |
| all books | 1,542 | 58% | 0.681 | 0.715 | +0.033 [+0.017, +0.050] | 0.444 |
| risk books | 575 | 49% | 0.617 | 0.629 | +0.012 [−0.026, +0.058] | 0.496 |
| cross-fit, uniform, 5 book folds | 1,739 | 68% | 0.695 | 0.755 | — | — |

Results for the deployed draw score, `(1 + log1p(reads)) × risk`, on the top decile of books:

| eval set | page rate, old | page rate, refit | difference [95%] | reader-weighted harm per check, old → refit |
|---|---|---|---|---|
| all books | 0.623 | 0.686 | +0.063 [−0.009, +0.110] | 2.19 → 2.35 |
| uniform books | 0.695 | 0.741 | +0.046 [−0.003, +0.086] | 2.33 → 2.44 |
| risk books | 0.535 | 0.649 | +0.114 [+0.003, +0.194] | 1.80 → 2.11 |

**What this says.**
1. **Readership sets the old order, and it points away from errors.** The old risk takes five values, from 0.32 to
   0.46. A book with 8 reads outranks a book with no reads in almost any cell. Read books are cleaner: page AUC 0.44
   for readership alone on all held-out books. So the draw score as deployed sits at chance (AUC 0.51).
2. **The refit spreads risk from 0.30 (English print) to 0.92 (Japanese print).** The cell now outweighs a few reads,
   and the draw moves toward Hebrew, Persian, Arabic and CJK print. Read books still win ties inside a cell.
3. **The refit has no OCR-engine key**, so the per-book page lookup for the engine is gone. Whether an engine key
   would add to the cell was not tested here.
4. **The digest's two columns are still not a fair test of the risk draw.** The uniform stratum gives every language x
   form cell a floor of books, so it over-weights the worst cells. The risk stratum aims at reader-weighted harm, not
   at the raw rate. Expect risk to stay below uniform in the digest. The check that matters is this replay's top
   decile, rerun on new checks.

**Caveats.**
- Risk-stratum books were chosen by the old score, which narrows its range inside that stratum. The uniform rows are
  the clean comparison.
- One reader (Opus 5.5, paired fifths). The cell rates are that reader's.
- The table is a snapshot. Cells drift as routes and repairs land, so refit with `risk-table-replay.mjs` (`fit_all`)
  when uniform checks double.
