---
id: kor-release-845
version: 1
stage: [ocr]
measure: judged
reader: model
image_opened: true
verdict_scale: [show, caveat, fix]
issue: [845]
status: active
---
<!-- PRIOR ART: cjk-gpu-opus-845.md (the same books; blind Opus judge on candidate reads of one leaf a book). That method
records a route test. This one records the by-eye checks of the release that followed it: reads made by the release lane
itself (scripts/workers/kor-print-845), looked at against the leaf image before and after the write. -->
## kor-release-845 v1: does the release lane's read of this Korean hanmun print page print what the page prints?

**What it is for.** The release of the Korean hanmun print books of #845 and #867 on PaddleOCR-VL-1.6 > agy
gemini-3.8-flash-low (typed-gt-845, PR #995). Two by-eye checks are recorded:

- **gate 1** (run `kor-release-845-gate1`): the 10 Korean test leaves of cjk-gpu-opus-845 with no typed edition, read
  by the release lane's own prep and corrector, before any write. Pass = no facing-leaf column and no invented line.
  The read checked is a candidate. The page's written text came from the full run, so it may differ.
- **spot check** (run `kor-release-845-spot`): 3 written pages from 3 different books, after the write. The text checked
  is the stored `ocr.data`.

A row says what one reader saw on those pages. It says nothing about the rest of the book.

**Sampling.** `frame.selection: picked`. Gate 1 = the test draw's unmatched Korean leaves. Spot check = one random
written page from each of 3 books drawn at random from the written books.

**Reader and input.** The job's own session (claude-opus-5-5) with the leaf image and the text open side by side. This is
not blind: the reader knows the route. Reader in the row: `{kind: model, model: 'claude-opus-5-5 (session)', image_opened: true}`.

**Verdicts.** show = every printed line is present, in order, with only isolated character slips; caveat = a line missing,
or a slip that changes the sense; fix = an invented line, a facing-leaf column, or the wrong page.

**reader_warning: false.** These are release gates. A `fix` here stops the release and is fixed in the lane. It does not
warn readers. The reader's machine-transcript label already does that.

**Evidence.** `/root/jobs/kor-release-845` (archived to R2 by the job host); the write-up
`scripts/eval/experiments/2026-11-25-kor-release-845.md`.
