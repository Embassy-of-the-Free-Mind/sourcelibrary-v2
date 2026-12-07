---
stage: ocr
measure: [accuracy, judged]
languages: [lat, deu, fra, ita, spa, eng, zho, grc, heb]
scripts: [Latn, Hani, Grek, Hebr]
canons: []
n_books: 58
n_pages: 387
verdict: "Gemini 4 Hydrogen low is not worse than the withdrawn gemini-3.8-flash-low in any cell measured, and better in most. OCR against typed references (57 pages): usable 43 vs 40, mean CER lower by 7.7 pts [2.0, 14.7]; Greek print and Chinese manuscript level. Blind pairwise judge on production pairs: transcription Hydrogen better 35, flash-low 7, tie 2 (98 more pairs tied by diff); English 60 / 11 / 12. Cost (24 h production read, all four boxes, four account series across the 12-01 23:51Z login swap): 0.069% of an account-week per 1M tokens (6 h: 0.074%); per 1,000 usable pages OCR $0.43–0.47, translation $0.27–0.30, pictures $1.45–1.61, within about 10% of the 6 h read; the lanes burned 6.3% of an account-week an hour, and after the swap dereklomas@ on .agy-derek was not drawn on (0.03%/h)."
status: informational
decision: "No route change: no cell meets the pre-stated rule (Hydrogen worse with a one-sided 95% bound excluding zero), so nothing goes to #1472. The standing daily paired-fifths audit, split by engine (#1521), carries the comparison from here."
feeds: "route"
router_evidence: "none — no route was compared for a change: Hydrogen low already runs every cell (#1472) and this checks it against the withdrawn flash-low; the standing evidence is the engine-split paired-fifths audit (#1521)"
defect_rates: "none — the pairwise judge named defect classes in the losing version (results/pairwise-score.json) but did not count misleads or wrong_text per 1,000 words; OCR quality is reference CER"
supersedes: []
superseded_by: null
issue: [1514]
---

