<!-- PRIOR ART: scripts/eval/PREREGISTRATION-notes-step-7965.md — the v1 rule; v2 changes only the anchor contract, so it gets its own dated rule rather than an edit to a registered one. -->
# Pre-registration: notes-step/v2, anchors by numbered sentence (#7965)

Written 2026-11-22, before any v2 model call. It follows `PREREGISTRATION-notes-step-7965.md` (v1, 2026-11-03), whose
rule v1 failed on anchors alone: only 80.7% of 3.8 Flash's anchors resolved to one place in the PLAIN text, against a
98% gate. Of the 174 misses, 164 were a phrase the page repeats ("Ousia" ×6).

## What changes, and only that

v2 is v1's prompt with the anchor contract replaced. Every other line of the prompt (types, notes rules, examples,
life-words, style) is unchanged, so truthfulness differences come from the anchor ask, not from new editorial rules.

- The English translation is shown with each sentence numbered: `⟦1⟧ … ⟦2⟧ …`. The segmentation is
  `segmentText` in `scripts/eval/notes-step-7965/lib.mjs`.
- Each annotation carries `"s"`, the number of the sentence its anchor words are in, and an `"anchor"` of 1 to 8 words
  copied from that sentence. A definition attaches to the first sentence where the term appears.
- The resolver is `placeAnchorV2`. It looks for the anchor in the named sentence first, at its first occurrence there
  (`segment`), and then anywhere in the text if it is unique (`exact` / `fuzzy`). Next comes the sentence before or after
  the named one (`near`), and for a definition only, the term's first occurrence in the page (`first`). Otherwise the
  anchor is `repeated` or missing.

The re-ask (a second call for anchors that miss) is NOT part of v2. It is held back so that v2 measures the prompt alone.

## Panel, engine, judge

- **Pages:** the same #6545 132 pages, the same transcription and the same kept PLAIN read (flash38) as v1.
- **Engine:** 3.8 Flash low through `agy -p` ($0, subscription). lite is out of scope. v1's decision already
  recommends running the notes step on Flash for every lane.
- **Judge:** blind Opus through `claude -p`, with the page image and the v1 judge prompt unchanged (md5 as in
  `judge.mjs`). Each page shows three lists under shuffled letters: (a) v21 inline, (b) notes-step/v1 and (c)
  notes-step/v2. There are 20 planted false notes, at least 16 of which must be caught for the run to count.

## Rule (all must hold for v2 to pass)

1. **Anchors (primary).** At least **98%** of v2's annotations resolve as `segment`, `exact`, `fuzzy` or `near`. `first`
   (definitions placed at first occurrence) is reported, not counted.
2. **Right occurrence.** v2 placements count only if they land on the right occurrence. To check, draw up to 60 v2 notes
   whose anchor occurs more than once on the page, with seed 7965. An Opus check (text only, the note, and its sentence
   with the anchor marked) says whether the note is about that occurrence. Gate: at least **95%** are.
3. **Truthfulness.** False or unsupported claims per 100 notes, (c) minus (a), must have a 95% upper bound within v1's
   pre-registered Flash margin of **6.2**. The same judge pass also reports (c) minus (b).
4. **No regression on what v1 kept.** Pages with zero notes must not exceed v21's (25 of 132). Notes attached to the
   wrong words (judge) must stay at most 2 per 100.

If 1 fails, the next step is the re-ask, measured the same way. If 3 fails, v2 does not ship, whatever 1 says.

## Not measured here

- lite.
- Summary and keywords (#7965 decision item 4).
- Note volume (item 3); notes per page is reported only.
