---
stage: ocr
measure: judged
languages: [he, arc]
scripts: [Hebr]
canons: []
n_books: 4
n_pages: 61
verdict: "Four Talmud prints read whole with the zoned Opus read of #736 (Ein Yaakov Vilna 1883; Berakhot and Gittin Basel 1579; Sanhedrin 1694): 936 pages written, 1 refused by the judge, 31 non-text leaves typed and not read. A blind Opus judge read 1 page in 15 of each book against crops of each zone and accepted 60/61 (98.4%, Wilson 95% 91.3-99.7). Main-text accuracy 97.3-98.4 per book; Rashi-script zones 84.0-95.5. Invented spans on 16/61 judged pages, all single words or short phrases, mostly the standard Vilna wording for what the print has; each judged one was fixed by eye before writing."
status: informational
decision: "No router change: arm Z (Opus through claude -p) is not a bound lane and there is no Hebrew-print OCR cell. The reads are written by eye (cli-ocr apply --by-eye). The leaf→daf list (968 rows) is the input to the daf locator, a separate PR (#734); it must take a verso's daf from text continuity inside repeated scan runs, not from page_number − 1."
feeds: [route, prompt]
supersedes: []
superseded_by: null
issue: [743, 734]
router_evidence: "none — whole-book zoned Opus reads (claude -p) of four named Talmud prints; not a lane route, and no Hebrew print cell is bound"
defect_rates: "none — a judged sample of four named books, not a random defect-rate draw; per-zone figures in scripts/eval/route-judge-6740/results/talmud-tractates-743/zone-table.txt, accept and fidelity in judge-*/paired-score.json there"
---
PRIOR ART: 2026-11-22-talmud-print-zoned-736 (the 20-page pilot this extends to whole books: same prompt, crop tool and judge); 2026-10-15-gemini-4-argon-hard-hands-greek-ms-rashi-6731 (Rashi-type reader accuracy, not page layout). Neither reads whole books or builds a leaf→daf list.

## 2026-11-23 · Four Talmud prints read whole, with the daf of every leaf (#743, part of #734)

**Why.** A scholar comes for a passage by tractate and folio, in an early print they cannot easily see elsewhere. The #736 pilot showed the zoned read gets these pages right on 20 named pages. This reads four whole books so any leaf can be opened and read, and builds the leaf→daf list the locator needs.

**Books and pages.**

| book | pages | written (Z) | judge refused | non-text, typed not read | daf basis |
|---|---|---|---|---|---|
| Ein Yaakov, Vilna 1883 `69d5ac82` | 270 | 269 | 0 | 1 | running-head 213, none 57 |
| Berakhot, Basel 1579 `6adf66de` | 196 | 186 | 0 | 10 | printed 93, verso 93, none 10 |
| Gittin, Basel 1579 `6adf6ab9` | 254 | 243 | 1 (p52) | 10 | printed 121, verso 120, none 13 |
| Sanhedrin [1694] `6adfbdf0` | 248 | 238 | 0 | 10 | printed 119, verso 117, none 12 |

"Written" counts the pilot's pages (5, 4, 4, 4), which were read in #736 and re-checked here, not re-read. Ein Yaakov's 213 pages of old production OCR were replaced (revisions kept by the apply path). Each page was read from its own image. Two reads came back refused by the model (Gittin p29, Sanhedrin p198); both read on one retry. `visible` and `held` were not changed on any book.

**Arm.** Z only: one Opus 5.5 call per page through `claude -p` (subscription), `scripts/eval/talmud-print-736/zone-prompt.md`, with one change from the pilot: English notes on where a marginal entry sits are forbidden in the prompt, and `strip-check.mjs` cuts them before writing. Over 923 reads it cut 4 such lines on 1 page (pilot: 58 stripped by hand on 20 pages). It also cuts two things the reads volunteer that a reader cannot use: `<warning>` sentences about how the model saw the page (tiles, seams; 73 on 65 pages), and the reader's recalled standard daf in `<warning>` or `<vocab>` ("by its content this is Gittin 34b"), which disagreed with the printed folio on 22 of 111 Basel pages. The daf rules came in mid-job: they cut 196 such clauses on 110 pages at write time, and a fix pass applied them to the pages written before (135 pages of warnings, 183 of vocab). A gloss equal to the folio printed on the leaf is kept.

**Judge.** Blind Opus, one page a call, full page plus crops of each zone (`judge-zoned.mjs`), on 1 page in 15 of each book. Controls per book: one wrong-page item (4/4 rejected) and two same-arm repeats (8; one flip, below). Score: `paired-arm.mjs score`, R1 waived (whole books by design; by-book intervals beside the pooled figure).

| book | accept | Wilson 95% | fidelity (1-5) | pages with an invented span |
|---|---|---|---|---|
| Ein Yaakov | 17/17 | 81.6-100 | 4.1 | 3 |
| Berakhot | 12/12 | 75.7-100 | 4.0 | 5 |
| Gittin | 15/16 | 71.7-98.9 | 4.0 | 3 |
| Sanhedrin | 16/16 | 80.6-100 | 4.0 | 5 |
| pooled | 60/61 | 91.3-99.7 | | 16 |

