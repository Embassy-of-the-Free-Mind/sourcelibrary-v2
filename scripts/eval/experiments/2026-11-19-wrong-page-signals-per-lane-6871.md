---
stage: ocr
measure: [judged, agreement]
languages: [lzh, es, fr, la]
scripts: [Hani, Latn]
canons: []
n_books: 330
n_pages: 1775
verdict: "Against blind Opus verdicts from the image, no cheap flag clears a page, but each lane has one that orders the work. Siku: Kanripo dice < 0.90 is bad 53% of the time (50/95) and 18% of the pages it passes are bad (28/156), weaker than its headline; adding a free Paddle layout-flip re-read (dL >= 0.05) splits that queue into 79% bad (33/42) and 32% bad (17/53). The preregistered 'clear half the queue' test FAILS (32% > 25%), so the flip is a priority order, not a pass: tier 1 is about 44% of a 140 account-week Opus queue and holds two thirds of its bad pages. European print: the corrector's edit size (>= 27% of the draft changed) FAILS on the live lanes: Spanish and French 6/30 flagged bad against 3/58 unflagged, reaching about 6% of bad pages; JCB 8/30 against 5/29. It measures the draft, not the page. On the Latin first-read lane it stands (380/864 flagged pages rejected). Two free tells had no false alarm: CJK characters in Latin-script text (28 pages) and a leftover marker (1). Chinese print: a second engine (Flash-low) compared without regard to order PASSES on stage 2's 80 judged pages (top 20%: 8/16 bad, the rest 9/64; AUROC 0.79 against 0.68 for the Paddle flip), a candidate only; the free rule today is stage 3's Paddle flip at CER >= 0.20 (27/45 bad, 6/30 among unflagged)."
status: informational
decision: null
feeds: detector
defect_rates: scripts/eval/results/ocr-quality-routing-6871/euro-defect-rates.json
router_evidence: "none — the judged pages test a flag inside lanes whose routes are already decided; no route is compared and the router table is not edited"
superseded_by: null
issue: [6871]
---
## 2026-11-19 · Which pages are wrong, per lane, cheaply: one signal a stream, both sides of each bar (#6871)

