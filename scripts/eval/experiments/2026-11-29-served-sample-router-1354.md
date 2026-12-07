---
stage: ocr
measure: judged
languages: [la, de, el, he, ar, sa, ko, it, ru, es, zh, fr, bo]
scripts: [Latn, Grek, Hebr, Arab, Deva, Hang, Hani, Cyrl, Tibt]
canons: []
n_books: 1693
n_pages: 15497
verdict: "Served pages of 3,524 paired-fifths checks (Opus against the image) now reach the router through the verdict store: route-evidence.mjs gives each served page's OCR verdict the cell and route that wrote its text, and 17,402 of 27,860 served OCR verdicts map (15,497 once the same text judged twice is one page, 65 routes in 49 cell variants). Rated as the decision rates (severity-weighted defects per 1,000 words), but in defect-rates.json served_sample, never in cells: with the source added, the deciding rows are byte-identical and no decision, route or binding moves (build diffed row by row). The live route fails the hard floor on served pages in 16 cell variants, now hold: served-sample (the three Greek 3 Flash variants, and Flash-Lite in Greek, Sanskrit, Zh, Arabic, Korean, Spanish and MHG manuscripts and in Zh, Arabic, Italian, Korean, Russian and MHG print). One live route no paired test rated gets a served rate: sanskrit-lite/manuscript lite."
status: adopted
decision: "route-evidence.mjs ingest writes served_router on served OCR verdicts; export writes them to served-rows.jsonl.gz and defect-rate.py --served-rows rates them as defect-rates.json served_sample; build.py attach_served shows them per route in defects per 1K after every decision and may only add hold: served-sample. current.json is not moved; the nightly rebuild carries the column once the ingest has run."
feeds: "route"
landed: scripts/eval/route-evidence.mjs
supersedes: []
superseded_by: null
issue: [1354, 380]
router_evidence: [latin-flash3, latin-lite, greek-flash3, german-flash3, hebrew-flash3, arabic-flash3, sanskrit-lite, latin-blank, german-blank]
defect_rates: scripts/eval/route-judge-6740/results/served-sample-1354-2026-11-29/defect-rates.json
---
## 2026-11-29 · Served-page reviews as router evidence, for the live route only (#1354)

PRIOR ART: scripts/eval/route-evidence.mjs (#8283) already copied book_checks QA verdicts into lane_judge_verdicts and
fed defect-rates.json; this extends it instead of adding a script (#1354 comment 7258278661). Its LANES-based mapping
reuses lane-judge-sampler.mjs's lane table, so a served page goes to the cell and route the nightly judge credits.
scripts/eval/error-zoo/pooled-defects.py reads the same book_checks rows by language and half-century for /quality.

**Question.** The router decides from paired tests; the served-page checks judge the text readers get. Credited to the
route that wrote each page, do they tell the router anything, in the router's own unit?

**Why paired-fifths-check was never in the store.** `methodsWithoutSeverity` skipped the whole method for 9 of its
34,507 notes: 8 `minor` pages with no defects (at most cosmetic ones missing, which no rate weighs) and 1 serious page
whose only finding was a page break, recorded in page_findings and not in the defects. Breaks are now merged into a
note's defects as wrong_text of their class (wrong_leaf I1, carry_over I4, omission O5) where the defects lack that
class on that layer; this also adds about 660 OCR-stage breaks the defects never carried (291 wrong leaf, 63 carry-over, 308 omission). And a
check that read both stages gave one verdict a page under the translation hash with both layers' defects: it now gives
two, the transcription's (OCR hash, transcription-layer defects, accept = no OCR-stage finding) and the English's.

**Method.** A served page (exposure `served` at check time) whose check was read by Opus gets `served_router`: the
writer of the text the check read (servedCell: the lane stamp while the OCR is still that text, else the check-time
model; Flash-Lite and 3 Flash name their frame by the book's language). Export sends those rows to their own file;
defect-rate.py rates them with the cells' pooled priors. Unpaired (one route a page, books chosen by the check queue:
reads x risk, a 10% uniform stratum), so build.py only shows them.

**Result.** Top 15 routes by served pages (weighted = misleads x 0.625 + 3 x wrong text x 0.8, per 1,000 words,
posterior means; paired = the deciding cells' rate for the same route):

| cell | route | role | served weighted / 1K | misleads / wrong text | invented / wrong leaf | pages (books) | paired weighted / 1K | paired accept |
|---|---|---|---|---|---|---|---|---|
| latin-flash3/unknown | 3flash | — | 7.00 | 3.41 / 2.03 | 136 | 2131 (218) | 7.30 | 46/66 |
| latin-flash3/print | 3flash | — | 3.06 | 1.76 / 0.81 | 73 | 1929 (272) | 7.50 | 60/78 |
| greek-flash3/unknown | 3flash | live | 17.64 | 6.04 / 5.78 | 342 | 968 (99) | 18.05 | 16/40 |
| german-flash3/unknown | 3flash | — | 3.56 | 2.32 / 0.88 | 37 | 814 (84) | — | 8/8 |
| latin-lite/print | lite | — | 10.29 | 4.03 / 3.24 | 39 | 808 (157) | 11.16 | 537/879 |
| greek-flash3/print | 3flash | live | 5.62 | 3.16 / 1.52 | 45 | 666 (77) | 17.00 | 19/40 |
| latin-flash3/manuscript | 3flash | — | 18.51 | 6.84 / 5.93 | 208 | 633 (99) | 26.98 | 4/21 |
| arabic-flash3/manuscript | 3flash | — | 16.97 | 9.36 / 4.63 | 156 | 562 (67) | 28.30 | 0/2 |
| german-flash3/print | 3flash | — | 3.34 | 1.30 / 1.05 | 27 | 542 (82) | 1.96 | 21/22 |
| hebrew-flash3/unknown | 3flash | — | 26.60 | 7.61 / 9.10 | 309 | 527 (54) | 39.92 | 6/22 |
| german-lite/print | lite | — | 4.90 | 2.47 / 1.40 | 23 | 492 (73) | 6.03 | 340/497 |
| sanskrit-lite/print | lite | live/bound | 23.93 | 15.26 / 5.99 | 8 | 416 (50) | — | 42/250 |
| latin-blank/print | agy-flash-low@4-written | — | 2.03 | 1.19 / 0.53 | 5 | 414 (73) | 10.94 | 29/60 |
| latin-lite/manuscript | lite | — | 20.39 | 7.98 / 6.42 | 75 | 371 (62) | 30.20 | 7/9 |
| greek-flash3/manuscript | 3flash | live | 29.69 | 8.37 / 10.19 | 216 | 360 (49) | 56.23 | 2/25 |

Where both exist, the served rate is at or below the paired rate in 12 of 13 rows (german-flash3/print is the
exception, 3.34 against 1.96). A route marked "—" is a stored draft its cell
now routes away from: a served floor failure there is reported, not held (it is a re-read question, not a routing one).
Thin holds: spanish-lite/manuscript (1 of 2 pages) and mhg-lite/print (2 of 2) hold on the hard floor's own min_pages 1.

**Unmapped (10,458 served OCR verdicts).** Largest: no cell sanskrit-flash3 1,216, french-flash3 1,066, Dutch 838,
italian-flash3 741, russian-flash3 598, base Chinese Paddle (`paddle-zh-2026-10`) 584, english-lite 427,
english-flash3 335, an Opus read with no lane stamp 289. Every reason is counted in coverage.json `served.unmapped`.

**Decision.** Adopted as a display-only source (rules.json `served_sample`). Out of scope: any route change, any new
review run, a router translation cell for the English verdicts (they are stored and do not map).
