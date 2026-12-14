---
stage: translation
measure: none
languages: [la, grc, fr, de, it, es, ar, he, zh, sa]
scripts: []
canons: []
n_books: null
n_pages: null
verdict: "WorldCat shows roughly 50,000 first English translations of works written before 1800 in the five centuries 1500-2029 (sum of per-decade point estimates; decade CIs wide): 200-800 a decade before 1650, 200-1,500 a decade from 1650 to 1900, 500-3,600 a decade since. Editions grow far faster than first translations: about 9,000 English editions in the 1500s, about 121,000 since 1950, while the share of translated old works that are reaching English for the first time fell from 69% [56-81] before 1700 to 35-40% after. Greek and Latin classics are almost all re-translation after 1700 (3% [0-13] first English). Source Library's 20,526 works readable in English include about 15,500 with no other English (#2094): on this axis that is more first English translations than WorldCat records in any decade, and about as many as it records for 1950-2029 together."
status: informational
decision: "None. A figure and a paragraph are proposed for the census paper's pace section in PR #2111's description; the chart article is a draft for Derek to publish or not."
feeds: figure
supersedes: []
superseded_by: null
issue: [2111]
---

PRIOR ART: the census paper `docs/translation-gap-census-paper/paper-draft.md` §5 (the pace of first English translations 1980-2025 for works printed 1400-1700, from series lists plus a sample term); `2026-12-10-only-english-translation-2094.md` (what share of our works have no other English); the first pass of 2026-12-10 in the session that opened #2111 (WorldCat `kw:translated` counts per decade times a century share from ops `universe-sample.json`). This run replaces that share with a judged sample per decade, divides by the signal's measured recall, and adds editions, works and first translations.

## 2026-12-10 · English translation of old works over five centuries, by language (#2111)

### The question, and one book

