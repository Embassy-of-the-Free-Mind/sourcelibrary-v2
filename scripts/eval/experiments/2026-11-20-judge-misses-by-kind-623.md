---
stage: ocr
measure: [judged_vs_reference]
languages: [la, de, fr, en, it, grc, zh]
scripts: [Latn, Grek, Hani]
canons: []
n_books: 123
n_pages: 123
verdict: "Of the 71 bad pages the Opus judge accepted, 39 (Opus adjudicating; 37 Gemini 3.8 Flash) carry no real error above 1% once reference faults and conventions are removed. Re-scored, the judge catches 46 of 78 bad pages, 0.59 (95% CI 0.48 to 0.69), against the published 52/123 (0.42). What it passes is mostly a wrong real word, seen and passed on 48 of 208 real differences. Controls 20/20 for both adjudicators."
status: informational
decision: "Paper #571: the judge's catch rate on bad pages, re-scored with reference faults and conventions removed. No router change: this measures the judge, not a route."
feeds: [judge, figure]
superseded_by: null
issue: [623, 571]
router_evidence: "none — the pages are the bad pages of two judge calibrations (#7880 CHURRO, #7263 typed references); this measures the JUDGE and its references, not a route"
defect_rates: "none — differences between a read and a reference, sorted by kind, per page; not a route comparison"
---
## 2026-11-20 · What are the bad pages the judge accepted? Differences sorted by kind, and the catch rate re-scored (#623)

Part of #571 (the paper `paper/testing-an-ocr-judge.md`). Lands #623.

