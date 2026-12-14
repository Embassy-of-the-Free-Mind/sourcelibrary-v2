---
stage: translation
measure: none
languages: [la, de, zh, fr, grc, bo, nl, it, sux, sa, ko, ar, ru, he, ja]
scripts: []
canons: []
n_books: 520
n_pages: null
verdict: "For about three in four of the works Source Library has translated (76.4%, 95% CI 72.1–80.7), no other English translation was found in WorldCat, Open Library or a web search; for about six in seven (86.2%, CI 82.6–89.8) none was found free online. Language-weighted over 20,524 works, 2026-12-10. Latin, 54% of the works, is the least covered (12.2% any English, n=115); Greek the most (72.5%, n=40); our Sumerian hymns all have a free English translation at ETCSL."
status: informational
decision: "None yet. The number a fundraising letter may quote; any change to a public claim is a separate PR (#2094)."
feeds: figure
supersedes: []
superseded_by: null
issue: [2094]
---

PRIOR ART: `2026-10-28-ft-untranslated-sample-7651.md` (the same question for works we have NOT yet translated: ~75% have no English known to a web search) and `2026-10-29-translation-gap-sonnet-replication-7691.md` (the USTC-wide gap); `scripts/analysis/translation-gap-paper-954/worldcat-check.mjs` (the WorldCat instrument this run reused in spirit; scripts were not committed). The August 2026 round-5 first-translation sample is discussed under Limits.

## 2026-12-10 · For how many of our translated works is ours the only English? (#2094)

### The question, and two books

