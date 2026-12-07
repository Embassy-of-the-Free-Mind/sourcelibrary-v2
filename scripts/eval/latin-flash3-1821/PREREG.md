# Preregistration: latin-flash3/print, Hydrogen on agy against the stored text and Opus correction (v3#1821)

PRIOR ART: `scripts/eval/experiments/2026-12-01-route-latin-flash3-print-1409.md` (same cell, a FLAGGED draw of 30, judged
through agy-opus: 3flash 24/30, 3flash>opus 30/30, 3flash>agy-h4-low 29/30), `2026-12-02-haiku-cell-1548.md` (random draw,
claude-p judge: agy-h4-low@4-read 26/28), `2026-11-13-flash3-cell-tests-8632.md` (3flash>opus 29/30 on the first 30 print
pages), `2026-12-03-router-noise-variance-1782.md` (one page a book, ~175 books finds 10 points), and
`2026-12-03-router-anytime-tests-1783.md` (the fixed-look rule used below). None of them is reused as judged evidence
here: the 12-01 draw was flagged pages through another judge path, and #1548 judged only the Hydrogen read. Every page
here is new to all four arms (#1548's 28 latin-flash3 pages come up again under its seed; their earlier Hydrogen
verdicts are a re-read check only).

Written 2026-12-03, before any arm is read or judged. The draw (seed 1548, 200 books in seeded order) was run first; it
reads stored data only.

## Questions, in the order Derek asked them (inbox 23:14Z and 23:21Z)

1. **Is Hydrogen on agy better than the stored 3 Flash text on these pages, and by how much?** Since 23:21Z this is the
   stop check for #1827 (Hydrogen on agy for the whole cell, Opus only on flagged pages).
2. **What does Opus correction add on top of Hydrogen**, in accepted pages per 100 and in weeks of Opus time for 692K
   pages.
3. **Can the cell go to Hydrogen on agy instead of Opus by the router's own margin?** (#1821's original question.)

## Arms (same pages)

