---
stage: ocr
measure: judged
languages: [he, arc]
scripts: [Hebr]
canons: []
n_books: 4
n_pages: 52
verdict: "Collating against the Sefaria edition wrote 386 pages of four Hebrew/Aramaic manuscripts (Gaster 731, Neofiti 23, Vat. ebr. 186, Vat. ebr. 92). A blind Opus judge without the edition accepted 35/37 sampled written pages [0.82–0.99], against 4/15 on placed pages the gate kept out. The reader refused a wrong edition window 24/24 times. Where it fails it mostly leaves legible text unread; on Hebrew paraphrase leaves the edition's Aramaic leaked in (2 pages, both caught by the gate)."
status: undecided
decision: "none — 386 pages written by-eye on #744 (cli-ocr runs listed below). Neither a router cell nor a lane: collation needs a placed passage, and placing one takes a person or a session."
feeds: "none"
supersedes: []
superseded_by: null
issue: [744, 734]
router_evidence: "none — no Hebrew OCR cell in the router table; collation is a reading method for manuscripts of known texts"
defect_rates: "none — the judge's accept, invented-span and share-correct fields are the measure here, as in the #734 pilot; per-1,000-word rates do not compare when the failure is text left [illegible]"
---
PRIOR ART: `scripts/eval/experiments/2026-11-22-collate-734.md` (the 30-page cell test: collate accept 27/30 vs free read 19/30, wrong-passage copy 0/10). It tested one page per book; this run reads whole books in order and writes them. Judge and score: `scripts/eval/route-judge-6740/judge.mjs`, `paired-arm.mjs`.

## 2026-11-22 · Reading whole Hebrew manuscripts by collation, and writing them (#744)

**Question.** The pilot showed that on one page, Opus given the edition text reads the leaf instead of inventing it.
Does that hold over whole books, read leaf after leaf? And can a gate decide which pages are safe to write?

**Books.** 831 pages read across four manuscripts:

| book | pages | placed | unplaced | blank | written | kept out by gate |
|---|---|---|---|---|---|---|
| Gaster 731, Haftarot + Targum Jonathan (`69c1bb15…cbfe`) | 194 | 169 | 25 | — | 169 | 0 |
| Vat. ebr. 92, Midrash Mishlei (`6ac4e660…a0a9`) | 55 | 55 | 0 | — | 45 | 10 |
| Neofiti 23, Zohar (`6abe46ae…9094`) | 250 | 126 | 108 | 16 | 101 | 25 |
| Vat. ebr. 186, Zohar (`6ac4ee36…30e2`) | 332 | 138 | 167 | 27 | 71 | 67 |
| **total** | **831** | **488** | **300** | **43** | **386** | **102** |

The brief asked for about 1,500 pages. The account was capped at two concurrent `claude -p` slots for the whole run,
which gave about 10 pages every 10 minutes for reading and open checks together, so the run stopped at 831.
Two other pilot books, a Bodleian Zohar and Vat. ebr. 207, were dropped for time. They are follow-up work.

