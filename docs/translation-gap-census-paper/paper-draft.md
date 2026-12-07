# How Much of Early Modern Print Exists in English? A Census of Seven Literatures, and the Pace at Which the Gap Is Closing

Draft v1.7, 28 November 2026. Replaces v0.1 of 31 May 2026, whose figures are withdrawn. J. D. Lomas (TU Delft / Source Library) and collaborators to be named. Prepared for *Digital Scholarship in the Humanities*, with an arXiv preprint.

---

## Abstract

How much of what Europe printed before 1700 can be read in English? Scholars cite round figures, such as "roughly 90%" of Renaissance Latin untranslated, with no count behind them. We counted. For works printed 1400–1700 in Latin, German, French, Italian, Spanish and Dutch, and for the Chinese works listed in the imperial catalogue of 1782, we drew random samples from a catalogue of each literature (the Universal Short Title Catalogue for Europe, the *Siku Quanshu Zongmu* for Chinese): 1,000 works per vernacular, 1,000 Chinese and 3,000 Latin. Two language models with web search looked for an English translation of each work. A third model opened the cited source for every claimed translation and every disagreement, recorded whether the work was written in that language, and dated the English. A catalogue search, two recall tests and a probe of journal indexes measured what the searches missed. We count works rather than catalogue records, and leave newspaper issues out. Of the works printed 1400–1700 in the six European languages, about **8,900 [7,000–11,400] of 678,000 works** were written in their language and have been published in English, whole or in a substantial part: 1.3%. Latin accounts for about 4,200 of them and the five vernaculars for about 4,700. The interval covers sampling error, the estimate of what both searches missed, and the correction from records to works. It does not cover translations that no online index lists: a probe of journal indexes found none in 225 works, and two probes of WorldCat, each record screened twice, found seven, written in their own language, in 1,200 works of the six languages. Six of the seven are printed inside other books, where WorldCat finds known translations about half the time. Corrected for that, the share is near 1.9% and at most 3.6% at the 95% bound. No human has yet checked the model verdicts. In the Chinese frame 2.8% of works are in English, but none of the 564 sampled works written 1368–1700. New first translations of Renaissance Latin appear at about 15 works a year [7.4–24.2]; at that rate the untranslated remainder would take about 7,500 years. We release the verdict for every sampled work, and the code. The method can be used for any literature with a catalogue of its printed works. So can its main weakness: it cannot see translations that are not online.

---

## 1. The question, and one book

In 1604 Cornelis Drebbel published at Haarlem a short Dutch treatise on the elements, *Een kort Tractaet van de Natuere der Elementen*. It went into German and then into Latin as *De natura elementorum*, and most of Europe read it in Latin. To ask whether this work is "in English" is to ask three questions. Which text is the work: the Dutch original, or the Latin through which it travelled? Was an English version made from the Dutch or from the Latin? And would a catalogue even show that the Dutch came first? The USTC holds no 1604 Haarlem edition. Its earliest Dutch is 1621, its German 1608 (Leiden) and its Latin 1621 (Hamburg), so a network built from first editions reads the German as the original and the Latin as a translation of the German. Our translation network links all three editions, but it can only record the direction the surviving editions suggest, and here that direction is wrong.

The case shows the three choices this study has to make. We count works, not editions. We count a work as translated when an English translation of it exists, and we record whether the work was written in the language of the catalogue (origin **N**) or is itself a translation of a work written in another language (**V**). The tag records where the work was written, not the route the English took: an English version made from the Latin of a Dutch work still counts for the Dutch work as N. And our denominators come from catalogues of surviving print, which have gaps.

Historians of translation and of the book meet figures such as "90% of Renaissance Latin is untranslated" with no denominator. So do libraries and funders deciding what to translate next. Most published statements are qualitative. The figure most often repeated, that "90 percent of the Latin texts from the Renaissance have never been available in translation", comes from a UCLA news story on a Mellon Foundation grant for teaching post-classical Latin, where it is attributed to Debora Shuger (UCLA Newsroom, c. 2011–12). It is an estimate, and we know of no count behind it. We show that the share can be counted, give intervals for it, and say where the count is weakest.

Section 1.1 places the study among earlier work. Section 2 defines the catalogues and what counts as a translation. Section 3 describes the searches and the checks. Section 4 gives the share in English for each literature. The headline counts any English translation of the whole work or a substantial part, at any date; §4.4 gives the smaller share with a complete modern translation. Section 5 measures how many first translations appear each year and how long the rest would take at that rate. Section 6 uses a translation network built from the same catalogue to show what "the original" means in this period, and §7 sets out what the method misses.


### 1.1 Earlier work

Translation history has measured flows more often than gaps. Heilbron (1999) described book translation as a world system with a core and a periphery, which accounts for the uneven flows between language groups; §6 finds the same shape in the early modern period, with Latin at the core. Peter Burke surveyed translations from the vernaculars into Latin (Burke 2007, in Burke and Hsia 2007). That traffic is why our origin tag is needed: a Latin edition may be a translation of a vernacular work. Studies of the culture of translation in early modern England and France (Demetriou and Tomlinson 2015; Barker and Hosington 2013) start from the translations that were made. The Renaissance Cultural Crossroads catalogue, from the project behind the second of these, lists over 6,000 translations printed in Britain from 1473 to 1640 (Reid, *The Spenser Review*). It counts translations made, not the share of a literature that has reached English, and it stops in 1640. It could serve as a test of our searches' recall for early English translations, which we have not run. Quantitative work on translation flows has mostly used the UNESCO Index Translationum (Pym and Chrupała 2005), which covers only modern publication; §7 finds that it holds about half the recent Latin translations other catalogues hold.

Counting what is missing from a record has its own literature. Bruni and Pettegree (2016) collect studies of editions that no copy survives to show, the gap in our denominators. Kestemont et al. (2022) applied unseen-species estimators from ecology to estimate how much medieval narrative literature was lost. Our capture–recapture step is the same kind of estimate turned the other way: it asks how many existing translations two searches failed to see. We use Chapman's (1951) estimator and log-linear models for several sources (Fienberg 1972; International Working Group for Disease Monitoring and Forecasting 1995), whose main assumption, that the sources miss independently, §7 tests.

Language models now do annotation work once done by people. Gilardi, Alizadeh and Kubli (2023) found ChatGPT more accurate than crowd workers on four text-classification tasks, and Ziems et al. (2024) found that models reach fair agreement with human coders without matching the best trained models. Both measured models against human labels. We have not yet done that for our checking model, and a stratified human reading with a Rogan–Gladen (1978) correction is the obvious step (§7). The census itself is a form of distant reading (Moretti 2000): it reads no text, and counts what exists in English across whole catalogues.

---

## 2. Catalogues, units and what counts

### 2.1 The catalogues (the denominators)

| literature | frame | size | unit |
|---|---|---|---|
| Latin | USTC Latin editions printed 1400–1700, grouped into work clusters (surname + first six title words) | 366,205 clusters; 266,593 works after the split correction (§2.4) | cluster, corrected to works |
| Latin sampling window | clusters whose first printing falls 1480–1620 | 165,481 clusters | the frame for every Latin sample |
| German, French, Italian, Spanish, Dutch | our work graphs: works with at least one USTC edition first printed 1400–1700 | 221,931 · 124,168 · 68,819 · 59,582 · 74,378 | work, as the graph groups editions |
| Chinese | *Siku Quanshu Zongmu* (1782), parsed from zh.wikisource | 10,254 entries | catalogue entry |

All frames cover print only. The European frames are as complete as the USTC, which aims to list all print before 1700 but cannot list lost editions such as Drebbel's 1604 Haarlem printing. The Chinese frame is a canon, not a census of Chinese writing: it holds what the Qianlong editors chose to copy (3,489 entries) or list (6,765, 存目).

