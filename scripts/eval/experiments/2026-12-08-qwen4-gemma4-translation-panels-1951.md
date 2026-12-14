---
stage: translation
measure: judged_vs_reference
languages: [la, grc, de, fr, it, nl, es, he, arc, ar, fa, sa, pi, lzh]
scripts: [Latn, Grek, Hebr, Arab, Deva, Hani]
canons: []
n_books: 364
n_pages: 365
verdict: "No open arm reaches Flash-Lite on the 365 reference pages: Qwen 4 35B-A3B -1.00, Gemma 4 31B -0.60, Gemma 4 26B-A4B -1.21 against today's Flash-Lite, with 2-5x its reversal pages. Qwen 4 Max (four languages, closed API, $6.28 per 1,000 pages) is +0.29 over Flash-Lite and -0.19 under Gemini 3.8 Flash. The Flash-Lite anchor moved +0.16 against 7 October, so these are read against today's anchors only."
status: informational
decision: null
superseded_by: null
issue: [1951, 6182]
router_evidence: "none — a reference-panel fidelity run of open models through hosted OpenRouter endpoints, not a router cell; no arm is at or above Flash-Lite, so no cell test follows"
defect_rates: "none — fidelity and reversal pages against a published translation on one page per book; no served-route defect-rate run (#1951 asks for the panel table only)"
feeds: none
---
## 2026-12-08 · Do Qwen 4 and Gemma 4 translate the 365 #6182 reference pages as well as Flash-Lite or Gemini 3.8 Flash? (#1951)

PRIOR ART: `2026-10-07-other-languages-pareto-6182.md` (the 365 pages, references, prompts, judge prompt, strata and the stored G38 and
L31 arms; this run is its recipe with new arms and one judge), `2026-10-15-gemini-4-argon-xl-365-translation-6750.md` (the same
shape: new arms beside stored anchors, judged afresh), `2026-10-09-agentic-qa-arms-6182.md` (what a re-judged anchor that moves
does to a verdict). New code: `pareto-6182/run-openrouter-arms.py`, `build-xl-packet-1951.py`, `judge-driver-1951.sh`,
`score-new-arms-1951.py` (`score-ref.py --round q4g4xl1951`). No new judge, rubric or scorer.

**First line: the anchors did not hold.** Re-judged beside the new arms, Gemini 3.8 Flash (G38) scored 4.53 against 4.50 on 7 October
(+0.03 [-0.02, +0.08], 364 shared pages) and Gemini 3.1 Flash-Lite (L31) scored 4.06 against 3.90 (**+0.16 [+0.10, +0.21]**, 365
pages; J1 alone +0.16 too). The tolerance was 0.10, so L31 moved. The likely reason is the field of candidates: L31 sat beside nine
other engines on 7 October and sits beside five here, three of them weaker. A judge grades against what else is in the item. So the new arms are read **only against
today's G38 and L31, in the same items, and are not placed beside the 7 October engines** (no chart point, no row in the
#6182 tables). The differences below are paired within an item and do not depend on that shift; a comparison with a stored
7 October score would.

**Answer.** On these 365 pages (one per book, each against a published English translation; two Opus judges, one on every item and
a second on a seeded quarter; AI judges, no scholar read them):
- **Qwen 4 35B-A3B (Q35, Alibaba): below Flash-Lite.** 3.06 against L31's 4.06 (paired -1.00 [-1.09, -0.91]); 28.9 reversal pages per 100 against 9.0. One experiment file, no route.
- **Gemma 4 31B (G31, DeepInfra fp8): below Flash-Lite.** 3.46 (-0.60 [-0.68, -0.52]); 20.3 reversal pages per 100. Closest of the three open arms; its paired range holds 0 against L31 only in Italian, Dutch, Spanish and Aramaic (6 to 10 pages each, 5 in Aramaic), and in Arabic it has more reversal pages.
- **Gemma 4 26B-A4B (G26, CoreWeave bf16): below Flash-Lite.** 2.85 (-1.21 [-1.30, -1.12]); 43.3 reversal pages per 100, the worst arm.
- **Qwen 4 Max (QMX, Alibaba, Latin, Greek, Chinese, Hebrew only): above Flash-Lite, under Gemini 3.8 Flash.** 4.30 against L31 4.01 and G38 4.49 on the same 193 pages: +0.29 [+0.19, +0.40] over L31 with fewer reversal pages (12 against 17), -0.19 [-0.29, -0.08] under G38. It is a closed model on a hosted API at $6.28 per 1,000 pages billed, so it is a measurement and not a route we could own. By language it is level with G38 in Chinese (+0.08), under it in Latin (-0.20), Greek (-0.23) and Hebrew (-0.31), and level with L31 in Hebrew.

