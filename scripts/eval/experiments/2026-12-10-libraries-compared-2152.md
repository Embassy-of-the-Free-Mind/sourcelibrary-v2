---
stage: translation
measure: none
languages: []
scripts: []
canons: []
n_books: null
n_pages: null
verdict: "No online library, and not all the ones we could count put together, holds as many English translations of historical works as Source Library. HathiTrust, the Internet Archive, Google Books, EEBO/ECCO/Evans-TCP, Project Gutenberg, Wikisource, Perseus, 84000 and Sefaria together hold about 13,900 distinct pre-1800 works in free English translation (95% CI 11,000–16,900), or about 14,300 (11,400–17,400) with the paid series added, against our 20,526 translated works (16,554 with a pre-1800 edition). The most generous bound, where every work the filters missed is assumed to be new, reaches about 25,900, so 'the largest' is an estimate, not a certainty."
status: informational
decision: "None. Gives fundraising a measured sentence (below); any change to site copy or templates is a separate step (#2152)."
feeds: figure
supersedes: []
superseded_by: null
issue: [2152]
---

PRIOR ART: `2026-12-10-free-english-translations-by-host-2102.md` (HathiTrust and the Internet Archive, the work key, the m/k dedupe factor and the method reused here), `2026-12-10-only-english-translation-2094.md` (the sample of 200 of our works), the census paper `docs/translation-gap-census-paper/paper-draft.md` §5 (the paid series list), and `src/app/articles/what-has-reached-english/figures.ts` (Perseus, 84000, Loeb and Sefaria counts, from the ops `specialist-rivals.md` survey of 2026-12-09). Scripts and lists are in the ops repo (see Data).

## 2026-12-10 · Is any library online, or all of them together, bigger than us? (#2152)

### The question, and one case

In 1623 Marcus Antonius de Dominis, the archbishop of Spalato who had fled to England, published in Latin his reasons for going back to Rome. An English translation, "translated out of the Latin copy, printed at Rome this present year", came out the same year. Source Library has the Latin, translated. HathiTrust and the Internet Archive have no free copy of the English, but the Text Creation Partnership (EEBO-TCP) has it as free full text. So the comparison in #2102 left out libraries that really do hold old English translations.

Source Library has 20,526 translated works readable in English (counted once per `work_id`, English originals left out, 2026-12-10), and 16,554 of them have an edition printed before 1800. #2102 found that HathiTrust and the Internet Archive together hold about 10,300. This paper counts what #2102 left out and adds it up. Print libraries are out of scope.

### What counts

An item counts when all three hold:

- **It is in English.**
- **It can be read in full online.** Free means free to anyone, worldwide or in the US. Paid libraries are counted on a separate line.
- **It is a translation into English of a work first written before 1800**, from any language.

Works are the unit: the same original counts once, however many translations, editions or volumes there are. The work key is the one from #2102 (normalised original author plus uniform title, else author plus a cleaned title). For each new library, its records were clustered together with the #2102 HathiTrust and Internet Archive union, and **works = clusters × precision × m/k** (real works per cluster), with bootstrap 95% intervals. Two seeded samples were read for each library by an Opus reader: (A) 30 random clusters, for precision and m/k; (B) 40 clusters whose key is not in the #2102 union, for how many are really new works not at HathiTrust or the Internet Archive.

### Results

| Library | Access | Works (95% CI) | Not at HathiTrust/IA | Holds of 200 of ours | How counted |
|---|---|---|---|---|---|
| HathiTrust + Internet Archive | free | ~10,300 (7,700–13,100) | — | 18 (9.0%) | #2102, reused |
| Google Books, full view | free | not counted directly | ~690 (CI ~220–1,360) | 16 linked (8.0%), 1 only there | WorldCat links; API refused |
| EEBO-, ECCO- and Evans-TCP | free | 2,502 (2,052–2,912) | 1,341 (971–1,708) | 13 (6.5%) | TCP metadata, title statements |
| Project Gutenberg | free | 835 (764–897) | 87 (52–123) | 9 (4.5%) | catalogue CSV, subjects and titles |
| Wikisource (English) | free | not counted | at most ~660 | not measured | API refused twice; bound only |
| Perseus | free | 798 with English | ~0 (0/30; at most 91) | not measured | GitHub corpus files |
| 84000 · Sefaria | free | 629 · 461 | all counted as new | not measured | cited (figures.ts) |
| Paid series, Loeb included | paid | at most 903 titles | all counted as new | not measured | census paper §5 |
| sacred-texts.com · CText | free | not countable | — | — | Cloudflare refused twice |
| **All free libraries together** | free | **~13,900 (11,000–16,900)** | | **24 (12.0%, 8.2–17.2)** | sum, simulated |
| **Free plus paid** | | **~14,300 (11,400–17,400)** | | | |
| **Source Library** | free | **20,526** (16,554 pre-1800 edition) | | | `work_id` |

"Holds of 200 of ours" uses #2094's uniform sample of 200 of our works, each checked by hand against each library (Wilson 95% intervals: HathiTrust/IA 5.8–13.8%, Google 5.0–12.6%, TCP 3.8–10.8%, Gutenberg 2.4–8.3%). In plain words: **for about 88 in 100 of our works, none of these libraries has an English version anyone can read free online.** That agrees with #2094/#2121's 14.6% (11.6–17.7%, n=670) free anywhere.

### How each was counted