Per zone type ("Rashi script" = every commentary or apparatus set in Rashi type):

| book | zone | n zones | coverage | accuracy | pages with invented text | mislabelled | out of order |
|---|---|---|---|---|---|---|---|
| Ein Yaakov | main | 16 | 100.0 | 98.4 | 0 | 0 | 0 |
| Ein Yaakov | Rashi script | 139 | 99.8 | 95.5 | 3 | 1 | 2 |
| Berakhot | main | 8 | 100.0 | 97.8 | 0 | 0 | 0 |
| Berakhot | Rashi script | 31 | 89.3 | 84.3 | 5 | 1 | 0 |
| Gittin | main | 16 | 99.9 | 97.8 | 0 | 0 | 0 |
| Gittin | Rashi script | 61 | 94.4 | 84.0 | 3 | 1 | 2 |
| Sanhedrin | main | 15 | 99.9 | 97.3 | 2 | 0 | 0 |
| Sanhedrin | Rashi script | 64 | 97.9 | 93.4 | 3 | 4 | 0 |

**Failures by zone type.** The main text is close to clean (two short invented spans in 61 pages, both Sanhedrin). The failures are in the Rashi-script zones, and they are of the pilot's kind: the standard Vilna wording given for what the print has (Sanhedrin p141, 52b: "לאו בשריפה" for printed "לא בת שריפה"), a wrong authority (Gittin p52: Tosafot's "רבינו משולם" read as "רבינו תם מקושר"), a book name read into a commentary (Sanhedrin p164, 41a: the name "Torah Or" read into Rashi), and the small marginal references (Masoret ha-Shas, Ein Mishpat) read at 60-80 and marked unclear. Basel's 1579 Rashi type is harder than Vilna's (84 against 95.5). Every invented span the judge named on an accepted page was corrected by eye before writing (logged in the job's `text-fixes.jsonl` and `fix-inv.by-eye.jsonl`). Gittin p52 is not written; its same-arm repeat was judged accept (the one flip in 8 repeats), so it sits at the line.

**By eye.** 1 page in 10 of each batch was opened against its image before the batch was applied, plus every judged page (92 rows of notes).

**Time.** 921 timed reads: median 141 s a page (Ein Yaakov 161, Berakhot 126, Gittin 136, Sanhedrin 142), at 2-3 concurrent calls. About 36 hours of Opus subscription time for the four books.

**The daf list** (`results/talmud-tractates-743/daf.json`, 968 rows: book, page, tractate, daf, side, basis). Built from the stored text, never from position. `printed` = a folio printed on the leaf; `verso-of-printed-recto` = an unprinted verso, with the page of the recto it backs; `running-head` = Ein Yaakov's daf without side; `none` = front matter, bound-in works, blanks. Works bound after a tractate (Piskei Tosafot, the Rosh) carry their own foliation and are labelled as sections (`sections.json`) so their folios are not read as the tractate's. By-eye overrides (`daf-overrides.json`) cover misprinted folios (recorded as the leaf's place, with `printed_as`), a print that repeats a folio number, and Rosh column letters that look like folios. The reads' own recalled daf agrees with the printed basis on 173 pages and disagrees on 13 (mostly one side or one leaf off); the printed basis is kept.

**Duplicate scans.** 62 pairs in 51 clusters (`dups.json`): Gittin 60, Berakhot 2 (p122/124 = 35a, p123/125 = 34b). Found by main-zone 5-gram Jaccard between stored reads: duplicate pairs score 0.58-1.0 and no pair of different leaves scores above 0.3. The Gittin scan repeats whole runs of leaves (p12-27 = p28-43; p44-51 = p54-61; p72-79 = p88-95; p98-107 = p108-117) and photographs two openings many times (67b/68a on p80-87 and p96-97; 54b/55a on p132-143). Several were confirmed by eye (same headers and stains).

**What the daf locator must not do.** The BSB scans run back to front, so a verso is normally the back of page_number + 1's recto — but at the boundary of a repeated run that fails: the leaf behind a verso is somewhere else. Eleven versos (Berakhot p123; Gittin p27, p51, p107, five 67b leaves, five 54b leaves) were dated by text continuity instead: the verso's main text runs on from its recto and into the next recto (Gittin p143 runs from '...דתניא' on 54a into 'נפלו ונתפצעו', and its catchword ומאי opens 55a). A word-level catchword test over all versos did not discriminate (the reads drop catchwords) and was not used. The locator should take a verso's daf from this list, pick one page of a duplicate pair, and never count both.

**Recipe rules waived.** R1 (one page per book): whole books by the brief; the sample is 1 page in 15 of each book, with by-book intervals reported.

### Replicated?

No. A random draw of Hebrew/Aramaic print pages from other books, with a second judge family, is still the cell test #736 argued for. English is not part of this job (#736: flash gets the dialectic wrong on these pages).
