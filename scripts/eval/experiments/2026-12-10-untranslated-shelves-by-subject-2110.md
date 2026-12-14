---
stage: translation
measure: none
languages: [la, de, fr, it, es, nl, he]
scripts: []
canons: []
n_books: 1470
n_pages: null
verdict: "Of pre-1800 works WorldCat files under our subjects, 17% (cabala) to 53% (hermetism) have any English translation (n≈60–176 per subject, Wilson CIs, 2026-12-10); German astrology 0/29 and German mathematics/astronomy 1/30 are the emptiest shelves. A queue of 297 core-subject works with a free scan, no English found and not held by us is 78% [62–88] right leniently and 50% [35–65] on all four tests strictly (seeded n=40)."
status: informational
decision: "None. The queue (ops repo) is input for /curator and the import workflow; nothing was imported (#2110)."
feeds: figure
supersedes: []
superseded_by: null
issue: [2110]
---

PRIOR ART: `docs/translation-gap-census-paper/paper-draft.md` (#954: the USTC census of what reached English, by language, not by subject), `2026-12-10-only-english-translation-2094.md` (the same question for works we have already translated), `2026-10-28-ft-untranslated-sample-7651.md` (works we hold but have not translated). Scripts: `scripts/analysis/untranslated-shelves-2110/`, reusing the OCLC calls of `scripts/analysis/translation-gap-paper-954/worldcat-check.mjs` and the holdings check of `scripts/import/check-holdings.ts`.

## 2026-12-10 · Which shelves of pre-1800 writing never reached English, and what can we import from them? (#2110)

### The question, and one shelf

In 1753 an author signing himself Philovite published at Paris *La verité sortant du puits hermetique*, a treatise on the universal medicine. WorldCat files it under alchemy and groups 42 records of it as one work. A free scan sits at the Universidad Complutense in Madrid, and a German version is free at the Berlin State Library. We found no English translation in WorldCat, Open Library or a web search, and Source Library does not hold it. It is the first line of the import queue below.

We translate what we hold and import what someone thinks of; neither shows where the gaps are. So for each of our subjects we asked: of the works printed 1450–1800 in a language other than English, what share has any English translation? And which of the untranslated ones can we import today from a free scan?

The emptiest shelf we measured is German astrology. Of 29 German astrological works drawn at random from WorldCat, none had an English translation that our searches could find (0/29, 95% CI 0–12%).

### Method, in plain words

**Subjects.** Eleven subjects: six core (alchemy, Hermetism, Cabala, Rosicrucians, astrology, magic and occultism) and five adjacent (natural philosophy, medicine before 1800, mathematics and astronomy, mysticism and theosophy, botany and natural history). For each we built a WorldCat subject query (`su:`) in the cataloguing languages that matter (for alchemy: *alchemy, alchemie, alchimie, alchimia, alquimia*) and tested it on 55 control works that must be caught. It caught 51 of 55, and all three named for alchemy: the *Musaeum Hermeticum*, Basilius Valentinus' *Currus triumphalis antimonii* and Maier's *Atalanta fugiens*. One weakness shows in the controls: only about a quarter to a third of a work's WorldCat records carry the subject heading, so the edition counts below are lower bounds.

**Cells.** Each subject was split by source language (Latin, German, French, Italian; Spanish, Dutch, Hebrew and the rest pooled where small) and counted by century, 1450–1800, with WorldCat's grouping of related editions giving works. 49 cells.

**The English check.** From each cell we drew 30 works at random (seed 2110), 1,470 in all. For each, WorldCat was searched for English-language records by the same author, and a reader (Opus) decided from the titles whether any was a translation of this work; Open Library was the second source for every miss, as in #2094. A translation counts if it exists in English at all, whole or substantially in part, of any date.

**How good is the check.** On 15 works known to be translated it found 13 (it missed the anonymous *Fama Fraternitatis*, and was unsure on Fuchs' herbal). Of 30 "found" verdicts re-checked by a blind web search, 30 were right (25 whole, 5 partial). Of 60 seeded "no" verdicts, 6 had an English translation the web search found: a miss rate of 10% [4.7–20.1]. The **adjusted** column below adds that miss rate back; it is the better estimate, the plain column the more cautious one.

**The queue.** Separately, we listed every WorldCat record in the six core subjects that has a digital copy: 4,644 records, 2,533 works. We kept works with a copy at a free host (archive.org, HathiTrust full view, Google Books, Gallica, MDZ/BSB, e-rara, SLUB, ÖNB, Wellcome, KB, Wolfenbüttel, Göttingen, Berlin, and national URN resolvers), dropped those with an English translation, and dropped those we hold. The holdings check ran twice: `checkHoldings()` (hidden books included), and then a reader comparing each candidate's author and short title with our books, because the first pass missed held books. Ranked by subject (core first), then by the number of WorldCat editions, a rough proxy for importance. Holding-library counts were not usable: the key's scope returns 403 for them, and we did not widen it.

WorldCat calls in all: 8,413, at about two a second. Nothing was imported.

### The gap table

Share of works with any English translation, by subject. Works are WorldCat works (grouped editions) in all languages but English, 1450–1800; non-English editions are records, a lower bound.

| subject | non-English editions | works | n | any English [95% CI] | adjusted |
|---|---:|---:|---:|---|---:|
| alchemy | 8,342 | 5,744 | 149 | 36% [26–47] | 42% |
| Hermetism | 993 | 588 | 59 | 53% [40–67] | 57% |
| Cabala | 3,906 | 2,559 | 89 | 17% [6–27] | 25% |
| Rosicrucians | 617 | 383 | 89 | 22% [13–30] | 29% |
| astrology | 6,952 | 4,936 | 176 | 20% [12–27] | 27% |
| magic and occultism | 6,997 | 4,733 | 142 | 36% [26–45] | 42% |
| natural philosophy | 8,130 | 5,165 | 144 | 28% [17–39] | 35% |
| medicine | 63,750 | 44,647 | 146 | 25% [16–35] | 33% |
| mathematics and astronomy | 29,961 | 20,976 | 149 | 22% [12–31] | 29% |
| mysticism and theosophy | 3,045 | 2,282 | 149 | 44% [35–53] | 49% |
| botany and natural history | 24,383 | 17,747 | 143 | 28% [17–38] | 34% |

Subject rows weight the cells by their number of works. The emptiest cells: astrology in German 0/29 (0% [0–12]), astrology in Italian 1/30 (3% [1–17]), mathematics and astronomy in German 1/30 (3% [1–17]), astrology in Spanish 3/30, Rosicrucian German 4/30, Hebrew Cabala 4/29 (14% [5–31]). The fullest: mysticism in Italian 19/30 (73% [56–86]) and Rosicrucian works in the pooled languages 18/29 (66%), many of them French and Dutch versions of the manifestos, which are in English.

By century, core subjects, weighted: 1450–1500 59% (n=11), 1501–1600 38% (n=167), 1601–1700 33% (n=302), 1701–1800 14% (n=182). The adjacent subjects fall the same way, from 43% in the sixteenth century to 18% in the eighteenth. The eighteenth century is the least translated in every subject; the shelf that most needs a translator is late, German and practical. The full 49-cell table is printed by `analyze.py`.

### Latin alchemy against the census

The census paper (#954) found 13.75% [11.45–16.13] of Latin work clusters printed 1400–1700 in English, and 2.9% [2.1–3.8] of works written in Latin. Our Latin alchemy cell is 13/30 = 43% [27–61]. **They do not agree, and should not.** The census samples every Latin work in the USTC. Ours samples works a cataloguer chose to give a subject heading, and cataloguers give headings to books that are studied, so the population is better known than Latin print as a whole. About one in ten "found" works was an English original that had travelled into Latin (3 of 30), which the census counts separately; leaving those out, 10 of 25 Latin alchemical works of early modern origin are in English. The subject figures here describe *catalogued, subject-tagged* shelves, not everything printed. They are useful for comparing subjects with each other, not for a headline about Latin.

### The import queue

| stage | works |
|---|---:|
| core-subject works with a digital copy | 2,533 |
| not held, first holdings pass | 1,399 |
| with a free scan | 876 |
| no English found | 677 |
| not held (second pass) and in scope | **297** |

The queue's 297 works by subject: astrology 125, alchemy 81, magic 44, Cabala 42, Rosicrucians 4, Hermetism 1. By language: German 147, Latin 37, Hebrew 36, French 28, Italian 21, the rest 28. The first lines are Philovite's *Verité sortant du puits hermetique* (1753, 42 editions), Giovanbattista Agnello's commentary on the *Apocalypsis spiritus secreti* (Venice 1566, HathiTrust) and the French *Grand esclaircissement de la pierre philosophale* attributed to Nicolas Flamel (1628, archive.org).

**Precision.** A seeded sample of 40 rows (seed 2111) was read by eye on four tests:

| test | passes (n=40) |
|---|---:|
| in scope for the subject | 36 |
| no English translation | 38 (+1 unsure) |
| free full scan | 28 (1–2 not free, 11 could not be opened by a script) |
| not held by Source Library | 37 |
| all four, strict | 20/40 = 50% [35–65] |
| all four, a blocked-but-free host counted as free | 31/40 = 78% [62–88] |

The first-pass queue of 677 scored 9/40 = 22% [12–38] on the same strict test, almost all of it on holdings: `checkHoldings()` given a full WorldCat title with its subtitle ("Dyas chymica tripartita, das ist ...") reported a book we hold as new, while the short title found it. The second pass fixed most of that (28/40 not held in the first sample, 37/40 in the second).

Known faults in the queue: some Göttingen (GDZ) links lead to a licensed collection and return 403; Halle and Gallica links refuse scripts, so their scans are unchecked; 36 Google Books rows were not checked for full view, because the keyless API's quota was spent. Astrology is the largest group and the least sure of scope: three of the four out-of-scope rows were filed as astrology but are a comet news sheet, a report of portents and a fortune-telling parlour game.

### What it means for what we translate next

1. **The thin shelves are German and eighteenth-century.** German astrology, German mathematics and astronomy, Rosicrucian German and Latin, and Hebrew Cabala each stand below 20% plain. Translation effort there buys the most English per work.
2. **The queue is a shortlist, not an import list.** At 50–78% precision, each row needs the curator's look: open the scan, check the holdings by eye, and read the title page. The ranking puts alchemy and the most-reprinted works first, which is where a curator should start.
3. **Fix `checkHoldings()` before the next bulk check.** A long catalogue title should be cut to its short title before matching. On the full-title pass 12 of 40 "new" works were in fact held.
4. **The subject figures are not census figures.** Quote them as "of works WorldCat files under alchemy", never as "of alchemy printed".

### Limits

- WorldCat's subject headings are uneven; about a quarter to a third of a work's records carry them, and untagged works are invisible here.
- n=30 per cell gives wide intervals; the subject rows are better, and the cell rows are for ranking only.
- The English check depends on an author match; anonymous works and works whose English came out under a different author heading are the misses (2/15 controls, 10% of plain "no"s).
- "Any English" includes partial translations and modern scholarly ones that are not free.
- No human has checked the gap-table verdicts; the queue sample was checked by a reader with the scan and our catalogue open.

### Data

Aggregates are in this file. The per-work verdicts, the 297-row queue (`import-queue.csv`: work, author, title, date, language, subject, host URL, editions, reason), the first-pass queue, both precision samples and the second-source checks are in the private ops repo at `research/untranslated-shelves-2026-12/`, because OCLC's terms do not allow bulk WorldCat records in a public repo. The OCLC key was on loan from TU Delft Library for this measurement.
