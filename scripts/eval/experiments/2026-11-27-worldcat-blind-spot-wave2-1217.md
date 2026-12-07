---
stage: metadata
measure: [judged]
languages: [la, de, fr, it, nl, es]
scripts: [Latn]
canons: []
n_books: 1070
n_pages: null
verdict: "Second WorldCat sample of the census paper's blind spot: 1,000 works every instrument called untranslated and 70 known translations, judged blind. WorldCat found 53 of 70 known translations (75.7% [64.5–84.2]) and five English translations among the 1,000: four origin N (two complete, two excerpts), one V. Pooled with wave 1 on the six frame languages, WorldCat alone: recall 80 of 110 (72.7% [63.7–80.2]); origin-N hidden rate 5 of 1,200 (0.42% [0.18–0.97]); weighted by the frame's language shares 0.27% [0.08–0.91]; corrected for recall, point 0.37% and upper bound 1.43% (unweighted 0.57% and 1.52%). The two waves agree (wave 1: 1 of 200, recall 27 of 40; wave 2: 4 of 1,000, recall 53 of 70)."
status: informational
feeds: figure
decision: "No write to any store. Paper C v1.5: the two hidden rows of §4.5 become 1.68% (point) and 2.73% (95% bound), from 1.98% and 5.90%; the weighted pooled figure is the one used."
superseded_by: null
issue: [954, 1217]
---
## 2026-11-27 · A larger WorldCat sample of the blind spot (#1217)
<!-- PRIOR ART: scripts/eval/experiments/2026-11-26-worldcat-blind-spot-954.md (wave 1, 270 works; same fetch, same screen and verify stages, same counting rules) and scripts/analysis/translation-gap-paper-954/worldcat-summary.mjs (wave 1's counter; it reads one wave and writes into wave 1's folder, which must stay byte-identical for the ledger, so wave 2 adds the sibling worldcat-pooled-summary.mjs). -->

Part of Paper C (#954). Measurement only: nothing was written to Mongo, Supabase or any store a cron reads. Cost $0 marginal: the WorldCat key is on loan from TU Delft Library for this research, and the judging ran on the Claude subscription (1,070 Sonnet screen calls, 100 Opus verify calls including 3 retries of a reply that did not parse).

**What ran.** `worldcat-wave2-sample.py` (seed 1217) drew, from the pools of #831 and leaving out wave 1: 100 Latin, 175 each German, French, Italian and Dutch, and 200 Spanish works every instrument called untranslated, and the 70 remaining known translations in those languages. Name variants (Sonnet, no tools) and the WorldCat fetch ran on the laptop that holds the key: 2,911 queries answered with HTTP 200; three author queries the server answered with 500 on every try were replaced by narrower stand-ins; one French work (FR372) has a blank title and no author, so nothing was searched, and it stays in the sample as searched with no records. 881 works returned at least one record (40,321 records). On the job box, `offline-probe.mjs --stage screen` kept a candidate for 97 works and `--stage verify` (Opus, WebSearch and WebFetch) judged each. Controls and negatives were shuffled and unlabelled; the answer key was opened after verify finished.

The data are in `scripts/analysis/eval-data/translation-gap-paper-954/worldcat-api-wave2/`: `screen.jsonl.gz`, `verify.jsonl`, `finds-origin.json`, `summary.json`, `tables.md`. `node scripts/analysis/translation-gap-paper-954/worldcat-pooled-summary.mjs` recomputes both from wave 1's and wave 2's files (it reads `search.jsonl.gz` directly).

**Origin of the finds.** Each of the five negatives judged translated was checked again by opening the evidence, not taken from the verify row (`finds-origin.json`):
- FR060, N, complete: the 1695 French capitation *Tarif* is translated in full inside *The French King's Declaration for settling the general poll-tax* (London, 1695), catalogued under the Declaration.
- SP019, N, complete: the 1623 Spanish relation of miracles at Munebrega is printed in English in *The Theater of Iaponia's Constancy* (Saint-Omer, 1624), "faithfully translated out of Spanish originalls".
- IT533, N, excerpt: one sermon of Savonarola's Ruth and Micah cycle (the Venice 1520 *Prediche per tutto l'anno*), in *Selected Writings* (Yale, 2006).
- FR096, N, excerpt: some poems of Deshoulières in Shapiro, *French Women Poets of Nine Centuries* (2008); which poems, no page opened shows.
- G199, V: a 1540 Vulgate; the Latin is itself a translation, and the Dumbarton Oaks Douay-Rheims is its English.
Nine more stayed uncertain and count as not found.

**Result** (copied from `tables.md`). Frame languages only, WorldCat alone; Chinese (wave 1 only) is in no pooled denominator.

| | recall on controls | origin-N rate | corrected point | corrected upper |
|---|---|---|---|---|
| wave 1 | 27 of 40, 67.5% [52.0–79.9] | 1 of 200, 0.50% [0.09–2.78] | 0.74% | 5.34% |
| wave 2 | 53 of 70, 75.7% [64.5–84.2] | 4 of 1,000, 0.40% [0.16–1.02] | 0.53% | 1.59% |
| pooled | 80 of 110, 72.7% [63.7–80.2] | 5 of 1,200, 0.42% [0.18–0.97] | 0.57% | 1.52% |
| pooled, weighted | (pooled) | 0.27% [0.08–0.91] | 0.37% | 1.43% |

The weighted rate gives each language its share of the frame's untranslated works (frame_works − N_works in `combined-n.json`: Latin 39.2%, German 21.5%, French 14.0%, Italian 9.6%, Spanish 8.7%, Dutch 7.0%), with a Wilson interval on Kish's effective n (828). The paper uses it, because §4.5 multiplies the rate by the frame's untranslated works. It is lower than the unweighted rate because none of the 200 Latin works had an origin-N find. Counting only complete or substantial finds (3 of 1,200), the weighted upper bound is 1.14%.

In the paper's §4.5 the hidden rows move from 13,412 works (1.98%) and 39,957 (5.90%) to 11,380 (1.68%) and 18,524 (2.73%). The larger sample moved the estimate down, not up.

**Limits.** The correction assumes WorldCat finds hidden translations as often as it found the known ones; the known ones are those the web searches had already found, so hidden ones may be harder to find and the true rate higher. An uncertain verdict counts as not found. Wave 1's "both probes" recall (34 of 45) is not pooled: the OpenAlex and Crossref probe was not run on wave 2. Five finds are few, and the per-language figures say little; German had 3 controls in wave 2. Two of the four N finds are excerpts, which the headline does not count, so the paper's rows lean high on that account. FR096's extent rests on a bookseller's list of the anthology's poets. IT533's tie to the 1520 edition is inferred from the 1540 reprint's contents. If all 12 uncertain verdicts in the frame languages were finds, the weighted bound would be 3.47% (share 4.74%). The rate is measured on works every instrument called untranslated and applied to every frame work not found translated, a larger count, so the rows lean high on that account too. The Wilson interval on Kish's effective n is approximate with five finds; an independent check put a stratified Jeffreys upper at about 1.02% against 0.91%.
