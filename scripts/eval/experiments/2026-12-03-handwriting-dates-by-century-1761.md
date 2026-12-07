---
stage: ocr
measure: none
languages: [grc, la, bo, fa, he, ar, ja, zh, lzh, en, fr, syr, sa, ko, nl, pi, de, cop, ml]
scripts: [Grek, Latn, Tibt, Arab, Hebr, Jpan, Hani, Syrc, Deva, Kore, Copt, Mlym]
canons: []
n_books: null
n_pages: 1579
verdict: "1,648 of the 1,979 handwritten page-tests in 37 records (about 1,369 of 1,579 distinct pages) now carry a catalogue or dataset date; 331 are not recorded, including every facsimile, work date, model-derived year and year that contradicts its own catalogue entry. Cut by century, the Latin served text is accepted less often on older hands (2/15 pages in the 13th century, 15/18 in the 18th, from 5 and 6 books), and the Opus reader is accepted on 47 of 48 pages from the 16th-18th centuries. Few books per cell: these are leads, not century effects."
status: informational
decision: "Dates and holdings feed /quality/handwriting (#1761); no route changes."
feeds: [figure]
supersedes: []
superseded_by: null
issue: [1761]
router_evidence: "none — a re-cut of published results by date; nothing was read or judged"
defect_rates: "none — nothing was judged"
---
## 2026-12-03 · When were the handwritten pages we tested written, and does the score change by century? (#1761)
<!-- PRIOR ART: the 37 records named in the table below (their own results directories are the source of every
score); scripts/eval/test-set-264/inventory.mjs (references by router cell, no dates); the #1761 inventory comments
(pages per experiment, no dates). No earlier file dates the tested pages or cuts a score by century. -->

**What this is.** A date for every handwritten page we have scored, and the published scores cut again by
language and century. No page was read, corrected or judged for it. Built by `scripts/eval/handwriting-1761/`
(`build.py`, `book-dates.mjs`, `holdings.mjs`; one extractor and one note per record).

