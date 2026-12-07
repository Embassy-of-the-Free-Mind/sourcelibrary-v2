# Pre-registration: notes-step/v4, every note must be needed (#7965)

<!-- PRIOR ART: scripts/eval/PREREGISTRATION-notes-step-v3-7965.md — v3's rule gated correctness per page and counted "useful" as correct and not a restatement; it never asked whether a reader needed a note. This arm and its judge question are about need, so they get their own rule. -->

Written and committed before any v4 model call. Follows `PREREGISTRATION-notes-step-v3-7965.md`. v3 passed its rule
(`scripts/eval/experiments/2026-11-22-notes-step-v3-volume-7965.md`): 4.6 notes a page, serious errors per page level
with inline. Two things it did not settle (Derek, 2026-11-30):

1. **Every page got notes.** v3 left 0 of 132 pages without a note (inline left 25). Its rules 1–2 still *require* an
   `original:` for every significant phrase and a definition for every kept term: 391 of its 600 notes were originals
   or definitions. Only its rule 4 (background notes) was gated on need.
2. **"Useful" was not usefulness.** The judge rated each note correct or not, and whether it only restated the
   English. Nobody asked whether a reader needed it, and no arm was compared with no notes at all.

A random 60 of v3's correct notes, read on 2026-11-30, bear this out: 24 were `original:` quotes, most for plain
phrases or commentary titles (生死 for "birth and death", 蘇註 for "Su's Commentary"). And one whole book's inline notes
(Angelo Sala, *Processus*, 1630, 157 notes on 57 pages) define *menstruum* 11 times and *magisterium* 8 times, four of
them on one page.

## The result that would change the decision

- **v4 passes:** v4 is the notes prompt for #7965 step 4 in place of v3.
- **v4 fails rule 2 (keeps the valuable notes):** the cut went too deep; v3 stays the candidate and the next arm
  loosens rule 1 of the prompt.
- **The empty list is level with or above v4 on at least half the pages** (reported, whatever the verdict): notes do
  not help most pages. Then the design question goes to Derek before step 4: notes off by default, or a book-level
  glossary (v2#7989) in place of per-page definitions.

## Arms

All arms are judged in ONE new blind pass:
- **(a) v21 inline:** the same reads as v1–v3.
- **(d) notes-step/v3:** the reads kept from 2026-11-22, not re-run.
- **(e) notes-step/v4:** `lib.mjs NOTES_STEP_V4`, md5 `4f7fda4189e59b42fd50f1bc3dc8a77b`. v3 with only **Notes:** rules
  1–4 replaced by one need test that every note type must pass:
  1. every note must pass: would a general reader (an educated English reader who knows neither the source language
     nor the field) be stuck, or misread the passage, here without it? Many pages need none; an empty list is a good
     answer;
  2. `original:` only where the source's own words matter to that reader (a term the English cannot carry, wordplay,
     a questionable rendering, a title or quotation to look up), never for a plain phrase or a name;
  3. a definition only for a term left untranslated or used in a sense a modern reader would misread, once (not if
     the previous page's notes define it, never twice on a page);
  4. a background note only where the reader cannot follow without it.
  Rules 5 (only what you are sure of) and 6 (style) are v3's.
- **(z) no notes:** an empty list, shown like the others under its own letter.

v4's requests come from v3's kept request file by swapping the prompt header (`build-v4.mjs`); the body must match
`NOTES_STEP_V3` byte for byte or the page is refused. So v4 sees the same transcription, PLAIN translation, numbered
sentences and previous-page notes as v3.

**Pages, engine and judge:**
- **Pages:** the #6545 132, one page per book (Sanskrit 30, Hebrew 29, Greek 25, Chinese 25, Persian 23).
- **Engine:** gemini-3.8-flash-low via `agy -p`, $0.
- **Judge:** Opus via `claude -p`, $0, with the page image. `judge.mjs --v4`, prompt md5
  `37b1aac6daf83d3af01e0ee88ec7ab83`. It is v1's claim rubric word for word, plus:
  - the page's PLAIN English, so need can be judged (arm a's anchors are words of v21's English, which is close but
    not identical; the judge is told some anchors may be worded slightly differently);
  - per note, **need**: `needed` (a general reader would be stuck or misread the passage without it), `helpful`
    (could follow without it, but it adds real understanding), `not_needed` (obvious, repeats, gives the source's
    words for a plain phrase, trivia). Need is rated as if the note were true;
  - per page, a **ranking** of all four lists, ties allowed, by which the judge would rather give that reader, the
    empty list included.
- **Blinding:** four lists under shuffled letters.
- **Controls:** the 20 claim plants of v1–v3 (same seed, never in the empty list), and 10 **need plants**: a
  "definition" of a plain English word the page uses (king: "a male monarch"), on 10 seeded pages.

## Measures

Per page, over judged pages that have all four lists. Image notes and plants are excluded.
- **serious:** `wrong` or `unsupported`.
- **needed:** `correct` and need `needed`.
- **valuable:** `correct` and need `needed` or `helpful`.
- **not_needed:** need `not_needed`, whatever the claim.
- **rejected**, **misattached**, **n**: as in v3.
- **preference:** for each pair, the share of pages where one arm is ranked above, level with, or below the other.

Differences use a page bootstrap: 2,000 resamples, seed 7965, 95% percentile interval.

## Rule. v4 passes only if all four hold

1. **Serious errors:** (e − a) serious per page, upper bound ≤ +0.05.
2. **Keeps the valuable notes:** e's valuable notes per page ≥ 0.85 × d's, on the point estimate.
3. **Cuts the rest:** e's not_needed notes per page ≤ 0.5 × d's, on the point estimate.
4. **Mechanics:** anchors resolve ≥ 98% (100% when there are no notes); misattached ≤ 2 per 100 notes; 132 of 132
   replies parse after resumable retries.

**Validity:** the judge must catch at least 16 of the 20 claim plants and mark at least 8 of the 10 need plants
`not_needed`, and at least 125 pages must be scored. If not, there is no verdict, and the pass is re-run once with a
new judge call per page.

**Reported, no gate:**
- the value question above (e vs z), and a vs z, d vs z, e vs d, e vs a;
- the share of pages with no notes and with no needed note, per arm;
- needed per page, and every difference above;
- note types and output tokens per page for e.

## Not in this test

Whole-book repetition (a term defined on page after page) cannot be measured on one page per book. If v4 passes, the
same prompt is run over one whole book (Sala, *Processus*, 57 translated pages) and the repeats counted against the
inline notes, before step 4.
