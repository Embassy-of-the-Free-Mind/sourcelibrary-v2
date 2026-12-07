---
stage: translation
measure: judged
languages: [sa, he, grc, zh, fa]
scripts: [Deva, Hebr, Grek, Hani, Arab]
canons: []
n_books: 132
n_pages: 131
verdict: "notes-step/v4 (every note must pass a need test) FAILS rule 2 of its pre-registered rule on 3.8 Flash: valuable notes per page 2.31 against v3's 3.00 (gate 0.85x = 2.55). It cut not-needed notes from 1.34 to 0.12 a page and serious errors from 0.14 to 0.04, kept the needed ones (0.33 vs 0.38, diff -0.05 [-0.14, +0.02]), but lost helpful background and definitions; the judge preferred v3's list on 56% of pages and v4's on 36%. Notes do help: v3 and v4 rank above no notes on 92% and 90% of pages; today's inline notes on only 50% (below no notes on 28%)."
status: rejected
supersedes: []
decision: "v4 is not adopted; v3 stays the candidate notes prompt. Next: a reference set of exemplary notes, tagged by job (decode, prevent a misreading, connect, context), with Latin and German pages, to measure what each prompt MISSES; the next prompt arm is tuned against it and confirmed on held-out pages."
superseded_by: null
feeds: prompt
issue: [7965]
router_evidence: "none — a notes-writer test on one engine; v21, v3 and v4 are judged blind on the same pages, not routes against each other"
defect_rates: "none — not judged as misleads/wrong_text per 1,000 words; per-page need and error counts are in results/notes-step-7965/scores-v4.json"
---
<!-- PRIOR ART: 2026-11-22-notes-step-v3-volume-7965.md (v3: same pages; its "useful" was correct-and-not-a-restatement, not need). This entry is the need arm and the no-notes floor that v3 did not have, under PREREGISTRATION-notes-step-v4-7965.md. -->

## 2026-11-30 · Do readers need the notes, and can a stricter prompt keep only the needed ones? (#7965)

**Question.** v3 passed on correctness, but every page got notes (391 of its 600 were `original:` quotes or
definitions the prompt required), and "useful" meant only correct and not a restatement. Does a prompt that makes
every note pass a need test keep the valuable notes and drop the rest? And are readers better off with notes than
with none?

