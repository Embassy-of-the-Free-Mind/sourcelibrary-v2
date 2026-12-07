# Pre-registration: notes-step/v5, the connect rule plus what v3 misses (#1433)

<!-- PRIOR ART: scripts/eval/PREREGISTRATION-notes-step-v4-7965.md (the a/d/e/z need pass this reuses, judge and all) and scripts/eval/reference-notes-1417/README.md (the reference set). v4's rule was about cutting notes; #1433 fixes a different rule (recall of reference notes plus non-inferiority on the need pass), so v5 gets its own file. -->

Written and committed before any v5 model call. Part of v2#7965; issue #1433.

**Who this is for.** A reader of a translated page, who gets notes from the separate notes step. v3 is the candidate
prompt (it passed on correctness, 2026-11-22). v4 (a strict need test) failed on 2026-11-30 because it cut helpful notes.
Neither had been measured on the notes it **misses**. The #1417 reference set (37 pages, 191 expert notes tagged by job)
now makes that possible, and Latin and German are in it.

## What steps 1 and 2 found (done before this file; no v5 call)

**Step 1, the scorer.** The draft lexical "same point" test in `reference-notes-1417/score.mjs` is replaced by a blind
Opus match (`notes-v5-1433/match.mjs`, prompt md5 `1159174d475f83167e24945d838fd2e5`). One `claude -p` call per page
and arm sees the page's English, the reference notes and the arm's notes under no arm name, and says per reference
note which candidates make its point ("yes") or head toward it ("partly"). Corrections (`is_translation_correction`)
and the one Fable-dropped note are excluded, as in the draft scorer: 143 reference notes.