**Samples.** Latin: 1,000 clusters from the window in June 2026, in two strata (300 of the 6,744 with a catalogue title match, 700 of the 158,737 without one), and in November 2026 2,000 more by simple random sampling from the rest of the window. We call the clusters without a title match the unmatched stratum. Vernaculars: 1,000 per language (seed 7751), and in November 1,000 more works, newspaper issues excluded, spread across the five languages in proportion to frame size. Chinese: 1,000 (seed 7751). Below we refer to the June Latin sample, the November Latin sample, the vernacular samples and the Chinese sample.

### 2.2 What counts as translated

A work counts as translated if a published English translation of it exists. A reprint in the original language does not count, nor does a study of the work, a translation of a different work by the same author, or a mention in an English book. Collected works (*Opera*) and anthologies holding many works were set aside as containers and left out of the denominator, as were works the searches could not identify. There are many of these: in the June Latin sample 84 of 300 title-match clusters and 70 of 700 others were set aside, and in the November sample 82 of 2,000. The collected works of famous authors are among the most translated books, so leaving containers out probably lowers the measured share. We did not measure by how much.

Each confirmed translation carries an origin tag, set by the checking model with the cited source open:
- N: the work was written in the frame's language. For Latin, N is further limited to works written in the Renaissance or early modern period. The model was told that "a work written by a contemporary 15th–17th-century author is renaissance_early_modern", so a 1566 printing of Aquinas does not count as Renaissance Latin. Vernacular N has no such date limit (§7).
- V: the frame's edition is itself a translation of a work written in a third language, and that work exists in English (for example, a German version of a devotional work by the Spanish Jesuit Luis de la Puente).
- E: the frame's edition is a translation from English (the French *Gazette de Londres*).
- X: the claimed translation did not hold up when the source was opened.

N is the headline measure. It answers the question "of what was written in this language, how much can be read in English?" N and V together answer a different question: "of what was printed in this language, how much exists in English in some form?"

We count three tiers. *Any English* includes a translation of a substantial part of the work. *Complete* means a complete English translation exists, and *modern complete* means a complete one was published in 1900 or later. "Substantial" was the checking model's judgement, not a page threshold. The vernaculars show what it admitted: of the 275 confirmed positives, 7 are partials, namely the first part of a multi-part work, a selection, a section inside a larger English work, or translated mottoes or excerpts. The Chinese count leaves out works known in English only through excerpts and reports them separately (§4.3), so its any-English tier is stricter than the European one. The English may be of any date: 54 of the 79 vernacular N translations were made before 1800 (§4.1), often as contemporary adaptations.

### 2.3 Newspapers

A newspaper issue is not a work a translator chooses. Our work graphs count each issue as a work (a work none of whose editions has a USTC number), and issues are 69,646 of the German frame, 17,599 of the French and 20,958 of the Dutch. In all three samples the only translated newspaper is the *Gazette de Londres*, whose French issues are translations from English (E). We therefore exclude newspaper issues from the frames; the title counts are in note 1. This changes N only through the denominator: German N moves from 0.95% to 1.39%, Dutch from 1.10% to 1.53%.

### 2.4 Works and records

A catalogue groups editions into records by their title wording. One work can be spread over several records (k > 1), and less often one record can hold several works (m > 1). Counting each record as m/k works corrects for both. The correction matters because translated works are split more often: famous works were reprinted under more title wordings, and famous works are the ones that were translated.

For Latin, the earlier version of this study found that 43.6% [39.8–47.4] of clusters share their work with another cluster; a translated cluster's work spans 5.8 clusters on average, an untranslated one's 2.1. The 366,205 clusters hold 266,593 works. For the vernaculars, 20.8% (German) to 31.1% (French) of works split, and over-merge is 2.6–5.3%. In the denominators the two roughly cancel (works factor 0.91–0.98), but in the numerators they do not.

We measured the factor for the translated count on the vernacular samples' own positives. For N it is 0.46 (German), 0.617 (French), 0.503 (Italian), 0.353 (Spanish) and 0.723 (Dutch): between about a quarter and two-thirds of the translated records duplicate another record's work. Because k is a floor (see below), the true share of duplicates may be higher. The factor for the denominator is the mean m/k over the sampled works, newspaper issues excluded: 0.951 (German), 0.899 (French), 0.939 (Italian), 0.982 (Spanish), 0.884 (Dutch).

The correction is measured work by work, by two models (Gemini on every sampled work, Sonnet on 200 per language; split agreement 0.915–0.960). It has two weaknesses. First, k is a floor, because the model sees at most about 30 candidate records, so the corrected translated counts are upper bounds. Second, the factor for N rests on 8–28 positives per language, so its intervals are wide (German [0.225–0.722]); the intervals in §4 carry that uncertainty. Different models judged the splits in different frames (Gemini and Sonnet for the vernaculars, Sonnet for the Latin clusters, Gemini Flash-Lite for the Latin works total), so "work" has one definition but was applied by different readers.

---

## 3. How we searched and checked

Figure 1 shows the steps; this section describes each.

![Figure 1](figures/fig1-method.svg)

**Two web searches.** Gemini 3.8 Flash with Google Search grounding and Claude Sonnet with web search each looked for a published English translation of each work and gave a source. Neither saw the other's answer or any catalogue label. Both read every vernacular and Chinese work. In the June Latin sample Gemini read all 1,000 and Claude a 419-work subset (294 decidable), with 250 works read in full by both. In the November Latin sample Gemini read all 2,000, and Sonnet read Gemini's 255 positives and a probe of 189 of its 1,745 negatives. The November Latin figures therefore rest on one full search plus a measured probe (§4.2.1).

**A check with the source open.** Claude Opus read every work that either search called translated, every disagreement, and every unsure or container verdict. It saw both verdicts, had to open the cited pages, and set the final verdict, the origin, the year of the first English translation and its type. Where Opus read a work, its verdict is final.

**A catalogue search.** We searched English-language records by author (with Library of Congress name variants) and by title keywords in HathiTrust (4,983,574 English records), the Library of Congress, Open Library, Wikidata and our own catalogue of translations. A model with web search and its own background knowledge switched off judged each match and had to name the record. Its precision on a seeded 40 captures was 38 of 40.

**Recall tests.** For each vernacular, a seeded 100 works that both searches called untranslated were searched again with fuller information: uniform title, Latin and vernacular forms of the author's name, and subject. For Chinese, a seeded 200 were searched again with Wade–Giles forms, courtesy and style names (字/號) and alternative titles.

**Capture–recapture.** With two searches per work, the number of translations both missed can be estimated (Chapman: N̂ = (G+1)(S+1)/(both+1) − 1), per stratum and origin class. With three instruments (the two searches and the catalogue), a Poisson log-linear model chosen by AIC replaces Chapman. Both methods assume that the instruments miss independently; §7 shows that they do not quite. Chapman is never below the observed count within a stratum, but we compute it per stratum and reweight the strata to the frame, so a language's adjusted total can fall below its raw one (Spanish N: 959 raw, 929 adjusted). The pooled N count of 79 is one more than the union of the two searches (48 by Gemini, 73 by Sonnet, 43 by both: 78); we have not traced the extra one.

**How far the instruments agree.** On the vernaculars, the pooled sensitivity for N was 0.90 for Sonnet and 0.59 for Gemini, so a single Gemini search misses about four in ten N works. On Chinese, Gemini and Sonnet agreed on 979 of 995 decidable works; both found 19 of the 27 positives, and the Chapman estimate of the total is 27.75. On the June Latin sample, Claude and Gemini agreed with Cohen's κ = 0.82 on the 294-work overlap (0.88 on the dual-read n=250 core).

