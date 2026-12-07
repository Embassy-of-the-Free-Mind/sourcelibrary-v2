---
stage: translation
measure: judged
languages: [sa, he, grc, zh, fa]
scripts: [Deva, Hebr, Grek, Hani, Arab]
canons: []
n_books: 132
n_pages: 132
verdict: "notes-step/v3 (a note only where a reader is stuck, no guesses) PASSES its pre-registered per-page rule on 3.8 Flash. Serious errors per page v3 minus v21 inline -0.06 [-0.18, +0.05] (gate hi <= +0.05); all rejected notes -0.09 [-0.25, +0.06] (gate +0.10); useful notes 4.30 against 3.61 (gate >= 0.8x); anchors 99.5%; 0 misattached. Against notes-step/v2 it cuts serious errors per page from 0.30 to 0.13 and notes from 7.8 to 4.6."
status: undecided
supersedes: []
decision: "v3 is the notes prompt for #7965 step 4 (PLAIN translation + a separate notes step for new pages). Step 4 now waits only on moving the summary and keyword consumers (#7499 row 4); that switch is a pipeline change, made in its own PR."
superseded_by: null
feeds: prompt
issue: [7965, 5942]
router_evidence: "none — a notes-writer test on one engine; v21, v2 and v3 are judged blind on the same pages, not routes against each other"
defect_rates: "none — not judged as misleads/wrong_text per 1,000 words; serious, rejected and useful notes per page are in results/notes-step-7965/scores-v3.json"
---
<!-- PRIOR ART: 2026-11-22-notes-step-v2-anchors-7965.md (v2: same pages, same judge prompt; passed on anchors, held back on volume). This entry is the volume arm v2's decision asked for, under its own pre-registered rule. -->

## 2026-11-22 · Can the separate notes step write fewer, surer notes? (#7965)

*Run 2026-11-22; written up 2026-11-30 from the scores the run left on the box.*

**Question.** notes-step/v2 fixed the anchors (99.2% resolve) and was as truthful per note as the inline notes. But
it wrote 7.8 notes a page against v21's 4.0, so a reader met more wrong notes per page (0.52 against 0.34). The
excess was half-right details and guesses, nearly all in background ("context") notes. Does a prompt that asks for a
note only where a general reader would be stuck, and nothing stated as fact without support, bring wrong notes per
page down to inline's level or below, without losing the useful ones?

**Design.** The rule is pre-registered in `scripts/eval/PREREGISTRATION-notes-step-v3-7965.md` (v3 PR #755, merged
before any v3 call).
- **v3 prompt:** v2's prompt with only Notes rules 4 and 5 replaced (`lib.mjs NOTES_STEP_V3`, md5 `7bfab0d4…`).
  Requests were built from v2's kept request file (`build-v3.mjs`), so v3 saw the same transcription, PLAIN
  translation, numbered sentences and previous-page notes.
- **Pages:** the #6545 132, one page per book, 14 languages.
- **Engine:** gemini-3.8-flash-low via `agy -p`, $0. 132 of 132 replies parsed.
- **Judge:** blind Opus via `claude -p`, $0, with the page image and v1's judge prompt unchanged (md5 `0e4f659a…`).
  One new pass over three lists per page under shuffled letters: (a) v21 inline, (c) v2's kept reads, (d) v3. It
  caught 18 of 20 planted false notes (gate 16); 132 of 132 pages judged.
- **Scored per page**, not per 100 notes, because a reader meets notes per page.

### Results

| per page, 132 pages (image notes and plants excluded) | (a) v21 inline | (c) step v2 | (d) step v3 |
|---|---|---|---|
| notes | 3.97 | 7.81 | **4.55** |
| **serious** (flatly wrong or a guess) | 0.19 | 0.30 | **0.13** |
| all rejected | 0.33 | 0.56 | **0.23** |
| half right | 0.14 | 0.26 | 0.11 |
| **useful** (correct, not a restatement) | 3.61 | 7.23 | **4.30** |
| misattached | 0.05 | 0 | 0 |

| difference per page [95%, page bootstrap, 2,000 resamples] | serious | rejected | useful |
|---|---|---|---|
| **v3 − v21** (the rule) | **−0.06 [−0.18, +0.05]** (gate hi ≤ +0.05) | **−0.09 [−0.25, +0.06]** (gate ≤ +0.10) | +0.70 [−0.17, +1.44] |
| v3 − v2 | −0.17 [−0.27, −0.08] | −0.33 [−0.46, −0.20] | −2.93 [−3.45, −2.42] |
| v2 − v21 (this pass) | +0.11 [−0.02, +0.25] | +0.23 [+0.05, +0.42] | +3.63 [+2.76, +4.35] |

