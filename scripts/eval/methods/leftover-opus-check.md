---
id: leftover-opus-check
version: 1
stage: [translation]
measure: judged
reader: model
image_opened: true
verdict_scale: [show, caveat, fix]
issue: [633]
status: active
---
<!-- PRIOR ART: lane-spot-check.md (a lane's check of what it has already written; its own header says another rubric is a
new method); paired-arm-stored-english.md (the same judge prompt and the same serious rule, but on the served English of a
test). This one judges a lane's reads BEFORE they are written, and decides whether the book is written at all. -->
## leftover-opus-check v1: three pages of a book, judged before the leftover-week lane writes it

**What it is for.** To keep the leftover-week lane (`scripts/workers/leftover-translate.mjs`) from writing a book whose
new English is wrong. It answers "may this book be written?", not "how good is the book?".

**Sampling.** The first time the lane takes a book: three of its pages that wait for English, one from each third, by a
hash of the page id, a page with 400 or more characters of transcription first choice. A book with three or fewer such
pages is judged whole. `frame.selection` is `random`.

**Reader and input.** One `claude -p --model opus` call a page with the route judge's prompt
(`scripts/eval/route-judge-6740/judge.mjs` `judgePrompt`): the page image, the stored transcription, the new English.

**Serious.** A `misleads` or `wrong_text` defect. Each becomes an `errors` entry, stage `translation` (the judge does not
say whether the transcription caused it; on #633 most wrong text did come from the transcription). `I1` is `wrong_page`.

**What it decides.** A page with another leaf's text, or wrong text in a page the judge would not publish, is not
written. Two such pages: nothing of the book is written, `frame.lane_stopped` is true and the lane does not take it again.

**Verdict.** `verdict_source: rule`. `fix` for wrong text or a wrong page, `caveat` for a misleading defect, else `show`.

**Readers.** `reader_warning: false`. The prompt was tuned to rank routes and is strict, and a page it rejects is never
served, so a warning on the book page would describe text no reader sees.

**Known blind spots.** Opus judges Opus. On #633 a Sonnet judge ranked the two routes the same way, but neither is a
human reading. Three pages: at the 8 in 30 rate that test measured, about one good book in five is stopped by chance.

**Rows written by** the lane, through `recordPageVerdicts()`, one row a book.

**Versions.** v1 (2026-12-11, #633).
