---
id: opus-upgrade-1359
version: 1
stage: [ocr]
measure: judged
reader: model
image_opened: true
verdict_scale: [show, caveat, fix]
issue: [1359, 380]
status: active
---
<!-- PRIOR ART: lane-spot-check.md (the #199 wave audits used it: one text judged at a time, accept + fidelity) and
paired-arm-stored-english.md (paired, but for English). This one judges the written correction and the text it replaced
side by side in one call, blind and shuffled, because the question is "did the upgrade help this page?", not "is this
page good?". -->
## opus-upgrade-1359 v1 — the re-audit of an Opus correction lane over stored Flash-Lite text

**What it is for.** The #1359 step 4b batches: router cells bound to `lite>opus` (sanskrit-lite/print first), where
Opus corrects the stored Flash-Lite transcription against the page image (`scripts/batch/ocr-convergence/correct.mjs`,
10 pages a call) and `cli-ocr.mjs apply` writes it, stamped `ocr.pipeline = opus-correct-lite-1359`. The re-audit
answers "is the written text better than what it replaced, and how much less misleading?" for one batch.

**Sampling.** 40 pages drawn at random from the pages the batch wrote (apply's `--emit-written`), one per book first,
then second pages from other books. `frame.selection` is `random`, unseeded.

**Reader and input.** One sealed `claude -p --model opus` call a page (Read only; `judge.mjs` `opusCall`; the prompt is in
`scripts/eval/route-judge-6740/results/opus-upgrade-1359/pair-judge.mjs`), with the
page image and both texts as candidates A and B in random order; the prompt says the order means nothing and does not
say which text is new. Per candidate: accept, fidelity 1-5, and defects with a `judge.mjs` TAXONOMY class and a
severity (cosmetic | misleads | wrong_text). Then a preference: A, B or same. A page the judge prefers the stored text
on, or that the accept/fidelity rule calls worse, is judged a second time with the order swapped; it counts as worse
only if both calls say so, and only then is it reverted.

**Same family.** The judge is Opus and so is the corrector. #7263 measured an Opus judge favouring Opus manuscript
readings by about 43 points, so on manuscript cells this method needs a cross-family re-check. On print cells it is
the brief's check, and the row says so.

**Serious.** The written text is serious if the judge does not accept it or gives it fidelity 3 or less; its findings
are its misleads and wrong_text defects (or the judge's note when it lists none). `page_verdict`: `fix` at fidelity 1,
`caveat` for any other serious page, else `show`.

**Severity per 1K words.** misleads + wrong_text defects per 1,000 whitespace words (tags removed), for the stored and
the written text over the same pages. This is a count of the judge's defects, not a calibrated error rate.

**Readers.** v1 rows do not warn readers (`reader_warning: false`): they are the lane's measurement, written by a
same-family judge.
