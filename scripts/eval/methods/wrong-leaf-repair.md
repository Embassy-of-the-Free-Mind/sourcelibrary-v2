---
id: wrong-leaf-repair
version: 1
stage: [ocr]
measure: judged
reader: model
image_opened: true
verdict_scale: [show, caveat, fix]
issue: [627, 199]
status: active
---
<!-- PRIOR ART: judged-pages.md (the route judge's verdict on a stored transcription, read once per run of the judge) and
the #199 second read (scripts/eval/experiments/2026-11-14-second-read-199.md: the same agy judge, the same better/same/worse
rule, recorded as a file, not as book_checks rows). Neither records what a standing REPAIR left on the page, so the next
repair-queue build could not tell a repaired page from an unrepaired one. -->
## wrong-leaf-repair v1 — after the repair lane worked on a page, is its transcription this leaf's text?

**What it is for.** `scripts/batch/wrong-leaf-repair.mjs` (v3#627 part 2) repairs the pages a check measured as carrying
another leaf's text, a transcription of fidelity ≤ 2, or a `wrong_text` defect. Each page it works on with an Opus
correction ends here: the transcription the page holds after the run, judged blind against its image. The next
repair-queue build reads these rows like any check, so a repaired page leaves the queue and an unrepaired one stays.

**Sampling.** None: the pages are the lane's own worklist (contained pages first, then `queued` repair-queue rows with a
repair-worthy note), at most `--max-pages` a run. `frame.selection` is `picked`. No rate over the corpus can be read from
these rows.

**Reader and input.** agy `gemini-3.8-flash-low` (a judge outside the Claude family that made the correction), one text a
call, the route-judge prompt (`scripts/eval/route-judge-6740/judge.mjs` judgePrompt via
`scripts/eval/correction-pass-7818/lib.mjs` judgeAgy), the page image and one transcription, not told which text it is.
The stored text is judged once and the correction twice, in shuffled order. The verdict recorded is the one on the
text the page holds afterwards: the correction's first verdict when it was written, else the stored text's.
Reader in the row: `{kind: model, model: 'agy gemini-3.8-flash-low', image_opened: true, via: agy, pool}`.

**Serious.** The judge did not accept the transcription (`accept: false`): the leaf's text is not faithfully there.

**Verdict.** `verdict_source: rule`, per page: `show` when accepted with fidelity ≥ 4, `caveat` when accepted below 4,
`fix` when not accepted. The book row's verdict is the worst page's.

**Readers.** v1 rows do not warn readers (`reader_warning: false`): the pages were picked because a check had already
found them bad, and the judge is one model. A wrong-page finding here never triggers containment (the lane records with
`contain: false`; a contained page it could not repair stays withheld anyway).

**Known blind spots.** The English is not judged: a page whose only problem was its English is re-translated and gets
no row; the next paired-fifths check of the book reads it. A single Gemini judge, with the #199 noise measured there (a
single "worse" call confirmed 15 of 55 times), which is why a write needs two accepting calls.

**Who writes its rows.** `scripts/batch/wrong-leaf-repair.mjs run --apply` only, through `recordPageVerdicts()`.

**Versions.** v1 (2026-11-20, v3#627): first version.
