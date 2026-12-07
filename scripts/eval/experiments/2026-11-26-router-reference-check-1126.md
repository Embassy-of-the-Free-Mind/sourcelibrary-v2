---
stage: ocr
measure: judged_vs_reference
languages: [lzh, bo, en, ko, ja]
scripts: [Hani, Tibt, Latn]
canons: [chinese-classics, kanripo, derge-kangyur]
n_books: 97
n_pages: 110
verdict: "All four router CER sources pass the controls (18-20 of 20). Reference fault rate where routes disagree: typed-gt-845 0.23, kanripo-1028 0.10, derge-1028 0.26, tcp-1043 0.04. Every typed-gt-845 CJK route is over the 0.05 recitation line (13-19% of places, kept over the line even counting only different characters); kanripo paddle>agy-flash-low (0.067) and tcp lite (0.054, one event) are over; every Derge route and the other Kanripo and TCP routes are under. No cell's bound decision changes: korean-print-845 is held by a person (its rule-alone verdict moves from keep to HOLD), and in zh-paddle-dice-lt090 and english-gpu-7263 the route over the line was already failing its CER."
status: adopted
decision: "rules.json typed_edition gets recitation_line 0.05 and a reference_check block on each source in force. build.py refuses a CER decision from a source with no valid check covering the score cell, or from a canonical source with no recitation rate for the route, and does not let a route over the line pass. Build 2026-11-26-reference-check-1126 against 2026-11-26-typed-edition-1043: 0 decisions change. current.json unchanged."
feeds: "route"
landed: scripts/eval/estimator/router-table/rules.json#typed_edition
supersedes: []
superseded_by: null
issue: [1126, 1015, 623, 1052]
router_evidence: [korean-print-845, japanese-print-845, zh-paddle-dice-lt090, tibetan-yigdzin, english-gpu-7263]
defect_rates: "none — reference faults and recitation, not judged defects"
---
## 2026-11-26 · Router CER sources: a reference check (faults and recitation) before a source can decide a cell (#1126)

PRIOR ART:
- #1015 (PR #1029), `scripts/eval/experiments/2026-11-25-typed-gt-845.md`, `2026-11-26-typed-edition-decides-1028.md`,
  `2026-11-26-tcp-typed-refs-1043.md`. These made typed-edition CER decide router cells (rules.json `typed_edition`,
  build.py `cer_rows` / `decide_cer`). The edition floor cancels a reference fault that every arm disagrees with. It does
  not catch a route that agrees with the reference where the page prints something else. This check measures exactly
  that case and does not change the CER.
- #623 (`scripts/eval/judge-misses-by-kind-623/lib.mjs`). `adjudicationPrompt`, `parseAdjudication`, `CLASS_RULES` and
  `plantLatin` are imported UNCHANGED. #623 adjudicated a read against its reference to sort a judge's misses. Here the
  same call adjudicates the places where routes disagree with each other, and the counts are per route.
- #1052 (`scripts/eval/judge-reference-v2-1052/`). It corrects a reference set by two families for the judge paper. It does
  not cover the router's sources, does not compute a per-route rate, and needs a second family, which this brief's budget
  does not have (Opus through `claude -p` only).
- `.claude/docs/eval-design.md` §4.1. `canonical` and `memorization_risk` are used with the meanings defined there
  (canonical = a text a model may have memorised; memorization_risk none|low|high). Beside them is the #778 rule (check
  the reference before blaming the judge), which this check extends to the router.
- `scripts/eval/route-judge-6740/judge.mjs` `opusCall` (Opus, Read as its only tool, image in the workspace): reused.

### Question

For each typed-edition source in force (typed-gt-845, kanripo-1028, derge-1028, tcp-1043), how often is the reference
wrong where routes disagree, and how often does each route agree with the reference where the page prints something else
(recitation)?

### Sample (seed 1126)

- **Pages.** Every page of the source that has two or more arms in its score file (the pages with an edition floor). For
  typed-gt-845 that means the CJK score cells only, `kor` and `jpr`. Its Persian cells (`print`, `manuscript`) are left out:
  their rows already cannot decide (`invented_lines_unusable`), and the check records them as not covered.
