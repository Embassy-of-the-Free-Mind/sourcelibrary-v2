---
id: repair-recheck
version: 1
stage: [translation]
measure: judged
reader: model
image_opened: true
verdict_scale: [show, caveat, fix]
issue: [627]
status: active
---
<!-- PRIOR ART: wrong-leaf-repair.md (the repair lane's own row: one Gemini judge on the text it left, the judge that
also gated the write, so it cannot measure the lane) and scripts/eval/error-zoo/LANE-B-BEFORE-AFTER.md (the paired
before/after plan for lane B, never run). This is that plan as a standing sample of the wrong-leaf repair lane. -->
## repair-recheck v1 — is a repaired page better than it was before the repair?

**What it is for.** `scripts/batch/wrong-leaf-repair.mjs` (v3#627 part 2) rewrites pages a check found carrying
another leaf's text or a bad reading. Its own row (`wrong-leaf-repair`) is read by the judge that chose the write, so it
cannot say whether the lane helps. This method re-reads a sample of the repaired pages with a reader that took no part
in the repair, before text against after text, and puts back any page the repair made worse.

**Sampling.** Per route cell (language / `ocr+en` or `en` / English reader `agy` or `opus`), pages written by the lane
in the last 7 days, uniform inside the cell, one page a book first: 20 pages a cell, then 5 a week once the cell is
settled. `frame.selection` is `picked`; no corpus rate can be read from these rows. The slots come out of the daily
paired-fifths round's risk stratum (`scripts/audit/paired-fifths-daily.sh`), not on top of it.

**Reader and input.** Opus via sealed `claude -p` (the route-judge prompt, `scripts/eval/route-judge-6740/judge.mjs`
judgePrompt, task `translation`), with the page image. Two calls a page in fresh sessions, in random order: the English
and transcription the page held before the repair (from `page_revisions`: the repair's own snapshot, or for a page whose
English had been withheld, the withhold's), and the English and transcription it holds after. Neither call is told
which text is new. Reader in the row: `{kind: model, model: 'claude-opus-5-5', image_opened: true, via: 'claude-p'}`.

**Serious.** The AFTER English is not accepted, or carries a `wrong_text` defect.

**Verdict.** `verdict_source: rule`, per page, on the after text: `show` accepted at fidelity ≥ 4 with no `misleads`,
`caveat` accepted otherwise, `fix` serious. `frame.pairs` holds, per page, before and after fidelity and acceptance, the
cell, the repair run, and `rel` (better / same / worse, the #199 rule: worse = lower fidelity, or accepted → not).

**What a row causes.** A `worse` page is put back in the same run: its transcription is restored from the repair's
`page_revisions` snapshot (`revertRun`), its English is withheld (`wrong_leaf_by_check`, the containment withhold), its
book is held `wrong-leaf-auto`, and the repair lane will not take it again (a person reads it). A cell with 20 or more
pages and worse ≥ better is stopped: the repair lane sends it no more pages. Rows never warn readers
(`reader_warning: false`) and never trigger containment through `recordPageVerdicts` (`contain: false`).

**Known blind spots.** One judge, one call per arm; the #199 noise (a single "worse" confirmed 15 of 55 times) means some
put-backs undo a repair that was fine. The put-back is the cautious side: the page stays withheld, not wrong. The
English is judged with each arm's own transcription as its source, so a transcription change shows only through the
English.

**Who writes its rows.** `scripts/audit/repair-recheck.mjs run --apply` only.

**Versions.** v1 (2026-11-20, v3#627): first version.
