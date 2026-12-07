---
id: cjk-gpu-cell-845
version: 1
stage: [ocr]
measure: judged
reader: model
image_opened: true
verdict_scale: [show, caveat, fix]
issue: [845]
status: active
---
<!-- PRIOR ART: persian-cell-851.md (a cell test of fresh first reads of held books with no text, one page per book,
judged blind with judge.mjs judgePrompt). It names Persian and two agy/Opus read arms; this is the #845 GPU cell test,
two GPU arms over held early Korean and Japanese books, read one LEAF at a time. -->
## cjk-gpu-cell-845 v1 — is a GPU first read of this early Korean or Japanese leaf what the leaf prints?

**What it is for.** The #845 GPU cell test. The agy test of the same books (whole-spread reads) invented text in all
three cells, so these 129 books (80 #845, 49 #867) are held. Two GPU arms: NDL Koten OCR v3 for Japanese manuscript, and
a PaddleOCR-VL-1.6 draft corrected by agy Gemini 3.8 Flash-low (`cli-ocr.mjs read --gpu-draft`) for Korean print
(hanmun) and Japanese print. A row says what the judge saw on one leaf of the book, for one arm (the run id names the
arm). It says nothing about the rest of the book.

**Sampling.** `frame.selection: picked`. The frame is the 129 held books (hold reason `cell-test-pending-845`). One page
per book: where the agy test drew the book, its page; otherwise the agy test's draw rule. Two-leaf spreads were split as
the paddle print lane does (NDL ruler crop, gutter detect, 3% overlap) and one non-blank leaf kept. Every leaf was
checked by eye, and 5 bad cuts were re-cut by eye. The full draw is `sample.json` in the results folder.

**Reader and input.** One blind `claude -p --model opus` call per output, with the leaf image and the candidate text
and no route or model name (`judge.mjs` judgePrompt, unchanged). Wrong-page controls, repeats and planted Han
substitutions go through the same judge and are not recorded here. Reader in the row: `{kind: model, model,
image_opened: true}`.

**Serious.** A page is serious when the judge names a defect of severity `wrong_text` or `misleads`, or a wrong-page
defect (I1). A page accepted with only cosmetic defects is `minor`; one accepted with none is `clean`.

**Qualitative record.** Every page has a `page_notes` entry with the judge's reader note and its defects.
`text_provenance` hashes the text the judge read. No read was written, so every row is `changed_since_check` by
construction: the verdict is about a candidate, not about served text.

**Verdict.** `verdict_source: rule`: `fix` for a page with a `wrong_text` defect, `caveat` for another serious page,
`show` otherwise.

**Readers.** v1 rows do not warn readers and give no "checked" line (`reader_warning: false`): the books are hidden,
and one leaf of each was read.

**Known blind spots.** One judge family, one read per page. Opus is not a specialist reader of kuzushiji or of
small interlinear glosses. 1 of 6 repeats flipped accept, so a single verdict is noisy near the line.

**Rows written by** `scripts/eval/route-judge-6740/cjk-gpu-cell-845/record-checks.mjs`, through `recordPageVerdicts()`,
one row per book per arm. Evidence: `verdicts-opus.jsonl.gz` and `key.json` in
`scripts/eval/route-judge-6740/results/cjk-gpu-cell-845/`.

**Versions.** v1 — 2026-11-24 (#845).
