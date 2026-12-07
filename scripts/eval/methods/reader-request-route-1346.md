---
id: reader-request-route-1346
version: 1
stage: [ocr]
measure: judged
reader: model
image_opened: true
verdict_scale: [show, caveat, fix]
issue: [1346, 406]
status: active
---
<!-- PRIOR ART: stub-books-8181-by-eye.md and kangyur-finish-8482-by-eye.md (by-eye checks of one run's pages, same verdict
shape, but on a lane's whole output, not on single pages a reader asked for); judged-pages.md (the route judge over stored
text, no reader request); plate-reread-check.md (a re-read gated by a check, plates only). -->
## reader-request-route-1346 v1: the check of a reader-requested page read by its cell's route (#1346)

**What it is for.** When a reader asks for the English of a page whose stored transcription the reader-request lane will
not translate (an unchecked Flash-Lite draft in a language or script the re-read does not serve), the page is read by its
router cell's route. An UNTESTED cell gets the doctrine route: an agy read, then an Opus check of that read against the
page image, then, on a failed check, an Opus read checked the same way (`.claude/docs/routing.md`). This method is that
check. It answers one question for one page: does this read say what the leaf says, closely enough to translate from?

**Sampling.** None. The frame is the pages readers asked for (`feedback` rows "Translation requested for …"). Every
checked page is recorded. `frame.selection` is `picked`.

**Reader and input.** Opus with the archived page image (`archived_photo`) open, comparing the candidate read and the
stored text with the leaf at named places: every number, every proper name, the first, a middle and the last line of
the body, and every margin note. Reader in the row: `{kind: model, model, image_opened: true}`.

**Serious.** Text that is not the leaf's: O1 (confabulation), O2 (wrong-script fabrication: glyphs mapped onto a
look-alike script so that the words are not the leaf's words), O3 (a canonical text recited), or an O7 numeral that the
leaf does not carry. A serious read is never written. Other slips are `defects`: `cosmetic`, or `misleads` (a word or a
numeral that reads wrong but the line is the leaf's).

**Verdict.** `verdict_source: rule`. `fix` for a serious page, `caveat` for a page with a `misleads` defect, otherwise
`show`. The row judges the STORED text (the text readers are served); the candidate reads and why each passed or failed
go in the page note.

**Readers.** `reader_warning: false`. One requested page says nothing about the book it comes from.

**Known blind spots.** The checker reads scripts unevenly. On Sharada, Opus cannot read word for word; there the check
can only fail a read (wrong numerals, look-alike Devanagari that makes no Sanskrit), never pass one. A pass on such a
script is not recorded as `show`.

**Who writes its rows.** The reader-request lane's refused-page route (`scripts/batch/reader-request-lane.mjs`, #1346)
and sessions serving a request by hand with the same tools.
