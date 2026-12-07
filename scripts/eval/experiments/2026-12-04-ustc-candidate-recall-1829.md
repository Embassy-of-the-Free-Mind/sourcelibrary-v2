---
stage: metadata
measure: [judged]
languages: [la, de, it, fr, en, grc]
scripts: [Latn, Grek]
canons: []
n_books: 78
n_pages: null
verdict: "Of 78 withheld books in the #1804 gate (seed gate-1804), 28 gain a USTC record that an image-reading judge accepts: 35.9% [26.1–47.0]. Of the 54 printed books with a title page or colophon in the scans, 27 gain (50% [37.1–62.9]); manuscripts gain 0 of 17, as they should. 10 of the 28 were already among the proposed candidates and only needed the page image in front of the judge. The other 18 need a better search; the biggest single changes are the place and printer from the page as a score term (enough alone for 10 of the 18) and the page's own title words (9). Controls: the five #1829 books came back with their named records. Regression: all 369 accepted gate rows keep their record, and lists grow from 2.45 to 3.86 candidates. Decoys were refused 21 of 21 times. By eye, 19 of 20 gains match on the printed page. The 20th rests on a pencilled Hain number."
status: informational
feeds: figure
decision: "Worth making the change, in this order: (1) re-judge already-proposed candidates against the title-leaf image (10 gains, no search change); (2) in propose, score the page's place and printer against the USTC imprint, and add the page's title words to the query; (3) add the page year and bracketed imprint years ([=YYYY], YYYY [YYYY]), which are the only way to reach 4 of the gains; (4) match surname stems in either order. Not landed: ustc-edition-link.mjs belongs to job ustc-edition-pass-1804 until #1804 closes."
superseded_by: null
issue: [1829, 1804]
router_evidence: "none — a catalogue-identity measurement, no OCR or translation route"
---
<!-- PRIOR ART: scripts/catalog-coverage/ustc-edition-link.mjs (stage propose, reproduced 500/500 by lib.mjs proposeOld); 2026-12-03-ustc-work-grouping-pairs-1803.md (work grouping, not edition linking); #1804 spot-check comments (5 cases, by eye). -->
## 2026-12-04 · How many withheld books have a USTC record the search never proposed? (v3#1829)

**Why.** A by-eye spot check of the #1804 gate found that 5 of 5 withheld books had their exact USTC record, and 4 of the 5 were never shown to the judge. This measures that share across the whole withheld pool and asks what a better candidate search would buy. Derek asked on 2026-12-04: "Can we generally improve?"

**Pool** (`scripts/eval/ustc-recall-1829/pool-def.mjs`). The gate's 500 proposals (`p500.jsonl`, seed `gate-1804`) were joined to the judge on final code (`jfinal.jsonl`, 452 rows). The pool is 78 books:
- 48 with no candidate;
- 11 judged other edition and 6 judged different work;
- 12 judged unsure that are not duplicate-record cases;
- 1 judged same edition but with no record number.

