---
stage: ocr
measure: [judged]
languages: [la]
scripts: [Latn]
canons: []
n_books: 200
n_pages: 200
verdict: "On 200 Latin print pages the blanket re-read lane had already re-read (one page per book, 40 per century), a blind Opus judge with the image open accepted the stored Flash-Lite text on 62/200 (31%) and the agy-flash-low@4-read text on 145/200 (72.5%). Paired on the same page: 85 gained, 2 lost (McNemar p < 1e-4); wrong-text pages 116 vs 43. Weighted by the century mix of the 571K pages still in the frame: lite 26%, agy 67%, difference +41 points (95% CI +33 to +49). The re-read wins in every century, tier and typeface; no pre-read signal picks its pages (best AUC 0.63), because it wins on ~69% of pages and loses on ~1%. Weakest cell: 15th-century / blackletter, where agy is accepted on 16/40 and still has wrong text on 21/40. Controls 0/10 wrong-page accepted per arm; repeat flips 1/20."
status: undecided
decision: "Pre-registered blanket rule met (≥ +15 points, CI above 0, wrong text not higher). Recommended: resume the blanket Latin re-read behind finishing and first reads; a flagged-only gate (#380) re-reads only pages a screen marked, and agy wins on ~69% of all pages, flagged or not. Owed to Derek on #383."
feeds: route
supersedes: []
superseded_by: null
issue: [383]
router_evidence: [latin-lite]
defect_rates: "scripts/eval/route-judge-6740/results/latin-reread-383/defect-rates.json"
---
PRIOR ART: `2026-11-03-router-v4-latin-lite-7263.md` (the V4 test that put latin-lite/print on agy-flash-low@4-read:
30 fresh books, lite 9/30 vs read@4 20/30). This run asks the same question on 200 pages the lane already wrote, weighted
to the pages it has left, and adds strata, a break view and a search for a targeting signal. Instrument:
`scripts/eval/route-judge-6740/judge.mjs` + `paired-arm.mjs`, unchanged.

## 2026-11-15 · Is re-reading the rest of Latin print with agy worth it? (#383)

**Why.** Derek (2026-11-15): on 400 recently re-read pages the two readings differ by 15–40% of words on most pages, so
one of them is often wrong and we did not know which. The answer decides whether ~571K remaining pages are re-read,
re-read only where flagged (#380, #387), or left alone.

**Design** (pre-registered on #383 before any judge call; prior position written first: agy 60–70%, lite 40–50%,
expected "targeted"). Frame: pages the blanket lane (`#7263 Latin re-read lane, route agy-flash-low@4-read`) already
re-read, so both texts exist and no OCR call was made: arm **lite** = the newest `page_revisions` ocr row (a Flash-Lite
model, the lane's reason), arm **agy** = the current text. 200 books, one interior page each, 40 per century stratum,
seeded `383-latin-compare-2026-11-15`. Judge: Opus 5.5 via `claude -p`, `judgePrompt` unchanged, one output a call,
image attached, blind and shuffled; the judge also labelled typeface and scan. 10 wrong-page controls and 10 repeats
per arm. Break view: 30 books where the neighbour was also re-read, one paired-fifths P5 call per arm per pair. Side
cell: 72 pages re-read one a call by the targeted screens (#5021, #5026, #5274), reported apart. 644 Opus calls.

**Blanket cell** (the lane's own pages).

| arm | accept | 95% CI | wrong-text pages | fidelity | wrong page accepted |
|---|---|---|---|---|---|
| lite | 62/200 | 25–38% | 116/200 | 3.23 | 0/10 |
| agy | 145/200 | 66–78% | 43/200 | 4.12 | 0/10 |

- Paired: accept gained 85, lost 2; better 138, worse 10, same 52. Wrong text removed on 76 pages, added on 3.
- Length: lite wrote 160,047 words on the 200 pages, agy 91,261. The judge, reading both against the image, found
  wrong text (which includes dropped lines) on 116 lite pages and 43 agy pages, so the shorter text is mostly the
  invented or repeated text going away, not agy dropping lines. Per 1,000 words: wrong text 2.31 vs 1.27.
- Noise floor: 1/20 accept flips on repeats (lite 1/10, agy 0/10).
- **Frame-weighted** (571,391 remaining pages in 31,674 Latin books; c15 186K, c16 137K, c17 124K, c18 83K, c19+ 41K):
  lite 26.3%, agy 66.9%, difference +40.6 points (95% CI +32.8 to +48.7). Wrong-text pages 63.7% vs 26.7%.

**By stratum** (accept lite → agy, n = 40 each unless noted).

| stratum | lite | agy | agy wrong text | gained / lost |
|---|---|---|---|---|
| c15 (≤1500) | 1 | 16 | 21/40 | 15 / 0 |
| c16 | 15 | 31 | 6/40 | 17 / 1 |
| c17 | 15 | 34 | 4/40 | 20 / 1 |
| c18 | 15 | 29 | 9/40 | 14 / 0 |
| c19+ | 16 | 35 | 3/40 | 19 / 0 |
| blackletter (judge, n = 36) | 0 | 13 | 20/36 | 13 / 0 |
| roman (judge, n = 123) | 49 | 97 | — | — |
| tier rest (n = 36) | 9 | 21 | 13/36 | 12 / 0 |

**Break view.** 0/30 pairs with a material page-break defect in either arm: the 4-a-call read does not move text across
leaves here. Pages accepted in the pair calls: agy 46/60, lite 29/60, an independent replication of the direction.

**Blank pages.** agy returned blank on 10 pages: 9 are true blank versos where lite had invented text from show-through;
1 is a plate that agy wrongly called blank.

**Targeting.** No signal available before the read picks the pages where agy wins. AUC for "agy better": lite word
count 0.63, junk-token share 0.48, words per line 0.56, year 0.41. Since agy is better on ~69% of pages and worse on ~5%
(accept lost on 1%), any filter drops most of the gain. The side cell confirms the targeted screens' pages also gain
(lite 32/72 → agy 56/72, 27 gained, 3 lost), but those screens cover a small share of the frame.

**Verdict.** Blanket re-read. The rule fixed in advance (≥ +15 points frame-weighted, CI above 0, wrong text not higher)
is met with a wide margin, and my prior (targeted) was wrong. Next test: c15/blackletter (~186K pages), where agy is
still accepted on only 40% — lite>opus or agy>opus there.

### Replicated?

Partly: the V4 run (30 fresh books, 9/30 vs 20/30) and the pair-call view here (29/60 vs 46/60) point the same way.
No second judge family: both arms are Gemini, so a Gemini judge would share a family with both.

Run files: `scripts/eval/route-judge-6740/results/latin-reread-383/` (drivers in `code/`, run with `REPO=<checkout>`
and `JOB_SCRATCH`).