| arm | what | how |
|---|---|---|
| `3flash` | the stored text, do nothing | snapshot at draw (`stored/<id>.txt`, its sha in the manifest) |
| `3flash>opus` | Opus corrects the stored text against the image (the bar; the route #1753 pinned) | `correct.mjs --model=opus --fresh`, CANDIDATE_READS=off (one page a book here, so one page a call; production sends up to 10 of a book) |
| `agy-h4-low@4-read` | Hydrogen low reads the image fresh, 4 consecutive scans a call, no draft (the live re-read / first-read lanes' read) | `cli-ocr.mjs read --per-call=4 --model=gemini-4-hydrogen-low --fresh` on the page's block of 4 |
| `3flash>agy-h4-low` | Hydrogen low corrects the stored text, one page a call (no production lane) | `cli-ocr.mjs read --correct-prompt=<fc template>` as `judge.mjs correct --by=agy`, CANDIDATE_READS=off |

A correction answering UNCHANGED is the stored text. CONTAIN or no answer is no output and counts as not accepted.

## Frame and size

- Visible Latin print books in the latin-flash3 cell (draw.mjs `draw`: the #1548 frame), one interior text page per book,
  books in seeded order (seed 1548). Each page read inside its block of 4 consecutive scans.
- Books the live lane's image-set gate refuses (shifted / mixed / stopped) are dropped and the next book in seeded order
  is taken, as #1548 did.
- **Look 1 = the first 90 kept books. Look 2 = the first 175.** Nothing else is looked at for a decision.
- **Harm look at 30 judged pages** (for #1827 only, one direction): if the Hydrogen read is worse than the stored text at
  P(d < 0) ≥ 0.99, it is posted on #1827 at once. Nothing is concluded in Hydrogen's favour at 30.

## Judge

Opus through `claude -p` on this box's login (route-judge-6740 `judge.mjs judge --judge=claude-p`: `judgePrompt`,
`opusCall`, `parseVerdict`, the same prompt and call the lane-judge sampler uses), blind (arm names never in the
packet), one output a call, the page image attached. Identical outputs on a page (after whitespace folding) are judged
once and the verdict shared. Controls per arm: 2 wrong-page items, 2 planted omissions (20% of the lines dropped), 3
repeats (12 repeats in all, the noise floor). An arm whose wrong-page control is accepted does not count.

## Measures and decision rules

d = accept(arm) − accept(reference) on the same pages, paired Dirichlet(1 + counts) posterior, exact
(`router-table/stop_sim.py p_within`).

**Q1, Hydrogen against the stored text** (each Hydrogen arm, reference `3flash`):
- BETTER at a look if P(d > 0) ≥ 0.99. WORSE if P(d < 0) ≥ 0.90. Otherwise "no difference shown" at that look.
- Also reported: wrong-text pages, defects per 1,000 words (defect-rate.py), invented / wrong-leaf pages.

**Q3, Hydrogen against Opus correction** (each Hydrogen arm, reference `3flash>opus`), margin m = 0.08 (rules.json
`switch.within`), the fixed-look rule #1783 found best controlled (its arm c, at m = 0.08 and looks 90 / 175):
- WITHIN at a look if P(d ≥ −0.08) ≥ 0.99, and the arm also passes (a) the hard floor (invented / wrong-leaf classes O1, O2,
  I1, I2, I6, T14: blocked when P(rate > 0.02) ≥ 0.9 under Beta(0.5 + k, 0.5 + n − k)) and (b) wrong-text pages / n ≤ the
  best arm's + 0.04 (rules.json `wrong_text_max`, relative bar).
- WORSE at a look if P(d < −0.08) ≥ 0.90.
- Neither at look 2: "not yet known", with the books that would decide it (the n at which the observed rates would
  reach either bound).
- Beside it, not deciding: the router's nightly gate (P ≥ 0.9 at the same margin) and the plain k/n.

**Q2, what Opus adds:** accept(3flash>opus) − accept(best Hydrogen arm), in pages per 100 with its 95% interval
(paired), and the same for wrong-text pages. Cost both ways (below).

**Stopping.** After look 1: stop if `agy-h4-low@4-read` is WITHIN on Q3, or both Hydrogen arms are WORSE on Q3.
Otherwise continue to look 2, unless the judging would pass about 10% of this account's week (the brief's ceiling;
read on the Claude meter before each batch): then stop at look 1 and report "not yet known" with the books needed.
Q1 is reported at whichever look the run stops.

## The judge-independent checks (Opus is judging its own correction against Gemini's)

1. **CER against a typed reference.** Every latin-flash3 print page with a leaf-checked typed reference in
   `scripts/eval/benchmark/refs/` (kinds same-edition-transcription and ocr-same-text; not corrected-served-ocr, which
   was built from a served read; not canonical), one a book (`draw.mjs cer`). All four arms are read on them, not
   judged. Score: `lib/metrics.mjs scoreAgainstReference(ref, text, 'latin')`, windowed CER. Per arm: median and mean
   CER; paired difference Hydrogen − Opus with a by-book bootstrap 95% interval.
   - The CER check CONTRADICTS a judge WITHIN (or BETTER) call when the Hydrogen arm's mean CER is higher than the
     reference arm's by ≥ 1.0 point with the interval excluding 0. A contradicted call is reported as "not yet known",
     not as a pass.
2. **Harmless differences.** On judged pages where the Hydrogen arm and Opus correction differ in text: the count where
   the judge accepted both and tagged the Hydrogen output with no `misleads` or `wrong_text` defect (they differ only in
   ways the judge calls harmless), and the count where they disagree on accept. Also the character difference between
   the two arms' texts (normalised as above), which uses no judge at all.
3. **Re-read check:** #1548's verdicts on its own Hydrogen reads of the same 28 pages against this run's.

## Cost

- Claude meter (`model-limits.mjs claudeUsage`, integer % of the week) read before and after the Opus correction pass
  and the judging pass; agy pool meter (`agy quota`) before and after each Hydrogen arm.
- Reported per arm as points of an account-week per accepted page, and as account-weeks and calendar weeks to clear
  692,318 pages (the router table's `weeks_to_clear` basis, `pages × draw / free capacity`, with this run's measured
  draw beside the table's).

## Writes (the recipe's own)

Each judged page's best read is written back when the judge accepted it, its fidelity is above the stored text's, and
it has no `wrong_text` defect (ties broken by fidelity, then by the cheaper route). OCR through `cli-ocr.mjs apply --only`
(the normal writer's guards, page_revisions snapshot, run id `latin-flash3-1821-ocr`); then those pages are
re-translated on the live translation route (`cli-translate.mjs`, run id `latin-flash3-1821`). CER-panel pages are not
written. A stored text the judge calls invented (O1, O2) or wrong leaf (I1, I2, I6): contained per
`containment-on-finding.md` (hold, withhold the confirmed pages, label `contained`).

## Router evidence

Item verdicts go to `lane_judge_verdicts` as `origin: 'test'` rows through `backfill-test-verdicts.mjs`
(`route-judge:latin-flash3-1821`), cell `latin-flash3`, route ids as in rules.json, so the next table build reads them.
No change to `rules.json` or `current.json` here.
