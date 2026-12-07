---
stage: metadata
measure: judged
languages: []
scripts: [Latn]
canons: []
n_books: 500
n_pages: null
verdict: "On a seeded draw of 500 visible early printed books with no USTC number (1450–1700), 452 (90.4%) had USTC candidates, the Sonnet judge called 370 (74%) the same edition, and the final rule (#1816) puts 246 (49%) at edition scope and 123 at unverified. Every book a blind Opus reader opened that ends at edition named the same USTC record: 69/69 (nominal Wilson lower bound 94.7%; the 69 pool purposive groups). A place alone never promotes: 4 of 17 place-only rows rested on a dedication, a dating clause or a cover sheet. Run-to-run on 100 books: 94 gave the same verdict and number, and no book was ever edition scope with two different numbers."
status: adopted
decision: "Edition scope needs an equal year, a printer quoted from the printed leaf that agrees, nothing that differs, the printed year (when parsed) equal to USTC's, no twin record, and a quote on a printed leaf that is not a cover sheet (#1816, src/lib/edition-key.ts). Stored numbers are judged again with --stored (#1830). Full pass written by ustc-edition-link.mjs apply; counts on #1804."
feeds: [surface]
landed: ["scripts/catalog-coverage/ustc-edition-link.mjs", "src/lib/edition-key.ts"]
supersedes: []
superseded_by: null
issue: [1804, 1796, 1712, 1685]
router_evidence: "none — a catalogue-link measurement, no OCR or translation route"
---
PRIOR ART: `2026-12-03-ustc-stored-id-edition-check-1685.md` measured the numbers ALREADY stored (65% same edition), not a linker that writes new ones. The November run `ustc-edition-link-7761` judged 6,893 books on the year alone, with no imprint reading; it verified nothing by itself and is used here only as a second vote.

## 2026-12-04 · Can we give each early printed book the number of its exact USTC record? (#1804)

**Why.** Derek, 2026-12-03: "So can we align our books to USTC?" Before this, readers saw a verified USTC number on 17 books.

