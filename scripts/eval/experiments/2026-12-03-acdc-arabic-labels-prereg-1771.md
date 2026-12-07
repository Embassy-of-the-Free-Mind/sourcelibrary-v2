---
stage: ocr
measure: [judged, accuracy]
languages: [ar]
scripts: [Arab]
canons: []
n_books: null
n_pages: null
verdict: "Preregistration only, no result. ACDC (labels from editions of commonly copied texts) on our Arabic manuscripts: Kraken lines aligned to OpenITI, the bars for yield, precision and variety named before the alignment runs."
status: undecided
decision: null
feeds: "reference"
supersedes: []
superseded_by: null
issue: [1771]
router_evidence: "none — preregistration; nothing judged yet. A pass proposes a typed-key evidence row for arabic manuscripts in the result record"
defect_rates: "none — preregistration; the run measures label precision and CER of stored reads against the labels, not judged defects"
---
## 2026-12-03 · Can editions label our Arabic manuscript lines? ACDC pilot, preregistration (#1771)
<!-- PRIOR ART: scripts/eval/kraken-ft-5730/align_lines.py (line labels from the SAME edition's keyed page, global edlib,
CER <= 0.30; the only line-level labeller we have); persian-ganjoor/persian_align.py and the Greek edition fit
(2026-10-06-greek-manuscripts-full-kraken-fit-5619.md) locate pages, not lines; 2026-11-25-typed-gt-845.md (typed-edition
CER of stored reads, page level); OpenITI/acdc_train (Apache-2.0, the method's own code: passim seriatim + wit-lines.py,
which needs Spark and is re-implemented here in numpy/edlib). The step-1 comparison is on #1771. -->

**What this run decides** (from #1771).
- **Pass** (precision bar met AND labels from at least 10 books): the arabic manuscript cell gets a typed key built from
  these labels (a router evidence row is proposed in the result record), and a preregistered training run on the owned
  card is proposed as its own issue. Nothing is trained here.
- **Fail**: ACDC is recorded as not fitting our holdings, with the reason: too few commonly copied texts (census),
  alignment too loose (precision), or editions too far from the manuscripts (yield).

**Done before this file (steps 1 and 2, no line alignment).** Step 1 is on #1771. Step 2 (census): every stored read of
our 197 Arabic manuscript books (`book_class.class: handwritten`, language Arabic, `pages.ocr.data` present; 28,450
pages) was searched blind against all 9,539 texts of OpenITI Primary Version 2025.1.9 (Zenodo 18613982, CC BY-NC-SA
4.0) by exact character 7-grams (`census.py`). One timing test of Kraken on one Alfiyya page (Or. 7213 p. 10) was run
to size the job. No line was aligned before this file was committed.

**Census match rule (fixed now; the census numbers go in the result).** A page MATCHES an OpenITI text when its best
window covers at least **0.10** of the page's distinct 7-grams (`cov`). Every 10th page is also queried reversed as a
decoy. In the 300-text timing run the decoys' best `cov` was 0.015 at most (2,878 decoys), so 0.10 is more than six
times the chance ceiling. If the full census decoy maximum exceeds 0.05, the bar becomes twice that maximum, and the
result says so.

**Pages aligned.** Every matched page, capped at **30 pages a book** (seeded draw `acdc-1771` from the matched pages,
in order of page number within the draw), images from our R2 archive downscaled to at most 2,400 px on the long side.

**Line reads and line images.** Kraken 7.1.1 on CPU (no GPU used; the gex45 card stays with its queue): `segment -bl`
(the default blla model) and `ocr -m all_arabic_scripts.mlmodel --base-dir R`. That model is the OpenITI print-trained
base model (Zenodo 7050270, CC0), the same kind of print-trained starting point ACDC used. `kraken_pages.sh` does this.

**Alignment and the line rule (`align.py`).** Each line's Kraken read, folded (`arfold.py`), is aligned with edlib infix
mode inside the census window, widened by the page's letter count on each side. ACDC's §4.2 rule is the PRIMARY label
rule, unchanged: **match > 0.5, max gap < 4, at least 5 letters, and no gap at either end.** `match` is the share of
the edition span's letters copied exactly in the read; `max gap` is the longest run of inserted or deleted letters. The
label is the edition's raw text for that span. SECONDARY rule: the primary rule plus `in_order` (the line lies on the
longest chain of kept lines whose edition position rises down the page). Both are reported. The decision uses the
primary rule unless its precision fails and the secondary rule passes, in which case the secondary rule is the method.

**Wrong-window control.** Every line is also aligned against an equal-sized window from another book's matched page.
The share of lines the rule keeps there is the false-label floor.

