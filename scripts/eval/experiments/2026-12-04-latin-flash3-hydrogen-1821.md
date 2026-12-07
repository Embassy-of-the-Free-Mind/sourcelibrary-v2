---
stage: ocr
measure: judged
languages: [la]
scripts: []
canons: []
n_books: 175
n_pages: 175
verdict: "On Latin print whose stored text is 3 Flash's, Hydrogen low on agy reading the image fresh at 4 a call is clearly better than the stored text: 165/175 pages accepted against 144/175, wrong text on 6 pages against 20 (P(better) 0.9999). Opus correcting the stored text is better still: 174/175, wrong text on none. Opus adds 5.0 accepted pages per 100 over Hydrogen (95% interval 1.4 to 9.3). Whether Hydrogen is within the router's 8-point margin of Opus is not yet known: P = 0.93 against the 0.99 the preregistered rule asks for. At the rates seen, about 440 books would decide it. Hydrogen correcting the stored text (one page a call) is better than the stored text (159/175) but sits right at the margin below Opus, and the test cannot decide it."
status: undecided
decision: "No route change here. The cell is already pinned to agy-h4-low@4-read by #1834 (Derek, 2026-12-03, Hydrogen for the whole cell and Opus only on flagged pages). This run was that decision's stop check, and the check passes: Hydrogen is better than the text it replaces. The two #1827 lanes (reread-latin-flash3, retranslate-latin-flash3 in lanes.tsv) stay off until Derek answers #1827's DECISION. 723 verdict rows went to lane_judge_verdicts (route-judge:latin-flash3-1821) for the nightly table build. 108 pages got their accepted better read written back (run latin-flash3-1821-ocr), plus their English."
feeds: [route, cost]
landed: ["scripts/eval/route-judge-6740/results/latin-flash3-1821/", "scripts/eval/backfill-test-verdicts.mjs"]
supersedes: []
superseded_by: null
issue: [1821]
router_evidence: [latin-flash3]
defect_rates: "scripts/eval/route-judge-6740/results/latin-flash3-1821/defects-per-1000.json"
---
<!-- PRIOR ART: 2026-12-01-route-latin-flash3-print-1409.md and the #8632 flash3 cell tests (route-judge:flash3-cell-tests-8632-2026-11-13: 3flash>opus 59/60, the cell's pin); 2026-12-02-haiku-cell-1548.md (the frame, seed and Hydrogen @4 read reused; its 28 latin-flash3 pages come up again and are the re-read check); 2026-11-14-hydrogen-218.md and #1514 (Hydrogen and its account-week rate); 2026-12-03-router-noise-variance-1782.md (n) and #1783 (the fixed-look stop rule). Preregistration: scripts/eval/latin-flash3-1821/PREREG.md, pushed at 23:25Z on 2026-12-03 as 5866d9f16, before the first judge call (00:13Z); the branch was rebased onto main before the PR, so on main it is a8a3fc64f (PREREG.md byte-identical). -->
## 2026-12-04 · Latin print with old 3 Flash text (692K pages): can it go to Hydrogen on agy instead of Opus? (v3#1821)

