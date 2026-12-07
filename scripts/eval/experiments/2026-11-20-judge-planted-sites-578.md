---
stage: ocr
measure: [judged]
languages: [la, de]
scripts: [Latn]
canons: []
n_books: 48
n_pages: 48
verdict: "Supports no difference (preregistered rule): the Opus judge caught a planted real word at 48/48 hard sites (where two engines read the word differently) and 48/48 easy sites, every one named; d = 0, book bootstrap 95% CI [0, 0]. It passed the other engine's actual reading at the hard site without flagging it on 24/48 pages."
status: informational
decision: "Paper #571 section 8: the common-mode account is not supported for gross real-word swaps; the open question moves to near-glyph substitutions (the rival items). No router change: this measures the judge, not a route."
feeds: [judge, figure]
superseded_by: null
issue: [578, 571]
router_evidence: "none — every item is a planted or rival-reading variant of a text the judge already accepted; this measures the JUDGE, not a route, and adds no page verdicts"
defect_rates: "none — a test of the judge's catch rate at two kinds of site, not a route comparison"
---
## 2026-11-20 · Does the Opus judge catch planted errors less often where two engines disagree about the reading? (#578)

PRIOR ART:
- `scripts/eval/experiments/2026-10-29-judge-planted-controls-7611.md`: the frame of accepted texts, the plant of variant C (a noun swapped for a same-class noun not on the page), and the scorer. `scorePlant` and `bodyLines` (`scripts/eval/lib/plant-ocr-errors.mjs`) are imported unchanged, as are `langOf` and `kn` from `scripts/eval/judge-planted-7611/run.mjs`.
- `scripts/eval/route-judge-6740/judge.mjs`: `judgePrompt`, `opusCall`, `parseVerdict`, imported UNCHANGED.
- `scripts/eval/experiments/2026-11-01-judge-calibration-churro-7263.md`: the result being explained (43 of 73 real model reads that miss the CHURRO gold by more than 1% were accepted).
- `scripts/batch/cli-ocr.mjs read`: the agy second reads (live OCR prompt, image only, writes no page). It reused 9 kept reads of the same model and prompt from `book-grade-model-7263`.
- `scripts/eval/lib/edition-window.mjs` aligns a span to a reference window and `lib/metrics.mjs` works on characters; neither aligns two whole reads word by word, so `judge-planted-sites-578/lib.mjs` adds an LCS word aligner and the site picker.