**Bars.**
1. **Yield.** At least **1,000 labelled lines** in this run (primary rule), and at least **5,000** projected over all
   matched pages (lines per aligned page x matched pages). Reported: lines per matched page (median, IQR) and totals.
2. **Precision** (the issue's bar).
   - Sample: **120 kept lines**, at most 8 a book, seeded `acdc-1771-judge`, spread over books in proportion to their
     kept lines. **30 planted controls**: a kept line's crop shown with the label of a different kept line from the
     same book (another page, length within ±30%). Judges do not know which are controls.
   - A label is RIGHT when the words on the line image are the label's words. Differences of spelling only are allowed
     (hamza, dots, alif maqsura and ta marbuta, vowel marks, a ligature written differently). So is one word cut off or
     added at either END where the line crop or the segmentation cuts it. Anything else is WRONG: a word missing, added
     or different inside the line, or text from another line. UNSURE counts as wrong.
   - Judge: Opus (subagents, `model: opus`), one batch of crops at a time, blind, with the line crop and the label. An
     Opus judge is weak on manuscripts (#7263), so its figure counts only if it calls **at least 80% of the planted
     controls WRONG**. I also open **20 of the sampled lines by eye** (seeded), and their agreement with the judge is
     reported. If the judge fails its controls, the by-eye reading becomes the measure and is extended to 60 lines.
   - **Bar: precision of at least 0.90, with a Wilson 95% lower bound of at least 0.80.**
   - The wrong-window keep rate must be **at most 2%** of the lines tested. Otherwise the rule is not selective and
     precision fails whatever the sample says.
3. **Variety.** At least **10 books with at least 20 labelled lines each** (the issue's 10 books), from at least **3
   libraries** and **3 centuries**. One book is counted as one hand. This undercounts: composite volumes have several
   hands, and that is stated.

**Step 5, the labels used once as a key.** For each page with at least 3 labels (primary rule plus `in_order`), each
label is folded and aligned infix into the page's stored read (`pages.ocr.data`, as served). Per line, CER is
ed / label letters, pooled by page and summarised by book and by the model that wrote the read. **The edition floor:**
a label is the edition's wording, so where the scribe's text differs, the read is charged for a variant it read
correctly. The judged share of RIGHT labels bounds this, and it is stated beside every CER. These figures sit beside the
judged figures of #1409 (arabic-flash3/manuscript: Flash 3 accepted 6/30 on flagged pages, Opus correction 23/30) and
#7341 (Jābir manuscripts: Flash-Lite 15/26 misleading, Opus 22/26 usable). No router row is changed by this run.

**Out of scope** (from #1771): training any model, writing page text, router rows or holds, and languages other than
the one fallback. **Storage:** the label set (page id, line id, line box and baseline, OpenITI URI and raw character
offsets, match, max gap, flags) goes to `scripts/eval/acdc-arabic-1771/results/labels.jsonl.gz`. It holds no edition
text, because OpenITI is CC BY-NC-SA; anyone with the OpenITI release rebuilds the text from the offsets. Kraken ALTO and
line crops stay in `$JOB_SCRATCH`, which is archived to R2.

**Amendment 1 (2026-12-03, before the measured alignment; committed while Kraken was still reading the drawn pages).**
A dev run of `align.py` on the first 14 Kraken pages, all from one book, showed what the prereg's per-line search
does. Each line is searched alone in a window several pages wide, so short reads of 6 to 10 letters at 50% match land on
chance spans. ACDC does not have this problem, because seriatim aligns whole passages and a line inherits its place
from the passage. Nothing in the dev run was scored or judged, and it is not part of the result. Changes:
- The SECONDARY rule is redefined as `secondary` = primary rule, AND `in_order`, AND anchored (the line touches the
  previous or next line of that chain in the edition: the gap from the earlier line's end to the later line's start is
  at least -10 letters and at most max(30, the later line's letters)), AND an edition span of at least 15 letters. The
  same flags are computed on the wrong-window control (`ctrl_secondary`), and the 2% bar applies to each rule.
- The precision sample is stratified so that both rules get a measured precision. 120 lines are drawn from those kept
  by the secondary rule, and 60 from those kept by the primary rule but not the secondary (at most 8 a book in each
  stratum). Primary-rule precision is the mean of the two strata, each weighted by its size in the full label set. The
  30 planted controls are drawn from secondary-kept lines. The judge's 80% control bar and the 20 by-eye lines (drawn
  from both strata) are unchanged.
- Labels shown to judges are the edition span with OpenITI markup removed (`arfold.clean_label`: milestones, page
  tags, `~~`, `#`).
- The decision rule is unchanged: primary unless its precision fails and the secondary passes, in which case the
  secondary rule is the method. Yield and variety are then counted on the secondary set.
