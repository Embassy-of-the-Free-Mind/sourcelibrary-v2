---
stage: metadata
measure: [judged, agreement]
languages: [la, de, fr, it, es, nl]
scripts: [Latn]
canons: []
n_books: 3000
n_pages: null
verdict: "Pace of first English translations, 1980–2025, re-estimated with 2,000 more Latin works (simple random sample of the 1480–1620 window) and 1,000 more vernacular works. Renaissance Latin: 14.9 a year [7.4–24.2] from the new sample (#787: 22.6 [9.6–39.5]); the fixed-weight composite of both is 16.9 [10.1–24.6], so 6,240 years [4,291–10,461] for the untranslated rest. Interval width 29.9 → 16.7 (new) / 14.5 (composite). Vernaculars: 31.9 a year [16.7–49.8], width 33.1 → 33.1. Renaissance-composed Latin translated share, n=3,000: clusters 3.6% [2.8–4.5], works 2.3% [1.6–3.0] (§5: 6.7% / 4.0%). 2026-11-25."
status: informational
feeds: figure
decision: "No write. §5.9 can cite 16.9 a year [10.1–24.6] and about 6,000 years for Renaissance Latin. The §5 share (6.7% of clusters) does not survive the Opus verdict chain: the new sample reads 3.6%, and the drop comes from the verdicts, not the draw (see below). The vernacular interval did not narrow; more vernacular sample at this rate would not narrow it either."
superseded_by: null
issue: [832, 782]
---
## 2026-11-25 · Pace supplement: 2,000 more Latin and 1,000 more vernacular works (#832)
<!-- PRIOR ART: scripts/eval/experiments/2026-11-24-pace-enumeration-capture-recapture-787.md and scripts/analysis/pace-capture-recapture.mjs (#787: the difference estimator and the enumeration E, reused unchanged; the estimator logic is repeated in pace-supplement-estimate.mjs because the June Latin 1,000 enter here as a census term); gap-validation-cli-adjudicate.mjs (#807 version: the agy / Sonnet / Opus --verify reads); gap-validation-cluster-audit.mjs (the Sonnet same-work audit, given --packets modes here); gap-validation-counts.mjs (§5 share definitions); the #783 vernacular frames. -->

Part of #782.

**Question.** #787 put the Latin pace on 18 sample works and the vernacular pace on 14, so the intervals were wide (Latin 9.6–39.5 a year). How far does a larger sample narrow them? This is a measurement only. Nothing was written to Mongo, Supabase, `translation_catalogs` or any store a cron reads. The cost was $0 marginal: subscription CLIs (agy, Claude) and keyless public pages.

**Sample.** `pace-supplement-sample.mjs`, seed 832.
- Latin: 2,000 USTC edition clusters drawn at random from the 1480–1620 window, excluding the June 1,000 (pool 164,481 of 165,481). The June T/G split could not be rebuilt (`translation_sources` is null throughout), so the new draw is one stratum. Each new work stands for 164,481 / 2,000 clusters, and the June 1,000 count once each.
- Vernaculars: 1,000 non-periodical works from the #783 frames, proportional to frame size: German 346, French 242, Italian 156, Spanish 135, Dutch 121.

**Reads.** The verdict taxonomy and origin tags (N/V/E/X) are the same as in #783.
1. agy (gemini-3.8-flash, grounded) read every work. None failed.
2. Sonnet gave a blind second read to every agy positive, and to a seeded 10% of agy negatives as a sensitivity probe.
3. Opus `--verify` opened the sources for every work either reader flagged, and recorded the first English year, extent, translator and composition era. Where Opus read a work, its verdict is final. A work that neither reader flagged is a negative.
4. A Sonnet cluster audit (same-work groups, member works) gave each Latin unit its 1/k weight. It covered 2,000 of 2,000 keys.

| set | n | agy flagged | Sonnet also flags (of agy flagged) | probe: Sonnet flags among agy negatives | Opus rows | confirmed N translated | Opus origin X |
|---|---|---|---|---|---|---|---|
| Latin | 2000 | 255 (12.8%) | 216 | 2 / 189 | 257 | 124 (1 missed by agy, found by the probe) | 74 |
| German | 346 | 16 (4.6%) | 10 | 0 / 37 | 16 | 6 | 3 |
| French | 242 | 14 (5.8%) | 11 | 0 / 22 | 14 | 3 | 2 |
| Italian | 156 | 7 (4.5%) | 6 | 0 / 14 | 7 | 4 | 1 |
| Spanish | 135 | 4 (3.0%) | 4 | 0 / 13 | 4 | 2 | 1 |
| Dutch | 121 | 11 (9.1%) | 8 | 0 / 11 | 11 | 2 | 1 |

No work is unresolved. The probe found one confirmed Latin translation that agy missed. The estimator scales a probe-only recent by (agy negatives / probed negatives), but no recent came from the probe alone.

**Recents (first English translation 1980–2025, origin N, same work; for Latin, Opus era renaissance_early_modern).** Latin 14, of which 5 are already in E (judged by hand against `pace-enumeration-787.jsonl`, `eval-data/pace-supplement-832/in-e.json`). German 3, Italian 1, French, Spanish and Dutch 0. None of the vernacular recents is in E.

**Pace** (`pace-supplement-estimate.mjs`: #787's difference estimator, E unchanged, B = 5,000 bootstrap, 46 years).

| stratum | estimate | E works | per year [95%] | CI width | years to finish [95%] | +3%/yr | +5%/yr |
|---|---|---|---|---|---|---|---|
| Latin | #787 | 82 | 22.6 [9.6–39.5] | 29.9 | 4,668 [2,673–10,971] | 167 | 112 |
| Latin | #832 | 82 | 14.9 [7.4–24.2] | 16.7 | 7,074 [4,370–14,211] | 181 | 120 |
| Latin | composite | 82 | 16.9 [10.1–24.6] | 14.5 | 6,240 [4,291–10,461] | 177 | 118 |
| vernacular | #787 | 76 | 26.5 [11.2–44.3] | 33.1 | 20,414 [12,196–48,378] | 217 | 142 |
| vernacular | #832 | 76 | 31.9 [16.7–49.8] | 33.1 | 16,923 [10,859–32,414] | 211 | 138 |
| Chinese | #787 = #832 | 12 | 3.8 [2.3–5.6] | 3.4 | 2,592 [1,768–4,377] | 148 | 100 |

- **Latin, #832** uses the June 1,000 as a census (their #787 units, weight 1) plus the new sample, expanded by its weight.
- **Composite** = (700/2700)·#787 + (2000/2700)·#832, with fixed weights and the same bootstrap draws.
- **Vernacular:** one non-issue substratum per language. Its n is the #783 well-posed n plus the new well-posed n, and its units are #787's units plus the new recents.
- **The vernacular width is unchanged.** Unrounded, it is 33.13 → 33.08. Only 4 new recents came in across 993 well-posed works, so the interval is still set by a handful of heavily weighted units. A sample several times larger would be needed to narrow it.

**Renaissance-composed Latin, translated share, n = 3,000** (the June 846 well-posed as a census, plus the new 1,918 well-posed at window weight; §5 definitions).

| | clusters [95%] | works [95%] | untranslated Renaissance works |
|---|---|---|---|
| any origin except X, n=3,000 | 3.6% [2.8–4.5] | 2.3% [1.6–3.0] | 111,922 |
| origin N only, n=3,000 | 3.0% [2.2–3.8] | 1.8% [1.2–2.4] | 112,511 |
| §5 (June 1,000, T/G weighted) | 6.7% | 4.0% | |

**Why the share fell.** The June rows reweighted by their T/G design reproduce §5 exactly: clusters 0.0672, works 0.0395. So the difference is not an error in the estimator. It is also not mainly the draw. The gap stratum holds 158,737 of the 165,481 window clusters, so it makes up nearly all of the new draw. In that stratum alone, the June Gemini+Sonnet consensus counts 32 of 553 Renaissance works as translated, which is 5.8%. The new Opus chain reads 3.6%. The gap is in the verdicts: Opus opens the source, rejects 74 Latin positives as origin X, and dates the composition era itself (the #785 defect noted in #782). The test that would settle it is re-judging the June G rows with the Opus chain. That was not run here.

**Not done here.**
- The June 1,000 were not re-judged. They keep their #787 units and in_E.
- The Chinese stratum was not re-sampled.
- No enumeration rows were added.

**Files.**
- `scripts/analysis/eval-data/pace-supplement-832/sample-and-verdicts.tar.gz`: `frames/` (sample frames and blind frames) and `reads/` (merged agy, Sonnet and Opus reads, and the Latin cluster audit). To reproduce, `tar xzf` it into a directory and run `node scripts/analysis/pace-supplement-estimate.mjs --dir <dir> --in-e scripts/analysis/eval-data/pace-supplement-832/in-e.json`. The output matches the table above.
- `in-e.json`: the hand judgments of in_E.
- `recapture-832.json`: the estimator input after this run.
- `results-832.json`: every figure above, unrounded.
- Scripts: `pace-supplement-sample.mjs`, `pace-supplement-select.mjs` (picks the Sonnet and Opus sets), `pace-supplement-loop.sh` (the detached read loop) and `pace-supplement-estimate.mjs`. `gap-validation-cluster-audit.mjs` gained `--frame/--out/--keys` and `--packets-out/--packets`, so that the audit can be judged on another box from dumped packets.
