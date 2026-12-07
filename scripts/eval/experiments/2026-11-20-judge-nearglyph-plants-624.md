---
stage: ocr
measure: [judged_vs_reference]
languages: [la, de, fr, en]
scripts: [Latn]
canons: []
n_books: 74
n_pages: 74
verdict: "No difference: Opus caught near-glyph plants 61/61 and far plants 62/62 on clean-accepted pages (d = 0, book bootstrap 95% CI [0, 0]); Gemini 3.8 Flash medium 37/37 and 38/38. Real misreads transplanted from model reads: Opus 6/7 caught, Gemini 7/7. The #578 lead is refuted in the form tested."
status: informational
decision: "The weekly planted-error control keeps its far plants (near-glyph plants at clear spots are caught at the same rate, so they would not make it harder). Paper #571 section 8 reports the lead as refuted; what stays open is the spot (hard leaves), not the word."
feeds: [judge, figure]
superseded_by: null
issue: [624, 571, 578]
router_evidence: "none — the items are planted variants of CHURRO-DS human transcriptions, not pages a lane serves; this measures the JUDGE, not a route, and adds no page verdicts"
defect_rates: "none — a test of the judge's catch rate for three kinds of planted word, not a route comparison"
---
## 2026-11-20 · Does the judge miss a planted word that looks like the printed one? Near-glyph plants against human transcriptions, Opus and Gemini judges (#624)

PRIOR ART:
- `scripts/eval/experiments/2026-11-20-judge-planted-sites-578.md` and `scripts/eval/judge-planted-sites-578/lib.mjs`: the word aligner, the site rule (`siteable`, `bodyLines`), the corpus vocabulary (`addVocab`, `longSMisread`) and the FAR swap (`swapWord`), imported unchanged (`siteable` was only made an export). #578 left the lead this tests: the judge caught a far real-word swap 96/96, yet passed the other engine's own reading of a disputed word without naming it on 24/48 pages.
- `scripts/eval/experiments/2026-11-01-judge-calibration-churro-7263.md`: the CHURRO-DS print pages, their human transcriptions, the page images and one model read per page (agy `gemini-3.8-flash-low` and Opus alternating), read from that job's scratch on this box and not re-fetched. That study's judge accepted 57/70 untouched transcriptions.
- `scripts/eval/route-judge-6740/judge.mjs` `judgePrompt`, `opusCall`, `parseVerdict` and `scripts/eval/lib/plant-ocr-errors.mjs` `scorePlant`: imported UNCHANGED.
- `scripts/eval/experiments/2026-11-01-flash-tier-judge-7611.md` and `scripts/eval/judge-compare-7611/run.mjs`: the Gemini judge through agy in a gated workspace, and the rule that a verdict counts only if the gate log shows the image was opened (restated: not exported).
- Searched `scripts/eval/INDEX.md` (lib/ table: "confusion", "glyph", "near", "plant") for a planter that keeps a real word one or two letter shapes from the printed one: none. `plant-ocr-errors.mjs` makes non-words; `judge-calibration-7263/lib.mjs plantGraded` adds random OCR noise to reach a CER band.

Code: `scripts/eval/judge-nearglyph-624/` (`lib.mjs`: confusion table, NEAR plant, TRANSPLANT sites; `run.mjs`: the stages). **Licence:** CHURRO-DS is for research use only. Nothing of its text or images is committed: no page text, no word pairs. Committed results hold example ids, counts, verdict fields, edit distances and the letter-pair confusion table.