**The answer, in three parts (Derek's questions, 2026-12-03).**

1. **Is Hydrogen on agy better than the stored 3 Flash text? Yes.** It was accepted on 165 of 175 pages against 144 of 175. It wrote wrong text on 6 pages against 20. Misleading defects fell from 3.3 to 1.1 per 1,000 words. The judge preferred Hydrogen on 26 pages and the stored text on 5 (P(better) 0.9999). That alone justifies starting the bulk on agy. #1827 has re-read a first slice of 742 pages by hand; its two standing lanes are still off (point 3).
2. **What does Opus add on top? About 5 accepted pages in 100**, with a 95% interval of 1.4 to 9.3. On 692K pages that is roughly 35,000 pages (10,000 to 64,000). Opus over the whole cell would cost about **28 account-weeks** of Claude, about 14 calendar weeks on the router table's basis. **This +5 is the Opus judge's alone:** on the 52-page typed-reference CER panel Opus correction is no better than the stored text (6.91 against 7.00; paired +0.09, interval −0.05 to 0.23), while the Hydrogen read is the only arm that beats the stored text there. Hydrogen's read costs about **2.2 account-weeks**, about 5 calendar weeks. Opus only on the pages Hydrogen gets wrong would be about 6% of pages (10/175 here), roughly 40,000 pages and 1.6 account-weeks, if a flag could find them. No flag tested here finds them; that is the next thing to measure.
3. **What is missing to read the cell?** The lane exists but is off. `reread-latin-flash3` and `retranslate-latin-flash3` in `lanes.tsv` (PR #1835) read this cell at 4 a call and re-translate behind it. The one change is to set both rows' box to `gex45` and run `lanes-crontab.mjs --apply` there. That is Derek's open DECISION on #1827, waiting on the agy terms question (#182). This run does not re-ask it. The stop condition written into those rows ("if #1821 finds Hydrogen no better than the stored text") is not met.

**Is Hydrogen as good as Opus?** Not yet known. The preregistered bar is P(Hydrogen within 8 points of Opus) ≥ 0.99. The test reached 0.93 at the last look. Opus accepted 10 pages Hydrogen did not; Hydrogen accepted 1 that Opus did not. At these rates about 440 books would settle it. The router's own nightly gate (P ≥ 0.9 at the same margin) would pass Hydrogen today. The judge-independent CER check does not contradict that: against typed references Hydrogen's error rate is no worse than Opus's (−0.51 points, interval −1.22 to 0.08).

### Design

- **Frame.** Visible Latin books, 20–3,000 pages, not artwork, not held, not manuscripts (the lane's `manuscriptReason`). The page is the first one in seeded order (seed 1548, sha256 of book id), 15–85% into the book, with stored OCR by `gemini-3-flash-preview` of at least 400 characters, page-tagged print, not a blank, plate or skipped page type, and not withheld. One page a book. Two books the lane's image-set gate refuses (shifted, mixed) were dropped and the next book taken. `draw.json`, `gated.json`.
- **Arms.**
  - `3flash`: the stored text.
  - `3flash>opus`: `correct.mjs --model=opus`, one page a call. Production sends up to 10.
  - `agy-h4-low@4-read`: `cli-ocr.mjs read --per-call=4`, each page read inside its block of 4 consecutive scans, as the live lane reads.
  - `3flash>agy-h4-low`: `cli-ocr.mjs` correct mode, one page a call.
  - An UNCHANGED answer is the stored text. CONTAIN is no output.
- **Judge.** Opus through `claude -p` (`judge.mjs judge --judge=claude-p`, the lane-judge prompt). It was blind, judged one output a call, and had the page image attached. Identical outputs on a page were judged once.
- **Controls.** Per arm: 2 wrong-page items, 2 planted omissions, 3 repeats. Look 1's controls were kept and judged alongside look 2's.
- **Looks.** Look 1 at 90 books, look 2 at 175 (the preregistered fixed looks, #1783 arm c). Look 1 called "neither" on Q3, so the run went on to look 2.
- **Recipe checks** (`paired-arm.mjs check`). R1–R5 pass: one page a book, opaque ids, controls on all four arms, 24 repeat rows, 1 page a call.

### Results at look 2 (175 books)

| arm | accepted | Wilson 95% | wrong-text pages | invented / wrong leaf | fidelity | misleads per 1,000 words | wrong text per 1,000 words |
|---|---|---|---|---|---|---|---|
| `3flash` (stored) | 144/175 | 0.76–0.87 | 20 | 1 | 4.13 | 3.26 | 1.07 |
| `3flash>opus` | 174/175 | 0.97–1.00 | 0 | 0 | 4.69 | 0.36 | 0.00 |
| `agy-h4-low@4-read` | 165/175 | 0.90–0.97 | 6 | 0 | 4.57 | 1.12 | 0.22 |
| `3flash>agy-h4-low` | 159/175 | 0.86–0.94 | 9 | 0 | 4.34 | 2.18 | 0.53 |

The one page with no output from either corrector is the stored wrong-leaf page (below). Both answered CONTAIN, rightly. It counts as not accepted here; `score.json` and the verdict rows carry the judged pages (174/174, 159/174).

**Q1, against the stored text** (paired; BETTER needs P(d > 0) ≥ 0.99):

| arm | accepted only by the arm | accepted only by the stored text | d (95%) | P(better) | call |
|---|---|---|---|---|---|
| `agy-h4-low@4-read` | 26 | 5 | +11.7 points (5.7, 18.0) | 0.9999 | **BETTER** |
| `3flash>agy-h4-low` | 15 | 0 | +8.4 points (4.5, 13.1) | 1.0 | **BETTER** |

**Q3, against Opus correction** (m = 0.08; WITHIN needs P(d ≥ −0.08) ≥ 0.99 plus the hard floor and wrong-text bar; WORSE needs P(d < −0.08) ≥ 0.90):

| arm | accepted only by the arm | accepted only by Opus | d (95%) | P(within) | wrong-text bar | call at look 2 | books that would decide it |
|---|---|---|---|---|---|---|---|
| `agy-h4-low@4-read` | 1 | 10 | −5.0 points (−9.2, −1.5) | 0.927 | passes (6/175 ≤ 0 + 0.04) | neither → **not yet known** | ~440 (then WITHIN) |
| `3flash>agy-h4-low` | 0 | 15 | −8.4 points (−13.1, −4.5) | 0.454 | fails (9/175) | neither → **not yet known** | none: it sits on the margin |

The preregistered harm look at 30 pages found no harm and was posted on #1827 as its stop check (Hydrogen better). Look 1 (90 books) said the same: Q1 BETTER for both, Q3 neither (P within 0.81 and 0.23). `look1-analysis.json`.

**Q2, what Opus adds over the better Hydrogen arm (the @4 read):** +5.0 accepted pages per 100 (1.4, 9.3). Wrong-text pages: 0 against 6.

### Judge-independent checks (Opus is judging its own correction against Gemini's)

- **CER against typed references.** 52 latin-flash3 print pages with a leaf-checked typed reference (`benchmark/refs`, one a book). All four arms were read on them, and none was judged.
  - Mean CER: stored 7.00, Opus 6.91, Hydrogen @4 read 6.40, Hydrogen correction 6.95.
  - Hydrogen read minus Opus: −0.51 points (−1.22, 0.08). Hydrogen read minus stored: −0.60 (−1.31, −0.01).
  - No judge call is contradicted. The rule needs Hydrogen to be ≥ 1.0 point worse with the interval excluding 0.
- **Harmless differences.** The Hydrogen read and Opus differ in text on all 174 pages compared (different readers, different line breaks and normalisation). On 143 of them the judge accepted both with no misleading defect on Hydrogen's. On 10 they disagree on accept. Median character difference 11%; 90th percentile 77% (mostly layout).
- **Re-read check.** #1548's Hydrogen verdicts on the same 28 pages: 26 accepted then, 27 now, 25 of 28 agree.
- **Noise floor.** The same output judged twice agreed on accept 21 of 24 times (4/6 on the stored arm). That flip rate is the same order as the 10-against-1 split behind Q2 and Q3, which is one more reason Q3 stays open. Wrong-page controls were rejected 16/16. Planted omissions were caught 14/14 (3 on each Hydrogen arm, not 4: the planter needs 8 content lines and skips shorter outputs).
- The recipe's own score (`paired-score.json`, 5-point margin) says the same: the stored text and Hydrogen correction stop-fail against Opus, and the Hydrogen read "extend to 240".

### Cost

| arm | Claude points per page (test) | per accepted page | account-weeks for 692,318 pages | calendar weeks, table basis |
|---|---|---|---|---|
| `3flash>opus` | 0.00435 (1 a call; table 0.004 at 10 a call) | 0.0044 | 27.7 | 13.8 |
| `agy-h4-low@4-read` | 0.00032 (agy, priced at #1514's rate) | 0.00034 | 2.2 | 4.8 |
| `3flash>agy-h4-low` | 0.00100 | 0.0011 | 6.9 | 17.7 |

- **Measured spend for the test.** Opus correction: 192 calls, $17.39 list = 0.84 points. Judge: 614 verdicts, $46.95 list = 2.26 points.
- **Hydrogen.** Read: 3.29M tokens over 764 pages read in blocks. Correction: 2.54M tokens over 190 calls.
- **Claude meter** (derek@sourcelibrary.org, shared by every session on this login): 0% at the start, 5% after look 1's judging, 18% before look 2's judging and 22% after. Most of that rise is other sessions; this job's own list-priced use is about 3.1 points.
- **agy `.agy-james` Gemini weekly remaining:** 14.7% at 23:25Z, 13.2% at the end. The pool is shared with #1827's slice.

### Writes (the preregistered recipe's own)

- **Rule.** A page's best read was written when the judge accepted it, its fidelity was above the stored text's, and it had no wrong-text defect. Ties went to the cheaper route. That gave 110 pages: 79 Hydrogen read, 23 Opus correction, 8 Hydrogen correction (`writes.json`).
- **Written.** 108, through `cli-ocr.mjs apply --only` with every guard on, run id `latin-flash3-1821-ocr`. Undo: `revert-run.mjs --run-id latin-flash3-1821-ocr`.
- **Refused by the guards and left alone.** p.7 of 6a4c23c26831c6094ae56573 (35% shared words) and p.54 of 6a06d5089a48d513999647d0 (a denied image read).
- **English.** Re-translated on the live Latin row (Hydrogen low, `cli-translate.mjs`, run id `latin-flash3-1821`).

**Wrong leaf, contained and fixed.** *De doctrina christiana* (book 6a357eda2aadc65cf0908080), scan p.185, printed p.147.
- **What was wrong.** The stored 3 Flash text is page 146's, the same text as scan p.184. The blind judge flagged it, both correctors answered CONTAIN, and a by-eye read of the image at full width confirmed it (by this job's own model, not a second reader).
- **Containment.** The book was held (`wrong-leaf-by-eye-1821`) and p.185's English withheld (`withhold-stale-translations.mjs --by-eye-pages=185`).
- **Fix.** The Hydrogen read, checked line by line against the image (`by-eye.jsonl`), was written and the page re-translated. The neighbouring pages are sound; their English was already withheld as stale by an earlier re-read.

### Replicated?

Partly. Look 1 and look 2 agree, and #1548's 28 pages re-judge the same. The CER panel uses no judge. No second judge family was run.
