---
stage: translation
measure: judged
languages: [de]
scripts: []
canons: []
n_books: 30
n_pages: 30
verdict: "MEETS: Opus 0.57 vs live route 1.26 weighted defects per 1,000 words, wrong text 1 vs 1 page, n=30"
status: informational
decision: "bind a German leftover reader (Opus) in translation-routing-table.json, separate PR (#1950)"
feeds: [route]
issue: [1950]
models: [claude-opus-5-5, gemini-4-hydrogen-low]
defect_rates: "scripts/eval/route-judge-6740/results/german-opus-1950/defect-rates.json"
router_evidence: "none — translation routes live in scripts/lib/translation-routing-table.json, not in an OCR cell of rules.json"
---
<!-- PRIOR ART: 2026-12-12-greek-opus-translation-1950.md and 2026-12-11-latin-opus-translation-633.md (same rule, judge, controls, scorer). 2026-12-08-haiku-translation-1958.md holds Opus on 14 German panel pages (2.6 against the live route's 2.9 weighted defects per 1,000 words): the cheap gate, passed; this is the judged set. -->
## 2026-12-12 · May Opus translate German in the leftover-week lane? (v3#1950)

**Why.** Claude weeks expire unused while German pages with a checked transcription wait for English (about 1,800 pages on unheld visible books, 2026-12-12). The leftover-week lane translates Latin with Opus after the #633 cell test; Derek asked for more capacity on the boxes at the end of each week (#1950). agy is not used.

## Written before the first model call (2026-12-12 22:20Z, this commit)

**Pages.** 30 visible books labelled German, one page each, none in the #1958 draw, each page written in German by the lane's `pageLanguage` test (`run.mjs draw --lang=German`, salt `leftover-cells-1950:German`). Each page's English is the live route's own (`gemini-4-hydrogen-low`), current, not edited by a person, on a transcription from a stronger reader than Flash-Lite. 797 of 3,997 books in the frame hold Hydrogen Low English; the draw looked at 35.

**Arms, judge, rule, what follows.** As the Greek cell of the same day, unchanged: Opus at one page a call against the stored live-route English; blind Opus judge with 3 wrong-page controls and 6 repeats an arm and 8 planted errors; a Sonnet second judge on 16 pages; the #1958 §2 rule. MEETS binds a German `leftover` reader (separate PR); anything else: no German in the lane, reported on #1950.

## Results (2026-12-12, written after judging)

| 30 German pages, one a book | Opus, 1 page a call | live route (Hydrogen Low, stored) |
|---|---|---|
| weighted defects per 1,000 words | 0.57 | 1.26 |
| misleads per 1,000 words | 0.23 | 0.92 |
| pages with a wrong-text error | 1/30 | 1/30 |
| accepted | 27/30 | 28/30 |

- Difference -0.69 [-1.87, 0.38], margin 1.0: inside the margin, and no more wrong-text pages than the live route. **MEETS** under the rule as written.
- Controls: wrong-page 6/6 caught (3 an arm); planted errors 8/8 caught and rejected (invent, number, negate, drop, 2 each); 12 same-arm repeats agree on serious errors 12/12, on accept 11/12 (mean weighted difference 0.71 per 1,000 words).
- Second judge (Sonnet, 16 pages, 31 outputs: 16 Opus, 15 live route, one live-route output not scored): Sonnet rates Opus 1.32 and the live route 3.22 weighted defects per 1,000 words, same order (Opus first); on the same outputs the Opus judge gave 1.10 and 1.38. Serious-error agreement between the judges 31/31. It read no controls (its "control FAIL" line in `paired-arm.mjs score` means none were sent), so it is an order check, not a pass. It does not put Opus behind the live route, so the pass counts.
- The accept-share difference (27 vs 28) does not change the decision (written above).
- Model ids: arms `claude-opus-5-5` and `gemini-4-hydrogen-low`; judges `claude-opus-5-5` and `claude-sonnet-5-5`. `MAX_THINKING_TOKENS=0` set for the judges, not verified off (#1958).

**Limits of the sample.** The pages come from books where the live route had already written English (to have a stored arm to pair against); the lane takes the pages it did not. The draw left out handwritten pages and pages under 500 characters of transcription; the lane filters neither, so those are outside what was tested, and the lane's three-page check before writing is the guard on them. The Opus judge reads its own model's output (the Sonnet judge is the check on that); it read no controls.

**Cost.** 30 Opus reads and 86 Opus judge calls (about $3.6 and $11 list, at the Greek cell's measured $0.119 a read and $0.13 a judge call), plus 32 Sonnet calls. Subscription only; no paid API.

**Pages changed.** None.

Files: `scripts/eval/route-judge-6740/results/german-opus-1950/` (draw, recipe, key, packet, verdicts, scores, paired-score, meter).
