---
stage: pipeline
measure: none
languages: []
scripts: []
canons: []
n_books: null
n_pages: null
verdict: "Step 0 of #1783: one or two flagged pages decide in three router rules (the hard floor, the served-sample floor and the CER rule's no-invented-line). Rebuilding the 13 table builds since 2026-11-02 with those flags ignored changes 7 cells (about 322K waiting pages), none of them live, because current.json pins all seven to 2026-11-01-validated-7263. In tests and lanes since 2026-10-01, about 10 calls turned on one or two pages. The two clearest are the Chinese Paddle lane stop (1 invented page in 40) and the #6740 German 8-a-call saving (1 flag)."
status: informational
decision: null
feeds: route
supersedes: []
superseded_by: null
issue: [1783, 1781]
router_evidence: "none — rebuilds of stored tables; no new verdicts"
defect_rates: "none — no new verdicts"
---
## 2026-12-03 · Where one or two flagged pages decide the router (#1783, step 0)
<!-- PRIOR ART: build.py --off hard-floor (turns the floor off, not "ignore one or two flags"); decision_diff.py (diffs two
tables). Tools: scripts/eval/router-rule-1783/flag_replay.py and flag_diff.py; per-cell diffs in results/step0-diff-*.json.
Posted on #1783 (issuecomment-7392476812). -->


**Short answer.** One or two flagged pages decide in three rules. In the nightly router table they changed **7 cells** between 2026-11-02 and today. **None of the 7 was ever live**: all seven take their live row from `2026-11-01-validated-7263`, which predates the hard floor. Outside the table, they decided **about 10 test and lane calls since 2026-10-01**. The clearest are the Chinese Paddle lane stop (1 invented page) and the #6740 Box-Behnken German saving (1 flag). Item 2 therefore stays open: step 1 states a rate for the three rules below.

### The rules that block, hold or switch

