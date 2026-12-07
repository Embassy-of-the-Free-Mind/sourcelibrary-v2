---
stage: ocr
measure: accuracy
languages: [lzh, bo]
scripts: [Hani, Tibt]
canons: [chinese-classics, kanripo, derge-kangyur]
n_books: 69
n_pages: 69
verdict: "Measured error now decides two router cells. Chinese Siku manuscripts (Kanripo Dice < 0.90, 40 books): paddle>opus median 5.8% CER, 0.4 points over the page floor, no invented line; paddle>agy-flash-low 6.7%, 1.6 points over (upper bound 0.022, just over the 0.02 margin); raw Paddle 8.4%. Tibetan Kangyur manuscripts (29 folios, Derge): yigdzin>agy-flash-low 2.9% syllable error, 0.2 points over the floor, and yigdzin>opus 3.2%, no invented line on either. No live route moves."
status: informational
decision: "zh-paddle-dice-lt090/manuscript: HOLD (judge not valid: self-preference) -> keep paddle>opus by CER; tibetan-yigdzin/manuscript: switch to yigdzin>agy-flash-low, now by CER. current.json is unchanged and neither cell is bound in it; a release is a separate step. v3 #1028."
feeds: "route"
supersedes: []
superseded_by: null
issue: [1028, 1015]
router_evidence: [zh-paddle-dice-lt090, tibetan-yigdzin]
defect_rates: "none — measured CER against typed editions, not judged defects"
---
PRIOR ART: `2026-11-25-typed-gt-845.md` (the CER method and the invented-line rule, refined here);
`2026-10-06-typed-editions-ground-truth-chinese-pali-5935.md` (the Kanripo pages, windows and `bodyCer`, reused unchanged:
`scripts/eval/ground-truth-5935/lib.mjs`, `zh-skqs-5568-kanripo.mjs`); `2026-10-27-tibetan-router-30-6740.md` (the 30
Tibetan folios and `tib-derge.py`, reused); `scripts/eval/route-judge-6740/judge.mjs` `correct` and `packet` (the
correctors and the arm texts, unchanged). PR #1029 (#1015) put CER rows into the router; this run gives two of them what
they lacked: every on-menu route on the same pages, and an invented-line count.

## 2026-11-26 · Kanripo and Derge rows that decide (#1028)

**Why.** #1015 brought the Kanripo/CBETA (v2#5935) and Derge (tibetan-30) CER into the router, but they could not decide.
The Chinese rows had one arm a page, a raw Paddle read that is not a route on the menu. Neither source counted invented lines.

