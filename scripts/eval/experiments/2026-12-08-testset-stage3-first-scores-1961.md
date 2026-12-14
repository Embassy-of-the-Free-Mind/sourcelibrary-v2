---
stage: ocr
measure: judged
languages: [la, de, grc, fr, zh, bo]
scripts: [Latn, Grek, Hans, Tibt]
canons: []
n_books: 745
n_pages: 745
verdict: "On the sealed test set of #264, Sonnet reads are usable on 526/745 judged pages against Flash-Lite's 335/745 (226 only-Sonnet vs 35 only-Flash-Lite, p<0.001); the gap holds in every Latin and German cell and in Greek print, is not shown in Greek unknown-date (p=0.30), and nobody is usable on Tibetan manuscript (0/10 each) or more than 2/10 on Chinese manuscript. Haiku (gate B only, 129 pages) is 64/129 vs Flash-Lite 56/129, p=0.15."
status: informational
decision: "No route change from this file (a read-stage candidate, not a table row; Sonnet is not one of the four routes). Reads stay in candidate-reads; nothing was written to pages. 2026-12-11: Sonnet's results entered the router table as evidence for route sonnet-read, measured and off the menu; no pick changed and nothing is bound to it."
feeds: route
supersedes: []
superseded_by: null
issue: [1961]
router_evidence: [latin-lite, latin-flash3, latin-blank, german-lite, german-flash3, german-blank, greek-flash3]
defect_rates: "none — per-1,000-word rates are in the issue comments and the scores JSONL, not in a JSON file here; Flash-Lite 6.2 misleads and 5.0 wrong_text, Sonnet 3.0 and 1.8"
---
<!-- PRIOR ART: 2026-12-07-flash-lite-vs-hydrogen-translation-1923.md and route-judge-6740/ (same judge, paired-arm rules R1-R5, anchors); scripts/eval/dataset/test-set-264/ (the sealed frame this scores). None of them scored Sonnet or Haiku as a first read on the test set. -->
## 2026-12-08 · First scores on the sealed test set: Flash-Lite, Haiku, Sonnet (#1961)

**Why.** The test set of #264 had a frame and no scores. This puts the first on it, with Flash-Lite as the bar.

**Models.** Flash-Lite `gemini-3.1-flash-lite` (requested and served), paid API in real time through `callGemini` (production runs it through the Batch API), temperature 0.1, thinking budget 0, list $0.25/$1.50 per Mtok. Haiku `claude-haiku-5-5` and Sonnet `claude-sonnet-5-5` through `scripts/batch/claude-ocr.mjs` (`claude -p`, one page a call, the production prompt). Judge `claude-opus-5-5`, blind, arm names hidden. Reads and judging on 2026-12-08.

### What ran
- **Gate A:** 168 typed-reference rows, CER only (no judge). Median CER Flash-Lite 0.087, Haiku 0.088, Sonnet 0.083; usable 128, 127, 128 of 168; no arm differs by sign test on any script or cell (p >= 0.22). Chinese is weak for all (7, 3, 8 of 31).
- **Gate B:** 10 rows in each of 13 cells, three arms, 129 pages. Usable Flash-Lite 56, Haiku 64, Sonnet 86. Sonnet is better on Latin (32/40 vs 19/40) and German (32/39 vs 22/39). Tibetan 0/10 for every arm.
- **Judged layer:** the remaining working rows of 9 cells, Flash-Lite and Sonnet only (Haiku was not level with Sonnet at gate B). 745 pages in all, one per book (a book in two cells was judged in the larger one).
- **Controls:** wrong-page controls caught 24/24 Flash-Lite, 24/24 Sonnet, 6/6 Haiku. Repeats agreed 5/6, 6/6, 5/6. Two stored anchors reproduced in every batch. 1,645 judge calls, $131.11 list.

### Results (usable = accepted and no wrong_text)
| cell | Flash-Lite | Sonnet | only-Sonnet / only-Lite |
|---|---|---|---|
| latin-blank/print | 45/89 | 75/89 | 34 / 4 |
| latin-lite/print | 46/88 | 69/88 | 30 / 7 |
| latin-flash3/print | 39/77 | 67/77 | 32 / 4 |
| latin-flash3/unknown | 35/88 | 67/88 | 33 / 1 |
| german-lite/print | 58/90 | 84/90 | 29 / 3 |
| german-blank/print | 20/42 | 35/42 | 16 / 1 |
| german-flash3/unknown | 33/54 | 43/54 | 15 / 5 |
| greek-flash3/print | 21/89 | 37/89 | 20 / 4 |
| greek-flash3/unknown | 24/88 | 29/88 | 10 / 5 (p=0.30) |
| french-lite/print (n=10) | 7/10 | 10/10 | 3 / 0 |
| german-flash3/print (n=10) | 6/10 | 8/10 | 3 / 1 |
| zh-paddle-dice-lt090/manuscript (n=10) | 1/10 | 2/10 | 1 / 0 |
| tibetan-yigdzin/manuscript (n=10) | 0/10 | 0/10 | 0 / 0 |

### Not measured
Chinese and Tibetan manuscript beyond gate B (every arm 0-2/10); French and German-print beyond 10 rows (weekly cap); Haiku in the layer; the live agy route as an arm; the 232 reserve rows (never touched); one page whose image returned HTTP 403 for every arm (excluded).

### Cost
Meter 16.4% to 27.9% of the weekly account (cap 28.4%), about $15 list per point; judging $131 list, Sonnet and Haiku reads roughly $35-45 list (estimate, no per-call file), Flash-Lite API $2.66 of the $6 cap.

### Writes
None. The read stage's `apply` dry run would write Sonnet over stored text on most pages, which the brief excludes; 16 reads had no stored text, but Sonnet is not one of the four routes of `routing.md`, so they stay in candidate-reads.
