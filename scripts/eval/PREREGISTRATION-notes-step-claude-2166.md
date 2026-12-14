# Pre-registration: the notes step on Claude Sonnet, against v3's kept notes (#2166)

<!-- PRIOR ART: scripts/eval/PREREGISTRATION-notes-step-v3-7965.md — v3's own per-page rule; this file applies it with the kept v3 reads (d) in v21's place and a new engine (s), on the same 132 pages, so it gets its own file rather than an edit to a passed pre-registration. -->

Written and committed before any model call of this test (job notes-claude-gate, 2026-12-11).

## Why this test

The notes step (`scripts/lib/notes-step.mjs`, prompt notes-step/v3, md5 `7bfab0d45a29a5f7d2938921205c5824`) writes the
reader's notes for pages translated with the PLAIN prompt. It could call only agy, and the agy logins are suspended,
so pages Opus translates since then get no notes (1,534 pages in Garzoni, Tassoni and Ramus on 2026-12-10). PR #2173
adds a Claude engine. A 30-page dry run (#2166, 2026-12-10 23:50Z) found Sonnet's replies usable and its anchors
sound, but 9.2 notes a page against v3's 4.55 on 3.8 Flash. Volume is what failed notes-step/v2 (more notes, more
wrong notes per page). This test asks: **are Sonnet's notes, on the v3 prompt unchanged, at least as safe per page as
the v3 notes 3.8 Flash wrote?**

**The result that changes a decision:**
- An arm passes: the notes step's default engine becomes `auto` (a page Claude translated gets Claude's notes) with
  the passing arm's model and effort, and the owed pages are drained.
- No arm passes: the default stays `agy`, nothing is written, and the owed pages wait (a DECISION on #2166).

## Pages and inputs

- **Pages:** the #6545 132, one page per book, 14 languages, as v3 was judged.
- **Requests:** v3's kept request file (`req/cli-notes-v3.jsonl`, from the v3 run's folder on main, shipped to the
  cold store as `cold/main/notes-step-7965-w-for-2166.tar.zst`, sha256 `b91de3a6…`). Each prompt is sent byte for
  byte; a row whose md5 is not its `prompt_hash`, or that does not start with notes-step/v3, is refused. So both arms
  see the same transcription, PLAIN translation, numbered sentences and previous-page notes.
- **Check before any call:** `score-v3.mjs` over the shipped files reproduces the committed `scores-v3.json`
  (per-page figures, judge block, verdict). Done 2026-12-11: identical.

## Arms

- **(d) notes-step/v3 on gemini-3.8-flash-low:** the kept replies `arms/flash38-notes-v3.jsonl` (2026-11-22). Not re-run
  (agy is suspended and is not called).
- **(s) notes-step/v3 on claude-sonnet-5-5, effort medium:** `scripts/lib/claude-cli.mjs claudeGatedTextCall`
  (the call the production writer makes with `--engine=claude`: clean `claude -p`, no tools, subscription env, 2
  attempts), model `sonnet`, effort `medium` (the CLI default pinned by #2151, and the effort of the 30-page dry run).
- **(l), only under the fallback below:** as (s) at effort `low`.

Both arms are parsed with the eval's v3 parser (`lib.mjs parseNotesV2`) against the same English
(`bench7499/arms/flash38-plain.jsonl`), as v3 was.

## Judge

- Blind Opus via `claude -p` (`route-judge-6740/judge.mjs opusCall`, Read only, page image in the workspace), with
  v3's judge prompt unchanged (`notes-step-7965/judge.mjs JUDGE_PROMPT`, md5 `0e4f659a7a6cadfa0ae6409ca96a02b0`) and the
  page's transcription from `bench7499/records.jsonl`, as v3 was judged.
- **One new pass over both lists (d, s) per page, under shuffled letters.** d is judged again in this pass, so both
  arms share the judge's run-to-run spread; the v3 pass's verdicts are not reused.
- **Plants:** v3's method unchanged: 20 pages (seed 7965, the flash38 draw), one extra note in one list of the page,
  half a copied real note with a number shifted, half a real note from another book's page.
- **Thinking off:** the judge runs with `MAX_THINKING_TOKENS=0` set. The 2026-12-08 record
  (`experiments/2026-12-08-judge-thinking-check-1958.md`) found no CLI switch that reliably turns Opus's thinking
  off, so it is set, not guaranteed: the thinking tokens each call reports are recorded and given in the result.
- Writer and judge calls run serially or two at a time, on the subscription.

## Measures (v3's, per page)

Counted over pages judged with both lists; image notes and plants excluded.
- **serious:** `wrong` or `unsupported`.
- **rejected:** `wrong`, `partly_wrong` or `unsupported`.
- **useful:** `correct` with `restates: false`.
- **misattached:** `attached: false`.
- Differences (s − d) by page bootstrap: 2,000 resamples, seed 7965, 95% percentile interval.

## Rule. (s) passes only if all hold

1. **Serious:** (s − d) serious per page, upper bound ≤ +0.05.
2. **All rejected:** (s − d) rejected per page, upper bound ≤ +0.10.
3. **Useful:** s's useful notes per page ≥ 0.8 × d's (point estimate).
4. **Mechanics:** anchors resolve (segment, exact, fuzzy, near) ≥ 98% of s's notes; misattached ≤ 2 per 100 of s's
   notes; 132 of 132 replies parse after the call's retries (one more resumable pass allowed for a page that failed).

**Validity:** the judge catches ≥ 16 of the 20 plants (judged `wrong`, `partly_wrong` or `unsupported`), and ≥ 125
pages are judged with both lists. If not, no verdict; the pass is re-run once with new judge calls.

**Fallback, easy before hard, never in parallel:** if (s) fails ONLY on rule 1 and/or rule 2, run ONE more arm, (l),
Sonnet at effort `low`, then judge it in a second pass of the same design (lists d and l; d judged again) under the
same rule. Then stop: no third arm. If (s) fails rule 3 or 4, or (l) fails, no arm passes.

## Reported, no gate

- Notes per page and notes per 100 English words (words of the PLAIN English the notes anchor to), both arms.
- Output tokens per page (and thinking tokens where reported), both arms; Sonnet's list cost per page.
- Zero-note pages; half_right per page; rejected and serious per 100 notes.
- The judge's thinking tokens per call.

## Not in this test

- Opus as the notes writer; any prompt change; pages beyond the 132.
- Any write to `pages` or `page_annotations` (the drain is step 2 and runs only if an arm passes).

**Spend:** subscription only. 132 Sonnet calls and 132 Opus judge calls (264 more under the fallback). No paid API, no
agy.