Opus often overruled the searches it checked. It rejected 74 of Gemini's 255 November Latin positives, and 7 of the 32 Renaissance positives in the June unmatched stratum. That is why we used it, and also why its own error rate matters. Opus read each work once, with the earlier verdicts in front of it, and its error rate has not been measured against a human reader. An earlier spot check of 8 of its vernacular verdicts found all correct, which is too few to measure anything. The earlier version of this study planned a stratified human check of about 40 works with a Rogan–Gladen correction. It was not done, and it should be done before these figures are cited as final (§7).

---

## 4. How much exists in English

### 4.1 The five vernaculars

Origin N, capture-adjusted, 1,000 works per language, counted as the work graphs group them and then corrected for splits, with newspaper issues out of the frames:

| | N, capture-adjusted (graph works) | split factor (N) | N, works | frame, works² | N share |
|---|---|---|---|---|---|
| German | 2,115 [668–4,453] | 0.46 | 973 [258–2,360] | 144,823 | 0.67% |
| French | 3,548 [2,281–4,815] | 0.617 | 2,189 [1,324–3,181] | 95,806 | 2.28% |
| Italian | 1,195 [633–1,757] | 0.503 | 601 [272–989] | 64,620 | 0.93% |
| Spanish | 929 [479–1,444] | 0.353 | 328 [146–579] | 58,505 | 0.56% |
| Dutch | 820 [373–1,458] | 0.723 | 593 [250–1,135] | 47,223 | 1.26% |
| **five** | **8,607 [6,505–11,446]** | | **4,684 [3,394–6,498]** | 410,977 | **1.14%** |

The intervals for works carry both the count and the split factor. We took 20,000 Monte Carlo draws, each multiplying a capture-adjusted count, drawn from a split normal fitted to its interval, by a factor drawn from its bootstrap. Count and factor are drawn independently although they rest on the same positives, which if anything widens the intervals.

In every language most of the translations are of works first printed in the 1500s: N shares are 2.5–7.5% of works first printed in the 1500s and 0.1–2.5% in the 1600s (Figure 2). The 1600s, with much of their occasional print, make up most of every frame. Two thirds of the N translations into English (54 of 79) were made before 1800, while the work was still current. German is the exception: 5 of its 8 reached English only after 1800.

If works written elsewhere are counted too (origin N or V), the five vernaculars hold 22,364 [19,083–26,060] graph works that exist in English, before the split correction.

### 4.2 Latin

#### 4.2.1 Why the Latin share fell

The earlier version of this study put the translated share of Renaissance-composed Latin at **6.7% of clusters** in the 1480–1620 window. The November sample of 2,000 new clusters reads **2.9% [2.1–3.8]** for origin N (3.6% for any origin). Is the difference due to the sample, to the counting, or to the origin tag? We re-scored the June 1,000 step by step, with the same post-stratification as the earlier study (the re-scoring reproduces its 0.0672). For this we used the Opus reread, with the source open, that had already been run on every June Latin positive:

| reading of the June 1,000 | Renaissance-composed, translated, clusters [95%] |
|---|---|
| earlier study: consensus of Gemini and Claude, with a tie-break | 6.72% [4.89–8.78] |
| earlier study, strict reading: a partial translation counts as untranslated | 4.65% [3.16–6.28] (printed there as 4.62%) |
| Opus confirms the translation (any origin) | 5.27% [3.64–7.02] |
| and origin N only (composed in Latin, not a Latin version of a vernacular work) | 4.68% [3.17–6.30] |
| and Opus dates the composition (the November definition) | **4.51% [3.00–6.07]** |
| November sample, same definition | **2.91% [2.13–3.77]** |

About 2.2 of the 3.8 points come from the counting. In the unmatched stratum, which holds 158,737 of the 165,481 window clusters and so nearly all of any random draw, the June consensus called 32 of 553 Renaissance works translated. Opus, opening the sources, confirmed 20 as English translations of a Renaissance work composed in Latin. It found 7 untranslated, 3 Latin versions of works composed in a third language (V), 1 composed in antiquity and 1 uncertain. All 7 rejected works had rested on Gemini alone: in 6 the Claude read had failed, in 1 it disagreed, and 3 were Gemini "partial" verdicts. For these works the June "consensus" was a single Gemini search. Applying the Opus check to the June sample moves the share from 6.7% to 4.5%. The origin tag accounts for only a small part of the change (5.27% → 4.68%).

We have not explained the remaining 1.6 points, 4.5% against 2.9%. The two intervals overlap only slightly, and we ran no formal test. Three differences in design may contribute, and we did not separate them. First, these are two independent draws. Second, in the November sample Sonnet read only Gemini's positives and a probe of its negatives. The probe found 1 confirmed Latin N translation; scaled to the 1,556 unprobed negatives, that suggests about 8 missed clusters [1.5–45.7 at the Wilson 95% bounds], against 48 found. A full second search could therefore raise the November figure by about a sixth, or roughly double it at the upper bound. Third, the searches set aside far more of the June sample as containers or unidentifiable works (84 of 300 title-match and 70 of 700 unmatched clusters) than of the November draw (82 of 2,000). The November figure rests on one full search and is probably somewhat low.

From here on every Latin figure uses the November sample with the Opus check, not pooled with the June sample, so that all Latin figures rest on the same chain of verdicts. It is the larger sample (2,000 clusters, simple random), and Opus opened the source for every positive in it.

#### 4.2.2 The Latin figures

All from the November sample (1,918 decidable clusters), with the Opus check:
- Works composed in Latin in the Renaissance, origin N, window 1480–1620: 1.7% [1.1–2.4] of Renaissance works, counted in works (clusters corrected by a same-work check), against the earlier study's 4.0%. In clusters, 2.9% [2.1–3.8].
- As a share of all Latin works in the window, the denominator used for the vernaculars: 1.59% [1.05–2.18].
- Extrapolated to all Latin print 1400–1700 (266,593 works), applying the window's rate to the whole as the earlier study did: about 4,248 [2,802–5,821] works composed in Latin in the Renaissance and published in English. With the November probe scaled up (§4.2.1) the figure is 4,977 [4,377–8,291]. We keep the unscaled figure because the scaling rests on a single find. The earlier study's figure, 9,348 [6,197–12,941], is withdrawn.
- All origins, that is any English translation of any Latin work in the window, ancient and medieval texts included: 13.75% [11.45–16.13] of clusters, against 4.03% [2.75–5.40] for origin N on the same sample and in the same unit. This figure comes from the June sample with the positives Opus could not confirm removed. Much of what was printed in Latin was the classics, and the classics are in English.

### 4.3 Chinese

Of the 10,254 works in the *Zongmu*, 27 of the 995 decidable works in the sample have a complete or substantial English translation: 2.71% [1.87–3.92], or about 278 works. Corrected for the two searches' measured sensitivity, 2.79% [1.82–3.89]. Another 32 (3.22%) exist in English only as excerpts. 21 of the 27 have a complete modern scholarly translation.

The translated works are the old canon: pre-Song works 19 of 62 (30.6%), Song–Yuan 7 of 239, Ming 0 of 419, Qing 1 of 273. Of the 564 sampled works composed 1368–1700, the period comparable with the European frames, none is in English: 0% [0–0.68]. At the 95% bound that is at most about 40 of the roughly 5,800 such works in the frame. The pattern by era is in Figure 2. Works copied into the Siku were translated far more often (25/351, 7.1%) than those only listed (2/644, 0.31%).