In 1650 a London printer issued *The Divine Pymander of Hermes Mercurius Trismegistus, in XVII Books*, "translated formerly out of the Arabick into Greek, and thence into Latine, and Dutch, and now out of the Original into English; by that learned Divine Doctor Everard" ([title page](https://sourcelibrary.org/book/the-divine-pymander-of-hermes-mercurius-trismegistus-in-everard?page=13)). Ficino's Latin had been in print since 1471. English readers waited 179 years.

Everard's book is one point on a curve nobody has drawn: how many works written before 1800 reached English, decade by decade, from the 1500s to now, and from which languages. The census paper (#954) measures the pace of first English translations since 1980 for one frame, works printed 1400-1700. This note asks the longer question for any work written before 1800, and puts Source Library on the same axis.

### Method, in plain words

1. **Signal.** WorldCat Search API v2, printed books catalogued in English, `q=kw:translated` (WorldCat stems it: translation, translator also match), one query per decade 1500s-2020s. We tested the subject heading `su:"Translations into English"` against 18 known translations (positive controls from Golding's Ovid 1567 to Allen and Hankins's Ficino 2001). `kw:translated` found all 18; the subject heading found 11 and missed Everard 1650, Waite's Paracelsus 1894, Golding, North's Plutarch, Shelton's Quixote, Sale's Koran and Copenhaver's Hermetica. The facets we tried (language, subject, genre) describe the edition, not the original, so the source-language split comes from reading the records.
2. **Recall.** On a frame of 316 records of known authors' works in English, an Opus reader found 146 true translations; `kw:translated` caught 71% of them [63-78], by era 64% (to 1700), 78% (1700-1849), 80% (1850-1949), 61% (since 1950). Counts are divided by the era's recall.
3. **Sample.** 50 records drawn at random per decade (80 in the 1500s), 2,680 in all. Opus classified each: A, an English translation of a work first written before 1800 (1,581); B, a translation of a later work (589); C, not a translation (472); U (8). For A, the original language, the subject and search keys for the work. A second Opus reader on a seeded 40 agreed on the type in 39 and on the language in 23 of 24 (A-or-not kappa 0.95).
4. **Editions and works.** WorldCat holds many records per edition (the 1580s have 10,996 signal records and about 1,070 editions). For up to 12 A rows per decade we listed the work's other English records and counted them in the same year and decade, which converts records to editions and to works.
5. **First English.** For the same rows, the earliest English date in WorldCat, then an Opus judge asked whether an earlier printed English translation exists that the list missed. It named one for 169 of 561 rows; 14 of 14 such claims checked by hand were real (Ogilby's Virgil 1649, B. R.'s Herodotus 1584, and so on). The headline drops those rows ("strict"); the list-only share is given as an upper bound.
6. **Estimate.** Per decade, records times the A share times the edition, work and first ratios, each pooled over a three-decade window, divided by recall. 95% intervals from 2,000 bootstrap draws (sample, ratios and recall). Source Bibles are counted in editions but not in first translations, since their first English predates print.
7. **Our side.** 20,526 live works readable in English on 2026-12-10, by catalogued source language, times the no-other-English share for that language from #2094 (442 works checked).

7,925 WorldCat calls in all, at under 2 a second, on a research key used for this measurement only.

### Results

**Editions** (English editions of pre-1800 works per decade, point estimates; intervals in the data): about 350 in the 1500s rising to 1,000-1,700 a decade through the 1600s; 1,500-3,000 in the 1700s (5,400 in the 1790s); 2,000-5,300 in the 1800s; 5,500-8,800 in 1900-1950; 12,000-19,500 since 1960.

**First English translations per decade** (95% intervals):

| decade | first English | | decade | first English |
|---|---|---|---|---|
| 1500s | 259 [97-488] | | 1840s | 217 [44-460] |
| 1590s | 335 [212-511] | | 1900s | 2,765 [748-6,336] |
| 1650s | 809 [487-1,291] | | 1930s | 675 [230-1,349] |
| 1700s | 355 [232-517] | | 1960s | 2,234 [740-4,750] |
| 1780s | 1,483 [419-3,290] | | 1980s | 3,589 [650-9,396] |
| 1790s | 1,030 [465-1,861] | | 2010s | 1,979 [0-5,358] |
| | | | 2020s | 1,473 [0-4,334] |

Summed point estimates by period: 1500-1599 about 5,200; 1600-1699 about 4,700; 1700-1799 about 8,100; 1800-1899 about 5,900; 1900-1949 about 7,500; 1950-2029 about 18,800; about 50,000 in all. No interval is given for the sums.

**What share of translated old works are new to English** (works in the sample, strict, by the era of the English edition):

| era | all | Latin | Greek | French | classics |
|---|---|---|---|---|---|
| before 1700 | 69% [56-81], n 229 | 83% [67-92], n 89 | 9% [0-52], n 13 | 57% [31-82], n 61 | 25% [2-76], n 14 |
| 1700-1849 | 40% [24-58], n 171 | 13% [5-31], n 40 | 2% [0-6], n 26 | 50% [22-78], n 60 | 3% [0-13], n 34 |
| 1850-1949 | 35% [20-55], n 112 | 13% [2-42], n 19 | 9% [0-27], n 19 | 24% [0-66], n 13 | 1% [0-8], n 22 |
| 1950-2029 | 37% [15-68], n 47 | 34% [0-78], n 9 | (n 6) | (n 4) | 0% (n 8) |

Arabic 1850-1949: 80% [45-98], n 9. Sanskrit 1850-1949: 59% [15-94], n 9. Religion before 1700: 86% [75-93], n 86.

**By language.** Latin supplies most first English translations before 1700 (about 2,800 of 5,200 in the 1500s); French leads the 1700s (about 4,800 of 8,100). From the 1800s Arabic, Hebrew, Chinese and Sanskrit together are the largest named group (about 1,700 in the 1800s, 2,300 in 1900-1949). Greek is near zero as first translation in every century: it was translated early, then translated again.

**Source Library.** 20,526 works readable in English; about 15,500 with no other English by #2094's language shares (Latin 9,600, German 2,500, Arabic, Hebrew, Chinese and Sanskrit about 930). On the chart this column stands above every WorldCat decade.

### What it means

The English shelf of old books has grown mainly by reprinting and re-translating what was already there. Editions went from about 350 in 1500-1509 to about 19,500 in the 1960s, first translations from about 260 to about 2,200 (early intervals wide), and the share of translated old works that were new to English fell from about seven in ten before 1700 to about four in ten after. The classics show this most: after 1700, almost every English Homer, Cicero or Plato replaced an earlier one.

The first-English line is flatter and noisier than the editions line. It rose in the 1650s (the Civil War press, with Everard among it), the 1780s and the 1900s, and since 1950 it has averaged about 2,300 a decade, with intervals that include values from a few hundred to several thousand.

Set against that line, Source Library's last two years add about 15,500 works with no other English, more than WorldCat shows for any single decade and about as many as it shows for the eighty years since 1950. The two are not the same kind of thing: ours are machine translations, readable and checked but not edited books, and many are short works. The comparison says where the new English is coming from, not that it equals a printed scholarly translation.

### Limits

- **One signal.** `kw:translated` misses 29% of translations, and the recall frame is known authors; obscure works may be caught less often. Records catalogued without the word are invisible to this method.
- **Small cells.** 50 records a decade gives 4-8 A rows after 1960, when most "translated" records are modern works. The late decades' first-English intervals run from 0. Per-language splits within a decade use the era's language share (era-wide when a cell has n < 8); treat them as shape, not count.
- **First means first in WorldCat, checked by a model.** The judge's knowledge of earlier printed English is good where checked (14/14) but not complete; manuscripts and partial translations in anthologies are out of scope.
- **Print only.** Digital-only English (online translations, ours included) is not in the WorldCat series. Our column is a different instrument on the same axis.
- **Different frame from the census paper.** The paper's pace (about 15 Latin and 30 vernacular first translations a year, 1980-2025) is for works printed 1400-1700. This note covers any work written before 1800, including ancient, medieval and Asian works, so its counts are larger.

### Data

Scripts: `scripts/analysis/translation-over-time-2111/` (`wc.mjs` the WorldCat client and pacing, `controls.mjs`, `recall-*.mjs`, `sample.mjs`, `first-english.mjs`, `ours.mjs`, `estimate.py`, `chart-data.py`). Aggregate series: `src/app/articles/english-translation-over-time/data.json`. Records, classifications, judge outputs and controls: ops `research/translation-over-time-2026-12/` (OCLC terms keep record lists out of this repo). Measured 2026-12-10.