In 1545 Gemma Frisius, the Louvain mathematician who taught Mercator, published *De radio astronomico et geometrico*, a manual for the cross-staff: how to take the height of a star or the width of a river with a graduated stick. Source Library holds the 1545 printing with an English translation beside each page ([On the Astronomical and Geometrical Staff](https://sourcelibrary.org/book/69b185b8c4be2cdd0edc40fb)). It came up in our random sample. WorldCat has no English translation of it, Open Library has none, and a web search found none. For a reader without Latin, this is the only English there is.

The life of Milarepa, the Tibetan yogin, also came up in the sample ([Mi la ras pa'i rnam thar](https://sourcelibrary.org/book/69e76139cc48e59ad74ee568)). Here the answer goes the other way: W. Y. Evans-Wentz published *Tibet's Great Yogī Milarepa* in 1928, and a scan of it is free at the Internet Archive. So are our Sumerian hymns, such as *A hymn to Inana for Išme-Dagan* ([ours](https://sourcelibrary.org/book/69afefa657adc49dbfc421f5)): the Electronic Text Corpus of Sumerian Literature (ETCSL, Oxford) has published English for them since the late 1990s.

Fundraising needs one true sentence about what Source Library adds. "The largest library of translated sources on the internet" was unmeasured when this was written; #2102 has since measured it against single libraries (below). The question that matters is narrower: of the works we have translated, for what share is ours the only English translation, and for what share is it the only one a reader can open free?

### Method, in plain words

**Frame.** Every work we have translated and made readable in English, counted once per work (`work_id`), English originals left out: 25,418 books, 20,524 works, on 2026-12-10.

**Two samples.** A uniform random draw of 200 works (seed 20261210), which by itself is 115 Latin works, because Latin is 54% of the frame. A second draw took 40 works from each of eight language strata (seed 20261211): German, Chinese, French, Greek, Tibetan, Dutch, Italian, and Other (Sumerian, Sanskrit, Korean, Arabic, Russian, Hebrew, Japanese). Latin comes from the uniform sample's 115; the languages in neither group ("Rest": Spanish, Nahuatl, Armenian and similar, 521 works) from the uniform sample's 7. That is 520 works looked up.

**Two independent sources.** Stage 1 searched WorldCat (OCLC Search API v2) by author and title words, in the original and in English, and each returned title was read to decide whether it was an English translation of this work; the full record gave the digital host. Stage 2 took every work Stage 1 left at "none" or "unsure" and searched Open Library and the web. In the uniform sample Stage 2 re-checked all 169 such works: it found English for 12 of the 163 Stage 1 "none" (7.4%) and 2 of the 6 "unsure". One catalogue is not enough. 94 obscure items (disputations, broadsides, tracts, manuscripts) got Open Library without a web search.

**Positive controls.** Famous translated works went through the same pipeline: Boethius' *Consolation*, Kepler's *Astronomia nova*, Agrippa's *De occulta philosophia*, Paracelsus, Erasmus' *Praise of Folly* (5 of 5 found in WorldCat); Mandragola, *De occulta philosophia* and the *Consolation* again in Open Library (3 of 3).

**What counts.** "Any English" means a translation of the same work exists in English, in print or online, of any date, including partial ones. "Free online" means a link to a free host (HathiTrust, Internet Archive, Google Books, Gutenberg, ETCSL, 84000, Lotsawa House and the like). Where Stage 2 said "English exists, free status unsure", it counts as English, not free. Where it could not decide whether English exists, it counts as not found (the effect is bounded below).

**Weighting.** Each stratum's rate is weighted by our works in that language, so the total describes the frame, not the sample. Total CI: stratified normal; per language: Wilson.

### Results

Data drawn 2026-12-10. Works held = our translated works in that language. Rates are works with an English translation found / works looked up.

| Language | Works held | n | Any English | 95% CI | Free online | 95% CI |
|---|---:|---:|---|---|---|---|
| Latin | 11,073 | 115 | 14 (12.2%) | 7.4–19.4 | 10 (8.7%) | 4.8–15.3 |
| German | 3,388 | 40 | 10 (25.0%) | 14.2–40.2 | 4 (10.0%) | 4.0–23.1 |
| French | 878 | 40 | 21 (52.5%) | 37.5–67.1 | 8 (20.0%) | 10.5–34.8 |
| Chinese | 790 | 40 | 8 (20.0%) | 10.5–34.8 | 1 (2.5%) | 0.4–12.9 |
| Greek | 714 | 40 | 29 (72.5%) | 57.2–83.9 | 15 (37.5%) | 24.2–53.0 |
| Tibetan | 693 | 40 | 9 (22.5%) | 12.3–37.5 | 9 (22.5%) | 12.3–37.5 |
| Dutch | 522 | 40 | 10 (25.0%) | 14.2–40.2 | 6 (15.0%) | 7.1–29.1 |
| Italian | 385 | 40 | 19 (47.5%) | 32.9–62.5 | 11 (27.5%) | 16.1–42.8 |
| Other (Sumerian, Sanskrit, Korean, Arabic, Russian, Hebrew, Japanese) | 1,560 | 40 | 21 (52.5%) | 37.5–67.1 | 15 (37.5%) | 24.2–53.0 |
| Rest | 521 | 7 | 3 (42.9%) | 15.8–75.0 | 2 (28.6%) | 8.2–64.1 |
| **Weighted, all 20,524 works** | | **520** | **23.6% ± 4.3** | 19.3–27.9 | **13.8% ± 3.6** | 10.2–17.4 |

Turned around: **for 76.4% of our translated works (CI 72.1–80.7) no other English translation was found, and for 86.2% (82.6–89.8) none was found free online.** About three in four, and about six in seven.

The uniform 200 on their own, unweighted, agree: 45 with English (22.5%), 31 with English free online (15.5%).

What the languages say:

- **Latin carries the result.** It is 54% of the frame and the least covered: one Latin work in eight has any English. Most of what we hold are things no one translated — university disputations, theses, medical and chemical dissertations, polemics, occasional verse — alongside manuals like Gemma's.
- **Greek is the reverse.** Nearly three in four of our Greek works have an English translation already, often a free 19th-century one (the uniform sample drew Sandys's Pindar and an Aristotle *Poetics*, both free at HathiTrust).
- **French and Italian sit near half**, many of them in print but not free.
- **Chinese** has English for one work in five, and free for one in forty: the translations that exist are modern and sold (Li Shizhen's *Compendium of Materia Medica*).
- **Sumerian is not ours alone.** All ten Sumerian texts in the Other stratum have a free English translation at ETCSL, which also pulls the Other stratum up to 52.5%. The Korean and Arabic manuscripts in the same stratum have almost none.

### What it changes for what we may claim

- **May say** (with the date): "For about three in four of the works we have translated, ours is the only English translation we could find, and for about six in seven it is the only one free online (sample of 520 works, December 2026)."
- **May say:** "For most of our Latin, there is no other English at all" (12.2% have any, n=115).
- **Correction (2026-12-10, #2102):** this line first said the claim was false. That rested on the total across every free host, not on any single library. #2102 counted the two largest free hosts in distinct works: HathiTrust about 5,100 pre-1800 works in free English translation (CI 3,500–6,900), the Internet Archive about 8,100 (5,400–11,000), both together about 10,300 (7,700–13,100), against our 20,526 (16,554 with a pre-1800 edition). So "largest free library of English translations of old works" holds against every single library measured; "on the internet" or "ever" still may not be said (see 2026-12-10-free-english-translations-by-host-2102.md).
- **Background, the all-hosts total:** WorldCat's universe sample (803 records, 10-year bands) puts English translations of pre-1800 works printed 1500–1929 at 60.0% of 324,839 digitized records (about 195,000), and those with a free host at 17.5% (about 57,000, an upper bound because some Google Books links are preview-only). Those records repeat the same canonical works (the median record sits in a WorldCat work cluster of 21), so distinct works are far fewer, but not countable through the API.
- **May say:** "the largest library *devoted to* translated historical sources" and "the only one we found that shows each original page beside its English." The specialist libraries' own counts (2026-12-09): Perseus/Scaife 2,699 works in all languages, 84000 629 published translations, Loeb about 520 volumes (paid), Sefaria 461 titles with English by its API; none showed a page scan beside the translation.
- **Should not single out** Sumerian, Greek, or the Milarepa biography as "first English": they are not.

### Limits

- **A Tibetan "work" is a volume.** Most of our Tibetan holdings are canon volumes (Derge Kangyur and Tengyur, Thadrak and Neyphug Kanjurs, the Nyingma Gyubum), each holding from one to seventy-eight separate texts. A volume counts as having English if any text in it has one: Kangyur vol. 81 counts, with 3 of its 19 texts translated by 84000. And 17 of the 40 Tibetan volumes (mostly non-Derge Kanjur and Nyingma volumes whose contents were not identified) stayed "unsure" and count as not found. If every one of them had English, the Tibetan rate would be 26/40 (65%) and the weighted total 1.4 points higher.
- **Unsure, overall.** Counting every remaining "unsure" in every stratum as English raises the weighted "any English" from 23.6% to 27.6% — the only-English share would be 72.4% instead of 76.4%. Still about three in four.
- **"Free" is what the links say.** A Google Books link may be a preview; two "free" verdicts (Hebrew Psalms, the Rig Veda) rest on no returned URL; one Sanskrit work was credited for a free translation of its root text, not of the commentary we translated.
- **A partial translation counts as English.** That makes "any English" generous and the only-English share conservative.
- **Searches miss.** Stage 2 found English for 7.4% of Stage 1's "none"; a third source might find a few more.
- **Records are not works** in the universe sample: the 57,000 counts catalogue records of digitized books, many of them editions of the same canonical works.
- **The August 2026 figure.** The round-5 first-translation sample (August 2026) found a prior English translation for about 47% of books (53% none found, CI 46–60). It drew from a smaller and different pool — 16,151 books, before most of the dissertations and the Tibetan canon volumes were translated — and used a different instrument, a full web search per book, which also counts modern in-print translations. It is not wrong; it measured a different set. Quote the December figure, with its date.
- **One reader.** Each verdict was made once, by one judging pass; there was no second rater.

### What carries over

The frame keeps growing, so the share will drift; the number needs a date every time it is quoted. A quarterly re-run (same two samples, fresh seeds, WorldCat then Open Library plus web, the same controls, the same weights recomputed from the current frame) would keep it honest. The scripts for this run were scratch; `scripts/analysis/translation-gap-paper-954/worldcat-check.mjs` is the nearest committed starting point.

### Data

Private: `Embassy-of-the-Free-Mind/sourcelibrary-ops`, `research/translation-coverage-2026-12/` — `weighted.json` (weights and rates), `our-sample.json`, `our-sample-verdicts.json`, `final-200.json`, `none-recheck*.json` (uniform sample, Stages 1 and 2), `lang-sample.json`, `lang-results-{A,B}.json` (language strata), `universe-sample.json`, `universe-summary.md` (WorldCat universe), `specialist-rivals.md`. WorldCat records stay there under OCLC's terms; this file quotes only aggregates and a few titles. Every number above was recomputed from those files on 2026-12-10 (`recompute.py` in the same folder) and matches `weighted.json`.
