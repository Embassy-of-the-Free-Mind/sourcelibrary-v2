---
stage: translation
measure: judged
languages: [sa, he, grc, zh, fa]
scripts: [Deva, Hebr, Grek, Hani, Arab]
canons: []
n_books: 132
n_pages: 132
verdict: "notes-step/v2 (anchors by numbered sentence) PASSES its pre-registered rule on 3.8 Flash: 99.2% of anchors resolve (v1 80.7%, gate 98%); 60 of 60 notes on a repeated term sit at the right occurrence (gate 95%); false or unsupported claims per 100 notes, v2 minus v21 inline, -2.0 [-5.5, +1.1] (margin 6.2); 0 pages without notes; 0 misattached per 100."
status: undecided
supersedes: [2026-11-03-notes-step-vs-inline-v21-7965.md]
decision: "Anchor problem solved on Flash. #7965 step 4 (PLAIN + notes step for new pages) is unblocked on the anchor gate, with two open items before it ships: v2 writes 1.9x v21's notes, so a reader meets 0.52 wrong notes per page against 0.34; and the summary and keywords consumers (v1 decision item 4)."
superseded_by: null
feeds: prompt
issue: [7965, 5942]
router_evidence: "none — a notes-writer test on one engine; v21, v1 and v2 are judged blind on the same pages, not routes against each other"
defect_rates: "none — not judged as misleads/wrong_text per 1,000 words; false-claim, misattached and restate rates per 100 notes are in results/notes-step-7965/scores-v2.json"
---
<!-- PRIOR ART: 2026-11-03-notes-step-vs-inline-v21-7965.md (v1: same pages, same judge, failed on anchors). This entry is v2 of that step, under its own pre-registered rule. -->

## 2026-11-22 · Does numbering the sentences fix the notes step's anchors? (#7965)

**Question.** notes-step/v1 wrote notes as truthful as the inline ones on 3.8 Flash. It failed only because just 80.7%
of its anchors pointed to one place in the English. Of the 174 misses, 164 were a phrase the page repeats ("Ousia" ×6).
The v1 prompt asked for "enough words that they occur only once", which needs the model to count. Does it help to number
the English's sentences and ask which sentence the words are in?

**Design.** The rule is pre-registered in `scripts/eval/PREREGISTRATION-notes-step-v2-7965.md` and was committed before
any v2 call.
- **v2 prompt:** v1's prompt with only the anchor contract replaced (`lib.mjs NOTES_STEP_V2`, md5 `4b530bf2…`).
  - The English is shown as `⟦1⟧ … ⟦2⟧ …`.
  - Each note gives `"s"`, the sentence number, and 1–8 words copied from that sentence.
  - A definition attaches to the first sentence where its term appears.
- **Resolver** (`placeAnchorV2`), in this order:
  - the named sentence, first occurrence there;
  - then unique in the page;
  - then the sentence before or after.
- **Inputs:** derived from v1's kept request file (`build-v2.mjs`). The English was md5-checked against v1's inputs, so
  v2 saw the same transcription, PLAIN translation and previous-page notes as v1.
- **Engine:** 3.8 Flash low through `agy -p`, $0. 132 of 132 replies parsed.
- **Judge:** blind Opus with the page image and v1's judge prompt unchanged (md5 `0e4f659a…`). Three lists per page
  under shuffled letters: (a) v21 inline, (b) v1, (c) v2. It caught 18 of 20 planted false notes (gate 16).
- **Right-occurrence check:** 60 v2 notes whose anchor occurs more than once on the page (from 264 such notes, seed
  7965). Opus saw each with its passage and the place marked, and judged placement only.

### Results

| per 100 notes (image notes excluded) | (a) v21 inline | (b) step v1 | (c) step v2 |
|---|---|---|---|
| false or unsupported claims | 8.6 (45/524) | 7.6 (69/903) | **6.6 (68/1031)** |
| attached to the wrong words (judge) | 1.3 | 0.0 | **0.0** |
| only restates the text | 0.2 | 0.0 | 0.1 |

| difference in false claims per 100 [95%, page bootstrap] | |
|---|---|
| v2 − v21 | **−2.0 [−5.5, +1.1]** (margin 6.2: within) |
| v2 − v1 | −1.0 [−2.8, +0.7] |
| v1 − v21 (this judge pass) | −0.9 [−4.7, +2.3] |

| mechanics, 132 pages | v1 (2026-11-03) | v2 |
|---|---|---|
| **anchor resolves to one place** (gate ≥ 98%) | 80.7% | **99.2%** (1,023/1,031) |
| placed in the named sentence | — | 1,013 |
| unique in the page / adjacent sentence | — | 7 / 3 |
| repeated (not placed) / not found | — | 1 / 7 |
| **right occurrence**, of 60 repeated-term notes (gate ≥ 95%) | — | **60/60** |
| notes per page | 6.8 | 7.8 |
| pages with no notes (v21: 25) | 0 | 0 |
| output tokens per page (step only) | 461 | 544 |

**Rule:** all four parts hold, so **v2 passes**.

**What the numbers say:**
- The anchor problem was the counting ask. Given a number to copy, the model named a sentence for every note (0
  missing `s`). 98.3% of anchors were found in the sentence it named.
- The 8 unplaced anchors were 7 phrases not found in the English and 1 repeat outside the named sentence. Why the 7
  missed was not examined. A re-ask was held back by the rule and is not needed to pass.
- Truthfulness did not move with the anchor change: v2 is level with v1 (−1.0 [−2.8, +0.7]). On this pass both are a
  little below v21, but the intervals cross 0.
- This judge pass scored v1 at 7.6 per 100, against 9.0 on 2026-11-03. Same pages, same notes, same prompt, a
  different draw of Opus. That is the run-to-run spread a single judge pass carries.

**What it does not settle:**
- **Volume.** v2 writes 7.8 notes a page, against v21's 4.0 on judged notes. So even at a lower rate, a reader meets
  about 0.52 wrong notes per page (68/132), against 0.34 for v21 (45/132). v1's decision item 3 (fewer, needed notes)
  is still open. It is a reader-harm question, not an anchor one.
- **Engines and fields.** lite was not run. Summary and keywords (item 4) are not written by the step.
- **Panel.** One page per book, so the repeat rate across consecutive pages is not measured beyond k = 1.

### Decision

The anchor gate is met on Flash. Step 4 (PLAIN plus the notes step for new pages) still waits on two items:
1. A volume arm: "a note only where a reader needs one". Measure it on these pages against wrong notes per page, not
   per 100.
2. Moving the three summary and keyword consumers (#7499 row 4).

**Artifacts:** `scripts/eval/results/notes-step-7965/scores-v2.json` holds numbers only. Reads, items, keys and verdicts
are in scratch on main at `/mnt/HC_Volume_105839809/jobs/notes-step-7965/w` (`arms/flash38-notes-v2.jsonl`,
`judge/flash38-v2/`). Spend: $0. agy and Opus ran on the subscriptions: 132 Flash calls, 132 judge calls and 3
occurrence calls.
