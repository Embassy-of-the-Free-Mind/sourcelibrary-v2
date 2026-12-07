---
id: ustc-edition-byeye
version: 1
stage: [catalogue]
measure: judged
reader: model
image_opened: true
verdict_scale: [show, caveat, fix]
issue: [1804, 1869]
status: active
---
<!-- PRIOR ART: ustc-imprint-byeye.md (its sibling: year / place against the imprint). No method in
scripts/eval/methods/ judges whether a USTC number names the edition on our pages. -->
## ustc-edition-byeye v1 — does the USTC record the #1804 pass picked describe the edition in our scan?

**What it is for.** The USTC edition pass (#1804) linked books to USTC numbers through a judge model. Before each slice
wrote numbers readers see, a seeded sample was read blind by eye. These rows record those reads, so "who verified this
book's USTC number?" can be asked of `book_checks`.

**Sampling.** One `run_id` per slice, `ustc-edition-pass-1804-read-<slice>`: `stored`, `hidden`, `vis2`, `vis3`,
`hidden2`. Each is a seeded random draw (seeds in the #1804 thread, e.g. `stored-1804`, `hidden-1804`, `vis2-1804`) of
~40 rows the judge put at edition scope and ~10 it left unverified; the stored slice also drew replace rows. The 3
mismatched controls per slice are not recorded (they test the reader, not the book). The gate's and slice 1's
(`vis1`) answer files are not in the R2 archives, so those reads are not recorded here.

**Reader and input.** Opus, four readers per slice (`claude -p`), shown the candidate USTC records and the book's page
images (the first 12 leaves, the last 3 and the leaf the judge named), never the judge's verdict, quote or reason.
Brief: `scripts/maintenance/ustc-byeye-reads-1869/READER-edition-1804-vis2.txt` (the archived copy, from the vis2
slice; the other slices were built by the same builder, `build-read-*.mjs` in the #1804 job files).

**Pages read.** The leaf the reader cited for the imprint. Where it cited none (two rows), the leaves offered; the
reader was told it need not open them all.

**Serious.** Not applicable: the method judges the USTC link, not page text. No page_findings, no page outcome;
`frame.subject: 'catalogue'` keeps the row off `/book/<id>/checks` and out of text-check counts (`TEXT_CHECK_FILTER`).

**Verdict:**
- **show** — the reader names the record the pass picked (`names-the-pick`).
- **caveat** — several records fit and the pick is among them (`several-fit-incl-pick`), or the leaves do not let the
  reader decide (`cannot-see`).
- **fix** — the reader names another record, says several fit without the pick, or says other edition / different
  work. #1804 dropped these numbers before writing.
`verdict_source: rule`; `reader_warning: false`.

**Consistency.** Per slice, in the #1804 thread: edition rows 40/40 (vis2), 39/40 not wrong (hidden, hidden2), 40/40
not wrong (stored).

**Who writes its rows.** `scripts/maintenance/record-ustc-byeye-checks-1869.mjs`, from
`scripts/maintenance/ustc-byeye-reads-1869/edition.jsonl`.

## Versions
- v1 (2026-12-05) — backfill of the #1804 blind reads, by #1869.