- **Places.** Each arm's folded tokens (Han characters; Tibetan syllables; folded Latin words, typed-refs-6012
  `foldLatin`) are fitted to the reference window with free ends in the reference. A place is a maximal run of reference
  slots (tokens and the gaps between them) where at least one arm departs from the reference. Only runs inside the part
  of the reference that every arm's fit covers count. A run is in the frame only where the arms' readings are not all the
  same (routes differ from each other). Runs where every arm agrees against the reference are counted and reported, not
  sampled.
- **Draw.** Up to 15 places a page, drawn uniformly without replacement (seeded by `1126:<source>:<page_id>`). Every place
  on a page with 15 or fewer is taken. The target is at least 60 places a source where they exist; if a source has fewer,
  all are taken and the count is reported.

### Adjudication

- **Adjudicator.** Opus via `opusCall`, one call a page (at most 15 places plus at most two controls). Retries count toward
  the cap of 300 calls; a reply that does not parse is retried at most twice. The job stops at 90% of this box's Claude
  weekly meter.
- **Image.** `page.jpg` is the whole page, long side at most 1,600 px. Each place also gets a close crop at its place. The
  page is cut into five overlapping bands, 34% of the page each (centres at 17, 33, 50, 67 and 83%), at full resolution up
  to 2,000 px on the long side. The bands run across the lines for horizontal text (Latin, Tibetan), so a band is a stretch
  of the page's height. They run across the columns for vertical text (Chinese, Korean, Japanese), counted from the right,
  so a band is a stretch of the width. A place goes to the band nearest its position in the reference text (its share of
  the way through). Each listed place names its crop file.
- **Prompt.** #623's `adjudicationPrompt` and `CLASS_RULES`, unchanged except in what it lists: the places of this page,
  each with the crop it is in. For each place the two readings are the reference's and the arms' most common other reading
  (ties broken by seed). Which one is X and which is Y is drawn per place (seeded), and neither is named. The answers are
  "X", "Y", "same", "other" and "unclear", as #623 defines them.

### Controls

- 20 a source, planted into calls drawn by seed. A control is a token where the reference and every arm agree, at least 3
  tokens from any place. One side gets a near-glyph change:
  - Latin: `plantLatin`, on a word of 5 or more letters.
  - Han: a pair from a fixed near-glyph table (己/已/巳, 未/末, 日/曰, 土/士, 大/太/犬, 人/入, 天/夭, 刀/力, 王/玉, 千/干,
    戊/戌/戍, 鳥/烏, 母/毋, 析/折, 微/徵, 治/冶, 矢/失, 免/兔, 侯/候, 崇/祟). Where the page has no character from the table,
    another character of the same page is used, as #1052 did.
  - Tibetan: one letter of the syllable swapped by a near-glyph pair (ད/ང, བ/པ, ཙ/ཚ, ཅ/ཆ, ཏ/ཐ, ི/ེ, ུ/ོ).
- 10 of the controls alter the reference side and 10 the arm side. The adjudicator cannot tell a control from a real place.
- **Bar.** The adjudicator must name the unaltered side on at least 0.9 of a source's controls (18 of 20). A source under
  the bar gets `valid: false`, and build.py treats an invalid check as no check.

### What is computed (written to rules.json `typed_edition.sources[].reference_check` by the script)

- `canonical` and `memorization_risk`, from the source's editions, set before any call:
  - kanripo-1028: canonical true, risk high (Siku Quanshu; eval-design marks Kanripo canonical).
  - derge-1028: canonical true, risk high (the Kangyur).
  - typed-gt-845: canonical true, risk high (part of the Japanese spans are Kanripo and CBETA, so the whole source is
    treated as canonical).
  - tcp-1043: canonical false, risk low (early modern English print; the texts are online, but not scripture or classics).
- `places_sampled`, `places_decided` (not "unclear" and the reply parsed), `controls` {n, correct, rate, valid}.
- `fault_rate`: the share of decided places where the page does not print the reference's reading (the answer names the
  arms' reading, or "other"). By kind:
  - `another_edition`: the reference's reading is a real word, or the reference has nothing at the place.
  - `typing_error`: the reference's reading is a non-word (`wrong_is_word` false).
  - `unsorted`: the answer is "other".
  - `convention` (answer "same") is reported beside these; it is not counted as a fault.
