---
stage: ocr
measure: accuracy
languages: [la, en, de, el, zh, hy, syc]
scripts: [Latn, Grek, Hani, Armn, Syrc]
canons: []
n_books: null
n_pages: 919
verdict: "No open arm becomes a candidate. On Latin print Qwen4-35B reads 0.908, Gemma 4 31B 0.897 and Gemma 4 26B 0.895, under Flash-Lite (0.933) and Flash (0.947). Qwen4-35B is above Flash-Lite and Flash on Chinese manuscript (0.805 vs 0.742 and 0.798) but under the leader (0.817). Gemma loops to the token limit on 91 and 160 of 919 reads. Qwen4-Max (closed) reads Latin at 0.932, level with Flash-Lite."
status: informational
decision: "None: no chart point, no route change (#1944)."
feeds: none
defect_rates: "none — CER against typed references; nothing judged for defects"
superseded_by: null
issue: 1944
---
<!-- PRIOR ART: 2026-11-13-deepseek-v4-1-flash-vision-ocr-224.md (the same runner, scorer, bench builder, panel script and rules, applied to one other model; this adds four arms) and 2026-11-11-cheap-vlm-latin-pennies-6011.md (the Latin panel and its Qwen3.7-Flash and GLM cells, quoted below). -->
## 2026-12-08 · Qwen 4 and Gemma 4 as OCR readers on the sealed panels (#1944)

- **Question.** Does an open Qwen 4 or Gemma 4 model read the wave-2 panels well enough to be a route candidate?
- **Answer: no.** None meets a bar set in #1944 before the run: at or above Flash-Lite on Latin print (0.933), inside Flash's interval (0.947 [0.937, 0.955]), or above the leader on a script Gemini does not lead (Chinese manuscript 0.817). None is below Flash-Lite everywhere either: Qwen4-35B is clearly above it on Chinese manuscript.
- **This is a screen.** One run per arm, one endpoint each, a generic prompt. It ranks readers. It tests no route and says nothing about translation.

### Models

Run date 2026-12-08. The meter rows record the endpoint that served each call, not the model's dated version; the dated slug is OpenRouter's `canonical_slug` for the requested id, read from its listing the same day, after the run.

| arm | model @ endpoint | quantisation as listed | served (meter) | $ per 1,000 pages billed | median s/page |
|---|---|---|---|---|---|
| A | `qwen/qwen4-35b-a3b-20261203` @ `alibaba` | not stated | Alibaba 919/919 | 0.35 | 4.5 |
| B | `google/gemma-4-31b-it-20260402` @ `deepinfra/fp8` | fp8 | DeepInfra 919/919 | 1.25 | 12.4 |
| C | `google/gemma-4-26b-a4b-it-20260403` @ `coreweave/bf16` | bf16 | CoreWeave 919/919 | 0.96 | 4.2 |
| D | `qwen/qwen4-max-20261115` @ `alibaba` | not stated | Alibaba 304/304 | 10.22 | 8.8 |

By-eye judge: the job session, `claude-sonnet-5-5`, page image open. Comparators are the committed engine outputs and cells under their own engine keys (`gemini-3-flash-preview`, `gemini-3.1-flash-lite`, `claude-sonnet-5-5`, `paddleocr-vl-1.6` and so on); no further dated version is recorded in their files.

Gemma costs include its loops (16,000 output tokens each). B's and C's seconds are mostly from runs at concurrency 12 (all sets but Latin); the other arms ran at 4.

### Design

As 13 November, unchanged: `benchmark-run-api.mjs` with `openrouter/<id>`, generic transcription prompt, temperature 0, max_tokens 16,000, reasoning disabled (0 reasoning tokens metered on every call), one pinned endpoint, no fallback; bench `deepseek-vision-224/build-bench.mjs`; `benchmark-score.mjs`; Chinese cohort references unpacked; `panel.mjs` for the shared-page rule, accuracy = 1 − median CER, page bootstrap (B = 2,000, seed 6011). Syriac by a copy of `benchmark/syriac-retest/score-syriac-retest.py` limited to the ground-truth set. Positive control before any arm was scored: the restored files reproduce the 13 November table, Flash on Latin 0.947 on 145 pages.

