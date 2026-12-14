---
stage: ocr
measure: stability
languages: [la, en, zh]
scripts: [Latn, Hani]
canons: []
n_books: null
n_pages: 25
verdict: "Re-judging a seeded 10% of the #1548 cell eight days later, the Opus page judge gave the same serious verdict on 23 of 25 pairs (0.92, kappa 0.83); across all 552 repeat pairs in the evaluation store it agrees 0.94 (kappa 0.88), so about 3 points on a cell's accept rate is judge noise alone."
status: informational
feeds: judge
router_evidence: "none — judge test-retest, no route compared"
defect_rates: "none — a repeat-agreement measure, no defect rates computed"
models: [claude-opus-5-5]
supersedes: []
superseded_by: null
issue: [2151, 1548]
---
<!-- PRIOR ART: scripts/lib/quality-sample.mjs repeatAgreement (v3#811 item 7) — book-level `fix` agreement for the paired-fifths repeat stratum only; the "retest" records in experiments/ (2026-09-16 syriac-retest) are an OCR engine re-run, not a judge repeat. -->
## 2026-12-10 · Test-retest of the Opus page judge, read from the evaluation store (#2151)

**Question.** If the same text on the same page is judged twice by the same instrument, how often do the two verdicts agree? This is the noise floor under every accept rate in the router evidence.

**Method.** `scripts/eval/store/repeat-agreement.mjs` pairs `eval_judgments` page rows that have the same page, task, text hash and judge instrument. One side is a first judgment and the other a repeat (`rep > 0`, or a paired-fifths `-repeat` run against its `-uniform` run). A pair whose two texts differ is skipped. The script reports observed agreement, Cohen's κ and Gwet's AC1 on `serious` and on `accept`, and quadratic-weighted κ on fidelity 1–5.

**New repeat (this job).** route-judge:haiku-cell-1548 (#1548; Latin and English print OCR, Hydrogen Low against Haiku, judged 2026-12-02). A seeded 10% of its 262 judged rows was taken: 27 rows (23 items, 3 wrong-page controls, 1 planted). The draw was sha256(`eval-store-2151-retest`|id), first ceil(10%). Each was re-judged on 2026-12-10 with the same `judgePrompt` (unchanged since the first run), one call each, Opus through `claude -p` (CLI 2.1.331; the judge model id was `claude-opus-5-5`, the only model that ran here; the judged texts were written in the 2026-12-02 run). The effort was the CLI default, which the CLI reported as `medium` that day. Files: `scripts/eval/route-judge-6740/results/haiku-cell-1548/retest-2151/`. The packet's own 18 `repeat` items, which were judged in the first run but never backfilled, went in at the same time.

**Result (2026-12-10).**

| repeats | pairs | serious: agree | κ | AC1 | serious rate (1st / 2nd) | fidelity exact | κw |
|---|---|---|---|---|---|---|---|
| haiku-cell-1548, 10% re-judge 8 days later | 25 | 0.92 | 0.83 | 0.85 | 0.36 / 0.36 | 0.92 | 0.98 |
| haiku-cell-1548, in-packet repeats (same run) | 18 | 1.00 | 1.00 | 1.00 | 0.22 / 0.22 | 0.89 | 0.91 |
| every repeat in the store (21 rounds) | 552 | 0.94 | 0.88 | 0.89 | | 0.88 | 0.94 |

Two of the 27 re-judged rows did not pair: they are wrong-page controls with no text hash. The two disagreements are both Haiku pages scored fidelity 3–4, and they flipped in opposite directions (accept→reject and reject→accept), so the rate did not move. Of the per-round figures, paired-fifths rounds of 20 pairs run from 0.80 to 1.00 agreement. With 20 pairs, one round's κ means little on its own.

**What it means.** On these cells, about 6 judged pages in 100 would get the other verdict if judged again. That makes ±3 points on a cell's accept rate a floor from the judge alone, before sampling error. A difference between two routes smaller than that is not a finding. The figure comes from Latin, English and Chinese print, plus the paired-fifths mix. Other cells (manuscripts, Tibetan, translation) have no repeats yet.

**Caveats.** The re-judge ran 8 days after the first run. If the CLI's default effort changed between 2026-12-02 and 2026-12-10, that change is inside this number (the level was not recorded on 2026-12-02; it is pinned and recorded from #2155 on). n=25 for the new repeat.

**Reproduce.** `node --env-file=.env.production.local scripts/eval/store/repeat-agreement.mjs [--test=haiku-cell-1548]`.
