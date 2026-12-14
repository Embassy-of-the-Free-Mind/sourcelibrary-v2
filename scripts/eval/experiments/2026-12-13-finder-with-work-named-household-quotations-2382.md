---
stage: pipeline
measure: accuracy
languages: []
scripts: []
canons: []
n_books: 44
n_pages: 108
verdict: "Told which work each quotation is from, find-our-page puts a page of that work first for 76 of 108 Household Book quotations from works we hold with text (70%); matching words alone it did so for 51 (47%), and its first page was another book quoting the line for 24, now 7. Its same_work flag was never true for a book that is not the work (0 of 73)."
status: adopted
decision: "find-our-page.mjs takes author, work, aka and locator, asks GET /api/works/find first, and reports lookup, same_work and work_editions (#2382)."
feeds: [surface]
landed: "scripts/articles/find-our-page.mjs"
issue: [2382]
---
<!-- PRIOR ART: 2026-12-13-known-item-lookup-household-works-2382.md scores the lookup per WORK (is the first book the work?). This scores the finder per QUOTATION (is the first page in the work?), before and after it uses that lookup. -->
## 2026-12-13 · Does naming the work put the finder on the work's own page? (v3#2382)

**Why.** `find-our-page.mjs` matched words only, so for a much-quoted author its first page was often a later book quoting the line (Yan Zhitui in a Qing encyclopedia, Quintilian in a dissertation). A writer who takes that page cites the wrong book; one who rejects it links outside.

**Set.** The 229 quotations the first Household Book linked to outside sites (`JDerekLomas/conceptual-histories` `books/household/quotes.json`), restricted to the 178 whose work is in `scripts/eval/known-item-2382/testset.json`: 108 quotations from 44 works labelled held with text, 70 from works labelled not held.

**Arms.** Same finder, same day, same quotations. *Words*: `{orig, en}` only (the finder as it was). *Work*: the same plus author, work and other titles from `scripts/eval/known-item-2382/finder-works.json`, and the row's locator.

**Label.** One reader (the session that made the change) judged each of the 76 distinct (work, first book) pairs from the catalogue title and author, and for the Muretus Seneca from its chapter list: is this book the work asked for? A book that prints the work with a commentary counts; a translation of the work counts; an anthology, encyclopedia or dissertation quoting it does not. Not judged against page images. The finder's own `same_work` flag is not used for the score.

**How it was run.** The lookup route was merged but not yet released, so the run answered `/api/works/find` in-process with `findKnownItem()` against production Mongo and sent every other request to production. After the release the same run is `node scripts/articles/find-our-page.mjs --in quotes.json --works scripts/eval/known-item-2382/finder-works.json --out out.jsonl`.

### Quotations from works held with text, n = 108

| first page returned | words only | work named |
|---|---|---|
| in the work itself, words found (match ≥ 0.75) | 51 (47%) | **76 (70%)** |
| in the work itself, near (0.5 to 0.75) | 4 | 5 |
| another book quoting the line | 24 | 7 |
| nothing | 29 | 20 |

By work (n = 44): at least one quotation found in the work itself for 25 before, 31 after.

26 quotations changed, all toward the work: 17 moved from another book to the work (Yan Zhitui 8, Quintilian 3, Classic of Filial Piety 2, and Liji, Lucretius, Aristotle's Politics, Yuan Cai 1 each), 9 from nothing to the work (Montaigne 6, found by the English in our English edition; Quintilian, Brant, Aristotle's Politics 1 each). None moved away from the work.

### The `same_work` flag, 93 quotations with a page

| flag | book is the work | book is not the work |
|---|---|---|
| true | 73 | **0** |
| false | 8 | 12 |

The 8 are lookup misses already reported on #2382: Jerome's letter 107 in *Nicene and Post-Nicene Fathers* II.6 (6 quotations; the volume is catalogued under its editors), the Mishnah in Menasseh ben Israel's 1633 edition, and a Qur'an quotation asked for under Pickthall's title. So `same_work: false` means "check the title", not "not the work".

### Negative control, n = 70 quotations from works labelled not held

The finder returned a page for 5 (3 found, 2 near), every one another book quoting the line, and flagged all 5 `same_work: false`. The lookup said `not_held` or `related_only` for 50, `held_not_public` for 7 (Glückel, Dhuoda, Gaius, Schlegel), and `held_with_text` for 13: al-Ghazālī's *Iḥyāʾ*, which the table on #2382 had as not held and which we hold in Arabic (vol. 1), a correction already reported there.

### Still missed, 20 of 108

Erasmus *De pueris* (5), Xenophon *Memorabilia* (2), Jowett's *Politics* (2), P.Oxy. 119 (2), and one each from nine works. Not examined one by one: the usual causes are a page not yet transcribed and an English quotation from a translation other than the one we hold.

**Limits.** One reader, labels by catalogue record. One book (a household-history book), so the mix of traditions is that book's. The with-work arm ran first and the words arm second, minutes apart, against the same production index.
