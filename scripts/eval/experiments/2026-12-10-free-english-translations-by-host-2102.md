---
stage: translation
measure: none
languages: []
scripts: []
canons: []
n_books: null
n_pages: null
verdict: "No free site we measured holds as many English translations of pre-1800 works as Source Library. Deduped to works and corrected for precision: HathiTrust ~5,100 (95% CI 3,500–6,900), the Internet Archive ~8,100 (5,400–11,000), both together ~10,300 (7,700–13,100), against our 20,526 translated works. Even the most generous upper bound for the two together (~18,600, every recall miss assumed a new work) stays below us. About 9% of our works (CI ~6–14%) are also free at one of the two."
status: informational
decision: "None. Gives fundraising a measured sentence (below); any change to public copy is a separate PR (#2102)."
feeds: figure
supersedes: []
superseded_by: null
issue: [2102]
---

PRIOR ART: `2026-12-10-only-english-translation-2094.md` (the reverse question: for how many of OUR works is there any other English, free or not; its 13.8% "free elsewhere" is checked here) and the WorldCat universe sample in the private ops repo (`research/translation-coverage-2026-12/universe-sample.json`), used here as the recall reference. Wikisource and Perseus already have counts and are not repeated. Scripts and lists are in the ops repo (see Data), not in this repo.

## 2026-12-10 · Are the free English translations of old works in one place, and is any one place bigger than us? (#2102)

### The question

Source Library has 20,526 translated works readable in English (25,418 books, counted once per `work_id`, English originals left out, 2026-12-10). Fundraising wants to know whether that is a lot. The two largest free libraries of old books in English are HathiTrust and the Internet Archive. If either already holds more free English translations of pre-1800 works than we do, "the largest" is the wrong word; if neither does, and not even both together, that is worth saying, with numbers.

### What counts

An item counts when all three hold:

- **It is in English.**
- **It is free to read in full online**, worldwide or in the US: at HathiTrust, rights `pd`, `pdus` or `cc-*` (full view); at the Internet Archive, an item that is not lending-only (not in `inlibrary`, `printdisabled` or `lendinglibrary`, and not `access-restricted-item`).
- **It is a translation into English of a work first written before 1800**, from any language.

Each host is counted three ways: **items** (volumes or IA items), **editions** (bibliographic records), and **works** (the same original counts once, however many translations, editions or volumes it has). Works are the headline, because that is how we count ourselves. The work key is normalised original author plus uniform title (MARC 240 or 130 where present), else author plus a cleaned title.

### Method

**HathiTrust.** The December 2026 Hathifile (19.86 million items) gave rights, language and dates. Its title field rarely carries the translation statement, so for every full-view candidate (English, blank, `und` or `mul` language code, book format) whose title, author or dates could plausibly be a translation of an old work, the full MARC record was fetched from the catalogue's Bib API: 130,880 records. A record passes on MARC signals: 041 first indicator 1 or a 041 $h (original language); a 240/130 uniform title with $l English; or a 245 $c or 500 note matching *translat*, *tr.*, *englished*, *done into* or *rendered into English*. The original's date comes from the author's dates (100 $d), a uniform title, or a list of authors who died before 1800 built from the same records.

**Internet Archive.** The advancedsearch scrape API, texts in English with a publication year: first every item with *translat\** in title or description (194,000), then, because recall was too low (below), every item by any of 15,027 pre-1800 authors who wrote in a language other than English (618,000). Lending-only items were dropped. The same pre-1800 test was applied to creator dates and titles.

**Recall.** Joining the WorldCat universe sample by OCLC number found nothing: its records for digitized copies carry the e-reproduction's number, not the print record's. So each free, class-A WorldCat row (original written before 1800) was looked up at each host by title and date, and recall is the share of those found at the host that our filter also keeps.

**Precision.** 30 random items per host that the filter counts (seeded), each record opened and judged by an Opus reader: really English, really a translation, original before 1800, really full view. "Unsure" counted as a fail.

**Dedupe.** 30 random union clusters were read by eye for two errors: the key merging two different works, and one work split over several keys. The split rate gives a factor m/k (real works per cluster).

**Corrected works** = clusters × precision × m/k, with a bootstrap 95% interval over both samples.

### Changes made to the filter (all of them)

In order:

1. Added *tr.* and *trans.* as translation statements.
2. Added an author-language signal: an author with at least five records, 45% or more of them not in English, counts as a non-English author (not applied to records that carry a 041, to school editions, or to titles that look non-English).
3. Allowed "spanning" authors (born before 1760, died 1800–1835), whose works were mostly written before 1800.
4. Counted any English book printed before 1800 with a translation statement; added a regex for old-work titles (Homer, Virgil, Confucius and the like).
5. Accepted a translator added entry plus a 041 $h old language for books printed before 1930.
6. Widened the HathiTrust base to blank, `und` and `mul` language codes when the title states English.
7. Kept book format only; dropped corporate and country authors (government reports "translated from the Russian").
8. Dropped two rules after reading their hits: the word *version* (mostly Bible revisions and modern books) and undated-plus-author-language (mostly modern).
9. Added the IA creator scrape after recall came in at 67%, under the 70% threshold.

### Results by host

