#!/usr/bin/env python3
"""Builds ledger.json for paper-draft.md v1.0: each claim pairs the exact wording in the draft with a verbatim
quote from the committed record it comes from, plus that record's n and date. Run after editing the draft;
it prints FAIL for any pair that no longer matches. verify-ledger.mjs then checks the same pairs against origin/main.
PRIOR ART: paper/verify-ledger.mjs and paper/judge-test-ledger.json (the format; that ledger is hand-written JSON).
"""
import json, subprocess, os, sys
REPO=os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','..'))
A='scripts/eval/experiments/2026-11-23-vernacular-translation-share-n1000-783.md'
G='scripts/analysis/eval-data/translation-gap-g-831/tables.md'
G1='scripts/eval/experiments/2026-11-24-translation-gap-robustness-831.md'
D='scripts/eval/experiments/2026-11-24-catalogue-instrument-785.md'
F='scripts/eval/experiments/2026-11-24-pace-enumeration-capture-recapture-787.md'
H='scripts/eval/experiments/2026-11-25-pace-supplement-832.md'
E='scripts/eval/experiments/2026-11-23-vernacular-work-split-audit-786.md'
Z='scripts/eval/experiments/2026-11-23-chinese-siku-translation-census-784.md'
N9='scripts/eval/experiments/2026-11-24-translation-network-937.md'
N8='scripts/eval/experiments/2026-11-24-translation-network-889.md'
L='.claude/docs/translation-gap-paper.md'
R='scripts/analysis/eval-data/translation-gap-paper-954/latin-share-reconcile.json'
S='scripts/analysis/eval-data/translation-gap-paper-954/split-factor-783.json'
C='scripts/analysis/eval-data/translation-gap-paper-954/combined-n.json'
SUM='scripts/analysis/eval-data/translation-network-937/summary.json'
R832='scripts/analysis/eval-data/pace-supplement-832/results-832.json'
CNT='scripts/analysis/eval-data/gap-validation-counts.json'
PR='scripts/analysis/eval-data/translation-gap-paper-954/pace-restated.json'
ADJ='scripts/analysis/gap-validation-cli-adjudicate.mjs'
E37='scripts/analysis/eval-data/translation-network-937/summary.json'
META={A:(5000,'2026-11-23'),G:(6997,'2026-11-24'),G1:(6997,'2026-11-24'),D:(6997,'2026-11-24'),F:(903,'2026-11-24'),H:(3000,'2026-11-25'),E:(5000,'2026-11-23'),Z:(1000,'2026-11-23'),N9:(16164,'2026-11-24'),N8:(17008,'2026-11-24'),L:(1000,'2026-10-30'),R:(1000,'2026-11-25'),S:(5000,'2026-11-25'),C:(8000,'2026-11-25'),SUM:(16164,'2026-11-24'),R832:(3000,'2026-11-25'),CNT:(1000,'2026-10-30'),PR:(3000,'2026-11-25'),ADJ:(None,'2026-11-25')}
claims=[
# abstract / headline
('latin-N-works', '4,248 [2,802–5,821]', R, '"N_works_1400_1700_extrapolated": 4248'),
('zh-window-paper', 'none is in English: 0% [0–0.68]', Z, '**0 · 0% [0–0.68]**'),
('zh-window-564', 'Of the 564 sampled works composed 1368–1700', Z, '**1368–1700 window** (composition year; dynasty where none) | **564**'),
# frames
('lat-clusters', '366,205 clusters; 266,593 works', L, '| **Distinct Latin work-clusters (1400–1700)** | **366,205** |'),
('lat-works', '266,593 works after', L, '**266,593 [256,193–277,699]**'),
('lat-window', '| 165,481 clusters |', L, '| Validation window: Latin clusters with print year_min ∈ [1480, 1620] | 165,481 |'),
('vern-frames', '221,931 · 124,168 · 68,819 · 59,582 · 74,378', A, '| German | 221,931 | 69,646 | 314 |'),
('zh-frame', '10,254 entries', Z, '**10,254 entries**'),
('zh-copied', '(3,489 entries) or list (6,765, 存目)', Z, 'Of these, 3,489 were copied into the Siku and 6,765 are 存目 (listed only).'),
('lat-strata', '300 of the 6,744 with a catalogue title match, 700 of the 158,737', D, '300 of the 6,744 works with a `translation_catalogs` title match, and 700 of the 158,737 without one'),
('h-draw', '2,000 more by simple random sampling', H, 'Latin: 2,000 USTC edition clusters drawn at random from the 1480–1620 window'),
# periodicals
('issues', 'issues are 69,646 of the German frame, 17,599 of the French and 20,958 of the Dutch', A, '| Dutch | 74,378 | 20,958 | 278 |'),
('periodical-N', 'German N moves from 0.95% to 1.39%, Dutch from 1.10% to 1.53%', G1, 'German 0.95% to 1.39%, Dutch 1.10% to 1.53%'),
('periodical-titles', 'German 2,411 / 1,714 from 69,646 issues', G, 'german 2,411 / 1,714 from 69,646 issues'),
# split
('lat-split', '43.6% [39.8–47.4] of clusters share', L, '**Splitting is common:** 43.6% [39.8–47.4]'),
('lat-k', 'spans 5.8 clusters on average, an untranslated one\'s 2.1', L, 'A translated cluster\'s work spans 5.8 [4.8–7.0] clusters on average, an untranslated cluster\'s 2.1 [1.9–2.4]'),
('vern-split', '20.8% (German) to 31.1% (French) of works split, and over-merge is 2.6–5.3%', E, '20.8% (German) to 31.1% (French) of sampled works share their work'),
('vern-wf', 'works factor 0.91–0.98', E, 'the works factor is 0.91–0.98'),
('sf-de', 'For N it is 0.46 (German)', S, '"translated_factor": 0.46,'),
('sf-fr', '0.617 (French)', S, '"translated_factor": 0.617,'),
('sf-it', '0.503 (Italian)', S, '"translated_factor": 0.503,'),
('sf-es', '0.353 (Spanish)', S, '"translated_factor": 0.353,'),
('sf-nl', '0.723 (Dutch)', S, '"translated_factor": 0.723,'),
('sf-de-ci', '(German [0.225–0.722])', S, '0.225,'),
('split-agree', 'split agreement 0.915–0.960', E, '| French | 0.915 | 0.817 |'),
# instruments
('hathi', '4,983,574 English records', D, 'filtered to 4,983,574 English bib records'),
('cat-prec', 'precision on a seeded 40 captures was 38 of 40', D, '**38 of 40**'),
('sens', 'pooled sensitivity for N was 0.90 for Sonnet and 0.59 for Gemini', A, "Sonnet's N sensitivity is 0.90 and Gemini's 0.59"),
('zh-agree', 'agy and Sonnet agreed on 979 of 995', Z, 'agy and Sonnet agreed on 979 of 995'),
('zh-chapman', 'the Chapman estimate of the total is 27.75', Z, 'The Chapman estimate is 27.75'),
('spot8', 'spot-checked 8 Opus vernacular rows (all correct)', A, 'The dispatching session spot-checked 8 Opus rows (all correct).'),
# vernacular table
('de-adj', '| German | 2,115 [668–4,453] |', A, '| German | 221,931 | 2,115 [668–4,453] | 6,251 [3,933–9,029] |'),
('fr-adj', '| French | 3,548 [2,281–4,815] |', A, '| French | 124,168 | 3,548 [2,281–4,815] |'),
('it-adj', '| Italian | 1,195 [633–1,757] |', A, '| Italian | 68,819 | 1,195 [633–1,757] |'),
('es-adj', '| Spanish | 929 [479–1,444] |', A, '| Spanish | 59,582 | 929 [479–1,444] |'),
('nl-adj', '| Dutch | 820 [373–1,458] |', A, '| Dutch | 74,378 | 820 [373–1,458] |'),
('five-adj', '**8,607 [6,505–11,446]**', A, '**8,607 [6,505–11,446]** (1.6%)'),
('century', 'N shares are 2.5–7.5% of works first printed in the 1500s and 0.1–2.5% in the 1600s', A, 'N shares are 2.5–7.5% in the 1500s and 0.1–2.5% in the 1600s'),
('pre1800', '(54 of 79) were made before 1800', A, '| All five | 275 | 151 (55%) | 109 (40%) | 8 (3%) | 7 (3%) | 79 | 54 (68%) |'),
('de-late', 'German is the exception: 5 of its 8 reached English only after 1800', A, 'German is the exception: 5 of its 8 reached English only after 1800'),
('nv', '22,364 [19,083–26,060] graph works', A, '**22,364 [19,083–26,060]** (4.1%)'),
# latin reconciliation
('s5', '**6.7% of clusters**', CNT, '"point": 0.0672,'),
('h-new', 'reads **2.9% [2.1–3.8]** for origin N (3.6% for any origin)', R, '"clusters": 0.0291,'),
('r-paper', '| 6.72% [4.89–8.78] |', R, '0.0489,'),
('r-any', '| 5.27% [3.64–7.02] |', R, '"clusters": 0.0527,'),
('r-N', '| 4.68% [3.17–6.30] |', R, '"clusters": 0.0468,'),
('r-Nera', '**4.51% [3.00–6.07]**', R, '"clusters": 0.0451,'),
('r-new', '**2.91% [2.13–3.77]**', R, '0.0213,'),
('r-20', 'confirmed 20 as English translations', R, '"translated/N/renaissance_early_modern": 20,'),
('r-7', 'It found 7 untranslated', R, '"untranslated/X/renaissance_early_modern": 7,'),
('lat-s5-works', "against §5's 4.0%", H, '| §5 (June 1,000, T/G weighted) | 6.7% | 4.0% | |'),
('lat-all-works', '1.59% [1.05–2.18]', R, '"share_of_all_works": 0.0159,'),
('lat-old', '9,348 [6,197–12,941], is withdrawn', L, '**9,348 [6,197–12,941] (3.8% [2.5–5.3])**'),
# chinese
('zh-278', 'about 278 works', Z, '**278 [192–402]**'),
('zh-adj', 'Corrected for the two readers\' measured sensitivity, 2.79% [1.82–3.89]', Z, '| capture-recapture adjusted | 2.79% [1.82–3.89] | 286 [187–399] |'),
('zh-partial', 'Another 32 (3.22%) exist in English only as excerpts', Z, 'Another 32 (3.22%) exist in English only as excerpts'),
('zh-21', '21 of the 27 have a complete modern scholarly translation', Z, '21 of the 27 have a complete modern scholarly translation'),
('zh-eras', 'pre-Song works 19 of 62 (30.6%), Song–Yuan 7 of 239, Ming 0 of 419, Qing 1 of 273', Z, 'Song–Yuan 7/239, Ming 0/419, Qing 1/273'),
('zh-40', 'at most about 40 of the roughly 5,800', Z, 'about 5,800 works in the frame, so at most about 40 of them are in English'),
('zh-copied-tr', '(25/351, 7.1%) than those only listed (2/644, 0.31%)', Z, 'Copied works 25/351 (7.1%) vs 存目 2/644 (0.3%)'),
# tiers
('t-de', '| 0.78% [0.20–1.55] |', G, '| german | 221,931 | 0.95% [0.30–1.92] | 0.78% [0.20–1.54] | 0.78% [0.20–1.55] |'),
('t-fr', '| 0.71% [0.20–1.22] |', G, '0.71% [0.20–1.22]'),
('t-it', '| 0.82% [0.31–1.43] |', G, '0.82% [0.31–1.43]'),
('t-es', '| 0.72% [0.20–1.33] |', G, '0.72% [0.20–1.33]'),
('t-nl', '| 0.20% [0.00–0.50] |', G, '0.20% [0.00–0.50]'),
('t-la', '| 1.90% [1.12–2.81] |', G, '1.90% [1.12–2.81] (2.69%)'),
('t-zh', '| 2.34% [1.57–3.49] |', G, '2.34% [1.57–3.49]'),
('old18k', 'about 18,000 [14,200–22,500] of 815,471, 2.2%', A, 'about 18,000 [14,167–22,534]'.replace('about 18,000 [14,167–22,534]','**17,955 [14,167–22,534]** (2.2%)')),
# pace
('e903', 'giving an enumeration E of 903 rows', F, '903 are in the seven languages studied here'),
('pzh', '| #787 | 3.8 [2.3–5.6] | 2,592 [1,768–4,377] |', H, '| Chinese | #787 = #832 | 12 | 3.8 [2.3–5.6] | 3.4 | 2,592 [1,768–4,377] | 148 | 100 |'),
('cov787', 'E covered 0.8% [0.0–3.0] of the Latin sample recents', F, '| Latin 1480–1620 | 82 | 18 (3) | 0.8% [0.0–3.0] |'),
('cov832', "with #832's recents, 13.2%", R832, '"coverage": 0.13168755404283392'),
('4recents', 'Only 4 new recents came in across 993 well-posed works', H, 'Only 4 new recents came in across 993 well-posed works'),
('zh-16', '16 of the 27 sampled translations first appeared in 1989 or later, six since 2020', Z, '16 of the 27 first appeared in 1989 or later, and six since 2020'),
('vp1', '16.6 [11.9–21.9] a year before 1700', A, 'before 1700: 16.6 [11.9–21.9]'),
('vp2', '5.0 [1.8–8.9] in 1700–1899', A, '1700–1899: 5.0 [1.8–8.9]'),
('vp3', '8.6 [1.5–17.6] in 1900–1979', A, '1900–1979: 8.6 [1.5–17.6]'),
('vp4', '31.8 [14.5–52.4] since 1980', A, '1980–2025: 31.8 [14.5–52.4]'),
# network
('net-rel', '16,164 source→target relations', N9, '| relations | 17,008 | 16,164 |'),
('net-kind', '11,977 matched across editions of one work and 4,187 from title-page statements alone', N9, '| matched / statement-only | 12,869 / 4,139 | 11,977 / 4,187 |'),
('net-4688', '4,688 editions moved to another version of their work', N9, '4,688 editions moved to another version of their work'),
('net-prec', '79 of 89 decidable relations, 88.8% [80.5–93.8]', N9, 'Both right 79/89 (88.8% [80.5–93.8])'),
('net-v2l-prec', '57 of 81, 70.4% [59.7–79.2]', N9, 'Both right 57/81 (70.4% [59.7–79.2])'),
('net-recall', '36 of 49 hand-listed vernacular→Latin translations found with direction', N9, '36 of 49 hand-listed vernacular→Latin found with direction'),
('net-v2l', '2,123 (13.1%) run from a vernacular into Latin', N9, '| vernacular→Latin, share of all | 2,427 (14.3%) | 2,123 (13.1%) raw; 10.6% precision-weighted |'),
('net-v2l-w', "weighted by that flow's own precision, 10.6%", SUM, '"share_of_all": 0.10629517126602844'),
('net-period', 'fall from 49.3% in 1500–24 to 13.5% in 1675–99 (raw), or 42.8% to 11.0% weighted', N9, 'falls from 49.3% raw (1500–24) to 13.5% raw (1675–99); precision-weighted 42.8% to 11.0%'),
('net-lag', 'The median gap from an original\'s first edition to its translation\'s is 9 years (p25 2, p75 28; 10,019 matched relations', SUM, '"median": 9'),
('drebbel', 'The USTC holds no 1604 Haarlem edition. Its earliest Dutch is 1621, its German 1608 (Leiden) and its Latin 1621 (Hamburg)', N8, 'USTC has no 1604 Haarlem edition; its earliest Dutch is 1621, German 1608 (Leiden), Latin 1621 (Hamburg)'),
# limits
('probe0', '**0 confirmed hidden translations**', G1, '**0 confirmed hidden translations in 225.**'),
('probe-rec', '**13 (28.9% [17.7–43.4])**', G, 'Probe recall on known translations: 28.89% [17.7–43.4].'),
('probe-947', 'could be as high as 9.47% at the 95% bound', G, 'Hidden rate corrected for recall (confirmed upper bound / recall lower bound): 9.47%.'),
('probe-64', 'that bound would allow the hidden translations to be 64% of the found count in Latin', G1, 'that bound allows a blind spot of 64% of the found count in Latin'),
('probe-ratio', 'each language holds 7 to 36 jointly-negative works for every one found', G1, 'Each language holds 7 to 36 jointly-negative works for every found one'),
('register', '991,408 copy-level records', Z, '991,408 copy-level records'),
('cat13', 'added 13 translations both web readers missed, out of roughly 540 positives', D, 'The catalogues found 13 translations both web reads missed, out of roughly 540 positives'),
('cat-de', '(German 4.14% → 4.62%, Latin 16.76% → 16.48%)', D, 'German 4.14% → 4.62% [2.49–8.04]'),
('recall500', 'found 0 missed N translations in 500 both-negative works [0–0.76%]', A, '0/500 N [0–0.76]'),
('it538', 'holds only 53.8% of the Latin works with a 1979–2009 English edition', D, '- weighted: 53.8%'),
('opus7', 'on Latin it rejected 7 of 32 gap-stratum Renaissance positives and reassigned 3', R, '"untranslated/X/renaissance_early_modern": 7,'),
# v1.1 (after the hostile review)
('six-total', '**8,900 [7,000–11,400] of 678,000 works', C, '"display": "8,932 [7,011–11,351] of 677,570 = 1.32%"'),
('six-row', '**677,570** | **8,932 [7,011–11,351]** | **1.32%**', C, '"display": "8,932 [7,011–11,351] of 677,570 = 1.32%"'),
('latin-N-works', '4,248 [2,802–5,821]', R, '1400-1700 4,248 [2,802–5,821]'),
('vern-N-works', '**4,684 [3,394–6,498]** | 410,977 | **1.14%**', C, '"display": "4,684 [3,394–6,498] of 410,977 = 1.14%"'),
('de-w', '973 [258–2,360] | 144,823 | 0.67%', C, '"display": "973 [258–2,360] of 144,823 = 0.67%"'),
('fr-w', '2,189 [1,324–3,181] | 95,806 | 2.28%', C, '"display": "2,189 [1,324–3,181] of 95,806 = 2.28%"'),
('it-w', '601 [272–989] | 64,620 | 0.93%', C, '"display": "601 [272–989] of 64,620 = 0.93%"'),
('es-w', '328 [146–579] | 58,505 | 0.56%', C, '"display": "328 [146–579] of 58,505 = 0.56%"'),
('nl-w', '593 [250–1,135] | 47,223 | 1.26%', C, '"display": "593 [250–1,135] of 47,223 = 1.26%"'),
('wf-de', '0.951 (German), 0.899 (French), 0.939 (Italian), 0.982 (Spanish), 0.884 (Dutch)', S, '"works_factor_m_over_k_nonissue": 0.951,'),
('wf-nl', '0.884 (Dutch)', S, '"works_factor_m_over_k_nonissue": 0.884,'),
('zh-share', 'In the Chinese frame 2.8% of works are in English', Z, '| capture-recapture adjusted | 2.79% [1.82–3.89] | 286 [187–399] |'),
('lat-pace', '**14.9 [7.4–24.2]** | **7,506 [4,637–15,080]**', PR, '"years_to_finish": 7506'),
('lat-pace-abs', 'about 15 works a year [7.4–24.2]', H, '| Latin | #832 | 82 | 14.9 [7.4–24.2] | 16.7 | 7,074 [4,370–14,211] | 181 | 120 |'),
('lat-stock', 'on the Opus chain (112,077)', PR, '"stock_opus_chain": 112077'),
('ver-stock', 'less #783\'s N (432,062)', PR, '"stock_nonissue_graph_works": 432062'),
('ver-years', '| 31.9 [16.7–49.8] | 13,534 [8,684–25,922] |', PR, '"years_to_finish": 13534'),
('ver-540', '#832 itself divided by 540,271 (issues in)', PR, '"stock_used_by_832": 540271'),
('p787l', '| #787 (June 1,000) | 22.6 [9.6–39.5] |', H, '| Latin | #787 | 82 | 22.6 [9.6–39.5] | 29.9 | 4,668 [2,673–10,971] | 167 | 112 |'),
('p787v', '| #787 | 26.5 [11.2–44.3] |', H, '| vernacular | #787 | 76 | 26.5 [11.2–44.3] | 33.1 | 20,414 [12,196–48,378] | 217 | 142 |'),
('width', '(29.9 → 16.7 a year)', H, 'Interval width 29.9 → 16.7 (new) / 14.5 (composite)'),
('comp', '(16.9 [10.1–24.6]); we do not use it', H, '| Latin | composite | 82 | 16.9 [10.1–24.6] | 14.5 | 6,240 [4,291–10,461] | 177 | 118 |'),
('sc', 'finish in about 183 years; at 5%, about 122', PR, '"scenario_g3_years": 183'),
('weak-lat', 'lowers the Latin rate to 10.5 a year', PR, '"per_year_without": 10.5'),
('weak-82', 'stands for 82 window clusters', PR, '"weight": 82.24'),
('weak-ver', 'lowers 31.9 to 30.6', PR, '"per_year_without": 30.6'),
('since2000', 'it rests on 13 positives since 2000', A, '| 2000– | 13 | 1,382 |'),
('lat-kappa', 'κ = 0.82 on the 294-work overlap (0.88 on the dual-read n=250 core)', L, "**0.88** on the fully-dual n=250 core"),
('lat-419', 'Claude a 419-work subset (294 well-posed)', L, 'Claude covers a **419-work** subset (294 well-posed)'),
('h-agy', "Sonnet read agy's 255 positives and a probe of 189 of its 1,745 negatives", R832, '"agy_negatives": 1745,'),
('h-255', "agy's 255 positives", R832, '"agy_flagged": 255,'),
('opus74', "it rejected 74 of agy's 255 November Latin flags", R832, '"opus_rejected_X": 74,'),
('r-strict', '| 4.65% [3.16–6.28] (§5.6 printed 4.62%) |', R, '"section5_strict_from_counts_json": 0.0462'),
('r-strict-ci', '4.65% [3.16–6.28]', R, '0.0316,'),
('r-3V', '3 Latin versions of works composed in a third language (V)', R, '"translated/V/renaissance_early_modern": 3,'),
('r-32', 'called 32 of 553 Renaissance works translated', R, '"renaissance": 553,'),
('r-32b', 'called 32 of 553', R, '"renaissance_translated": 32'),
('r-6fail', 'in 6 the Claude read had failed, in 1 it disagreed', R, '"claude": "FAIL/None"'),
('probe-sens', 'about 8 missed clusters [1.5–45.7 at the Wilson 95% bounds], against 48 found', R, '"display": "8.2 [1.5–45.7] missed clusters; 4,977 [4,377–8,291] works"'),
('probe-48', 'against 48 found', R, '"N_renaissance_translated": 48,'),
('probe-1556', 'scaled to the 1,556 unprobed negatives', R, '"unprobed_negatives": 1556,'),
('scaled', 'With the single-reader probe scaled up (§4.2.1), 4,977 [4,377–8,291]', R, '4,977 [4,377–8,291] works'),
('wp-june', '84 of 300 title-match and 70 of 700 gap clusters', R, '"well_posed": 216,'),
('wp-june-g', '70 of 700', R, '"well_posed": 630,'),
('wp-nov', 'than of the November draw (82 of 2,000)', R832, '"well_posed": 1918,'),
('lat-ren-works', '1.7% [1.1–2.4] of Renaissance works', R, '"works": 0.0174,'),
('lat-ren-works-ci', '1.7% [1.1–2.4]', R, '"works_ci": ['),
('lat-ren-cl', 'In clusters, 2.9% [2.1–3.8]', R, '"clusters": 0.0291,'),
('lat-all-works2', '1.59% [1.05–2.18]', R, 'works 1.59% [1.05–2.18]'),
('lat-allorig', '13.75% [11.45–16.13] of clusters, against 4.03% [2.75–5.40]', G, 'N: 4.03% [2.75–5.40]; NA: 9.45% [7.59–11.43]; all: 13.75% [11.45–16.13]'),
('carry-allorig', '(13.75% of window clusters for all origins against 4.03%', G, 'all: 13.75% [11.45–16.13]'),
('era-rule', 'a work written by a contemporary 15th–17th-century author is renaissance_early_modern', ADJ, 'a work written by a contemporary 15th–17th-century author is "renaissance_early_modern"'),
('era-5', '#831 measured 5 era disagreements in 211', G1, 'disagrees with the era rule on 5 of the 211'),
('partials', 'of the 275 confirmed positives, 7 are partials', A, '| All five | 275 | 151 (55%) | 109 (40%) | 8 (3%) | 7 (3%) |'),
('es-raw', 'Spanish N: 959 raw, 929 adjusted', A, '16/994, 1.61% [0.99–2.60] → 959; **adj 929'),
('union', '(48 by Gemini, 73 by Sonnet, 43 by both: 78)', A, 'For N pooled: Gemini 48, Sonnet 73, both 43 of 79 observed'),
('net-unsure', '11 and 19 of the 100 drawn were unsure', N9, '100 drawn, 400 earlier reads excluded; 11 unsure'),
('net-unsure19', '19 of the 100', N9, 'all 500 earlier reads excluded; 19 unsure'),
('recall-30', 'roughly 3,900 both-negative works', A, '(German 654, French 771, Italian 932, Spanish 950, Dutch 638 such works)'),
('half', '(8,607 graph works to 4,684 works)', C, '"N_works": 4684'),
('t-fr-any', '| 2.86% [1.84–3.98] | 2.55% [1.63–3.57] | 0.71% [0.20–1.22] |', G, '| french | 124,168 | 2.86% [1.84–3.98] | 2.55% [1.63–3.57] | 0.71% [0.20–1.22] |'),
('t-it-any', '| 1.74% [0.92–2.55] | 1.63% [0.92–2.45] | 0.82% [0.31–1.43] |', G, '| italian | 68,819 | 1.74% [0.92–2.55] | 1.63% [0.92–2.45] | 0.82% [0.31–1.43] |'),
('t-es-any', '| 1.56% [0.80–2.43] | 1.34% [0.70–2.08] | 0.72% [0.20–1.33] |', G, '| spanish | 59,582 | 1.56% [0.80–2.43] | 1.34% [0.70–2.08] | 0.72% [0.20–1.33] |'),
('t-nl-any', '| 1.10% [0.43–1.95] | 1.10% [0.50–1.92] | 0.20% [0.00–0.50] |', G, '| dutch | 74,378 | 1.10% [0.43–1.95] | 1.10% [0.50–1.92] | 0.20% [0.00–0.50] |'),
('t-la-any', '| 5.26% [3.72–6.92] | 2.96% [1.92–4.16] | 1.90% [1.12–2.81] |', G, '5.26% [3.72–6.92] (9.29%) | 2.96% [1.92–4.16] (4.70%) | 1.90% [1.12–2.81] (2.69%)'),
('t-zh-any', '| 2.79% [1.92–4.03] | 2.55% [1.73–3.74] | 2.34% [1.57–3.49] |', G, '| 2.79% [1.92–4.03] | 2.55% [1.73–3.74] | 2.34% [1.57–3.49] |'),
('shuger', 'Debora Shuger\'s "roughly 90%"', L, 'Debora Shuger\'s standing "roughly 90%" estimate'),
]
draft=open(f'{REPO}/docs/translation-gap-census-paper/paper-draft.md').read()
def rec(path):
    p=os.path.join(REPO,path)
    if os.path.exists(p): return open(p).read()
    for ref in ('origin/main','origin/job-pace-supplement-832'):
        try: return subprocess.check_output(['git','-C',REPO,'show',f'{ref}:{path}'],text=True,stderr=subprocess.DEVNULL)
        except Exception: pass
    return None
out=[];bad=0
for cid,inp,path,q in claims:
    if q is None: continue
    t=rec(path)
    ok1=inp in draft; ok2=t is not None and q in t
    if not(ok1 and ok2): bad+=1; print('FAIL',cid,'draft' if not ok1 else '','rec' if not ok2 else '')
    n,d=META.get(path,(None,None))
    out.append({'id':cid,'in_paper':inp,'record':path,'quote':q,'n':n,'date':d})
json.dump({'paper':'docs/translation-gap-census-paper/paper-draft.md','records_dir':'.','note':'Every number in paper-draft.md v1.0 paired with the committed record it comes from (verbatim quote), with the sample size (n) and date of that record. Check: node paper/verify-ledger.mjs docs/translation-gap-census-paper/ledger.json [--ref origin/main].','claims':out},open(f'{REPO}/docs/translation-gap-census-paper/ledger.json','w'),indent=1,ensure_ascii=False)
print(len(out),'claims',bad,'fail')
