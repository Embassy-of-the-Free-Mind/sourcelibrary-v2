---
stage: ocr
measure: none
languages: [ar]
scripts: [Arab]
canons: []
n_books: 23
n_pages: 23
verdict: "Cut short before any judge call, so no difference is shown. The spare-route test of arabic-flash3/print drew 23 flagged pages (23 books). The Opus correction arm ran on all 23 pages. The agy arm and the Opus judge on agy both run on this box's default agy login, and Google refused that login for Terms of Service on its first three calls (11:40Z, v3#182). The brief says to stop at the first refusal and not to switch judges, so nothing was judged and nothing was written."
status: undecided
decision: "The cell stays HOLD. rules.json, current.json and ocr-routing-table.json are untouched, and no page or translation was written. The 23 Opus correction reads are kept in the results directory, so a later test on the same stored drafts can judge them without paying for them again. #1409."
feeds: "none"
supersedes: []
superseded_by: null
issue: [1409]
router_evidence: "none — nothing was judged: the Opus judge on agy was refused (Google ToS suspension, v3#182) before its first call"
defect_rates: "none — nothing was judged"
---
PRIOR ART: `2026-12-01-route-arabic-flash3-manuscript-1409.md` is the same lane's test of the cell's manuscript split. This run copied its design: the same queue frame, the fc template copied from its results directory, `correct.mjs` for Opus, gemini-4-hydrogen-low standing in for the withdrawn 3.8 Flash low (#1472), and agy-opus as the judge. The cell's only print evidence is still `router-tests-2026-10-28` (3flash 10/30, 3flash>agy-flash-low 13/29).

## 2026-12-07 · Which route repairs the 101 flagged Arabic print pages in arabic-flash3/print? (#1409) — cut short, nothing judged

**Why.** The QA streams flagged 101 pages in router cell `arabic-flash3/print`. The cell binds no route, so the repair queue (`scripts/eval/error-zoo/repair-queue.mjs`) gives them the status `no-route`, and no repair wave can touch them.

**Pages.** The cell's 101 no-route pages sit in only 25 books (queue built 2026-11-30, `spare-route-test.mjs pages`). Taking one page a book left 23 pages:
- one book's only page had been rewritten since the queue was built;
- one book's only page is no longer a 3 Flash read.

None of the 23 was human-edited, and none is in a held book or an unsplit spread. A 24th book's page could not be read by the agy arm: Mukhtaṣar Kitāb al-Buldān, `6a9f34409a132af38544619b`. cli-ocr's image-set gate (v3#466) found that book's stored images one leaf off their page rows. That page is recorded as `dropped` in `sample.json`; it cannot be judged against its image until the book is re-archived. The queue's "print" label includes several books that are manuscripts by their titles (the Herat alchemical compendium, the Jabir *Majmūʿ*). The draw keeps the queue's label, as the 12-01 tests did.

**What ran.**
- **3flash>opus-correct** (`correct.mjs`, `claude -p` on cloudlayer, one page a call): 23 of 23 pages corrected. The reads are in `opus-correct-reads.jsonl.gz`, each with its `stored_sha256`. `judge.mjs` only pairs a read with the stored draft it corrected, so a later test can reuse a read as long as that page's text is unchanged.
- **3flash>hydrogen-low** (`cli-ocr.mjs` correct mode, the fc template, agy default login): its first three calls were refused with `PERMISSION_DENIED 403 … disabled in this account for violation of Terms of Service`. `judge.mjs correct` then stopped the arm (`agy-refused.json`).
- **Judge** (`judge.mjs judge --judge=agy-opus`): never called. Opus through agy uses the same Google login, and its three pool accounts on this box (`.agy-james`, `.agy-milo`, `.agy-derek`) were already flagged suspended. The brief forbids switching to `claude -p` mid-test, because one test keeps one judge (#1490).

**Why the lane started a dead test.** `agy-opus-judge.mjs room` (#1891) closes an account only when this box's agy-guard has a `<account>.suspended` flag. v3#182 reports the default Google login suspended on main, gex45 and l7a since 2026-12-05 23:16Z. Cloudlayer had made no agy call on that login since then, so it had no flag, and the room read "open". The flag was written by this run's first refused call. The same gap will open the room on any box that has not yet been refused itself. This is the third spare-lane launch on a dead agy path in two days (two on 12-06, one today).

**Nothing written.** No page text, no translation, no `page_revisions` row under run id `spare-route-20261207-cloudlayer`. rules.json is unchanged.

### Replicated?

No result to replicate. The next test of this cell can reuse the 23 Opus reads and needs a judge path that works: `claude -p` (the room now reads closed on cloudlayer, so the lane will pick it), or agy-opus once an appeal restores a login.