43 unsure rows were left out because they are duplicate-record cases ("twins", out of scope per #1829). The issue counted 73 using `j500g`. On `jfinal` there are 17 other-edition or different-work rows, not 25. 10 rows whose judge call failed ("unparsed") are reported apart: 9 of the 10 gain, which says re-run them; it does not say search better.

**Method.**
1. *Page facts.* Sonnet (`claude -p`, sealed reader `paddle-correct-6561/opus.mjs`, opaque uids) read each book's title leaf, and its colophon where OCR tagged one, picked with `pickLeaves`. It returned author, title words, place as printed and in modern form, printer, and year as printed and as a number.
2. *Search* (`lib.mjs proposeNew`). The query uses the page's words as well as the catalogue's. It adds surname stems in either order, rare title words from the page, and the page year ±1. It also reads bracketed imprint years (`[=YYYY]`, `YYYY [YYYY]`), scores the place and printer against the whole imprint, and lets an author match alone qualify at the same year. Top five.
3. *Judge.* The same reader looked at the image beside the five candidates. Decoys were another edition, by the catalogue, of the accepted record.
4. *Controls and regression.* `proposeOld` reproduces the gate's lists 500/500. With every change off, `proposeNew` equals `proposeOld` on 89/89.

### Results (Wilson 95%)

| | gains | share |
|---|---|---|
| whole pool | 28 / 78 | 35.9% [26.1–47.0] |
| printed, title page or colophon shown | 27 / 54 | 50.0% [37.1–62.9] |
| the issue's narrower pool (no candidate + other edition + different work) | 20 / 65 | 30.8% [20.9–42.8] |
| manuscripts | 0 / 17 | (USTC is print only) |
| no title leaf in the scans | 1 / 7 | |

By stratum: no candidate 9/48, unsure 7/12, different work 3/6, other edition 8/11, same edition without a number 1/1.

**Causes.** 10 of the 28 gains were already proposed, and the image judge settles them (7 of these were "unsure"). 18 come from the new search. Ranked by the first change that is enough on its own:

| cause | gains | examples |
|---|---|---|
| place or printer read from the page | 5 | Elzevir 1634, Assertio (Geneva, Vignon 1576), Keppler (Königsberg 1648), Meinrad (Fribourg 1587), Republica Fiorentina |
| name form, Greek/Latin title, no usable catalogue title ("Opera") | 5 | Basil 679547, Gregory of Nyssa 640409, Herodian 835660, Cicero 822132, Quintilian 851768 |
| corrected year (stored year wrong, or USTC `[=YYYY]`) | 4 | Passio 1511 (stored 1515), Confessionale 1502 (stored 1480), Wier 1568 (stored 1563), Slevogt 1535 [=1635] |
| title wording from the page | 2 | Cordier 3103343, Cicero/Manutius 840408 |
| author alone at the same year | 2 | Daneau 6627, Albert 689947 |

What each change does across the 18 gains. "Enough alone" means that change by itself brings the record in. "Needed" means no gain happens without it.

| change | enough alone | needed |
|---|---|---|
| place/printer score term | 10 | 1 |
| page title words | 9 | 2 |
| surname stem, either order | 5 | 0 |
| page year | 3 | 3 |
| bracketed imprint year | 2 | 1 |
| author alone at equal year | 2 | 0 |
| page author form | 0 | 0 |

**Controls.** All five #1829 books came back with the named record and were accepted: Quintilian 851768, Basil 679547, Slevogt 2035426, Cordier 3103343 and Textor 669128.

**Regression** (catalogue only, no page facts). All 369 accepted gate rows still propose their accepted record. The mean list grows from 2.45 to 3.86 candidates.

**Decoys.** 21 were shown and 21 refused. 17 accepted books had no other-edition candidate to use as a decoy.

**By eye.** 20 gains were drawn with seed `eye-1829`, and each page image was opened beside its record. 19 of 20 match on the printed title page or colophon, 95% [76.4–99.1]. The 20th is Lotharius 745910. Its scans show no printed title or colophon, and the judge matched it on a pencilled "Hain *10209" on the pastedown. That is plausible but rests on an owner's note, not on print. Two records needed a choice between twins: Hall 1609 has Purfoot 3003948 against [Field] 3003949, and the page says Purfoot, so the judge was right. Negri 1546 has twin records 699249 and 844416.

**Corrections to our own records.** In 4 books the page's year contradicts our stored year:
- Passio septem fratrum: 1511, stored 1515.
- Confessionale (Kunhofer): 1502, stored 1480.
- Wier, De praestigiis: 1568, stored 1563.
- Epistole `6a456afd27377e70501c0def`: 1642, stored 1648, no record found.

**Cost.** 173 Sonnet calls on the subscription: 89 for page facts, 63 for judging and 21 for decoys. That is $16.98 at list price, $0.19 a book. Cash spent: $0.

**Image pick.** The run fetched images with a hand-rolled field order, not `getPageSource`. 2 of the 198 images were split pages, so the reader saw the whole spread. Both books are manuscripts with no gain, so no figure changes. `pool.mjs` now uses `getPageSource`.

**Caveat.** The page facts came from an image read. The linker would take them from the OCR of the tagged title leaf, and that path was not measured. The judge and the fact reader are the same model, and the decoys and the by-eye read are the check on that.

**Files.** The code is in `scripts/eval/ustc-recall-1829/`: `pool`, `facts`, `search`, `judge`, `score` and `regress`. Run outputs are in the job scratch (`/root/jobs/ustc-recall-1829/w/`: `score.json`, `judged.jsonl`, `eye.jsonl`), which is archived to R2.
