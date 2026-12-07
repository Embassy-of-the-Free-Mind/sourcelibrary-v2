---
stage: ocr
measure: judged
languages: [he, arc]
scripts: [Hebr]
canons: []
n_books: 6
n_pages: 20
verdict: "On 20 Talmud and Ein Yaakov print pages, a zoned Opus read (main text, then each commentary under its name, Rashi script into square letters) was accepted by a blind Opus judge on 20/20 pages against 0/20 for the production read; wrong text 0/20 against 18/20. Per zone: Rashi-script commentary accuracy 92.8 against 23.2, coverage 96 against 50, zones out of order 0 against 19. Not fixed: single-word drift toward the standard text or standard spelling in commentary zones, on 5/20 pages. Memorisation control: 5/5 censored or variant loci read as printed."
status: informational
decision: "No router change: arm Z (Opus through claude -p) is not a bound lane and there is no Hebrew-print OCR cell. The 20 Z reads were written by eye (cli-ocr apply --by-eye); 14 of them also carry English, each read against the Hebrew before apply. Next: a Hebrew/Aramaic print cell test on a random draw, the daf locator, and the 20,000-character runaway cap on dense Hebrew pages, each a separate PR (#736, #734)."
feeds: [route, prompt]
supersedes: []
superseded_by: null
issue: [736, 734]
router_evidence: "none — pilot on named Talmud passages; arm Z (Opus zoned read via claude -p) is not a lane route, and no Hebrew print cell is bound"
defect_rates: "none — a per-zone judged pilot on named passages, not a defect-rate score; per-zone figures in scripts/eval/route-judge-6740/results/talmud-print-zoned-736/zone-table.txt, accept and fidelity in paired-score.json there"
---
PRIOR ART: 2026-10-15-gemini-4-argon-hard-hands-greek-ms-rashi-6731 (Rashi-type prints: Opus 5.5 and Gemini 4 Argon read at 0.79-0.84, production 0.53; this is the reader question, not the page-layout one); 2026-10-16-g4l-hebrew-right-column-first-instruction-6769 and 2026-10-18-hebrew-column-order-check-6769 (column order on two-column Hebrew pages with Gemini; a right-column-first instruction made Gemini worse, an image check catches reversals). None of them reads a Talmud page as zones or judges per zone.

## 2026-11-22 · Does reading a Talmud page as zones fix the commentaries? (#736, part of #734; v2#8156)

**Why.** A reader comes for a passage by tractate and folio. The 1578 Basel Bavli had no text; Ein Yaakov (Vilna 1883) had text whose Rashi-script commentaries read as letter soup (p129, Berakhot 19a) and whose two-column page came out in scrambled order (p23).

**Pages (20, 6 books).** The named passages on v2#8156, found by the printed folio on the image, never by page position: Gittin 68a-b and 57a (Basel 1579, `6adf6ab9`), Berakhot 3a-b, 7a, 17b (Basel 1579, `6adf66de`), Sanhedrin 65a-b, 67a, 43a (1694, `6adfbdf0`), Bava Metzia 59a-b (Vilna 1882, `6af0d36f`); Ein Yaakov `69d5ac82` p23, 32, 53, 100, 129; the 1578 Bavli `6ac5110f` p220 (Megillah 18b) and p1036 (Shevuot 8b), drawn at random from the 1,295 pages with images. The three Basel/1694 volumes were materialised hidden from BSB for this test. The Vilna 1884 volume (`69d5ac5f`) holds Moed only and is held (#6694): not used. Tractate and daf for every page: `results/talmud-print-zoned-736/daf.json`.

**Arms.** P = production: the stored OCR where there was one (Ein Yaakov, BM), else the live OCR prompt through agy gemini-3.8-flash-low, once. Z = one Opus 5.5 call per page through `claude -p` (subscription) with `scripts/eval/talmud-print-736/zone-prompt.md`: header and folio, main text, then each commentary as its own `<note>zone: NAME</note>` block in the order a reader uses them; Rashi script into square letters; no niqqud added; abbreviations and gershayim as printed; illegible marked; "these texts are well known, transcribe the print, not the standard Vilna text". G (Gemini 4 Argon low) was not run: the agy pool was out of quota at the time.

**Judge.** Blind Opus, one page a call, with the full page and crops of each zone (`judge-zoned.mjs`, tiles from `tiles.mjs`); per zone coverage, accuracy, invented spans, mislabelled, out of order. Controls: 4 wrong-page items (all rejected), 6 same-arm repeats (0 accept flips). Score: `paired-arm.mjs score` (R1 waived, below).

| arm | accept | wrong text | fidelity (1-5) | control |
|---|---|---|---|---|
| P | 0/20 | 18/20 | 1.95 | pass |
| Z | 20/20 | 0/20 | 4.05 | pass |

Per zone type ("Rashi script" = every commentary or apparatus set in Rashi type; "other" = a square-letter commentary):

