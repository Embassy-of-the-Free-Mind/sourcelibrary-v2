# Preregistration: can a free Paddle re-read clear half of the Siku "dice < 0.90" Opus queue? (#6871)

PRIOR ART: `scripts/eval/paddle-self-agree-6871/` (stage 1: the layout flip against Kanripo CER, where the truth and
the competing flag were the same reference) and `2026-10-31-confidence-validation-7866.md` (the Opus verdicts reused
here). Neither scores the flip against a verdict read from the image. Committed before the GPU task is queued.

**Why.** On the 251 Paddle Siku pages #7866 judged blind against the image (55 books, 5 a book, books drawn by a
book-level confidence score, not by dice), dice < 0.90 flags 38% of pages and 53% of those are rejected (50/95); 18% of
the pages it passes are rejected (28/156). So about half of the Opus correction queue is pages the judge accepts as
they stand. `zh-dice-vs-opus.json` has the table. No Opus call is made here: the truth already exists.

- **Pages.** Those 251 pages (`siku-prep.mjs`), minus any whose stored OCR changed after it was judged.
- **Arms.** P = layout on, L = layout off, both fresh on gex45 (`siku-task.sh`, one gpu-queue task, files only).
- **Signal.** dL = symmetric Han CER between P and L, as stage 1. **Flag at dL >= 0.05** (stage 1's bar).
  Reported, not chosen after: the order-insensitive bag difference at >= 0.08 (stage 3's rule B).
- **Truth.** The #7866 Opus verdict on the stored text: rejected, or not.
- **Validity check.** The verdicts are on the stored read, the signal is on fresh reads. If the median symmetric CER
  between the stored text and whichever fresh arm is nearer exceeds 0.02, the result is reported only for pages where
  it is <= 0.05, and said so.
- **Question 1, the queue.** Inside dice < 0.90: "cleared" = dL < 0.05. **PASS** if both hold:
  1. cleared pages are >= 40% of the dice < 0.90 pages;
  2. their rejected rate is <= 25%, the upper bound of the rate on pages already left uncorrected (dice >= 0.90: 18%,
     Wilson 13-25%).
  A pass means: Opus corrects only dice < 0.90 AND dL >= 0.05. It does not mean the cleared pages are as good as
  Opus-corrected ones (about 3% rejected on this rubric); no flag can deliver that, and the note says so.
- **Question 2, the misses.** Inside dice >= 0.90 (28 rejected of 156): the rejected rate among dL >= 0.05 and among
  dL < 0.05, with the flag rate. Descriptive, no bar.
- **Also reported.** Both sides at the same bar for dL alone on all 251, with intervals; AUROC of dL, of dice, and of
  the two together (rank sum); by-book clustering (pages of one book are not independent: intervals are Wilson on
  pages and a book bootstrap beside them).
- **Expected failure, stated now.** 63 of the 78 rejected pages carry a misread-character defect (O6). A wrong
  character Paddle reads the same way under both layouts does not move dL. If so, the cleared set stays near 50%
  rejected and the answer is no: the flip finds layout failures, and the queue cannot be cut this way.
- **What could make this lie.** The frame over-represents weak books (strata low and middle), so rates are not the
  lane's rates; only the comparison between flagged and unflagged inside one dice band is claimed. The judge misses
  about half of pages a typed reference calls bad (#7866 calibration), so "accepted" is a lower bar than "clean".
  Pages are 5 a book.
