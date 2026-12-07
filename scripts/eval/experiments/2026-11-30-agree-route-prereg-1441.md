---
stage: ocr
measure: [judged, agreement]
languages: [la]
scripts: [Latn]
canons: []
n_books: null
n_pages: null
verdict: "Pre-registration, written before any read: does agreement between the stored 3 Flash read and two GPU drafts (PERO, OvisOCR3) route latin-flash3/print pages? Fit a threshold on one half, test it on the other, stop rule from #1441."
status: informational
decision: "Nothing wired. The result goes in its own record."
feeds: route
superseded_by: null
issue: [1441]
router_evidence: "none — pre-registration, no verdict yet"
defect_rates: "none — nothing judged yet"
---
## 2026-11-30 · Agreement routing on latin-flash3 print: pre-registration (#1441)

PRIOR ART: `2026-11-17-paddle-self-agree-print-6871.md` (self-agreement, one engine two settings, a FIXED 5% threshold:
48% flagged, FAIL). This test differs as #1441 says: three reads from three different engines, and the threshold is
FITTED on Opus verdicts on one half and TESTED on the other. Its lesson taken here: a letter-sequence distance counts
block order (running heads, marginalia, columns) as disagreement, so an order-insensitive score is one of the candidates,
and the candidates and the fitting rule are fixed below, before any read. The instrument is the paired-arm-judge recipe
(`scripts/eval/route-judge-6740/judge.mjs` prompt and verdict files, `paired-arm.mjs check/score`).

Code: `scripts/eval/agree-route-1441/`. Results: `scripts/eval/route-judge-6740/results/agree-route-1441/`.

### 1. Draw

- Frame: visible Latin books (`language` ^Latin), `pages_count > 0`, no `pipeline_auto.hold`, status not `held`, not an
  unsplit spread (`pipeline-hold.mjs` NOT_UNSPLIT_SPREAD: routing.md rule 4), with a usable year (`year`, else the first
  4-digit number in `published`); **no book whose id appears in any committed file under `scripts/eval/`** (every eval
  panel, sample and result: the pages are independent of every earlier test).
