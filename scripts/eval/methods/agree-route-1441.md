---
id: agree-route-1441
version: 1
stage: [ocr]
measure: judged
reader: model
image_opened: true
verdict_scale: [show, caveat, fix]
issue: [1441]
status: active
---
<!-- PRIOR ART: judged-pages.md is the same instrument (route-judge-6740 judgePrompt) recorded from lane_judge_verdicts
by scripts/maintenance/judge-verdicts-to-book-checks.mjs; its mapping (checkFields) is reused here unchanged. This file
exists because #1441's verdicts live in a result folder, not in lane_judge_verdicts, and the brief names its own method id. -->
## agree-route-1441 v1 — the route judge on the stored 3 Flash read of the #1441 agreement-routing draw

**What it is for.** #1441 tests whether agreement between the stored 3 Flash read and two GPU drafts can route
latin-flash3/print pages. The outcome it rests on is the route judge's verdict on the stored, served text of every
drawn page. These rows keep those verdicts on the books they judged.

**Sampling.** `scripts/eval/agree-route-1441/draw.mjs`: 200 latin-flash3 print pages, one per book, seeded
(sha256 of `agree-1441` + id), strata pre-1600 / 1600+ (100 each), books in any eval panel excluded (pre-registration
`scripts/eval/experiments/2026-11-30-agree-route-prereg-1441.md` §1). `frame.selection` is `random`. Only `kind: item`
verdicts on arm `3flash` are recorded; drafts (PERO, OvisOCR3) were never served and controls are not page verdicts.

**Reader and input.** `claude -p --model opus` (Opus 5.5) with `judge.mjs` `judgePrompt` verbatim, one text a call,
the page image in the workspace, blind to arm and agreement score. Reader in the row: `{kind: model, model, image_opened: true}`.

**Serious.** As judged-pages: fidelity ≤ 3 (of 5). A serious page's `misleads` and `wrong_text` defects are its
findings (stage `ocr`); a page with an `I1` defect is `wrong_page`. `page_verdict`: `fix` at fidelity ≤ 2, `caveat` at
3, else `show`. outcome: `serious` at fidelity ≤ 3, `minor` at 4, `clean` at 5.

**Known blind spots.** One read a page, no second family; the prompt was tuned to rank routes and is strict. 6 repeat
items gave the run's noise floor (see the experiment file). Transcription only.

**Readers.** v1 rows do not warn readers (`reader_warning: false`): they are an eval's measurement. Invented text the
judge found on a served page is contained by its own job, by eye, not by this row.

**Rows written by** `scripts/eval/agree-route-1441/record.mjs`. Evidence:
`scripts/eval/route-judge-6740/results/agree-route-1441/verdicts-opus.jsonl` with `key.json`.

**Versions.** v1 — 2026-11-30 (#1441).
