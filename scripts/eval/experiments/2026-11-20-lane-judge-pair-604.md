---
stage: ocr
measure: [judged, agreement]
languages: [la, it]
scripts: [Latn]
canons: []
n_books: 54
n_pages: 54
verdict: "The pair call is a more lenient page judge than the nightly single-page call. On the same 54 stored transcriptions the single call made today accepted 31, the pair call 40 with the page first and 40 with it second: 9 accepts gained and 0 lost in each position (sign test p = 0.004). The single call repeated itself on 50 of 54 pages (4 flips). All 12 wrong-page controls were rejected."
status: rejected
decision: "Keep the nightly lane judge on single pages (no cron change). Pair accepts must not be pooled with the single-page router evidence. Rule and pages were committed before the first call (122ed642b); outcome by that rule: SHIFTED. v3#604."
feeds: judge
supersedes: [2026-11-20-lane-judge-pair-probe-604.md]
superseded_by: null
issue: [604]
router_evidence: "none — no route is compared; three judge call shapes read the same stored text"
defect_rates: "none — the pages are half chosen from rejected verdicts, so a rate per 1,000 words would describe the selection, not a route"
---
PRIOR ART: `2026-11-20-lane-judge-pair-probe-604.md` (the 15-call probe: one pair order, no fresh single call, no noise
floor, no controls; this run replaces it as evidence), `2026-11-09-callshape-prereg-8478.md` / `-results-8478.md` (the
pair shape validated against planted errors) and `2026-10-28-lane-judge-sampler-first-run-7611.md` (the nightly
single-page judge).

## 2026-11-20 · Is the pair call the same page judge as the nightly single-page call? (#604)

Runner: `scripts/eval/lane-judge-pair-test-604/run.mjs` (`select`, `judge`, `report`), scored by
`scripts/eval/route-judge-6740/paired-arm.mjs`. Files: `scripts/eval/route-judge-6740/results/lane-judge-pair-604/`
(`recipe.json` holds the design and the rule, `paired-score.json` and `decision.json` the result, `raw.jsonl` every
answer).

### Question
The nightly lane judge reads one page a call, a shape doctrine retired (`RETIRED_PATTERNS` single-page-qa). The
proposal was to judge the written page with its facing neighbour by the paired-fifths pair call. The router table uses
one accept or reject a page. Would the pair call's accept be the same evidence?

### Design
- **Arms.** Three call shapes on the same stored transcription of the same page:
  - `single`: the nightly call made again today (route-judge `judgePrompt`, one page, one scan). The baseline.
  - `pair-first`: the pair call (`batchPrompt`) on the page and the next page.
  - `pair-second`: the pair call on the previous page and the page.
- **Pages.** 54, one a book, each still holding the text the nightly judge read (hash checked).
  - 27 the nightly judge had accepted, all from the random stratum.
  - 27 it had rejected: 15 from the random stratum (all it holds with a usable neighbour on both sides) and 12 from
    the check-flagged stratum.
  - Cells: latin-blank 29, latin-gpu-7263 10, latin-lite 8, italian-lite 7.
- **Noise floor.** The stored nightly verdict is the single arm's repeat: same prompt, same text, an earlier night.
- **Controls.** 12 wrong-page controls (6 single, 3 in each pair position): another book's transcription shown with
  this page's scan.
- **Calls.** 174 Opus calls through `claude -p` on the subscription, arms interleaved. Every call returned a verdict.
  No write to Mongo.
- **Sealed panels.** Ranked first in the draw; none of the 1,030 lane-judge verdict pages is a sealed page, so none
  was used.

### Result

| arm | accept | by-book 95% | pages with wrong text | mean fidelity | control |
|---|---|---|---|---|---|
| single (today) | 31/54 | 0.44–0.70 | 14/54 | 3.96 | 6/6 rejected |
| pair-first | 40/54 | 0.61–0.85 | 7/54 | 4.06 | 3/3 rejected |
| pair-second | 40/54 | 0.61–0.85 | 10/54 | 4.04 | 3/3 rejected |

- **Single against itself.** The stored verdict and today's call disagree on 4 of 54 pages (7%). All 4 are
  check-flagged pages the nightly judge rejected and today's call accepted. On the 42 random-stratum pages: 0 flips.
- **Pair against today's single call.** 9 accepts gained and 0 lost with the page first; 9 gained and 0 lost with it
  second. Sign test p = 0.004 in each position. Discordance 17% in each, against the 7% floor.
- **Random stratum alone (42 pages, the router's evidence).** 4 gained and 0 lost with the page first; 5 gained and
  0 lost with it second.
- **By the stored verdict.** Every arm accepted all 27 stored accepts. Of the 27 stored rejects, today's single call
  accepted 4 and each pair position 13.
- **Reweighted to the random frame's mix** (129 accepted, 37 rejected): single 0.81, pair 0.88 in each position.
- **The two pair positions** disagree with each other on 6 of 54 pages.
- **Page-break defects** on the judged page: 2 pages in each position. The single call cannot see these.
- **Cost.** A single call took 17 s on average and a pair call 29 to 30 s. Listed price $0.074 against $0.154 a
  call, so a pair call costs about the same for each page it reads.

**Outcome by the rule stated before the first call: SHIFTED, the pair call is more lenient.**

### What the 12 changed pages show
On the 12 pages where a pair position accepted and today's single call rejected, the pair call usually named the
same misreadings (for example `domi` for `doli`, `reficit` for `deficit`, `pietate` for `parte`). It graded them
"misleads" where the single call graded several "wrong text", and it accepted the page. The difference is the bar
for accepting a page, not what the judge saw.

### What this does not show
- Which judge is right. No page has a typed reference; this compares two bars, not either with the truth.
- Anything beyond early Latin and Italian print: the lanes the nightly judge samples.
- The corpus accept rate. Half the pages were chosen from rejected verdicts.

### Decision
- The nightly lane judge stays on single pages. No cron change.
- Pair accepts are not pooled with single-page router evidence. If the lane judge ever moves to the pair shape, its
  evidence starts as a new stream and the single-page evidence is not carried over.
- The break check is the one thing the pair shape adds for this stream: 2 of 54 pages. The paired-fifths book checks
  already read breaks on every book they sample.

### Replicated?
The 15-call probe earlier the same day pointed the same way (4 of 8 rejected pages accepted by the pair call, none
the other way). Same judge family; no second family was run.