- Page: interior, page_number > 0, stored `ocr.model` a 3 Flash model (judge.mjs FLASH3), `ocr.data` ≥ 300 characters,
  not `<script>handwritten`, not translation-withheld, not a skip page type, script type **print** by
  `router-next-7263/script-type.mjs` (the router's own cell split). One page per book: the first such page in a seeded
  order (sha256 of `agree-1441` + page id).
- Books in a seeded order (sha256 of `agree-1441` + book id); strata **pre-1600** (year < 1600) and **1600+**, 100 books
  each (fewer if the frame runs out; the count is reported).
- **Halves:** within each stratum, books alternate FIT / TEST in the seeded order of sha256(`agree-1441-half` + book id):
  50 + 50 per stratum. Nothing measured on TEST pages is looked at before the threshold is fixed on FIT pages.
- The stored text is frozen at the draw (text and its sha256 written to the sample); a page whose stored text changes
  before judging keeps the frozen text.

### 2. Reads (arms)

- **A, `3flash`:** the stored read. No call.
- **B, `pero`:** `scripts/batch/pero-draft.py` (pero_eu_cz_print_newspapers_2022-09-26), on the same image the judge
  sees (`page-image-url.mjs` getPageSource), GPU config on gex45 if the card is free, else the CPU config.
- **C, `ovis`:** OvisOCR3 (`ATH-MaaS/OvisOCR3`, Apache-2.0, checked on the model card 2026-11-30; revision pinned in the
  run record), its `plain_ocr` prompt, temperature 0, max 8,192 tokens, `max_pixels` 2880², vLLM on gex45 in the
  GPU queue, `--gpu-memory-utilization` ≤ 0.6. A page whose generation hits the token limit keeps its text and is counted.

### 3. Agreement scores (fixed now)

Each text: XML/HTML tags and markdown symbols removed, then `foldLatin` (`typed-refs-6012/lib.mjs`: lower case, letters
only, ſ/s, u/v, i/j, y/i, w/uu folded). `d(x, y)` = Levenshtein(fold x, fold y) / max(|fold x|, |fold y|, 1).
`b(x, y)` = 1 − (multiset overlap of letter trigrams) / max(trigram count of x, of y), the order-insensitive variant.
An empty read (0 letters) has d = 1 against any read.

Four candidate scores; a page **agrees** when its score is BELOW the threshold:
- **S1** = mean(d_AB, d_AC, d_BC) (the issue's mean)
- **S2** = mean(d_AB, d_AC) (the served read against both drafts)
- **S3** = min(d_AB, d_AC) (the served read against the nearer draft)
- **S4** = mean(b_AB, b_AC, b_BC) (S1, order-insensitive)

### 4. Judge

Opus 5.5 through `claude -p`, judge.mjs `judgePrompt` verbatim, one output per call, the page image attached, blind: the
packet carries opaque ids, no arm name, no agreement score. Items:
- **A on every drawn page** (the outcome the route decision rests on).
- **B and C on 60 pages** (30 FIT, 30 TEST, 15 per stratum per half, the first in the half's seeded order), for the
  draft comparison. Paired: the same 60 pages for both drafts and A.
- Controls (recipe R3/R4): a wrong-page control per arm (the arm's text judged against another drawn page's image),
  and 6 repeats of A items (same text judged twice) for the noise floor.

Outcome per page and arm: accept; wrong_text and misleads defects per 1,000 words (judge.mjs word count of the candidate);
**invented** = any `wrong_text` defect of class O1, O2, O3 or O4 (text not on the page, another text, repetition).

### 5. Fitting the threshold (FIT half only)

The bar is the cell's bar in today's `defect-rates.json` / latest build: the live `3flash>opus` is not rated, so the bar
is the best rated route, **pero>agy-flash-low@4: wrong text 0.46 per 1,000 words (posterior mean), accept 43/46**.
A set of agreeing pages **meets the bar** when (simple ratios, A's verdicts): wrong text per 1,000 words ≤ 0.46 + 0.15
= **0.61**; accept rate ≥ 0.93 − 0.05 = **0.885**; **no invented** defect.

For each candidate S, thresholds are the FIT-half quantiles that flag 10%, 15%, 20%, 25%, 30%, 35% and 40% of FIT
pages. The pick: the (S, t) with the **lowest flag rate** whose agreeing FIT pages meet the bar; ties broken by lower
weighted cost (misleads + 3 × wrong text per 1,000 words among agreeing pages), then S1 > S2 > S3 > S4. If no (S, t) up
to 40% meets the bar, the pick is the 40% threshold of the S with the lowest weighted cost among agreeing FIT pages, and
it is still tested (the result will then almost surely be FAIL; reported as such).

### 6. Test and stop rule (TEST half, the fitted S and t, applied as a fixed number)

Reported: flag rate; on agreeing vs disagreeing pages, accept k/n and wrong-text pages k/n (Wilson 95%; one page per
book), misleads and wrong text per 1,000 words (book-bootstrap 95%), invented lines among agreeing pages; the same per
stratum (descriptive). Also on the FIT half, labelled as in-sample.

**PASS** only if, on TEST: flag rate ≤ 40%, AND agreeing pages meet the bar above (wrong text ≤ 0.61 per 1,000 words,
accept ≥ 0.885, no invented defect). Otherwise **dead for Latin** (#1441's stop rule: no threshold flags ≤ 40% and
leaves the agreeing pages within the bar with no invented lines).

Also judged by the recipe: the wrong-page controls must fail (accept false); an arm whose control is accepted is
reported and not used. A difference inside the repeat noise floor is not a difference.

### 7. Draft quality (secondary)

On the 60 paired pages: accept k/n, wrong text and misleads per 1,000 words for PERO, OvisOCR3 and 3flash; PERO vs
OvisOCR3 by sign test on accept. Where a typed edition exists for a latin-flash3 print page: the TCP-aligned Latin pages
of #1043 (`typed-refs-1043/results/aligned-pages.jsonl.gz`) whose stored read is still 3 Flash get B and C reads too, and
`typed-refs-1043/score.mjs` gives each arm's folded CER against the typed page, and agreement against CER is reported
(Spearman). Those books are outside the judged draw (they are in an eval file), are fewer than 10, and do not decide.

### 8. Moves

- PASS: add an `agree-gate` route to `rules.json` for `latin-flash3` (agreeing pages served from the stored read or
  corrected by agy; the rest go to `3flash>Opus`), with this run's TEST-half verdicts as its evidence, and let the
  nightly rebuild decide it.
- FAIL: no rules.json change.
- Either way, the Opus verdicts on A (the stored, served text) are recorded through `recordPageVerdicts()` under method
  `agree-route-1441` (the brief's check); draft verdicts (B, C) are not, since that text is not served.
- OvisOCR3 earns a row in routing.md's GPU draft table only if it is at least as good as PERO on the 60 paired pages
  (accept not lower by more than the noise floor, wrong text not higher).

### 9. Cost

Opus ≈ 200 + 120 + 9 calls on the subscription (~$0.5–4 at the issue's $1.65–11 per 1K pages, priced); GPU on gex45
through the queue; no paid API. Ceiling $10 priced: stop and comment on #1441 before passing it.
