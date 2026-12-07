---
stage: ocr
measure: [judged]
languages: [sa]
scripts: [Deva]
canons: []
n_books: 25
n_pages: 250
verdict: "On served Sanskrit print pages whose stored text is Flash-Lite, the bound lite>opus route (Opus corrects the stored text against the image, 10 pages a call) wrote 210 of 250 pages. A blind paired Opus judge preferred the written text on 38 of 40 audited pages, same on 1, and the stored text on 1, which a swapped-order second call did not confirm. Accepted pages went from 6/40 to 36/40. Misleading or wrong-text defects went from 40.1 to 1.4 per 1,000 words. The account meter moved 1 point (9% to 10%) for the 250 pages. The judge is the same family as the corrector."
status: informational
feeds: [repair]
supersedes: []
superseded_by: null
issue: [1359, 380]
router_evidence: "none — a production batch on a cell already bound to lite>opus (table 2026-11-29-correction-cells-1359), not a new route test; it measures the bound route's write rate, cost and effect, and does not move the cell's k/n"
defect_rates: "none — the per-1K-word counts (stored 40.1, written 1.35 misleads+wrong_text) are in the re-audit table below; no defect-rule JSON was built for a production batch"
---
## 2026-11-29 · The first measured lite>opus batch on Sanskrit print (v3#1359 step 4b)

PRIOR ART: `2026-11-13-fix-scripts-opus-fable-correction-199.md` (the same corrector and writer over measured-bad
non-Latin pages; its audit judged one text at a time). No new tool. The correction is
`scripts/batch/ocr-convergence/correct.mjs --model=opus --per-call=10 --language=Sanskrit`, the write is
`scripts/batch/cli-ocr.mjs apply --lane=opus-correct-lite-1359 --print-only --mark-stale=opus-correct-lite-1359`
(run `opus-correct-lite-1359-b1-ocr`, undo with `revert-run.mjs`), and the audit rows go through `recordPageVerdicts`
under the new method `scripts/eval/methods/opus-upgrade-1359.md`.

**Who it is for.** Readers of the most-opened Sanskrit books (Aṣṭāṅgahṛdaya, Suśruta and Caraka Saṃhitā,
Arthaśāstra, Śiva Sūtra Vimarśinī, Śāradā Tilaka, Mantra Mahodadhi, and so on) whose pages are served as Flash-Lite
text. The router test put that text at 42/250 accepted and the Opus correction at 224/250.

### Frame
Books with `language: 'Sanskrit'`, `visible: true`, `pages_count > 0`. Pages with `ocr.model` matching `flash-lite`
(both `gemini-3.1-flash-lite` and `-preview`, as `volumes-by-draft.mjs` buckets the cell), `page_number > 0`, and type
printed or mixed (`script_type`, else the stored text's `<script>` tag). Frame: **37,246 pages in 124 books**. 123 of
those books had human reads in the last 90 days (`analytics_events`, `book_read`/`page_read`, `traffic_class: human`).
17 books are held and were left out. The draw: the 25 most-read unheld books with 10 or more frame pages (90-day reads
226 to 1,726), 10 consecutive frame pages from a random start in each.

### Batch
| step | result |
|---|---|
| correction (26 calls, 3 at a time, 32 min) | 231 corrected, 17 UNCHANGED, 2 CONTAIN |
| apply, every guard on | **210 written**; refused: 19 UNCHANGED/CONTAIN, 20 by the image-set gate (v3#466), 1 blank read over 602 characters |
| English marked stale | 208 (2 pages had no English) |
| list-price equivalent | $25.92 ($0.104 a page read, $0.123 a page written) |
| account meter (milolomas200921, the only job on main) | 9% → 10% weekly (integer meter; its 5-minute history ticked 9 → 10 at 17:00Z inside the run) |

### Re-audit (40 written pages, 23 books)
One sealed Opus call a page: the image, the written text and the text it replaced as A and B in random order.

| | stored Flash-Lite | written (Opus) |
|---|---:|---:|
| accepted | 6/40 | 36/40 |
| mean fidelity (1-5) | 2.88 | 4.60 |
| wrong_text defects | 144 | 1 |
| misleads defects | 167 | 10 |
| words | 7,752 | 8,130 |
| misleads + wrong_text per 1K words | **40.1** | **1.35** |

Preference: written 38, same 1, stored 1. The one stored preference (a page number read 715 for 716; both fidelity 4)
was judged again with the order swapped and the second call preferred the written text (4 against 3), so it is not
confirmed worse and nothing was reverted. 4 of the 40 written pages are still serious (not accepted, or fidelity 3).
The STOP rule (more than 3 worse in the first 50) was not reached.

### What it does not settle
- The judge is Opus, like the corrector. #7263 measured an Opus judge favouring Opus manuscript readings by about 43
  points; this cell is print, but a cross-family (Gemini) re-check of these 40 would make the gap independent.
- The meter is read in whole points, so "1 point for 250 pages" means 0 to 2. The rules.json prior for this stage
  (opus-img@10, 0.004 points a page, measured on Latin) predicts 1.0. Converting the list price with the
  per-list-dollar ratio of opus-img@1 (0.151) would predict 3.9, which the meter rules out at 10 pages a call.
- The English on 208 pages is stale. No cron drains the `opus-correct-lite-1359` stale lane, and the paid
  translate workers sit behind the $0 spend dial. A `cli-translate-lane.mjs stale --stale-lane=opus-correct-lite-1359`
  run on agy re-translates them.
