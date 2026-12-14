---
stage: translation
measure: none
languages: [la]
scripts: []
canons: []
n_books: 12696
n_pages: null
verdict: "In 2026 about 7,600 Renaissance Latin works (7,200 to 7,800) reached English in the library with no earlier English translation found, counted to the census paper's own rules. The latest census reading (#1006) puts such works ever published in English at about 6,800 (4,900 to 8,900). So 2026 roughly matched all earlier translation; 'more than' is not shown, because ours sits inside the census interval."
status: informational
decision: "Say 'about as many in one year as all earlier translation', never 'more than'."
feeds: figure
supersedes: []
superseded_by: null
issue: []
---

PRIOR ART: `2026-11-26-latin-second-search-1006.md` (the latest census Latin share and pace, used for the comparison), `2026-12-10-latin-second-sample-2121.md` and `2026-12-10-only-english-translation-2094.md` (the two Latin samples whose verdicts are reused here), `docs/translation-gap-census-paper/paper-draft.md` (#954, the census and its rules). None of them compares the library's own yearly output with the census stock.

## 2026-12-11 · Did 2026 add as much Renaissance Latin to English as all earlier translation?

### The question

The census paper (#954) estimates that about 4,248 works composed in Latin in the Renaissance (2,802 to 5,821) have ever been published in English, whole or in a substantial part. A fact sheet for a donor wanted to say that the library put more than that into English in one year. That needs our side counted to the census's rules, not to ours.

### Method

**Our frame.** Every book in the `readable_in_english` view whose language is Latin and that is not an English original: 12,696 books, 11,010 works by `work_id` (11 December 2026).

**When each work reached English.** For each book, the earliest of (a) the oldest `translation.updated_at` on its pages and (b) the oldest `original_date` of a translation row in `page_revisions`. The second catches books translated earlier and re-translated since. All but 11 of the 11,010 works first reached English in 2026.

**The census's rules, applied to each book** (`source_work_dates_meta`, filled for 12,687 of 12,696 books by the October dating run):
- written 1400 to 1700 (`work.year`; the census counts works "by a contemporary 15th–17th-century author");
- our edition printed 1400 to 1700 (`edition.year`; the census frame is USTC print 1400–1700). This drops works we hold only in a later edition, which lowers our count;
- not a manuscript (title words such as manuscript, MS, codex, Digby, Ashmole);
- not a Latin version of a work written in another language (`ustc_work_type` translation, a non-Latin `original_language`, or title words such as *translatus*, *interprete*, *ex Graeco*, *in Latinum*);
- not a collected works or anthology (*opera*, *omnia*, *collectanea* and the like), which the census sets aside.

A work counts if any of its books passes. 8,346 works pass. The rest: 2,048 written outside 1400–1700, 267 collections, 228 editions printed outside the window, 88 Latin versions of other languages, 24 manuscripts, 9 undated.

**How many already had English.** The two Latin samples (#2094, 115 works; #2121, 150 works) were random draws from the same Latin frame. 218 of their 265 works fall inside the 8,346. Of those 218, 20 had an English translation, full or partial, found by WorldCat, Open Library, web search and the deeper search of #2121: 9.2% (Wilson 95%: 6.0 to 13.7).

### Result

8,346 × (1 − 0.092) ≈ **7,580 works new to English in 2026 (7,200 to 7,800)**.

Three of the 20 sample positives (two by Sarpi, one by Boyle) are Latin versions of works first written in another language, which the title check did not catch. If a similar share of the negatives is of that kind, the count falls by a few percent, to about 7,300.

| | works |
|---|---|
| Census paper, unscaled headline (#832 reading) | 4,248 (2,802 to 5,821) |
| Census paper, scaled by the November probe | 4,977 (4,377 to 8,291) |
| **Census, latest reading: second search of the November sample (#1006, `latin-share-reconcile-1006.json`)** | **6,815 (4,923 to 8,854)** |
| **Ours: reached English in 2026, no earlier English found** | **about 7,600 (7,200 to 7,800); about 7,300 allowing for missed Latin versions** |

Against the paper's headline, 2026 alone is more than all earlier translation, even at its upper bound. But #1006's full second search, which supersedes the paper's Latin share (2.56% of works against 1.59%), puts the stock at about 6,800, and its interval (4,923 to 8,854) contains our figure. So the defensible statement is that in one year the library put roughly as many Renaissance Latin works into English as all earlier translation had. "More than" is not shown. The paper's correction for translations printed inside other books would raise the census figure further.

The scholarly pace moves the same way: #1006 gives 22.1 a year (12.2 to 33.5), or 14.0 without five weak recent finds, against the paper's 14.9. About 7,600 works is therefore three to five centuries of scholarly output (about 345 to 545 years), and the untranslated stock would take about 5,000 years (3,319 to 9,078) rather than 7,500.

### Limits

- **Different products.** The census counts published translations, most of them scholarly. Ours are reading translations; a sample of 800 pages graded about half fit to quote or read as they stand.
- **Composition dates.** 6,834 of the work dates rest on model knowledge and 5,445 on the author's lifespan; a work by an author who straddles 1400 or 1700 can fall on either side.
- **The sample verdicts** are model searches with a precision check, not read by a person (see #2121's limits).

### Data

Private: `Embassy-of-the-Free-Mind/sourcelibrary-ops`, `research/translation-coverage-2026-12/latin-2026-vs-census/`: the 8,346 work ids (`in-works.json`), the joined sample rows (`sample-rows.json`), and the four scripts (`earliest-english.mjs`, `earliest-revision.mjs`, `frame-fields.mjs`, `match.py`).
