---
stage: metadata
measure: [judged]
languages: [fr, it, es, nl, de]
scripts: [Latn]
canons: []
n_books: null
n_pages: null
verdict: "Phase-11 vernacular works split less than the Latin clusters of §5.10 did: 20.8% (German) to 31.1% (French) of sampled works share their work with another phase-11 work, against 43.6% for Latin. Over-merge is 2.6–5.3%. Translated works split more than untranslated ones (mean k 2.3–4.3 vs 1.4–1.6). After the correction, translated counts fall by about a third to three-quarters: German N+V 4,665 -> 3,036 [1,660–4,638], French N+V 4,568 -> 2,838 [1,096–4,855]. Name-variant splits are rare (0.1–0.7%). A Wikidata work item is found for 0.3–2.1% of works. The works catalogue has no entries in these languages."
status: informational
feeds: figure
decision: "Use the corrected work counts in the paper's vernacular section (#782) next to the raw phase-11 counts, and label k a floor. Rerun work-split-estimate.mjs on #783's n=1,000 finals when they land. Nothing is written back to Mongo (out of scope per #786)."
superseded_by: null
issue: [786, 782]
router_evidence: "none — a catalogue-identity measurement, no OCR or translation route"
---
## 2026-11-23 · Does phase-11 grouping split vernacular works? (#786)
<!-- PRIOR ART: scripts/analysis/gap-validation-cluster-audit.mjs and gap-validation-counts.mjs (translation-gap-paper.md §5.10). They are wired to the June Latin cluster frame (stratified weights, the work_cluster_id key, paid flash-lite). This audit reuses their questions and their m/k arithmetic on the uniform phase-11 frames of translation-share-sample.mjs, adds an author-name-variant channel (authors thesaurus + Wikidata aliases) and a Wikidata work column, and runs only on subscription CLIs. -->

