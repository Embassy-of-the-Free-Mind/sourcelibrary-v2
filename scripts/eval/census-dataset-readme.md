# Translation-gap census: per-work verdicts (Source Library), snapshot {{VERSION}}

{{CANARY}}

How many works printed in Latin, five European vernaculars and Chinese have ever been published in English? This dataset holds the evidence behind Source Library's estimate. It contains a verdict for every sampled work from every instrument that read it, the estimator outputs behind each figure in the working paper (*Measuring the Latin Translation Gap*, and the notes for issues #783–#787 and #831), and the scripts' provenance. License: **CC BY 4.0**.

{{USTC_MODE}}

## The samples

| sample | frame | n | issue |
|---|---|---|---|
| `latin_n1000` | USTC Latin work clusters first printed 1480–1620, in two strata (pipeline-matched / not) | 1,000 | #2684, paper §5 |
| `vernacular_<lang>_n1000` | phase-11 works with a USTC edition first printed 1400–1700, for German, French, Italian, Spanish and Dutch | 1,000 each | #783 |
| `chinese_siku_n1000` | every entry of the *Siku Quanshu Zongmu* (10,254) | 1,000 | #784 |
| `pace832_latin` | the same Latin window, minus the 1,000 clusters of `latin_n1000` | 2,000 | #832 |
| `pace832_<lang>` | the non-issue works of the five vernacular frames, split in proportion to frame size | 1,000 in all | #832 |

`samples.json` gives each frame's size, its strata, the pool and n of each stratum, the inclusion weight (pool / n), the seed, and the rule that turns the instruments' reads into the final verdict.

## The instruments, and how a verdict is reached

Every work was read by two independent grounded-search instruments (Gemini, and Claude: a general-purpose Claude agent and Sonnet for Latin, Sonnet for the rest). A work both called *not found* is not found. Any other work went to an Opus check, which opened the cited sources and decided. The Opus check also tagged the **origin** of each positive:

- **N**: composed in the language of the edition, and Englished from it;
- **V**: the edition is itself a translation of a third-language work that exists in English;
- **E**: the edition is translated from English;
- **X**: the claimed translation does not hold up (counted as not found).

A third instrument, the **catalogue instrument** (#785), searched LoC, Open Library, HathiTrust, Wikidata and our translation catalogues. Its verdict is `verdict_catalogue` (C), and the records it matched are in `catalogue-matches.jsonl`. Verdicts take three values: `translated`, `not_found`, and `unsure` (uncertain, or a container such as collected works). `unsure` works leave the denominator. `missing` marks the few vernacular works on which an instrument failed twice; the #783 estimator leaves them out.

## Columns of works.csv

| column | meaning |
|---|---|
| sample, key | the sample, and the work's key within it (stable across every file and issue) |
| language | language of the sampled edition |
| stratum, weight | sampling stratum and inclusion weight (pool / n) |
| ustc_sns | USTC numbers of the work's editions (Latin: every edition in the cluster; vernacular: the phase-11 work's editions) |
| ustc_issue_ids | USTC record ids of a newspaper issue that has no USTC number |
| zongmu_entry, title_zh, author_zh, dynasty_group | Chinese only: the entry in the Zongmu frame, its title and author as the Zongmu gives them, and the dynasty group |
| periodical_issue | the work is a single newspaper issue |
| first_print_year, n_editions | first printing year and edition count in the frame |
| composition_era, composition_year_est, composition_language | when, and in what language, the work was composed (model estimate) |
| verdict_gemini, verdict_claude, verdict_sonnet, verdict_tiebreak | the grounded reads |
| verdict_catalogue, verdict_catalogue_final | #785: C (catalogue hit), and the catalogue-plus-web verdict |
| verdict_opus | the Opus check (blank where none was needed) |
| final_verdict, origin | the verdict the estimates use, and the N/V/E/X tag |
| first_english_year, translation_type | year of the first English translation; fullest English form (complete_modern, complete_pre1900, abridged, partial, …) |
| work_split_k, work_split_m | #786/#7778/#832: k = frame units that are the same work, m = distinct works inside this unit |
| pace_recent_832 | #832 rows only: the work counts as a recent first English translation (1980–2025, same work, origin N; Latin also composed in the Renaissance) in the #832 pace estimate |
| evidence_urls | the URLs the instruments cited for their verdicts |