Probe and endpoint choice:
- Gemma 4 31B on OpenInference (`bf16`) failed the image check ("too blurry", invented text), so B is pinned to DeepInfra `fp8`.
- Google's endpoint rejects grayscale images (80 bench pages), so C is pinned to CoreWeave `bf16`.
- No arm was deterministic at temperature 0.
- **Both Gemma endpoints bill about 280 image tokens a page** (median input 313 tokens). The Gemma 4 card lists budgets of 70, 140, 280, 560 and 1120. These numbers are for these deployments at that size. Whether a larger budget reads better was not tested.

### Result by set

n is the shared pages. ΔCER is the arm minus Flash (positive is worse). "Mean" is mean accuracy. Pages the arm could not be aligned on are scored 100% error.

| set | n | arm | accuracy [95% CI] | mean | pages >50% error | worse / better vs Flash, median ΔCER | worse / better vs Flash-Lite | failed | unaligned |
|---|---|---|---|---|---|---|---|---|---|
| Latin | 145 | Gemini 3 Flash | 0.947 [0.937, 0.955] | 0.945 | 0 | — | — | 0 | 0 |
|  |  | Flash-Lite | 0.933 [0.926, 0.939] | 0.922 | 3 | — | — | 0 | 0 |
| | | **A Qwen4-35B** | **0.908** [0.896, 0.916] | 0.889 | 4 | 135 / 7, +0.034 | 121 / 17 | 0 | 2 |
| | | **B Gemma 31B** | **0.897** [0.890, 0.904] | 0.828 | 11 | 137 / 8, +0.040 | 120 / 23 | 0 | 5 |
| | | **C Gemma 26B** | **0.895** [0.879, 0.904] | 0.777 | 20 | 137 / 6, +0.039 | 121 / 20 | 0 | 10 |
| | | **D Qwen4-Max** | **0.932** [0.920, 0.944] | 0.924 | 1 | 97 / 27, +0.007 | 74 / 56 | 0 | 1 |
| | | best on set: Flash 0.947 | | | | | | | |
| Early English | 43 | Gemini 3 Flash | 0.964 [0.957, 0.972] | 0.955 | 0 | — | — | 0 | 0 |
|  |  | Flash-Lite | 0.947 [0.935, 0.960] | 0.940 | 0 | — | — | 0 | 0 |
| | | **A Qwen4-35B** | **0.945** [0.941, 0.957] | 0.923 | 1 | 38 / 5, +0.008 | 18 / 23 | 0 | 0 |
| | | **B Gemma 31B** | **0.953** [0.937, 0.962] | 0.938 | 0 | 36 / 2, +0.005 | 23 / 17 | 0 | 0 |
| | | **C Gemma 26B** | **0.950** [0.936, 0.958] | 0.929 | 0 | 38 / 2, +0.009 | 24 / 17 | 0 | 0 |
| | | best on set: Sonnet 0.968 | | | | | | | |
| Other Latin-script | 23 | Gemini 3 Flash | 0.998 [0.997, 1.000] | 0.995 | 0 | — | — | 0 | 0 |
|  |  | Flash-Lite | 0.995 [0.992, 0.997] | 0.988 | 0 | — | — | 0 | 0 |
| | | **A Qwen4-35B** | **0.990** [0.987, 0.993] | 0.939 | 1 | 21 / 1, +0.008 | 19 / 4 | 0 | 1 |
| | | **B Gemma 31B** | **0.984** [0.865, 0.987] | 0.795 | 4 | 23 / 0, +0.013 | 21 / 2 | 0 | 4 |
| | | **C Gemma 26B** | **0.975** [0.808, 0.979] | 0.781 | 4 | 22 / 1, +0.025 | 22 / 1 | 0 | 4 |
| | | best on set: Flash 0.998 | | | | | | | |
| Greek | 86 | Gemini 3 Flash | 0.932 [0.912, 0.941] | 0.906 | 0 | — | — | 0 | 0 |
|  |  | Flash-Lite | 0.885 [0.858, 0.903] | 0.867 | 0 | — | — | 0 | 0 |
| | | **A Qwen4-35B** | **0.802** [0.767, 0.837] | 0.812 | 0 | 80 / 2, +0.084 | 70 / 10 | 0 | 0 |
| | | **B Gemma 31B** | **0.624** [0.578, 0.686] | 0.587 | 23 | 85 / 0, +0.242 | 85 / 0 | 0 | 2 |
| | | **C Gemma 26B** | **0.579** [0.519, 0.648] | 0.522 | 32 | 85 / 0, +0.292 | 85 / 0 | 0 | 4 |
| | | **D Qwen4-Max** | **0.867** [0.839, 0.884] | 0.860 | 0 | 75 / 6, +0.036 | 51 / 31 | 0 | 0 |
| | | best on set: agy Flash 3.7 0.935 (n=78) | | | | | | | |
| Chinese manuscript | 503 | Gemini 3 Flash | 0.798 [0.781, 0.816] | 0.763 | 15 | — | — | 0 | 0 |
|  |  | Flash-Lite | 0.742 [0.720, 0.760] | 0.699 | 59 | — | — | 0 | 0 |
| | | **A Qwen4-35B** | **0.805** [0.785, 0.825] | 0.777 | 7 | 134 / 275, -0.005 | 54 / 410 | 0 | 0 |
| | | **B Gemma 31B** | **0.667** [0.647, 0.690] | 0.583 | 132 | 497 / 5, +0.077 | 468 / 27 | 0 | 0 |
| | | **C Gemma 26B** | **0.645** [0.617, 0.665] | 0.538 | 159 | 495 / 5, +0.095 | 476 / 21 | 0 | 0 |
| | | best on set: PaddleOCR-VL 0.817 (n=501) | | | | | | | |
| Chinese print | 19 | Gemini 3 Flash | 0.753 [0.636, 0.886] | 0.752 | 0 | — | — | 0 | 0 |
|  |  | Flash-Lite | 0.724 [0.636, 0.855] | 0.742 | 0 | — | — | 0 | 0 |
| | | **A Qwen4-35B** | **0.744** [0.629, 0.833] | 0.745 | 0 | 11 / 6, +0.002 | 6 / 10 | 0 | 0 |
| | | **B Gemma 31B** | **0.630** [0.428, 0.672] | 0.518 | 7 | 19 / 0, +0.149 | 19 / 0 | 0 | 0 |
| | | **C Gemma 26B** | **0.577** [0.430, 0.668] | 0.521 | 6 | 19 / 0, +0.201 | 19 / 0 | 0 | 0 |
| | | **D Qwen4-Max** | **0.749** [0.636, 0.882] | 0.761 | 0 | 3 / 11, -0.003 | 1 / 14 | 0 | 0 |
| | | best on set: Flash 0.753 | | | | | | | |
| Armenian | 5 | Gemini 3 Flash | 0.993 [0.961, 0.996] | 0.983 | 0 | — | — | 0 | 0 |
|  |  | Flash-Lite | 0.971 [0.958, 0.993] | 0.975 | 0 | — | — | 0 | 0 |
| | | **A Qwen4-35B** | **0.000** [0.000, 0.000] | 0.000 | 5 | 5 / 0, +0.993 | 5 / 0 | 0 | 5 |
| | | **B Gemma 31B** | **0.000** [0.000, 0.923] | 0.358 | 3 | 5 / 0, +0.993 | 5 / 0 | 0 | 3 |
| | | **C Gemma 26B** | **0.000** [0.000, 0.901] | 0.355 | 3 | 5 / 0, +0.993 | 5 / 0 | 0 | 3 |
| | | best on set: Flash 0.993 | | | | | | | |
| Syriac | 40 | Gemini 3 Flash | 0.233 [0.145, 0.327] | 0.239 | 37 | — | — | 0 | 13 |
|  |  | Flash-Lite | 0.009 [0.000, 0.227] | 0.125 | 40 | — | — | 0 | 20 |
| | | **A Qwen4-35B** | **0.010** [0.004, 0.073] | 0.049 | 40 | 27 / 12, +0.214 | 20 / 16 | 0 | 0 |
| | | **B Gemma 31B** | **0.000** [0.000, 0.000] | 0.029 | 40 | 27 / 2, +0.213 | 19 / 6 | 0 | 0 |
| | | **C Gemma 26B** | **0.000** [0.000, 0.000] | 0.000 | 40 | 27 / 1, +0.233 | 20 / 1 | 0 | 0 |
| | | best on set: Sophro 0.624 | | | | | | | |