PRIOR ART: scripts/eval/experiments/2026-11-14-hydrogen-paired-run-218.md — Hydrogen against the Opus correction lane, not against flash-low, and before any lane ran Hydrogen; scripts/eval/methods/paired-fifths-check.md and spare-paired-fifths.mjs (#1381 pairs stratum) supply the method reused here.

## 2026-12-02 · Hydrogen low vs flash-low: quality and production cost (#1514)

The lanes moved from `gemini-3.8-flash-low` (withdrawn) to `gemini-4-hydrogen-low` on 2026-12-01 (#1472). This
answers two questions. Is Hydrogen worse anywhere? What does one page cost, as a share of an agy account-week?
Spec: #1514 spec v2 (comment 2026-12-01 14:31Z). Code: `scripts/eval/hydrogen-pf-1514/`. Numbers: `results/`.

### Part A — quality

**1. OCR against typed references, paired, no judge** (`ref-cer.mjs`, `results/ref-cer.json`). None of the 60
accepted test-set-264 reference pages still serves flash-low text, so live text gives no pairs. The flash-low
half is capacity-1380's November read of 60 reference pages (`capacity-1380/results/ocr-scores.jsonl`, same
`cerOf`, same references). The Hydrogen half is a read of the same pages on today's route. All 57 reads reused
gemini4-1476's kept reads from 2026-12-01 (same model and route config), so no new calls were made. The image-set
gate (v3 #466) refused 3 pages because their stored images are shifted. A page is usable at CER ≤ 0.15 for print
and ≤ 0.25 for manuscript.

| cell | pages | usable flash-low / Hydrogen | median CER flash-low / Hydrogen | mean CER(flash) − CER(Hydrogen), 95% bootstrap CI |
|---|---|---|---|---|
| Chinese/manuscript | 15 | 6 / 5 | 0.338 / 0.325 | +8.7 pts [−1.1, 21.6] |
| Greek/print | 6 | 5 / 5 | 0.040 / 0.043 | +0.0 pts [−0.3, 0.5] |
| Latin/print | 28 | 22 / 25 | 0.092 / 0.080 | +7.5 pts [0.6, 17.7] |
| French, German, English, Hebrew, Italian print | 8 | 7 / 8 | — | Hydrogen ≤ flash on 7 of 8 |
| **all** | 57 | 40 / 43 | 0.099 / 0.082 | +7.7 pts [2.0, 14.7] |

In Chinese manuscript, the mean advantage comes from 2 pages that flash-low failed outright (CER 1). On the 13
pages both engines read, the two are level (mean paired difference about +0.2 pts). Both engines are poor on this
cell.

**2. Blind pairwise judge on production pairs** (`draw.mjs`, `pairwise.mjs`, `results/pairwise-score.json`).

- **Draw:** 58 books whose served text is flash-low's, drawn from the paired-fifths frame. Hydrogen re-read the
  pages, and the served version was kept as is.
- **Diff first:** a pair whose two texts differ by normalised CER < 0.02 counts as a tie and gets no judge call.
- **Judge:** each other pair gets one blind A/B call to Opus 5.5 at effort low, with the image(s) and both
  versions in shuffled order. The verdict is A, B or tie, plus the defect classes in the losing version.
- **Risk cells:** judging was weighted to the risk cells (Chinese, manuscript, Latin), with a per-cell
  non-inferiority stop at 5 points. Greek is not in the production draw.

| task | units | tied by diff | judged / differing | Hydrogen better / flash better / tie | d = P(flash better) − P(Hydrogen better), one-sided 95% upper |
|---|---|---|---|---|---|
| Transcription | 156 | 98 (63%) | 44 / 58 | 35 / 7 / 2 | −23.7 pts (−15.4) |
| English | 174 | 0 | 83 / 174 | 60 / 11 / 12 | −59.0 pts (−45.0) |

By cell:

- **Transcription:** Latin ms 6/0/0, English 5/0/0, French 7/2/1, German 7/3/0, Latin print 8/2/0.
  Italian (2 judged) and Spanish (1) are open.
- **English:** Chinese print 16/3/0, Latin ms 8/2/3, German 10/0/2, Latin print 12/2/0, French 7/2/5,
  Italian 7/2/2.

Every judged cell is "not worse" except the two open ones.

Defects found in one version and not the other, per 1,000 words, served vs Hydrogen:

- **Transcription:** O6 major 1.47 vs 0.56, O6 minor 1.75 vs 0.97, E2 minor 1.42 vs 0.36.
- **English:** O6 major 0.58 vs 0.07, T8 major 0.26 vs 0.05.

The full tables are in the score file.

**3. Judge checks.**

- **Wrong-page controls:** 12/12 caught.
- **Swapped-order replays:** 12/14 gave the same winner.
- **Position bias:** A won 56.6% of first calls (Wilson 95% 47–65%).
- **Effort:** Opus 5.5 cannot run with thinking off (`thinking: disabled` returns 400; `MAX_THINKING_TOKENS=0`
  still thinks). Effort low against medium gave the same winner on 78/89 (88%; 79–93%), inside the judge's swap
  noise. Per call, medium vs low: 1,147 vs 763 output tokens, 494 vs 213 thinking tokens, 51 vs 18 s.

**4. Absolute stratum** (the thinking-on verdicts from before the redesign, `results/absolute-score.json`).

- **OCR**, German and Latin print, 62 pages: usable 60 (flash-low) vs 59 (Hydrogen), discordant 3/2, p = 1.0.
- **English**, Latin print, 20 pages: usable 19 vs 20.
- No invented pages in either arm.

**Not measured.** Hydrogen with thinking off: agy 1.5.21 offers effort low…max only, and low is the floor. There is
no Greek translation and no Chinese print OCR. The live verdicts were not written to `lane_judge_verdicts`:
`production-pairs.mjs cellDecided` reads those rows, and the live pages had been rewritten by then (0
`book_checks` rows).

### Part C — standing comparison

The pooled spare-lane paired-fifths report now splits each cell by the engine that wrote its pages (#1521). That
daily audit is the main comparison from here: over weeks it can find a regression that a one-off sample cannot.

### Part B — production cost

**Window: 2026-12-01 14:05Z to 12-02 14:05Z (24 h), all four boxes, four account series.** Usage logs collected
to the window end on every box (main to 16:49Z, once its disk cleared its job floor). The 6 h read (12-01 14:05Z to
20:00Z, three pools) stood in Part B until this one; both are shown below. Code: `usage-bins.mjs collect | fit |
lanes | scores`.

**The login swap.** The default login changed from dereklomas@ to dereklomasme@ at 12-01 23:51Z, and dereklomas@
moved to `.agy-derek`. The fit keys each series by account (its weekly reset time), never by home, so no series is
fitted across the swap. Before the swap: .agy-james, .agy-milo and default (dereklomas@), 28 settled reads each
from 14:15Z to 23:41Z. After the swap: .agy-james, .agy-milo and default (dereklomasme@), 42 reads each from 00:01Z,
and .agy-derek (dereklomas@), 40 reads from 00:41Z. dereklomas@ is one series across both homes.

**Method.** Each series' burn is the slope of its Gemini weekly-remaining over its settled `/quota` reads, with a
bootstrap CI. Over 24 h: .agy-james 1.78 %/h [1.72, 1.84], .agy-milo 1.72 [1.66, 1.78], dereklomas@ (default
then .agy-derek) 0.78 [0.68, 0.89], dereklomasme@ (default, 14 h) 3.41 [3.25, 3.57]. Split at the swap (slopes from
the same reads): before, james 2.52, milo 2.55, dereklomas@ 2.15 (7.2 %/h in all); after, james 1.40, milo 1.32,
dereklomasme@ 3.38, and dereklomas@ on `.agy-derek` **0.03** (6.1 %/h in all). After the move nothing drew on
dereklomas@: it sat at 70.6% weekly-remaining from 00:41Z to 13:58Z. Weighted by the hours each series covers,
the lanes burned 6.3% of an account-week an hour. Usage logs: 126,101 Hydrogen calls, 2,171M tokens, so one pooled
rate of **0.069% of an account-week per 1M tokens** (6 h: 0.074%). A task's cost is its tokens times that rate.

The four-rate fit (input, cache, visible, thinking) is identified this time, per account, on 36 clean hourly bins
(13 skipped for more than 15% unaccounted calls), r² 0.95: thinking 1.43 %/1M tokens [0.51, 1.65], cache 0.055
[0, 0.077], input 0 [0, 0.072], visible 0.028 [0, 0.48]. Thinking tokens carry most of the burn. The prices below
use the flat rate, as in the 6 h read. The four-rate column shows how far the mix could move them: translation is
the most uncertain figure.

| task | calls (6 h) | calls/h (6 h) | % week per call (6 h) | % week per page, flat (6 h) | per page, four-rate | pages per account-week (6 h) | % week per hour (6 h) |
|---|---|---|---|---|---|---|---|
| OCR, all lanes | 53,687 (16,210) | 2,237 (2,740) | 1.51e-3 (1.59e-3) | 6.94e-4 (8.30e-4) | 8.05e-4 | 144,000 (120,000) | 3.39 (4.37) |
| OCR first read | 36,073 (10,840) | — | 1.47e-3 (1.58e-3) | 7.35e-4 (7.72e-4) | 8.11e-4 | 136,000 (130,000) | — |
| OCR correction | 9,066 (3,016) | — | — (1.53e-3) | 1.55e-3 (1.30e-3) | — | 65,000 (77,000) | — |
| translation | 41,732 (10,420) | 1,739 (1,761) | 5.65e-4 (6.32e-4) | 5.15e-4 (5.72e-4) | 9.42e-4 | 194,000 (175,000) | 0.98 (1.11) |
| pictures | 6,192 (2,663) | 258 (450) | 2.08e-3 (2.22e-3) | 2.08e-3 (2.22e-3) | 1.58e-3 | 48,000 (45,000) | 0.54 (1.00) |
| other (#1403 Lovecraft read 17,162; orchestrator 3,855; split-book 1,737) | 22,934 (3,981) | 956 (673) | 1.34e-3 (1.51e-3) | — | — | — | 1.28 (1.01) |
| enrichment | 562 (12) | 23 (2) | 3.32e-3 (2.08e-3) | — | — | — | 0.08 (0.00) |
| eval (excluded from tasks) | 994 (490) | 41 (83) | 6.53e-4 (7.71e-4) | — | — | — | 0.03 (0.06) |

Pages written in 24 h (Mongo, by engine): OCR 117,047, translation 45,790, pictures 6,189. Enrichment wrote 23,694
rows from 562 agy calls, so most of its writes do not go through Hydrogen and a per-page figure would be wrong.
The per-lane table in #1514 (24 h comment) prices each lane with the four-rate fit and reconciles calls and pages
across the usage log, `agy-calls.jsonl`, job dirs, lane logs and Mongo. 31,669 Hydrogen page writes (19%) carry no
run id that maps to a lane; they count in the task rows above, which come from Mongo by engine.

**Per usable page** (the Pareto points, `results/scores.json`, $46.15 a pool-week): OCR first read **$0.43–0.47
per 1,000 usable pages** (6 h: $0.44–0.51; 43/57 usable against typed references, Part A); translation
$0.27–0.30 (6 h: $0.29–0.34; 59/70, bench quality, not production pages); pictures $1.45–1.61 (6 h: $1.52–1.76;
50/80, bench quality). The #1380 flash-low figures were $0.36–0.69 (OCR), $0.29–0.56 (translation) and $0.35–0.67
(pictures). The 24 h read confirms the 6 h one to within about 10%: Hydrogen costs about the same per usable page as
flash-low for OCR and translation. Pictures cost about three times as much, at a lower bench usable share. Under
the four-rate fit, translation would cost up to about 1.8 times the flat figure ($0.49–0.55) and OCR first read
1.1 times ($0.47–0.52). Both would still sit inside the flash-low ranges. (`scores` now re-prices the first-read
lane at the flat rate. The 24 h lanes table carried the four-rate price, and the first draft of these points
mixed four-rate OCR with flat translation and pictures.)

**Capacity.** Over the 24 h the lanes burned 6.3% of an account-week an hour, 54% of it on OCR. At 13:58Z the four
series had 224 points of weekly quota left (dereklomas@ 70.6, james 51.2, milo 52.0, dereklomasme@ 50.3). The
resets fall on 12-08, between 08:51Z and 23:50Z. At the post-swap rate of 6.1%/h, the three series that are being
drawn last about 25 h, to about 12-03 15:00Z. Drawing dereklomas@ as well stretches all four to about 37 h. Either
way the lanes run dry about four days before the resets unless they slow.
