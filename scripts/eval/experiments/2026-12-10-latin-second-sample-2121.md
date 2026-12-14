---
stage: translation
measure: none
languages: [la]
scripts: []
canons: []
n_books: 150
n_pages: null
verdict: "For 85% of our translated Latin works (84.9%, 95% CI 80.1–88.7, n=265 over two samples) no other English translation was found, even after a third search aimed at English inside anthologies, articles and theses. A second sample of 150 gives 16.7% with any English (CI 11.6–23.4) against 12.2% in the first. The split is sharp: university prints (disputations, orations, theses) 1.3% (2/150), other Latin 33.0% (38/115). Re-weighted across languages, works with some other English: 25.2% (was 23.6%). 2026-12-10."
status: informational
decision: "None. The claim 'for most of our Latin, no other English' stands; the fundraising and article copy should say 85% and use the combined figure (#2119)."
feeds: figure
supersedes: []
superseded_by: null
issue: [2121]
---

PRIOR ART: `2026-12-10-only-english-translation-2094.md` (the first sample, 115 Latin works, 12.2%; this file re-tests its Latin figure), `docs/translation-gap-census-paper/paper-draft.md` (#954, the USTC census) and `scripts/analysis/translation-gap-paper-954/worldcat-check.mjs` (reused for stage 1).

## 2026-12-10 · Is there really no other English for most of our Latin? (#2121)

### The question, and one book

In 1658 Caesar Williamson, a fellow of Trinity College Dublin, printed a Latin panegyric to Henry Cromwell, Lord Deputy of Ireland and Chancellor of the university ([ours](https://sourcelibrary.org/book/6a51e4c471ac773e0fe3d3b5)). It came up in this sample. WorldCat holds no English translation of it under Williamson's name or its title, and Open Library and a web search found none. The first round of this study (#2094) would have called it untranslated. But the English exists: Jason Harris translated it as "An Irish Panegyric on Henry Cromwell", chapter 9 of Gesine Manuwald's *An Anthology of Neo-Latin Literature in British Universities* (Bloomsbury, 2022; doi:10.5040/9781350160293.ch-009). It is printed inside another book, the place where catalogue searches are weakest.

The first round found that for 87.8% of our Latin (101 of 115 works) no other English exists, and fundraising copy says "for most of our Latin". Derek asked whether that is really so. We tested it in two ways. We drew a second sample, independent of the first. And we added a third search, aimed at English inside other publications.

### Method

**Frame.** The same view as #2094: works we have translated that are readable in English (`translation_state.rung` readable or complete), not English originals, one row per `work_id`, with Latin as the language of the first book. That gives 10,903 Latin works. We removed the 115 from the first sample and drew 150 of the remaining 10,788 with `random.Random(20261212).sample`, over the pool sorted by work key.

**Genre.** Each title was tagged ACADEMIC by a rule: disputatio, dissertatio, theses, exercitatio, oratio, praeside, programma, panegyricus, laudatio funebris, carmen gratulatorium, epithalamium and the like. Everything else was tagged OTHER. All 150 titles were then read by eye and seven tags corrected; Catullus's *Carmina*, for one, had matched "carmina". The first round's 115 were tagged by the same rule and read by eye, with five corrections. ACADEMIC is 87 of the new 150 and 150 of the 265 combined.

**Stages 1 and 2, as in #2094.** Stage 1 was WorldCat, searched by author and by title with English only (`worldcat-check.mjs`, 363 queries). Stage 2 was Open Library plus a web search for the English rendering of the title.

**Stage 3, new.** Every row still "none" or "unsure" after stage 2 got the stage 3 searches:
- two Scholar-style web searches (author + English title + "translated"/"translation"; the Latin short title in quotes + "translation");
- two Internet Archive full-text searches;
- one Crossref search.

Leads were opened. Each find was classed as **full**, **partial** (more than a page of continuous translation) or **excerpt** (quoted passages, which do not count). Sonnet subagents did the per-row searches, about 13–15 rows each, writing to files. WorldCat calls stayed under 1,000 in total.

**Positive controls.** We chose 10 Latin works whose English exists only inside another publication: a sourcebook chapter, a journal article, a collected volume. Stage 3 was run on them blind, mixed with the rechecks under neutral keys.

**Rechecks.** We applied stage 3 to the first round's 23 "none" rows by well-known authors: George of Trebizond, Gemma Frisius, Glareanus, Beccadelli, Salmasius, Achillini, Capece, Puteanus, Khunrath, Lobel, Paulus de Middelburgo, Quignones, Besold, *Corpus Medicorum Latinorum* IV, Zwicker, Palladius, Bolton, Daneau and five others.

**Precision.** Every positive was read for what it is. Citations that had only been seen in search results were checked against Crossref or a standard bibliography. Two were confirmed this way: the Williamson chapter (Crossref) and Clark, Nimis and Rochefort's translation of Cesalpino's *Quaestiones peripateticae* on the circulation, *J. Hist. Med.* 33 (1978) 185–213 (Garrison–Morton 1743). None of the 25 was rejected. Four count with a note:
- Boyle's *Observationes de salsedine maris* is a Latin version of his own English tract.
- Sarpi's *Quaestio quodlibetica* reached English (1625) through the Italian.
- Stoltzius's *Viridarium chymicum* reached English through Meissner's German verses.
- A manuscript of Jeremiah has the Douay–Rheims as its English.

### Results

**Controls.** Stage 3 found 8 of the 10 controls (80%, CI 49–94):
- Bruni, *Isagogicon* (Griffiths, Hankins and Thompson);
- Kepler, *De fundamentis astrologiae certioribus* (Rossi and Brackenridge);
- Linnaeus's *Oeconomia naturae* (Stillingfleet's *Miscellaneous Tracts*);
- Leibniz, *Dissertatio de arte combinatoria*;
- Galileo, *De motu* (Drabkin);
- Copernicus, *Commentariolus* (Rosen);
- Kant's 1755 Latin dissertation (Cambridge edition);
- Tycho (partial, in Shapley's *Source Book in Astronomy*).

It missed Theodoric of Freiberg's *De iride*: the passage in Grant's *Source Book in Medieval Science* was judged an excerpt. It left Boerhaave's orations as "unsure", the volume found but its contents not confirmed, so 9 of 10 counting that as a hit. Stage 3 therefore finds most English printed inside other books, but not all of it.

**What each stage found, new sample of 150:**

| | works with English |
|---|---|
| Stage 1, WorldCat | 22 |
| Stage 2, Open Library + web | 1 |
| Stage 3, the new search | 2 (of 125 rows searched: 1.6%, CI 0.4–5.6) |
| Total | **25 of 150** |

Of the 25, 21 are full translations and 4 partial (more than a page). Seventeen are free online. Stage 3 found the Williamson panegyric in Manuwald's anthology and the Cesalpino article above. Both are partial and neither is free.

**Rechecks.** One of the 23 flipped: Palladius's *De insitione*, in John Fitch's *Palladius: The Work of Farming and Poem on Grafting* (Prospect Books, 2013), a partial translation of our 1509 volume, not free. The other 22 stayed "none" (1 of 23, 4.3%, CI 0.8–21.0). Stage 3 found English for 3 of the 148 works it searched in the two rounds (2.0%, CI 0.7–5.8).

**Latin rates (Wilson 95% intervals):**

| | any English | free online |
|---|---|---|
| New sample (n=150) | 25 = 16.7% [11.6–23.4] | 17 = 11.3% [7.2–17.4] |
| First sample as published (n=115) | 14 = 12.2% [7.4–19.4] | 10 = 8.7% [4.8–15.3] |
| First sample with the recheck flip | 15 = 13.0% [8.1–20.4] | 10 = 8.7% [4.8–15.3] |
| **Combined (n=265)** | **40 = 15.1% [11.3–19.9]** | **27 = 10.2% [7.1–14.4]** |

The two samples agree within their intervals. Every find counted is full or partial, so "any English" and "full or partial" are the same number here; quoted excerpts were found for four more (Mersenne, Fludd, Aldrovandi, Scheuchzer) and were not counted. Stage 3 was applied to all 125 none rows of the new sample but to only 23 of the 101 in the first. So the combined figure slightly under-counts stage 3 in the first sample, by about 1.6% of 78 works, roughly one work.

**By genre:**

| | ACADEMIC | OTHER |
|---|---|---|
| New sample | 2/87 = 2.3% [0.6–8.0] | 23/63 = 36.5% [25.7–48.9] |
| First sample (+recheck) | 0/63 = 0.0% [0.0–5.7] | 15/52 = 28.8% [18.3–42.3] |
| **Combined, any English** | **2/150 = 1.3% [0.4–4.7]** | **38/115 = 33.0% [25.1–42.1]** |
| Combined, free online | 0/150 = 0.0% [0.0–2.5] | 27/115 = 23.5% [16.7–32.0] |

The two academic works with English are Pico's 900 *Conclusiones* (Farmer, 1998) and the Williamson panegyric. More than half our Latin is university print: disputations, dissertations, orations, programmes and occasional verse. Almost none of it has ever been put into English. A third of the rest has, among it Cicero's letters, Catullus, Jordanes, Tournefort, Boscovich, Bacon and Servetus.

**All languages, re-weighted.** We replaced only Latin's rate in #2094's `weighted.json` (any English 12.2% → 15.1%; free 8.7% → 10.2%) and kept the other languages' rates and the work counts. The share of all our translated works with some other English goes from 23.6% to **25.2%**, and with free English from 13.8% to **14.6%**. "Ours is the only English" becomes 74.8% (was 76.4%). "Ours is the only free English" becomes 85.4% (was 86.2%).

### Why this differs from the census (2–5%)

The census paper (#954) finds English for about 1.6% of works composed in Latin in the Renaissance and printed 1400–1700. It reaches 1.9% (at most 3.6%) after correcting for English printed inside other books, and 2.5–7.5% for works first printed in the 1500s. Ours is 15.1%, and there are three reasons.
1. **Different frames.** The census counts every Latin work in the USTC. Ours counts what we chose to translate, and curation pulls toward known authors: Cicero, Catullus, Aquinas, Bacon, Kepler's circle.
2. **The census excludes older works.** Its numerator is limited to works composed in the Renaissance. Seven of our 25 new positives were composed before 1400 (Cicero, Catullus, Jordanes, Aquinas, the *Speculum humanae salvationis*, the Chaldean Oracles, Jeremiah), and two were not written in Latin first (Boyle, Sarpi). Leaving those nine out gives 16/150 = 10.7% [6.7–16.6]. This is only a bound, since the denominator still holds the pre-1400 works with no English.
3. **Our academic prints look like the census.** On the 57% of our Latin that is academic print, our rate is 1.3% [0.4–4.7], which matches the census. The difference is concentrated in the OTHER third of our sample, which is the curated part.

### Limits

- **HathiTrust full-text search** was not run: from this box it returns a Cloudflare challenge (403), and we did not get around it. Google Books' quota was spent and OpenAlex was over budget during the redo; Crossref and Internet Archive full text stood in. An English rendering inside a nineteenth-century anthology is where HathiTrust would have helped most.
- **Search depth.** Web search was capped at three queries per row. One batch of 13 rows got a single query per row at stage 2 to save quota, and one batch of 12 got two or three.
- **No human check.** No one has read the model verdicts against the sources; the precision check confirmed citations, not the extent of each translation.
- **Controls.** The controls were chosen by us and are better known than a typical disputation. Stage 3's 80% recall on them is an upper bound for obscure works.
- **The excerpt line is a judgment.** Grant's *De iride* passage shows how close an "excerpt" can come to "partial".

### The answer

Yes: for most of our Latin no other English was found. Across 265 randomly drawn works it is 85% (84.9%, CI 80.1–88.7), and for 90% none is free online. The deeper search for English inside anthologies, articles and theses added about two works in a hundred. The claim rests mostly on the university prints, 57% of our Latin, of which 98.7% have no English. For the other Latin, a third already had English somewhere, so the safe public wording is "for about 85% of the Latin works we have translated, ours is the only English translation we could find" (n=265, December 2026).

Data (per-row verdicts, controls, recheck key, WorldCat query log): ops `research/translation-coverage-2026-12/latin-2121/`. No WorldCat records are in this repository.
