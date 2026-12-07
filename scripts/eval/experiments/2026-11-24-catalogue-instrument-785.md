---
stage: metadata
measure: [judged, agreement]
languages: [de, fr, it, es, nl, la, zh]
scripts: [Latn, Hani]
canons: []
n_books: 6997
n_pages: null
verdict: "A third, catalogue-only instrument (HathiTrust, LoC, Open Library, Wikidata, translation_catalogs; no web search, no model knowledge) moves the share-ever-translated by at most 0.5 points from the two-source figure in every language: German 4.14% → 4.62% [2.49–8.04], French 9.07 → 9.14 [7.19–13.82], Italian 4.45 → 4.74 [3.30–6.64], Spanish 3.59 → 4.06 [2.75–5.68], Dutch 11.07 → 11.43 [8.20–16.49], Latin 16.76 → 16.48 [13.49–20.95], Chinese 2.79 → 2.77 (upper bound unbounded). The catalogues hold 25–56% of the vernacular positives and added 13 confirmed translations both web reads missed (8 Latin). Index Translationum holds 49 of 90 Latin works with a 1979–2009 English edition elsewhere (53.8% weighted). 2026-11-24."
status: informational
feeds: figure
decision: "No write. The #782 table can carry the three-source figure beside the two-source one; they agree within the two-source intervals, so the web instruments' shared blind spot is small next to sampling error."
superseded_by: null
issue: [785, 782]
---
## 2026-11-24 · Does a catalogue instrument with no web search change the share-ever-translated? (#785)
<!-- PRIOR ART: scripts/analysis/translation-share-two-instrument.mjs (#783, PR #807: the two-source Chapman figure and the per-work rows this run re-uses); scripts/analysis/gap-validation-cli-adjudicate.mjs (the agy/claude -p call shape); scripts/translation-layer/03-* (a Latin-only deterministic title scorer against translation_catalogs, no per-record ids); 2026-11-23-chinese-siku-translation-census-784.md and 2026-11-03-german-translation-share-n1000.md (the samples). No three-source capture-recapture existed in the repo (git grep log-linear / loglinear). -->

Part D of #782. Measurement only. Nothing was written to Mongo, Supabase, `translation_catalogs` or any store a cron reads. The cost was $0 marginal: keyless public APIs, agy (subscription) for the judge, and Claude Opus (subscription) for the checks.

**Why.** #783 and #784 read every sampled work with two instruments, Gemini (agy, grounded search) and Claude, and both search the open web. Their misses are correlated, so their two-source Chapman figure undercounts what both missed. A third instrument that never touches web search breaks part of that correlation.

**Sample.** Every work read by those instruments: 6,997 works. That is 1,000 each in German, French, Italian, Spanish and Dutch (#783; the frames and verdicts of PR #807), 1,000 Chinese (#784, Siku Zongmu), and the Latin n=1,000 (#2684, two strata: 300 of the 6,744 works with a `translation_catalogs` title match, and 700 of the 158,737 without one). No new sample was drawn. `build_sample.py` re-ran the #783 estimator with a row dump and reproduced its 275 positives.

**Instrument 3: catalogue lookup.** For each work, the English-language records found by author (with the LC name-authority variants from id.loc.gov) and by title keywords in:
- **HathiTrust:** the full hathifile (`hathi_full_20261101`), filtered to 4,983,574 English bib records, matched locally.
- **Library of Congress:** the id.loc.gov BIBFRAME works search. The LoC SRU endpoint took about 4 s a query and kept resetting, so it was abandoned after 100 works.
- **Open Library:** the search API, `language:eng`.
- **`translation_catalogs`** (read-only dump, 23,333 rows): Index Translationum (`unesco_master` 7,542 + `extended_unesco_index_translationum` 3,191, all Latin-source), LoC MARC, Open Library and Hathi Latin rows, and the Loeb, I Tatti, Brill, Penguin, Hackett and other series lists. The 804 rows whose provenance is a model or the web were excluded.
- **The staged #7769 Wikidata P629 rows** from earthai-l7a (4,564).
- **WorldCat: not used.** No OCLC WSKey is available on any box, and no free route exists.

Candidates went to a judge: agy `gemini-3.8-flash-low`, every tool denied (16 attempts in 2,400 works, all `manage_task`, all refused), told to add nothing from its own knowledge. Every match must name a record id from the list. The 14 ids it invented were dropped. 2,400 works had at least one candidate (631 calls including two retries of failed calls, up to 5 works a call); 4,597 had none and count as catalogue negatives. The judge captured 339 works.

**Opus check** (`claude -p --model opus`, WebSearch + WebFetch; it had to open the record pages):
- All 29 judge captures on works the web instruments had called `not_found`. 13 are English translations: 12 through the catalogue record itself, plus G630, whose record was wrong but whose translation the check found anyway. 12 are not translated and 4 are uncertain. The 13 become positives: Latin 8, French 2, and Dutch, Italian and Spanish 1 each.
- A seeded draw of 40 captures on confirmed positives, to measure the judge's precision: a matched record is an English edition of the work in **38 of 40**.
- The 46 captures on `unsure` works (Latin containers, undecided reads) were not read, because they sit outside the tables.

C = a judge capture, and where Opus read the work, at least one record confirmed.

**Estimate** (`cr_fit.py`). Per language, a Poisson log-linear model on the 7 observed cells. All 8 hierarchical models without the three-way term were fitted and ranked by AIC; the saturated pairwise model is selected only if nothing else fits. The interval is a bootstrap over works (2,000 reps) with the model re-selected by AIC in each resample. A profile-likelihood interval for the missed count, given the sample (Cormack 1992), is in the fit file. Latin is fitted within each stratum and pool-weighted. Works the second web instrument never read were left out: 202 German, 30 French (8 positive) and 217 Dutch periodical issues. The two-source figure is #783's Chapman, recomputed on the same rows.

| language | n | positives in a cell | catalogue holds | catalogue only | two-source (Chapman) | AIC-best | missed by all three | three-source share |
|---|---:|---:|---:|---:|---|---|---:|---|
| German | 796 | 28 | 12 (33%) | 0 | 4.14% [2.63–5.95] | [AC,BC] | 8.8 | **4.62% [2.49–8.04]** |
| French | 960 | 79 | 30 (34%) | 2 | 9.07% [7.07–11.22] | [BC,A] | 8.8 | **9.14% [7.19–13.82]** |
| Italian | 979 | 43 | 26 (56%) | 1 | 4.45% [3.13–5.85] | [AC,BC] | 3.4 | **4.74% [3.30–6.64]** |
| Spanish | 994 | 37 | 15 (37%) | 2 | 3.59% [2.47–4.85] | [AB,C] | 3.4 | **4.06% [2.75–5.68]** |
| Dutch | 778 | 70 | 30 (34%) | 1 | 11.07% [8.45–14.37] | [AC,BC] | 18.9 | **11.43% [8.20–16.49]** |
| Latin (pool-weighted) | 846 | 255 | 154 | 7 | 16.76% [13.52–20.46] | [AB,C] / [BC,A] | 2.0 / 6.3 | **16.48% [13.49–20.95]** |
| Chinese | 995 | 27 | 7 (25%) | 0 | 2.79% [1.82–3.96] | [A,B,C] | 0.5 | **2.77% [1.83–unbounded]** |

"Catalogue holds" is the catalogue sensitivity against the three-source N: the catalogue captures divided by that N. The Latin strata are translated 216 / gap 630. Each Latin interval is the pool-weighted sum of the stratum endpoints, so it is conservative.

**Originals only** (`--class N`: the work was composed in the language). Counts are small. The AIC-best model is independence in every vernacular, and the upper bounds are unbounded (more than 2.5% of resamples cannot be fitted). Point estimates against two-source: German 1.08% vs 1.19, French 3.05 vs 2.92, Italian 1.88 vs 1.74, Spanish 1.53 vs 1.56, Dutch 1.35 vs 1.41, Latin 6.33 vs 8.69 (two-source [4.47–21.40]).

**Reading.**
1. **The web instruments' shared blind spot is small.** The catalogues found 13 translations both web reads missed, out of roughly 540 positives. The three-source shares sit inside the two-source intervals everywhere, and they mostly widen the intervals rather than move the points.
2. **The catalogue is not independent of the web reads.** A pairwise term with C (AC or BC) is in the AIC-best model in German, French, Italian, Dutch and the Latin gap stratum. The translations that catalogues hold are the well-documented ones the web reads also find. The log-linear models absorb that, and a three-source independence model would overstate the precision.
3. **The catalogue is the weakest of the three as a finder.** It holds 25–56% of the vernacular positives, against 53–87% for each web read. Its value is that it fails differently, not that it finds more.
4. **Latin's catalogue is not independent of its strata.** The "translated" stratum is defined by a `translation_catalogs` title match, so C there (72%) partly re-measures the stratum definition. Hence the per-stratum fit.

**Index Translationum coverage, 1979–2009** (Latin only: the IT rows held are all Latin-source). Of the Latin works the catalogues show with an English edition dated 1979–2009 in any non-IT record, IT also holds:
- 41 of 75 in the translated stratum: 54.7% [43.4–65.4] (Wilson)
- 8 of 15 in the gap stratum: 53.3% [30.1–75.2]
- weighted: 53.8%

So the instrument people cite misses about half of the English translations of Latin works published in its own window. This is a lower bound on what it misses: an edition that no catalogue here holds cannot count against it.

**`first_translation_attempts`** (the Source Library first-translation (FT) badge searches), on the 149 sampled works that match a Source Library book. Only 20 have any attempt. Taking each book's latest attempt, 9 found a prior translation and 11 found none, and **all 20 agree with the final verdict**. Of the 9: web read A found 6, web read B 9, the catalogue 6, and none was missed by all three. Counting any attempt instead, 12 are "found". The 3 extra are legacy `gemini_verifier` claims (GE174, FR937, IT066) that later fresh searches overturned, and the final verdict also rejects them. As an instrument it is a web search too: its most recent passes are Claude Sonnet, the same family as web read B. It adds nothing here that the web reads did not have.

**Replicated?** No. One judge model and one Opus check per work. The judge's precision was measured (38/40); its recall against a hand reading was not.

**Artifacts:**
- `scripts/analysis/catalogue-instrument-785/` (build_sample, harvest, hathi_filter, dump_tc, match_local, judge, verify, ft_attempts, build_works, cr_fit)
- `scripts/analysis/eval-data/catalogue-matches-785.jsonl.gz`: one row per work, with its A/B/C history, the judge's matches with record ids and record fields, and the Opus check where read
- `scripts/analysis/eval-data/catalogue-instrument-785-fit.json`: every model's AIC, AIC weight and N0, the bootstrap and profile intervals, and the IT and FT tables

Raw harvests are in job scratch on gex45 (`/root/jobs/catalogue-instrument-785`), archived to R2 after 7 days.
