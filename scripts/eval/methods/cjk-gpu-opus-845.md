---
id: cjk-gpu-opus-845
version: 1
stage: [ocr]
measure: judged
reader: model
image_opened: true
verdict_scale: [show, caveat, fix]
issue: [845]
status: active
---
<!-- PRIOR ART: cjk-gpu-cell-845.md (the same books, the same leaves, the same judge prompt). That method records the
first GPU arms (Paddle > agy, NDL Koten v3). This one records the second test's arms: GPU and NDL drafts corrected by Opus,
on prepared inputs (text-block crops, full resolution). -->
## cjk-gpu-opus-845 v1: is a corrected GPU read of this early Korean or Japanese leaf what the leaf prints?

**What it is for.** The second #845 cell test. It uses the same 129 held books and the same leaf of each book as
cjk-gpu-cell-845. The inputs were prepared first:
- a crop to the text block that removes any facing-leaf column;
- full resolution, where the first test downscaled each leaf to 2744 px;
- four overlapping 2x2 tiles, so small glosses and kunten can be read.

The arms:
- a PaddleOCR-VL-1.6 draft corrected by Opus, with a correction prompt written for each script, for Korean hanmun print
  and Japanese print;
- for Japanese print, also a draft with layout on;
- an NDL Koten OCR v3 draft at full resolution, corrected by Opus, for Japanese manuscript;
- the prepared Paddle draft corrected by the old agy corrector, so the effect of the prep and the effect of the corrector
  can be told apart.

A row says what the Opus judge saw on one leaf, for one arm (the run id names the arm). It says nothing about the rest
of the book.

**Sampling.** `frame.selection: picked`. The draw is cjk-gpu-cell-845's `sample.json`, unchanged: one leaf per book.

**Reader and input.** One blind `claude -p --model opus` call per output, with the cjk-gpu-cell-845 leaf image and the
candidate text. No route or model name is given (`judge.mjs` judgePrompt, unchanged). Wrong-page controls, repeats and
planted Han substitutions go through the same judge and are not recorded here. A second judge, agy Gemini 3.8
Flash-low, read the same items with the same prompt. Its verdicts are in the evidence folder and not in these rows.
Reader in the row: `{kind: model, model, image_opened: true}`.

**Serious.** A page is serious when the judge names a defect of severity `wrong_text` or `misleads`, or a wrong-page
defect (I1). A page accepted with only cosmetic defects is `minor`. One accepted with no defects is `clean`.

**Qualitative record.** Every page has a `page_notes` entry with the judge's reader note and its defects.
`text_provenance` hashes the text the judge read. No read was written, so every row is `changed_since_check` by
construction: the verdict is about a candidate, not about served text.

**Verdict.** `verdict_source: rule`: `fix` for a page with a `wrong_text` defect, `caveat` for another serious page,
`show` otherwise.

**Readers.** v1 rows do not warn readers and give no "checked" line (`reader_warning: false`): the books are hidden,
and only one leaf of each was read.

**Known blind spots.** The corrector and the judge are both Opus, which is why the Gemini second judge exists. The two
judges disagree widely: Gemini rejects far more pages. Opus is not a specialist reader of kuzushiji.

**Rows written by** `scripts/eval/route-judge-6740/cjk-gpu-opus-845/record-checks.mjs`, through `recordPageVerdicts()`,
one row per book per arm. Evidence: `verdicts-opus.jsonl.gz`, `verdicts-gemini.jsonl.gz` and `key.json` in
`scripts/eval/route-judge-6740/results/cjk-gpu-opus-845/`.

**Versions.** v1, 2026-11-25 (#845).