Latin, same 145 pages, other open or cheap readers: Qwen3-VL 8B 0.922, Sonnet 0.940, DeepSeek V4.1 Flash 0.916, DeepSeek-OCR 0.904; from the 11 November entry, GLM-5.3-Flash on Z.AI 0.926 and Qwen3.7-Flash 0.917.

- **Read the mean beside the median.** Gemma's Latin medians (0.897, 0.895) sit near Qwen's; its means (0.828, 0.777) and its pages over 50% error (11 and 20, against 4) do not.
- **Early English** is the one set where the Gemma point estimates are above Flash-Lite (0.953 and 0.950 against 0.947); page by page they are not ahead (worse on 23 and 24, better on 17).
- **Chinese print is 19 pages** and its intervals are wide. **Armenian is 5 pages**: Qwen4-35B fails all five (one reply describes the page as Ge'ez script).
- **No read is counted as failed**, because `read-failure.mjs` does not treat OpenRouter's `finishReason: error` as one. Four reads ended that way (A: one early English page, cut after 177 characters; C: three long reads) and are scored.

### Reads that ended at the token limit

All are repetition loops (the last 3,000 characters compress below 15%): A 1 of 919, B 91, C 160, D 0.

| set | A | B | C |
|---|---|---|---|
| Latin | 0 | 8 | 15 |
| Other Latin-script | 0 | 1 | 5 |
| Greek | 0 | 19 | 28 |
| Chinese manuscript | 0 | 35 | 69 |
| Chinese print | 0 | 2 | 2 |
| Armenian | 0 | 1 | 2 |
| Syriac | 1 | 25 | 39 |

### By eye

Three worst pages by CER (Syriac excluded) and two random, per open arm, read by the job session with the image open.

**A, Qwen4-35B** — mostly real reading; the large errors are order and one cut.
- `chinese-cohort-5547-15d0ac-p98` (CER 0.98): characters largely right, columns taken in the wrong order, the ditto stroke 丨 written as 一. Reading order.
- `ed-6990618a322e01b1349a5136-p49` (0.93): stops after three lines, at "sucking" misread with long s as an f. The provider ended it with `error` and billed nothing. An output filter on that word is my inference, not shown.
- `ed-6990505e7d19f3f2aac1e2b7-p72` (0.79, Latin): two columns read straight across, line by line; long s often written f. Reading order.
- `chinese-cohort-5547-1bd7f3-p106` (0.17, random): follows the page; running title moved to the end; a few variant forms normalised (廼 to 乃) and 豳 read as 幽.
- `ws-la-agricola-de-re-metallica-djvu-p406` (0.07, random): near complete; long s as f; figure letters listed.

**B, Gemma 4 31B** — loops and, on a bilingual page, invented text.
- `chinese-cohort-5547-1b4835-p170`, `chinese-ext-4d129c-p66`, `chinese-cohort-5547-71db9a-p54` (CER 25 to 32): a few garbled lines, then one phrase repeated to the limit.
- `chinese-cohort-5547-1c1895-p37` (0.22, random): whole page in order, with confident wrong characters (讐 as 誓, 眡 as 脈, 誅 as 謀).
- `greek-ext-5b4a88-p227` (1.00, random): Latin and Greek in two columns. It writes invented Latin-like text for the left column, loops on "& in futurum", and gives no Greek.

**C, Gemma 4 26B** — the same, more often.
- `chinese-cohort-5547-1b855f-p9`, `-153083-p20`, `-49446d-p18` (CER 36): a name line, the single character 已, and a misread headword, each repeated to the limit. Little or none of the page.
- `chinese-cohort-5547-157705-p33` (0.22, random): in order, with wrong characters (蔡 as 恭, 玉 as 王, 冢 as 家).
- `chinese-cohort-5547-1d89bb-p120` (0.31, random): in order, part of an interlinear note dropped, wrong characters (鄭 as 郭, 盛 as 威).

On two of the Chinese cohort pages read here the reference window runs past the leaf's first or last lines, so part of their CER is the reference. That falls on every engine alike.

### GPU fit on gex45 (24 GB), from published files and cards; nothing downloaded or run

The model cards do not state weight sizes. Sizes below are the weight files listed in each Hugging Face repository on 2026-12-08, in GB of 10⁹ bytes. Licence is each card's own `license:` field.

| model (licence) | FP8 | 4-bit | vision projector (GGUF) | fits 24 GB with room for vision context? |
|---|---|---|---|---|
| Qwen4-35B-A3B (apache-2.0) | 60.2 (`Qwen/…-FP8`) | Q4_K_M 35.2 to 36.1 | 0.6 to 0.9 | **no** as a whole. The card: "35B with 3B activated, plus 20B n-gram embedding and 2B MTP". Unsloth's card says the n-gram table can sit on SSD and a 3-bit GGUF then runs "on 18GB RAM"; untested here, and not shown for vision |
| Gemma 4 26B-A4B (apache-2.0) | 28.6 (`RedHatAI/…-FP8-dynamic`) | QAT q4_0 14.4; Q4_K_M 16.8 to 16.9; AWQ 17.2 | 1.2 | **yes** at 4-bit; FP8 no |
| Gemma 4 31B (apache-2.0) | 33.3 (`RedHatAI/…-FP8-*`) | QAT q4_0 17.7; Q4_K_M 18.3 to 18.7; AWQ 20.9 | 1.2 | **yes** with GGUF 4-bit (about 4 to 5 GB left); AWQ is tight; FP8 no |

A quantised local build is a different deployment from the endpoints scored here.

### Outcome per arm, against #1944

- **A, Qwen4-35B:** not a candidate. Under Flash-Lite on Latin and Greek; above Flash-Lite and Flash on Chinese manuscript (better than Flash on 275 pages, worse on 134) but under the leader.
- **B, Gemma 4 31B:** not a candidate. Under Flash-Lite on every set but early English, where it is level page by page.
- **C, Gemma 4 26B:** not a candidate, same shape as B with more loops.
- **D, Qwen4-Max:** a measurement. 0.932 on Latin, 0.001 under Flash-Lite and under Flash's interval; under Flash on Greek (0.867); level with Flash on 19 Chinese print pages. A paid closed reader needs a decision from Derek before it is a route.

### Not measured

A second run per arm; other endpoints; a larger Gemma image budget; a production or per-script prompt; any local quantised build; translation; defect severity (nothing was judged).

### Spend and files

$5.57 of OpenRouter `usage.cost` in the meter files, probes included (cap $12). One run was stopped and restarted, so a few calls in flight were billed and not metered. Results: `scripts/eval/results/qwen4-gemma4-panels-1944/` (`outputs-*.jsonl.gz`, `meter-*.jsonl`, `meter-by-set.json`, `scored/`, `syriac-gt-score.json`, `panel.json` with the model ids). No page, book or database write.
