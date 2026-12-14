---
stage: translation
measure: judged
languages: [el]
scripts: []
canons: []
n_books: 30
n_pages: 30
verdict: "Opus NOT SHOWN against the live route (Gemini 4 Hydrogen Low) on 30 Greek pages, one a book: 9.52 vs 10.35 weighted defects per 1,000 words, difference -0.83 [-2.95, 1.03] (margin 2.07), but wrong-text pages 19/30 vs 18/30, and the rule allows none more. Accepted 9/30 vs 8/30. Controls: wrong page 6/6, planted 8/8, repeats 11/12 accept. On 15 pages both arms carry wrong text: the transcription, not the translator."
status: informational
decision: "No Greek in the leftover-week lane. No reader bound. What would move Greek is a better transcription, not a better translator."
feeds: [route]
issue: [1950]
models: [claude-opus-5-5, gemini-4-hydrogen-low]
defect_rates: "scripts/eval/route-judge-6740/results/greek-opus-1950/defect-rates.json"
router_evidence: "none — translation routes live in scripts/lib/translation-routing-table.json, not in an OCR cell of rules.json"
---
<!-- PRIOR ART: 2026-12-11-latin-opus-translation-633.md (the same rule, judge, controls and scorer, on Latin; Opus MET it there). 2026-12-08-haiku-translation-1958.md holds Opus on 5 Greek panel pages (14.1 against the live route's 15.3 weighted defects per 1,000 words): too few to decide, so it is the cheap gate here, passed, and this is the judged set. -->
## 2026-12-12 · May Opus translate Greek in the leftover-week lane? (v3#1950)

**Why.** Claude weeks expire unused while Greek pages with a checked transcription wait for English (about 8,900 pages on unheld visible books, 2026-12-12). The leftover-week lane translates Latin with Opus after the #633 cell test; Derek asked for more capacity on the boxes at the end of each week (#1950). agy is not used.

## Written before the first model call (2026-12-12, this commit)

**Pages.** 30 visible books labelled Greek, one page each, none in the #1958 draw (`run.mjs draw --lang=Greek`, salt `leftover-cells-1950:Greek`). Each page's English is the live route's own (`gemini-4-hydrogen-low`), current, not edited by a person, on a transcription from a stronger reader than Flash-Lite (Gemini 3 Flash, 3.8 Flash-low, Hydrogen Low, Opus). Only 130 of 1,081 books in the frame hold any Hydrogen Low English; the draw looked at 92 of them. *(Amended before the first call, 2026-12-12 22:00Z: the first draw took 30 pages of which about half were Latin, such as Latin dissertations on Plato and the Latin side of Greek-Latin editions. The page must now be written in Greek by the lane's own `pageLanguage` test, the filter the lane would apply.)* Three transcriptions were opened against their images: 69b30027 p.705 (Revelation 11:13–19) and 69c10e03 p.45 (Libanius, table of contents) match line for line; 6a505625 p.22 of the first draw was Latin, which caused the amendment.

**Arms.** Opus: `claude-translate.mjs read --model=opus --per-call=1`, the production prompt, the setting the lane uses. Live route: the stored English, never re-made.

**Judge.** Opus, blind, one output a call, with the image (`haiku-translation-1958/judge.mjs`). 3 wrong-page controls and 6 repeats an arm; 8 planted errors. Opus judges Opus, so Sonnet reads both arms on 16 of the pages as a second judge.

**Rule.** #1958 §2 unchanged: weighted defects per 1,000 words (misleads 1, wrong text 3). MEETS: n ≥ 20, rate difference ≤ max(1.0, 0.2 × live rate), no more wrong-text pages than the live route, wrong-page controls ≥ 90% caught, planted errors ≥ 75% caught. FAILS: the 90% interval lies wholly above the margin, or 3 or more wrong-text pages more.

**What follows from it.**
- MEETS: a `leftover` reader is bound for Greek in `translation-routing-table.json`, and the leftover lane may take unheld Greek books with a checked transcription (a separate PR).
- NOT SHOWN or FAILS: no Greek in the lane. The result is reported on #1950.
- If the Sonnet judge puts Opus behind the live route by more than the margin, or finds 3 or more wrong-text pages more in it, a pass does not count.

**What would not change the decision.** An accept-share difference alone.

## Results (2026-12-12, written after judging)

| 30 Greek pages, one a book | Opus, 1 page a call | live route (Hydrogen Low, stored) |
|---|---|---|
| weighted defects per 1,000 words | 9.52 | 10.35 |
| pages with a wrong-text error | 19/30 | 18/30 |
| accepted | 9/30 | 8/30 |

- Difference -0.83 [-2.95, 1.03], margin 2.07: inside the margin, but one wrong-text page more than the live route. **NOT SHOWN** under the rule as written, so no lane change.
- **Both arms carry wrong text on 15 of the 30 pages.** On these pages the transcription is wrong, and no translator can fix that. 24 of the 30 transcriptions are Gemini 3 Flash. Greek accepted 9/30 here, against 22/30 for Latin (#633).
- Second judge (Sonnet, 16 pages, 31 outputs): Opus 3.38 vs live route 3.61; same order (Opus first). It read no controls.
- Model ids: arms `claude-opus-5-5` and `gemini-4-hydrogen-low`; judges `claude-opus-5-5` and `claude-sonnet-5-5`. `MAX_THINKING_TOKENS=0` set for the judges, not verified off (#1958).

**Limits of the sample.** The pages come from books where the live route had already written English (to have a stored arm to pair against); the lane takes the pages it did not. The draw left out handwritten pages and pages under 500 characters of transcription; the lane filters neither, so those are outside what was tested, and the lane's three-page check before writing is the guard on them. The Opus judge reads its own model's output (the Sonnet judge is the check on that); it read no controls.

**Cost.** 30 Opus reads ($3.58 list, $0.119 a page) and 86 Opus judge calls ($11.44 list), plus 32 Sonnet calls. The login's week went from 26% to 27%. No paid API.

**Pages changed.** None.

Files: `scripts/eval/route-judge-6740/results/greek-opus-1950/` (draw, key, packet, verdicts, scores, meter).
