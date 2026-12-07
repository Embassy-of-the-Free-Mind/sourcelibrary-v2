---
stage: ocr
measure: [judged]
languages: [he, la, gez, grc, jv, zh, sa, egy, ko, en]
scripts: [Hebr, Latn, Ethi, Grek, Java, Hani, Deva, Egyp, Kore]
canons: []
n_books: 209
n_pages: 300
status: adopted
feeds: repair
landed: scripts/maintenance/reread-loop-pages.mjs
superseded_by: null
router_evidence: "none — a lane yield test on untested cells (agy by default, Opus for glossed Latin print); one arm per page, no route compared"
defect_rates: "none — ten by-eye pages are in the body; too few for a rate file"
verdict: "Re-reading looped pages on the subscription CLIs works for most scripts. Of 300 looped pages without English (30 in each of the ten largest language groups, 209 books), 38 sat behind the image-set gate and were not read, 252 reads came back, 182 passed rereadVerdict, 147 passed a blind Opus leaf check, and 135 were written (45%). By group: Latin 24/30, Ge'ez 21, Korean 21, Greek 20, Chinese 18, Hebrew 11, Sanskrit 9, English 8, Javanese 2, Egyptian 1. Javanese and Egyptian hieroglyphs mostly come back declined; Egyptian is mostly behind the image-set gate. The blind leaf check rejected 6/6 wrong-page controls but missed one Hebrew Bible page read with the parallel chapter's wording (Ex 39 for Ex 28), so Hebrew Bible pages need a person, not this check."
decision: "The CLI path is the lane for looped pages: plan, submit --reader=agy|opus, collect, leaf-check, apply with the leaf check as by-eye evidence and --hold-back for pages a person kept out. Skip Javanese and Egyptian until a reader that reads them is measured. Hold Hebrew Bible pages for a by-eye check. The full run is a decision for Derek on #1013 (Claude quota for the leaf check is the binding cost)."
---

PRIOR ART: `2026-10-01-can-a-re-read-fix-looping-ocr-pages-3878.md` (the Batch API pilot, 22/30 accepted on 30 pages;
the Batch passes can no longer run, #7087). This file measures the CLI path that replaces it.

## 2026-11-26 · Can the subscription CLIs re-read looped OCR pages? (#1013)

Run: job loop-reread-1013. Code: `scripts/maintenance/reread-loop-pages.mjs` (CLI path in the header), verdict
`scripts/lib/reread-verdict.mjs`, writer `scripts/batch/cli-ocr.mjs apply`. Loop list:
`scripts/eval/glossed-layout-1005/loop-audit-2026-11-25/` (21,924 pages with loop share ≥ 0.5).

**Draw.** For each of the ten language groups with the most looped pages, 30 pages at random among looped pages with
no English translation and no hold on the book. Several pages can come from one book in the small groups (Javanese 9
books, Sanskrit 11): this is a lane yield measurement, not an engine comparison, so one page per book was waived.

**Pipeline.** Pass 1 on the page's route (agy for most, Opus for glossed Latin print), pass 2 on the other reader for
pages pass 1 did not get. Every read judged by `rereadVerdict` (loop, near-loop, declined, runaway, script mismatch).
Each accepted read went to one blind Opus call (`leaf-check`): the page image and six tiles, "is this transcription the
text on this leaf?", three quoted places, any line or more it could not find. Only yes + three places + nothing missing
counts.

| group | drawn | image-set gate (not read) | read came back | accepted by verdict | leaf check ok | written |
|---|---|---|---|---|---|---|
| Hebrew | 30 | 0 | 30 | 23 | 17 | 11 (6 Bible pages held back) |
| Latin | 30 | 1 | 27 | 26 | 24 | 24 |
| Ge'ez | 30 | 6 | 24 | 23 | 21 | 21 |
| Greek | 30 | 0 | 26 | 25 | 20 | 20 |
| Javanese | 30 | 0 | 30 | 4 | 2 | 2 |
| Chinese | 30 | 0 | 30 | 27 | 20 | 18 (2 refused: letters outside the book's scripts) |
| Sanskrit | 30 | 8 | 22 | 15 | 10 | 9 |
| Egyptian hieroglyphs | 30 | 19 | 11 | 1 | 1 | 1 |
| Korean | 30 | 0 | 28 | 27 | 23 | 21 |
| English | 30 | 4 | 24 | 11 | 9 | 8 |
| **all** | 300 | 38 | 252 | 182 | 147 | 135 |

Main verdict failures: Javanese 25 declined; Egyptian 10 declined (19 more behind the gate); English 9 declined and 4
script mismatch; Sanskrit 7 declined (8 behind the gate). Leaf check rejections of verdict-accepted reads: Chinese 7/27,
Hebrew 6/23, Greek 5/25, Sanskrit 5/15, Korean 4/27, others 2.

**Wrong-page controls.** Six accepted reads were shown to the judge with another book's page image. It answered
not-this-leaf on 6/6.

**By eye (image opened).** Ten accepted reads across groups, each checked against the leaf, recorded through
`recordPageVerdicts` (method `lane-spot-check`, run `loop-reread-1013-pilot-eye`):

| group | outcome | what |
|---|---|---|
| Chinese | clean | text and commentary match column by column |
| Greek | minor | this leaf; heavily abbreviated middle lines expanded with some guessed words |
| Ge'ez | minor | both columns follow the print; one garbage token "ትእዛዛUpSync" |
| Korean | minor | heading and names match; small cursive glosses have slips |
| Latin | minor | follows the print; abbreviation expansion inconsistent, one misread word |
| English | minor | entries in order; several place names normalised, one replaced |
| Egyptian | minor | caption right; hieroglyph columns declined with an `<unclear>` note |
| Hebrew | serious | right leaf, wrong text: Exodus 28 printed, Exodus 39 wording read. Leaf check passed it |
| Sanskrit | serious | another formula than the leaf's. Leaf check caught it |
| Javanese | serious | generated repetition. Leaf check caught it |

The leaf check agreed with the eye on 9/10. Its miss is the case it cannot see: a Bible page read with the wording
of a parallel passage quotes real places on the image. The three by-eye rejects and five other Hebrew Bible pages
(same risk) were held back with `apply --hold-back` and not written.

**What was not done.** `paired-arm.mjs` was not run: there is one arm per page, not two arms on the same pages, so
there is no blind pair to score. No repeats were run; the noise floor is the 9/10 eye–judge agreement above. Nothing
was marked unreadable from the pilot.

**The 206 pages that served English made from a loop** (same job, same tools): 127 written and re-translated (except
17 soft-hidden pages and one recitation-blocked page), 25 marked unreadable with their English withheld, 54 left
(held books, the Speculum job's book, review, gate, refusals). Table on #1013.

**Cost.** agy: about 1.04 calls per page read. Opus leaf check: about 0.6 calls per drawn page (one per accepted read).
The leaf check is the binding cost: about 200 Opus calls moved one Claude account's weekly meter about 7 points.