PRIOR ART: `2026-10-12-paddle-zh-correct-vs-redo-6561.md` (Kanripo dice and a Flash-low second read as flags, scored
against Kanripo CER), `2026-11-17-paddle-self-agree-6871.md` and `-print-6871.md` (the Paddle layout flip),
`2026-10-28-gpu-flash-vs-opus-7263.md` (T3, the corrector's change share, 3 of 4 bad pages),
`2026-10-31-confidence-validation-7866.md` (the Opus verdicts on Paddle pages reused here) and the error zoo
(`scripts/eval/error-zoo/`, #6420: a library-wide prior from text features). None scores a lane's flag against a
verdict read from the image on **both** sides: how many flagged pages are bad, and how many unflagged pages are bad.
Code and the three preregistrations: `scripts/eval/ocr-quality-routing-6871/`. Data:
`scripts/eval/results/ocr-quality-routing-6871/`. Nothing was written to production.

**Truth everywhere below:** a blind Opus verdict against the page image ("bad" = the judge does not accept the page).
That judge misses about half of the pages a typed reference calls bad (#7866 calibration), so every rate is a floor.

### 1. Siku (Paddle, Kanripo exists)

**Existing data** (`zh-dice-vs-opus.json`): the 251 Paddle Siku pages #7866 judged (55 books, 5 a book, books drawn
by a book-level score, weak books over-represented), joined to each page's stored Kanripo dice.

| flag | pages flagged | bad among flagged | bad among unflagged | bad pages caught |
|---|---|---|---|---|
| dice < 0.90 | 38% | 50/95 = 53% (43–62) | 28/156 = 18% (13–25) | 50/78 |
| dice < 0.95 | 62% | 67/155 = 43% (36–51) | 11/96 = 11% (7–19) | 67/78 |
| Paddle flip dL >= 0.05 | 26% | 39/65 = 60% (48–71) | 39/186 = 21% (16–27) | 39/78 |
| dice < 0.90 **and** dL >= 0.05 | 17% | 33/42 = 79% (64–88) | 45/209 = 22% | 33/78 |
| dice < 0.90 or dL >= 0.05 | 47% | 56/118 = 47% | 22/133 = 17% | 56/78 |

- **Dice is weaker than its headline.** AUROC 0.75 against the image. The "Spearman −0.90 with true error" of #6561
  was against Kanripo CER: the same reference on both sides. About half of the dice < 0.90 queue is pages the judge
  accepts, and the flag misses a third of the bad ones.
- **Test (PREREG-siku.md, committed before the GPU task): can a free Paddle re-read clear half that queue?** Both
  layouts re-read on gex45 (6 min of GPU, 0 Opus calls; the stored text matches a fresh read, median difference 0).
  Inside dice < 0.90, pages with dL < 0.05 are 56% of the queue (53/95) and **32% bad (17/53, 21–46)**. The bar was
  25%, the upper bound for pages already left alone. **FAIL: they cannot be cleared.**
- **What it does give is an order.** Inside the queue, dL >= 0.05 pages are 79% bad (33/42) and hold 33 of the
  queue's 50 bad pages; the rest are 32% bad. AUROC of dL inside the queue 0.79. On the lane's own random pages
  (stage 1, set R) 19 of 47 queue pages have dL >= 0.05, so "about half the queue" holds outside this sample.
- **Above 0.90 the flip adds little:** 6/23 bad when flagged against 22/133 when not.
- **No cheaper fixer.** Same judge, dice < 0.90 pages (router tests, `fixers_judged_same_rubric`): Paddle as it
  stands accepted 15/30; + agy Flash-low 19/29; + Flash-high 19/30; + Sonnet 22/30 (another draw);
  + Opus correction 29/30 and 116/120. Only Opus moves these pages to the bar.
- **Sizes** (`siku-dice-dist.json`, 4,000 random applied pages of zh-shi-ji-8053): dice < 0.60 6.7%, 0.60–0.90 27.6%,
  0.90–0.95 42.7%, >= 0.95 22.4%. On about 2.16M pages (361K applied, about 1.8M to come): the 0.60–0.90 queue is
  about 596K pages, **140 Opus account-weeks** at #6561's 4,250 pages a week. Tier 1 (also dL >= 0.05) is about 44%
  of it: **about 262K pages, 62 account-weeks, two thirds of the queue's bad pages.** The re-read of the whole queue
  is about 95 GPU hours on the owned card.

**Rule.** Opus corrects the draft where dice is 0.60–0.90 **and** the layout-flip re-read disagrees by >= 5%, in
descending dL. The rest of the queue waits behind it and is corrected only with quota to spare. Pages under 0.60 are
a different problem (the screen says another leaf, or the read failed) and were not in this sample.
**Gaps.** 17–22% of unflagged pages are judged bad and nothing cheap sees them; they are mostly single misread
characters (O6), which Paddle reads the same way twice and Kanripo's edition differences hide.

### 2. European print first reads (GPU draft, agy Flash-low corrects with the image)

The signal tested is the one the lanes already stamp on every page: the share of the draft's words the corrector did
not keep (`change_share`, T3 #7263), flagged at >= 27%.

**Existing verdicts** (`euro-edit-size.json`, 1,295 verdicts joined to the stamp):

| sample | bad among flagged (>= 27%) | bad among unflagged |
|---|---|---|
| Latin, PERO draft, every page the lane flagged (864 pages, 53 books) | 380/864 = 44% (41–47); wrong text 26% | not drawn |
| Latin and Italian, random pages of live-lane books and a 12-page panel (131 pages) | 4/41 = 10% | 4/90 = 4% |
| French and Spanish route gate (written before judging, 60 pages) | 0/2 | 3/58 = 5% (2–14) |

The ~240 cell-test verdicts cannot be used as they stand: the stamp exists only on pages later written, so 17 of
the 30 rejected pages have none. One page a book also says nothing about whether flagged pages inside a bad book are
worse than its other pages, and the Latin flagged stratum is exactly that case (3 books hold 365 of its 864 pages).

**New sample (PREREG-euro-edit-size.md; 94 Opus calls, 4/4 wrong-page controls rejected;
`euro-edit-size-live.json`).** One page a book from what the three live lanes wrote.

| lane | pages flagged | bad among flagged | bad among unflagged | bad pages the flag holds |
|---|---|---|---|---|
| Spanish + French 1800–1929 | 1.6% (133 of 8,538) | 6/30 = 20% (10–37) | 3/58 = 5% (2–14), the gate | about 6% |
| JCB pre-1600 (Latin, French) | 8.7% (576 of 6,644) | 8/30 = 27% (14–44) | 5/29 = 17% (8–35) | about 13% |

- **FAIL on both, by the committed rule** (at least 25% of flagged pages bad and at least 2x the unflagged rate).
  Spanish and French: 4x the unflagged rate but under 25%, and the flag reaches about one bad page in seventeen.
  JCB: flagged and unflagged pages are not distinguishable at this n (27% against 17%).
- **Edit size measures the draft, not the page.** Most flagged pages are a bad draft well repaired. It earns its
  place only where the corrector is also failing (the Latin first-read lane, 44%).
- **By defect density JCB's flag does separate** (`euro-defect-rates.json`): 4.6 misleading defects per 1,000 words on
  flagged pages against 1.4 on unflagged, wrong text 1.5 against 1.0. Flagged JCB pages carry more errors each, but
  not more often enough errors to be rejected; this was not the preregistered measure.
- **JCB's unflagged pages are 17% bad.** That is a lane-quality finding, three times the Spanish and French rate:
  long s read as f, old numerals, marginal notes misplaced.
- **Two free tells with no false alarm so far** (`euro-tells.json`, the stored text of all 15,182 lane pages):
  CJK characters inside Latin-script text on 28 pages (26 in JCB; 3 judged, 3 rejected), and a leftover
  `<<<BEGIN>>>` marker on 1 French page (judged, rejected: the page is cut a third of the way down, the #8296 shape).

**Rule.** Do not route these lanes on edit size. Keep it as the check flag on the Latin first-read lane, where it is
measured. For Spanish, French and JCB: fix the 29 tell pages, add both tells to the write guard, and treat the
unflagged rate (5% and 17%) as the lane's stated quality until a second read exists.
**Gap.** No cheap signal finds the 5% (Spanish, French) or the 17% (JCB). The untested candidate is the one that
worked on the Siku: a second GPU engine's read (PERO where LightOnOCR drafted, and the reverse), compared with the
served page without regard to order. It costs GPU time only.

### 3. Chinese print (Paddle, no reference)

Stage 2's 80 judged pages (40 flagged by the Paddle flip at d >= 0.05 and 40 not, one a book, 17 bad), each read
again by a second engine: agy Gemini 3.8 Flash-low, image only, no draft shown (PREREG-print-second-engine.md; 84 agy
calls, 0 Opus calls). Signal: the order-insensitive bag difference between the judged Paddle text and the Flash read.
4 replies never opened the image and were retried once (amendment 1, made before any scoring); all 80 were then read.

| signal on the same 80 pages | AUROC against bad |
|---|---|
| **Paddle vs Flash-low, bag (order-insensitive)** | **0.79** |
| Paddle vs Flash-low, CER (order-sensitive) | 0.78 |
| Paddle flip, bag | 0.73 |
| Paddle flip, CER (stage 2's flag) | 0.68 |

- **PASS by the committed rule.** The 16 pages with the highest bag: 8 bad (50%, 28–72). The other 64: 9 bad (14%,
  8–25). The flag holds 8 of the 17 bad pages. The 20% cut lands at bag 0.21; the median bag is 0.09, so two
  imperfect readers disagree on one character in eleven on an ordinary page, as expected.
- It is a **candidate**, not a rule: the cut was placed on these pages, and 16 flagged pages is a small number.
- **Stage 3, another session's test, finished while this ran** (1,022 fresh pages, its own preregistration; results
  on its branch, quoted here, not re-scored): Paddle flip CER >= 0.20 flags 11.2% of pages and 27/45 judged are bad
  (60%, 45–73); Paddle flip bag >= 0.08 flags 11.1% and 24/46 are bad (52%, 38–66); pages neither flags are 6/30 bad
  (20%, 10–37). Both pass. Either one holds roughly a quarter of the bad pages.
- So the second engine ranks better than the flip on the same pages (0.79 against 0.68 and 0.73), but the flip is
  free on the owned GPU and the second engine costs an agy call a page (about 25 s; a pool gives about 3,300 calls a
  week, #6871 cell test), which cannot cover a lane.

**Rule.** Flag Chinese print with stage 3's Paddle flip at CER >= 0.20 (free, 11% of pages, 60% bad) and send those
pages to the Opus route the router already names for print. Spend the second engine where the flip is silent and the
book matters: a Flash-low read of unflagged pages of priority books, flagged at bag >= 0.21, after one confirming test
on stage 3's judged pages (no new Opus calls needed).
**Gap.** 14–20% of unflagged print pages are judged bad under either flag. Like the Siku remainder these are mostly
single misread characters. An open second GPU reader for Chinese (free, unlike agy) is the untested way to reach them.

### How the three fit, and how this sits beside the error zoo

- The best signal in each lane is a **second opinion on the same image**: a reference (Siku), a second read (the flip
  on the Siku, a second engine on print). The corrector's own edit is a second opinion on the *draft*, which is why
  it fails on the corrected page.
- Two weak second opinions that agree are worth more than either: dice and the flip together reach 79%.
- **No flag clears a page.** The best unflagged remainder here is 11–22% bad by a lenient judge. Flags decide where
  the expensive reader goes; they do not certify what is left.
- The error zoo's predictor (#6420) scores every served page from text and book features (AUC 0.75 on a uniform
  draw) and is the right tool for aiming audits library-wide. These lane signals see the read itself and are
  stronger inside their lane (79% against the zoo's 59% at its top 30%), but exist only where a second opinion does.
  Use the zoo score as the prior and for the standing audit of unflagged pages; use the lane signal to route.

### Limits
- Siku and European samples are small (42 to 95 pages a side); intervals are Wilson on pages, with a book bootstrap
  in the JSON for the Siku. The Siku frame over-represents weak books: the comparisons hold, the base rates are not
  the lane's.
- Thresholds 0.90, 0.05 and 0.27 were all fixed before these runs; none was tuned here.
- Costs: 94 Opus calls, 84 agy Flash-low calls, 6 min of owned GPU, $0.
