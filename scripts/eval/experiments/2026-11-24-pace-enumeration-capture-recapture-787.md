---
stage: metadata
measure: [judged, agreement]
languages: [la, de, fr, it, es, nl, zh]
scripts: [Latn, Hani]
canons: []
n_books: 903
n_pages: null
verdict: "Pace of first English translations, 1980–2025, from a 903-row series enumeration (E) plus the #783/#784/§5 sample recents for what E misses (difference estimator). Renaissance Latin (window 1480–1620): 22.6 works a year [9.6–39.5]; at that rate the 105,616 untranslated works take 4,668 years [2,673–10,971]. The five vernaculars: 26.5 a year [12.0–44.5] against an upper-bound 540,271 untranslated. Whole Siku Zongmu: 3.8 a year [2.3–5.6], 2,592 years [1,768–4,377]; Ming–early Qing works first Englished 1980–2025: 0 in E and 0 in the sample. E sees only 0.8% [0–3.0] of the Latin pace: the sample term carries the estimate, so the interval stays wide. 2026-11-24."
status: informational
feeds: figure
decision: "No write. §5.9 of the gap paper can cite 22.6 a year [9.6–39.5] for Renaissance Latin (it had 23–52 from 18 works) and keep 'thousands of years'. The publisher series are not where recent first translations of obscure Latin works appear; enumerating them does not narrow the interval."
superseded_by: null
issue: [787, 782]
---
## 2026-11-24 · How many first English translations of 1400–1700 works appear each year? Series enumeration + capture–recapture (#787)
<!-- PRIOR ART: translation-gap-paper §5.9 (pace from 18 sample works, catalogue capture; this replaces its deferred 3,900-work Latin supplement); scripts/eval/experiments/2026-11-23-chinese-siku-translation-census-784.md and the #783 vernacular share run (the sample recents and frames reused here, verdicts not re-judged); translation_catalogs (Index Translationum rows, the matcher's catalogue: not an independent list, so not used as E); gap-validation-cli-adjudicate.mjs (grounded CLI judge whose recipe pace-enumeration-check.mjs follows, but it judges frame works, not translation rows). -->

Part of #782.

**Question.** How many works first printed 1400–1700 get their first English translation each year, and how long would the untranslated rest take at that rate? §5.9 measured the Latin pace from 18 works found by random sampling: 23–52 a year. This run counts translations directly from publisher and series lists, and uses the samples only to estimate what the lists miss. It is a measurement only. Nothing was written to Mongo, Supabase, `translation_catalogs` or any store a cron reads. The cost was $0 marginal: subscription CLIs (agy, Claude), keyless public pages, no Gemini API.

**Enumeration (E).** Six agents read the publisher and series lists without seeing the sample, and recorded a listing URL for every row. The lists: ITRL, DOML, Loeb, the Other Voice (Chicago and Toronto), CWE (62 of ~90 volumes), MRTS/ACMRS, CRRS, Classics of Western Spirituality, Brill, Bloomsbury Neo-Latin, Hackett, Cambridge Texts, Aris & Phillips Hispanic Classics, the German Library, the Da Ponte Italian Library, the Library of Chinese Classics (72 of ~110), and Columbia's Translations from the Asian Classics. That gave 930 rows (#787 progress 1). 903 are in the seven languages studied here; the other 27 were dropped. Each row was linked to a frame work: a USTC edition cluster 1400–1700 (read-only from Supabase), or a Zongmu entry for Chinese.

**Verdicts.** agy (Gemini 3.8 Flash CLI with web search) read all 903 rows and Opus read 406 of them: every row agy counted, the 3 that agy failed on, every origin-N row with no first-English answer, and a seeded 15% of the rest. Where Opus read a row, its verdict is final. A row is **counted** if it meets all of these:
- origin N;
- complete or substantial;
- the first English translation;
- first-English year 1980–2025;
- linked to a frame work;
- for Latin, a Renaissance/early-modern composition.

The count runs one event per work.

| stratum | rows | counted rows | counted works |
|---|---|---|---|
| latin (1480–1620) | 289 | 101 | 82 |
| latin outside window | 135 | 16 | — (not used) |
| vernacular | 352 | 83 | 76 |
| chinese | 127 | 12 | 12 |

The two engines agree on 371 of the 403 rows both read (194 counted by both, 177 by neither). agy counted 14 that Opus did not, and Opus counted 18 that agy did not. Opus overturned 14 of the 208 rows agy counted (6.7%). Opus counted 9 of the 85 seeded agy-rejects (10.6%), so the ~500 rows only agy read undercount E. That does not bias the estimate below: a recent translation that E misses is added back by the sample term. It only widens the interval. I spot-checked 10 counted rows (Erasmus CWE ×4, Marullus 2012, Kinney's *Qianfu lun* 2025, Cutter's Cao Zhi 2021, Fusek's *Huajian ji* 1982, Adler's Zhu Xi *Yijing* 2020) and found no earlier complete English translation for any of them.