**Design.**
- Frame: visible books, 1450–1700, in USTC's languages, with no `ustc_id`. Draw: `propose --sample 500 --seed gate-1804`.
- Judge: `claude -p --model sonnet` (subscription), on the leaf picker from #1814 (judge `v3-leaves`).
- Rule: `apply` dry run under the final rule (#1816).
- By-eye check: a blind Opus reader saw our page images and the USTC record, never the judge's verdict, quotes or reason. Four mismatched controls were mixed in, and the reader called all 4 different_work.
- Groups read by eye:
  - gate40, a seeded 40 drawn from the old rule's edition rows;
  - every place-only row (17);
  - every row with a near-sibling record (20), re-read with all same-year records shown;
  - 15 seeded unverified rows;
  - 8 of the 17 edition rows with no parseable page year.
- Stability: 100 gate books judged twice. Intervals are Wilson.

**Result (gate).**

| | n | share |
|---|---:|---:|
| with USTC candidates | 452 / 500 | 90.4% |
| judge: same edition | 370 | 74% |
| unsure / other edition / unparsed / different work | 55 / 11 / 10 / 6 | |
| edition scope (final rule) | 246 | 49% |
| unverified | 123 | 25% |

- **By eye, every edition-scope book read: 69/69 agree.** gate40: 33 still at edition, 33/33 agree [89.6–100%]. The other 7 left edition after the re-judge.
- **Place only:**
  - 17 rows read, and all named the right number.
  - In 4 of them the "place" was a dedication, a dating clause or a library cover sheet. So place alone no longer promotes (#1816).
  - 6 of the 17 reached edition after the re-judge read the printer; all 6 agree by eye.
- **Twins:** of the 20 rows re-read with every same-year record shown, 16 were uniquely the judge's record. The other 4 fit several records, so they are now twins and stay unverified.
- **Unverified:** 15 rows read: 12 same edition, 3 with no imprint visible, 0 wrong. These are mostly right numbers whose page prints no printer we can read.
- **Leaf check:** 10 `agrees` readings on 9 rows were downgraded to `unconfirmed`, because their words did not stand on the leaf the judge named. 2 more were downgraded by the cover-sheet rule.
- **Run-to-run (100 books):**
  - same verdict 96, same verdict and number 94, same scope 95;
  - no book was ever at edition scope with two different numbers.
- **November vs new:** 243 gate books were judged by both runs. 169 were same_edition in both, and 168 of those name the same number.
- **Stored numbers at edition scope on the year alone (26):**
  - 19 have pages and were judged again: 9 stay at edition, 10 leave it, and none was replaced.
  - 7 have no pages and are handed to #1712.

**Full pass.**

Four writes on 2026-12-04, 07:13–07:20Z, after the release that carries #1813 (the CSV, geocoder and DOI text read edition scope only). Each write had its own seeded blind Opus read and an independent reader's review (no blocking objection), an undo dry run that restored every book, and a backup on R2 (`sl-corpus-snapshots/jobs/ustc-edition-pass-1804/backups-and-verdicts-20261204T0720Z.tgz`).

| run | books written | edition | unverified | blind Opus read of edition rows |
|---|---:|---:|---:|---|
| gate 500 | 369 | 246 | 123 | 69/69 (above) |
| visible, no number, slice 1 | 4,445 | 2,415 | 2,030 | 40/40 [91.2–100] |
| stored numbers re-judged (`--stored`) | 3,526 | 1,717 | 1,809 | 35 same + 5 several-fit, 0 another record [91.2–100 not wrong] |
| hidden with page text, part 1 (`--hidden`) | 3,839 | 2,753 | 1,086 | 38 same, 1 several-fit, 1 another record (dropped) [87.1–99.6 not wrong] |

- **What readers see:** 4,387 live books (visible, with pages) carry a USTC number at edition scope, up from 17. 2,760 hidden books carry one too; readers see it only if a book is made visible. At 1 in 40 in the hidden read, about 70 of those may name a same-imprint twin.
- **By century (USTC year), visible / hidden:** 15th 216 / 16; 16th 1,923 / 858; 17th 2,234 / 1,870; the year 1700 14 / 16.
- **By language, visible:** Latin 2,850, German 736, French 271, English 165, Dutch 124, Italian 119, Greek 92, Hebrew 15, Spanish 13, Portuguese 2. Hidden: Latin 2,658, German 57, Greek 16, Italian 11, French 8, English 7, Dutch 2.
- **Stored numbers by old `match_method`** (3,526 rows written; confirm·edition / confirm·unverified / replace·edition / replace·unverified / keep): supabase_reconciliation 506/145/103/73/242; ai_tool_calling 462/301/87/101/207; word_overlap 264/164/230/234/273; edition-judged 58/52/1/0/8. Of 1,165 word_overlap numbers judged, 464 (40%) are replaced by another record; this answers #1712 on the whole population. In no blind read did the reader prefer the old stored number over a replacement.
- **November vs new (second vote), visible slice 1:** 4,116 books judged by both; 2,715 same_edition in both, and 2,691 (99.1%) of those name the same number. 300 November `unsure` became same_edition, 167 November same_edition became `unsure`, 43 became other_edition. The stored and hidden runs have no November overlap.
- **Screened out before writing:** 260 rows on books under a text-integrity hold (wrong-leaf, shift, invented, contained…), because the quote may not come from the leaf it names; 12 stored replaces on books with a DOI (a new Zenodo version is a decision of its own). 472 rows say other edition or different work while an imprint reading `agrees`: mostly books whose stored year is wrong; kept as a file.
- **Not yet done:** about 6,390 visible books with no number (judging on gex45, job `ustc-vis2-judge-1804`; each slice gets its own blind read before writing) and 1,937 hidden books. Hidden books without page text (about 70,800) are out: no page to verify against.
- **Undo:** `ustc-edition-link.mjs undo --run <run> --in <backup> --apply`, then `materialize-edition-keys.ts --ids-file <ids>`.

**What this does not show.**
- No person has looked at these books. The by-eye reader is Opus.
- The 69 are not a random draw from the 246.
- `year_on_page` is the judge's own field and is not checked against the leaf text.
- `twinOf` missed 5 twins that were caught by eye.
- The full pass gets no by-eye overlay beyond its own sample (below).
