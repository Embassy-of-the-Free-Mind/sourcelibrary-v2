---
stage: pipeline
measure: none
languages: []
scripts: []
canons: []
n_books: 25524
n_pages: null
verdict: "Of 24,801 visible books with a summary, 3,534 (14%) were written before a material change to their English: at least 5 pages and at least 10% of the translated pages written again or for the first time after the summary, seam edits excluded. The clock #600 first used (summary older than books.last_translation_at, 5,436 books) catches 2,017 of them (37% of its count); 45 of its books (1%) changed only by seam edits, 3,273 (60%) by fewer pages than the bar, and 89 had no newer English at all. It misses 1,517 material ones, re-translations of pages that already had English, which never move last_translation_at. Index 4,595 and chapters 4,392 are material by the same rule."
status: adopted
decision: "Material = >= 5 pages and >= 10% of translated pages rewritten after the stamp, seam edits excluded; the agy enrichment lane redoes those summaries after the books with none."
feeds: [figure, repair]
landed: [scripts/lib/enrichment-staleness.mjs, scripts/workers/lib/enrich-agy-lane.mjs]
superseded_by: null
issue: [600]
---
## 2026-11-20 · Which summaries are out of date, and what changed under them (#600)

PRIOR ART: #600's own count (summary.generated_at < books.last_translation_at, 4,519 on the 24,033 readable or
complete books); `scripts/lib/stale-translation.mjs` (a page's translation against its OCR, the same two-clock shape
one level down). Nothing compared a book's enrichment stamps with the English pages under them.

**Method.** Every visible book with pages, English and a summary, index or chapter stamp (25,524 books), read
2026-11-20 11:58–12:10 UTC by `scripts/audit/enrichment-staleness.mjs --full --dry-run`: for each book, every page with
`page_number > 0` and a `translation.updated_at`, no text. A page counts as written after a step when its
`translation.updated_at` is more than 10 minutes after the step's stamp (`summary.generated_at`, `index.generatedAt`,
`chapters_extracted_at`). A page whose newest write is a seam repair (engine call site `seam-pass.mjs`, prompt
`seam-repair-6742`, run `seam-*`) counts as a seam edit. No model calls.

**Summaries: how much English was written after them** (9,848 of 24,801 books have any).

| rewritten share of translated pages | books |
|---|---|
| seam edits only | 355 |
| under 1% | 2,258 |
| 1–5% | 2,681 |
| 5–10% | 748 |
| 10–25% | 612 |
| 25–50% | 661 |
| 50% or more | 2,533 |

The distribution has two humps, a few pages (finishing a book, a leak slice, single-page repairs) and most of the
book (a re-translation or the translation the summary was written before). The bar sits between them: at least 10%
and at least 5 pages. 2,409 of the 3,534 material books had half or more of their pages written after the summary.

**What wrote the material change** (the run family with the most pages per book): `cli-translate` 1,146 (the agy
translation lane, first translations and re-translations), `stale-retranslate-6567` 658, no run id recorded 362
(older writers), `repair-t3-t12-5354` 9. Below the bar it is mostly `cli-translate` (4,061) and the #5026 leak slices
(435).

**Against the #600 clock.** Of the 5,436 books whose summary is older than `last_translation_at`: material 2,017 (37%),
small rewrites under the bar 3,273 (60%), seam edits only 45 (1%), no newer English 89 (`last_translation_at` moved by a
recount, not a write). By reader state: complete 776 material / 1,875 small, readable 543 / 1,234, translating 196 /
68, transcribing 502 / 96. The clock misses 1,517 material books, whose pages were translated again without the
translated count rising (`page-counts.mjs` moves `last_translation_at` only when it does).

**Taken.** The rule is `scripts/lib/enrichment-staleness.mjs` (isMaterial). The report
(`ops_reports enrichment-staleness:latest`) is refreshed incrementally by the nightly stage snapshot and by the agy
enrichment lane before it selects. The lane takes the material books after the ones with no summary, and only while its pool is above the reserve the finishing translation lanes keep (agy-pools.mjs FINISH FIRST; on by default, `--no-stale` leaves them out), and
/admin/pipeline shows the count under each step's stock.