**Recapture set.** These are the sample-found works first Englished 1980–2025, drawn from the frames with known weights:
- Latin: 18 (11 in §5's matched stratum, 7 in its gap stratum);
- vernaculars: 14 (#783);
- Chinese: 17 from the whole Zongmu (#784). None of them falls in the Ming–early Qing window (0/564).

Each was hand-matched against E. A sample unit counts as covered only if E *counted* the row it matches. One case fails that test: Huainanzi (ZH0605 ↔ E0100). Opus took Morgan's 1934 selection as the prior translation, while #784 counted Major et al. 2010 as the first complete one.

**Estimator.** Rate = |E counted| + Σ w·(sample recents not covered by E), divided by 46 years. Intervals come from a 5,000-replicate bootstrap within substrata, using the shared `makeRng` from `scripts/eval/lib/paired-stats.mjs`. Lincoln–Petersen is shown as a check.

| stratum | E works | sample recents (covered) | coverage of E | per year [95%] | sample-only /yr | LP total | untranslated | years to finish [95%] | scenario: rate +3%/yr | +5%/yr |
|---|---|---|---|---|---|---|---|---|---|---|
| Latin 1480–1620 | 82 | 18 (3) | 0.8% [0.0–3.0] | **22.6** [9.6–39.5] | 21.0 | 10,075 | 105,616 | **4,668** [2,673–10,971] | 167 | 112 |
| vernaculars (de fr it es nl) | 76 | 14 (3) | 22.0% [0.0–48.8] | **26.5** [12.0–44.5] | 31.8 | 346 | ≤540,271 | **20,414** [12,128–44,949] | 217 | 142 |
| Chinese (whole Zongmu) | 12 | 17 (1) | 5.9% [0.0–20.0] | **3.8** [2.3–5.6] | 3.8 | 204 | 9,968 | **2,592** [1,768–4,377] | 148 | 100 |

The two scenario columns are **scenarios**, not forecasts. Each assumes the current rate compounds at 3% or 5% a year, indefinitely.

**What it shows.**
- **Latin: the lists barely see the pace.** All 3 covered Latin units are in §5's small matched stratum (weight ~22 per unit). None of the 7 gap-stratum recents (weight ~227 per unit) is in any series list. The obscure Renaissance works that get a first translation do so outside ITRL, CWE and the other series. The estimate is therefore almost all sample term. 22.6 a year sits at the bottom of §5.9's 23–52. The 95% interval is [9.6–39.5], and LP (10,075 total) is useless at 0.8% coverage. The years-to-finish range, 2,673–10,971, agrees with §5.9's "thousands of years".
- **Vernaculars: the lists see about a fifth.** Coverage is better (22%), mostly Italian and French (E: it 41, fr 20, de 6, es 6, nl 3). The denominator is an upper bound: it includes vernacular editions of works composed in other languages.
- **Chinese: no measurable pace for the window.** E holds 0 works composed 1368–1700, and so does the sample. The 3.8 a year is for the whole Zongmu, almost all pre-Ming classics.
- **The decade split is noise.** For Latin, E alone gives 1980s 12 · 1990s 20 · 2000s 23 · 2010s 19 · 2020s 8. The sample-weighted totals swing by hundreds on single units (2010s: 19, 2000s: 487). Don't quote a trend by decade.

**Caveats.**
- CWE (62 of ~90 volumes) and the Library of Chinese Classics (72 of ~110) were only partly listed.
- Index Translationum is offline. Its Latin rows survive in `translation_catalogs`, but that is the matcher's own catalogue, not an independent list.
- Humanistica Lovaniensia and the Neo-Latin News bibliography were not reached: no machine-readable list.
- The 46-year window counts first-English years 1980–2025. The 2025 volumes may not all be in the lists yet.
- The Latin result covers the 1480–1620 window only.

**Files.**
- `scripts/analysis/eval-data/pace-enumeration-787.jsonl`: 903 rows with both engines' verdicts, links and evidence URLs.
- `scripts/analysis/eval-data/pace-enumeration-787-recapture.json`: the recapture set, weights and matches.
- `scripts/analysis/pace-enumeration-check.mjs`: build / cands / judge / export.
- `scripts/analysis/pace-capture-recapture.mjs`: the estimator; `--json` for the full output.
