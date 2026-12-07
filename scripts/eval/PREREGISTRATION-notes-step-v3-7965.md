# Pre-registration: notes-step/v3, a note only where needed (#7965)

<!-- PRIOR ART: scripts/eval/PREREGISTRATION-notes-step-v2-7965.md — v2's rule gated anchors and false claims per 100 notes; this arm is about volume and is gated per page, so it gets its own rule. -->

Written and committed before any v3 model call. Follows `PREREGISTRATION-notes-step-v2-7965.md`. v2 passed its rule
(anchors 99.2%, right occurrence 60/60, false claims per 100 level with inline). It was held back by volume: 7.8
notes a page against v21's 4.0, so a reader met 0.52 rejected notes per page against 0.34.

## Why this test

On 2026-11-22 the judge's one-line reasons for all 113 rejected notes (v21 45, v2 68) were sorted. There were four
kinds:
1. **Half right:** a correct identification with one wrong detail.
2. **Quoting a misreading:** an "original:" quote or a definition copied from a transcription error.
3. **Guess stated as fact.**
4. **Flatly wrong.**

Counting only flatly wrong notes, v2 had 20 and v21 24. v2's excess was half-right details (36 against 20) and
guesses (12 against 2), nearly all in background ("context") notes. This tests a prompt aimed at exactly those: fewer
notes, and no guesses.

**The result that would change the decision:**
- If v3 passes, it is the notes prompt for #7965 step 4, and step 4 waits only on the summary and keyword consumers.
- If it fails rules 1 or 2, the separate notes step stays parked behind inline notes.
- If it fails only rule 3, the cut went too deep, and the next arm loosens rule 4 of the prompt.

## Arms

All arms are judged in ONE new blind pass, so they share the judge's run-to-run spread:
- **(a) v21 inline:** the same reads as v1 and v2.
- **(c) notes-step/v2:** the reads kept from 2026-11-22, not re-run.
- **(d) notes-step/v3:** `lib.mjs NOTES_STEP_V3`, md5 `7bfab0d45a29a5f7d2938921205c5824`. This is v2 with only its
  **Notes:** rules 4 and 5 replaced. The new rules:
  - explain only where a general reader would be stuck;
  - say only what you are sure of: no note on a word the page does not clearly show, and no identification, date,
    place, source or motive stated as fact without support;
  - a short label.

v3's requests come from v2's kept request file by swapping the prompt header (`build-v3.mjs`). The prompt body must
match `NOTES_STEP_V2` byte for byte, or the page is refused. So v3 sees the same transcription, PLAIN translation,
numbered sentences and previous-page notes as v2.

**Pages, engine and judge:**
- **Pages:** the #6545 132, one page per book.
- **Engine:** gemini-3.8-flash-low via `agy -p`, $0.
- **Judge:** Opus via `claude -p`, $0. It is `judge.mjs --v3`, with v1's judge prompt unchanged (md5
  `0e4f659a7a6cadfa0ae6409ca96a02b0`).
- **Blinding:** the lists are shown under shuffled letters, with 20 planted notes (seed 7965).

## Measures

These are counted per page, over judged pages that have all three lists. Image notes and plants are excluded.
- **serious:** notes judged `wrong` or `unsupported`, which covers the flatly wrong and the guesses.
- **rejected:** `wrong`, `partly_wrong` or `unsupported`, the same set as v2's false-claim count.
- **useful:** notes judged `correct` with `restates: false`.
- **half_right:** `partly_wrong`. Reported only.

Differences use a page bootstrap: 2,000 resamples, seed 7965, 95% percentile interval.

## Rule. v3 passes only if all four hold

1. **Serious errors:** (d − a) serious per page, upper bound ≤ +0.05. That is at most one extra serious error per 20
   pages.
2. **All rejected notes:** (d − a) rejected per page, upper bound ≤ +0.10.
3. **Keeps the useful notes:** d's useful notes per page ≥ 0.8 × a's, on the point estimate.
4. **Mechanics:**
   - anchors resolve (segment, exact, fuzzy or near) ≥ 98%;
   - misattached ≤ 2 per 100 notes;
   - 132 of 132 replies parse after resumable retries.

**Validity:** the judge must catch at least 16 of the 20 plants, and at least 125 pages must be judged. If not, there
is no verdict, and the pass is re-run once with a new judge call per page.

**Reported, no gate:**
- notes per page and zero-note pages, since a page that needs no note may now get none;
- c on the same measures, as the same-pass comparison for v2;
- half_right per page;
- rejected per 100 notes;
- output tokens per page.

## Not in this test

- The summary and keyword consumers.
- lite.
- Pages beyond the 132.
- Any write to `pages`.

Spend: $0, on the subscriptions only. That is 132 agy calls and 132 Opus judge calls.
