---
stage: metadata
measure: [judged]
languages: [la, de, fr, it, en, nl, es, el]
scripts: [Latn, Grek]
canons: []
n_books: null
n_pages: null
verdict: "Translation network II (rebuild of #889 with a title-language check on every edition and an ancient-original rule): 16,164 source→target relations (11,977 matched, 4,187 statement-only), down from 17,008. Opus precision on a fresh 100 (400 earlier reads excluded): both match and direction right 79/89 (88.8% [80.5–93.8]), up from 66/93 (71.0%) in #889's draw 3. On the vernacular→Latin flow alone (fresh 100): 57/81 (70.4% [59.7–79.2]). Vernacular→Latin is 2,123 of 16,164 raw (13.1%); weighted by the flow's own precision 1,492.7 [1,183.2–1,722.5], 10.6% of the precision-weighted network. Its share of translations made from a vernacular falls from 49.3% raw (1500–24) to 13.5% raw (1675–99); precision-weighted 42.8% to 11.0%. Recall: 36 of 49 hand-listed vernacular→Latin found with direction (was 37); →English list, source right for 58 of 59 Latin works found (was 48). 2026-11-24."
status: informational
feeds: figure
decision: "No write. Paper C uses this network; vernacular→Latin counts are quoted with the flow-specific precision weighting, and the 14.3% headline from #889 is withdrawn. The holdings work-link queue is a review input only; writing work_id or language is a separate reviewed step."
superseded_by: null
issue: [937, 889, 782]
---
## 2026-11-24 · Translation network II: language-field and ancient-original fixes, vernacular→Latin precision, holdings queue (#937)
<!-- PRIOR ART: 2026-11-24-translation-network-889.md and its scripts (scripts/analysis/translation-network-889/), which this rebuild extends in place; the title-language classifier is new (title-lang.mjs) because nothing in the repo scores a USTC title against its language field. -->

Follows #889 (PR #913), for #782 Paper C. **Supersedes the headline figures of `2026-11-24-translation-network-889.md`.** Measurement only: nothing was written to Mongo, Supabase, `translation_catalogs` or any store a job reads. Mongo was read once, for our books' `ustc_id`, `language`, `work_id` (holdings queue). Marginal cost $0: agy CLI (gemini-3.8-flash, low thinking, concurrency 4, 0 failed calls) for language, era and direction reads; Opus subagents on the subscription for the two precision draws. Outputs (USTC numbers and our own fields only) in `scripts/analysis/eval-data/translation-network-937/`. Every figure below is read from `summary.json`, `assemble-report.json`, `title-lang-report.json`, `recall-report.json`, `holdings-report.json` and `precision-draw4.json` / `precision-draw5.json` there.

**Why.** A hand spot check on #889 found 6 of 26 relations wrong: 4 from wrong USTC language fields (Latin titles tagged Greek or Italian, a Portuguese sermon tagged Spanish) and 2 ancient Latin texts where a vernacular edition looked like the original.

**Fix 1: title-language check on every edition.** `title-lang.mjs` is a naive Bayes classifier over title tokens, trained on USTC's own labels. Of 1,362,602 editions, 1,341,476 had enough title to score. 31,398 titles read as a language other than their label, by a margin of 4 or more (22,253 of them as another of the edition's own USTC languages). The flagged editions that sit in the network (10,958) went to agy with the title and label. Its verdicts on all 11,040 reads (network plus our holdings): label wrong 5,280, label right 3,062, bilingual 2,698. The commonest wrong labels: Greek that is Latin (822), Latin that is Italian (532), German that is Latin (458), French that is Latin (454), Italian that is Latin (422). Only an agy-confirmed relabel moves an edition. 4,688 editions moved to another version of their work. 830 were relabelled to a language the cluster does not have and were set aside. 2,767 versions were left empty and 2,334 components collapsed to a single language.

**Fix 2: ancient-original rule.** If the author died before 1450 (from the author thesaurus, else an agy era read with high confidence; 5,936 era reads, 372 high-confidence pre-1450), the original is the composition language, whatever the earliest printed edition. 1,001 components take the rule (1,608 relations). It changed the original language of 42. The three ancient cases from the spot check (c153306, c429300, c44974) now have Latin originals. Where the editions of an ancient work were mixed, the 81 review-queue works went to an agy direction read, and the queue is now empty.

**Totals before → after.**

| | #889 | #937 |
|---|---|---|
| relations | 17,008 | 16,164 |
| matched / statement-only | 12,869 / 4,139 | 11,977 / 4,187 |
| multilingual components | 11,322 | 8,988 |
| into Latin, share of all | 3,366 (19.8%) | 3,081 (19.1%) |
| vernacular→Latin, share of all | 2,427 (14.3%) | 2,123 (13.1%) raw; 10.6% precision-weighted |
| median lag, matched (years) | 10 | 9 |

Top flows after the rebuild (before in brackets): Latin→German 1,186 (1,233), Latin→French 1,148 (1,184), Latin→Italian 960 (1,048), French→English 944 (958), Greek→Latin 820 (800), Latin→English 746 (740), French→Italian 661 (669), French→Latin 524 (591), French→German 517 (525), Latin→Dutch 512 (541), German→Latin 508 (574), Italian→French 503 (509), Italian→Latin 470 (541). The vernacular→Latin cells lose the most (French, German and Italian→Latin lose 67, 66 and 71), which is where the Latin-titled editions with vernacular labels sat.