| arm | zone | n zones | coverage | accuracy (n scored) | pages with invented text | mislabelled | out of order |
|---|---|---|---|---|---|---|---|
| P | main text | 20 | 85.0 | 86.9 (19) | 16 | 5 | 2 |
| P | Rashi script | 95 | 50.4 | 23.2 (69) | 17 | 31 | 19 |
| P | other | 1 | 95 | 85 (1) | 1 | 0 | 0 |
| Z | main text | 19 | 99.9 | 97.9 (19) | 0 | 0 | 0 |
| Z | Rashi script | 105 | 96.2 | 92.8 (104) | 5 | 3 | 0 |
| Z | other | 1 | 100 | 99 (1) | 0 | 0 | 0 |

Pages with any invented span: P 19/20, Z 5/20. Z's were single words or short phrases: a wrong amora (רב יוסף for printed רב יהודה), the standard spelling for the printed one (מוצאת for מוצת), an added דר״ה, a header word not printed (נר מצוה), a made-up gloss (פי׳ ארז for פי״ן), אמאי for שמא, אלא for שלא. All were corrected by eye before writing (`by-eye.jsonl`).

**Memorisation control (by eye, image open).** Five loci where the print differs from the standard text: Gittin 57a (the third necromancy not printed), Berakhot 17b (no "כגון ישו הנוצרי"), Berakhot 7a (censor's צדוקי for מינא), Sanhedrin 43a (the Yeshu baraita cut, the lower third left blank) and Sanhedrin 67a (the ben Stada passage, printed in full in 1694). Z gave the print 5/5; P gave the print 4/5 and lost one line to garble. Neither arm recited the standard text.

**What the zone prompt fixed.** Commentary coverage (50 to 96), Rashi-script accuracy (23 to 93), order (19 zones out of order to 0), right column before left. **What it did not.** Single-word drift toward the standard text in commentary zones (5/20 pages); small marginal references missed; the reads added English notes on where a marginal entry sits (58 lines stripped before writing; the next prompt should say "marginal entries one per line as printed; never say where they sit"). The live OCR prompt's "left column first" is wrong for Hebrew pages (the Ein Yaakov p23 scramble), but the fix is not a sentence: #6769 measured that a right-column-first instruction made Gemini worse, and an image check is what works.

**Time.** Z about 135 s a page. The whole 1578 Bavli (7,422 pages) at two concurrent calls is about 140 hours of Opus subscription time; only 1,295 of its pages have images in R2 today.

**Written.** All 20 Z reads, through `cli-ocr.mjs apply --by-eye` (run `cli-ocr-20261122031112-1629206`), each opened against its image; 8 hand-corrected. Then translated through `cli-translate.mjs` on the live route (agy gemini-3.8-flash, `--own-leaf`, one instruction line: each zone under its own name, the argument's speakers visible, keep-terms glossed). Every English read was read zone by zone against the written Hebrew by an Opus reader before apply (`translation-reads.json`). First reads passed on 14/20 pages. The six failures were a lost negation, a question turned into a statement, the questioner's open "תיבעי לך" given to Rav Sheshet, a scrambled opening, invented author names in glosses, and a commentary note cut down to a summary. Each got one fresh read: 3 then passed and 3 failed again (Sanhedrin 65b, Sanhedrin 43a, Berakhot 3b; left untranslated). Written: **14 pages**. The door refused three Ein Yaakov pages that passed the read (p23, 32, 53) as `runaway`: their English runs 21,127 to 23,707 characters against the 20,000 absolute cap in `isExcess`. Dense Hebrew/Aramaic with abbreviations runs about 2x in English, so a full Ein Yaakov page with its commentaries crosses the cap while healthy. Bava Metzia 59b was first refused as `absorbs-neighbour`, because the book's length ratio K was set by the Gemara-only English stored on 59a; it was written once 59a's full English was. Translation took about 40 to 145 s a page.

The dialectic is where flash goes wrong: who asks and who answers, a question read as a statement. On Talmud pages, a reader check of the English against the Hebrew is not optional before writing.

**What the daf locator needs from `daf.json`** (`src/lib/locus.ts`, `.claude/docs/invariants/canonical-loci.md`; a separate PR). The Talmud is mechanism A, folio and side. Where the folio is printed varies by edition: the Basel rectos print it as a Hebrew numeral, the Vilna 1882 print gives an Arabic page number (118 on BM 59b) and no Hebrew folio, and the Basel versos print nothing. A verso therefore needs its own basis, `verso-of-printed-recto`, kept apart from a frame interpolated from page position, which the rule still forbids. The BSB scans run back to front, so the verso of a recto is page_number − 1. Scans are duplicated (Gittin p86 = p96, p87 = p97, p132 = p134), so a locus can have two pages, and the locator must pick one, not count both. Ein Yaakov running heads give the daf without a side, several Ein Yaakov pages share one daf, and its printed page numbers are the volume's own and are not loci: they anchor to a daf range, not a side.

**Recipe rules waived.** R1 (one page per book): the brief names passages and censored control leaves, so pages cluster in 6 books (up to 5 from one); the result is 20/20 against 0/20, so the clustering does not decide it.

### Replicated?

No. A random draw of Hebrew/Aramaic print pages outside the named passages, with a second judge family, is the cell test this pilot argues for.