**Hidden translations in the Chinese frame.** We probed the Chinese frame's blind spot as we did the European ones (§4.5). We searched WorldCat for 300 works the census called untranslated and 25 it found in English, screened every record blind with its full catalogue entry, and had Opus verify every work with a screened record. WorldCat found 23 of the 25 known translations (92.0% [76.7–98.3]): 21 of 22 published on their own and 1 of 2 printed inside another work. Among the 300 it found one hidden translation: six tales of Ren Fang's *Shuyi ji* in Campany's anthology *A Garden of Marvels* (2015). That is an excerpt, which the census counts in its excerpt tier. Four more works stayed uncertain, each at most an excerpt. Corrected for WorldCat's recall on translations inside other works, the hidden rate at any extent is 0.65% [0.06–2.84]. None of the finds is complete or substantial, so the census share is unchanged at the point estimate: 2.71% [1.95–4.42] after the correction, against [1.87–3.92] before. 300 works cannot separate the hidden share from zero. The probe rules out a large understatement of the 2.7%, but not one of up to about 1.7 points.

![Figure 2](figures/fig2-periods.svg)

### 4.4 Seven literatures in one table

| | frame (works, newspapers out) | N in English (works) | share |
|---|---|---|---|
| German | 144,823 | 973 [258–2,360] | 0.67% |
| French | 95,806 | 2,189 [1,324–3,181] | 2.28% |
| Italian | 64,620 | 601 [272–989] | 0.93% |
| Spanish | 58,505 | 328 [146–579] | 0.56% |
| Dutch | 47,223 | 593 [250–1,135] | 1.26% |
| Latin (Renaissance-composed; print 1400–1700, extrapolated) | 266,593 | 4,248 [2,802–5,821] | 1.59% |
| **six European** | **677,570** | **8,932 [7,011–11,351]** | **1.32%** |
| Chinese, whole *Zongmu* | 10,254 | 286 [187–399] | 2.79% |
| Chinese, composed 1368–1700 | ~5,800 | 0 of 564 sampled | 0% [0–0.68] |

Of about 678,000 distinct works printed 1400–1700 in these six languages, about 8,900 were written in their language and have ever been published in English, whole or in a substantial part: about one in 76. Latin and the five vernaculars each contribute about half. The interval covers sampling, capture–recapture and the split factor. It does not cover translations that no online index lists (§7), or errors in the model verdicts. The figure we circulated before this paper, about 18,000 [14,200–22,500] of 815,471, 2.2%, counted records rather than works for the vernaculars, kept newspaper issues in the denominators, and used the June Latin verdicts. Each of these three corrections lowers it. Figure 3 shows the shares with their intervals.

![Figure 3](figures/fig3-shares.svg)

**Are the denominators comparable?** Each frame holds everything printed in its language. That includes translations into it, which can never count as N, and ephemera (edicts and ordinances, funeral sermons, occasional verse, theses, almanacs, pamphlets of under eight leaves), which seldom do. We tagged every sampled work from its USTC records: two model passes worded differently, a third model where they disagreed, and an Opus check of 50 works per language, which disagreed with the final tags on 0–6% of works for translation and 2–10% for ephemera. Translations into the language are 4% of the Latin sample, 5–8% of the Spanish, German and Italian, 11% of the French and 18% of the Dutch. Ephemera are 39–44% in Latin, Italian, French and Spanish, 56% in Dutch and 64% in German, where most are funeral sermons and occasional verse. Over originals only, the shares hardly move. Over original works that are not ephemeral, every share roughly doubles, and German's most:

| N share over | all works (§4.4) | originals | originals, not ephemeral |
|---|---|---|---|
| German | 0.67% | 0.71% [0.18–1.71] | 1.65% [0.26–4.76] |
| French | 2.28% | 2.52% [1.54–3.63] | 4.59% [2.68–6.90] |
| Italian | 0.93% | 0.99% [0.45–1.64] | 1.94% [0.87–3.26] |
| Spanish | 0.56% | 0.58% [0.25–1.04] | 0.88% [0.33–1.74] |
| Dutch | 1.26% | 1.48% [0.63–2.88] | 3.27% [1.19–6.82] |
| Latin | 1.59% | 1.64% [1.09–2.27] | 3.04% [1.98–4.20] |

French then leads German by a factor of 2.8 rather than 3.4, and Dutch moves just ahead of Latin, well inside both intervals. French stays first and Spanish last. Twelve of the 127 N positives in the samples are themselves ephemera (four-leaf pamphlets by Luther and Karlstadt, royal edicts, letters of the States General, Pico's *Conclusiones*), so the last column also drops them from the count: it measures how much of the lasting book output is in English, which is a different question from the headline. The headline keeps the full denominator.

**Japanese.** The NIJL Kokusho Database is the first catalogue outside Europe that passes USTC's tests: complete in intent, one row per work, with printed copies distinguished from manuscripts. From a stratified sample of 8,900 of its detail records, we estimate 7,929 works [7,630–8,229] with a printed copy or printing date in 1400–1700, nearly all from the 1600s. Of 997 sampled works, two Sonnet reads disagreed on 1.01%, and Opus checked every flag. 4.30% [3.08–5.56] of the frame, about 341 works, have a complete or substantial English translation of a work composed in Japan. The share is 8.24% for works in Japanese and 1.59% for kanbun. Most of the translated works are medieval texts in their first printings: Nō plays, otogizōshi, Zen and Pure Land writings. The units are not quite the European ones. NIJL rows are already works. The share is not capture-adjusted, and both reads were the same model, so it may be low. NIJL also lists what survives in Japanese collections, so ephemera are almost absent (9 of 997). The fair comparison is therefore the last column above, where Japan sits with French rather than three times above every European language.

The share with a complete modern English translation (published 1900 or later) is smaller. The tiers were measured in a different unit (graph works, newspaper issues in the frames, no split correction; Latin as a share of all window clusters), so we give them in a separate table:

| origin N, unit of the tier study | any English | complete | modern complete |
|---|---|---|---|
| German | 0.95% [0.30–1.92] | 0.78% [0.20–1.54] | 0.78% [0.20–1.55] |
| French | 2.86% [1.84–3.98] | 2.55% [1.63–3.57] | 0.71% [0.20–1.22] |
| Italian | 1.74% [0.92–2.55] | 1.63% [0.92–2.45] | 0.82% [0.31–1.43] |
| Spanish | 1.56% [0.80–2.43] | 1.34% [0.70–2.08] | 0.72% [0.20–1.33] |
| Dutch | 1.10% [0.43–1.95] | 1.10% [0.50–1.92] | 0.20% [0.00–0.50] |
| Latin (June sample) | 5.26% [3.72–6.92] | 2.96% [1.92–4.16] | 1.90% [1.12–2.81] |
| Chinese | 2.79% [1.92–4.03] | 2.55% [1.73–3.74] | 2.34% [1.57–3.49] |

*Complete* is close to *any English* except in Latin, where partial English translations are common. Between *complete* and *modern complete* the difference is older translations: in French and Dutch a complete modern translation exists for only about a quarter and a fifth of the works that are in English at all. The Latin row comes from the June sample, whose verdicts §4.2.1 found too generous; we did not re-tier the November sample.


### 4.5 What could change the headline

The interval in §4.4 covers sampling, capture–recapture and the split factor. The table below changes one of the other inputs at a time and recomputes the six-language count.

| what changes | direction | six-language count | share |
|---|---|---|---|
| as reported (§4.4) | | 8,932 | 1.32% |
| Latin: the November probe scaled up (§4.2.1) | up | 9,661 | 1.43% |
| vernaculars: misses at the recall test's upper bound (about 30 per 79 found, §7) | up | 10,711 | 1.58% |
| both of these | up | 11,440 | 1.69% |
| model verdicts: if 10% of confirmed translations were wrong | down | 8,039 | 1.19% |
| translations no online index lists: seven found in 1,200, each corrected for WorldCat's recall on its form (§7) | up | 13,175 | 1.94% |
| the same, at the 95% bound (§7) | up | 24,690 | 3.64% |

Three further inputs move the count by amounts we did not measure. Leaving collected works out of the denominator probably lowers it (§2.2). The split correction uses a floor on the number of records per work, so the corrected counts are upper bounds (§2.4). Latin outside the 1480–1620 window was extrapolated at the window's rate, which may be too high or too low (§7).

The last two rows need a plain reading. A first probe, of journal indexes, found no hidden translation in 225 works but only 13 of 45 translations already known. At its 95% bound it could not rule out hidden translations of up to 9.47% of the works every instrument called untranslated, which would have put the share near 11%, close to the "roughly 90% untranslated" this paper set out to test. Two probes of WorldCat then searched 1,200 such works, 200 in each of the six languages, mixed with 110 translations already known (§7). Every record WorldCat returned was screened twice, the second time with its full catalogue entry (§7). WorldCat found 82 of the 110, and among the 1,200 it found seven hidden translations of works written in their own language. Weighted by each language's share of the frame (Latin, with none found in 200, is 39% of it), that is 0.38% of the works every instrument called untranslated. Six of the seven are printed inside another book (a royal edict, a royal declaration, a book on Japanese martyrs, a modern selection, an anthology, a recording's booklet), and WorldCat found only 16 of the 31 known translations printed that way, against 64 of 77 published on their own. Each find is therefore corrected by WorldCat's recall for its own form and language group (Latin, where recall is lowest, or the vernaculars). The point estimate is then 0.63%, which adds about 4,200 works and puts the share at 1.94%. The 95% bound is 2.36%, which puts the share at 3.64%, about a third of what the 90% figure would need. With one screen, as in the previous draft, the figures were 0.43% and 2.23%. The correction assumes that, within a form and language group, WorldCat finds hidden translations as often as it found the known ones, and it counts an uncertain verdict as not found. If hidden ones are harder to find, the true figures are higher. If every one of the 15 uncertain verdicts in these languages were a find printed inside another book, the bound would be 5.79% and the share 7.03%. Three of the seven are excerpts (one sermon, a few poems, one madrigal's text), which the headline would not count, so in that respect the rows lean high, and so does the count the rate is applied to, which holds every work in the frame not found translated, not only those every instrument called untranslated. The first WorldCat probe, on 200 works and using the recall of both probes together, had put the share at 5.90% at the bound; the larger sample, screened twice and corrected by form, brings it to about 3.6%. The bound is still the widest row in the table.