The open-weights models therefore stay off the translation router: none reaches the "at or above Flash-Lite with no more reversal pages" bar (#1951) in any language of 20 or more pages; the nearest is Q35 in Chinese, -0.32 [-0.66, +0.02] on 25 pages, with the same 5 reversal pages as L31.

### Tables

### Pooled, all 365 pages (QMX: its four languages only, see next table)
| arm | n pages | fidelity [95% by-book range] | pages ≥ 4 | reversal pages /100 | omission /100 | invention /100 | failed pages |
|---|---|---|---|---|---|---|---|
| G38 | 364 | 4.53 [4.46, 4.59] | 94% | 3.0 | 8.2 | 42.6 | 1 |
| L31 | 365 | 4.06 [3.98, 4.14] | 78% | 9.0 | 19.7 | 39.2 | 0 |
| Q35 | 363 | 3.06 [2.96, 3.15] | 33% | 28.9 | 23.7 | 47.9 | 2 |
| G31 | 365 | 3.46 [3.37, 3.55] | 47% | 20.3 | 22.2 | 59.5 | 0 |
| G26 | 365 | 2.85 [2.76, 2.94] | 21% | 43.3 | 29.9 | 47.9 | 0 |
| QMX | 193 | 4.30 [4.19, 4.41] | 86% | 6.2 | 8.8 | 35.2 | 1 |

| arm | vs L31 (today), paired Δ [range], reversal pages | verdict | vs G38 (today), paired Δ [range], reversal pages | verdict |
|---|---|---|---|---|
| Q35 | -1.00 [-1.09, -0.91] n=363; rev 105 vs 33 | worse | -1.47 [-1.56, -1.37] n=362; rev 105 vs 11 | worse |
| G31 | -0.60 [-0.68, -0.52] n=365; rev 74 vs 33 | worse | -1.07 [-1.17, -0.98] n=364; rev 74 vs 11 | worse |
| G26 | -1.21 [-1.30, -1.12] n=365; rev 158 vs 33 | worse | -1.68 [-1.77, -1.58] n=364; rev 158 vs 11 | worse |
| QMX | +0.29 [+0.19, +0.40] n=193; rev 12 vs 17 | better | -0.19 [-0.29, -0.08] n=192; rev 12 vs 6 | worse |

### The four QMX languages (Latin, Greek, Chinese, Hebrew), all six arms
| arm | n pages | fidelity [95% by-book range] | pages ≥ 4 | reversal pages /100 | omission /100 | invention /100 | failed pages |
|---|---|---|---|---|---|---|---|
| G38 | 193 | 4.49 [4.39, 4.58] | 93% | 3.1 | 9.3 | 40.4 | 1 |
| L31 | 194 | 4.01 [3.90, 4.11] | 77% | 8.8 | 19.6 | 36.1 | 0 |
| Q35 | 193 | 3.08 [2.96, 3.21] | 33% | 24.4 | 26.9 | 51.3 | 1 |
| G31 | 194 | 3.36 [3.24, 3.48] | 45% | 21.1 | 21.6 | 61.3 | 0 |
| G26 | 194 | 2.71 [2.60, 2.82] | 14% | 47.4 | 34.5 | 48.5 | 0 |
| QMX | 193 | 4.30 [4.19, 4.41] | 86% | 6.2 | 8.8 | 35.2 | 1 |

| arm | vs L31 (today), paired Δ [range], reversal pages | verdict | vs G38 (today), paired Δ [range], reversal pages | verdict |
|---|---|---|---|---|
| Q35 | -0.93 [-1.05, -0.81] n=193; rev 47 vs 17 | worse | -1.40 [-1.53, -1.27] n=192; rev 47 vs 6 | worse |
| G31 | -0.66 [-0.77, -0.54] n=194; rev 41 vs 17 | worse | -1.14 [-1.26, -1.00] n=193; rev 41 vs 6 | worse |
| G26 | -1.30 [-1.42, -1.19] n=194; rev 92 vs 17 | worse | -1.78 [-1.91, -1.66] n=193; rev 92 vs 6 | worse |
| QMX | +0.29 [+0.19, +0.40] n=193; rev 12 vs 17 | better | -0.19 [-0.29, -0.08] n=192; rev 12 vs 6 | worse |

### By language: fidelity (n pages), then paired Δ against today's L31 / G38

| language | n | G38 | L31 | Q35 | G31 | G26 | QMX | Q35−L31 | G31−L31 | G26−L31 | QMX−L31 | Q35−G38 | G31−G38 | G26−G38 | QMX−G38 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Arabic | 24 | 4.40 | 4.19 | 3.04 | 3.92 | 3.44 | – | -1.15 | -0.27 | -0.75 | – | -1.37 | -0.48 | -0.96 | – |
| Aramaic | 5 | 3.60 | 3.40 | 2.40 | 2.80 | 2.40 | – | -1.00 | -0.60 | -1.00 | – | -1.20 | -0.80 | -1.20 | – |
| Chinese | 25 | 4.30 | 3.66 | 3.34 | 3.10 | 2.72 | 4.38 | -0.32 | -0.56 | -0.94 | +0.72 | -0.96 | -1.20 | -1.58 | +0.08 |
| Dutch | 7 | 5.00 | 4.29 | 3.00 | 3.79 | 3.07 | – | -1.29 | -0.50 | -1.21 | – | -2.00 | -1.21 | -1.93 | – |
| French | 14 | 4.71 | 4.86 | 4.36 | 4.50 | 4.29 | – | -0.50 | -0.36 | -0.57 | – | -0.36 | -0.21 | -0.43 | – |
| German | 22 | 4.96 | 4.50 | 3.73 | 3.93 | 3.64 | – | -0.77 | -0.57 | -0.86 | – | -1.23 | -1.02 | -1.32 | – |
| Greek | 69 | 4.30 | 3.80 | 2.85 | 3.19 | 2.46 | 4.08 | -0.94 | -0.61 | -1.34 | +0.28 | -1.45 | -1.12 | -1.85 | -0.23 |
| Hebrew | 29 | 4.55 | 4.12 | 2.72 | 3.09 | 2.69 | 4.24 | -1.40 | -1.03 | -1.43 | +0.12 | -1.83 | -1.47 | -1.86 | -0.31 |
| Italian | 10 | 4.90 | 4.00 | 3.30 | 4.20 | 3.25 | – | -0.70 | +0.20 | -0.75 | – | -1.60 | -0.70 | -1.65 | – |
| Latin | 71 | 4.71 | 4.30 | 3.37 | 3.72 | 2.95 | 4.52 | -0.93 | -0.58 | -1.34 | +0.22 | -1.33 | -1.00 | -1.76 | -0.20 |
| Pali | 30 | 4.78 | 4.23 | 2.87 | 3.32 | 2.43 | – | -1.37 | -0.92 | -1.80 | – | -1.92 | -1.47 | -2.35 | – |
| Persian | 23 | 4.28 | 3.59 | 2.44 | 3.04 | 2.56 | – | -1.15 | -0.54 | -1.02 | – | -1.85 | -1.24 | -1.72 | – |
| Sanskrit | 30 | 4.30 | 3.77 | 2.33 | 2.98 | 2.42 | – | -1.43 | -0.78 | -1.35 | – | -1.97 | -1.32 | -1.88 | – |
| Spanish | 6 | 4.75 | 4.50 | 4.00 | 4.33 | 3.67 | – | -0.50 | -0.17 | -0.83 | – | -0.75 | -0.42 | -1.08 | – |

### Reversal pages per 100 by language (G38 / L31 / Q35 / G31 / G26 / QMX)

- Arabic: 0.0 / 0.0 / 34.8 / 16.7 / 29.2 / –
- Aramaic: 20.0 / 20.0 / 60.0 / 20.0 / 40.0 / –
- Chinese: 4.0 / 20.0 / 20.0 / 32.0 / 48.0 / 4.0
- Dutch: 0.0 / 0.0 / 14.3 / 14.3 / 42.9 / –
- French: 7.1 / 0.0 / 7.1 / 0.0 / 7.1 / –
- German: 0.0 / 0.0 / 13.6 / 18.2 / 31.8 / –
- Greek: 7.2 / 5.8 / 34.8 / 21.7 / 59.4 / 8.7
- Hebrew: 0.0 / 3.4 / 20.7 / 24.1 / 37.9 / 3.4
- Italian: 0.0 / 20.0 / 20.0 / 10.0 / 40.0 / –
- Latin: 0.0 / 9.9 / 17.1 / 15.5 / 39.4 / 5.7
- Pali: 0.0 / 10.0 / 43.3 / 20.0 / 46.7 / –
- Persian: 4.3 / 21.7 / 34.8 / 39.1 / 52.2 / –
- Sanskrit: 6.7 / 16.7 / 63.3 / 23.3 / 53.3 / –
- Spanish: 0.0 / 0.0 / 0.0 / 0.0 / 0.0 / –

### Endpoint, tokens and billed cost

| arm | model | endpoint (served by) | sampling | ok / failed pages | in tok/page | out tok/page | reasoning tok | billed $ per 1,000 pages |
|---|---|---|---|---|---|---|---|---|
| Q35 | qwen/qwen4-35b-a3b | alibaba (Alibaba) | T 1.0, top_p 0.95, top_k 20 | 363 / 2 | 2863 | 926 | 0 | 0.42 |
| G31 | google/gemma-4-31b-it | deepinfra/fp8 (DeepInfra) | T 1.0, top_p 0.95, top_k 64 | 365 / 0 | 2696 | 741 | 0 | 0.84 |
| G26 | google/gemma-4-26b-a4b-it | coreweave/bf16 (CoreWeave) | T 1.0, top_p 0.95, top_k 64 | 365 / 0 | 2696 | 793 | 0 | 0.44 |
| QMX | qwen/qwen4-max | alibaba (Alibaba) | T 1.0, top_p 0.95, top_k 20 | 193 / 1 | 3003 | 969 | 0 | 6.28 |

### Judge instrument
- Judge: `claude -p --model opus` on the team@ login, `MAX_THINKING_TOKENS=0`, `translation-vs-reference/JUDGE-PROMPT.md` at the 7 October version (sha256 b0b98c17…, from commit `e9c0d9160`; the file on main today is the 23 October revision, 5f33bbe8…, and was not used). Six candidates per item (QMX only on its four languages; five elsewhere), labels shuffled per item (seed 1951), 377 items: 365 pages, 8 planted reversals (L31's English beside a copy with one planted reversal), 4 duplicates (L31, an identical copy, G38).
- J1 read all 377 items (64 files); J2 read the 8 + 4 controls and a seeded quarter (`random.Random(1951)` over the sorted page items, 91) = 103 items, ids sha256 prefix 4558ffde6e8c553d, fixed in `key.json` before any judge output was read.
- **Gate** (the 7 October one: plant caught ≥ 6/8, duplicates tie ≥ 3/4): J1 8/8 and 4/4, J2 8/8 and 4/4. Both pass and both are scored.
- **Agreement** on the 91 pages both judged (499 page × arm pairs): same grade 81.0 %, within one 100 %, Pearson 0.91; reversal flags agree 95.2 % (κ 0.84; J1 90, J2 98, both 82).
- A page's fidelity is the mean of the judges that scored it; a reversal / omission / invention page is one where either judge listed one (invention excludes `added_fact`). Bootstrap: by book, 2,000 draws, seed 1951. Verdict words are #6750's rule: **worse** if the paired range is wholly below 0 (or the arm has more than 2 more reversal pages), **better** if wholly above, else **same**.
- J1 alone, pooled: G38 4.54, L31 4.06, Q35 3.06, G31 3.47, G26 2.85, QMX 4.31 (every ordering holds).

### Method and what was held fixed
- **Pages and prompts:** the 365 xl pages of `/root/pareto-6182/units.jsonl`; each new arm was sent that page's stored one-page v13 prompt, the same bytes the stored Gemini arms were sent (the sha256 of every prompt is in `usage-records.jsonl`; every prompt was checked to contain the page's OCR text from `xl/records.jsonl`; all 365 pages, so the 5-per-stratum check is exceeded).
- **Endpoints, one per arm, no fallback** (`provider.order`, `allow_fallbacks: false`); every one of the calls was served by the pinned provider (see the table). `reasoning: {enabled: false}`: 0 reasoning tokens billed on every call. Sampling: OpenRouter's `default_parameters` for the model (Q35 T 1.0 / top_p 0.95 / top_k 20; Gemma T 1.0 / top_p 0.95 / top_k 64); OpenRouter lists none for Qwen 4 Max, so QMX used Q35's. `max_tokens` = 2 × the page's stored output limit, at least 8,192, at most 16,000.
- **Failed pages** (reported apart, never scored): a call counts as failed if the reply is empty, cut at the limit, or ends with a `finish_reason` other than `stop`; it was retried once. My first run let `finish_reason: error` through (7 truncated replies, all on Alibaba: its content filter, `data_inspection_failed`); those rows were set aside (`first-attempt-error-rows` in scratch, listed in `usage-records.jsonl` as attempt 0), the rule fixed, and the 7 pages called again. Result: Q35 fails 2 pages (a Latin bestiary page, an Arabic erotic passage), QMX fails 1 (the same Latin page), G31 and G26 none. The stored L31 has none; G38's one refusal is the 7 October one. Pages with a failed arm drop out of that arm's comparison only.
- **Spend:** $1.83 billed `usage.cost` on OpenRouter, all calls counted (probes 12 calls $0.01; rerun of 7 pages included). Judge: 85 `claude -p` runs on the team@ subscription, input 1,112, cache creation 7,169,539, cache read 28,179,021, output 1,386,804 tokens (749,633 of them reported as thinking in the usage block although `MAX_THINKING_TOKENS=0` was set); the login's week went from 4.6 % to 16.7 % across the run. No Gemini or Claude API call.

### What this did not measure
- One page per book, one published human translation per page; AI judges, no scholar.
- Hosted endpoints (Alibaba, DeepInfra fp8, CoreWeave bf16), not a quantised build on our GPU: an open model run locally at a lower precision would score the same or lower, not higher.
- No Tibetan and no Syriac. QMX on four languages only (Latin, Greek, Chinese, Hebrew), so its pooled figure is not comparable with the open arms' 365-page figure; the table of those four languages puts all six arms on the same pages.
- The anchors moved (L31 +0.16): absolute scores are not comparable with 7 October's, and no conclusion here depends on that comparison.
- Sampling is the makers' published default as OpenRouter lists it, not tuned per model; Qwen 4 Max has no listed default. No prompt adaptation for any arm: the prompt is Gemini's house prompt, which may cost the open models something (Q35 and QMX open many replies with a `<meta>` note the prompt allows).
- Alibaba's content filter cut or refused replies on three pages (two Latin and one Arabic; one explicit `data_inspection_failed`); that is a property of the endpoint, not of the weights.

### Files
`scripts/eval/results/pareto-6182/qwen4-gemma4-1951/{key.json,scores.json,usage-records.jsonl}`: numbers, item keys and per-call usage only. Judge outputs, packets, reference text and candidate text stay on the box under `$JOB_SCRATCH` (`/data/scratch/sl/jobs/qwen4-gemma4-trpanel-1951/`). Run: `python3 scripts/eval/tengyur-levers/score-ref.py --round q4g4xl1951`.