**What was done.** No paid API. agy on the subscription, Opus through `claude -p`, nothing written to any page.
- **Chinese** (`scripts/eval/typed-edition-1028/draw.mjs`). The frame is the 368 ground-truth-5935 Kanripo pages in the
  zh-paddle-dice-lt090 frame (own #5600 Dice < 0.90, Siku manuscripts, one page a book). Of these, 331 still serve the raw
  Paddle draft; 37 were since corrected by Opus and were left out. The draw is seeded (sha256 of `kanripo-1028:` + book id)
  and takes the first 40 books.
  - **Routes.** `paddle>agy-flash-low`: agy gemini-3.8-flash-low through `cli-ocr.mjs` correct mode, 40 calls.
    `paddle>opus`: Opus through `correct.mjs`. Both are run by `judge.mjs correct`, the router tests' own correctors.
    The stored draft is the third arm.
  - **The agy template.** `fc-prompt.mjs` now refuses to build it: the live OCR prompt changed since the Opus arm (hash
    cba8ad8d3c4b1bc4). The 2026-10-28 router-test template was used instead (sha256 0601ef30e816f7a7), which is the
    template behind the cell's judged agy evidence. This refusal also stops any lane that rebuilds the template
    (`cli-ocr-lane.mjs`).
  - **Scoring** (`score-zh.mjs`). Each page is scored against the window ground-truth-5935 used: the page's Kanripo pb page
    with one pb page either side, folded, and the same `bodyCer`. Raw Paddle reproduces its 5935 CER on all 40 pages.
- **Tibetan.** The 30 router folios of tibetan-30, less one whose stored Yigdzin draft was overwritten since, leave 29.
  Both correctors were re-run with the #6560 CORR prompt. The earlier reads were not kept on this box. Opus covers 22
  folios: this box's Claude account reached its 85% weekly stop. Scoring (`score_tib.py`) is 1 - syllable identity
  against the Derge window (imgnum ±2), as tib-derge.py. Yigdzin reproduces its tibetan-30 identity on 29/29 folios.
- **Invented line.** typed-gt-845's rule is a read line of 6 or more letters whose best fit in the matched span ±200 letters
  has CER of 0.5 or more. This run adds a test: the line also counts as invented only when fewer than half of its letters
  are in that span at all. The test was added after the rule flagged agy on a 佩文韻府-style dictionary page (350c09).
  Opening the image showed why: the 對語 column prints its terms in two tiers. agy read them row by row and Kanripo types
  them column by column, so the line is real text in another order. With the test, agy's 4 flagged lines (2 pages) and
  the 1 line all three routes shared (1f051b) drop out. Raw Paddle keeps 2: the 版心 title (御定…) misread into the body
  (卸定朔府治史). That text is on the page, but in the margin, which Kanripo does not type. On Tibetan the test changes
  one Yigdzin line and no route's count.

## Results

`scripts/eval/route-judge-6740/results/typed-edition-1028/scores-{zh,tib}.json`. Excess = CER minus the page's floor
(the lowest CER any arm reached on it); upper = 90% book-bootstrap bound of the mean excess (build.py `cer_rows`).

| cell | route | pages | median CER | mean | excess (upper) | pages > 10% | best on page | invented |
|---|---|---|---|---|---|---|---|---|
| zh-paddle-dice-lt090/manuscript | paddle (stored) | 40 | 8.4% | 10.7% | 0.041 (0.051) | 16 | 7 | 2 (margin title) |
| | paddle>agy-flash-low | 40 | 6.7% | 8.3% | 0.016 (**0.022**) | 12 | 20 | 0 |
| | paddle>opus | 40 | 5.8% | 7.1% | 0.004 (0.006) | 7 | 28 | 0 |
| tibetan-yigdzin/manuscript | yigdzin (stored) | 29 | 5.5% | 5.6% | 0.025 (0.030) | 0 | 1 | 0 |
| | yigdzin>agy-flash-low | 29 | 2.9% | 3.3% | 0.002 (0.003) | 0 | 20 | 0 |
| | yigdzin>opus | 22 | 3.2% | 3.5% | 0.005 (0.007) | 0 | 13 | 0 |

The Chinese floor is high (median 5.5% for the best arm on a page). These are the frame's hardest pages, Dice < 0.90 by
construction. 5935's by-eye floor review found 40% of the differences on its worst pages to be Kanripo's: variant
glyphs, gaiji it drops, and 丨 ditto marks on dictionary pages.

## Re-gate (build.py, table `2026-11-26-typed-edition-1028`, against `2026-11-25-typed-edition-1015`)

| cell | before | after | why |
|---|---|---|---|
| zh-paddle-dice-lt090/manuscript | HOLD (judge not valid: self-preference), runs paddle>opus | **keep paddle>opus** (CER) | only paddle>opus is within 0.02 of the floor; agy fails at 0.022. At margin 0.03 agy would be picked |
| tibetan-yigdzin/manuscript | switch to yigdzin>agy-flash-low (judge verdicts) | switch to yigdzin>agy-flash-low (**CER**) | agy 0.003 and Opus 0.007 both pass; agy is picked before Opus. At margin 0.03 the raw Yigdzin read (0.030) would pass and be picked |

No other row moves. current.json (2026-11-01-validated-7263) binds neither cell, so production does not change. The
Chinese Siku pages are read by the Paddle lane on fixed book lists, and the Tibetan ones by the Yigdzin pass.

## Not done

- **CBETA.** The 22 Chan books are now Paddle-read: 4,697 pages, where 5935 scored Flash-Lite and 3 Flash. 5935's
  neighbour-span fit (`/root/cbeta-5566`, fit.json) is not on this box. So the zh-lite and chinese-flash3 CBETA rows stay
  one-arm records. Scoring the Paddle routes there needs the fit rebuilt from the CBETA XML (follow-up issue).
- 7 Tibetan folios have no Opus read (weekly stop). The yigdzin>opus row has 22 pages, above min_pages.

## Limits

- One page a book. These are the Kanripo frame's worst-screened pages, not the cell's average page.
- The margin decides the Chinese pick: agy's upper bound (0.022) is 0.002 over it.
- The invented-line test was added after seeing one page. It can only lower a count, and on these pages it removed only
  lines whose letters are in the edition.
- Opus correct.mjs and the agy template are the router-test versions, not the current live OCR prompt (see above).
- Reviewers: none beyond my own look at the 350c09 image.
