---
stage: metadata
measure: [judged]
languages: [la, de, it, fr, en, grc]
scripts: [Latn, Grek]
canons: []
n_books: 5753
n_pages: null
verdict: "The wider USTC candidate search (propose --wide, page facts from stored OCR, Haiku judge) adds an edition-scope number to 8.0% [5.4–11.6] of a fresh draw of 300 live books that had none, and keeps 16 of the 28 gains the #1829 image read found. By eye the gate passed 37/37 [90.6–100]. Full pass: visible slice 38/40 not wrong (37/40 confirmed), written 313 after holding out 139 more rows; the 26 read rows among the written 313 are 25 exact, 1 cannot_see, 0 wrong. Live edition-scope count 8,224 → 8,537. Hidden slice 37/40, below the 38/40 bar, not written."
status: informational
feeds: figure
decision: "Wrote 313 visible books at edition scope (run ustc-edition-link-1829-vis, undo tested 313/313). Hidden slice not written: it needs a sibling-record screen first (12 of 40 read rows were several_fit; wrong rows were a respondent issue, a dated vs undated issue, and a tome). Annual forecasts and calendars are a systematic trap and are dropped."
superseded_by: null
issue: [1829, 1804]
router_evidence: "none — a catalogue-identity measurement, no OCR or translation route"
---
<!-- PRIOR ART: 2026-12-04-ustc-candidate-recall-1829.md (the measurement this pass puts into the linker, image read not OCR); 2026-12-04-ustc-haiku-judge-1859.md (the judge gate); #1804 pass comments (screens, by-eye method, undo). -->
## 2026-12-07 · The wider USTC candidate search, gated and run (v3#1829)

**Why.** #1829 measured that a wider candidate search finds a record the judge accepts for 35.9% of the books the #1804 pass withheld, with page facts read from images. This builds that search into `scripts/catalog-coverage/ustc-edition-link.mjs` (`propose --wide`, PR #1913), feeds it page facts from STORED OCR instead of images (never measured before), gates it, and runs it over the live books with no edition-scope number. Haiku is the judge (#1859). Derek said go on 2026-12-07.

**What readers see.** A number is shown only at edition scope: the year agrees and the place or printer is quoted from our own page. Nothing else this pass found is written.

### Method
1. *Page facts.* Place and printer quoted by the #1804 judge (`imprint_check`) where it exists; otherwise one Haiku call on the stored OCR of the leaves `pickLeaves` chooses.
2. *Search* (`propose --wide`): place and printer scored against the USTC imprint; the page's title words in the query; page year ±1 and bracketed imprint years; surname stems in either order; author alone at the same year.
3. *Judge:* `judge --judge-model haiku`.
4. *Blind by-eye read:* 4 Opus readers see only the USTC records and our page images (first 12 leaves, last 3, the named leaf, via `getPageSource`), never a verdict or a model name. Controls: one book's leaves against another sampled book's records. Decoys: another edition of the same work. Bar: 38 of 40 not wrong; a row where several duplicate records fit and the pick is among them counts as not wrong.

### Gate (nothing written)
Pool of live books, 1450–1700, USTC languages, printed, with page text, no edition-scope number, no hold: 5,375 (3,552 visible, 1,823 hidden). Fresh draw of 300, seed `wide-1829`, sha256(seed:book_id).

| set | n | judge accepts | at edition scope |
|---|---|---|---|
| withheld 78 of #1829 | 78 | 17 (21.8% [14.1–32.2]) | 13 (16.7% [10.0–26.5]) |
| fresh draw | 300 | 63 (21.0% [16.8–26.0]) | 24 (8.0% [5.4–11.6]) |

Fresh draw by stratum (accepts / edition): unsure 24/6 of 103; never had a candidate 18/7 of 127; unparsed 11/8 of 19; other edition 7/1 of 27; different work 2/1 of 20; same edition not written 1/1 of 4.

