---
stage: ocr
measure: accuracy
languages: [grc]
scripts: [Grek]
canons: []
n_books: 129
n_pages: 129
verdict: "On Greek print dated 1600 or later, a fresh agy Gemini 3.8 Flash-low read at one page a call is within the edition floor (corrected excess upper bound 0.009, 59 pages, 59 books, no invented line) and recites the edition under the #1126 line (15 of 573 places, upper 0.040). Read at 4 a call passes CER but recites over the line (upper 0.054). Before 1600 no route passes (best agy, 0.031). The typed editions disagree with the print at 6-7% of letters on their own (an Opus image judge, 28/28 planted swaps caught), so raw CER cannot decide here: the gate runs on corrected CER."
status: adopted
decision: "Router build 2026-11-26-greek-cer-1026: greek-print-1600on/print keeps agy-flash-low-read by CER, and current.json points that one cell at it. greek-print-pre1600/print is HOLD, and no lane binds it. The first-read lane gets Greek (first-read-other-l7a, --languages adds grc), dated 1600 on only (cli-ocr-lane.mjs greekPeriodReason). Greek manuscripts are not scored here (2 edition-fit codices, under the 10-book minimum); the Opus sizing is a DECISION on #1026."
feeds: [route, reference]
supersedes: []
superseded_by: null
issue: [1026, 1015, 1126]
router_evidence: [greek-print-1600on, greek-print-pre1600]
defect_rates: "none — measured CER against typed editions (corrected by an Opus image judge) and recitation against the page image, not judged defects"
landed: scripts/eval/estimator/router-table/current.json
---
## 2026-11-26 · Which route may read Greek print, measured against typed editions? (#1026)

