---
stage: translation
measure: judged
languages: [sa, he, grc, zh, fa]
scripts: [Deva, Hebr, Grek, Hani, Arab]
canons: []
n_books: 132
n_pages: 132
verdict: "The notes step on Sonnet, with the v3 prompt unchanged, FAILS v3's per-page safety rule against the kept v3 notes on the same 132 pages, at both medium and low effort. Per note it is as accurate (serious 3.4 per 100 notes against 4.0), and it gives one more useful note a page (5.20 against 4.20), but it writes more notes (5.7 a page against 4.5), so the upper bounds miss: serious per page +0.02 [-0.08, +0.11] (gate +0.05), rejected +0.05 [-0.08, +0.17] (gate +0.10). Low effort: serious +0.00 [-0.08, +0.08], rejected +0.10 [-0.04, +0.23]."
status: undecided
supersedes: []
decision: "No arm passed, so the notes step's default engine stays agy and no owed page was noted. Whether to drain the 1,632 owed pages with Sonnet at medium effort anyway (the alternative while agy is suspended is no notes) is a DECISION on #2166."
superseded_by: null
feeds: prompt
models: [gemini-3.8-flash-low, claude-sonnet-5-5, claude-opus-5-5]
issue: [2166, 7965]
router_evidence: "none — a notes-writer test (the separate notes step), not a translation route; the arms are judged blind on the same pages, and no router-table cell reads the notes step"
defect_rates: "none — notes are judged per note and per page, not as misleads/wrong_text per 1,000 words; the per-page counts are in results/notes-step-7965/scores-claude-2166-s.json and -l.json"
---
<!-- PRIOR ART: 2026-11-22-notes-step-v3-volume-7965.md (v3's own pass on the same 132 pages, same judge prompt and plants); this entry applies v3's rule with the kept v3 reads in v21's place and a new engine. -->

## 2026-12-11 · Can Claude write the reader's notes as safely as v3 on 3.8 Flash? (#2166)

**Why.** Pages translated with the PLAIN prompt get their notes from a separate step (notes-step/v3). That step could
call only agy, and the agy logins are suspended, so the pages Opus translated since then show no notes: 1,632 pages
in eight books on 2026-12-11 (Garzoni 919, Ramus 318, Tassoni 297, and five reader-request books). PR #2173 gave the
step a Claude engine. A 30-page dry run found Sonnet's replies sound but twice as many notes a page, and volume is
what failed notes-step/v2.

**Design.** Pre-registered in `scripts/eval/PREREGISTRATION-notes-step-claude-2166.md` (committed 2026-12-11 00:00:33Z;
the first model call was at 00:02:01Z).
- **Pages:** the #6545 132, one page per book. **Requests:** v3's kept request file, byte for byte (md5-checked), so
  both arms saw the same transcription, PLAIN English, numbered sentences and previous-page notes. The v3 run's
  folder was shipped from main to the cold store (`cold/main/notes-step-7965-w-for-2166.tar.zst`,
  `cold/main/bench7499-for-2166.tar.zst`); `score-v3.mjs` over it reproduced the committed `scores-v3.json` exactly.
- **Arms:** (d) the kept v3 replies on 3.8 Flash (2026-11-22, not re-run); (s) Sonnet at medium effort and, under
  the pre-registered fallback, (l) Sonnet at low effort, both through `claudeGatedTextCall` (the production writer's
  Claude call).
- **Judge:** blind Opus with the page image, v3's judge prompt (md5 `0e4f659a…`) and plants unchanged, one pass per
  arm over two lists (d and the arm) under shuffled letters, d judged again in each pass.
- **Harness:** `scripts/eval/notes-step-7965/claude-gate-2166.mjs` (write, items, run, score).

### Results

| per page, 132 pages | (d) v3, 3.8 Flash | (s) Sonnet medium | (d) again | (l) Sonnet low |
|---|---|---|---|---|
| notes | 4.55 | 5.72 | 4.55 | 5.28 |
| **serious** (wrong or unsupported) | 0.18 | 0.20 | 0.16 | 0.16 |
| all rejected | 0.31 | 0.36 | 0.28 | 0.38 |
| half right | 0.13 | 0.17 | 0.12 | 0.22 |
| **useful** (correct, not a restatement) | 4.20 | **5.20** | 4.21 | 4.87 |
| misattached | 0.01 | 0.02 | 0 | 0.01 |

| difference per page, arm − d [95%, page bootstrap] | serious (gate hi ≤ +0.05) | rejected (gate hi ≤ +0.10) | useful (gate ≥ 0.8 × d) | notes |
|---|---|---|---|---|
| **s − d** | +0.02 [−0.08, **+0.11**] | +0.05 [−0.08, **+0.17**] | +0.99 [+0.63, +1.31] | +1.17 [+0.86, +1.49] |
| **l − d** | +0.00 [−0.08, **+0.08**] | +0.10 [−0.04, **+0.23**] | +0.66 [+0.27, +1.02] | +0.73 [+0.35, +1.08] |

| per 100 notes | d (pass s) | s | d (pass l) | l |
|---|---|---|---|---|
| serious | 4.0 | **3.4** | 3.5 | 3.0 |
| rejected | 6.8 | **6.4** | 6.2 | 7.2 |

| mechanics and cost | d | s | l |
|---|---|---|---|
| replies usable | 132/132 | 132/132 | 132/132 |
| anchors resolve (gate ≥ 98%) | 99.5% | 99.6% | 99.9% |
| notes per 100 English words | 0.93 | 1.17 | 1.08 |
| pages with no notes | 0 | 1 | 2 |
| output tokens a page | 628 | 398 | 346 |
| list cost a page (subscription, $0 paid) | 0 | $0.025 | $0.005 |

**Judge:** 20 of 20 plants caught in each pass; 132 of 132 pages judged in each. The judge ran with
`MAX_THINKING_TOKENS=0` set and still thought on every call (mean 486 and 460 thinking tokens a call), as the
2026-12-08 record predicted; it is recorded, not fixed.

**Rule:** (s) fails rules 1 and 2 only, so the fallback arm (l) ran; (l) also fails rules 1 and 2. **No arm passes.**
Both pass rules 3 and 4.

**What the numbers say:**
- Sonnet is not less accurate than 3.8 Flash note for note: fewer serious errors per 100 notes at both efforts. Its
  extra notes are mostly useful ones (useful +0.99 a page against +1.17 notes).
- It fails on volume, as v2 did: more notes, so a reader meets slightly more wrong ones per page, and with 132 pages
  the interval is too wide to show the difference is at most +0.05. Its point estimate on serious errors is +0.02
  (medium) and 0.00 (low).
- The gate is tight by design. v3 itself passed it against v21 with its upper bound exactly at +0.05.
- Low effort cut notes by about 0.4 a page but moved errors from serious to half-right (0.22 a page); it was not
  safer on rejected.
- The dry run's 9.2 notes a page (30 long pages of three books) overstated the volume; on the benchmark pages it is
  5.7.

**What it does not settle:**
- **Notes against no notes.** The rule compares Sonnet with v3's notes, which these pages cannot get while agy is
  suspended. v4's pass (`2026-11-30-notes-step-v4-need-7965.md`) found v3's notes on 3.8 Flash ranked above no notes on 92% of
  pages; Sonnet's were not ranked against none here.
- **Opus as the notes writer** and a prompt change (a volume cap, or v4's need test) were out of scope.

### Decision

No arm passed. The notes step's default engine stays `agy`; nothing was written to `page_annotations`. Draining the
owed pages with Sonnet anyway is raised as a DECISION on #2166.

**Artifacts:** `scripts/eval/results/notes-step-7965/scores-claude-2166-s.json` and `-l.json` (numbers only). Reads,
items, keys and verdicts are in the job's scratch on l7a (`/data/scratch/sl/jobs/notes-claude-gate/w`:
`arms/claude-2166-{s,l}.jsonl`, `judge/claude-2166-{s,l}/`), archived to the cold store with the job folder. Spend:
$0 paid; 264 Sonnet calls ($3.96 list) and 264 Opus judge calls on the team@ subscription.
