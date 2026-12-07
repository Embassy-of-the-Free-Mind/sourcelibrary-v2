---
stage: metadata
measure: [judged, agreement]
languages: [la]
scripts: [Latn]
canons: []
n_books: 2000
n_pages: null
verdict: "Full second search of the November Latin sample (2,000 window clusters). Sonnet read the 1,556 agy negatives it had not read, and Opus verified all 58 new flags. Confirmed origin-N translations rose from 124 to 155. The Renaissance origin-N share is 4.1% [3.1–5.1] of clusters (paper: 2.9% [2.1–3.8]) and 2.8% [2.0–3.7] of works (paper: 1.7% [1.1–2.4]). The Chapman agy-vs-Sonnet adjustment gives 4.2% [3.2–5.2] and 2.8% [2.0–3.7]. The Latin pace is 22.1/yr [12.2–33.5] (paper: 14.9 [7.4–24.2]), or 14.0/yr without five weak recents. agy found 47 of the Chapman 68.3 Renaissance N positives (sensitivity 0.69), Sonnet found 64 (0.94). 2026-11-26."
status: informational
feeds: figure
decision: "No write. The paper session replaces §4.2.1's single-search November figures with these, and the unexplained gap to the June Opus-rescored 4.5% [3.0–6.1] shrinks from 1.6 points to 0.4. The paper draft and ledger.json are not edited here."
superseded_by: null
issue: [1006, 954]
---
## 2026-11-26 · Latin: a full second search of the November sample (#1006)
<!-- PRIOR ART: scripts/analysis/pace-supplement-loop.sh and pace-supplement-select.mjs (#832: the same reader with the same flags, but on agy positives plus a 10% probe of negatives); scripts/analysis/translation-share-two-instrument.mjs (#783: the Chapman two-search estimator, whose formula is reused); pace-supplement-estimate.mjs, latin-share-reconcile.py and pace-restated.py (#832/#954), each extended by a flag, with default outputs unchanged. -->

Part of #954, the translation-gap census paper. This is measurement only: nothing was written to Mongo, Supabase or any production store. The reads ran as Sonnet and Opus through `claude -p` on the box's subscription, under the pace guard. They used about 14 points of one account's week, and marginal cost was $0.

**Why.** The paper's November Latin share (§4.2.1: 2.9% [2.1–3.8] of Renaissance-composed clusters, origin N) rested on a single full search. agy (Gemini 3.8 Flash) read all 2,000 clusters. Sonnet read only agy's 255 flags and a seeded probe of 189 of agy's 1,745 negatives (`probed()` in `pace-supplement-select.mjs`). The probe found one confirmed N translation agy had missed. Scaled up, that suggested 8.2 [1.5–45.7] missed clusters.

**What was run.**
1. Input: every Latin work whose agy read is negative (not `flagged()`) and that has no Sonnet row. That gave **1,556** works, exactly 1,745 − 189.
2. Sonnet blind read: `gap-validation-cli-adjudicate.mjs --lang latin --model sonnet`, concurrency 4, appended to `latin-sonnet.jsonl`. The pace guard held the account to 2–3 slots for most of the run. 19 calls timed out waiting for a slot, and a second pass at concurrency 2 read all 19 (0 FAIL left).
3. Opus verify: `--model opus --verify latin-agy.jsonl,latin-sonnet.jsonl` over the whole frame. It reads every work either search flags and skips the 257 already verified. It ran 72 works (14 alongside the Sonnet read, 58 after it), with 0 FAIL.
4. Recompute: `pace-supplement-estimate.mjs --full-second`. This new flag means every agy negative is settled by its own Sonnet read, the probe multiplier is 1, and a Chapman adjustment is applied (below). Then `pace-restated.py --results/--recap/--out` and `latin-share-reconcile.py --r832/--t832/--out`. Without the new flags all three scripts reproduce their committed outputs exactly (checked).

**What Sonnet found.** Of the 1,556 negatives, Sonnet flagged 72: 41 translated/same work, 8 translated/other source language, 14 uncertain, 9 containers. Opus then split those flags as follows:
- 31 confirmed N, same work: 19 Renaissance, 8 antiquity, 4 medieval.
- 14 confirmed V: English made from a third language.
- 23 rejected (X).
- 4 others: 3 N with relationship "different source language" (not counted in the share) and 1 uncertain/partial.

Across the sample, confirmed N translations rose from **124 to 155**. 32 of them were found only by Sonnet (31 here, plus 1 from the probe) and 10 only by agy.

**Renaissance-composed Latin, origin N, 1480–1620 window, new sample only (same definitions and cluster-to-work correction as results-832).**

| | paper (#832, one full search) | full second search (#1006) | + Chapman agy vs Sonnet |
|---|---|---|---|
| clusters | 2.9% [2.1–3.8] | **4.1% [3.1–5.1]** | 4.2% [3.2–5.2] |
| works | 1.7% [1.1–2.4] | **2.8% [2.0–3.7]** | 2.8% [2.0–3.7] |
| any origin, clusters | 3.6% [2.7–4.5] | 5.1% [4.1–6.2] | 5.3% [4.2–6.4] |
| untranslated Renaissance works (stock) | 112,077 | 111,201 | 111,138 |

- **Chapman, Renaissance N.** There are 67 confirmed positives. agy said "translated" on 47, Sonnet on 64, and both on 44, so N̂ = 68.3. That puts agy's sensitivity at 0.69, Sonnet's at 0.94 and the union's at 0.98. For any origin: 84 observed, agy 58, Sonnet 79, both 53, N̂ = 86.4.
  - The adjustment is recomputed in every bootstrap replicate.
  - It assumes the two searches miss independently. Both are web searches from the same card, so the true miss rate of the union is probably higher than 2%.
- **With the June 846 included as a census (n = 3,000):** clusters 4.1% [3.2–5.1], works 2.8% [2.0–3.6].
- **All clusters as denominator** (`latin-share-reconcile-1006.json`; the paper's vernacular-style figure): clusters 3.52% [2.73–4.36] (#832: 2.50%) and works 2.56% [1.85–3.32] (#832: 1.59%). Applied to Latin works of 1400–1700, that is **6,815 [4,923–8,854]** origin-N works (#832: 4,248 [2,802–5,821]).
- **Against June.** June's Opus-rescored share is 4.5% [3.0–6.1] (`latin-share-reconcile.json`, step `opus_N_opus_era`). The 1.6-point gap the paper could not explain (§4.2.1) shrinks to 0.4 points. The second design difference the paper names (Sonnet reading only a probe of the negatives) accounts for about 1.2 of the 1.6 points.
- **The probe's forecast.** The probe predicted 8.2 [1.5–45.7] missed clusters (N, any era). The full read found 31. That is inside the interval but near its upper side, so a 10% probe would have understated it.

**Latin pace (1980–2025 first translations, #787 difference estimator, new sample SRS).** The full search adds five recents, all found only by Sonnet and none in the enumeration E (judged by hand with `--candidates`; notes in `in-e-1006.json`):

| key | work | first English |
|---|---|---|
| L0764 | Melanchthon, Colossians commentary | Parker, Almond Press 1989 (k = 2) |
| L1112 | Mass proper of St Camillus | unattributed blog translation, Rorate Caeli 2020 |
| L1398 | Dati, *Elegantiolae* | Warner, Humanistica Lovaniensia 61, 2012 |
| L1881 | Andreae, *Disputatio de homine* | Jensen, Studium Journal (online), 2010 |
| L1910 | Sagundino, *De Turcarum origine* | Philippides, MRTS 302, 2007 |

Each unit weighs 164,481/2,000 = 82.2 clusters, and together they add 4 units, or 7.2 a year.

| | paper (#832) | #1006 |
|---|---|---|
| per year | 14.9 [7.4–24.2] | **22.1 [12.2–33.5]** |
| composite with June (700/2700) | 16.9 [10.1–24.6] | 22.2 [13.8–31.7] |
| years to finish, Opus-chain stock (`pace-restated`) | 7,506 [4,637–15,080] | 5,036 [3,319–9,078] |
| +3% / +5% a year | 183 / 122 | 170 / 113 |
| without weak recents (point) | 14.9 → 10.5 | 22.1 → **14.0** |

"Weak" now covers five Latin recents: #954's three (L0536 riddle sheet, L0615 More's letter in an appendix, L1950 year unconfirmed) plus two of the new five (L1112 blog, L1881 online-only journal). The pace estimate is sensitive to single finds: each new-sample recent with k = 1 moves it by 1.8 a year.

**Files.**
- `scripts/analysis/eval-data/pace-supplement-832/second-search-1006.tar.gz`: the full `latin-sonnet.jsonl` (now 2,000 works), `latin-opus.jsonl` (329 works) and the input `sel/latin-second-search-blind.json`. Unpack it over `sample-and-verdicts.tar.gz` to reproduce.
- `results-1006.json`, `recapture-1006.json`, `in-e-1006.json`, `pace-restated-1006.json`, `latin-share-reconcile-1006.json`, beside the #832 files.

Reproduce: `tar xzf sample-and-verdicts.tar.gz -C D && tar xzf second-search-1006.tar.gz -C D && node scripts/analysis/pace-supplement-estimate.mjs --dir D --in-e scripts/analysis/eval-data/pace-supplement-832/in-e-1006.json --full-second --json results-1006.json --recap-out recapture-1006.json`. This reproduces results-1006.json exactly except `generated`.

**Out of scope.** No edits to the paper draft or `ledger.json`; the paper session takes these numbers. No tiebreak or `--recall` read was run on the works both searches call negative, so the blind spot shared by both web searches is not measured here. The vernacular sets were not given a full second search.