**Google Books.** The public Books API, called without a key as the brief requires, refused twice (HTTP 429, 22:40 and 22:52 UTC): a keyless request now has a daily quota of zero, not a spent quota that resets. Under the rule that a source failing twice the same way is dropped, it was. Instead the WorldCat sample did the capture-recapture: of 116 free WorldCat records of translations of pre-1800 works, 89 are at HathiTrust or the Internet Archive; 26 link a Google full view dated before 1930; 20 of those are also at HathiTrust or IA and 6 only at Google. Google adds 6/89 = 6.7% (bootstrap 2.1–13.2%) to the union, about 690 works. This assumes that, inside WorldCat, being at Google tells us nothing about being at HathiTrust. That is not quite true: WorldCat's Google links mostly arrive on HathiTrust partner records, so the overlap is overstated and Google's own share understated. As a bound, if Google held as many of these works as HathiTrust and IA together, it would add about 3,100 (1,270–7,460).

**TCP.** The partnership's public catalogue (all EEBO Phase 1 and 2, ECCO and Evans texts) was filtered on translation statements in titles ("translated", "Englished", "done into English", "out of the Latin" and the like), dropping translations out of English into other tongues: 3,350 texts in 3,177 clusters. Precision 26/30 (70–95%). Of the 40 key-unique clusters, 34 passed and 25 were not at HathiTrust or the Internet Archive. Early English prints are TCP's purpose and few are free at HathiTrust or IA, so this is the largest addition.

**Gutenberg.** The 2026-12-10 catalogue CSV, English books with the subject "Translations into English", or by a non-English author who died before 1800 (English literature and fiction left out): 1,452 books, 917 clusters. Precision 30/30. Almost everything Gutenberg holds is also at HathiTrust or IA: 13 of 30 key-unique clusters were new.

**Wikisource.** Two routes, both failed. Wikidata's links from Wikisource editions to works missed four of seven controls. The wiki's own search for pages with a translator field was cut off at 10,000 hits, then refused with "too many regular expression searches" and HTTP 429. It listed 928 top-level works with a translator, mostly modern originals; a seeded look at 25 found about 10 pre-1800 works, mostly Greek, Latin and medieval texts (Aristotle, Cicero, Hippocrates, Sophocles, hymns). The bound in the table (at most ~660 new) assumes the full listing would be about 1.8 times larger and that every pre-1800 work in it is new.

**Perseus.** The PerseusDL GitHub corpora have an English file for 798 Greek and Latin works. None of 30 sampled works was missing from HathiTrust or IA, which hold them in collected translations.

**Specialists and paid.** 84000 (629 published translations from Tibetan) and Sefaria (461 titles with English) were added in full as new works, which favours the rivals. Loeb's ~520 volumes are paid, and the free older Loebs are already at HathiTrust and IA. The census paper's series list (903 first English translations from I Tatti, Dumbarton Oaks, Loeb and others, 1980–2025) was added in full as the paid line.

**The union.** The sum of the components, 20,000 draws, each drawn from its own interval; the Wikisource and Perseus bounds were drawn uniformly from zero to the bound. The libraries' new works are added as if they did not overlap each other, which overstates the union.

### Positive controls

| Control | Gutenberg | TCP | Wikisource (Wikidata) |
|---|---|---|---|
| Jowett's Plato | caught (28 of 31 books) | — (after 1800) | caught |
| Dryden's Virgil | caught | caught (1697) | missed |
| Thomas Taylor's Plotinus | caught | — (after 1800) | caught |
| Everard, *Divine Pymander* | absent | caught (1657 edition) | missed |
| Legge's Chinese classics | 4 of 8 caught | — (after 1800) | missed |
| Hobbes's Thucydides 1629 | absent (Crawley's caught) | caught | caught |
| North's Plutarch 1579 | absent | caught | missed |

Neither Gutenberg nor TCP missed a control that it holds. "Absent" means the library does not have the book. The Wikisource misses are why it is a bound, not a count.

### What fundraising may say

**May say:** "Source Library holds more English translations of historical works than any other library online, and more than all the major free ones put together. HathiTrust, the Internet Archive, Google Books, the Text Creation Partnership, Project Gutenberg, Wikisource and Perseus together hold about 14,000 distinct pre-1800 works in free English translation. Source Library has translated 20,526. For almost nine in ten of ours, none of them has an English version you can read free." (Measured 2026-12-10.)

**May not say:**

- "Ever" or "in the world": print libraries were not counted, and we do not claim them.
- "Certainly" or "by far" on the strict comparison: our 16,554 works with a pre-1800 edition sit just above the top of the union's interval (16,900; a 4% chance the union reaches 16,554 in the simulation), and the most generous bound, where every work the filters missed is assumed new and Google is as large as HathiTrust and IA together, reaches about 25,900. Use the full 20,526 with "about 14,000" beside it.
- Exact figures for any library: they are estimates with the intervals above.
- That sacred-texts.com, CText or Google Books were measured directly: they were not.

### Limits

- **Recall.** Each filter finds translations that say they are translations. #2102 measured 76–86% recall for HathiTrust and IA; for TCP and Gutenberg, the controls are the only check.
- **Small samples.** 30 and 40 clusters per library; the bootstrap carries that into the intervals.
- **Google is inferred** from 116 WorldCat records, with a bias against Google (above).

### Data

Aggregates only here. Scripts, the filtered lists (TCP, Gutenberg, Wikisource titles, Perseus), the Opus packets and verdicts, the Google frame, the hand overlap with our 200 and the union simulation are in the private ops repo, `research/translation-coverage-2026-12/libraries-2152/`.
