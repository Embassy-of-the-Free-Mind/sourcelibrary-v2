---
id: household-publish-image-check
version: 1
stage: [ocr]
measure: judged
reader: model
image_opened: true
verdict_scale: [show, caveat, fix]
issue: [2053]
status: active
---
<!-- PRIOR ART: plate-reread-check.md (named pages, one blind Opus reader, but it judges a re-read of a map, not a
quotation against its leaf) and curation-check.md (books picked by hand, but it judges whole books, not the quoted
lines). This read asks whether a printed quotation stands on the leaf it links to; neither method's rubric says that. -->
## household-publish-image-check v1 — does each quotation in The Household Book stand on the leaf it links?

**What it is for.** The Household Book (JDerekLomas/conceptual-histories#43) quotes Source Library pages and links
each quotation to its page. Before it was published as an article, every cited page was opened as an image to answer:
are the quoted words on this leaf, does our transcription of them match the scan, and is the leaf from the book named?
It says nothing about the rest of the page, the book or the corpus.

**Sampling.** None: `frame.selection` is `picked`. The pages are every Source Library page the book cites (183 pages:
quotation pages and picture pages).

**Reader and input.** Opus subagents (Claude Code `Agent`, `model: opus`), a batch of pages each, with the page scan
(2000 px, plus crops of the full scan on demand), the stored OCR, the stored English (truncated) and the quotations
printed from the page. Brief: the job's `JUDGE.md`. Reader in the row: `{kind: model, model, image_opened: true}`.

**Serious.** A page is serious when the judge's verdict is `stored_text_wrong`: the stored transcription of the quoted
region is not what the leaf carries (invented text, class kind `confabulation`; or the text of another leaf, kind
`wrong_leaf`). `pass_minor` (the quotation is on the leaf, our transcription of it differed in small ways, since
corrected in the book) is `minor`; `pass` is `clean`.

**Verdict.** `verdict_source: rule`: `fix` for a serious page, `caveat` for `pass_minor`, else `show`.

**Readers.** v1 rows do not warn readers and give no "checked" line (`reader_warning: false`): only the quoted region
was compared, so a "checked" line would overstate what was read. The serious pages were contained by hand in the same
run (v3 #2053), not by the recorder.

**Known blind spots.** One reader, one read per page. Only the quoted lines are compared with the scan; the rest of the
stored text is glanced at. The English is not judged.

**Rows written by** `scripts/articles/household-image-check-record.mjs`, one row per book. Evidence: the judge's
`all.jsonl` in the job scratch (box:gex45, archived to R2) and `books/household/image-check.jsonl` in
conceptual-histories; each row carries the judge's note per page in `page_notes`.

**Versions.** v1 — 2026-12-09 (conceptual-histories#43, v3 #2053).
