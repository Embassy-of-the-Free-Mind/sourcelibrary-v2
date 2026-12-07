---
stage: ocr
measure: [judged]
languages: [la, en, de, fr, it, nl, es, ru, grc, he, ar, fa, zh, ja, ko, sa, bo]
scripts: [Latn, Cyrl, Grek, Hebr, Arab, Hani, Jpan, Kore, Deva, Tibt]
canons: []
n_books: 3524
n_pages: 34507
status: adopted
feeds: detector
landed: scripts/eval/error-zoo/loop-week.mjs
superseded_by: null
router_evidence: "none — fixes how the weekly digest compares audit reads, no route compared"
defect_rates: "none — replays stored paired-fifths verdicts; the uniform stratum is not the library rate"
verdict: "In two digests running (11-23, 11-30), every leading error class fell (11-30: T7 26.4 → 8.9, O6 34.9 → 18.6, T10 13.8 → 1.5 per 100) and every language fell. The cause is the ruler. paired-fifths-check v3 (from 2026-11-21, #656) counts a page only for a sure critical, and the digest pooled v3 weeks with v2 weeks. Errors recorded per page fell from 4.5 to 1.05 overnight, on the day the version changed. Replayed for 2026-11-30 with v3 compared only with v3: the uniform rate is 53% of 5,925 against 53% of 2,242. No class moves more than 9 per 100, and T1 falls rather than rises. Inside v3, the risk draw read 0.378 against uniform 0.532 before the 11-25 table refit (−0.154 [−0.199, −0.108], 303 vs 572 books). After it, 0.550 against 0.529 (+0.021 [−0.044, +0.088], 160 vs 264 books)."
decision: "Adopted: loop-week.mjs compares paired-fifths reads only within the newest method_version and names the older reads it leaves out. The language table compares each instrument only with itself. A line says when no paired-fifths check ran in the last two days. --now rebuilds a past week's digest. None of the 11-23 or 11-30 class or language moves is a pattern."
---

PRIOR ART: `scripts/audit/quality-sample-snapshot.mjs` (already keeps method versions apart for the daily snapshot; the
weekly digest did not); `2026-11-25-risk-stratum-table-refit-8632.md` (the refit whose effect this measures).

## 2026-12-02 · Every class fell two weeks running: it was the method version (v2#8632 weekly reflection)

Script: `scripts/eval/error-zoo/loop-week.mjs`, changed in this PR. Inputs: one read of `book_checks` (method
`paired-fifths-check`, 3,524 checks from 2026-10-20 on, 34,507 page reads) and the weekly audit's run directories under
`/mnt/HC_Volume_105839809/jobs/convergent-audit-6420`. No model calls, no writes.

**The pattern.** These are pages per 100 on the paired-fifths uniform stratum, as the digests printed them:

| digest | T7 | O6 | T10 | T8 | all classes |
|---|---|---|---|---|---|
| 2026-11-23 vs the 4 weeks before | 26.0 vs 33.0 | 34.5 vs 41.0 | 13.6 vs 17.6 | 17.4 vs 22.0 | all six top movers fell |
| 2026-11-30 vs the 4 weeks before | 8.9 vs 26.4 | 18.6 vs 34.9 | 1.5 vs 13.8 | 6.9 vs 17.7 | five of six fell, T1 +7.4 |

Every language fell on 11-30 as well, including English (29% → 15%) and French (45% → 19%).

**The cause: a step on one day.** Uniform-stratum checks by day:

| days | method version | pages | page has a finding | errors recorded per page |
|---|---|---|---|---|
| 11-15 to 11-20 | 2 | 11,392 | 0.73–0.76 | 3.7–4.6 |
| 11-21 to 11-27 | 3 | 8,167 | 0.48–0.62 | 1.0–2.5 |

Commit c294c9e81 (2026-11-20 20:14) made the check v3: critical, major or minor, plus `sure`, and a page counts as
serious only for a sure critical. The method doc says a v3 series does not pool with v2. `quality-sample-snapshot.mjs`
keeps the versions apart, but `loop-week.mjs` read `book_checks` without `method_version`. Both windows of the 11-30
digest, and the "this week" of the 11-23 one, mix the two scales.

**The change.**
- Each paired-fifths row carries its `method_version`.
- Only the newest version's rows enter the strata. Older rows are counted in the totals and named in one line.
- The language table compares single-page random reads and paired-fifths uniform reads each only with themselves. The
  11-18 and 11-25 reflections noted that it pooled the two.
- A line appears when no paired-fifths check ran in the last two days. The QA rounds are paused (v3#1549), and the
  last check was on 11-27.
- `--now` rebuilds a past week's digest.

**Replay of the 2026-11-30 digest** (`--now 2026-11-30T06:00Z`, the same run directories and queue). Mongo was read on
12-02, so the "before" total differs from the posted one by 160 reads.

| | posted digest | one version (v3 only) |
|---|---|---|
| paired-fifths uniform, this week vs before | 53% of 5,925 vs 72% of 13,654 | 53% of 5,925 vs 53% of 2,242 |
| paired-fifths risk, this week vs before | 41% of 3,122 vs 63% of 8,374 | 41% of 3,122 vs 49% of 1,414 |
| largest class move | T7 −17.5 | T1 −8.8 (31.4 → 22.6) |
| other moves | O6 −16.2, T10 −12.3, T8 −10.8, T1 +7.4 | O6 +4.6, T7 +4.6, O1 +3.2, T8 +2.0 |
| English | 15% vs 29% | 15% of 350 vs 15% of 188 |
| Latin | 35% vs 60% | 35% of 1,338 vs 38% of 676 |
| Chinese | 84% vs 90% | 84% of 1,408 vs 88% of 760 |

Older-version reads left out: 21,618 (v2 and v1). The v3 "before" is one partial week (11-21 to 11-23), so the
replayed moves are themselves one comparison. They count as a pattern only if the next digest repeats them.

**The risk draw, within v3.** This is the fair check that the 11-25 refit asked for. The rate is pages with a finding.
The interval is a 2,000-draw book bootstrap of the difference.

| v3 checks | risk | uniform | risk − uniform [95%] |
|---|---|---|---|
| 11-21 to 11-25, old table | 0.378 (303 books) | 0.532 (572 books) | −0.154 [−0.199, −0.108] |
| 11-26 to 11-27, refit table | 0.550 (160 books) | 0.529 (264 books) | +0.021 [−0.044, +0.088] |

The refit took the risk draw from well below uniform to level with it. Level is what the 11-25 record expected: the
uniform draw gives every cell a floor and so over-weights the worst cells, while the risk draw still weights read books.
The weekly digest's risk column (41% this week) mixes two days of the refit with five days of the old table. So it
cannot show this until a week drawn wholly on the refit has been read, which waits for the QA rounds to resume.

**Caveats.**
- "Page has a finding" is what `loop-week.mjs` counts. Under v3 that is a sure critical. It is not comparable to any
  rate quoted before 2026-11-21.
- Post-refit risk-vs-uniform rests on two days (160 risk books).
- At a future version bump, the first digest after it compares only the new version's days. That window is short on
  purpose.