**Method.** The script is `scripts/eval/collate-write-744/`. I placed the first text page by eye from its heading or
incipit and confirmed it on Sefaria. After that each page's edition window starts where the last page ended. A page
whose window match falls is re-anchored from a free read, and one that can't be anchored is left `unplaced` and not
written. Reader: Opus 5.5 on `claude -p` (subscription), live OCR prompt v19.3 plus the edition window and the collate
rules (transcribe only the leaf, the leaf's reading where it differs, `[illegible]` never filled from the edition).
Each call gets the page and three enlarged crops. Sefaria: one call a second at most, every response cached on
the box (295 refs). Editions, in pages read: Miqra according to the Masorah (CC-BY-SA) and Mikraot Gedolot Targum
Jonathan (PD) for Gaster, 176; Vocalized Zohar, Israel 2013 (licence "unknown" on Sefaria), 290; Midrash Mishlei, ed.
Buber (licence "unknown"), 55. Edition texts stay on the box and are not committed.

**Gate, per page, before writing.** (1) The page is placed. (2) A blind open check passes: Opus with the image and
crops, without the edition, quotes three runs it read itself and gives `read-matches-image` or `read-has-errors`. That
check ran on all 488 placed pages. (3) If the placement score is below 0.3, I must also have opened the page in this
session (commit 035797e9d, after the p.100 leak below). I opened 1 placed page in 10 myself (about 60 pages,
`session-eye.jsonl` in the job dir). Written with `cli-ocr.mjs apply --by-eye`, route `collate-opus-sefaria`, with the
Sefaria ref and version in the provenance. Runs: `cli-ocr-20261122134242-3107572` (Mishlei),
`-172625-4117530`, `-182833-201339`, `-191826-408886` (Gaster), `-200947-623371` (Neofiti), `-222635-1168043` (Vat. 186).

**Judge.** This is the brief's check, run with `paired-arm.mjs`. A blind Opus judge read every 10th placed page of each
book (52 items) with the edition withheld, and accept, fidelity, invented spans and share correct were scored against the
image. Controls: 4 wrong-page items, all rejected. 6 same-arm repeats flipped accept on 1/6. R2–R5 pass. R1 (one page
per book) is waived because this is a whole-book write. Intervals are Wilson, and by-book where noted. Score file:
`scripts/eval/route-judge-6740/results/collate-write-744/paired-score.json`.

### Results

| | accept | 95% | pages with wrong text |
|---|---|---|---|
| all placed pages sampled | 39/52 | [0.62–0.85] (by book [0.49–0.96]) | 13/52 |
| **written pages** | **35/37** | **[0.82–0.99]** | 2/37: 3 invented words in all, both pages still accepted |
| placed but kept out by the gate | 4/15 | [0.11–0.52] | 11/15 |

Written pages by book: Gaster 20/20, Mishlei 3/3, Vat. 186 5/5, Neofiti 7/9. The two Neofiti rejects (p.24, p.127)
have no invented text. Their lower third or upper third is legible but left `[illegible]` (share correct 0.6 and
0.68). So the gate separates well. The blind open check and the blind judge are different calls, and they agree
on 35/37 written pages and on 11/15 kept-out ones.

**Wrong-passage control** (1 placed page in 20, 24 pages, all four books). The reader got a window of the same work
from at least 3,000 tokens away. It said `EDITION DOES NOT MATCH THIS LEAF` on **24/24** [0.86–1.00]. The share of
its output's 3-grams found in the wrong window was 0 on 22 pages and at most 0.10. The true window's share was higher
on every page where it was above 0. Copied 0/24.

**Variants.** These are leaf-vs-edition variants as the reader listed them, one JSONL per book
(`variants-<book>.jsonl.gz`, written pages only, ref and version on each row). Counts per page: Gaster 1,500 on 169
(median 9), Mishlei 1,115 on 45 (median 25), Neofiti 2,657 on 101 (median 26), Vat. 186 2,743 on 71 (median 40).
The pilot's image audit found 89% of listed variants real, with window edges and ketiv/qere notes as the false ones.
These lists were not audited again. They are stored in the PR and the job dir, not on `pages`. The apply path
has no per-page notes field, and the brief says not to add one.

### Where it failed

- **Hebrew paraphrase leaves (Vat. ebr. 186).** Long stretches (pp. 14–36, 81–86, 94–107, 284–289) paraphrase the
  Zohar in Hebrew instead of giving the Aramaic. Collated against the Aramaic edition, the read moved toward the
  edition. On p.100 the leaf's בשעה שראה שכרעו לפניו אחיו was read as בשעתא דחמא דכרעו אחוי. That is an
  **edition leak**, the one failure the pilot's wrong-passage control could not show, because here the passage is
  right and only the language differs. It also happened once at a high placement score (p.310, 0.70): an inserted
  וממלי לההוא נחלא עמיקא that is not on the leaf. The blind open check flagged both pages (`read-has-errors`), and
  neither was written. The fix was a gate rule: score below 0.3 needs a session open as well.
- **Second column and departures (Neofiti, Vat. 186).** Where the leaf departs from the edition, the reader
  often stops reading and writes `[illegible]` over text a person can read. It is an omission, not invention. 6 of the
  101 written Neofiti pages are ≥30% unread (15, 24, 42, 95, 127, 212). The open check kept most such pages out
  (Vat. 186: 79, 122, 176, 196, 204, 205, 210, 216, 313).
- **Placement.** Neofiti's order is not the printed order (Vayechi pp. 120–130, then Vayishlach, Shemot from p.141),
  and lacunae left long unplaced runs (pp. 44–60, 141–160). Vat. 186 pp. 132–160 are Zohar-style Aramaic that does
  not match Sefaria's Zohar (best anchor 0.011). This is probably Zohar Chadash or Tikkunim, and it stays unplaced.
  Square-hand Gaster placed 169/194. Its unplaced pages are blanks between haftarot and leaves with no verse.
- **Two reader bugs fixed during the run.** 3d7cdba96: a segment whose predecessor ended unplaced was re-queued
  forever. 035797e9d: the score-below-0.3 gate.

### Not done here

- **English.** 166 written Gaster pages and 45 Mishlei pages still carry English translations made from the
  old reads, and on Gaster those reads were mostly invented. By the translation clock (`stale-translation.mjs`, OCR newer
  than translation) they are stale, but the collate route is not in `WITHHOLD_LANES`, and all four books are held, so no lane re-translates
  them yet. The brief excluded English. It is left for the session that decides the Gaster hold.
- Gaster p.97 keeps its withheld translation. It was not in the judge sample and was not opened in session, and
  releasing it would restore English made from the old invented read.
- No hold changed: Gaster stays held (`invented-ocr-hebrew-byeye`, #734), and the other three stay held (#5457).

### Replicated?

Partly. It is the same method as the #734 pilot, on a different draw: whole books in order, not one page per book. The
judge family is the same (Opus), so a second judge family was not tried.