**How a page got its date.** These are catalogue and dataset dates, taken as stored and not checked against the
leaves.
- Library pages: the book's catalogue fields (`year_earliest`, `year`, `year_latest`, else a year or century in
  `published`), read-only. A catalogue year is **not recorded** when: the book is a facsimile (its year is the
  reproduction's: Codex Sinaiticus 1911, Nag Hammadi Codex II 1974); the year is before 1 CE (a work's date:
  Euclid's palimpsest is catalogued -300); the year came from a model (`year_source` gemini or ocr-titlepage) and
  `published` names nothing within 25 years of it; or `published` names years and the catalogue year is more than a
  century from all of them (Hesiod Grec 2771: published 950-1000, year 1983; Barocci 235: 876-900 against 1475).
  Persian, Arabic and Ottoman Turkish years under 1400 with no CE/AD in `published` are not recorded either: the
  catalogue has read Hijri years as CE (#851).
- Open-dataset pages: the dataset's own metadata for that manuscript, URL and quote kept in `dataset-dates.json`
  (CREMMA data-registry `notBefore`/`notAfter`; HTRomance README century column; BULAC records for RASAM; UCL
  Bentham Papers database per folio, 1772-1825, many of them the catalogue's estimates; Nationaal Archief inventory
  titles for VOC, volume-level; Zenodo records for the Syriac sets).
- A century is the century of the midpoint; a span wider than 100 years is "range over a century".

**Which pages.** Every page the 37 records tested as a manuscript page. The book-level image class does not always
agree: of 1,735 library page-tests, 1,200 are from books classed `handwritten`, 278 `printed`, 6 `mixed` and 251
have no class (`summary.json`). They are counted, not filtered; the holdings below use the class.

**Result: dates.** 1,979 page-tests (a page tested in two records counts twice), about 1,579 distinct pages;
1,648 tests (about 1,369 pages) dated, 331 not recorded. The largest causes: Chinese Siku/Internet Archive books
catalogued "Unknown" (#1028 40, #7263 29), Persian Panjab University and Vatican manuscripts with no date (#851, 26
of 30), Arabic years that may be Hijri, four RASAM manuscripts with no date in BULAC, 15 VOC pages whose ids were
never committed (#5648; the other 5 are 1684-1791), and the facsimile, work-date, model-year and contradiction rules
above (62 page-tests).

| record | issue | pages | dated | not recorded |
|---|---|---:|---:|---:|
| 2026-10-23-greek-ms-lora-score-5730 | #5730 | 280 | 280 | 0 |
| 2026-11-12-tibetan-half-leaf-read-60 | #60 | 176 | 176 | 0 |
| 2026-11-02-latin-strata-why-latin-struggles-7947 | #7947 | 168 | 159 | 9 |
| 2026-10-12-manuscripts-thinking-gemini-6544 | #6544 | 116 | 92 | 24 |
| 2026-11-13-fable-manuscripts-92 | #92 | 114 | 90 | 24 |
| 2026-11-03-latin-manuscript-reader-test-7947 | #7947 | 78 | 69 | 9 |
| 2026-10-04-hidden-flash-5795 | #5795 | 71 | 42 | 29 |
| 2026-11-26-typed-edition-decides-1028 | #1028 | 69 | 29 | 40 |
| 2026-10-15-gemini-4-argon-hard-hands-greek-ms-rashi-6731 | #6731 | 64 | 64 | 0 |
| 2026-11-04-zh-siku-route-matrix-7263 | #7263 | 60 | 40 | 20 |
| 2026-11-25-typed-gt-845 | #845 | 53 | 27 | 26 |
| 2026-11-22-collate-write-744 | #744 | 52 | 52 | 0 |
| 2026-09-15-does-any-current-specialist-ocr-engine-beat-flash-lite-4743 | #4743 | 45 | 45 | 0 |
| 2026-11-13-hebrew-mss-cell-8632 | #8632 | 44 | 43 | 1 |
| 2026-09-16-syriac-retest-do-the-beth-mardutho-kraken-models-read-4746 | #4746 | 40 | 40 | 0 |
| 2026-11-03-sanskrit-greek-served-quality-7991 | #7991 | 35 | 27 | 8 |
| 2026-10-12-replicate-published-llm-transcription-6547 | #6547 | 33 | 33 | 0 |
| 2026-12-01-route-arabic-flash3-manuscript-1409 | #1409 | 30 | 17 | 13 |
| 2026-11-22-collate-734 | #734 | 30 | 30 | 0 |
| 2026-10-16-gemini-4-argon-low-reread-pilot-greek-ms-rashi-6769 | #6769 | 30 | 30 | 0 |
| 2026-11-30-greek-ms-opus-1026 | #1026 | 30 | 27 | 3 |
| 2026-12-01-route-latin-flash3-manuscript-1409 | #1409 | 30 | 28 | 2 |
| 2026-12-02-route-latin-lite-manuscript-1409 | #1409 | 30 | 30 | 0 |
| 2026-11-25-persian-makhzan-851 | #851 | 30 | 4 | 26 |
| 2026-11-24-persian-cell-851 | #851 | 30 | 4 | 26 |
| 2026-11-24-persian-cell2-851 | #851 | 30 | 4 | 26 |
| 2026-11-03-zh-gemini-reocr-cell-7263 | #7263 | 30 | 21 | 9 |
| 2026-12-03-route-korean-lite-manuscript-1409 | #1409 | 29 | 24 | 5 |
| 2026-10-25-arabic-manuscript-ocr-gate-jabir-7341 | #7341 | 26 | 20 | 6 |
| 2026-11-24-cjk-gpu-cell-845 | #845 | 23 | 23 | 0 |
| 2026-11-25-cjk-gpu-opus-845 | #845 | 23 | 23 | 0 |
| 2026-10-01-persian-ocr-vs-ganjoor-5525 | #5525 | 20 | 19 | 1 |
| 2026-10-01-persian-manuscript-ocr-flash-vs-kraken-5525 | #5525 | 20 | 19 | 1 |
| 2026-10-02-loghi-vs-gemini-on-voc-handwriting-5648 | #5648 | 20 | 5 | 15 |
| 2026-10-24-sanskrit-gex45-vs-flash-7243 | #7243 | 10 | 7 | 3 |
| 2026-10-04-coptic-ocr-and-english-vs-scriptorium-5778 | #5778 | 7 | 2 | 5 |
| 2026-10-21-whish147-malayalam-palm-leaf-opus | #5935 | 3 | 3 | 0 |

**The 75 expert-transcribed pages (#6544 / #92 Set A).** Bentham 18th c. 14, 19th c. 6; HTRomance 16th c. 9,
17th c. 11; CREMMA Medii Aevi 12th c. 2, 13th c. 4, 14th c. 6, 15th c. 4, 16th c. 2; RASAM 17th c. 4, 18th c. 4,
19th c. 1, not recorded 8. Neither record stores a per-page score except RASAM's (in
`scripts/eval/estimator/ocr/results/arabic-rows.jsonl`), so these pages can be dated but not re-scored by
century; the records' by-collection figures stand.

**Result: scores by century** (cells of 10 pages or more; `recut.json` holds every cell with n pages, the number of
books behind them, k or values, and a Wilson or bootstrap 95% interval). The intervals treat pages as independent;
pages of one book are not, so with few books per cell they are too narrow. Each line keeps its record's kind of
evidence.

- *Scored against people's transcriptions.* Syriac (#4746), median line CER on one manuscript per cell: Sophro
  0.23 on the Vienna manuscript (ÖNB Cod. Syr. 1, 1545; 20 lines) and 0.17 on the Jerusalem one (SMMJ 36,
  12th-14th c.; 20 lines); Gemini 3 Flash 0.62 and 0.88; Flash-Lite 0.74 and 0.82. Two manuscripts, not two
  centuries.
- *Scored against a typed edition.* Greek (#6731), median CER: Gemini 4 (G4L) 0.18 on 14th-century pages (30
  pages, 2 books), 0.27 on 15th (15 pages, 1 book); the text we served 0.56 and 0.35. The edition differs from the
  manuscript, so these are a floor, not the model's error alone.
  Tibetan (#60), median syllable identity to the printed Kangyur (higher is better), live read: 0.95 on
  17th-century leaves (n 38), 0.97 on 18th (n 60), 0.85 on manuscripts dated only to a range (n 78).
- *Judged by a model against the image* (Opus judge and Opus second reader; weak on handwriting, #7263).
  Latin served text accepted (#7947 strata): 13th c. 2/15 pages (5 books), 14th 3/12 (4), 15th 19/33 (11), 16th
  26/42 (14), 17th 13/21 (7), 18th 15/18 (6). Latin reader test (#7947): Opus reader 18/18 (16th), 12/12 (17th),
  17/18 (18th) against the stored text's 11/18, 5/12, 10/18 (6, 4 and 6 books). Chinese Siku (#7263), 18th c., 37
  books: Paddle then Opus 37/37, Flash 36/37, stored text 13/37.
- Cells under 10 pages are given as counts in `recut.json`, never as a rate.

**Holdings** (`holdings.json`, 2026-12-03; frame `visible && pages_count > 0 && book_class.class = handwritten`):
15,841 live handwritten books, 2,849,456 pages, 2,459,447 read, 883,015 translated. 9,566 live books carry no
`book_class` and are not counted. Chinese 12,091 books (10,336 undated), Tibetan 1,343, Latin 610, Greek 328,
Arabic 195, Persian 139, Hebrew 135, German 109, Korean 104, French 99, Sanskrit 88. Holdings use the first
catalogue year as stored (no facsimile or contradiction rule) and label centuries "1700s".

**Replicated?** The dates are re-derivable by running `build.py`; each extractor's note re-checks its record's
headline from the rows it returns. Rules tightened after an independent review of PR #1762.
