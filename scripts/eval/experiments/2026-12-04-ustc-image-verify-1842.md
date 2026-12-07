---
stage: metadata
measure: [judged]
languages: []
scripts: []
canons: []
n_books: 100
n_pages: null
verdict: "Reading the imprint from the page IMAGE verifies 24 of the 70 gate rows whose OCR showed no imprint (34% [24–46]); 22 of the 44 whose USTC record prints a place or printer. Plain decoys refused 162/163 (99% [97–100]), look-alikes 25/25; by eye 17/20 right, 0 wrong, 3 unsure. Positive controls (OCR-verified rows, read blind): 27/30 verify. A rule for books that print no imprint passes 11 of 26 and accepted 0 of 80 decoys, but its last clause was written after one look-alike slipped through, so it needs fresh decoys. The leaf count passes both positive controls on the 'sides' reading and is a weak tie-break: it settles 2 of 14 twin rows and 2 of 55 unsure rows."
status: undecided
feeds: guard
decision: "Wire the image check, after its rule is tested on a fresh decoy set (the 162/163 is post-tuning; the held-out control rows give 73/73), into the USTC linker for rows with no OCR imprint read, under imageAllowsEdition (printer agrees, plus place or year, nothing differs, title not another work), after #1804 closes. Keep the imprint-less rule out of the linker until it is tested on a fresh decoy set. Use the leaf count only to report, not to pick."
superseded_by: null
issue: [1842, 1804]
router_evidence: "none — judges a catalogue link, not page text"
---
## 2026-12-04 · USTC linking: verify from the page image when the OCR shows no imprint (#1842)
<!-- PRIOR ART: the #1804 third check (one leaf image + one record per call, gex45:/root/jobs/imgcheck-1796, comment 7396903675) measured a reader that is SHOWN the record; scripts/catalog-coverage/ustc-imprint-check.mjs reads the imprint from OCR text. This entry measures a blind image read, the new stage scripts/catalog-coverage/ustc-image-check.mjs. -->

**Question.** In the #1804 gate (seed `gate-1804`, final judge run `jfinal.jsonl`, 452 rows) the judge chose a USTC record for 370 books, and 70 of them stay unverified only because the OCR showed neither place nor printer. How many does a read of the page image verify, at what error, and what can be done for books that print no imprint at all?

**The 70** (recounted, same as the issue): USTC imprint printed in full 31, partly bracketed 13, `s.l.`/`s.n.` 12, wholly bracketed 14.