| per 100 notes | v21 | v2 | v3 |
|---|---|---|---|
| rejected | 8.2 | 7.2 | **5.2** |
| serious | 4.8 | 3.9 | **2.8** |

| mechanics | v3 |
|---|---|
| anchors resolve (gate ≥ 98%) | **99.5%** (segment 592, exact 4, near 1, missing 3, of 600) |
| misattached per 100 (gate ≤ 2) | 0 |
| pages with no notes (v21: 25) | 0 |
| output tokens per page (step only) | 628 |
| note types | 228 definition, 209 note, 163 original |

**Rule:** all four parts hold, so **v3 passes**. The serious-error gate is the closest: its upper bound is +0.05,
exactly at the line.

**The 31 rejected v3 notes, by the taxonomy's T10 subtypes** (`.claude/docs/page-error-taxonomy.md`; judge labels map
T10a = `partly_wrong`, T10c = `unsupported`, T10b + T10d = `wrong`):
- **T10a · half right, 14.** A correct identification with one wrong detail. The half *pras* is still given in eggs
  too high (the taxonomy's own example), the *Vishvaprakasha* is placed a century early, *Chakravaka* advises the wrong
  king, and the vizier Maymandi's name is garbled. One is a misreading in disguise: آنیت quoted where the image seems
  to read ذاتیت.
- **T10c · guess stated as fact, 8.** Milesius "of Smyrna, a pupil of Prohaeresius" (a v2 guess that survived the new
  rule), bedside weapons for "psychological reassurance", the ant "before Solomon", Yemen "including the Hejaz". v3 wrote
  the "long flutes" proverb note twice on one page, so this is 7 distinct notes.
- **T10b · quoting a misreading, 5.** διμερής where the print has τριμερής (the note then "explains" a contradiction
  that is not there); רני בת עמי for רני בת ציון; मोहाणां for मोहानां; Pesukei de-Zimra for a phrase the page does not
  have; one Hebrew `original:` the judge could not find on the image. These come from the transcription, and a notes
  writer that reads only the transcription cannot avoid them (O-lane).
- **T10d · flatly wrong, 4.** The ketiv/qere reversed, 貙 taken as *pixiu*, Wang Feng paired with the wrong client,
  and a departing-tone note attached to the wrong character.

**What the numbers say:**
- The volume cut worked without cutting the useful notes. v3 writes 4.6 notes a page against v2's 7.8, and its
  useful notes per page are still above inline's (4.30 against 3.61). Every page got at least one note; inline left
  25 pages bare.
- The rule moved the two kinds it aimed at. Against v2 in this pass, half-right notes fell from 0.26 to 0.11 a page
  and serious errors from 0.30 to 0.13.
- What remains is spread across the four subtypes, and a sixth of it (T10b) is OCR, not notes. Fixing those means
  fixing the transcription.
- v2 − v21 in this pass (+0.23 rejected a page) agrees with v2's own write-up (0.52 against 0.34), so the judge is
  consistent across passes on that comparison.

**What it does not settle:**
- **Engines.** Flash only; lite was not run.
- **Summary and keywords.** The step does not write them, and three consumers read them from the inline output
  (#7499 row 4).
- **Panel.** One page per book, so repeated notes across consecutive pages are not measured (the book ledger,
  v2#7989, is aimed at those).
- **Fidelity of the plain translation itself.** Whether dropping notes from the translation call changes the English
  is v2#6728, folded into #7499.

### Decision

v3 is the notes prompt for #7965 step 4: PLAIN translation plus a separate notes step for new pages, with notes
stored as their own layer (`page_annotations`, #5942). The reader already renders that layer
(`src/lib/reader-text-layer.ts`), and the existing pages were backfilled into it (finished 2026-11-27). Step 4
waits only on moving the summary and keyword consumers. The production switch is its own PR.

**Artifacts:** `scripts/eval/results/notes-step-7965/scores-v3.json` holds numbers only (md5 `c20569c7…`). Reads,
items, keys, verdicts and the sorted rejected notes are in scratch on main at
`/mnt/HC_Volume_105839809/jobs/notes-step-7965/w` (`arms/flash38-notes-v3.jsonl`, `judge/flash38-v3/`, including
`wrong-notes.json`). Spend: $0. agy and Opus ran on the subscriptions: 132 Flash calls and 132 judge calls.
