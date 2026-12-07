---
stage: ocr
measure: none
languages: [zh, en, fr, la, grc, de, es, it, pi, ar, sa, he]
scripts: [Hani, Latn, Grek, Arab, Deva, Hebr]
canons: []
n_books: 570938
n_pages: 0
verdict: "Of 570,938 books with pages (122.7M pages), 2,277 have a typed text of the same edition with page markers or a matching year (533K pages, 0.43% of pages; page-alignable 2,203), and 33,781 more have the same work typed (5.9M pages, 4.3M of them Chinese books whose work_id is a Kanripo id). Text check on random samples of catalogue matches (our stored OCR vs the edition, 4-gram containment): EEBO-TCP 14/16, ECCO-TCP 3/3, Wikisource 13/16 judged (11 of 40 Index pages have no typed text), First1KGreek 3/5, OpenITI 11/20, Gutenberg 6/12, Perseus 5/11, GRETIL 3/15, Sefaria 2/16."
status: informational
decision: "Nothing written to books or pages. sources.json, matches.jsonl and coverage.json are the inputs for the per-reference router CER issues (#1022-#1028) and the new EEBO-TCP issue."
feeds: "route"
supersedes: []
superseded_by: null
issue: [1030]
router_evidence: "none — a catalogue survey, no scores; it names the pages the per-reference issues will score"
defect_rates: "none — no pages judged"
---
PRIOR ART: `scripts/eval/typed-refs-6012/` (DTA, CAMENA, EEBO-TCP aligned by k-gram voting; imported, not redone),
v2#5935 (Kanripo, CBETA, VRI scored; imported), `2026-11-25-typed-gt-845.md` (anchors agreed by two reads; the
alignment step this survey does not do), `scripts/catalog-coverage/` (coverage of works, not of typed references).

## 2026-11-25 · Which of our books have a typed edition to score against? (#1030)

**Who reads this.** Whoever builds a router CER row (#1015, #1022–#1028) and needs to know which of our pages have a
human-typed text to score against, and how far a catalogue match can be trusted before the alignment.

## Method
1. **Catalogue.** Every book with pages (`scripts/eval/typed-editions/export-books.mjs`: books + authors thesaurus;
   language is the edition's, language-fields.md). Sources loaded by `match_sources.py`: Wikisource (Wikidata P1957 +
   every Index page on la/de/fr/en/it/es/nl/el), Gutenberg, TCP (EEBO/ECCO/Evans), OpenITI, Perseus + First1KGreek
   (CTS metadata), GRETIL (index page), Sefaria (table of contents). Match = surname key (thesaurus variants) + idf-weighted
   title share + language gate; title-only matches need 3 distinctive words (2 for canonical work titles at 100%).
   Same edition = same scan id, or an edition-specific record whose year equals ours.
2. **Text check** (`confirm.py`): random sample per source (seed 1030, at least 10 with OCR or all), 8 interior pages of
   our stored OCR, word 4-gram containment in the edition text (Chinese: character 4-grams; Sanskrit: Devanagari
   transliterated to IAST, letter 12-grams). Found at ≥ 0.2; wrong-pair controls on GRETIL stayed ≤ 0.09.
   A book is confirmed at ≥ 2 pages or half its pages.
3. **Priors imported** (`build.py`): #6012 pairs, #5935 scored books, #7503 Siku pilot, Kanripo work ids.
4. **Coverage** (`coverage.py`): per language × print/manuscript, best match per book; held and hidden counted apart.

## Results
Precision = confirmed / (confirmed + not found). "Not found" includes a different translation or volume of the same
work, so it understates same-work precision and is the right number for "will this page align".

| source | books matched | same-ed | text check | precision |
|---|---|---|---|---|
| EEBO-TCP | 1,881 | 422 (+464 aligned in #6012) | 14/16 | 0.88 |
| ECCO-TCP | 61 | 33 | 3/3 | 1.0 |
| Evans-TCP | 36 | — | none with OCR | — |
| Wikisource | 1,321 | 361 (58 same scan id) | 13/16 judged; 13 inconclusive, 11 no typed text | 0.81 |
| Gutenberg | 1,834 | 0 (no edition stated) | 6/12 | 0.50 |
| Perseus | 540 | 74 by year, none page-marked | 5/11 | 0.45 |
| First1KGreek | 212 | by year | 3/5 | 0.60 |
| OpenITI | 64 | 0 | 11/20 | 0.55 |
| GRETIL | 103 | 0 | 3/15 (2 more at 0.1–0.19, verse among commentary) | 0.20 |
| Sefaria | 100 | 0 | 2/16 | 0.12 |

Coverage, top cells by value (full table in `coverage.json` and on #1030): Chinese print 1,218 same-edition books
(184K pages, Kanripo WYG); English print 461 page-alignable (148K pages, EEBO-TCP); Latin print 214 (74K);
French print 116 (54K, Wikisource); German print 91 (36K, DTA); Spanish print 37 (16.6K, Wikisource, no router cell);
Greek print 2 page-alignable but 381 same-work books (164K pages, Perseus/First1KGreek; no router cell).

## What this does not show
- No CER: the text check says the text is there, not how well we read it.
- Catalogue same-edition by year is not checked against page breaks; only `page_alignment_feasible` rows with a
  scan id or `<pb>` markers will align page by page.
- Licences: only Perseus and First1KGreek were read on the source this run (`licence_checked` in sources.json).
- Not surveyed (in sources.json with a reason): ctext (terms forbid bulk), Gallica keyed text, Corpus Corporum (PL
  columns), Aozora, NIJL, Syriac Corpus, Beta maṣāḥǝft, OCS, Nahuatl, Armenian.
