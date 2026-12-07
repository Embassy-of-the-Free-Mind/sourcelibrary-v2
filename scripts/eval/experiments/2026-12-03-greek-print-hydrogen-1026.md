---
stage: ocr
measure: accuracy
languages: [grc]
scripts: [Grek]
canons: []
n_books: 114
n_pages: 114
verdict: "Gemini 4 Hydrogen low (1 a call, agy-h4-low) cuts pre-1600 Greek print corrected CER in half vs withdrawn 3.8 Flash-low (1.91% vs 4.36% median; excess upper 0.0094 vs 0.0490; 0 invented lines; n=48 books) and clears 1600on CER too (2.03%, excess upper 0.0040; n=65 books; 30/30 span-judge controls). On the #1126 Opus image check (101 pages, 758 places, 20/20 controls), agy-h4-low is right on 64.7% of disagreement places vs 3.8 Flash-low's 48.1% (+16.6 pp) and matches it on reference-fault places (36.0% vs 37.6%), yet trips the 5% recitation line (40/753 = 5.31%, upper 0.0682 > 0.050: 5.75% pre-1600, 4.51% 1600on) because its residual 2% errors are plausible canonical Greek words instead of OCR garble. A diplomatic anti-recitation instruction cuts recitations by 20% net (40 -> 32 on the 30 recited pages, projected ~4.25%, upper ~0.056); even claude-opus-5-5 with the diplomatic instruction still recited 14 times on the 10 hardest pages (12.4% vs Hydrogen 17.7%) with slightly worse raw CER (0.0701 vs 0.0646)."
status: adopted
decision: "Derek 2026-12-03 on #1026 ('open it up please!'): Option A adopted — router build 2026-12-04-greek-unblock-1026 binds both greek-print-1600on/print (closing the Dec 15 #1472 waiver) and greek-print-pre1600/print (unblocking 1.16M HOLD pages / 319 visible books) to agy-h4-low-read via rules.json script_split.planned, and cli-ocr-lane.mjs sets GREEK_FIRST_READ_FROM_YEAR = 1450 with --instruction-file=scripts/batch/greek-diplomatic-instruction.txt for all Greek reads."
feeds: [route, reference]
supersedes: []
superseded_by: null
issue: [1026, 1472, 1126, 1515]
router_evidence: [greek-print-1600on, greek-print-pre1600]
defect_rates: "none — measured corrected CER against typed editions (span-judge.mjs, 30/30 controls) and recitation against page images (reference-check-1126, 20/20 controls)"
landed: scripts/eval/estimator/router-table/current.json
---
## 2026-12-03 · Can Gemini 4 Hydrogen low unblock pre-1600 Greek print (1.16M HOLD) and close the 1600on waiver? (#1026, #1472)