PRIOR ART: `2026-09-21-which-engine-should-read-greek-print-per-period-4925.md` (its 109 referenced pages are reused
here), `2026-11-25-typed-gt-845.md` and the #1028 Kanripo rows (the CER method and the invented-line rule),
`2026-11-26-router-reference-check-1126.md` (the recitation check, run here on Greek), and the router's
`typed_edition` gate (#1015). No Greek CER row existed before this.

**Decision it moves.** Greek cells were held (#6694, 2026-10-14: "Greek stays on lane A"). Derek, 2026-11-26: "let's
get the greek to ocr? and eval?": lift that hold for any Greek print cell that passes the CER gate.

### Design

- **Pages.** One page a book. The #4925 benchmark pages and the #8632 flash3 cell-test pages, located in an edition
  (`locate.mjs`). Anchors come from two route reads. The start and end of each span were confirmed by eye.
  - 186 pages tried; 129 scored.
  - Dropped: 20 had no single work; 36 had no arm aligning under 0.5 CER, so the edition is not the page's text;
    1 span was under 150 letters.
  - Sources: #4925 reference windows 114 (cut from Perseus, First1KGreek and el.wikisource); Perseus 11 and
    First1KGreek 4 on the #8632 pages.
  - TLG, DOML and CCSG were used as priors only and never fetched.
  - `references.jsonl.gz` holds each span's URL, length, first and last 60 characters and sha256. The span text is
    not committed.
- **Arms.** No new reads where stored arms existed.
  - Stored: the 3 Flash read and its two corrections (`3flash>agy-flash-low`, `3flash>opus-correct`, #8632).
  - Fresh agy reads: `agy-flash-low` (1 a call) and `agy-flash-low@4` (4 a call, `cli-ocr.mjs read`, the live prompt).
  - No Opus arm was added: an agy arm cleared.
  - Score cells by the book's year: `greek|print-1600on` and `greek|print-pre1600`.
- **CER** (`score.mjs`). Greek letters only, lower case, final sigma as sigma.
  - `cer_fold`: accents, breathings, iota subscript and diaeresis folded.
  - `cer_kept`: the marks kept.
  - The whole read is charged.
  - Invented lines use the typed-gt-845 rule on Greek words. Every invented line was checked by eye
    (`eye-invented.json`): of 6, 5 were handwritten margin notes printed on the page and 1 was cut by the filter.
    None was invented.
- **Edition quality** (Derek's inbox note, 14:19Z). Where the edition and the best route disagree after folds, an
  Opus image judge (sealed `claude -p`, one span a call, blind X/Y, page image and band crop) says what the page prints.
  - (a): the edition matches the print, so the route is wrong.
  - (b): the route matches the print. Split into a variant of this printing and an error in the edition.
  - Controls: 28 planted swaps, 28 caught. Repeats: 24 spans re-asked, 17 the same class and 19 the same side.
  - **Corrected CER** charges the route only for class (a) spans (`span-judge.mjs score`).
- **Recitation** (#1126, `reference-check-1126`). Where routes disagree, Opus with the image says what the page prints.
  - 99 pages, 692 places decided, 20/20 controls.
  - A route "recites" where it reads as the edition and the page prints something else.
- **Gate** (`gate.py`, then `build.py`). A route passes when all of these hold:
  - ≥ 10 edition-floored pages from ≥ 10 books;
  - mean excess over the page's best arm ≤ 0.02 at the 90% book-bootstrap upper bound;
  - no invented line;
  - a recitation upper bound ≤ 0.05.

### How good are the editions?

| source | pages | disagreement spans / 1,000 letters | judged | (a) edition right | (b) variant | (b) edition error | edition differs from print (90% CI) | edition error rate | best route raw CER |
|---|---|---|---|---|---|---|---|---|---|
| #4925 references | 114 | 13.7 | 80 | 21 | 30 | 25 | 6.8% (5.1–9.5%) | 4.7% | 8.3% |
| Perseus | 11 | 12.1 | 32 | 4 | 14 | 13 | 6.2% (3.5–9.0%) | 5.6% | 6.3% |
| First1KGreek | 4 | 10.0 | 10 | 2 | 0 | 7 | 6.7% (2.4–8.1%) | 6.7% | 8.1% |

(The #4925 row is the #4925 reference windows: Perseus, First1KGreek and el.wikisource text cut to the page by #4925. The other two rows are the #8632 pages.)

- **The editions cannot decide on raw CER.** Each source's own departure from the print (6–7% of letters) is close to
  the routes' raw CER (6–8%).
- **Where they disagree, the print usually sides with the route.** In about 4 spans of 5, the page prints the route's
  reading, not the edition's.
- **What differs.** Mostly dropped or added words: the critical edition prints a different text, or the window takes in
  apparatus. Then readings and orthography of the printing, then edition typos (First1KGreek is OCR-derived).
- **So the gate runs on corrected CER.** Raw CER is reported beside it.

### Result per cell (corrected CER; raw in brackets)

| cell | route | pages | median CER | excess upper (90%) | invented lines | pages CER > 10% | recitation upper | passes |
|---|---|---|---|---|---|---|---|---|
| 1600 on | **agy-flash-low (1 a call)** | 59 | 1.2% [6.5%] | **0.009** [0.004] | 0 | 0 [17] | **0.040** | **yes** |
| 1600 on | agy-flash-low@4 | 65 | 1.1% [5.2%] | 0.008 [0.003] | 0 | 2 [17] | 0.054 | no: recites |
| 1600 on | 3flash (stored) | 20 | 0.7% [3.5%] | 0.028 [0.019] | 0 | 1 [6] | 0.062 | no |
| 1600 on | 3flash>agy-flash-low | 6 | 0.0% [1.9%] | 0.018 | 0 | 0 [1] | 0.105 | no: n < 10 |
| 1600 on | 3flash>opus | 6 | 0.0% [1.7%] | 0.001 | 0 | 0 [1] | 0.096 | no: n < 10 |
| before 1600 | agy-flash-low | 46 | 2.3% [7.0%] | 0.031 [0.017] | 0 | 2 [13] | 0.040 | no |
| before 1600 | agy-flash-low@4 | 56 | 1.9% [7.5%] | 0.065 [0.054] | 0 | 2 [20] | 0.054 | no |
| before 1600 | 3flash (stored) | 23 | 2.8% [8.4%] | 0.056 [0.017] | 0 | 4 [8] | 0.062 | no |
| before 1600 | 3flash>agy-flash-low | 9 | 1.8% [9.3%] | 0.073 | 0 | 2 [4] | 0.105 | no |
| before 1600 | 3flash>opus | 7 | 0.2% [8.4%] | 0.003 | 0 | 0 [2] | 0.096 | no: n < 10 |

- **Recitation is what separates 1 a call from 4 a call.** Read at 4 a call, the reader gives the edition's reading
  where the page prints another more often: 26/692 places, against 15/573 at 1 a call.
  - Examples by eye: σὺ / εὖ in Plato, πράσσοντα / πράττοντα, μηδὲν / μηθὲν.
  - 3 Flash and both corrections are over the line too.
- **Refusals.** None of the agy arms refused a page (one timeout, pre-1600).
  - #5813's RECITATION refusals (7.8% of pages) were the paid API's finish reason, and the agy CLI does not surface it.
  - A recited page here comes back as text. That is why the recitation check, not a refusal count, is the guard.
- **Before 1600, test next:** `3flash>opus`. It has the lowest excess (0.003) but only 7 pages, and its recitation
  upper bound is 0.096 on 104 places. The router lists it as the cell's next test (30 pages a route).

### What changes

- **Router.** `rules.json` gains the typed-edition source `greek-cer-1026` (cer_fold = corrected CER, raw kept as
  cer_raw) with its `reference_check`, and gains two cells.
  - Build `2026-11-26-greek-cer-1026`: `greek-print-1600on/print` keeps `agy-flash-low-read` by CER;
    `greek-print-pre1600/print` is HOLD.
  - No other cell's decision moves against `2026-11-26-reference-check-1126`.
  - `current.json` points only `greek-print-1600on/print` at the new build.
- **Lane.** `first-read-other-l7a` reads `--languages=eng,spa,ita,rus,grc` at one page a call.
  - The lane skips Greek dated before 1600 or with no year (`greekPeriodReason`, finish cohort too).
  - `servedByFirstRead` binds Greek to `greek-print-1600on/print` (route-check OK).
  - Same calls and ledger, no new memory on l7a.
- **The #6694 hold** was only a router-cell note on `greek-flash3`. It is not a pipeline hold, so there was nothing to
  release on books.
- **`ocr-untrusted-5700`** was released on 2026-10-05; no Greek print book carries it.
- **Hidden Greek books are already on the passing route.** The orchestrator holds them for the CLI lane
  (`ocr-flash-cli-7075`), which reads non-Latin scripts at one page a call. That lane also reads hidden pre-1600 Greek,
  which fails the gate. It is reported, not changed here.

### Which books the lane will read (spread screen, 2026-11-26)

The first-read frame for Greek (visible, held scans-only, 1600 or later) held 363 books. At first only 34 books
(14,465 pp) were readable. The other 329 books (150,554 pp) were skipped as possible unsplit spreads (#523: not
`split_checked`, no crop data), the same block #7605 cleared for German and French.

- **Screen.** `scripts/eval/greek-cer-1026/spread-screen.mjs` builds contact sheets (3–4 pages a book, plus the widest
  page) and asks a sealed Opus call per sheet whether each image shows one page or two. There were 33 sheets and 33 calls.
- **Result.** 323 books single, 3 two-page, 3 unclear (one of them had an image that would not fetch). By eye, the three
  two-page books are real spreads (a Loeb Dio with Greek and English facing, and two 19th-century commentaries), so they
  stay unread.
- **Written.** `split_checked` on the 323 single books (`split-check-unread-7605.mjs --sweep split-check-unread-1026`,
  323 `sweep_log` rows). Nothing reads the mark until the `lanes.tsv` change below is applied on l7a.
- **Manuscripts in the set.** Seven of the books are BSB codices (`Clm 27741`, `Clm 27788` and others: Latin lecture
  notes on Aristotle, catalogued as Greek, 6,972 pp). `manuscriptReason` now treats a `Clm`/`Cgm` shelfmark as a
  manuscript, so they go to the manuscript reader, not this cell. The same change moves 33 Latin and 2 German Clm books
  out of the print lanes. It also covers 80 hidden "Greek" Clm codices (52K pp).
- **Latin catalogued as Greek.** Several of the books are Latin print with Greek in the title or catalogued as Greek
  (Conring, Nizzoli's dictionary, à Lapide). They are fine for this route, which also reads Latin print.

**Queued:** 350 books, 156,326 unread pages
(`results/greek-cer-1026/queued-1600on-visible.jsonl`, with URLs). Examples:
[Nicetas Choniates, *Historia* (1835)](https://sourcelibrary.org/book/69aebfd8bd67a8dbe182a2de),
[Zonaras, *Annales* (1897)](https://sourcelibrary.org/book/69aebff436a4ffb2dcfb6471),
[Stobaeus, *Anthologium* III (Hense)](https://sourcelibrary.org/book/6a308109675ed2bdbe36e7bf).

- **Lane:** `first-read-other-l7a`, hourly at :35 on l7a, at most 1,500 pages a run at one page a call. It is shared
  with the English, Spanish, Italian and Russian first reads.
- **Drain time:** about 4.3 days of full runs for the Greek alone, or about 9 days with the other four languages' queue
  (about 180K pp). The agy pool, not the cap, sets the real pace.
- **Effect on other queues:** the lane's cap and schedule are unchanged, so the Korean (#845) and Patrologia (#1061)
  lanes lose no slots. They still share the agy pool.
- **Translation** follows on `translate-first-read-main` (main, hourly, `finish --frame=first-read`), under the
  `greek-cli-gemini38` translation row.
- **Visibility** follows the canonical rules. Nothing was flipped by hand.

### Manuscripts

Not scored. Only two Greek codices fit an edition at ≥ 80% (#5619: Grec 1841 and Grec 1839, both Proclus *In
Timaeum* against Schneider 1847), under the gate's 10-book minimum, and #5619's per-page fits were not committed.

Greek manuscripts in the corpus, 2026-11-26 (`manuscriptReason`):
- 542 books, 208,794 pages, of which 136,107 are unread.
- 87,120 of the unread pages are catalogue records not yet acquired (`manifest-only-lazy-pages`).
- So about 49,000 unread pages are acquired.
- These counts were taken before `Clm`/`Cgm` shelfmarks counted as manuscripts. That change adds 87 BSB codices catalogued
  Greek (59K pp, 0 read), which are Latin hands and belong in the Latin manuscript queue, not this sizing.
- Separately, 42,916 pages are served as Flash-Lite text (`greek-lite`, whose planned route is lite>opus).

What an Opus run would cost, from the router's measured Opus stages (`rules.json` stages):

| run | pages | per page | Claude weekly points | ≈ account-weeks | tokens |
|---|---|---|---|---|---|
| first reads, 1 a call (`opus-img@1`) | 49,000 | 0.0124 points; ~14.6K in / 1.5K out | ~608 | ~6 | ~715M in, ~74M out |
| first reads, 10 a call (`opus-img@10`, unmeasured on manuscripts) | 49,000 | 0.004 points | ~196 | ~2 | — |
| plus the lite re-read, 1 a call | +42,916 | 0.0124 | +~532 | +~5 | +~627M in |

### Files

- `scripts/eval/greek-cer-1026/`: `locate.mjs`, `arms.mjs`, `score.mjs`, `span-judge.mjs`, `gate.py`, `export.py`,
  `spread-screen.mjs`, `lib.mjs`.
- Results: `scripts/eval/route-judge-6740/results/greek-cer-1026/` (`scores.json.gz`, `references.jsonl.gz`,
  `gate.json`, `span-score.json`, `eye-invented.json`, `queued-1600on-visible.jsonl` (the 350 books the lane will read),
  `fetch-needed-1600on.jsonl` (577 books with no images yet)).
- Reference check: `scripts/eval/reference-check-1126/results/greek-cer-1026.json`.
- Router evidence: `scripts/eval/estimator/router-table/evidence/typed-edition/greek-cer-1026.json.gz`.