**Design.** All calls are `claude -p --model sonnet` on the job box's subscription login; no API key, no Gemini. Writes nothing to any database.
1. **Sheet.** One contact sheet per book of the first 8 and last 4 leaves (all leaves when 12 or fewer), each tile labelled with its leaf number: which leaf is the title page, which has a colophon. When the leaves read from it show no printed imprint, a **second sheet** (leaves 9–16 and the 8 before the last 4) is asked, for a title page after endpapers and plates and an incunable colophon before its register and binding.
2. **Read, blind.** Each named leaf at 1800 px. The reader is shown **no record**: it gives the leaf kind and copies place, printer and date exactly as printed. Handwriting, labels, bookplates, slips, privileges, datelines and another work's title page are named in the prompt as not an imprint.
3. **Compare.** One text-only call per leaf: the transcription against every record of the row (the judge's candidates plus the decoys) unmarked, in a fixed shuffle. Per record: place and printer agree/differ/not printed, title same/other/unknown, and the words matched.
4. **Code decides.** "agrees" stands only if the matched words are in the transcription; the year is compared in code (`pageYear`); a field only counts from a printed title page or colophon. Rule `imageAllowsEdition`: the printer agrees, the place or the year agrees, nothing differs, and the title is not called another work.

Decoys cost no image call, because the read is blind. Per row: the judge's other candidates; from `ustc_editions`, up to 2 other editions of the same work (`work_cluster_id`; another year, place or printer), 1 same-work record with the same place, printer and year, and 1 other book of the same place and year. **Plain** decoys differ from the chosen record in year, place or printer; **look-alikes** share all three.

**Result: the 70.**

| USTC imprint | Rows | Verify | Nothing printed found |
|---|---|---|---|
| printed in full | 31 | 17 | 10 |
| partly bracketed | 13 | 5 | 8 |
| `s.l.`/`s.n.` | 12 | 0 | 12 |
| wholly bracketed | 14 | 2 | 12 |
| **all** | **70** | **24 (34%, 95% CI 24–46%)** | |

The first sheet alone verified 18 of 70. The second sheet added 6, at 31 more calls. The 22 printed-imprint rows that do not verify: 13 incunables and early books where no read leaf prints place or printer (the colophon is beyond both sheets, or the copy lacks it); 5 where only the year is printed; 1 where the title page names the printer without place or year (Aldus); 1 reader misread (Oxford 1616, a dark microfilm read as "DIONIÆ … 1676", refused because place and year differ); 1 whose "title page" is another work bound first (Redman, *De iustificatione*, in the book linked to *Contra impios blasphematores*); 1 where the place and the year agree but no printer is printed (Estienne, 1512).

**Decoys.** Plain refused **162/163** (99%, 95% CI 97–100%). The one accepted is USTC's 1700 record of a 1696 Altdorf disputation with the same pagination. The page prints no year in its imprint, and the linker's own year gate (our 1696 against 1700) already refuses it. Look-alikes refused **25/25** (95% CI 87–100%). Before the title clause, the rule accepted 13 decoys, and 12 were another work by the same printer in the same year. The clause refuses all 12 and costs one real row, the Redman leaf above, which it should refuse. **The title clause was added after seeing these decoys, so 162/163 and 25/25 are not independent error rates.** The held-out figure is from the positive-control rows below, which ran after the clause existed: 73/73 plain decoys refused.

**Positive controls.** 30 rows the linker verifies from the OCR (place and printer agree, seeded draw `iv1842`), the cited leaf read blind: **27/30 verify** (90%, 95% CI 74–97%). The 3 that do not: a privilege leaf (the Geneva/Chauvin row the #1804 third check flagged: rightly refused); a title page printing M.DC.LI against USTC's bracketed [1650]; one leaf the comparer called another work. Plain decoys on these rows: 73/73 refused. Look-alikes: 9/14 refused; all 5 accepted are records `twinOf` already withholds (duplicate USTC records of one edition).

**By eye.** Seeded draw `iv1842-eye`, 20 of the 24 newly verified rows. A second reader (an Opus subagent) opened every image beside the record: **17 right, 0 wrong (95% CI 0–16%), 3 unsure**. The 3: a Petri title page that prints no year, for a work Petri printed more than once; a USTC record whose year field (1504) and imprint (1512) disagree; a colophon that names no work (Wittenberg, Crato heirs, 1585).

**Books that print no imprint (the 26 `s.l.`/`s.n.` and wholly bracketed).** Proposed rule. Every clause must hold:
1. USTC gives neither place nor printer as printed;
2. the image read found the book's own title page, and it prints no place and no printer;
3. the printed year agrees, or none is printed and USTC's year is bracketed;
4. the comparer calls the title the same work;
5. no other compared record of that year is the same work: either 60% of its title words are shared, or it too lacks an imprint and its title opens with the same word;
6. our page count fits the record's pagination.

Passes **11/26** (42%, 95% CI 26–61%). Decoys: plain 64/64 refused and look-alikes 16/16 refused. The first version of clause 5 (shared words only) accepted 1 of 16 look-alikes: a third anonymous 1619 printing of *Ursach und Bedencken* with reworded title wording, which neither the word overlap nor USTC's `work_cluster_id` links to the other two. Clause 5 was widened **after** seeing that case, so 0/80 is not an independent error rate. Not recommended for the linker until it is tested on fresh decoys, for example the imprint-less rows of the full #1804 pass.

**Leaf count as a tie-break (no model calls).** USTC pagination is converted to printed sides (`ff.` ×2, `col.` ÷2, corrections such as "101 (= 110)" count the correction). A record fits when our `pages_count` minus its sides is in [−4, +16] or within −5%/+12%. This tolerance was calibrated on the 237 linker-verified rows with a countable pagination (205 fit). The first, wider guess failed the second positive control. Positive controls on the **sides** reading: `6a42dd84…` (37) picks 3094344 over 3093907, PASS; `6ac5047b…` (985) picks 4285 over 731, PASS. The **openings** reading (one image per spread) fails both, so our count is of sides. On the 251 rows the linker verifies (`expectedScope` with `twinOf`, recomputed), the chosen record fits 213 of 237 countable rows. Over all candidates, the count picks the chosen record 124 times, picks another once (a two-volume set record against our one-volume scan), and cannot decide 126 times. **Twin rows: 14** here (`twinOf` repeated read-only on `same_edition` rows; the job's dry run counted 19 on its plan). It settles 2, both against the judge's pick between near-duplicate records (Taeda Trifida `ff. [16] 303 [4]` against `pp. [32] 303 [4]`, our 352 images; a 1620 pamphlet of `ff. [20]` against `ff. [12]`, our 26). Most twins have the same pagination. **Unsure rows: 55.** It settles 2. In 29 several candidates fit, in 7 none fits, and in 17 a candidate has no countable pagination. It is a check worth reporting, not a picker.

**Printed year ≠ our stored year** (step 7; a list, nothing corrected). The OCR read an imprint whose place or printer agrees (or was read but unconfirmed) and whose printed year is not ours:

| Book | Title | Stored | Printed | USTC | Leaf | Likely |
|---|---|---|---|---|---|---|
| `6a517a3b7b27c8e8d57f2167` | Textor, *Institutiones succincte* | 1516 | 1517 | 1517 | 5 | our year is wrong (colophon February 1517) |
| `6a4c52a4337431dba34fef3d` | *De Natura Politices* | 1668 | 1679 | 1668 | 1 | our copy may be the 1679 printing |
| `6a4c60344f9f1be4c86c09df` | Bensheim, *Tractatus* | 1699 | 1689 | 1699 | 1 | ten years apart: check the scan |
| `6a4eab0551c8b82b11e89c70` | *Positiones legales disp. VII* | 1593 | 1592 | 1593 | 1 | one year |
| `6a455cf789beae48d3af8f54` | *Formula vivendi canonicorum* | 1496 | 1497 | 1496 | 33 | one year |
| `6a4a799bd1c07a59a751404e` | *Hymnus natalitius* | 1594 | 1593 | 1594 | 5 | one year (a Christmas piece) |
| `6a26c3c4aad44c98627cb68c` | *SchreibCalender* | 1650 | 1651 | [1650] | 5 | a calendar for the next year |
| `6a26c37baad44c98627ca1c0` | *SchreibCalender* | 1654 | 1655 | 1654 | 1 | a calendar for the next year |
| `69b221d008069e96e843147d` | Aldine *Institutionum grammaticarum* | 1514 | 1507 | 1514 | 18 | the date is a preface's, not the imprint |
| `6ac4fed94ba7223afef8afe8` | Glarean, *Musick* | 1559 | 1554 | 1559 | 161 | judged other edition |
| `6a084fc215c643eb1af45b1d` | Quintilian | 1522 | 1521 | 1522 | 475 | judged other edition |
| `bb7bfc2d-b703-4c8e-8fdf-99040bf4db4b` | Weyer, *De praestigiis daemonum* | 1563 | 1568 | 1564 | 5 | judged other edition |

The image read added one more (Oxford, "1676"), and it is a misread (Barnes printed 1585–1618). It is left out.

**Cost.** 347 Sonnet calls (70 + 31 sheets, 152 reads, 94 compares; 8.5 s median), $21.97 list-price equivalent, subscription only. Week on account@example.com: 70% → 71%. One Opus subagent opened the 20 by-eye images. Per book on the 70: about 5 calls, about $0.31.

**Deviations.** The first-sheet prompt (70 calls, run through `scripts/eval/paddle-correct-6561/opus.mjs` before the stage existed) told the model "every leaf of the book" for books longer than 12 leaves; the tiles' labels showed the gap. Those answers were reused, not re-asked. The stage's prompt says "its first 8 leaves and its last 4".

**Files.** `scripts/eval/ustc-image-verify-1842/` holds `run.mjs` (driver and decoys), `score.mjs`, `analyse.mjs` (steps 4, 5, 7) and `sheets.mjs` (first sheet). `results/` holds the stage output for the 70 and for the 30 controls, the keys, every model answer (`answers.jsonl`), the call ledger and the by-eye answers. Images stay in `$JOB_SCRATCH` (archived to R2).