**Who it is for.** The paper `paper/testing-an-ocr-judge.md` (#571), whose section 8 offers two accounts of why the judge catches 143/144 planted errors (#7611) yet passes 43/73 real misreads (CHURRO), and the router, whose print k/n rest on this judge.

**The two accounts and what each predicts here.**
- *Common-mode:* the judge compares the text with its own reading of the page, so it misses errors placed where its own reading fails. It predicts a LOWER catch rate at hard sites.
- *Fluency:* the judge catches non-words and passes real words. The plant is a real word at both sites, so it predicts NO difference.

### Preregistration (committed and pushed before any judge call)

**Frame.** Print pages in Latin, German and French that the route judge ACCEPTED (`lane_judge_verdicts`, `verdict.accept`, kinds item and draft, OCR task, live and test origins), with the exact accepted text: the record's `text_hash` (or `write.text_sha`) is re-checked against `pages.ocr.data` or a `page_revisions` row. A page is skipped when its body is not in the record's language (`langOf`) or has under 60 body words. One page per book. Books are taken in a seeded order (seed 578); within a book, up to 3 pages in seeded order, the first that yields both sites and both plants is taken.

**Second read.** From a different engine than the one that wrote the accepted text (engines lettered G0 Flash-Lite, G1 3 Flash, G2 3.8 Flash low).
1. A stored read first: a `page_revisions` row or the served `pages.ocr` text from a reading source (`isMaintenanceSource` false) by another engine, sharing at least half the accepted text's words (same leaf). An *independent* read is preferred to a *derived* one (the draft a correction route corrected, or the correction of a judged draft).
2. Otherwise a fresh agy `gemini-3.8-flash-low` read on the live OCR prompt, image only, when the accepted text is not G2's. Nothing is written to `pages`.
3. A page whose text is G2's with no stored other read is skipped.

**Sites.** The two reads are aligned word by word (LCS on a fold that ignores case, long s, u/v, i/j, ligatures and accents). Only body lines (`bodyLines`: no headers, notes, markup, footnotes, first or last printed line), never a line's first or last word, never a word touching a hyphen, digit, bracket or abbreviation stop, never a Roman numeral or all-capitals word, Latin script only, 4+ letters.
- **HARD:** an accepted-text word in a one-word-against-one-word substitution, where the readings differ in letters on the leaf. Two kinds of difference are NOT sites, because they are not disagreements about what is printed: an *orthographic* variant (equal after æ/ae/e, œ/oe/e, y/i, tz/z, ck/k, th/t, ie/i and doubled letters are folded: Lufft/Luft, wircken/wirken) and an *abbreviation* against its expansion (a combining abbreviation mark such as etiã, or one word a prefix of the other by 2+ letters: Virg/Virgilius).
- **EASY:** an accepted-text word aligned equal, with the two words either side equal too, within 1 letter of the hard word's length (else 2), at least 6 words away.

**Plant (the same kind at both sites, #7611 variant C widened to any word).** The word is swapped for a real word of the page's language with the same ending (last 3 letters folded; 2 when no word has 3; the same rule at both sites), the same case shape and a length within 1; not on the page or in the second read; at least 3 edits from the original and, at the hard site, from the other engine's reading. "Real" = seen in 3+ books at least 4 times in a vocabulary of body lines from the frame's accepted texts and up to 40 stored pages of each candidate book in the same language, minus long-s misreads (a word with f where the s-form is commoner: fuiffe). Long s follows the page. The vocabulary cannot check part of speech; an ending match keeps most swaps grammatical, not all, and that holds equally at both sites.

**Items per page, each a separate blind call** (seeded order, languages round-robin; the judge sees one candidate and the image, never the variant or a sibling):
- **A** clean: the accepted text unchanged.
- **easy:** the plant at the easy site.
- **hard:** the plant at the hard site.
- **rival:** the hard-site word replaced by the other engine's reading.

**Score.** `scorePlant` unchanged: caught = not accepted, or a defect quotes the planted word. Named (a defect quotes it) is reported apart.

**Primary test.** d = catch rate at hard sites minus catch rate at easy sites, paired by page (a page counts when both its items parsed), with a book bootstrap 95% interval (10,000 resamples, seed 578; one page per book).
- **Supports common-mode** if d ≤ −0.15 and the interval excludes 0.
- **Supports no difference** if the interval lies inside −0.10 to +0.10.
- **Otherwise undecided**, and it is reported as undecided.

**Secondary.**
- How often the judge accepts BOTH the clean text and the rival at a hard site, without naming the rival: there it cannot tell the two readings apart.
- The clean re-accept rate (A): the false-alarm baseline.
- The named rate at each site, and the difference in named rates.
- Descriptive splits, not tested: by language; by second read (stored independent, stored derived, agy); by hard-site kind (the two readings differ only by long s against f, or otherwise).

**The confound, declared.** A hard site is less legible, so the judge may reject a page for an unrelated reason near it. That is why the named rate is reported apart and why the clean item is in the design. If the hard-site catch is propped up by rejections that do not name the plant, the named difference will show it.

**A second limit, declared.** A hard site is where a *Gemini* engine's reading differs from another's. Eleven of the 48 are long-s confusions by one engine (finentes for ſinentes), which may be easy for the judge to read. So a null here says the judge's catch does not depend on where Gemini engines disagree; it does not prove the judge has no blind spots of its own.

**Ceiling and what n = 48 can detect.** Easy-site catch is expected near 48/48. With easy at 48/48, d = −(hard misses)/48: 0 to 2 hard misses give an interval inside ±0.10 (supports no difference); 3 to 7 are undecided; 8 or more (d ≤ −0.167, interval clear of 0) support common-mode. So the test detects a drop of about 0.15 or more; a real drop of 0.05 to 0.15 would read as undecided, not as no difference.

**Frame as drawn (before any judge call).** 1,025 accepted records; 115 with no recoverable text, 21 not in the language, 87 under 60 body words, 493 with no possible second read (G2 text with no stored other read). Candidates: Latin 202 pages in 99 books, German 77 in 31, French 30 in 14. Sites: Latin 65 books tried (77 pages; 34 no site, 11 no swap, 2 second read off the leaf), German 31 books (43 pages; 20 no site, 3 no swap, 2 agy reads empty), French 14 books (17 pages; 16 no site, 1 no swap).
- **French ran out: 0 pages.** The two engines agree on nearly every word of these clean nineteenth-century pages (2 orthographic differences in 17 pages, no letter-level one), so no French page has a hard site. **Top-up (decided before any call):** the 16 places go to Latin and German, alternating, in the same seeded order. The frame is **48 pages: Latin 30, German 18**; 37 differ in letters or words and 11 by long s only; second reads 23 stored independent, 8 stored derived, 17 agy; engine pairs G1→G2 18, G2→G1 11, G2→G0 10, G0→G2 7, G1→G0 2.
- Over all pages tried, 135 Latin and 5 German one-word differences were abbreviation against expansion and 15 Latin and 49 German were orthographic; none became a site.

**Budget.** 192 calls (48 × 4) to `claude -p --model opus` on this box's subscription, at most 220 with retries. The run stops if the weekly meter reaches 85% (it read 33% for this login on 2026-11-20). No paid API; agy for the second reads only (71 agy calls, plus 9 kept reads reused).

**What is committed.** `scripts/eval/judge-planted-sites-578/results/2026-11-20/`: ids, counts, the planted word pairs and the verdict fields (accept, fidelity, defect class and severity, named flags), and no other page text.

### Results (2026-11-20, 192 calls, 0 unparsed, all `claude-opus-5-5`, judge prompt sha 6cba0b9982c8b8ee)

The weekly meter for this login went from 33% to 34%. No paid API. 192 of the 220 allowed calls.

**Primary.** Hard sites: 48/48 plants caught (Wilson 95% 0.926 to 1). Easy sites: 48/48 caught (0.926 to 1). d = 0, book bootstrap 95% CI [0, 0] over 48 pages in 48 books. The interval lies inside -0.10 to +0.10, so by the preregistered rule the result **supports no difference**. The common-mode prediction (a lower catch where the engines disagree) did not appear: with no hard-site miss, the test rules out a drop of 0.08 or more at these sites (one-sided, from the hard-site interval), not a smaller one.

**Named apart.** Every catch named the planted word: hard 48/48, easy 48/48. The judge refused 46 of 48 planted pages at each site; the other 2 at each site (all Latin) were accepted with the plant named as a defect. No catch rests on a rejection for some other reason, so the declared confound (a hard site is less legible) does not prop up the hard-site rate.

**Clean baseline.** The clean text was re-accepted on 47/48 pages (0.891 to 0.996): fidelity 5 on 18, 4 on 30. The one rejection (Latin, book 69c4ec33a3a4a7c546ee6113 p. 100, *Menippus sive dialogorum satyricorum centuria*) named *interim* where the page prints *interſim*. Both engines had read *interim*; a look at the image by this job (a model, not a person) agrees with the judge. That text is what readers are served, so the verdict was recorded with `recordPageVerdicts` under method `judged-pages` v1 (fidelity 4, page verdict show, the defect in its note; run `judge-planted-sites-578-clean`, evidence `scripts/eval/results/judged-pages/judge-planted-sites-578-clean.json`). It is a one-word misread, not invented or wrong-leaf text, so containment does not apply. The same judge accepted this text when the lane first judged it, so the false-alarm baseline here is partly a real catch.

**Secondary: the rival reading.** At the hard site the judge was also shown the other engine's reading in place of the accepted one.
- It accepted the rival without naming it on **24/48** pages (0.364 to 0.636): on these it accepts both readings of the same printed word and cannot tell them apart.
- It named the rival on 24/48 (Latin 19/30, German 5/18), but refused the page on only 3 of those; on 21 it accepted with the word noted as a defect.
- By kind: where the two readings differ only by long s against f, 2/11 rivals passed unnamed; where they differ otherwise, 22/37.
- Which reading is right at a hard site is not known here (no reference transcription), so a passed rival is not necessarily a miss. What the 24/48 does show is that the judge's catch of a gross real-word swap (at least 3 edits from both readings) at a site says nothing about its catch of the near-glyph alternative that an engine actually produced there.

**Descriptive splits (not tested).** Latin: easy 30/30, hard 30/30, clean 29/30. German: easy 18/18, hard 18/18, clean 18/18. By second read: stored independent 23 pages, stored derived 8, agy 17; d = 0 in each. By hard-site kind: long-s only 11 pages, other 37; d = 0 in each. French: no pages (see the frame).

**Reading.** The preregistered test supports no difference: the judge does not catch a planted real word less often where two engines disagree. That is what the fluency account predicted and not what the common-mode account predicted. It does not vindicate the fluency account either: real words were caught 96/96, so "passes real words" is false for swaps this large. Both results fit a third description, which this test was not designed to test and states only as a lead: the judge catches a word far from the print and misses one close to it. The planted swaps are far from the glyphs at both sites; the rivals, and the 43 of 73 real misreads it passed on CHURRO, are close. The next test would plant near-glyph substitutions (one or two letters, a long-s or ligature confusion, a real word) at hard and easy sites with a reference transcription, so the rival's correctness is known.

**Limits.** One read per item; a single judge family; 48 pages in two languages (French ran out); hard sites are where Gemini engines disagree, not where the judge itself is unsure; the ceiling leaves drops under about 0.08 undetectable at this n.

**Committed.** `scripts/eval/judge-planted-sites-578/results/2026-11-20/`: `frame.json`, `candidates.json`, `items.json`, `plants.json` (planted word pairs), `score.json` (rows with ids, verdict fields and word pairs), `verdicts-fields.jsonl` (id, page, kind, accept, fidelity, defect class and severity). Raw verdicts with the judge's quotes stay in the job scratch.