PRIOR ART:
- `scripts/eval/experiments/2026-11-01-judge-calibration-churro-7263.md` (#7880) and its code `scripts/eval/judge-calibration-7263/`: the CHURRO pages, the real reads, the Opus verdicts, and `cerLines` (the order-free CER that made the truth). `cerLines` is imported to check that the listed differences add up to the CER.
- `scripts/eval/experiments/2026-11-01-judge-calibration-7866-bar-7263.md` and `scripts/eval/judge-cal-7866bar-7263/`: the typed-reference pages, `truthLatin` / `truthHan`, the verdicts. **What it already settled, and is not redone:** its human arm ran the same judge on the 60 typed print references and had Opus and agy Gemini adjudicate every flag. On 11 print pages one adjudicator or both upheld an error in the typed reference (`results/adjudications.jsonl`), and `score.json` `calibration_print_clean_references` re-scored print sensitivity without those 11 pages: 4 of 12 (0.33). That step dropped whole pages on the evidence of one flag each; it did not ask whether a reference error explains the read's difference on that page, and it did not touch the manuscripts or CHURRO. This study asks that per difference. Its 11 pages are listed beside this study's classes in the results, as a cross-check.
- `scripts/eval/experiments/2026-11-20-judge-planted-sites-578.md` (#578): its lead is that the judge catches a wrong word far from the print and passes one close to it. Section "Distance" below tests that lead on real misreads.
- `scripts/eval/experiments/2026-11-02-three-way-ocr-archive-ours-human-7941.md`: adjudicated the JUDGE's flags on three texts of a page; it did not sort read-against-reference differences.
- `scripts/eval/ocr-error-classes.py` (#5488): sorts word differences into classes by heuristic, without the image. It cannot tell a reference fault from a misread, which is the question here.
- `scripts/eval/route-judge-6740/judge.mjs` `opusCall` (Opus through `claude -p`, Read only, lean flags) and the gated agy call of `scripts/eval/judge-compare-7611/run.mjs` (`installToolGate`, a reply counts only if the model opened the image): reused.
- Searched `scripts/eval/INDEX.md` (the `lib/` table) for "difference", "align", "word pair", "classes"; `gh issue list` / `gh pr list` for "judge misses": nothing else does this.

Code: `scripts/eval/judge-misses-by-kind-623/` (`lib.mjs`: differences, sample, controls, prompt, class rule, "seen" match; `run.mjs`: frame, diffs, adjudicate, score). Work files are in `$JOB_SCRATCH/run`.

**Licence.** CHURRO-DS is for research use only and its text and images are never committed: for CHURRO pages the committed results hold ids, classes, counts and edit distances, no words. Word pairs are committed only for our own public-domain pages (the typed-reference study's books).

### Preregistration (committed and pushed before the first adjudication call)

**Pages (123), checked against the committed rows** (`run.mjs frame` stops if a count differs):

| study | stratum | missed (judge accepted, reference says bad) | caught (contrast) |
|---|---|---|---|
| CHURRO (#7880), order-free CER > 1% | print | 10 | 6 |
| | manuscript (Italian, Greek, Latin) | 33 | 24 |
| | **all** | **43** | **30** (published: caught 30/73) |
| typed references (#7263) | print (EEBO-TCP, DTA, CAMENA) | **11** | **8** (published 8/19) |
| | Chinese manuscript (Siku, Kanripo WYG) | **17** | **14** (published 14/31) |

"Caught" keeps each study's own rule: CHURRO, the judge did not accept; typed references, #7866's `badPage` (not accepted, or a `wrong_text` defect).

**Differences** (`run.mjs diffs`, no model call).
- *Latin script* (every CHURRO stratum, Greek included, and typed print): both texts through `normalizeForScript` v4 (the CER's own fold), token by token so the raw form can be shown. Each reference line is placed in the read where `cerLines` places it (character fitting, free ends), then aligned word by word inside that window. A run of unequal words is one difference. Its size is its letter edit distance, with the read's letters past a line edge free (as `cerLines`). A run of edit distance 0 (word division only) is not a difference: the CER did not charge it.
- *Typed print* also lists read text outside every fitted line (an addition), unless it fits the neighbour pages or notes at ≤ 0.5 CER (`truthLatin`'s window). *CHURRO* lists no additions, because its truth did not charge them (a declared limit).
- *Chinese*: the edit runs of ground-truth-5935 `bodyCer` (the truth's own fit into Kanripo leaves k−1..k+1), plus one omission difference when the fit leaves more than 10% of leaf k uncovered.
- Check, before any call: on 116 of 123 pages the differences sum to within 25% (or 0.5 points) of the truth's CER. The exceptions are one CHURRO table page whose gold runs columns together, and six typed print pages where the truth's rate is max(miss, extra) and the differences hold both. Rates below therefore scale the truth's own rates, not this aligner's sum.

**Sample** (`lib.mjs sampleDiffs`): at most 15 differences a page, the planted control included. When a page has more, the 5 largest are always asked (a dropped line must not be sampled out), and the rest are a seeded uniform draw (seed 623 and the page key). As drawn: 3,119 differences on 123 pages, 1,272 asked (20 of them controls), 55 pages sampled.

**Controls (20, inside the real lists).** On 20 pages drawn in seeded order (CHURRO 10, typed print 4, Chinese 6), one word that both texts agree on (5+ letters, lower case, inside a line, part of no difference) is changed by one near-glyph letter (e/c, n/u, i/l, h/b, s/f, t/r, a/o, m/n, c/t, d/b). For Chinese it is one character changed to another character of the same leaf. On 10 pages the reference is changed (the right answer is G) and on 10 the read (the right answer is R). The adjudicator cannot tell a control from a real difference. **Score:** the share of the 20 where it names the side that matches the page. If either adjudicator gets under 0.8, that goes at the top of the results.

**Adjudication: one call per page, two adjudicators.** Each call gets the page image and, for images over 1,600 px, three overlapping full-resolution bands (horizontal for print, vertical strips for Chinese). It also gets the list of differences: each one has its position (share of the way through the text), the words around it, and the two readings side by side as **X and Y. Which one is the read is drawn per difference (seeded) and is never said.** The prompt (`lib.mjs adjudicationPrompt`, `CLASS_RULES`) asks for each place: what the page prints (X, Y, same, other, unclear), the printed letters, the kind of convention, whether the wrong reading is a real word, whether it misleads a reader, and the place's height on the image.
- **Opus**: `claude-opus-5-5` via `claude -p` on this box's subscription, `opusCall` unchanged (Read is the only tool, no MCP, no session, local settings only). **Opus is the judge's own family**, so it may share the judge's blind spots. That is why the second opinion is run.
- **Gemini 3.8 Flash at medium thinking** via agy (`gemini-3.8-flash-medium`), in a workspace gated to `read_file` / `view_file`. A reply counts only if the gate log shows the image was opened, with at most 3 tries a page. No Argon. No paid API.
- **Where the two disagree, Opus's class stands**, and each disagreement is counted and listed. Every rate is given under each adjudicator.
- A reply that does not parse is retried (3 tries). The first pages may show that the reply format needs a fix. Such a fix may change the JSON instructions only, never the classes or the rules, and it is logged here.

**Classes** (`lib.mjs classOf`, from the answer and the hidden label):
- **G**: the page prints the read's reading (the reference is wrong or of another edition).
- **C**: "same" (a convention only).
- **U**: "unclear".
- **R** otherwise: the page prints the reference's reading, or something different from both ("other"; the read is still wrong). Of the R differences, **R3** is one where the read has nothing, **R4** one where the reference has nothing, **R2** one where the read's reading is a non-word, and **R1** one where it is a real word. For Chinese every wrong character is R1 unless the adjudicator calls it a non-character.

**Rules for the hard borders** (given to both adjudicators word for word):
- *R1 against C.* "Same" is allowed only when the two readings render the same printed text and differ only by:
  - an abbreviation kept or expanded;
  - spelling or a letterform normalised (long s, u/v, i/j, ligatures, accents, a variant form of a character);
  - punctuation, hyphenation or word division, or case;
  - the order in which blocks are read, or markup.
  - A different word, a different grammatical form (case ending, number, person, tense), a different number or a different name is never "same", even one letter apart.
- *G against C.* When the reference's reading differs from the page only by a convention of its own (its editor expanded or normalised), the class is C, not G. G needs the page itself to print the read's letters and not the reference's.

**Per page.**
- *Real error rate.* The page's truth rate (CHURRO: order-free CER; typed print: `miss` from line differences and `extra` from additions, each channel on its own; Chinese: `bodyCer`) is multiplied by the R share of the page's edit distance. The R share is estimated from the sample: the 5 largest differences count as they are, and the drawn rest is scaled to the rest's total. Controls are left out.
- *Still bad*: the real error rate is above 1%. On typed print, a confirmed R4 addition of 10+ letters also keeps a page bad, and on Chinese one of 4+ characters does: these mirror the truth's wrong-text span rule.
- *Dominant class*: the class with the largest share of the page's sampled edit distance.
- *Sensitivity*: U counted as R (the upper bound on "still bad").

**Was it seen?** This is measured for each R difference on a missed page, against the judge's own raw verdict (CHURRO `verdicts-opus.jsonl`, typed `verdicts.jsonl`, the non-repeat item).
- *Seen and passed*: a defect's quote, located in the read (word fitting, at most a third of its letters off), overlaps the difference within one word, or a defect's "what" names the read's or the reference's word (4+ letters).
- For Chinese the test is that the read's or reference's run (2+ characters, else with its context) appears in a quote or "what".
- *Not seen*: neither. Both counts are reported.

**Distance from the print (the #578 lead).** For each R1 and R2 difference: the letter edit distance between the read's word(s) and the printed word(s) (the reference's, or the adjudicator's "printed" for "other"). Compared:
- missed pages against caught pages: median, and the share at distance ≤ 2, with a page-cluster bootstrap 95% interval of the difference in shares (2,000 resamples, seed 623);
- per study, Opus classes.
- The lead predicts that missed pages carry more distance-1-2 misreads.

**Re-scored catch rate.** Bad pages caught k/n, where n is the pages still bad and k those of them the judge caught, with Wilson 95% intervals. This is given per study and stratum, under each adjudicator, beside the published 30/73, 8/19 and 14/31. Agreement between the adjudicators: per class (the share of Opus's class that Gemini gives too), overall, and Krippendorff's α (`judgeReliability`).

**Limits declared now.**
- Both adjudicators are models reading the image. No person looked at these pages.
- The sample of 15 a page puts an estimate, not a count, on 55 pages.
- CHURRO additions are not studied.
- The position of a place is a share of the text, not coordinates.

**Budget.** 123 Opus calls (cap 260 with retries; stop if this box's weekly meter reaches 85%; it read 0% at the start, account of this box's login) and 123 agy Flash medium calls (cap 260; stop if the pool's weekly remaining falls under 0.15 or the 5-hour bucket under 0.30; the default pool read 69% weekly left). No paid API. No write to `pages`, `books` or any served collection, except verdict rows through `recordPageVerdicts` for a meaning-changing misread on a served page (as #578).

**Gallery** (paper, PR into `worktree-docs-judge-paper-571`): up to 8 crops from typed print pages. Six are real misreads the judge passed and two are misreads it caught. Each is taken only where both adjudicators agree it is R1 or R2 and neither says unclear. A crop is a band at the adjudicator's height, at least 900 px wide, with no marks. Each was checked by a model reading the crop (this job) to confirm the word is in it.

### Results (2026-11-20)

**Both adjudicators passed the controls: Opus 20 of 20, Gemini 3.8 Flash 20 of 20** (reference altered 10/10, read altered 10/10, each). No adjudicator is under the 0.8 bar.

**In plain words.** The Opus route judge finds a planted wrong word on nearly every page (48 of 48 at both kinds of site in #578). On real bad pages it was published as catching 52 of 123 (0.42). Of the 71 bad pages it accepted, **39 (0.55, 95% CI 0.43 to 0.66) have no real error above 1% once the differences that are the reference's fault or a convention are taken out** (Opus adjudicating; Gemini 3.8 Flash: 37). So a little more than half of the gap between planted and real errors is the reference, not the judge. The other **32 accepted pages (Flash: 34) still hold more than 1% of real misreads**: that part of the gap is the judge. With the references cleaned, the judge catches **46 of 78 bad pages, 0.59 (0.48 to 0.69)** (Flash: 45 of 79, 0.57). What it lets through is mostly **a wrong real word**: 166 of the 208 real differences on the accepted pages are R1 (a misread that is itself a word), and they sit closer to the print than the misreads on pages it caught (median 3 letters against 5), though that difference is not established (below). In 48 of the 208 the judge's own verdict quoted or described the spot and it accepted the page anyway.

**1. The accepted pages by dominant class** (counts of pages; R = R1 to R4 together; "still bad" = real error rate above 1%).

| study / stratum | accepted pages | Opus R / C / G / U | Opus still bad | Flash R / C / G / U | Flash still bad |
|---|---|---|---|---|---|
| CHURRO print | 10 | 2 / 3 / 5 / 0 | 4 | 2 / 4 / 4 / 0 | 3 |
| CHURRO manuscript | 33 | 17 / 10 / 5 / 1 | 20 | 22 / 4 / 6 / 1 | 24 |
| typed print | 11 | 4 / 2 / 5 / 0 | 4 | 7 / 0 / 4 / 0 | 5 |
| typed Chinese manuscript | 17 | 4 / 10 / 3 / 0 | 4 | 2 / 11 / 4 / 0 | 2 |
| **all** | **71** | **27 / 25 / 18 / 1** | **32** | **33 / 19 / 18 / 1** | **34** |

On the 52 caught pages (contrast), 43 are dominated by R under Opus and 46 stay bad. On CHURRO print the accepted pages are mostly a reference of another state of the text (G, 62% of their edit distance). On the Chinese manuscripts they are mostly conventions (variant character forms; 10 of 17 pages). On the CHURRO manuscripts more than half are real.

**2. The catch rate re-scored** (bad pages caught k/n, Wilson 95% intervals; n is the pages still bad after G and C are removed).

| study / stratum | published | Opus re-scored | Flash re-scored |
|---|---|---|---|
| CHURRO (all) | 30/73, 0.41 (0.31 to 0.53) | 27/51, 0.53 (0.40 to 0.66) | 27/54, 0.50 (0.37 to 0.63) |
|   print | 6/16 | 4/8 | 4/7 |
|   manuscript | 24/57 | 23/43 | 23/47 |
| typed print | 8/19, 0.42 (0.23 to 0.64) | 6/10, 0.60 (0.31 to 0.83) | 6/11, 0.55 (0.28 to 0.79) |
| typed Chinese manuscript | 14/31, 0.45 (0.29 to 0.62) | 13/17, 0.76 (0.53 to 0.90) | 12/14, 0.86 (0.60 to 0.96) |
| **all three** | **52/123, 0.42 (0.34 to 0.51)** | **46/78, 0.59 (0.48 to 0.69)** | **45/79, 0.57 (0.46 to 0.67)** |

Counting U as real changes only CHURRO (Opus 27/53, Flash 27/56). Pages the judge caught that are no longer bad: Opus 6 (CHURRO 3, print 2, Chinese 1), Flash 7.

**3. Seen and passed** (each R difference on an accepted page, against the judge's own raw verdict; Opus classes).

| | R differences | seen and passed | not seen |
|---|---|---|---|
| CHURRO | 170 | 35 (R1 27/139, R2 8/22, R3 0/9) | 135 |
| typed print | 20 | 8 (R1 4/10, R2 4/6) | 12 |
| typed Chinese | 18 | 5 (R1 5/17) | 13 |
| **all** | **208** | **48** | **160** |

Most real errors on accepted pages were never mentioned by the judge (160 of 208). Dropped text (R3, 12 places) was never seen.

**4. Distance from the print** (letter edit distance of the read's word to the printed word, R1 and R2, Opus classes).

| | accepted pages: n, median, share ≤ 2 | caught pages: n, median, share ≤ 2 | difference in share ≤ 2 (page bootstrap 95%) |
|---|---|---|---|
| CHURRO | 161, 4, 0.33 | 296, 7, 0.24 | +0.09 (−0.06 to +0.26) |
| typed print | 16, 1, 0.75 | 29, 1, 0.69 | +0.06 (−0.26 to +0.35) |
| typed Chinese | 17, 1, 0.94 | 51, 1, 0.76 | +0.18 (−0.02 to +0.35) |
| all | 194, 3, 0.42 | 376, 5, 0.34 | +0.07 (−0.08 to +0.24) |

Every stratum leans the way the #578 lead predicts (the misreads the judge passes are closer to the print), but no interval excludes zero. Not established on these 123 pages.

**Agreement between the adjudicators.** 1,252 differences: same class 0.76, same group (R / C / G / U) 0.81; Krippendorff's α 0.67 (0.62 to 0.72) on classes, 0.70 (0.65 to 0.75) on groups, "tentative". By Opus class, Flash gave the same group on R1 399/451, R2 103/119, R3 24/25, R4 3/4, C 295/368, G 183/266, U 10/19. The largest disagreement is G: on 72 of Opus's 266 G, Flash said the read was wrong. Per page, the two agree whether the page is still bad on 112 of 123. Every disagreement is in `results/differences.jsonl` (`cls_opus` against `cls_flash`); the scratch list with the words is `$JOB_SCRATCH/run/disagreements.jsonl`. Opus's class stands in every count above marked Opus. **Opus is the judge's own family** and may share its blind spots; Gemini 3.8 Flash, a different family, reaches the same overall result (37 accepted pages not bad, against 39), though it puts more CHURRO manuscript pages and fewer Chinese pages on the real side.

**Cross-check with #7263's adjudications.** Seven of its 11 print pages with an upheld reference error are in this set. The three it had among the accepted pages are no longer bad here (dominant G, C, G). Of its four caught pages, two stay bad here (dominant R) and two do not.

**Real misreads on served pages, recorded.** Six agreed, meaning-changing R1 misreads on typed print pages (our books; the served text still has each word) were written as `judged-pages` rows through `recordPageVerdicts` (run `judge-misses-by-kind-623`, verdict `caveat`, 5 rows; two on one page share a row): Fitzjames 1495 p.22 "wyle" for "wyse"; Taubmann p.21 "cavea" for "caveæ"; *The Gardeners Labyrinth* 1577 p.113 "thoughe" for "throughe"; Tusser, *Five Hundreth Points of Good Husbandry* 1573 p.191 "lest" for "left" and "consider" for "conster"; Marlowe, *Doctor Faustus* 1609 p.40 "Her lips lacks forth my soule" for "suckes". No page text was changed. None is invented text or a wrong leaf, so containment does not apply.

**Gallery** (for the paper): five crops from typed print pages, three of misreads the judge passed (Fitzjames "the Lorrinthees" for "ẏ Co-rinthees"; Taubmann "cavea" for "caveæ"; Taubmann "propofitum" and "VVittebergenfi", long s read as f, one crop) and two it caught (*The Gardeners Labyrinth* "hoznes" for "hornes"; Leland 1545 "Alauus" for "Alaunus"). Made by `gallery.mjs crop`; files and metadata in the paper PR.

**Known artefacts of the aligner** (they make some "still bad" pages too bad, never the reverse):
- ty-la-6a4e14c2e6c28ebd246c8899 (Balticus): a difference "caepit" against "Non qui cæpit" is an R1 under both adjudicators, but the served read has "Non qui caepit": the aligner placed "Non qui" elsewhere. Found while checking gallery picks; not in the gallery.
- ty-en-6a42c583e76baa13aa845f28 keeps "still bad" through a bracketed column read in another order (an R1 of 16 letters, "assured Friend" against "Written the latter").
- ty-en-6984e84f99e67a12430e0685: the R4 is a pencil note the read transcribed.
- ty-la-6a503c772f6539fb38937d92: the G are note-marker letters the reference omits (the G against C border).
So the re-scored rates are, if anything, slightly low.

**Changes after the preregistration** (operational only, commit a68be0295): the agy `--print-timeout` went from 300 to 540 s after a pilot call timed out, and a runner skips pages another runner has answered. Opus: 125 calls (2 pilot), all parsed. Flash: 130 calls, 7 timed out and were retried, all 123 pages answered with the image opened. This box's Claude meter went from 1% to 12% over the job (other use included); the agy pool from 69% to 66% weekly left. No paid API.

**Limits.** Both adjudicators are models reading the page image; no person looked at these pages. 55 pages are estimated from a sample of 15 differences. CHURRO additions are not studied. The cleaned catch rates have wide intervals (10 to 17 pages in the typed strata).