**Precision.** One Opus reader per relation, with the USTC dump, its own knowledge and web search (USTC's pages are JS-only). The scorer counts "unsure" out of n.
- *Draw 4, whole network* (seed 9374, 100 drawn, 400 earlier reads excluded; 11 unsure). Right match 81/89 (91.0% [83.3–95.4]). Right direction given a right match 79/81 (97.5%). Both right 79/89 (88.8% [80.5–93.8]). In #889's draw 3 the figures were 74/93, 66/74 and 66/93 (71.0%). By kind (both right): matched 53/58 (91.4%), statement-only 26/31 (83.9%). By rule: agy 19/20, statement 37/42, earliest 14/17, ancient 9/10.
- *Draw 5, vernacular→Latin only* (seed 9375, 100 of the 2,123 drawn, all 500 earlier reads excluded; 19 unsure). Right match 63/81 (77.8% [67.6–85.5]). Right direction given a match 57/63 (90.5%). Both right 57/81 (70.4% [59.7–79.2]). By kind: matched 43/63 (68.3%), statement-only 14/18 (77.8%). By rule: statement 23/28, earliest 15/22, agy 18/29. The flow is markedly less precise than the network. Readers' reasons for the 18 wrong matches include remaining wrong language labels (an English or Spanish book tagged Latin), a different work or part by the same author, and one bilingual book catalogued twice. Several unsure cases are parallel Latin and vernacular issues of the same year, where the direction cannot be established.

**Vernacular→Latin, by period** (share of the translations made *from* a vernacular that went *into* Latin; raw #889 → raw #937 → #937 precision-weighted; `summary.json` `by_period` and `vernacular_to_latin_adjusted`):

| period | #889 | #937 raw | #937 weighted | #937 raw count |
|---|---|---|---|---|
| 1475–99 | 39.2% | 35.4% | 29.3% | 34 |
| 1500–24 | 46.9% | 49.3% | 42.8% | 68 |
| 1525–49 | 41.8% | 42.7% | 36.8% | 143 |
| 1550–74 | 36.1% | 35.0% | 29.8% | 252 |
| 1575–99 | 28.6% | 27.1% | 22.7% | 263 |
| 1600–24 | 26.6% | 26.1% | 21.9% | 442 |
| 1625–49 | 22.7% | 20.7% | 17.1% | 273 |
| 1650–74 | 22.3% | 20.7% | 16.9% | 363 |
| 1675–99 | 15.2% | 13.5% | 11.0% | 274 |

The shape holds: a falling share, while the absolute count still peaks in 1600–24. The level is lower. The weighting gives vernacular→Latin relations draw 5's per-kind precision and every other relation draw 4's. It assumes precision does not vary by period, which the paper must state. `flows.csv` adjusts every cell with draw 4 only; `flows.mjs --flow-precision` produces the flow-specific figures.

**Recall** (`recall-report.json`). Hand-listed vernacular→Latin: 36 of 49 in frame found with direction (was 37), and 39 the same work in any direction (was 41). Machiavelli's *Discorsi* dropped out. #889 had "found" it only through a Latin-titled edition tagged Italian, which is now relabelled, and the true 1531 Italian editions were never in the cluster. Boehme's *Aurora* is no longer one multilingual work. The Montaigne negative control is still not a false positive. →English list (census #882; N = English made from the work's own language, V = via a third language): N 75 of 154 found, as before. The census source equals our source for 73 (was 63), all of the gain in Latin works (48 → 58 of 59 found), which is the ancient rule working. V: 28 of 113 found, 4 with matching source (was 5).

**Holdings work-link queue (part 3, read-only).** 4,422 of our books carry a `ustc_id`, and 4,207 of those are in the frame. 1,191 sit in the network: 1,118 in a matched cluster and 73 statement-only. Their role is translation in 470 cases and original in 721. We hold the original by USTC id or `work_id` for 275 and another translation for 534. The original is not held for 195. Evidence of the tying relation: statement 344, agy 245, earliest 314, composition 288 (ancient counts as composition). The proposal tally:

| proposal | books |
|---|---|
| already linked by `work_id` | 467 |
| translations not held | 377 |
| original not held | 153 |
| link to a held other version | 130 |
| link to a held original | 64 |

Language flags: 150 of our books' USTC editions fail the title check. agy read them: label right 53, label wrong 71, bilingual 26. Where the label is wrong, our own `language` already agrees with agy for 59, agrees with the wrong USTC label for 5, and with neither for 7. Files: `holdings-work-link-queue.jsonl` (ranked statement > agy > earliest > composition) and `holdings-language-flags.jsonl`. Any write of `work_id` or `language` follows `work-identity.md` and `language-fields.md` and is a separate, reviewed step.

**Limits.** The classifier only sees titles, so a wrong label on a title too short to score (21,126 editions) is not caught. Draw 5's 19 unsure cases (mostly same-year parallel issues) are out of n, so 70.4% is precision among decidable cases. One reader per relation, no second read.