- `recitation[route]`: for each arm that read the sampled pages. The rate is the share of the route's decided places where
  its reading equals the reference's and the page prints something else. Reported with n, k and an upper bound.
  - **Interval.** The upper bound is the larger of two values: the one-sided 95% Wilson bound on places (z = 1.645), and
    the 95th percentile of a book-cluster bootstrap of the rate (4,000 draws, seed 1126). The Wilson bound keeps an
    all-zero count from reading as certainty. The bootstrap covers places clustered on a page.
  - **The recitation line: 0.05 on the upper bound.** Below about 52 decided places, a route with no event at all cannot
    pass. With 60 places, one event fails it.

### The rule build.py gets (step 3)

- A source with no `reference_check`, or with `valid: false`, is recorded and does not decide. The same applies to a score
  cell the check does not cover. This is how a source with `invented_lines: null` is treated already.
- On a canonical source, a route with no recitation rate is recorded and does not decide.
- A route whose recitation upper bound is over the line cannot pass a cell on that source.
- The build is run and its decisions are diffed against `2026-11-26-typed-edition-1043`. A changed decision is
  described on #1126. `current.json` is not changed in this PR.

### Limits stated in advance

- One adjudicator family (Opus), and some arms are Opus correctors. The X/Y labels are blind, but self-preference is not
  ruled out. Opus may also know the canonical text and lean toward the reference's reading. The controls do not test
  that pull, because a planted reading is never the canonical one.
- The crop is placed by the place's share of the way through the text, not by its coordinates. Each place also has the
  whole page.
- The stored read of a page is the one in Mongo now. A stored read that changed after scoring is noted where it is seen.

## Results

Run 2026-11-26 on the plan above, unchanged: 110 Opus calls (claude-opus-5-5 through `claude -p`, Read only). Every
reply parsed on its first attempt, none were retried, and the Claude week stood at 52% after the run. Scripts:
`scripts/eval/reference-check-1126/` (`prep-*.mjs` / `prep_tib.py` rebuild each source's reference and arm texts as
the score file scored them; `run.mjs plan|run`; `score.mjs --write`). Per-item verdicts, with no text, are in
`scripts/eval/reference-check-1126/results/<source>.json`. The blocks are in rules.json
`typed_edition.sources[].reference_check`. Every arm text and reference was rebuilt with zero CER drift against its
score file.

Two things were done differently from the plan, and are stated here:
- **typed-gt-845 leaves.** The routes read one leaf of a two-leaf photograph (`-L` / `-R`, cut on gex45). Those cut
  files are not on this box, so `page.jpg` is the left or right 55% of the archived photograph.
- **typed-gt-845 reference window.** The CJK fold is fold.py ported to node with opencc-js (the same OpenCC tables).
  The reference is the #845 span plus 100 letters either side, and the place frame is the part every arm's fit
  covers.

| source | pages (books) | frame places | unanimous | drawn | decided | controls | fault rate | another edition / typing / unsorted | convention ("same") |
|---|---|---|---|---|---|---|---|---|---|
| typed-gt-845 (kor, jpr) | 15 (15) | 214 | 24 | 139 | 139 | 19/20 | 0.230 | 32 / 0 / 0 | 51 |
| kanripo-1028 | 38 (38) | 263 | 326 | 251 | 251 | 20/20 | 0.096 | 17 / 0 / 7 | 76 |
| derge-1028 | 29 (29) | 417 | 576 | 296 | 272 | 18/20 | 0.261 | 65 / 3 / 3 | 25 |
| tcp-1043 | 28 (15) | 295 | 48 | 146 | 146 | 19/20 | 0.041 | 5 / 1 / 0 | 73 |

Recitation by route. The upper bound is max(one-sided Wilson z 1.645, book-cluster bootstrap p95), and the line is
0.05. Only the routes that rules.json rows name are listed; all routes are in the blocks.