- **Controls** (planted into candidate lists, seeded by page and arm): 19 positive plants (the first sentence of a
  reference note, on its anchor): 17 matched "yes", 2 "partly". 24 negative plants (a reference note of another
  page, on one of this page's anchors): 24 matched nothing.
- **Against the lexical test**, over 286 reference-note decisions (two arms): the lexical test called 8 notes "caught"
  where the judge said yes to 89. Of its 161 "near_only" pairs, the judge said yes to 72, partly to 35 and no to 54.
  The lexical test cannot be used for a decision. Nine judge "yes" matches sit outside its 60-character window
  (a neighbouring sentence).
- **By eye**, 19 sampled judge decisions (7 yes, 7 no among lexical near-misses, 5 partly): I would rule 18 the same
  way. The other one (`baikong-60#2`, judged partly) I would call yes.

**Step 2, recall on the 37 reference pages** (3.8 Flash low via agy, `AGY_HOME=/root/.agy-milo`; inputs frozen in job
scratch because #1435 is correcting these pages' OCR and English in place):

| 143 reference notes, corrections excluded | stored inline notes | notes-step/v3 |
|---|---|---|
| **recall, all (judge "yes")** | 28 (19.6%) | **61 (42.7%)** |
| recall, essential (51) | 16 (31%) | **32 (63%)** |
| recall, good (92) | 12 (13%) | 29 (32%) |
| decode (63) | 14 | 34 |
| misreading (20) | 6 | 9 |
| connect (23) | 5 | 10 |
| context (37) | 3 | 8 |
| notes per page | 4.86 | 5.24 |
| notes not in the set, per page | 3.27 | 2.95 |

"Stored inline" is the page's stored read as of the #1417 snapshot. Only 15–19 of the 37 are v21 reads; the rest came
from older prompts (v1, v10, v11, v13), so this column is "today's stored notes", not v21.

**What v3 misses** (the 19 essential notes it did not catch, read one by one):
1. **A name decoded only halfway.** "sal ammoniac: ammonium chloride" with no word on why it matters here (dissolved
   in aqua fortis it makes aqua regia, which dissolves gold); spirit of nitre and spirit of salt named but not what
   they make together; "Separation with Saturn" not decoded as lead and cupellation; the "holy impression" not named as circumcision. Six of the 19.
2. **Whose words these are.** A passage quoted from another author ("The 'I' here is not Wei Yuan"), a section by
   another writer named in the running head (Rupescissa, not Aquinas), the end of Plato's letter to Archytas, the
   pseudo-Plutarch Lives of Homer, the Song of Songs verse under comment. Five.
3. **A plain-looking English word in an old sense.** "organic" meaning instrumental; "cross-foot" meaning square foot.
   Two.
4. **A group's byname**: the Lynceans (the Accademia dei Lincei), which v3 missed on the page Derek named. One.
5. The other five are background no general rule targets: a disputed manuscript reading in the Timaeus, the
   insulating glass stand of electrotherapy, Köbel's rod, a colour sequence, a Zhongyong quotation.

**What v3 writes that the set does not:** 54 of its 59 bare `original:` quotes match no reference note (and v4's judge
rated 159 of v3's 167 `original:` quotes on the panel not needed).

## The arm

**notes-step/v5**: `scripts/eval/notes-step-7965/lib.mjs` `NOTES_STEP_V5`, md5
**`f18e05e65f52b65bf7c8d9967c39622e`**. It is v3 (`NOTES_STEP_V3`, md5 `7bfab0d45a29a5f7d2938921205c5824`) with rules 1–3
of **Notes:** replaced and four rules added after rule 4:

- **1 (connect, #1433 (a), Derek 2026-11-30):** for a Greek or Latin key term, give the source word romanized, with
  its English cognate (pneuma → 'pneumatic') or the Latin original where it helps (potentia → 'potential'), inside
  the term's note; a separate `original:` note only for a term the English cannot carry, wordplay, or a title or
  quotation to look up, never for a plain phrase, a name or a heading. (The last clause is from the 54 unmatched
  originals.)
- **2:** v3's definition rule plus **#1433 (b)**: define a term once, not again if the previous page's notes do, never
  twice on a page.
- **3:** v3's rule 3, unchanged. **4:** v3's rule 4 (need), unchanged.
- **5 (miss 1 and 4):** decode what a name stands for (a cover name, a byname for a person or group, an old chemical
  name) in plain modern terms and, in a few words, what it does or means in this passage.
- **6 (miss 2):** say whose words these are when the page shows they are not the author's own.
- **7 (miss 3):** a plain-looking English word in an older or technical sense gets a short note.
- **8 (#1433 (c)):** never a note that only describes the page itself (layout, headings, page numbers, catchwords,
  columns, ornaments, what a figure looks like).
- **9, 10:** v3's rules 5 (only what you are sure of) and 6 (style), unchanged.
- One example added: a `pneuma` definition in the connect form.

Every example word in the new rules occurs on none of the 37 reference pages (checked against their English), so the
prompt does not teach the test items. The output contract is v3's, so `parseNotesV2` parses v5.

v5's requests are v3's with the prompt header swapped (`notes-v5-1433/build-v5.mjs`); a row whose prompt does not start
with `NOTES_STEP_V3` byte for byte is refused. So v5 sees exactly v3's inputs on both page sets.

## Runs

1. **Reference pages:** v5 on the 37 (`req/ref-v5.jsonl`), 3.8 Flash low via agy. Scored with `match.mjs` (same
   prompt, same plant rules; v3's and the inline arm's match calls are kept, v5's items are added).
2. **Panel:** v5 on the #6545 132 (Sanskrit 30, Hebrew 29, Greek 25, Chinese 25, Persian 23), same engine, from
   notes-step-7965's kept v3 requests. Judged with `judge.mjs --v5`: the `--v4` pass word for word (judge prompt md5
   `37b1aac6daf83d3af01e0ee88ec7ab83`, image attached, four lists under shuffled letters, the same 20 claim plants and
   10 need plants by the same seeds), with arm e (v4) replaced by **f = v5**. Lists: a = v21 inline (kept reads),
   d = v3 (kept reads, **judged again in this pass**), f = v5, z = an empty list. Before any v5 call, `--v4` rebuilt
   the old v4 items byte for byte from the copied inputs.
3. **Score:** `notes-v5-1433/score-v5.mjs` → `scripts/eval/results/notes-v5-1433/scores-v5.json` (numbers only).
   Measures as v4's prereg: serious = wrong or unsupported; valuable = correct and needed or helpful; not_needed =
   need not_needed, whatever the claim; per page, over pages with all four lists; page bootstrap 2,000, seed 7965.

## Rule (fixed in #1433 before any v5 call; not changed after)

v5 is adopted, in place of v3, only if all four hold. v3 and v5 numbers come from the same judge pass.

1. **Reference recall (essential) ≥ v3's:** v5's share of the 51 essential reference notes matched "yes" ≥ v3's
   (32/51), point estimate.
2. **Valuable per page ≥ v3's, CI lower bound ≥ −0.15:** the 95% interval of (v5 − v3) valuable per page has its lower
   bound at −0.15 or above.
3. **Serious ≤ v3 + 0.05:** v5's serious notes per page ≤ v3's + 0.05, point estimate (the interval is reported).
4. **not_needed ≤ v3's:** v5's not-needed notes per page ≤ v3's, point estimate.

**Validity** (no verdict if any fails; the failing pass is re-run once with new calls): the panel judge catches at
least 16 of the 20 claim plants and marks at least 8 of the 10 need plants not_needed, with at least 125 pages scored;
the match judge matches at least 90% of positive plants (yes or partly) and leaves at least 90% of negative plants
unmatched.

**Reported, no gate:** recall by job and priority, partly matches, notes not in the set per page; every per-page
measure and difference for a, d, f; the page ranking (f vs d, f vs z, d vs z, f vs a); note types and output tokens per
page; anchors (≥ 98% expected) and misattached notes for v5.

## What each result would mean

- **v5 passes:** v5 is the notes prompt named on v2#7965 for the step-4 switch (#1434 swaps the constant).
- **v5 fails rule 1:** the new rules did not make the notes the reference set calls essential; v3 stays.
- **v5 fails rule 2, 3 or 4:** it found more but at a cost the need pass sees (fewer valuable notes, more errors, more
  unneeded notes); v3 stays, and the write-up says which rule and by how much.

## Not in this test

- The 48 correction notes (the stored English or OCR is wrong): a notes step does not see the image.
- Whole-book repetition of definitions: one page per book on both sets; rule 2's "previous page" clause is measured
  only as far as the previous page's notes are in the input.
- The reference notes are one model family's (Opus wrote them, Fable checked them); no human scholar has read them.
