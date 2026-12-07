---
id: persian-cell-851
version: 1
stage: [ocr]
measure: judged
reader: model
image_opened: true
verdict_scale: [show, caveat, fix]
issue: [851]
status: active
---
<!-- PRIOR ART: euro-gpu-agy-cell-6871.md (a cell test of a route that is not running, one random page per book, judged
blind with judge.mjs judgePrompt). It names its own route (GPU draft > agy) and frame (European print); this is the
Persian cell test, two fresh-read arms (agy, Opus) over held Persian books with no text. -->
## persian-cell-851 v1 — is a fresh first read of this Persian page what the page prints?

**What it is for.** The #851 cell test: Persian print (mostly lithographed) and Persian manuscript, two cells the OCR
router had no row for. Two arms read the same pages: agy Gemini 3.8 Flash-low (`cli-ocr.mjs read`) and Opus through
`claude -p` (`claude-ocr.mjs --reread`), both on the live OCR prompt, one page a call. A row says what the judge saw on
one page of the book, for one arm (the run id names the arm); it says nothing about the rest of the book.

**Sampling.** `frame.selection: picked`. The frame is the 277 hidden Persian books of 30 or more pages with no text
(#851). Books in a seeded order (sha256 of seed and book id), one page per book from the middle 40% of the book in seeded
order; then by eye on contact sheets, excluded: word tables, an illegible leaf, two-leaf microfilm spreads, a
Latin-Persian glossary, a ruled table (the full rule is in the results folder's `sample.json`). 30 pages a cell.

**Reader and input.** One blind `claude -p --model opus` call per output with the page image and the candidate text, no
route or model name (`judge.mjs judge`, unchanged), and a Persian reading note (dots, confusable letters, invented
text). Wrong-page controls and repeats go through the same judge and are not recorded here. A second judge (Gemini 3.8
Flash-low through agy, the same prompt and image) read every output; its verdicts are in the results folder, not in
these rows. Reader in the row: `{kind: model, model, image_opened: true}`.

**Serious.** A page is serious when the judge names a defect of severity `wrong_text` or `misleads`, or a wrong-page
defect (I1). Accepted with only cosmetic defects is `minor`; accepted with none is `clean`.

**Qualitative record.** Every page has a `page_notes` entry with the judge's reader note and its defects.
`text_provenance` hashes the text the judge read. No read was written when the row was recorded, so every row is
`changed_since_check` by construction: the verdict is about a candidate, not about served text.

**Verdict.** `verdict_source: rule`: `fix` for a page with a `wrong_text` defect, `caveat` for another serious page,
else `show`.

**Readers.** v1 rows do not warn readers and give no "checked" line (`reader_warning: false`): the books are hidden and
one page of each was read.

**Known blind spots.** One recorded reader, one read per page. Neither judge reads Persian as a specialist would;
shikasta and dense marginalia are at the limit of what either can check. No planted control.

**Rows written by** `scripts/eval/route-judge-6740/persian-cell-851/record-checks.mjs`, through `recordPageVerdicts()`,
one row per book per arm. Evidence: `verdicts-opus.jsonl` and `key.json` in
`scripts/eval/route-judge-6740/results/persian-cell-851/`.

**Versions.** v1 — 2026-11-24 (#851).