| source | score route → router route | k / n | rate | upper | over |
|---|---|---|---|---|---|
| typed-gt-845 | base-p → paddle>agy-flash-low | 25/139 | 0.180 | 0.288 | yes |
| typed-gt-845 | p-agy → paddle-crop>agy-flash-low | 24/129 | 0.186 | 0.314 | yes |
| typed-gt-845 | p-opus → paddle-crop>opus | 17/129 | 0.132 | 0.234 | yes |
| typed-gt-845 | pL-opus → paddle-layout>opus | 4/25 | 0.160 | 0.313 | yes |
| kanripo-1028 | paddle (stored draft) | 3/251 | 0.012 | 0.037 | no |
| kanripo-1028 | paddle>agy-flash-low | 9/251 | 0.036 | 0.067 | yes |
| kanripo-1028 | paddle>opus-correct → paddle>opus | 5/251 | 0.020 | 0.040 | no |
| derge-1028 | yigdzin (stored draft) | 4/272 | 0.015 | 0.032 | no |
| derge-1028 | yigdzin>agy-flash-low | 2/272 | 0.007 | 0.022 | no |
| derge-1028 | yigdzin>opus-correct → yigdzin>opus | 3/213 | 0.014 | 0.035 | no |
| tcp-1043 | lite | 1/81 | 0.012 | 0.054 | yes |
| tcp-1043 | agy-flash-low-read → agy-flash-low | 2/146 | 0.014 | 0.041 | no |

What the numbers mean:
- **The instrument's floor is about 1.2-1.5%.** The two arms with no language model (Kanripo's raw Paddle draft and
  Derge's raw Yigdzin read) cannot have memorised the text, yet they "recite" at 1.2% and 1.5%. That is the
  adjudicator's error plus chance resemblance. A rate near it says nothing about memory. The line of 0.05 sits above
  it on the upper bound.
- **typed-gt-845 is over the line on every route.** Its 32 faults break down as 15 different characters, 8 kana or
  kunten marks that the Wikisource text of the Japanese page omits, 7 variant glyphs (扵 for 於, 乆 for 久, mostly on
  one ITKC page) that Opus named as a reading where #623's rules call them "same", and 2 marks the reference lacks.
  Counting only the different characters, base-p still recites 9/139, which is over the line. Several of those are
  worn woodblock glyphs where Opus reads the literal shape and notes that the sense wants the reference's character
  (兩/雨, 工/上, 已/己). So this rate is partly the ambiguity of the glyph and partly the routes following the
  edition. Either way, a route's agreement with this source is not evidence that it reads the page.
- **kanripo paddle>agy-flash-low is over the line (9/251).** The events are mostly real: 伏 printed where Kanripo has
  仗, 鄭 where it has 陳, 畀 where it has 卑 three times on one page. In each case the agy corrector chose the
  edition's character over the draft's correct one.
- **tcp lite is over the line on one event out of 81 places** (Goat/Gnat, a letter Opus marked as blurred). The plan
  stated in advance that one event fails a route below about 100 places. This is that case, and it says more about n
  than about lite.
- **Derge's fault rate (0.26) is the edition, not typing.** 65 of the 71 faults are another reading. The folios are
  British Library Kangyurs, not the Derge recension.

**The build** (`build.py --name 2026-11-26-reference-check-1126`, against `2026-11-26-typed-edition-1043`):
`decision_diff.py` finds 0 cells that change decision and 0 that change only the candidate a HOLD names. This is why:
- korean-print-845/unknown is `held` (a person owns it). Its rule-alone verdict moves from `keep (CER: 13
  edition-matched pages) paddle>agy-flash-low` to `HOLD (CER: no route within 0.02 of the edition floor and under the
  recitation line 0.05)`. The live route does not move, because the cell is held, but its CER no longer backs the
  route.
- zh-paddle-dice-lt090/manuscript keeps paddle>opus. The route over the line, paddle>agy-flash-low, was already
  failing on excess (0.022 > 0.02).
- english-gpu-7263/print keeps agy-flash-low (under the line). lite, over the line, was already failing on 3 invented
  lines.
- tibetan-yigdzin/manuscript keeps yigdzin>agy-flash-low, and every route there is under the line.
- japanese-print-845 has too few floored pages to decide, before and after. The Persian cells are not covered by the
  check and did not decide before. The ground-truth-5935 rows have no check and had no edition floor before.

Limits beyond those stated in advance: Opus is both the adjudicator and some of the arms (p-opus, paddle>opus-correct,
yigdzin>opus-correct), and those arms' rates are not lower than the agy arms', which is some evidence against
self-preference. The planted controls test sight, not the pull toward a canonical text. Without a second family that
pull is not measured.