---

## 5. The pace

**Method.** Six model agents went through the lists of publishers and series that bring out translations (I Tatti, Dumbarton Oaks, Loeb, the Other Voice, the Collected Works of Erasmus, MRTS, Brill, Hackett, the Library of Chinese Classics and others) without seeing the samples. This gave a list of 903 titles in the seven languages, which we call the series list. A title counts if it is the first English translation, complete or substantial, of an origin-N work in the frame, published 1980–2025. The random samples then supply the recent first translations the series list misses, each weighted to its frame (a difference estimator). The rate is the number of series-list works plus the weighted sample translations not on the list, divided by 46 years.

For Latin, the estimator counts the June 1,000 once, as a census of themselves, and expands the 2,000 November clusters to the rest of the window; the June works keep their June verdicts. The years to finish are the untranslated stock divided by the rate, with the stock in the rate's own unit. For Latin this is the untranslated Renaissance works on the Opus-checked verdicts (112,077). For the vernaculars it is the graph works without newspaper issues, less the N translations of §4.1 (432,062), since the vernacular rate is counted in graph works on the same frames.

| stratum | estimate | first English translations a year, 1980–2025 [95%] | years to translate the rest [95%] |
|---|---|---|---|
| Renaissance Latin (window 1480–1620) | first (June 1,000) | 22.6 [9.6–39.5] | |
| | **revised (June 1,000 + 2,000 November)** | **14.9 [7.4–24.2]** | **7,506 [4,637–15,080]** |
| five vernaculars (graph works) | first | 26.5 [11.2–44.3] | |
| | revised | 31.9 [16.7–49.8] | 13,534 [8,684–25,922] |
| Chinese, whole *Zongmu* | first | 3.8 [2.3–5.6] | 2,592 [1,768–4,377] |

![Figure 4](figures/fig4-pace.svg)

Renaissance Latin gains about 15 new first translations a year, which leaves about 7,500 years for the rest. The larger sample nearly halved the width of the interval (29.9 → 16.7 a year). The revised estimate also reports a fixed-weight average of the two estimates (16.9 [10.1–24.6]); we do not use it, because both estimates contain the same June works.

What counts as a recent first translation matters. The rule admits any first English translation of the work, complete or substantial, wherever it was printed. Some of the November finds are short works translated inside a larger book: a one-sheet riddle in a 2015 monograph, and More's letter to Brixius printed as an appendix to the Yale *Complete Works*. They meet the rule, but a reader might not count them. Removing those two, and one whose first-edition year is unconfirmed, lowers the Latin rate to 10.5 a year, because each November work stands for 82 window clusters. In the vernaculars, removing a libretto printed in a CD booklet with an unnamed translator lowers 31.9 to 30.6.

The series lists miss most of the Latin pace. In the first estimate the series list held 0.8% [0.0–3.0] of the recent translations found in the Latin sample; with the November finds added, 13.2%. Obscure Renaissance works get their first English translation outside the I Tatti Renaissance Library, the Collected Works of Erasmus and the other series, which is also why a count of catalogued translations by year understates the pace. Works printed only inside a collected *Opera* (Petrarch's *Invectives*, Manetti's *Lives*) have no record of their own, so the series list misses those too; the sample term corrects for this.

The vernacular rate, about 30 a year, did not get narrower. Only 4 new recent translations turned up among 993 decidable works, so the interval still depends on a handful of heavily weighted works. The rate is counted in graph works, without the split correction; with it, both the rate and the stock would shrink, the rate more (§2.4). The revised estimate divided by 540,271, which includes newspaper issues; on the frame without issues, which is the one the rate is measured on, the years are 13,534.

For Chinese there is no measurable pace for 1368–1700: neither the series list nor the sample holds a translated work composed in that period. The 3.8 a year is for the whole *Zongmu*, almost all of it pre-Ming classics. 16 of the 27 sampled translations first appeared in 1989 or later, six since 2020.

For earlier periods we have the vernacular N works (weighted to frame, not capture-adjusted): 16.6 [11.9–21.9] a year before 1700, 5.0 [1.8–8.9] in 1700–1899, 8.6 [1.5–17.6] in 1900–1979 and 31.8 [14.5–52.4] since 1980. Six in ten vernacular works in English were translated before 1700. The estimate since 1980 is the highest of any period, but its interval overlaps the pre-1700 one, it rests on 13 positives since 2000, and English translations made before 1700 have had longer to be lost. We therefore do not claim that the modern pace is higher.

If the rate grew by 3% a year indefinitely, Renaissance Latin would finish in about 183 years; at 5%, about 122. Neither is a forecast. Totals by decade swing by hundreds on single sampled works, so they cannot show a trend.

---

## 6. The translation network: what "the original" means

To see where these literatures stood in the traffic between languages, we built a translation network from the USTC: 16,164 source→target relations among editions printed 1450–1700, 11,977 matched across editions of one work and 4,187 from title-page statements alone. The second build checked every edition's language label against its title (4,688 editions moved to another version of their work), and took the language of composition as the original for authors who died before 1450.