**Design.** Pre-registered in `scripts/eval/PREREGISTRATION-notes-step-v4-7965.md` (v3 PR #1399), committed before any
v4 call.
- **v4 prompt** (`NOTES_STEP_V4`, md5 `4f7fda41…`): v3 with rules 1–4 replaced by one need test for every note type.
- **Arms**, one blind pass under shuffled letters: (a) v21 inline, (d) v3 kept reads, (e) v4, (z) an empty list.
- **Engine:** 3.8 Flash low via `agy -p` (the milo account; the default account's week was spent), $0. 132 of 132
  parsed.
- **Judge:** Opus via `claude -p` with the page image and the PLAIN English (`judge.mjs --v4`, md5 `37b1aac6…`):
  v1's claim rubric, plus need per note (needed / helpful / not_needed) and a ranking of the four lists.
  131 of 132 pages scored. Controls: 19 of 20 false plants caught (gate 16), 10 of 10 need plants marked not_needed
  (gate 8).

### Results

| per page, 131 pages | (a) v21 inline | (d) v3 | (e) v4 | (z) none |
|---|---|---|---|---|
| notes | 3.98 | 4.56 | **2.57** | 0 |
| serious (wrong or unsupported) | 0.19 | 0.14 | **0.04** | 0 |
| all rejected | 0.32 | 0.22 | 0.15 | 0 |
| **needed** (correct, reader stuck without it) | 0.18 | 0.38 | **0.33** | 0 |
| **valuable** (correct, needed or helpful) | 1.92 | 3.00 | **2.31** | 0 |
| not needed | 1.89 | 1.34 | **0.12** | 0 |
| pages with no notes | 21% | 0% | 7% | 100% |
| pages with no needed note | 85% | 71% | 73% | — |

| difference per page [95%, page bootstrap] | |
|---|---|
| v4 − v21 serious (rule 1, gate hi ≤ +0.05) | −0.15 [−0.24, −0.07] |
| v4 − v3 valuable | −0.69 [−1.02, −0.37] |
| v4 − v3 not needed | −1.21 [−1.56, −0.95] |
| v4 − v3 needed | −0.05 [−0.14, +0.02] |
| v4 − v21 needed | +0.15 [+0.06, +0.24] |

| page ranking: share of pages ranked above / level / below | above | level | below |
|---|---|---|---|
| v21 inline vs no notes | 50% | 21% | **28%** |
| v3 vs no notes | **92%** | 2% | 6% |
| v4 vs no notes | **90%** | 8% | 2% |
| v4 vs v3 | 36% | 8% | 56% |
| v4 vs v21 inline | 79% | 4% | 18% |

**Need by kind of note** (count of notes, needed / helpful / not needed):

| | v21 inline | v3 | v4 |
|---|---|---|---|
| background ("context") | 6 / 120 / 24 | 22 / 186 / 1 | 18 / 147 / 2 |
| definition | 17 / 108 / 110 | 30 / 172 / 15 | 27 / 122 / 6 |
| `original:` quote | 1 / 11 / 81 | 0 / 8 / 159 | 0 / 7 / 8 |

Mechanics (v4): anchors 99.7%, 0 misattached, 340 notes (174 background, 152 definition, 14 original).

**Rule:** rules 1, 3 and 4 hold; rule 2 fails (valuable 2.31 < 0.85 × 3.00 = 2.55). **v4 fails.** The judge
controls held, so the verdict stands.

**What the numbers say:**
- **Notes help, when they come from the separate step.** v3 and v4 beat an empty list on 90%+ of pages. Today's
  inline notes beat it on only half, and lose to it on 28%: their many unneeded definitions (110) and `original:`
  quotes (81) cost more than they give.
- **"Needed" is rare; "helpful" is where the value is.** Even v3 has a needed note on only 29% of pages. Most of
  the value is notes a reader could do without but that add real understanding.
- **v4 cut the right thing, and then some.** It removed 91% of not-needed notes and almost all `original:` quotes,
  and cut serious errors to a quarter of v3's. But it also cut 39 helpful background notes and 50 helpful
  definitions, and the judge preferred v3's fuller list on most pages.
- **The judge does not value `original:` quotes as they are written:** 159 of v3's 167 were rated not needed,
  Greek 38 of 39. These quotes give the source words only. A quote that gives a romanized key term and its English
  cognate (Derek, 2026-11-30) was not tested, and the judge's rubric does not name that as helpful.

**What it does not settle:**
- **What the prompts miss.** Every measure here scores the notes written; none counts a note an expert would have
  written and the model did not.
- **"Stuck" was undefined** in both prompt and judge; each model applied its own sense of it.
- **Latin and German**, the core of the library, are not in this panel.

### Decision

v4 is not adopted, and v3 stays the candidate notes prompt. The next step is a reference set of exemplary notes
(about 30 pages, Latin and German included). Each note is tagged by the job it does: decode a reference, prevent a
misreading, connect to a known word (cognates, Latin terms), or give context. Each fact is checked by a second
model. Prompts are then scored on which reference notes they miss as well as on what they add, tuned against the set,
and confirmed on held-out pages.

**Artifacts:** `scripts/eval/results/notes-step-7965/scores-v4.json` holds numbers only. Reads, items, keys and
verdicts are in scratch on main at `/mnt/HC_Volume_105839809/jobs/notes-step-7965/w` (`arms/flash38-notes-v4.jsonl`,
`judge/flash38-v4/`). Spend: $0. agy and Opus ran on the subscriptions: 132 Flash calls and 131 judge calls.
