---
id: ustc-imprint-byeye
version: 1
stage: [catalogue]
measure: judged
reader: model
image_opened: true
verdict_scale: [show, caveat, fix]
issue: [1869, 1804, 1829]
status: active
---
<!-- PRIOR ART: none — looked in scripts/eval/methods/ (every method there judges page TEXT: OCR, translation,
structure; curation-check and shelf-overview judge whether a book can be shown). None judges a book's catalogue
record (year / place) against its printed imprint. ustc-edition-byeye.md is its sibling for the USTC number. -->
## ustc-imprint-byeye v1 — does the year or place we store match what the book's imprint prints?

**What it is for.** The USTC edition pass (#1804) found 691 books whose judge read an imprint that agrees with a
USTC record of another edition or work ("agrees-but-other"): mostly books whose stored year or place is wrong. #1869
corrected the ones a reader confirmed on the page image. These rows record each read, so "who checked this book's
imprint, and what did they see?" can be asked of `book_checks`.

**Sampling.** Three runs, each a `run_id`:
- `ustc-dates-1869-blind-ab` — 52 books. `picked` (census): every row whose judge's page quote agrees with USTC and
  differs from our stored value (year 18, place 14). `random`: 20 of the 277 "page year differs from ours and from the
  USTC pick" rows, ordered by sha256 of seed `ustc-dates-1869` + book id.
- `ustc-dates-1869-blind-year` — 25 page-only year candidates (`picked`), read a second time.
- `ustc-dates-1869-1829-confirm` — the five #1829 corrections (`picked`).

**Reader and input.** An Opus subagent (Claude Code Agent tool, `model: opus`), which opens the page images: a few
leaves at full size and a contact sheet of the first 8 and last 4 leaves. It is never shown the #1804 judge's verdict,
quote or reason.
- `blind-ab`: brief `scripts/maintenance/ustc-byeye-reads-1869/READER-blind-ab.md`. The reader gets two candidate
  values, A and B (ours and USTC's, order shuffled, sources not named) and says which the printed imprint agrees with.
- `blind-year` and `1829-confirm`: brief `READER-blind-year.md`. The reader gets NO candidate value and transcribes the
  imprint year itself.

**Serious.** Not applicable: the method judges the catalogue record, not the page text, so a row has no page_findings
and no page outcome, and carries `frame.subject: 'catalogue'`: it is not listed on `/book/<id>/checks`, derives no warning and
does not count as a text check (`TEXT_CHECK_FILTER` in scripts/lib/book-checks.mjs and src/lib/book-checks.ts).

**Verdict** (as of the read, against the value stored then):
- **show** — the printed imprint agrees with the stored value (`page-agrees-with-record`).
- **fix** — the printed imprint shows another value (`page-differs-from-record`). The row's note says what happened:
  corrected by #1869 (`scripts/maintenance/ustc-dates-correct-1869.mjs`, its `field_provenance` stamp cites the same
  read), held after review, or not corrected.
- **caveat** — no printed imprint for the field on the leaves shown, illegible, or the only date is not an imprint
  (a disputation date, a handwritten year) (`cannot-see`).
`verdict_source: rule`; `reader_warning: false` — a catalogue read derives no warning and no "checked" line for readers.

**Consistency.** On the 32-row census the blind A/B read agreed with USTC on 28 (87.5%). Of the 25 page-only years read
twice, the two reads agree on 24 (R29: a disputation date, excluded). Rows were written only where the page read
supports them; see #1869.

**Known blind spots.** A single title-page leaf can disagree with the colophon (R11: title 1549, colophon 1548). A
Venetian-style date (new year in March) printed as 1496 can be 1497 modern (R01, held). A reader that does not open
every leaf can miss a later imprint.

**Who writes its rows.** `scripts/maintenance/record-ustc-byeye-checks-1869.mjs`, from
`scripts/maintenance/ustc-byeye-reads-1869/imprint.jsonl`.

## Versions
- v1 (2026-12-05) — the #1869 reads.
