---
stage: metadata
measure: [judged]
languages: [la, de, fr, it, en, nl, es, el]
scripts: [Latn, Grek]
canons: []
n_books: null
n_pages: null
verdict: "A USTC translation network to 1700: 11,322 multilingual works, 17,008 source→target relations (12,869 matched across editions, 4,139 from title-page statements only). Opus precision on 100 relations of the final network, drawn apart from the 300 read before: right match 74/93 (79.6% [70.3–86.5]), right direction given a right match 66/74 (89.2%), both 66/93 (71.0% [61.1–79.2]). Recall: 37 of 49 hand-listed vernacular→Latin translations found with direction (41/49 same work any direction); Drebbel's Elementen found. Vernacular→Latin is 2,427 of 17,008 relations (14.3%); its share of translations made from a vernacular falls from 46.9% (1500–24) to 15.2% (1675–99), while the absolute count peaks 1600–24 (475). 2026-11-24."
status: superseded
feeds: figure
decision: "No write. Paper C uses the final network with flows adjusted by per-kind precision from draw 3, states recall from both hand lists, and reports the composition rule as weak."
superseded_by: "2026-11-24-translation-network-937.md"
issue: [889, 782]
---
## 2026-11-24 · Translation network from USTC, 1450–1700: who translated what into what, and how much into Latin (#889)
<!-- PRIOR ART: scripts/analysis/catalogue-instrument-785/ and the #783 work graph (PR #807) for the frame and title keys; #786 (PR #795) for author variants; #787 (PR #816); census works.csv (#882) for the English recall list. None of them builds cross-language relations, so the network scripts are new: scripts/analysis/translation-network-889/. -->

Part of #782, Paper C. Measurement only. Nothing was written to Mongo, Supabase, `translation_catalogs` or any store a cron reads. Marginal cost $0: Gemini through the agy CLI (flash, low thinking, concurrency 4, 0 failed calls) for match and direction adjudication, Opus subagents on the subscription for the precision check. Scripts are in `scripts/analysis/translation-network-889/`; outputs (USTC ids and our own fields only, per #882) in `scripts/analysis/eval-data/translation-network-889/`. Every number below was read from `summary.json`, `assemble-report.json`, `recall-report.json` and the three `precision-draw*.json` files.

**Method.** Works are grouped across languages by author (variants from #786), normalized title and agy adjudication of borderline pairs (23,249 borderline edges judged, 12,588 accepted; 4,996 edges added by a title check). Each multilingual work gets an original language and, per translated version, a source language, by the first matching rule: an explicit title-page statement ("translated out of the French"; 6,570 relations), agy reading the editions (4,242), the earliest dated edition (5,066), or the composition language of the author (1,130). Statements that name a source but whose source edition is not in the frame stay as statement-only relations (4,139; 2,389 target-only statements could not be placed). Filters added after draw 1: wrong USTC language fields judged from the title language (722 versions, 168 statement relations, 3,728 editions set aside), same-title "translations" (471 + 826 edition sets) and serial annuals (89).

**Precision (Opus, one reader per relation, USTC dump plus the reader's knowledge; USTC's web records are JS-only, so few outside lookups).**

| draw | network | n (judged) | right match | direction given match | both |
|---|---|---|---|---|---|
| 1 (seed 889) | before filters | 200 (189) | 145/189 76.7% [70.2–82.2] | 128/145 88.3% | 128/189 67.7% [60.8–74.0] |
| 2 (seed 8892) | version-level filter variant | 100 (91) | 77/91 84.6% [75.8–90.6] | 69/77 89.6% | 69/91 75.8% [66.1–83.5] |
| 3 (seed 8893) | **final**, excluding draw 1–2 items | 100 (93) | 74/93 79.6% [70.3–86.5] | 66/74 89.2% [80.1–94.4] | 66/93 71.0% [61.1–79.2] |

Draw 3 by kind and rule (both right): matched 49/72 (68.1%), statement-only 17/21 (81.0%); rule agy 17/19 (89.5%), statement 27/38 (71.1%), earliest 21/31 (67.7%), composition 1/5 (20.0%). Unsure: 11, 9 and 7. The filters were designed on draw 1's failures (wrong USTC language field about 19 of 44 wrong matches, serial annuals 4, statement-parser bugs 8 of 43 statement-only), so draw 3 is the unbiased check on the final network. `flows.csv` adds an adjusted count per cell using draw 3's per-kind precision.

**Recall.**
- Vernacular→Latin hand list (`recall-vernacular-latin.json`): 53 cases, 49 in the USTC frame; 37/49 found with the right direction, 41/49 grouped as the same work in any direction. Before agy adjudication it was 24/50. Montaigne's Essais is a negative control (no Latin translation before 1700) and produced no false relation. Four regexes in the list first matched other works (Grotius, Bodin, Münster, Galileo); fixed and logged in the file's `about`.
- →English, from the census works (#882; origin tags N = native to the language, V = via a third language): N 75 of 154 in frame found (63 with the census source = our source); V 28 of 113 (5). Before agy: N 36/154, V 14/113. Recall is much lower for V (English made through a third language) than for N.
- **Drebbel** (Een kort Tractaet van de Natuere der Elementen, Haarlem 1604 → De natura elementorum): found, work c80707. USTC has no 1604 Haarlem edition; its earliest Dutch is 1621, German 1608 (Leiden), Latin 1621 (Hamburg). agy calls Dutch the original, the German from the Dutch (lag −13, because the first Dutch edition is missing) and the Latin from the German.

**Results (final network, 17,008 relations, translations dated 1450–1700).**
- Vernacular→Latin: 2,427 (14.3% [13.8–14.8]); anything into Latin: 3,366 (19.8% [19.2–20.4]).
- Top flows: Latin→German 1,233; Latin→French 1,184; Latin→Italian 1,048; French→English 958; Greek→Latin 800; Latin→English 740; French→Italian 669; French→Latin 591; German→Latin 574; Latin→Dutch and Italian→Latin 541 each.
- Share of translations made from a vernacular that went into Latin, by 25-year bin of the translation's first edition: 1475–99 49/125 (39.2%); 1500–24 82/175 (46.9%); 1525–49 168/402 (41.8%); 1550–74 291/805 (36.1%); 1575–99 300/1,050 (28.6%); 1600–24 475/1,784 (26.6%); 1625–49 321/1,415 (22.7%); 1650–74 407/1,829 (22.3%); 1675–99 319/2,096 (15.2%). 1450–74 (8/11) and 1700 (7/93) are too thin to read. Latin keeps gaining vernacular sources in absolute numbers until 1600–24, then its share falls; it has not stopped being a target by 1700.
- Lag from the original's first edition to the translation's: median 10 years (p25 2, p75 28) over the 10,923 matched relations with a non-negative lag. 826 of the 11,749 dated matched relations have a negative lag (translation dated before the original); they are excluded from the median and are mostly lost or uncatalogued first editions (Drebbel) or manuscript circulation.

**Limits.** Print only, and only what USTC holds, to 1700. Lost or uncatalogued first editions and manuscript circulation mislead the earliest-edition rule (the negative lags). Cross-language grouping is harder than within-language (→English recall 49% for N, 25% for V). The adjusted flows assume precision is constant within a kind across language pairs and periods. Readers relied on the USTC dump and their own knowledge. Draw 3 excluded the 300 items read earlier, so it is a fresh sample of the rest of the network, not of all of it. The composition rule is weak in every draw (6/9, 3/5, 1/5); the 1,130 relations it decides are the least reliable part of the network.
