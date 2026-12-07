---
stage: metadata
measure: [judged, agreement]
languages: [de, fr, it, es, nl, la, zh]
scripts: [Latn, Hani]
canons: []
n_books: 6997
n_pages: null
verdict: "Four robustness checks on the share-ever-translated. (1) Latin origin: Opus, with the source opened, puts 39 of 248 Latin web positives in V (English made from a third language), so Latin N falls from 5.99% to 5.26% [3.53–7.15] observed (Chapman 9.29%) and the any-English share does not move. (2) Tiers, N, capture-adjusted: modern complete translations are 0.2–0.8% in the vernaculars, 1.90% in Latin and 2.34% in Chinese. (3) Periodicals: excluding them moves N only through the denominator (German 0.95% to 1.39%, Dutch 1.10% to 1.53%); recommend (b), periodicals excluded. (4) Offline probe: 0 of 225 jointly-negative works had a confirmed hidden English translation (5 paywalled and unresolved), but probe recall on known translations was 13/45 (28.9%), so the probe cannot show the blind spot is under 10% of the found count. 2026-11-24."
status: informational
feeds: figure
decision: "No write. The paper uses the corrected Latin N, reports all three tiers, drops periodical issues from the frames (titles footnoted), and states the blind spot as unmeasured beyond zero confirmed in 225, with the probe's recall."
superseded_by: null
issue: [831, 782]
---
## 2026-11-24 · Robustness checks on the share-ever-translated: Latin origin, numerator tiers, periodicals, offline translations (#831)
<!-- PRIOR ART: scripts/analysis/catalogue-instrument-785/ (build_works.py patched for the Latin origin; cr_fit.py re-run as-is); scripts/analysis/translation-share-two-instrument.mjs (#783, ported line for line into tiers_and_frames.py, which reproduces all 15 of #783's adjusted points); scripts/analysis/siku-census-estimate.mjs (#784); scripts/analysis/translation-share-recall-cards.mjs (#783's recall draw, web reads only; the probe draw also needs the catalogue to be negative). No offline-translation probe existed (git grep openalex / crossref in scripts/analysis). -->

Part of #782, Paper C. Measurement only. Nothing was written to Mongo, Supabase, `translation_catalogs` or any store a cron reads. The cost was $0 marginal: keyless OpenAlex and Crossref, plus Claude Sonnet and Opus on the subscription. Scripts are in `scripts/analysis/translation-gap-g-831/`; outputs are in `scripts/analysis/eval-data/translation-gap-g-831/`. Every number below comes from `tables.md`, which `tables.py` generates from those outputs.

**Inputs.** No new sample was drawn. The work rows are the 6,997 works of #785 (PR #817). Its `rows-783` dump carries #783's per-work verdicts and frames (PR #807), #783 supplies the per-positive Opus translation types, and #784 supplies the Chinese finals and types.

**1. Latin origin.** `build_works.py` took each Latin work's origin from an era rule. Now an Opus V or E wins. Only an Opus N falls back to the era rule, which still splits Latin into N (Renaissance-composed) and A (ancient or medieval). The first run with the fix reproduced the old `works.jsonl` byte for byte before patching. `latin-origin-type.mjs` gave Opus all 256 Latin positives (248 web positives and the 8 catalogue additions), with the source opened, to read origin, composition era and translation type. The new `--latin-origins` flag applies that origin to the web positives too. The defect was larger there: 33 era-rule A and 6 era-rule N positives are V, mostly Latin versions of Greek works whose English was made from the Greek.
- The "13 missed by both web reads (Latin 8)" of #785, restated. Of the 8 Latin works, 4 are V (T163, T195, T295, G630) and 1 is E (G236), so neither belongs in N. Three are English versions of ancient Latin texts: T122 and G569, plus T142 (Valerius Maximus), which the era rule still files as N. None was composed in the Renaissance. The 5 vernacular additions are unchanged.
- Sensitivity check: Opus's composition era disagrees with the era rule on 5 of the 211 N/A Latin positives (3 N→A: T142, T243, G564; 2 A→N). The net change is one fewer N in the gap stratum. The figures below keep the era rule.
- The Opus pass could not confirm 13 Latin web positives (X; 11 untranslated, 2 uncertain) and was uncertain on a few others. Following the vernacular rule, the `any` tier keeps the panel's verdict, and `any_opus` reports the share with those removed.

**2. Tiers.** "Complete" means a complete English translation exists. "Modern complete" means a complete one published 1900 or later, scholarly or not. The vernaculars take the type of the fullest English from #783's Opus reads. Every vernacular positive had a type, and the type reader dissented on none. Chinese uses #784's types, with the raw Wilson interval scaled by the A×B capture factor. Latin uses this job's Opus type read, pool-weighted over the two strata, with bootstrap intervals and Chapman in brackets.

**3. Periodicals.** `periodical-titles.mjs` counted the titles over the full work graphs, with #783's title key (four content words; three words as a check). Across all three samples, the only translated periodical title is the Gazette de Londres, a French E title with 3,183 issues in the graph. So under every policy N and N+V gain or lose only frame. The all-origins French figure moves because the Gazette leaves the numerator. **Recommendation: (b), periodicals excluded, with the title counts in a footnote.** The title count is unstable: four-word and three-word keys differ by about 30% (German 2,411 vs 1,714), and the key lumps generic headings such as "No. 14". Option (a) would add 1,300–2,400 title-works per language whose translation status no sample measured, and it gives shares within 0.4 point of (b) (largest gap: Dutch all origins, 11.63% vs 12.01%). A newspaper issue is not a "work" a translator chooses. Keeping issues in the frame (the #783 frames) only dilutes the German, French and Dutch denominators by 14–31%.

**4. Offline translations.** The probe drew 225 works that every instrument called untranslated (A, B and C all negative; seed 831): 100 from the Latin gap stratum and 25 each from German, French, Italian, Dutch and Chinese. Periodical issues and Spanish were left out. Sonnet proposed name and title variants. The search used OpenAlex autocomplete (keyless) and Crossref, by title forms, surname plus title, and surname plus keywords plus "translation". A Sonnet screen then kept any record that could hold English text of the work, and Opus opened every kept record. Several sources were unreachable from the job box without a login or key: OATD and HathiTrust full-text search (Cloudflare 403, also through WebFetch), BASE, DOAB and OpenAIRE (IP refused), DART-Europe (retired), scholar.archive.org (a rate-limit page on every call), Google Books (shared quota spent) and OpenAlex `search=` (keyless budget of about 100 searches a day).
- Result: **0 confirmed hidden translations in 225.** Five are unresolved because Opus could not open the candidate: a Brill appendix, a Brepols article, an OUP Notes and Queries note, a V&R chapter and a Harrassowitz book.
- **Positive control** (`offline_probe_sample.py --control`, seed 8310): 45 works the panel confirmed translated, of origin N and from the same strata, put through the same stages. The probe recovered a confirmed English translation for 13 of them (28.9% [17.7–43.4]). The zero therefore rests on an effective sample of about 65 works, not 225.
- **Is the blind spot under 10% of the found count?** Not shown. The point estimate is zero. With the 95% bound and the probe's recall, the hidden rate among jointly-negative works could be as high as 9.5%. Each language holds 7 to 36 jointly-negative works for every found one, so that bound allows a blind spot of 64% of the found count in Latin and more in the vernaculars. The bound may be pessimistic: the control's translations are mostly books, and theses and articles, the hidden forms, are what OpenAlex and Crossref index best. Narrowing it needs the indexes that were unreachable here (HathiTrust full text, OATD, BASE) or a larger draw. The paper should say that every instrument depends on online visibility, that an open-index probe found none in 225, and that the probe's recall leaves the bound wide.

### 1. Latin origin (N = composed in Latin in the Renaissance/early modern period, English made from it), pool-weighted

| run | observed | Chapman A×B | 3-source |
|---|---|---|---|
| #785 as merged | 5.99% [4.10–7.89] | 8.69% [4.47–21.40] | 6.33% [4.68–inf] |
| fix: catalogue additions take Opus V/E | 5.78% [4.05–7.83] | 8.69% [4.47–21.40] | 6.31% [4.48–inf] |
| fix + web positives take Opus V/E | 5.26% [3.53–7.15] | 9.29% [4.03–24.47] | 5.72% [4.03–inf] |

Opus origin on the Latin web positives (n read 248): {'N': 195, 'V': 39, 'X': 13, 'null': 1}; verdicts {'translated': 233, 'untranslated': 11, 'uncertain': 4}.

### 2. Three numerator tiers (capture-adjusted share, 95% interval; vernaculars on the #783 issue frame)

**N (composed in the language)**

| language | frame | any English | complete | modern complete (1900+) |
|---|---|---|---|---|
| german | 221,931 | 0.95% [0.30–1.92] | 0.78% [0.20–1.54] | 0.78% [0.20–1.55] |
| french | 124,168 | 2.86% [1.84–3.98] | 2.55% [1.63–3.57] | 0.71% [0.20–1.22] |
| italian | 68,819 | 1.74% [0.92–2.55] | 1.63% [0.92–2.45] | 0.82% [0.31–1.43] |
| spanish | 59,582 | 1.56% [0.80–2.43] | 1.34% [0.70–2.08] | 0.72% [0.20–1.33] |
| dutch | 74,378 | 1.10% [0.43–1.95] | 1.10% [0.50–1.92] | 0.20% [0.00–0.50] |
| chinese (Zongmu; raw Wilson × capture) | 10,254 | 2.79% [1.92–4.03] | 2.55% [1.73–3.74] | 2.34% [1.57–3.49] |
| latin (pool-weighted, bootstrap; Chapman in brackets) | 165,481 | 5.26% [3.72–6.92] (9.29%) | 2.96% [1.92–4.16] (4.70%) | 1.90% [1.12–2.81] (2.69%) |

**all origins**

| language | frame | any English | complete | modern complete (1900+) |
|---|---|---|---|---|
| german | 221,931 | 3.30% [2.10–4.80] | 2.98% [1.87–4.31] | 1.71% [0.90–2.63] |
| french | 124,168 | 8.56% [6.83–10.37] | 8.01% [6.30–9.87] | 2.80% [1.77–3.88] |
| italian | 68,819 | 4.45% [3.18–5.87] | 4.22% [3.00–5.59] | 2.38% [1.43–3.37] |
| spanish | 59,582 | 3.59% [2.47–4.80] | 3.36% [2.26–4.55] | 1.62% [0.91–2.46] |
| dutch | 74,378 | 8.63% [6.47–11.15] | 8.23% [6.27–10.65] | 2.61% [1.60–3.77] |
| latin (pool-weighted, bootstrap; Chapman in brackets) | 165,481 | 15.63% [13.16–18.20] (16.76%) | 11.91% [9.87–14.08] (12.54%) | 10.12% [8.22–12.15] (10.73%) |

Latin rows with the web positives the Opus reread could not confirm removed (`any_opus`): N: 4.03% [2.75–5.40]; NA: 9.45% [7.59–11.43]; all: 13.75% [11.45–16.13].

Chinese partial-or-more (any English text incl. partial): 5.93% [4.62–7.57].

### 3. Periodical policy (any English; adjusted translated works, share of frame)

| language | class | issue frame | (a) one work per title | (b) periodicals excluded |
|---|---|---|---|---|
| german | N | 2,115 / 221,931 = 0.95% | 2,115 / 154,696 = 1.37% | 2,115 / 152,285 = 1.39% |
| german | all | 7,330 / 221,931 = 3.30% | 7,330 / 154,696 = 4.74% | 7,330 / 152,285 = 4.81% |
| french | N | 3,548 / 124,168 = 2.86% | 3,548 / 108,840 = 3.26% | 3,548 / 106,569 = 3.33% |
| french | all | 10,627 / 124,168 = 8.56% | 7,978 / 108,840 = 7.33% | 7,977 / 106,569 = 7.48% |
| italian | N | 1,195 / 68,819 = 1.74% | 1,195 / 68,819 = 1.74% | 1,195 / 68,818 = 1.74% |
| italian | all | 3,061 / 68,819 = 4.45% | 3,061 / 68,819 = 4.45% | 3,061 / 68,818 = 4.45% |
| spanish | N | 929 / 59,582 = 1.56% | 929 / 59,581 = 1.56% | 929 / 59,577 = 1.56% |
| spanish | all | 2,138 / 59,582 = 3.59% | 2,138 / 59,581 = 3.59% | 2,138 / 59,577 = 3.59% |
| dutch | N | 820 / 74,378 = 1.10% | 820 / 55,188 = 1.49% | 820 / 53,420 = 1.53% |
| dutch | all | 6,416 / 74,378 = 8.63% | 6,416 / 55,188 = 11.63% | 6,416 / 53,420 = 12.01% |
| **all five** | all | 29,572 / 548,878; untranslated stock 519,306 | 26,923 / 447,124; untranslated stock 420,201 | 26,921 / 440,669; untranslated stock 413,748 |

Periodical titles (title key, 4 words / 3 words): german 2,411 / 1,714 from 69,646 issues; french 2,271 / 1,658 from 17,599 issues; dutch 1,768 / 1,281 from 20,958 issues.

### 4. The shared blind spot: English translations not visible to any instrument

Probe: works every instrument called untranslated; OpenAlex autocomplete and Crossref by name/title variants; a Sonnet screen; Opus opens every screened record.

| language | probed | screened candidates | confirmed hidden | unresolved (paywalled) | hidden rate, 95% Wilson | eligible E | found K (same sample) | blind spot / found, upper bound |
|---|---|---|---|---|---|---|---|---|
| latin (gap stratum) | 100 | 24 | 0 | 1 | 0.00% [0.0–3.7] | 547 | 81 | 24.98% |
| german | 25 | 3 | 0 | 0 | 0.00% [0.0–13.3] | 654 | 29 | 300.38% |
| french | 25 | 1 | 0 | 1 | 0.00% [0.0–13.3] | 774 | 63 | 163.64% |
| italian | 25 | 3 | 0 | 1 | 0.00% [0.0–13.3] | 933 | 43 | 289.01% |
| dutch | 25 | 6 | 0 | 1 | 0.00% [0.0–13.3] | 640 | 73 | 116.78% |
| chinese | 25 | 7 | 0 | 1 | 0.00% [0.0–13.3] | 964 | 27 | 475.56% |
| **all** | 225 | | 0 | 5 | 0.00% [0.0–1.7] | | | |

Pooled rate if the 5 unresolved were all translations: 2.22% (Wilson upper 5.1%).

Blind spot / found with the pooled rate applied to every language (confirmed upper bound; unresolved-as-hidden point):

| language | E/K | pooled upper × E/K | unresolved-as-hidden × E/K |
|---|---|---|---|
| latin | 6.8 | 11.34% | 15.01% |
| german | 22.6 | 37.86% | 50.11% |
| french | 12.3 | 20.62% | 27.30% |
| italian | 21.7 | 36.42% | 48.22% |
| dutch | 8.8 | 14.72% | 19.48% |
| chinese | 35.7 | 59.94% | 79.34% |

**Positive control** (works the panel confirmed translated, origin N, same strata; same stages):

| language | n | screen kept a candidate | Opus confirmed a translation among them | hidden-form (thesis/article/appendix) |
|---|---|---|---|---|
| latin | 20 | 16 | 6 | 1 |
| german | 5 | 2 | 0 | 0 |
| french | 5 | 3 | 1 | 1 |
| italian | 5 | 3 | 1 | 0 |
| dutch | 5 | 4 | 1 | 0 |
| chinese | 5 | 5 | 4 | 1 |
| **all** | 45 | | 13 | |

Probe recall on known translations: 28.89% [17.7–43.4].
 Hidden rate corrected for recall (confirmed upper bound / recall lower bound): 9.47%.

Blind spot / found, corrected for the probe's recall (rate ÷ recall; confirmed: pooled Wilson upper ÷ recall lower; unresolved-as-hidden: point ÷ point):

| language | E/K | confirmed, 95% bound | unresolved-as-hidden, point |
|---|---|---|---|
| latin | 6.8 | 63.94% | 51.95% |
| german | 22.6 | 213.53% | 173.47% |
| french | 12.3 | 116.32% | 94.51% |
| italian | 21.7 | 205.44% | 166.91% |
| dutch | 8.8 | 83.01% | 67.44% |
| chinese | 35.7 | 338.05% | 274.64% |