**Why.** §5.10 found that the Latin grouping splits works often (43.6% [39.8–47.4] of clusters share their work with another cluster; over-merge 1.9%). Splits were concentrated on the translated works (mean k 5.8 translated vs 2.1 untranslated), so the raw translated count was too high. The vernacular translated shares (#7751, October; German n=1,000, 2026-11-03) count phase-11 works, and nobody had audited that grouping. Author-name variants (Cicero / Cicerón, Saumaise / Salmasius) had never been searched.

**Frames.** For each language, `translation-share-sample.mjs` drew n=1,000 with seed 7751. Rows 001–300 match October's frames exactly, with 0 mismatches. Newspaper issues (works where no edition has a USTC sn) made up French 149, Dutch 278 and German 314 of the 1,000 draws. Italian and Spanish drew none.

**Method** (`work-split-audit.mjs`).
- `--prep` builds one packet per sampled work. A packet lists the work's distinct edition titles and up to about 30 other phase-11 works from three channels:
  - `same_author`: the same surname stem.
  - `name_variant`: surnames from the `authors` thesaurus variants and aliases, plus Wikidata aliases of the author's QID. The QID comes from the thesaurus, or from a Wikidata search that requires an exact name match, a human, and a birth before the print year.
  - `rare_title`: shares a title token rarer than about N/55.

  A packet also lists up to 6 Wikidata work items: the author's P50 works ranked by title overlap, plus a title search.
- The judge answers three questions. How many works does the group hold (m)? Which other groups are the same work (so k = 1 + those)? Which Wikidata item, if any, is the work?
- Two judges:
  - `agy` (gemini-3.8-flash-low, subscription, 5 works per call) on every non-issue work. The smoke test agreed with one-work calls on 11 of 12.
  - Claude Sonnet (`claude -p`, one work per call) on a seeded 200 per language.
- Newspaper issues count as k = m = 1. Derek's inbox note (2026-11-23) asked to check this on a seeded 50 issues per language (`--issues-sample 50`), built over a candidate pool that includes the other issues. Result: French, Dutch and German each gave 0 of 50 split and 0 of 50 over-merged, so the assumption holds.
- `work-split-estimate.mjs` applies the §5.10 arithmetic. A work counts m/k, and a translated one 1/k. Totals are the frame pool × the sample mean. The interval is a 2,000-rep bootstrap over works, seed 786.
- Translation verdicts come from October's finals (n=300 for fr/it/es/nl) and the German n=1,000 finals. Each has its N/V/E/X origin tags: N = composed in the language, V = a translation of a third-language work that exists in English, E = translated from English, X = claim not supported.

### Result (agy judge, all 1,000 per language)

| | French | Italian | Spanish | Dutch | German | Latin §5.10 |
|---|---|---|---|---|---|---|
| frame pool (phase-11 works) | 124,168 | 68,819 | 59,582 | 74,378 | 221,931 | 366,205 clusters |
| **split** (k > 1) | **31.1%** [27.9–34.3] | **25.1%** [22.7–27.8] | **21.4%** [19.0–23.8] | **29.2%** [26.0–32.4] | **20.8%** [17.6–24.0] | 43.6% [39.8–47.4] |
| over-merge (m > 1) | 4.6% [3.2–6.0] | 4.1% [2.9–5.3] | 5.3% [3.9–6.7] | 4.3% [2.9–5.8] | 2.6% [1.5–3.9] | 1.9% [1.0–3.0] |
| split through a name variant | 0.1% [0.0–0.4] | 0.4% [0.1–0.8] | 0.2% [0.0–0.5] | 0.4% [0.0–1.0] | 0.7% [0.1–1.4] | not searched |
| mean k (not issues) | 1.72 | 1.57 | 1.40 | 1.61 | 1.41 | |
| k = 1 / 2 / 3 / 4–5 / 6–10 / 11+ | 586/172/39/29/14/11 | 749/145/40/42/17/7 | 786/151/31/19/8/5 | 511/121/38/35/14/3 | 543/75/33/27/8/0 | |
| k max | 21 | 19 | 20 | 17 | 10 | |
| mean k, translated (any) | 2.48 [1.26–4.65] | 4.25 [2.13–7.58] | 3.43 [1.87–5.92] | 3.50 [1.96–5.28] | 2.33 [1.57–3.30] | 5.8 [4.8–7.0] |
| mean k, untranslated (not issues) | 1.62 [1.43–1.85] | 1.41 [1.28–1.58] | 1.38 [1.23–1.55] | 1.45 [1.30–1.61] | 1.38 [1.31–1.45] | 2.1 [1.9–2.4] |
| works corrected (m/k) | 113,444 [108,383–119,684] | 64,629 [61,655–68,286] | 58,489 [55,948–61,336] | 68,172 [66,412–70,050] | 214,479 [205,986–225,078] | 266,593 |
| Wikidata work item found | 2.1% [1.2–3.1] | 1.6% [0.9–2.4] | 1.6% [0.9–2.4] | 1.1% [0.4–1.9] | 0.3% [0.0–0.7] | |
| `works` catalogue entry | 0 (no entries in this language) | 0 | 0 | 0 | 0 | |

The k distributions count non-issue works only (French 851, Dutch 722, German 686; Italian and Spanish 1,000).

**Translated counts, raw → corrected.** The French, Italian, Spanish and Dutch rows rest on October's n=300 verdicts. German rests on its n=1,000 verdicts.

| | verdicts | N: composed in the language | N + V | any English (N+V+E) |
|---|---|---|---|---|
| French | 299 | 1,661 → **1,246** [204–2,664] | 4,568 → **2,838** [1,096–4,855] | 8,721 → 6,783 [3,880–10,209] |
| Italian | 295 | 1,166 → **242** [45–507] | 2,799 → **1,325** [505–2,253] | same as N+V (no E) |
| Spanish | 299 | 996 → **360** [49–871] | 2,391 → **1,197** [479–2,095] | 2,790 → 1,496 [661–2,469] |
| Dutch | 299 | 498 → **187** [0–531] | 1,990 → **911** [276–1,834] | 4,478 → 2,486 [1,295–3,894] |
| German | 999 | 1,333 → **689** [119–1,451] | 4,665 → **3,036** [1,660–4,638] | 5,332 → 3,703 [2,181–5,517] |

The German raw counts equal the 2026-11-03 note's (1,333 / 4,665 / 5,332), which confirms the estimator reads the same verdicts. Eight of French's 21 positives are newspaper issues tagged E (English news reprinted in French). That is why French "any" drops to 3,426 [1,504–5,654] once issues are excluded, while N and N+V barely move.

**Agreement, agy vs Sonnet (the same 200 packets per language).**

| | split agree | κ | split agy / Sonnet | Jaccard of same-work sets | over-merge agy / Sonnet | mean m/k agy / Sonnet |
|---|---|---|---|---|---|---|
| French | 0.915 | 0.817 | 70 / 77 | 0.754 | 10 / 9 | 0.849 / 0.823 |
| Italian | 0.950 | 0.876 | 52 / 60 | 0.789 | 5 / 7 | 0.873 / 0.861 |
| Spanish | 0.960 | 0.885 | 44 / 46 | 0.790 | 8 / 7 | 0.956 / 0.946 |
| Dutch | 0.935 | 0.849 | 59 / 66 | 0.751 | 6 / 6 | 0.863 / 0.830 |
| German | 0.955 | 0.861 | 37 / 44 | 0.754 | 8 / 9 | 1.031 / 1.006 |

Sonnet names a few more splits in every language. The agy m/k factor is 0.01–0.03 above Sonnet's, so the agy-corrected counts lean slightly high, the same direction as k being a floor.

**Hand read.** I read 41 split or merge verdicts by eye: all 14 name-variant splits, plus a seeded draw of the others. 38 hold. Two look wrong:
- SP885: Rivera's *Rosario* joined to Ribera's *Los exercicios, y indulgencias del rosario*.
- DU891: Heemskerck's *Minne-kunst* joined to a collection that contains it.

One is arguable: GE147, Lindener's adaptation of Savonarola's sermons, joined to editions catalogued under Savonarola. It counts as the same work under the rule that a translation is the same work. The name-variant channel finds real cases (Saumaise / Salmasius, Komenský / Comenius, Sannazaro / Sannazzaro, Schwartz / Nigrinus), but they are rare.

### What it means
- **The vernacular denominators are robust.** Correcting for splits and over-merges moves the work totals by 2–9%: the works factor is 0.91–0.98. Splits and over-merges roughly cancel, unlike Latin (366,205 → 266,593).
- **The translated counts are not robust.** A translated work spreads over 1.5–3× as many phase-11 works as an untranslated one (mean k), so the corrected translated counts are about 35–80% below the raw ones (N+V: French −38%, Italian −53%, Spanish −50%, Dutch −54%, German −35%). This is the same direction as §5.10, but smaller: mean k translated is 2.3–4.3 here against 5.8 for Latin.
- **The positives are few** (12–24 per language), so the corrected intervals are wide. N alone rests on 2–6 positives per language.
- **There is no shared work identifier to lean on yet.** Wikidata has a work item for at most about 2% of sampled works, and the `works` catalogue has none in these languages. A shared definition of a work, for the paper, the first-translation badge and `books.work_id`, would have to be built from the judged same-work sets (k), not looked up.

### Limits
- **k is a floor.** The judge sees at most about 30 candidates, so a famous work with more same-work groups than that is under-split (k max 10–21). The corrected counts are upper bounds.
- **Titles only.** Neither judge opened a URL or a page. Both judges are models, and there is no human gold set.
- **The translated rows for fr/it/es/nl rest on n=300.** #783 (job share-vernac-783) is extending them to n=1,000. Rerun `work-split-estimate.mjs` with `--verdicts` pointing at its finals; the k files here already cover all 1,000 per language.

### Reproduce
- Inputs: the `work-graph-<lang>.jsonl` and `ustc-<lang>-editions.jsonl` used by translation-share-sample.mjs, read-only from Supabase and Mongo (`authors`).
- Prep: `node --env-file=.env.production.local scripts/analysis/work-split-audit.mjs --prep --lang <lang> --out DIR --cache DIR`, plus `--issues-sample 50` for the issue check.
- Judging:
  - `work-split-audit.mjs --judge agy --lang <lang> --out DIR` (with `--issues-sample 50` for the issue packets).
  - `work-split-audit.mjs --judge sonnet --subset 200 --lang <lang> --out DIR`.
- Estimate: `work-split-estimate.mjs --dir DIR --frames <translation-share dir> --verdicts <lang>=<final-verdicts.jsonl>,... --tags <origin-tags.json>,... --json ... --export ...`.
- Committed outputs:
  - `scripts/analysis/eval-data/work-split-786-<lang>.jsonl`: one row per sampled work, with k, m, the same-work works and their channel, the Wikidata QID, and Sonnet's k and m where judged.
  - `scripts/analysis/eval-data/work-split-786-estimate.json`: every statistic with its bootstrap interval, the positives, the issue check and the agreement.
- Raw judge replies are in the job scratch (archived to R2).
- Cost: $0 marginal. agy and Claude ran on subscriptions; Wikidata is keyless.