Claude Opus checked fresh random draws of relations, one reading each. The match and its direction were both right for 79 of 89 decidable relations, 88.8% [80.5–93.8], across the network, and for 57 of 81, 70.4% [59.7–79.2], in a separate draw from the vernacular→Latin flow. In the two draws, 11 and 19 of the 100 drawn were unsure, mostly Latin and vernacular issues of the same year, and they are left out of n. The network found 36 of 49 known vernacular→Latin translations, with the right direction. The weighting below uses precision only, not recall, and every flow other than vernacular→Latin is weighted by the precision for the whole network.

![Figure 5](figures/fig5-flows.svg)

Figure 5 weights each flow by the precision measured for its kind of evidence. Latin is the largest source language: Latin→German, Latin→French and Latin→Italian are the three largest flows. Into English, the largest source is French.

Of all relations, 2,123 (13.1%) run from a vernacular into Latin; weighted by that flow's own precision, 10.6%. An earlier build of the network gave 14.3%, and that figure is withdrawn. As a share of the translations made from a vernacular, those into Latin fall from 49.3% in 1500–24 to 13.5% in 1675–99 (raw), or 42.8% to 11.0% weighted. The number of translations into Latin still peaks in 1600–24. Latin remained a target language to the end of the period; its share of the traffic fell (Figure 6). The weighting assumes that precision is the same in every period, which we did not measure.

![Figure 6](figures/fig6-vernacular-into-latin.svg)

The median gap from an original's first edition to its translation's is 9 years (p25 2, p75 28; 10,019 matched relations with a non-negative lag). In the other matched relations the translation is dated before its original. Some of these are lost or uncatalogued first editions, as with Drebbel; in others the rule that takes the earliest edition as the original picked the wrong direction. We did not measure how many are of each kind, so the lag figures describe only the relations whose dates agree with their direction.

For the census, the network shows that about one translation in ten in this period went from a vernacular into Latin. A work like Drebbel's has a Latin version in the Latin frame and a Dutch original in the Dutch frame. The origin tag keeps it from being counted twice: in the Latin frame its English, if any, counts as V, in the Dutch frame as N.

---

## 7. Limits

**Print only, and only what the USTC holds.** Manuscripts are outside every frame. Lost first editions, like Drebbel's 1604 Haarlem printing, are outside the European frames and mislead the network's earliest-edition rule. Latin outside the 1480–1620 window was not sampled; the 1400–1700 Latin count extrapolates the window's rate.

**The Chinese frame is a canon.** The *Zongmu* is the imperial editors' selection. A wider frame, the national survey of old books (全國古籍普查, 991,408 copy-level records), can only be searched, and it lists copies, not works. The Chinese share is therefore an upper bound for Chinese writing as a whole.

