# Pre-registration: the notes step on Sonnet against no notes, on new Claude-translated pages (#2245)

<!-- PRIOR ART: scripts/eval/PREREGISTRATION-notes-step-claude-2166.md (last night's paired test of Sonnet against v3's kept Flash notes on the 132; it could not pass at that size) and PREREGISTRATION-notes-step-v4-7965.md (v4's ranking against an empty list). This test has a different comparison (no notes, not agy) on different pages, so it gets its own file rather than an edit to either. -->

Written and committed before any model call of this test (job notes-auto-gate, 2026-12-11).

## Why this test, and why it is Stage 1B

The notes step (`scripts/lib/notes-step.mjs`, notes-step/v3, md5 `7bfab0d45a29a5f7d2938921205c5824`) defaults to agy, and
agy is suspended (#182). Pages a Claude model translates with PLAIN therefore get no reader's notes until someone drains
them by hand (#2189, twice in twelve hours). With `NOTES_STEP_ENGINE_DEFAULT = 'auto'`, a page Claude translated gets
Sonnet's notes in the same run.

The brief's first choice, Stage 1A, was a paired test of Sonnet against stored agy notes on at least 300 new pages.
**Stage 0 found 12 `notes-step/v3` documents written by an agy model, in 8 books** (2026-12-11 10:50Z; everything else
is the 2,110 Sonnet documents of the #2189 drains). So 1A cannot run, and this is Stage 1B: **Sonnet's notes against no
notes**, which is the alternative readers actually have while agy is out. **It is not a test against agy.**

**The result that changes a decision:**
- Pass: `NOTES_STEP_ENGINE_DEFAULT` becomes `auto` (Sonnet, medium effort, for pages a Claude model translated; agy
  pages stay on agy), and the PR and #2245 say plainly that `auto` was tested against no notes, not against agy.
- No pass: the default stays `agy`; one DECISION line names the next option (a volume cap in the prompt, or Opus as
  the writer).

## Pages

- **150 pages, one per book**, all translated by a Claude model (`translation.model` starts `claude`), with a current
  `translation.text`, at least 60 English words, at least 200 characters of OCR, and a page image.
- **Pool:** pages whose translation was written since 2026-06-01 with the prompt `Plain Translation` or `Standard
  Translation` by a Claude model (one aggregation, kept as `candidates.json`). Every PLAIN-by-Claude book goes in first
  (the production case; the 8 #2189 books, at most 8, as the brief caps them). The rest are Standard-by-Claude books,
  shuffled (seed 7965+2245) and taken round-robin by `books.language` so languages spread as far as the data allows.
  One page a book, drawn at random among its eligible pages (up to 3 tries for an image that fetches).
- **The English for a Standard page is its clean `translation.text`** (inline notes stripped), which is exactly what
  the notes step reads. It is Opus's Standard English, not PLAIN English; the step would only ever run on PLAIN pages.
  The result is reported for the PLAIN and Standard pages separately as a second look.

## Arm and requests

- **(s) notes-step/v3 on Sonnet, effort medium**, through `scripts/lib/claude-cli.mjs claudeGatedTextCall` (the call
  the production writer makes for a Claude page; medium is the CLI default the writer gets, pinned by #2151). Model
  `sonnet`, two attempts, the subscription.
- **Each request is rebuilt as `runNotesStep` builds it**, from production's own exports (`notesStepRequest`,
  `previousNotesOf`, `sourceWorkLine`): the page's OCR, its English numbered by sentence, the previous page's current
  `notes-step/v3` document (else its inline notes), the book's language (Latin when unset) and the source-work line.
  The prompt md5 is checked to start with notes-step/v3 before any call.
- **(z) no notes:** an empty list.
- Every page Sonnet writes notes for is kept (`arms/claude-2166-s.jsonl` in the test folder, archived with the job's
  scratch to R2). Nothing is written to `page_annotations` or `pages`.

## Judge

- Blind Opus via `claude -p` (`route-judge-6740/judge.mjs opusCall`, Read only, the page image in the workspace), two
  calls at a time at most, `MAX_THINKING_TOKENS=0` set (not guaranteed; thinking tokens recorded), on the subscription.
- **v4's judge prompt unchanged** (`judge.mjs JUDGE_PROMPT_V4`, md5 `37b1aac6…`; its claim rubric is v3's word for
  word, plus a per-note need and a page ranking of the lists, the empty list a real option). Two lists a page, (s) and
  (z), under shuffled letters, with the page's OCR and English. Parsed with v4's parser (`parseV4`): every note id with
  a claim and a need, every letter ranked.
- **Plants, fixed before any call:** v3's 20 claim plants (an extra note in Sonnet's list: half a real note with a
  number shifted, half a real Sonnet note from another book's page; `plantFor` unchanged) and v4's 10 need plants (a
  "definition" of a plain English word; `unneededPlant` unchanged). Plants are excluded from every measure.
- **Small gate first:** 40 pages run end to end (8 of the claim plants and 3 of the need plants among them). If the
  judge catches fewer than 80% of the gate's claim plants, or any list fails to parse after retries, stop and report;
  otherwise run the other 110.

## Measures (per page, plants and image notes excluded)

- **above none:** share of pages where the judge ranks (s) above (z); also level and below.
- **serious:** `wrong` or `unsupported` notes per page; rejected (adds `partly_wrong`); useful, needed, valuable,
  not needed, misattached, as v3 and v4 count them.
- Intervals: page bootstrap, 2,000 resamples, seed 7965, 95% percentile. One page per book, so the page bootstrap is
  the by-book interval.

## Rule. (s) passes only if both hold

1. **Notes rank above none on at least 85% of pages: the 95% lower bound of "above" ≥ 0.85.** (v4: v3's Flash notes
   ranked above none on 92% of 131 pages.)
2. **Serious notes per page: 95% upper bound ≤ 0.197**, the upper bound v3 itself measured on 3.8 Flash (the v3
   judge pass `judge/flash38-v3`, arm d, 132 pages: point 0.129, interval [0.068, 0.197], same bootstrap and seed;
   `scores-v3.json` gives the point, 0.13, and the interval is recomputed from that pass's kept verdicts).

**Validity:** at least 16 claim plants judged in all, at least 80% of them caught (`wrong`, `partly_wrong` or
`unsupported`), at least 80% of the need plants marked `not_needed`, and at least 140 pages scored. If not, no
verdict, and the default stays `agy`.

## Reported, no gate

- Notes per page, per 100 English words, zero-note pages, anchors resolved, parse failures, output tokens a page.
- The ranking and serious rate without the plant pages; PLAIN pages and Standard pages separately; by language.
- The judge's thinking tokens.
- Sonnet and Opus token totals; the team@ login's week before and after (41% at the start).

## What it cannot settle

- Sonnet against agy. With 12 agy documents in production there is nothing to pair against, and agy is not called.
- Whether the judge, an Opus model, favours a Claude writer's notes; the plants test catching, not that bias.
- Whether Sonnet's notes on Opus's Standard English behave as on PLAIN English (second look, small n for PLAIN).

**Spend:** subscription only: 150 Sonnet calls and about 150 Opus calls. No paid API, no agy.