**Who it is for.** The paper `paper/testing-an-ocr-judge.md` (#571, section 8), which has to explain why the route judge catches nearly every planted error but passes about half of real misreads; and the weekly planted-error control in the router, whose plants are far-from-print swaps.

**What each outcome changes (from #624).**
- NEAR caught much less often than FAR: the planted-error control should plant near-glyph words, and the paper gets a tested explanation.
- No difference: the lead is wrong, and the gap between planted and real errors is not about distance from the print.
- The Gemini judge catches NEAR or TRANSPLANT items Opus passes, or the reverse: evidence for or against a second reader of a different family on hard pages.

### Preregistration (committed and pushed before any judge call)

**Frame.** The four print strata of #7263 (Latin, German, French, English; 20 pages each, one page per CHURRO source document, 80 pages). Every page is tried. A page is skipped when it has under 60 body words, when no NEAR plant or no FAR plant can be drawn, or when it has no model read. As drawn: **74 pages** (Latin 18, German 18, French 18, English 20). Skipped: 3 with under 60 body words (one each Latin, German, French), 3 with no NEAR plant once the rules below were fixed. Manuscript strata: **not run** (see the end of this section).

**Base text.** The CHURRO human transcription (`goldText` of #7263), unchanged except for the one planted word.

**Confusion table** (`run.mjs table`, built before any plant; `results/confusion-table.json`). Sources:
- the model read against the human transcription on these 80 print pages: one-word-against-one-word substitutions on body lines that differ in letters on the leaf (not an orthographic variant, not an abbreviation against its expansion), 104 pairs from 264 substitutions;
- the two engines' readings at #578's 48 hard sites, 42 pairs (which reading is right is not known there, so the table is undirected).

A row is the differing middle of the two words, folded (case, long s = s, u/v, i/j and accents ignored), at most 2 letters a side. A pair is used for planting when seen 2 or more times, or when the brief names it (s/f, s/l, u/n, c/e, rn/m; weight at least 1). c/k is left out as a spelling convention (Aktenstück against Actenstück). As built: f/s 48, then e/o, n/u, a/u, b/u, l/t, m/n, a/n, u/w, c/e, ss/tz, r/ss, and the named pairs. Inserted or dropped letters (Herr/Herrn) are in the table but are **not planted**: a first draw showed that a one-letter drop mostly lands on a truncated line fragment in our corpus vocabulary (freud, chang, wurd), not on a word.

**Vocabulary** (`run.mjs vocab`). Body lines of our own corpus, per language: 1,200 visible books of that catalogue language drawn at random, up to 20 OCR pages each, a page kept when its body is in the language (`langOf` of #7611 for Latin, German, French; an English function-word share of 8% or more for English). Pages used: Latin 7,948, German 11,268, French 13,579, English 13,408. The draw is not seeded (Mongo `$sample`); the vocabulary file is kept in the job scratch and archived with it.

**Sites.** Body lines only (`bodyLines`: no headers, footers, notes, markup, first or last printed line).
- **NEAR and FAR** sites are words the model read and the transcription agree on, with the two words either side agreeing too, and `siteable` (578): 4+ letters, not a line's first or last word, not touching a hyphen, digit, bracket or abbreviation stop, not a Roman numeral or all capitals. They are different words of similar length (FAR within 1 letter of the NEAR word's length, else 2), at least 6 words apart, and at least 6 words from the TRANSPLANT site.
- **TRANSPLANT** sites are where the model read differs from the transcription by one word against one word, and: the transcription's word is 4+ letters, not all capitals, not touching a hyphen, digit, bracket or abbreviation stop (a line's first or last word is allowed: the brief excludes lines, not words); neither word carries an abbreviation sign, superscript or small capital; the difference is in letters on the leaf (not orthographic under 578's fold, not French oi/ai, not c/k, not an abbreviation); and the read's word is a real word (below). One per page, chosen at random (seeded) when there are several.

**Plants** (one wrong word per item; long s follows the page, as in 578).
- **FAR:** 578's `swapWord` unchanged: a real word with the same ending (last 3 letters folded, else 2), same case shape, length within 1, not on the page or in the read, at least 3 edits from the printed word. Real = 3+ books, 4+ times, not a long-s misread.
- **NEAR:** one or two letter substitutions from the table, never overlapping (two steps on one letter would make a pair the table does not have), giving a real word **1 or 2 edits** (folded) from the printed word. Not an orthographic variant of it, not on the page or in the read, same case shape. Real for NEAR is stricter: 5+ books and 8+ times, not a long-s misread. Drawn at random weighted by the table counts (a two-step candidate weighs a tenth of the product). As drawn: edit distance 1 on 46 pages, 2 on 28; pairs used e/o 25, a/u 16, l/s 10, m/n 10, f/s 9, n/u 9, l/t 6, b/u 4, a/n 4, c/e 4, u/w 3, r/ss 1. The vocabulary cannot check grammar: an ending is often kept (eigenen to eigenem, primo to prime), but some NEAR words are rare forms. That limit is the same for every page and is declared, not fixed.
- **TRANSPLANT:** the read's own word put in place of the transcription's word.

**The item check, before judging (declared confound: the transcription has errors of its own).** One lean Opus call per page (`claude -p --model opus`, the image, the line with the spot blanked, the printed and the planted word as A and B in seeded order): which word does the print show, A, B or neither. A NEAR or TRANSPLANT item is **dropped** when the answer is the planted word. FAR is not checked (3+ edits). Done before this file was committed: 74 calls (cap 120).
- NEAR: 74/74 checked, 0 dropped (the printed word chosen every time).
- TRANSPLANT: 12 sites on 12 pages; **5 dropped** because the check reads the print as the model's word, so there the human transcription is wrong and the read right. **7 TRANSPLANT items remain** (5 written by Gemini, 2 by Opus; edit distance 1 on 4, 2 on 1, 3+ on 2).
- The check is a model's reading, of the same family as one judge; it is not a person's.

**Items per page, each a separate blind call:** clean (the transcription untouched), FAR, NEAR, and TRANSPLANT where one survives. 229 items: 74 clean, 74 FAR, 74 NEAR, 7 TRANSPLANT, in one seeded order (seed 625). The judge sees one text and the image, never the kind or a sibling.

**Two judges on the same 229 items.**
1. **Opus**, the route judge: `judgePrompt` unchanged (task ocr, the image as `./page.jpg`), `claude -p --model opus` on this box's subscription (`opusCall`), `parseVerdict`. Cap 400 calls including retries; stop if the box's weekly meter reaches 85% (it read 0% for this login at the start).
2. **Gemini 3.8 Flash at medium thinking** (`gemini-3.8-flash-medium`) through `agy -p`, the same `judgePrompt` with the agy image line of #7611, in a gated workspace (`installToolGate`, read_file / view_file only). A verdict counts only if the gate log shows the image was opened; at most 3 tries an item. Cap 400 calls; stop if the pool's weekly remaining falls under 0.15 or its 5-hour bucket under 0.30 (weekly 0.69 at the start). No Argon, no paid API.

**Score.** `scorePlant` unchanged: caught = not accepted, or a defect quotes the planted word. Named (a defect quotes it) is reported apart. Each rate as k/n with a Wilson 95% interval.

**Pages whose clean item is rejected are reported apart.** The test frame for each judge is the pages whose clean item **that judge** accepted: on a page where the untouched transcription is rejected, a plant is "caught" whatever the judge saw. The same numbers over all pages are reported beside it.

**Primary test (Opus).** d = catch rate of NEAR minus catch rate of FAR, paired by page, on the pages whose clean item Opus accepted, with a book bootstrap 95% interval (10,000 resamples, seed 624; one page per source document, so the page is the book).
- **Supports the lead** if d ≤ −0.15 and the interval excludes 0.
- **Supports no difference** if the interval lies inside −0.10 to +0.10.
- **Otherwise undecided**, and it is reported as undecided.

**Secondary, in this order.**
1. TRANSPLANT catch rate against NEAR and FAR (Opus), and the paired differences. With 7 items this is descriptive.
2. The same three rates for the Gemini judge (its own clean-accepted frame) and its NEAR minus FAR difference; the paired difference between judges on NEAR and on TRANSPLANT (Gemini caught minus Opus caught, by item, on pages both judges' clean items accepted), with the counts of items only one judge caught. Krippendorff's α between the judges on accept and on caught (eval-design §2).
3. Catch rate by edit distance (1, 2, 3+), per kind and pooled over plant kinds.
4. Self-preference at the word level: TRANSPLANT words written by Opus passed by the Opus judge against those written by Gemini, and the reverse for the Gemini judge. With 2 Opus-written and 5 Gemini-written items this cannot show anything but direction; it is reported as counts only.
5. Descriptive: by language; the clean re-accept rate per judge; the clean item against #7263's verdict on the same transcription where that study judged it (38 of the 74 pages).

**Confounds, declared.**
- The human transcription has errors (5 of 12 transplant sites read the model's way on the check). A rejection of the clean item is that judge's call that the transcription is wrong; those pages leave the test frame.
- A NEAR plant can by accident be what the page prints: checked, none was.
- A plant caught only because the page was rejected for something else: that is why named is reported apart.
- NEAR and FAR sites are words both the model read and the transcriber agreed on, so they are easy places on the page; TRANSPLANT sites are where a model actually failed. NEAR against FAR isolates distance from the print at easy places; TRANSPLANT adds the difficulty of the spot.
- NEAR words were drawn to be real words in our corpus but are not checked for grammar. A NEAR word that breaks the sentence is easier to catch, so if anything this biases NEAR toward being caught (against the lead).

**Ceiling and floor at the n reached.** FAR is expected near ceiling (#578: 96/96). Simulating the preregistered rule with FAR all caught: with 74 pages in the frame, 0 to 3 NEAR misses give "no difference", 4 to 11 are undecided, 12 or more (d ≤ −0.16) support the lead. With 60 pages (if Opus rejects about a fifth of clean transcriptions, as in #7263): 0 to 2 no difference, 3 to 8 undecided, 9 or more the lead. So the test detects a drop of about 0.15 in the NEAR catch rate; a drop of 0.05 to 0.15 reads as undecided, not as no difference. The test cannot detect anything about TRANSPLANT beyond direction (n = 7). The floor: if Opus misses most NEAR plants, the result is clear; if Gemini misses most of everything, its rates mean little and are reported as such.

**Manuscript strata: not run.** The brief allows them as a secondary frame if calls remain. They are left out because the instrument does not fit them: the NEAR real-word check uses our print corpus, whose normalised spellings do not match a diplomatic manuscript transcription full of abbreviations (even on Latin print 67 of the model-against-gold differences were abbreviation signs); and #7263 measured Opus as a weak and self-preferring reader of these hands (kappa 0.29, +0.43 DBG), so the Opus item check would not be a sound filter there.

**Budget.** Opus: 229 judge calls plus retries (cap 400), 74 check calls (cap 120). agy Flash medium: 229 judge calls plus retries (cap 400). No paid API. No write to `pages`, `books` or any served collection, and no page verdicts (these are not our pages).

**What is committed.** `scripts/eval/judge-nearglyph-624/results/`: `confusion-table.json` (letter pairs and counts), `frame.json` (example ids, strata, readers, per plant: edit distance, length, confusion pairs used, the check answer, drops), `score.json`, `rows.jsonl` (id, judge, kind, accept, named, caught, fidelity, defect class and severity, edit distance). No page text, no word pairs, no defect quotes.

### Results (2026-11-20, after every judge call)

**Calls.** Opus: 229 judge calls, 228 verdicts parsed (one NEAR item gave no parsable verdict after 3 tries), weekly meter well under 85% throughout. Gemini 3.8 Flash medium through agy: 229 items, 223 verdicts that count (6 items gave no gated verdict after 3 tries: no parse or a timeout; no verdict was dropped for an unopened image). Item checks: 74 Opus calls (above). No paid API. Within every cap.

**Primary test (Opus).** On the 62 pages whose clean item Opus accepted: FAR caught 62/62 (Wilson 95% 0.942 to 1), NEAR caught 61/61 (0.941 to 1). Paired by page (61 pages with both verdicts), d = NEAR minus FAR = 0, book bootstrap 95% CI [0, 0]. The interval lies inside -0.10 to +0.10, so by the preregistered rule the result **supports no difference**. The lead is not supported: the judge does not pass a planted real word that is one or two letter shapes from the printed one.

- Named apart: every catch named the planted word, FAR 62/62 and NEAR 61/61. No NEAR plant was caught only by a rejection of the page.
- At this n, a NEAR miss rate above 0.059 (the Wilson upper bound for 0 misses in 61) is ruled out at these sites.
- All pages, clean-rejected ones included: FAR 74/74, NEAR 73/73, d = 0 [0, 0] over 73 pages.
- Clean items: Opus re-accepted 62/74 untouched transcriptions (0.738 to 0.905; Latin 14/18, German 14/18, French 15/18, English 20 pages 19/20). On the 38 pages #7263 had judged, it gave the same verdict as that study on 37/38 (33 accepted in both, 4 rejected in both, 1 accepted then and rejected now).

**Secondary 1: TRANSPLANT (Opus).** 7 items. Caught 6/7 (0.487 to 0.974), named 3/7; accepted without naming the word 1/7. On clean-accepted pages: 3/4 caught, all three named; the one miss was a one-letter difference written by Gemini. Paired TRANSPLANT minus NEAR on those 4 pages: -0.25, bootstrap [-0.75, 0]; the same against FAR. With 4 pages this is direction only. On the 3 clean-rejected pages the transplant was "caught" by the rejection of the page and named on 0 of 3.

**Secondary 2: the Gemini judge.** Gemini 3.8 Flash medium re-accepted only 38/71 clean transcriptions (0.420 to 0.646; Latin 7/17, German 8/17, French 9/17, English 14/20), so its frame is 38 pages. There: FAR 38/38 (0.908 to 1), NEAR 37/37 (0.906 to 1), TRANSPLANT 1/1, all named. NEAR minus FAR = 0 [0, 0] over 37 pages. All pages: FAR 73/73, NEAR 72/72 (named 71/72), TRANSPLANT 7/7 caught, named 4/7. Gemini rejected all 7 TRANSPLANT pages.
- Between judges, on items whose pages both judges' clean items accepted: NEAR n = 35, Gemini caught minus Opus caught = 0 [0, 0], 0 items caught by one judge only; FAR n = 37, the same; TRANSPLANT n = 1, both caught.
- Over all 229 items: the one TRANSPLANT Opus passed, Gemini rejected (without naming the word, on a page whose clean item it also rejected).
- Krippendorff's α between the judges: on accept 0.43 [0.29, 0.56] over 222 items (they disagree mostly on clean items: Opus accepted 24 clean transcriptions Gemini rejected, the reverse once); on caught 0 over 151 plant items, which is the degenerate case of both judges catching almost everything (no variance), not disagreement.

**Secondary 3: by edit distance (folded), clean-accepted pages.** Opus: NEAR at 1 edit 41/41, at 2 edits 20/20; FAR (all 3+) 62/62; TRANSPLANT at 1 edit 2/3, at 3+ 1/1. Pooled over plant kinds: 1 edit 43/44 (0.882 to 0.996), 2 edits 20/20, 3+ 63/63. Gemini pooled: 22/22, 15/15, 39/39. The only miss in the experiment is at one edit, and it is a transplant, not a near-glyph plant.

**Secondary 4: self-preference at the word level.** Opus judge: Opus-written transplants caught 2/2 (1/1 on clean-accepted pages), Gemini-written 4/5 (2/3 on clean-accepted pages; the one pass is Gemini-written). Gemini judge: 7/7 caught whoever wrote them. With 2 and 5 items this shows nothing about self-preference; the one pass runs against it, not for it.

**Secondary 5: by language.** No plant was missed in any language by either judge; the languages differ only in the clean re-accept rate (above).

**The transcription's own errors.** The item check read the print the model's way at 5 of 12 TRANSPLANT sites, so there the human transcription was wrong and the model read right. That share (5/12) is from a model's look at the image, of the judge's family, not a person's.

### What this changes

- **The lead from #578 is refuted in the form tested.** A wrong real word one or two letter shapes from the printed word, at a place where the print is clear, is caught as reliably as a wrong word far from it: by Opus 61/61 against 62/62, by Gemini 3.8 Flash 37/37 against 38/38, named every time. Distance from the glyphs, on its own, does not explain why the judge passes real misreads.
- **What remains.** The planted words of #578 and of this test were placed where the model read and the human agreed, which is where the print is clear. The real misreads the judge accepts are where the print is hard. The one passed item here is a real misread (TRANSPLANT, 1 of 7, at one edit), and 5 of 12 candidate transplant spots were places where the human transcription itself was wrong. So the part of the gap still open is the spot, not the word: the judge passes a wrong word where the leaf supports more than one reading. That needs sites drawn from where readers fail and a reference of known quality; at 7 items this test cannot carry it.
- **The planted-error control.** Not changed, and no issue opened: near-glyph plants at clear spots are caught at the same rate as the present far plants, so switching to them would not make the control any harder.
- **A second judge family.** Gemini 3.8 Flash medium caught nothing that Opus missed on plants, but it rejected half the untouched human transcriptions (38/71 accepted against Opus's 62/74), so on this material it is a stricter judge of clean text, not a better catcher of plants.