`works.jsonl` has the same rows plus `instruments`: each instrument's full read (model, date, verdict, relationship, prior, evidence, queries, sources, the pages it opened, and its reasoning).

## Files

{{FILES}}

`manifest.json` lists the sha256 of every file and every input, the git commit of the export, row counts, and the third-party exclusions.

## Which file holds each table

| table | file(s) | reproduce with |
|---|---|---|
| Paper §5.1–5.3: agreement, matcher precision, the gap by denominator | `estimates/latin/gap-validation-n250-results.json`; `works.csv` where sample = latin_n1000 | `scripts/analysis/gap-validation-score.mjs` |
| §5.4: debiased population estimate | `estimates/latin/gap-validation-n250-estimate.json` | `gap-validation-estimate.mjs` |
| §5.6–5.7: three readings, absolute counts | `estimates/latin/gap-validation-counts.json` (`variants`) | `gap-validation-counts.mjs` |
| §5.9: pace and catalogue capture | `estimates/latin/gap-validation-counts.json`, `estimates/latin/gap-validation-translation-years.json` | `gap-validation-counts.mjs` |
| §5.10: clusters against works | `work-split.jsonl` (audit #7778), `estimates/latin/gap-validation-counts.json` | `gap-validation-cluster-audit.mjs`, `gap-validation-counts.mjs` |
| #783: shares per vernacular, capture-adjusted, recall test, types, pace by decade | `estimates/vernacular/two-instrument-783.json`; `works.csv` where sample = vernacular_*; `recall-tests.jsonl` | `translation-share-two-instrument.mjs` (PR #807) |
| #784: Chinese shares, by dynasty and part, capture | `estimates/chinese/siku-estimate.json`; `works.csv` where sample = chinese_siku_n1000 | `siku-census-estimate.mjs` |
| #785: three-source capture–recapture | `estimates/catalogue/catalogue-instrument-785-fit.json`; `catalogue-matches.jsonl` | `catalogue-instrument-785/cr_fit.py` |
| #786: work-split correction | `estimates/vernacular/work-split-786-estimate.json`; `work-split.jsonl` | `work-split-estimate.mjs` |
| #787: pace of first English translations, 1980–2025 | `pace-enumeration.jsonl`; `estimates/pace/pace-enumeration-787-recapture.json` | `pace-capture-recapture.mjs` |
| #831: Latin origin fix, numerator tiers, newspaper policy, offline probe | `estimates/robustness-831/*`; `offline-probe-831.jsonl` | `translation-gap-g-831/*` |
| #832: larger pace sample, Renaissance Latin share on n = 3,000 | `estimates/pace/results-832.json`, `estimates/pace/recapture-832.json`, `estimates/pace/in-e-832.json`; `works.csv` where sample = pace832_* | `pace-supplement-estimate.mjs` |

The paper's §3 population table (USTC edition and cluster counts) comes from the frame-building pipeline (`scripts/translation-layer/`), not from this dataset. Scripts are in the Source Library repository (`scripts/analysis/`, `scripts/translation-layer/`).

## Third-party data

- **USTC** (Universal Short Title Catalogue): record numbers only. USTC titles, authors, imprints and subject classes are left out until USTC confirms its reuse terms; the export's `--with-ustc-fields` flag adds them. A USTC number resolves at `https://www.ustc.ac.uk/editions/<sn>`.
- **UNESCO Index Translationum**: no rows and no titles. Its matches are dropped, and `manifest.json` gives only the number of works with an Index Translationum match.
- **Library of Congress, Open Library, Wikidata, HathiTrust**: matched record ids and links.
- **Siku Quanshu Zongmu**: titles and authors come from the zh.wikisource transcription of 四庫全書總目提要 (an 18th-century public-domain text).

## Cite

Source Library / Embassy of the Free Mind, *Translation-gap census: per-work verdicts*, snapshot {{VERSION}}, Zenodo. CC BY 4.0.