| Rule | Where | What it does | In effect |
|---|---|---|---|
| **Hard floor** | `rules.json hard_floor`, `build.py hard_floor_block` | Blocks a route when P(invented or wrong-leaf rate > 2%) ≥ 0.9, under Beta(0.5 + k, 0.5 + n − k). k and n are book-scaled; `min_pages` 1 | A rate in name. With n counted in books, **one page blocks at n ≤ 14** and **two pages block at n ≤ 40**. Tail at k = 1 / 2: n = 10 0.94 / 1.00, n = 20 0.85 / 0.98, n = 30 0.75 / 0.95, n = 40 0.66 / 0.90 |
| **Served-sample floor** | `build.py served_floor` (#1354) | The same rule on served pages; failing it puts the cell on `hold: served-sample` | The same rule, but n is often 2–5 served pages, so **one page holds** |
| **CER "no invented line"** | `build.py cer_pass` (`invented_lines == 0`) | A route with any invented line fails the typed-edition gate | **Literal zero tolerance** |
| Recitation line | `typed_edition.recitation_line` 0.05 on the upper bound | Fails a route that recites the edition | #1126: "one event fails a route below about 100 places" |
| Defect rule, wrong-text gate | `decision_rule.wrong_text_delta_per_1k` 0.15 | Wrong text per 1,000 words, no worse than the bar + 0.15 | A rate, but at about 7.5K judged words one event moves the mean by about 0.1 per 1,000. Two events can decide, so step 1 replays this gate too |
| Accept floor, `min_books` 10, hold bar, V2 judge gate, V4 confirmation | `decision_rule.accept_floor`, `hold`, `judge_validity`, paper V4 | k/n margins, a book count, a judge-stratum gate, and a paired margin (V4: lower bound of d ≥ −0.08) | Not flag counts |
| `paired-arm-judge` skill | `.claude/skills/paired-arm-judge/SKILL.md` | No stop rule. "An arm whose control failed does not count" | One failed wrong-page control drops an arm |

### Router-table decisions that turned on 1–2 flagged pages

Method: each of the 13 table-building commits from 2026-11-02 to today was rebuilt with its own `build.py` and `rules.json` twice. The first build used the rules as written. The second used the same rules with one or two flagged pages not counted (hard floor and served `min_pages` 3, CER invented lines ≤ 2 read as 0). A cell counts when its decision, bound route or served hold differs between the two builds. Tool: `scripts/eval/router-rule-1783/flag_replay.py` and `flag_diff.py`, in this job's PR.

| Cell | Pages waiting | Flags | Rule as written → with 1–2 flags ignored | When |
|---|---|---|---|---|
| german-tr-flash3/print | 201,915 | flash3 2/39 (P 0.915) | 11-02 to 11-03: switch opus-cli → keep flash3. 11-06 on: HOLD → switch agy-flash-low@4. The bound route was agy-flash-low@4 either way from 11-13 | 11-02 → now |
| latin-flash3/manuscript | 76,402 | 3flash>opus 2/30 (P 0.945) | HOLD unbound → HOLD bound to 3flash>opus | 12-01 → now |
| hebrew-flash3/manuscript | 14,620 | 3flash>opus 2/29 (P 0.952) | HOLD unbound → bound to 3flash>opus | 11-13 → now |
| arabic-flash3/manuscript | 14,395 | 3flash>opus 2/30 (P 0.948) | HOLD unbound → bound to 3flash>opus | 12-01 → now |
| french-tr-first/print | 12,781 | agy-flash-low@4 2/29 (P 0.952) | HOLD → switch agy-flash-low@4 | 11-02 → 11-29 (the 12-01 evidence settled it) |
| italian-tr-first/unknown | 2,374 | agy-flash-low@4 2/6, flash-lite 1/6 | HOLD → switch agy | 11-06 → now |
| spanish-lite/manuscript | 451 | lite 1 of 2 served pages (P 0.98) | `hold: served-sample` → no hold. **The only one-page case** | 12-01 → now |

No CER decision turned on one or two invented lines in any build. The 2026-11-03 Korean HOLD (#7982, PaddleOCR-VL blocked at 2/30) was its own scenario build and was later superseded by Derek's #845 release.

### Test and lane decisions since 2026-10-01 that turned on 1–2 pages

These come from the experiment records.

1. **2026-10-06, Chinese Paddle backlog lane STOPPED** on 1 invented page out of 40 audited (a Manchu–Chinese 清文鑑 page). The brief said to "stop on any invented text". (`2026-10-06-gpu-ocr-backlog-engine-comparison-and-gate-0-5660.md:47`)
2. **2026-10-30, #6740 Box-Behnken: German 8-a-call not switched** on 1 flag. The judge wrote "invented" for an O6 misreading that the live route shares, and every other clause passed. (`2026-10-30-read-surface-box-behnken-6740.md:655`)
3. **2026-10-28, `switch._within` margins widened** (0.05→0.08, wrong text 0.02→0.04). The German Flash-Lite correction tied at 28/30, with wrong text 2/30 vs 1/30, "one page". (`rules.json` `_within`)
4. **2026-10-24, Opus correction of Latin lite not adopted**: bar (b) "no page worse" failed on 1 page (lib. 2→lib. 1). (`2026-10-24-latin-lite-opus-correct-vs-flash-reread-5924.md`)
5. **2026-10-20, Yigdzin page mode round 1 FAILED** on 1 of 30 pages, against a bar of 0 pages with an invented line. (`2026-10-20-tibetan-guttered-pages-yigdzin-page-mode-6871.md`)
6. **2026-10-04, Persian stays on Flash-Lite**: rule (b) failed "by one page" (1 Flash loop vs 0), although Flash won 9–0 by eye. (`2026-10-04-hidden-flash-5795.md`)
7. **2026-10-10, Tengyur apply stopped** at the "two or more volumes" line, with one serious error in each of two volumes. Derek waived it. (`2026-10-10-tengyur-cli-retranslation-gate-6361.md`)
8. **2026-10-13, audit gate STOP** at 3 of 40 Greek pages worse against a limit of "more than 2". Derek overrode it on 10-14. (`2026-10-13-ocr-opus-correct-vs-lane-b-q300-6694.md`)
9. **2026-10-28, GPU>Flash arm C missed the misleading clause** "by one" (4 vs 2). (`2026-10-28-gpu-flash-vs-opus-7263.md`)
10. **2026-11-29, served-sample holds** on 1–2 served pages: spanish-lite/manuscript, and mhg-lite/print (2 of 2). (`2026-11-29-served-sample-router-1354.md`)

Zero- or one-tolerance stop rules in briefs since 10-01: #5660 ("any wrong leaf or invented text"), #5795 (c), #5924 and #7568 ("no page worse than L"), #6871 (0 invented-line pages), #6361 (≥ 2 volumes), #6694/#6420 (> 2 of 40), and #1126 (the recitation line).

### What this means
- In the table, the flags decide holds and bindings for about **322K waiting pages**. The bulk is German translation, Flash 3 print, where the decision changed but the bound route did not. None of it reached a lane, because `current.json` still pins these cells to the 11-01 build.
- In tests, a single flag has stopped a lane and blocked a cheaper setting twice. In #6740 the flag was a word in the judge's note, not an error class.
- Next: preregistration, then step 1 (stated rates for the hard floor, the served floor, the CER invented line and the wrong-text gate) and step 2 (anytime-valid tests).
