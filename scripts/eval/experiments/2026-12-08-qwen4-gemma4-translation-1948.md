---
stage: translation
measure: judged
languages: [la, de, fr, it, grc, es, pi]
scripts: []
canons: [pali]
n_books: 70
n_pages: 70
verdict: "On these 70 pages into English, all three open-weight models are below Flash-Lite: accepted Qwen4-35B 18/70, Gemma 4 31B 25/70, Gemma 4 26B 22/70, against Flash-Lite 38/70 and Hydrogen Low 57/70 judged in the same blind stream. The closed Qwen4-Max is accepted on 44/70: not distinguishable from Flash-Lite (p = 0.31) and below Hydrogen Low (p = 0.002)."
status: rejected
decision: "No route change and no GPU trial for these open models as translators with this prompt (#1948). Qwen4-Max is a measurement only; at $5.41 per 1,000 pages as billed it costs three times Flash-Lite's list price without a measured gain."
feeds: route
supersedes: []
superseded_by: null
issue: [1948]
router_evidence: "none — 70 pages over 7 languages, one draw; no language reaches a router cell's n (the #1476 write-up's reason, same pages)"
defect_rates: "none — per-page counts per arm (accepted, invented text, wrong text, defect classes) are in route-judge-6740/results/qwen4-gemma4-translation-1948/scores.json; no per-1,000-word rate"
---
<!-- PRIOR ART: 2026-12-07-flash-lite-vs-hydrogen-translation-1923.md (same 70 pages, prompts, judge and rubric; its two arms are re-judged here, not re-run). Qwen3.6-27B on Chinese and Japanese (#6101) is the earlier open-model translation test: another generation, other languages. -->
## 2026-12-08 · Can Qwen 4 or Gemma 4 translate our pages as well as Flash-Lite or Hydrogen Low? (#1948)

**Why.** Translation is the larger bill in the 100,000-book plan. Hydrogen Low ran on agy logins that are now suspended (#182), and Flash-Lite was about 20 accepted pages in 100 behind it (#1923). An open model at Flash-Lite's level would be a route we could run ourselves.

### What ran
- **Pages:** the 70 #1380 translation pages of #1923 Part A (Latin 15, German 15, French 10, Italian 10, Pali 10, Greek 5, Spanish 5), one per book.
- **Stored arms, not run again:** Hydrogen Low (#1476) and Flash-Lite (#1923).
- **New arms:** OpenRouter, one page a call, each sent the **byte-identical prompt** that page was sent in #1476 (hash checked on every call), reasoning off (0 reasoning tokens on every call), one endpoint pinned with no fallback, and every call was served by it. Runner: `scripts/eval/qwen4-gemma4-tr-1948/arm.mjs` (neither existing OpenRouter caller takes a stored text prompt).

| arm | endpoint | sampling (maker's published default) |
|---|---|---|
| `qwen/qwen4-35b-a3b` | Alibaba (precision not stated) | temperature 1, top_p 0.95, top_k 20 |
| `google/gemma-4-31b-it` | deepinfra/fp8 | temperature 1, top_p 0.95, top_k 64 |
| `google/gemma-4-26b-a4b-it` | coreweave/bf16 | temperature 1, top_p 0.95, top_k 64 |
| `qwen/qwen4-max` | Alibaba (precision not stated) | closed model, none published: none sent |

- **Judge:** #1380's blind Opus judge and rubric with the page image open (`lite-vs-hydrogen-1923/judge.mjs judge`, through `scripts/lib/claude-cli.mjs`, `MAX_THINKING_TOKENS=0`). All six arms in one shuffled blind stream, 6 wrong-page controls and 4 repeats per arm, 480 calls, none unparsed. `paired-arm.mjs check` passed before the first call.
- **Failed replies:** a reply that was empty, cut or refused by the strict one-tag split was asked once more. Four pages failed twice (Gemma 26B 3, Gemma 31B 1: a second, invented page tag or a broken closing tag). They were judged from the reply and are counted as rejections, as #1923 did; Flash-Lite's two stored failures likewise.
- **Wrong page number in the tag:** as in #1923, a reply with exactly one tag carrying another page number was accepted as the page. That happened on 22/70 Gemma 26B pages and 3/70 Gemma 31B pages (neither Qwen arm). A strict split would refuse them, so Gemma's counts are on the generous side.

### Anchors: the judge did not drift
Hydrogen Low 57/70 today against 55/70 on 7 December; Flash-Lite 38/70 against 41/70. Both within the 6 pages set in advance.

### Results

| arm | accepted | Wilson 95% | mean fidelity | pages with invented text (T7, T10, O1) | of those, outside notes (T7, O1) | wrong-text pages | controls caught | repeats agree |
|---|---|---|---|---|---|---|---|---|
| Hydrogen Low (stored) | **57/70** | 71–89% | 4.17 | 8 | 6 | 11 | 6/6 | 4/4 |
| Qwen4-Max | **44/70** | 51–73% | 3.87 | 31 | 9 | 15 | 6/6 | 4/4 |
| Flash-Lite (stored) | **38/70** | 43–65% | 3.69 | 19 | 10 | 23 | 6/6 | 4/4 |
| Gemma 4 31B | **25/70** (26 as judged) | 26–47% | 3.36 | 31 | 9 | 27 | 6/6 | 3/4 |
| Gemma 4 26B A4B | **22/70** (24 as judged) | 22–43% | 3.16 | 22 | 8 | 33 | 6/6 | 4/4 |
| Qwen4-35B A3B | **18/70** | 17–37% | 3.13 | 48 | 5 | 43 | 6/6 | 4/4 |

T10 is invented or wrong scholarship in the translator's notes, glosses, summary and keywords. It is why Qwen4-35B (78 such defects) and Qwen4-Max (37) show many "invented" pages while inventing little in the translated text itself.

### Paired, on the same page

| new arm | against | both | new only | old only | neither | sign test p |
|---|---|---|---|---|---|---|
| Qwen4-35B | Hydrogen Low | 18 | 0 | 39 | 13 | < 0.001 |
| Qwen4-35B | Flash-Lite | 14 | 4 | 24 | 28 | < 0.001 |
| Gemma 31B | Hydrogen Low | 24 | 1 | 33 | 12 | < 0.001 |
| Gemma 31B | Flash-Lite | 20 | 5 | 18 | 27 | 0.011 |
| Gemma 26B | Hydrogen Low | 21 | 1 | 36 | 12 | < 0.001 |
| Gemma 26B | Flash-Lite | 16 | 6 | 22 | 26 | 0.004 |
| Qwen4-Max | Hydrogen Low | 42 | 2 | 15 | 11 | 0.002 |
| Qwen4-Max | Flash-Lite | 29 | 15 | 9 | 17 | 0.31 |

Flash-Lite against Hydrogen Low, again on these pages: 2 only Flash-Lite, 21 only Hydrogen (p < 0.001), replicating #1923's direction.

### By language (accepted)

| language | Hydrogen | Flash-Lite | Qwen4-Max | Gemma 31B | Gemma 26B | Qwen4-35B |
|---|---|---|---|---|---|---|
| German | 14/15 | 7/15 | 12/15 | 7/15 | 8/15 | 5/15 |
| Latin | 12/15 | 9/15 | 6/15 | 5/15 | 1/15 | 2/15 |
| French | 9/10 | 9/10 | 9/10 | 4/10 | 6/10 | 6/10 |
| Italian | 10/10 | 7/10 | 7/10 | 4/10 | 4/10 | 4/10 |
| Pali | 6/10 | 3/10 | 6/10 | 1/10 | 1/10 | 1/10 |
| Greek | 2/5 | 2/5 | 1/5 | 1/5 | 0/5 | 0/5 |
| Spanish | 4/5 | 1/5 | 3/5 | 3/5 | 2/5 | 0/5 |

Five to fifteen pages a language: read these as where to look, not as per-language verdicts.

### Cost

| arm | calls | tokens in / out per page (retries included) | billed | per 1,000 pages |
|---|---|---|---|---|
| Qwen4-35B | 75 | 3,678 / 796 | $0.027 | $0.38 |
| Gemma 31B | 71 | 3,365 / 624 | $0.065 | $0.92 |
| Gemma 26B | 74 | 3,527 / 765 | $0.036 | $0.51 |
| Qwen4-Max | 70 | 3,418 / 751 | $0.379 | $5.41 |

- Token totals (input / output / cached): Qwen4-35B 257,491 / 55,752 / 157,696; Gemma 31B 235,570 / 43,699 / 0; Gemma 26B 246,860 / 53,546 / 105,504; Qwen4-Max 239,264 / 52,546 / 137,984. OpenRouter billed $0.51 in all, probes included. The $ per 1,000 pages includes those endpoint cache discounts, which came from the shared prompt head.
- Opus judge (subscription): 480 calls; 2,548 input, 2,983,297 cache-read, 3,835,913 cache-create, 572,999 output tokens; $42.75 at list price.

### Not measured
- 70 pages, 5 to 15 a language, one draw, one judge family (Opus).
- No Chinese or Japanese, no translation into Spanish.
- The prompt is Hydrogen's agy variant, not the one `translate-worker` builds for a paid API. No prompt was tuned for any of the new models.
- Hosted endpoints, not a quantised build on our GPU (which would be expected to do no better).
- Reasoning off only.

### Replicated?
No. The gap of each open model to Flash-Lite (13 to 20 pages of 70) was not re-drawn.

### Reproducing
`arm.mjs` (spends on OpenRouter, capped), then `packet.mjs`, `lite-vs-hydrogen-1923/judge.mjs judge`, `score.mjs`, all in `scripts/eval/`. The stored arms, sources and images are read from `/root/jobs/gemini4-1476` and `/root/jobs/lite-vs-hydrogen-tr-1923` on gex45. Results: `scripts/eval/route-judge-6740/results/qwen4-gemma4-translation-1948/`.
