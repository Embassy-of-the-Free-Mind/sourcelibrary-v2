---
stage: translation
measure: judged
languages: [la]
scripts: []
canons: []
n_books: 30
n_pages: 30
verdict: "Opus MEETS the #1958 rule against the live route (Gemini 4 Hydrogen Low) on 30 Latin pages, one a book: 7.14 vs 9.34 weighted defects per 1,000 words, difference -2.19 [-3.91, -0.94]; wrong-text pages 8/30 vs 13/30; accepted 22/30 vs 17/30. Controls: wrong page 6/6, planted 8/8, repeats 12/12. A Sonnet judge on 16 of the pages gives the same order."
status: informational
decision: "Opus, one page a call, may translate the held Latin books in the leftover-week lane (#633). It does not replace the live route: agy costs no Claude allowance."
feeds: [route]
issue: [633]
defect_rates: "scripts/eval/route-judge-6740/results/latin-opus-633/defect-rates.json"
models: [claude-opus-5-5, gemini-4-hydrogen-low, claude-sonnet-5-5]
router_evidence: "none — translation routes live in scripts/lib/translation-routing-table.json, not in an OCR cell of rules.json"
---
<!-- PRIOR ART: 2026-12-08-haiku-translation-1958.md (its rule, judge, controls and scorer are reused unchanged; its Opus arm on Latin is n=15, under its own minimum of 20) and #2143 (Sonnet 48/57 against the live route's 50/57 on Latin, wrong text on 6 pages against 3: Sonnet fails the same rule, so it is not an arm here). -->
## 2026-12-11 · May Opus translate Latin while agy is suspended? (v3#633)

**Why.** 47 books are held for an agy translation lane that has not run since 2026-12-05. Derek ("defaults", 2026-12-11) said Claude accounts that would end their week under 90% may translate them, after a router test on the Latin cell.

## Written before the first model call (2026-12-11, this commit)

**Pages.** 30 visible Latin books, one page each, in no book of the #1958 draw. Each page's English is the live route's own (`gemini-4-hydrogen-low`), current, not edited by a person, on a transcription from a stronger reader than Flash-Lite. That is the same condition the lane would apply to the held books. Two of the 30 are copies of one dictionary (Vocabularius breviloquus).

**Arms.** Opus: `claude-translate.mjs read --model=opus --per-call=1`, the production prompt, the setting the lane would use. Live route: the stored English, never re-made.

**Judge.** Opus, blind, one output a call, with the image. 3 wrong-page controls and 6 repeats an arm; 8 planted errors. Opus judges Opus here, so Sonnet reads both arms on 16 of the pages as a second judge.

**Rule.** #1958 §2 unchanged: weighted defects per 1,000 words (misleads 1, wrong text 3). MEETS: n ≥ 20, rate difference ≤ max(1.0, 0.2 × live rate), no more wrong-text pages than the live route, wrong-page controls ≥ 90% caught, planted errors ≥ 75% caught. FAILS: the 90% interval lies wholly above the margin, or 3 or more wrong-text pages more.

**What follows from it.**
- MEETS on the 30 pages: Opus may be used for the held Latin books in the leftover-week lane.
- NOT SHOWN on the 30: the same rule on the 30 plus #1958's 15 Latin panel pages decides.
- FAILS on the 30, or NOT SHOWN on both: no lane change, and the books wait for agy.
- If the Sonnet judge puts Opus behind the live route by more than the margin, or finds more wrong-text pages in it by 3 or more, a pass does not count.

**What would not change the decision.** An accept-share difference alone.

## Results (2026-12-11, written after judging)

| 30 Latin pages, one a book | Opus, 1 page a call | live route (Hydrogen Low, stored) |
|---|---|---|
| weighted defects per 1,000 words [90% by book] | 7.14 [3.01, 12.72] | 9.34 [5.37, 15.08] |
| pages with a wrong-text error | 8/30 | 13/30 |
| accepted | 22/30 | 17/30 |

- Difference -2.19 [-3.91, -0.94], margin 1.87: **MEETS**, and better.
- Per 1,000 words, Opus against the live route: misleading errors 1.36 vs 2.36, wrong text 1.99 vs 2.21, mean fidelity 4.13 vs 3.63 (`paired-score.json`, each arm over its own words).
- Model ids: arms `claude-opus-5-5` and `gemini-4-hydrogen-low`; judge `claude-opus-5-5`, second judge `claude-sonnet-5-5`.
- Controls: wrong-page 6/6 caught, planted errors 8/8 caught, repeats 12/12 the same accept and the same wrong-text answer.
- Second judge (Sonnet, 16 pages, 31 of 32 outputs parsed): Opus 0.51, live route 1.56; wrong-text pages 0/16 and 1/15. Same order. It read no controls, so it counts only as a check on Opus preferring its own text.
- **Most wrong-text errors come from the transcription, not the translator.** Both arms carry the same misreads: the symbols on an alchemical table (6a267a48 p.31), abbreviations in an incunable (69dbcb1f p.452), "Spina" for "Spatia" (69b2f3d2 p.82). A better translator does not fix those pages.

**Caveats.** One draw of 30 pages. The stored live-route English was made up to 4 pages a call, Opus 1 page a call: this compares the two routes as they run, not the two models. `MAX_THINKING_TOKENS=0` was set for the judges and does not turn thinking off (#1958): they used 48,453 thinking tokens over 118 calls.

**Cost.** 30 Opus reads, 86 Opus judge calls, 32 Sonnet judge calls: the login's week went from 7% to 8%. No paid API.

**Pages changed.** Five of the 30 pages now carry the Opus English: those where the live page was rejected for wrong text and the Opus page accepted (run ids `latin-opus-633-best5` and `latin-opus-633-best5b`). On eight more, Opus was ahead by one misleading error at most; an independent reader called that judge noise, and they were left alone.

Files: `scripts/eval/route-judge-6740/results/latin-opus-633/` (draw, key, packet, verdicts, scores, meter).