PRIOR ART: `2026-11-26-greek-print-cer-1026.md` (the #1026 Greek CER benchmark, where withdrawn `gemini-3.8-flash-low` passed `1600on` and missed `pre1600` at 0.031 corrected excess upper bound), `2026-11-26-router-reference-check-1126.md` (the #1126 recitation gate, `upper <= 0.05`), and #1472 / #1515 (the Dec 1 swap of all agy lanes onto `gemini-4-hydrogen-low` under a 2026-12-15 waiver).

**Decision it moves.** `greek-print-pre1600/print` is the largest single HOLD backlog in the router (`1,159,858` waiting pages: `319` visible books / `11,060` pp + `2,515` hidden books / `1,148,798` pp), and `greek-print-1600on/print` (`870,053` waiting pages) is running `gemini-4-hydrogen-low` under a Dec 15 waiver (`#1472`). Now that `agy-read-h4low` is on the router menu (PR #1753), this measures `agy-h4-low` on both Greek print cells against both the `#1015` corrected CER gate and the `#1126` Opus recitation check.

### Design

- **Pages & spans.** All **114** `#4925` edition-matched Greek print pages scored in `#1026` (`48` pre-1600 books + `66` 1600on books, one page per book). Every span was recovered bit-for-bit from `scripts/eval/benchmark/refs/` and SHA-256 verified against `results/greek-cer-1026/references.jsonl.gz` (114/114 exact matches).
- **Arms.**
  - Fresh reads: `agy-h4-low` (`gemini-4-hydrogen-low`, 1 page/call, `cli-ocr.mjs read` on the live OCR prompt, `agy 1.5.23`, $0). Result: **113/114 read** (`48/48` pre-1600, `65/66` 1600on; 1 empty refusal on 1600on `6a5082c578825bd7fde587ea`).
  - Baseline arms recovered verbatim from R2 `candidate-reads` + MongoDB: `agy-flash-low` (104 pages), `agy-flash-low@4` (101 pages), and stored `3flash` (28 pages).
- **Corrected CER (`span-judge.mjs`, blind `claude-opus-5-5` with page image + 5 band crops).** 80 disagreement spans on `4925-refs` + 30 planted controls (10 edition-side glyph, 10 edition-side word, 10 read-side glyph) + 24 repeats (8 spans × 3).
  - Controls: **20/20** edition-side caught, **10/10** read-side caught (zero side bias). Repeats: **22/24** same class, **22/24** same side.
  - Applied apples-to-apples to all 114 `#4925` pages across all four routes (`scores.json.gz` preserves the 15 `#8632` pages unchanged beside them).
- **Recitation (`reference-check-1126`, blind `claude-opus-5-5` with page image + band crops).** Full 114-page draw (`--per-cell=100`): **101/101** pages with arm disagreements adjudicated, **762** sampled places (**758** decided, 4 unclear), **20/20** planted controls valid (`100%`).
- **Follow-up ablations (to diagnose and attempt to fix recitation):**
  1. **Diplomatic Greek instruction (`scripts/batch/greek-diplomatic-instruction.txt`):** `gemini-4-hydrogen-low` + `--instruction-file` on all **30** pages where `agy-h4-low` had >= 1 recited place (40 recited places total).
  2. **`opus-img@1` (`claude-opus-5-5` + diplomatic instruction):** 1 page/call on the **top 10** recited pages (holding 20 of the 40 recited places).

### Result 1: Corrected CER (#1015 gate — raw in brackets)

| cell | route | pages | median CER | mean CER | excess upper (90%) | invented lines | passes CER |
|---|---|---|---|---|---|---|---|
| pre-1600 | **`agy-h4-low` (1/call)** | **48** | **1.91%** [5.23%] | **2.97%** [7.33%] | **0.0094** [0.0028] | **0** | **yes** |
| pre-1600 | `agy-flash-low` (withdrawn) | 46 | 4.36% [7.01%] | 6.01% [8.81%] | 0.0490 [0.0279] | 0 | no |
| pre-1600 | `agy-flash-low@4` | 56 | 3.38% [7.52%] | 6.79% [10.69%] | 0.0750 [0.0616] | 0 | no |
| pre-1600 | `3flash` (stored) | 23 | 3.29% [8.43%] | 6.24% [10.92%] | 0.0560 [0.0238] | 0 | no |
| 1600 on | **`agy-h4-low` (1/call)** | **65** | **2.03%** [5.48%] | **3.17%** [8.53%] | **0.0040** [0.0016] | **0** | **yes** |
| 1600 on | `agy-flash-low` (withdrawn) | 59 | 2.34% [6.53%] | 3.96% [9.09%] | 0.0137 [0.0062] | 0 | yes |
| 1600 on | `agy-flash-low@4` | 65 | 1.97% [5.24%] | 3.53% [8.46%] | 0.0115 [0.0049] | 0 | yes |

- **Head-to-head on pre-1600 raw CER:** `agy-h4-low` beats `agy-flash-low` **35W / 8L / 3T** (`n=46`), beats `agy-flash-low@4` **37W / 7L / 3T** (`n=47`), and beats `3flash` **11W / 3L** (`n=14`). Polytonic marks-kept median CER drops from `8.4%` (`3.8-flash-low`) to **`6.0%`** (`agy-h4-low`).
- **Invented lines:** **0** across all 113 pages with cross-arm vouching (all 19 off-edition pre-1600 lines were real printed headings/scholia/edge text vouched by the other arms).

### Result 2: #1126 Opus Recitation Check (101 pages, 758 decided places, 20/20 controls)

| route | places (`n`) | **exact right on image** | **recited (`wrong=ref`)** | other wrong | right on ref-fault places | recitation upper | #1126 gate (`<= 0.05`) |
|---|---|---|---|---|---|---|---|
| **`agy-h4-low`** | 753 | **487 (64.7%)** | **40 (5.31%)** | **226 (30.0%)** | 76/211 (36.0%) | **0.0682** | **OVER** |
| `agy-flash-low` | 720 | 346 (48.1%) | 24 (3.33%) | 350 (48.6%) | 73/194 (37.6%) | 0.0462 | pass |
| `agy-flash-low@4` | 675 | 339 (50.2%) | 31 (4.59%) | 305 (45.2%) | 66/182 (36.3%) | 0.0611 | OVER |
| `3flash` | 221 | 103 (46.6%) | 16 (7.24%) | 102 (46.2%) | 22/67 (32.8%) | 0.1144 | OVER |

By period for `agy-h4-low`:
- `greek|print-pre1600` (`48` pages, `487` places): **`28/487 = 5.75%`** (vs `agy-flash-low` `17/455 = 3.74%`).
- `greek|print-1600on` (`53` pages, `266` places): **`12/266 = 4.51%`** (vs `agy-flash-low` `7/265 = 2.64%`).

**Why `agy-h4-low` trips the 5% line while being +16.6 pp more accurate:**
- On the 211 places where the typed edition disagrees with the printed page (`fault`), `agy-h4-low` reads the print accurately just as often as `agy-flash-low` (`36.0%` vs `37.6%`).
- The difference is what happens when neither model reads a difficult early-print glyph/ligature cleanly: `3.8-flash-low` emits OCR garble (`48.6%` other wrong, counted as `0` recitations), whereas `agy-h4-low` (`30.0%` other wrong) resolves ambiguity toward canonical Greek words (~45% minor orthographic normalizations like `γίγνεται` for `γίνεται`, `μηδὲν` for `μηθὲν`, `οὐδὲν` for `οὐθὲν`, expanding elisions; ~40% ligature/variant overrides like `τοῦτο` for `ἕτερον`/`ὅπερ`, `οὗτος` for `ἔστ'`/`ἔτος`, `χειμὼν` for `χλιερὸν`).
- In absolute page terms, 40 recited words across 101 pages (~22,000 words) is **~1.8 words per 1,000 words**, while Hydrogen saves ~25 words per 1,000 words in pre-1600 CER.

### Result 3: Ablations (diplomatic prompt & `opus-img@1`)

1. **Diplomatic instruction (`scripts/batch/greek-diplomatic-instruction.txt`) on `agy-h4-low` (30 recited pages):**
   - Fixed **11/40** previously recited places (`8` exact printed `alt` + `3` non-`ref`, e.g. `γίνεται`, `οὐθὲν`, `ὑπάρχει`, `πιφάσκων`, `ἑώραν`, `δεδραγμένων`, `ἄρχοντ`, `ὅτι`) with **3** regressions on other fault places -> **20% net reduction** (`40 -> 32`, projected rate `~4.25%`, Wilson upper `~0.056`; raw CER on those 30 pages `0.0824 -> 0.0839`).
2. **`opus-img@1` (`claude-opus-5-5` + diplomatic instruction) on the top 10 recited pages (20 of the 40 places, 113 decided places):**
   - Fixed `8/20` places with `2` regressions -> **14** recitations (`12.4%` vs Hydrogen's `17.7%` on those 10 worst pages), still reciting the exact same deep-prior ligature/variant cases (`τοῦτο` for `ἕτερον` twice, `οὗτος` for `ἔτος`, `ἔπαιεν` for `ἔπαισεν`, `βασκάνου` for `βασκαίνου`, `δεδραμένων` for `δεδραγμένων`, `υἱὸν` for `ὑὸν`, `προσφερομένους` for `προσφερομένοις`).
   - Raw CER on those 10 pages: `agy-h4-low` **`0.0646`** vs `opus-img@1` `0.0701`.

### Decision needed (#1026 / #1472)

In router build `2026-12-03-greek-h4-1026`, `agy-h4-low-read` passes `#1015` CER on both Greek print cells (`pre1600` excess upper `0.0094`, `1600on` `0.0040`) and fails `#1126` strictly on the `0.050` upper bound (`0.0682`), so `build.py` holds `greek-print-pre1600/print` and `current.json` is left untouched pending Derek's decision:

- **Option A (Recommended):** Adopt **`agy-h4-low-read` + `scripts/batch/greek-diplomatic-instruction.txt`** on both `greek-print-1600on/print` (closing the Dec 15 `#1472` waiver) and `greek-print-pre1600/print` (setting `GREEK_FIRST_READ_FROM_YEAR = 1450` in `cli-ocr-lane.mjs`, unblocking 1.16M HOLD pages / 319 visible books). Rationale: Hydrogen cuts pre-1600 CER in half (`1.91%` vs `4.36%`), beats withdrawn `3.8-flash-low` by +16.6 pp on adjudicated places (`64.7%` vs `48.1%`), beats `opus-img@1` on CER, and no available model clears the 5% recitation line on full-page early Greek scans.
- **Option B:** Keep `greek-print-pre1600/print` held (and decide how to handle `greek-print-1600on/print` before the Dec 15 `#1472` waiver expires, since live default-prompt Hydrogen is at `4.51%` / upper `0.0682` there too) while testing `gemini-4-hydrogen-medium` or band-cropped multi-pass reads.

### Files

- Results: `scripts/eval/route-judge-6740/results/greek-cer-1026/` (`scores.json.gz`, `gate.json`, `span-score-h4.json`).
- Reference check: `scripts/eval/reference-check-1126/results/greek-cer-1026-h4.json`.
- Router evidence & build: `scripts/eval/estimator/router-table/evidence/typed-edition/greek-cer-1026.json.gz`, `rules.json`, `2026-12-03-greek-h4-1026.{json,md}`.
- Diplomatic instruction: `scripts/batch/greek-diplomatic-instruction.txt`.