**Translations that no online index lists.** Every instrument here depends on what is online: the two searches use the open web, and the catalogue search reads online catalogues. We probed 225 works that every instrument called untranslated, in OpenAlex and Crossref, by name and title variants, and found **0 confirmed hidden translations** (5 were behind paywalls and unresolved). But on 45 works known to be translated, the same probe found the translation for only **13 (28.9% [17.7–43.4])**. The zero therefore rests on an effective sample of about 65 works, not 225. Corrected for the probe's recall, the hidden rate among works every instrument missed could be as high as 9.47% at the 95% bound. Because each language holds 7 to 36 jointly-negative works for every one found, that bound would allow the hidden translations to be 64% of the found count in Latin, and more in the vernaculars. On that probe alone, the blind spot was unmeasured beyond "none found in 225 with a weak probe". HathiTrust full text, OATD and BASE, which index theses and small-press books best, could not be reached from our server. None of this is inside the intervals of §4, which cover sampling, capture–recapture and splits only; the true count could lie above them. A second, smaller check used a library discovery catalogue (TU Delft's WorldCat Discovery, searched worldwide in English-language records, which adds WorldCat and an index of articles and chapters). We stopped it after 30 of a planned 60 works, when the site twice asked us to prove we were human. Of 10 works known to be translated, it found the English for 5 (6 if a complete modern edition of a composer's motets counts), so its recall, 50% [24–76], is about twice the journal probe's. Of 20 works every instrument had called untranslated, it found English for none composed in their language. It did find one translation every instrument had missed: the French issue of the papal bull *Cum occasione* (1653), which is a translation from Latin (origin V) and whose English sits in two source readers and the appendix of a 2019 monograph. The sample is too small to narrow the bound, but it points to where hidden translations are likely to be: inside anthologies, source readers and appendices, catalogued under the book's title and not the work's.

A third check put the same 225 works and the same 45 known translations through the WorldCat Search API, with a key from TU Delft Library: 767 queries by author, original title and English title, limited to English-language records. The 270 works were shuffled together and judged without their labels, by the same two steps as the journal probe. It found the English for **29 of the 45 (64.4% [49.8–76.8])**, and the two probes together found **34 of 45 (75.6% [61.3–85.8])**. Among the 225 it found English for three. One is a translation, missed by every instrument, of a work written in its own language: the Dutch *De tien vermakelikheden des houwelyks* (1678) exists complete in English as *The Ten Pleasures of Marriage* (London, 1682), catalogued only under its English title. One is the French issue of *Cum occasione* again (origin V). One is a German version of a tract by George Fox, where the English is the original (origin E). None of the 100 Latin works had a confirmed translation, and five works in all stayed uncertain. So the blind spot is not empty: for origin N it holds **1 of 225 (0.44% [0.1–2.5])**. Corrected for the two probes' recall, that is a point estimate of 0.59% of the works every instrument called untranslated, and 4.03% at the 95% bound, less than half the journal probe's 9.47%. If all three finds are counted, whatever their origin, the bound is 6.27%.

A second WorldCat sample, drawn before the key is switched off, added 1,000 more works every instrument had called untranslated (100 Latin, 175 in each of German, French, Italian and Dutch, and 200 Spanish, which the first sample left out) and the 70 remaining known translations in those languages, none of them in the first sample: 2,911 queries, judged blind in the same way. One French work has a blank title and no author, so nothing could be searched for it; it stays in the sample as a work with no record found. WorldCat found the English for **53 of the 70 (75.7% [64.5–84.2])**. Among the 1,000 it found five: four translations of works written in their own language, and the Latin Vulgate, which is itself a translation (origin V). The four are a French royal tariff of 1695, translated complete inside the English edition of the edict it belongs to; a Spanish relation of miracles at Munebrega (1623), printed in English in 1624 under the title of another work; one sermon of Savonarola's Ruth and Micah cycle, in a modern selection; and a few poems of Antoinette Deshoulières, in an anthology of French women poets. Nine stayed uncertain. For this frame both WorldCat samples are pooled, WorldCat alone for both the recall and the rate (the journal probe was not run on the second sample, so its 34 of 45 stays a first-sample figure), and the 25 Chinese works are left out. WorldCat found **80 of 110 known translations (72.7% [63.7–80.2])**, and the origin-N rate is **5 of 1,200 (0.42% [0.18–0.97])**. The two samples agree: the first gives 1 of 200 with 27 of 40 known translations found, the second 4 of 1,000 with 53 of 70. The pooled sample has 200 works in each language, but Latin is 39% of the frame's untranslated works and Spanish 9%, and the count in §4.5 is the frame's. Weighted by those shares the rate is **0.27% [0.08–0.91]** (Wilson's interval on the weighted sample's effective size of 828). Corrected for WorldCat's recall pooled over all 110, the point estimate is 0.37% and the 95% bound 1.43%; unweighted they are 0.57% and 1.52%.

The pooled recall is the wrong one for these finds. We sorted the 110 known translations by form, from the citations the panels had recorded: published on its own, or printed inside another work (a compilation, collected works, a documents volume, a periodical, a study of the author). Two readers sorted them, one of them blind to WorldCat's results, and agreed on 106 of 110 (kappa 0.91). WorldCat found **63 of 77 (81.8% [71.8–88.8])** of those published on their own and **15 of 31 (48.4% [32.0–65.2])** of those printed inside another work; in Latin, 5 of 14 of the latter. Four of the five hidden finds are of the second kind: the French tariff, the Munebrega relation, the sermon and the poems. Only *The Ten Pleasures of Marriage* is a book of its own. That is where the WorldCat Discovery spot check said hidden translations would be. So each find is divided by WorldCat's recall for its own form and language group (Latin, or the five vernaculars), and the interval comes from a Monte Carlo over Jeffreys posteriors for each language's rate, the form share among the finds and each recall. The point estimate is **0.43%** and the 95% bound **2.23%**. With the blind reader's labels the bound is 2.32%. These are the first screen's figures; the second screen below revises them, and §4.5 uses the revision.

**A second screen.** The first screen saw a work's WorldCat records only as brief entries (title, heading, date) and only up to a fixed length: 24% of the records returned were never shown to it. A translation printed inside another book is the case a brief entry describes worst, since the book is catalogued under its own title. So we fetched the full catalogue record of all 45,279 records the searches had returned (its uniform title, such as "Instruction et confession de foy. English", its contents note, the works it is catalogued as including, its subjects) and screened every record again with a cheaper model (Gemini 3.8 Flash), still blind to which works were known translations. Opus then judged only the records this screen named and the first had not, on works the first had not confirmed: 380 records on 104 works. The second screen kept 86 of the 90 records Opus had confirmed after the first; two of the four it dropped are hidden finds, so the two screens are pooled rather than one replacing the other: a work is found if either screen's record was confirmed. Pooling found two more of the known translations (a passage of Erasmus in his collected works, and *Barnevels Apology*), for **82 of 110 (74.5% [65.7–81.8])**; a third record Opus confirmed is a translation into Scots, not English, and is not counted. Among the 1,200 it found three more candidates. Of these, the French manifesto of the princes of 1617, printed complete inside the English edition of the king's declaration against them, and one madrigal text from Lacorcia's second book (1616), translated in a recording's booklet, hold up; an extract from Vaugelas in an anthology of French texts is counted uncertain, since no page we opened shows that the anthology translates it. Recall by form is now **64 of 77 (83.1% [73.2–89.9])** on their own and **16 of 31 (51.6% [34.8–68.0])** inside another work; in Latin, 6 of 14 of the latter. Six of the seven finds are of the second kind. The point estimate is **0.63%** and the 95% bound **2.36%**; §4.5 uses these. With the blind reader's labels the bound is 2.53%. The second screen used about 1% of a week's Gemini subscription quota and 104 Opus calls.

Three cautions apply. The correction assumes that, within a form and language group, WorldCat finds hidden translations as often as it found the known ones. The known ones are those the web searches had already found, so hidden ones may be harder still and the true rate higher. The uncertain works (three in the first sample's frame languages, nine in the second, after the first screen; 15 after both) are counted as not found, and so is the French work that could not be searched. Counting all 15 as finds, each printed inside another work, the bound would be 5.79%. And seven finds are few: none of the 200 Latin works had one, which is what pulls the weighted rate below the unweighted, and the form share among hidden translations rests on these seven. Three of the seven are excerpts, which the headline would not count; counting only complete or substantial translations, the bound is 1.88%.

**What the catalogue search adds.** The catalogue search added 13 translations both web searches missed, out of roughly 540 positives, and the three-source shares sit inside the two-source intervals in every language (German 4.14% → 4.62%, Latin 16.76% → 16.48%). But the catalogue is not independent of the web searches: a term for their dependence enters the best model in four of the five vernaculars and in the Latin unmatched stratum. The translations that catalogues hold are the well-documented ones the web searches also find. The vernacular recall test found 0 missed N translations in 500 both-negative works [0–0.76%]. The three misses it did find were 17th-century English versions catalogued under an English title with no link to the original (two E, one V). At its upper bound, applied to the roughly 3,900 both-negative works in the five samples, the test still allows about 30 missed N works against 79 found. And the repeat search was run by Gemini (by Sonnet only for French), the weaker of the two.

**Model verdicts.** Every verdict was made by a model. Opus read each work once, with the source open and the earlier verdicts in view, so it may have been anchored on them. Its agreement with the other instruments is in §3; its errors have not been measured against a human reader. A blind human reading of at least 100 positives and 100 negatives, stratified by language, with sensitivity and specificity carried into the intervals, would settle this. The Index Translationum, the usual reference, holds only 53.8% of the Latin works with a 1979–2009 English edition in some other catalogue, so it could not serve as ground truth either.

**Date of composition.** Vernacular N means written in the language, not written 1400–1700. Some N works are medieval works first printed after 1400, and we did not count them. Latin N requires a 15th–17th-century author, which Opus assigns, so vernacular N is the more generous definition. The Chinese 1368–1700 window is by date of composition, while the European frames are by date of printing, so that comparison is not exactly like for like. Opus's dating replaced the June dating only for the works Opus read, which were the positives; a negative could not leave the Renaissance denominator in the same way. An earlier check found that dating disagreements are rare (5 era disagreements in 211).

**Single readings.** The catalogue judge's recall was not measured. The network has one reading per relation. Because the split correction uses a floor on k, corrected translated counts are upper bounds.

---

## 8. What carries over to other literatures

The method needs four things, and any literature with a printed past can supply them.
1. A frame: a catalogue that lists works, or editions that can be grouped into works, with dates. The USTC served for Europe and the *Zongmu* for a Chinese canon. A canon gives an upper bound; a census of print gives a share.
2. Two independent searches on every work, and a third reader that opens the source. One search misses a lot: Gemini's N sensitivity was 0.59. The third reader is there for precision: on Latin it rejected 7 of 32 Renaissance positives in the unmatched stratum and assigned 3 to another origin. A human reading of a stratified subset should in turn check the third reader. We have not done this.
3. An origin tag. Without it, a literature that carried other literatures (Latin for Greek, French for English news, Chinese for Buddhist texts from Sanskrit) is credited with translations of works it did not compose.
4. A split correction. Translated works were reprinted under more titles, so counting records overstates them. Here the correction roughly halved the vernacular count (8,607 graph works to 4,684 works).

The method's main weakness carries over with it. The instruments see only what is online, so a literature whose English translations sit in theses, small presses and print-only journals will look less translated than it is. WorldCat, which found 82 of 110 known translations, found seven such translations in 1,200 works, which puts the effect at about 0.6% of the untranslated works and at most about 2.4%, once WorldCat's lower recall on translations printed inside other books is allowed for (§7). Full-text indexes of theses and books, which might find what a catalogue of titles cannot, are the next measurement to make.

Across the seven literatures the translated share is in the low single digits. In each it is concentrated in the oldest and most canonical layer: the 1500s in the vernaculars, the classics among printed Latin (13.75% of window clusters for all origins against 4.03% for Renaissance-composed N, on one sample with one chain of verdicts), and pre-Song works in the *Zongmu* (30.6%). None of the 564 sampled Ming and early Qing works is in English.

---

## 9. Data and code

The dataset gives, for every sampled work, each instrument's verdict, the Opus verdict, the origin, the language of composition, the year of the first English translation, the translation type, the split values k and m, and the evidence URLs. It is packaged with a datasheet by `scripts/eval/export-census-dataset.mjs` and holds 10,000 works: the 7,000 of the June–November census samples and the 3,000 of the November supplement (2,000 Latin, 1,000 vernacular), with the estimator outputs. USTC titles, authors and imprints are left out; USTC record numbers are kept. A Zenodo deposit is prepared but not yet published.

The studies behind this paper are tracked as issues in the Source Library repository: the vernacular census (#783), the Chinese census (#784), the catalogue search (#785), the vernacular split study (#786), the first pace estimate (#787), the tier and blind-spot study (#831), the November Latin and pace supplement (#832), and the translation network (#889, rebuilt in #937). Estimators: `translation-share-two-instrument.mjs`, `siku-census-estimate.mjs`, `catalogue-instrument-785/cr_fit.py`, `translation-gap-g-831/tables.py`, `pace-capture-recapture.mjs`, `pace-supplement-estimate.mjs`, and this paper's `scripts/analysis/translation-gap-paper-954/` (the Latin re-scoring, the split factor on the vernacular positives, the combined table and the pace in the paper's units). The network is in `scripts/analysis/eval-data/translation-network-937/`.

Every number in this paper is paired with the file it comes from in `ledger.json`, beside the draft; `node paper/verify-ledger.mjs docs/translation-gap-census-paper/ledger.json` checks that each figure is still in the paper and still in its record. The figures are drawn by `make-figures.py` from committed files. One adversarial review of the previous draft raised 32 points; each point and how it was handled is in `review-notes.md`.

All runs only measured. No paid model API was used for the reads, and nothing was written to any production database.


---

## References

Barker, S. K., and Brenda M. Hosington, eds. 2013. *Renaissance Cultural Crossroads: Translation, Print and Culture in Britain, 1473–1640*. Leiden: Brill.

Bruni, Flavia, and Andrew Pettegree, eds. 2016. *Lost Books: Reconstructing the Print World of Pre-Industrial Europe*. Leiden: Brill. https://doi.org/10.1163/9789004311824

Burke, Peter. 2007. "Translations into Latin in Early Modern Europe." In Burke and Hsia 2007, 65–80. https://doi.org/10.1017/CBO9780511497193.005

Burke, Peter, and R. Po-chia Hsia, eds. 2007. *Cultural Translation in Early Modern Europe*. Cambridge: Cambridge University Press.

Chapman, D. G. 1951. "Some Properties of the Hypergeometric Distribution with Applications to Zoological Sample Censuses." *University of California Publications in Statistics* 1 (7): 131–60.

Demetriou, Tania, and Rowan Tomlinson, eds. 2015. *The Culture of Translation in Early Modern England and France, 1500–1660*. Basingstoke: Palgrave Macmillan. https://doi.org/10.1057/9781137401496

Fienberg, Stephen E. 1972. "The Multiple Recapture Census for Closed Populations and Incomplete 2^k Contingency Tables." *Biometrika* 59 (3): 591–603. https://doi.org/10.1093/biomet/59.3.591

Gilardi, Fabrizio, Meysam Alizadeh, and Maël Kubli. 2023. "ChatGPT Outperforms Crowd Workers for Text-Annotation Tasks." *Proceedings of the National Academy of Sciences* 120 (30): e2305016120. https://doi.org/10.1073/pnas.2305016120

Heilbron, Johan. 1999. "Towards a Sociology of Translation: Book Translations as a Cultural World-System." *European Journal of Social Theory* 2 (4): 429–44. https://doi.org/10.1177/136843199002004002

International Working Group for Disease Monitoring and Forecasting. 1995. "Capture-Recapture and Multiple-Record Systems Estimation I: History and Theoretical Development." *American Journal of Epidemiology* 142 (10). https://doi.org/10.1093/oxfordjournals.aje.a117558

Kestemont, Mike, Folgert Karsdorp, Elisabeth de Bruijn, Matthew Driscoll, Katarzyna A. Kapitan, Pádraig Ó Macháin, Daniel Sawyer, Remco Sleiderink, and Anne Chao. 2022. "Forgotten Books: The Application of Unseen Species Models to the Survival of Culture." *Science* 375 (6582): 765–69. https://doi.org/10.1126/science.abl7655

Moretti, Franco. 2000. "Conjectures on World Literature." *New Left Review* 1 (January–February): 54–68.

Pym, Anthony, and Grzegorz Chrupała. 2005. "The Quantitative Analysis of Translation Flows in the Age of an International Language." *Benjamins Translation Library* 58: 27–38. https://doi.org/10.1075/btl.58.03pym

Reid, Joshua. n.d. "The Enchantments of Circe: Translation Studies and the English Renaissance." *The Spenser Review* 44.1. https://www.english.cam.ac.uk/spenseronline/review/item/44.1.6/

Rogan, Walter J., and Beth Gladen. 1978. "Estimating Prevalence from the Results of a Screening Test." *American Journal of Epidemiology* 107 (1): 71–76. https://doi.org/10.1093/oxfordjournals.aje.a112510

UCLA Newsroom. c. 2011–12. "Students to Study Little-Known Scholarly Language of the Renaissance." http://newsroom.ucla.edu/stories/learning-the-little-known-language-229883 (no longer served at this address).

Ziems, Caleb, William Held, Omar Shaikh, Jiaao Chen, Zhehao Zhang, and Diyi Yang. 2024. "Can Large Language Models Transform Computational Social Science?" *Computational Linguistics* 50 (1): 237–91. https://doi.org/10.1162/coli_a_00502

---

## Notes

¹ Newspaper titles (four-word title key / three-word key): German 2,411 / 1,714 from 69,646 issues; French 2,271 / 1,658 from 17,599; Dutch 1,768 / 1,281 from 20,958. The Italian and Spanish frames hold 1 and 5 issues.

² The frame without newspaper issues, times the works factor m/k measured on the sampled works in each language that are not newspaper issues.

---

## Appendix. Each measure: what is counted, over what, its strength and its limit

| measure | numerator | denominator | strength | limit |
|---|---|---|---|---|
| N share, vernacular | works composed in the language with an English translation (Opus-confirmed, capture-adjusted, split-corrected) | works in the work graph with a USTC edition first printed 1400–1700, newspaper issues out, split-corrected | two searches on all 1,000, Opus on every positive; recall test 0/500 for N | split factor rests on 8–28 positives; capture–recapture assumes independence; no human check |
| N share, Latin | works by a 15th–17th-century author, composed in Latin, with an English translation (Opus-checked) | all Latin works in the 1480–1620 window (clusters corrected to works) | 2,000 clusters, simple random; Opus opened every positive | one full search, a second on the positives and 189 negatives; not recall-adjusted; 1400–1700 is extrapolated; no human check |
| N share, Chinese | *Zongmu* works with a complete or substantial English translation | the 10,254 *Zongmu* entries | two searches on all, Opus on 77; recall test 0/200 | a canon, not a census |
| tiers | complete; complete and published 1900 or later | as above | type read by Opus for every positive | Latin tier read on the June sample only |
| pace | first English translations 1980–2025, origin N, complete or substantial, wherever printed, one per work | 46 years | series list plus a sample correction for what it misses | vernacular interval did not narrow and is in graph works; Latin limited to the window; three Latin works move the rate by a third |
| network share | relations from a vernacular into Latin | all relations, or relations from a vernacular | 16,164 relations; precision measured on fresh draws | precision assumed constant by period; one reading per relation |
| blind spot | hidden English translations among works every instrument missed | 1,200 probed in the six languages; 325 Chinese in a separate probe (§4.3) | WorldCat, with open indexes on the first 225; Opus confirms | WorldCat recall 74.5% (82 of 110), 51.6% on translations inside other works, each record screened twice; seven found, six of them inside other works; bound 2.36% |