| | HathiTrust | Internet Archive |
|---|---|---|
| Items (raw) | 54,765 volumes | 43,596 items |
| Editions (raw) | 27,007 records | 29,902 (OCLC id, else key + year) |
| Work clusters (raw) | 10,260 | 17,199 |
| Recall, class-A WorldCat rows | 100/117 = 85.5% (78–91) | 156/204 = 76.5% (70–82) |
| Recall, rows WorldCat links to this host | 23/30 | 16/20 |
| Precision (n=30) | 23/30 = 76.7% (59–88) | 18/30 = 60.0% (42–75) |
| Works per cluster (m/k) | 0.65 (n=16) | 0.79 (n=23) |
| **Works, corrected** | **~5,100 (3,500–6,900)** | **~8,100 (5,400–11,000)** |
| Works if every recall miss were a new work | 8,900 | 15,700 |

Intervals are Wilson 95% for proportions and bootstrap 95% for works. Corrected for precision alone, HathiTrust holds about 42,000 qualifying volumes in about 20,700 editions, and the Internet Archive about 26,000 items in about 18,000 editions; most of the gap between those and the works count is the same classics printed again and again.

**What the misses look like.** HathiTrust's precision failures are English originals with "translated" in a note, and Latin or Greek texts with English notes. Six of the Internet Archive's twelve failures are English originals; the rest are Greek or Latin texts with English commentary, a translation into Choctaw, and junk or modern uploads. Recall misses at both hosts are mostly records that never say they are translations: an English title under a foreign author, with no 041 and no statement.

**Dedupe.** The key merged two different works once in 30 clusters. It split far more often: 15 of 30 clusters belong to a work that has other clusters too. Homer's *Iliad* alone spreads over more than 28 keys. That is why the corrected works figure is two thirds of the raw clusters.

### Both hosts together

The union has 23,027 clusters, 4,432 of which appear at both hosts. Corrected the same way (combined precision 67%, m/k 0.66), **the two hosts together hold about 10,300 distinct works (95% CI 7,700–13,100)**. Taking the top of that interval and dividing by the lowest recall measured (70%) gives about 18,600, an upper bound that assumes every work the filter missed is one we have not counted. All of these are below our 20,526.

**Google Books** has no bulk access and is not counted. In the WorldCat sample, 24 of 105 free class-A records link Google Books, and 12 (11%) link only Google Books; several of those (Heeren, the *Spicilegium*, de Veer) turned up at the Internet Archive anyway. Adding Google would raise the union by something on the order of a tenth, not double it.

### Positive controls

| Control | HathiTrust | Internet Archive |
|---|---|---|
| Jowett's Plato | caught (53 items) | caught (70) |
| Dryden's Virgil | caught (47) | caught (53) |
| Thomas Taylor's Plotinus / Proclus | caught (8) | caught (15) |
| Mead, *Thrice-Greatest Hermes* | caught (1) | caught (3) |
| Legge's Chinese classics | caught (12) | caught (38) |
| Everard, *Divine Pymander* | **missed** | caught (1884 reprint) |

Five of six are caught at both hosts. HathiTrust's free 1894 reprint of Everard's *Pymander* is missed: its record has a blank language code and says only "tr. by" in a form the classifier did not read as English. Neither host has a free copy of the 1650 printing itself.

### Overlap with us

How many of our 20,526 works are also free at HathiTrust or the Internet Archive? An author-plus-title matcher found 1,013 (4.9%), but a spot check of 20 matches found only 9 right (Plutarch, Cicero's *Philippics*, the *Kamasutra*, Waghenaer, Böhme, Lipsius, Livy, Philostratus, Propertius), and it cannot see most true matches: our titles are in the original language, and 12,361 of our works' authors appear nowhere in the union. That makes the matcher a floor (about 2%), not an estimate.

The better check reuses #2094's uniform sample of 200 of our works. Of the 31 it found free online anywhere, 18 are in the HathiTrust/IA union. **So about 9.0% of our works (18/200, Wilson CI ~5.8–13.8%) are also free at one of these two hosts.** That agrees with #2094's 13.8% free anywhere: of the other 13, some are post-1800 originals this study excludes (Engels, Dostoevsky), some are free only elsewhere (ETCSL's Sumerian), and the rest are lending-only or missed by the filter.

### What fundraising may say

**May say:** "No single free online library we measured holds as many English translations of old works as Source Library. HathiTrust holds about 5,100 distinct pre-1800 works in free English translation, the Internet Archive about 8,100, and the two together about 10,300. Source Library has translated 20,526, and for about nine in ten of ours, neither of them has a free English version." (Measured 2026-12-10.)

**May not say:**

- "The largest library of translations ever" or "on the internet": print and paid libraries were not measured, Google Books was not counted, and Wikisource and Perseus are counted elsewhere.
- That HathiTrust or the Internet Archive hold *exactly* these numbers: they are estimates with the intervals above.
- That ours are all pre-1800 works: our 20,526 counts every translated work; 16,554 of them have an edition printed before 1800. On a strict like-for-like basis, the comparison is 16,554 against ~10,300 (upper bound ~18,600), still ahead, with less room.

### Limits

- **Two instruments.** Our works are counted by `work_id`, assigned by curation; theirs by an automatic key that splits more than it merges. The m/k factor corrects for that from 30 clusters, which is the widest single source of uncertainty.
- **Precision samples are small** (30 per host), so the precision intervals are wide; the bootstrap carries that into the works intervals.
- **Recall is measured against WorldCat's idea of a translation**, joined by title and date because the OCLC join failed. A host's translations that WorldCat does not describe as such are invisible to both.
- **Full view in the US.** HathiTrust `pdus` items are full view only in the US; the definition allows that, and it makes the HathiTrust count generous for readers elsewhere.

### Data

Aggregates only here. Scripts, the passed lists, precision and dedupe packets with verdicts, recall joins, overlap and estimates are in the private ops repo, `research/translation-coverage-2026-12/hosts-2102/`.
