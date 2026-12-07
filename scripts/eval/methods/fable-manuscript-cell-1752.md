---
id: fable-manuscript-cell-1752
version: 1
stage: [ocr]
measure: judged
reader: model
image_opened: true
verdict_scale: [show, caveat, fix]
issue: [1752]
status: active
---
<!-- PRIOR ART: agree-route-1441.md and reader-request-route-1346.md record a route judge's verdicts from a result
folder; this one records the second step #1752 adds on top of the judge, a five-place check of the chosen read against
the page image before it is written, so the row says what was checked on the text now on the page. -->
## fable-manuscript-cell-1752 v1 — five places checked against the image on each read #1752 wrote

**What it is for.** #1752 tested Fable 5.2 as corrector and as reader on five manuscript cells. The best read of a
tested page was written only where both blind judges (Opus and Fable, `judge.mjs` `judgePrompt`, image open) accepted
it with no wrong-text defect, the Opus judge scored it above the stored text, and a separate checker then compared five
places of the read with the image. These rows keep that last check on the books whose page was rewritten.

**Sampling.** The #1752 draw (`results/fable-manuscripts-1752/sample.json`): repair-queue pages of the manuscript
columns of latin-flash3, latin-lite, arabic-flash3, greek-flash3 and hebrew-flash3, one page a book, hands labelled by
eye. `frame.selection` is `picked`: only pages whose read was written are recorded, so the rows are not a rate.

**Reader and input.** A Claude Opus 5.5 subagent with the page image (whole leaf and three enlarged bands) and the
chosen read, not told which arm made it. It picks five places spread over the leaf (first line, last line, a name or
number, two in between), reads each from the image first, then compares. Reader in the row:
`{kind: model, model: claude-opus-5-5, image_opened: true}`.

**Serious.** A read with any place that does not match the image is not written and gets no row. Written pages are
`clean` when the Opus judge gave fidelity 5 and `minor` at 4 (its cosmetic defects are kept in `page_notes`).

**Known blind spots.** Five places are a spot check, not a collation; the checker and one judge share a model family
with the Opus arm, and the Fable judge with the Fable arms (the judge control is in the experiment note). Transcription
only: the English on these pages was made from the older text until it is translated again.

**Readers.** v1 rows do not warn readers (`reader_warning: false`).

**Rows written by** `scripts/eval/route-judge-6740/results/fable-manuscripts-1752/record-byeye.mjs`. Evidence:
`scripts/eval/route-judge-6740/results/fable-manuscripts-1752/byeye-written.jsonl`.

**Versions.** v1 — 2026-12-03 (#1752).