**OCR path vs image read.** Of the 28 gains the #1829 image read found, the OCR path proposes and the judge accepts the same record for 16 (57% [39–74]), 12 at edition scope. The rest of the gain needs the image read (#1842).

**By eye.** The gate produced only 37 edition rows, so all were read; the bar was taken as ≥36/37. Result 37/37 not wrong [90.6–100]: 31 exact, 6 several_fit (duplicate USTC records of one edition). Controls 3/3 rejected, decoys 3/3 refused.

### Full pass
**Visible** (3,552 books): candidates for 2,934; judge same_edition 990, unsure 923, different_work 807, other_edition 213, unparsed 1. 452 same_edition rows reach edition scope (338 more would only be stored unverified, 116 hit a flagged twin, 84 have a year off by more than one; none written).
- Screens re-read before the write: page-text and OCR-read holds 0, the #1858 show-through rule 0.
- By eye, 40 edition rows: 33 exact, 4 several_fit, 1 cannot_see, 2 wrong → 38/40 not wrong (95% [83.5–98.6]), 37/40 confirmed. Controls 3/3, decoys 3/3.
  - Wrong: a Bathodius *Prognosticon* whose printed M.D.XCVI is the year forecast, not the year printed; a Gabuccini, Venice 1547 with three USTC records (Scoto / Scoto : Griffio / Griffio) that `twinOf` did not flag.
- Independent read (Fable, no blocking objection). Held out before the write: 114 rows whose candidate list holds another record with the same place, year and work or title (unflagged siblings); 25 whose number lands on more than one of our books; 3 German books given a Latin record (698840); 3 the readers did not confirm; 2 annual forecasts. **Written: 313.** The 26 read rows among them: 25 exact, 1 cannot_see, 0 wrong (not wrong 26/26 [87.1–100]).
- Live books with an edition-scope USTC number: **8,224 → 8,537**. Read back 313/313.

**Hidden** (1,823 books): candidates for 1,739; same_edition 675; 170 at edition scope after 3 forecasts dropped. By eye 37/40 not wrong (25 exact, 12 several_fit, 3 wrong), below the bar. **Not written.** Wrong: a respondent issue (Wech, Dillingen 1669), a dated issue against an undated one (Bonfini, Basel 1572), one tome of a multi-volume set (Marchant, *Tribunal sacramentale*).

### Failure classes found
1. Annual forecasts and calendars: the printed year is the year forecast. Drop them.
2. Sibling records `twinOf` misses: same place, year and work, different printer form or issue. 12 of 40 hidden read rows were several_fit.
3. Respondent issues of a dissertation, dated vs undated issues, tomes of a set: same title leaf, different record.

### Undo
```
node --env-file=.env.production.local scripts/catalog-coverage/ustc-edition-link.mjs undo --run ustc-edition-link-1829-vis --in scripts/maintenance/backups/ustc-edition-link-1829-vis-1796663094309.json --apply
npx tsx scripts/maintenance/materialize-edition-keys.ts --ids-file=scripts/maintenance/backups/ustc-edition-link-1829-vis-1796663094309.ids.txt --apply
```
Backup on R2 `sl-corpus-snapshots/jobs/ustc-wide-search-1829/backups/`; dry run 313/313; a one-book pilot was written and undone 1/1.

### Cost
Haiku, whole job: 6,689 calls; 40.4M cache-create, 9.2M output, 50K input tokens. The login week read 80.4% at the start and 71.9% at the end (the rolling window fell to 71.4% midway), so a few points at most, well under the 25% line.

### Left
- Hidden slice: needs a sibling screen before any write (verdicts kept in `full-archive.tgz`).
- 134 held-out visible rows; the three German books given 698840 need a metadata check.
- Whether the daily geocoder places the new books from these numbers, and whether undo removes those dots, is untested.

Outputs: R2 `sl-corpus-snapshots/jobs/ustc-wide-search-1829/` (`gate-archive.tgz`, `full-archive.tgz`, `backups/`).
