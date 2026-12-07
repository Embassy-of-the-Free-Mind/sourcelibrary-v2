# Preregistration: does a second ENGINE, compared without regard to order, flag bad Paddle pages in Chinese print? (#6871)

PRIOR ART: `scripts/eval/experiments/2026-11-17-paddle-self-agree-print-6871.md` (stage 2: the Paddle layout flip on
print, FAIL at d >= 0.05) and its stage 3 (another session, running; it tests the order-insensitive Paddle-vs-Paddle
version). `2026-10-12-paddle-zh-correct-vs-redo-6561.md` used a 3.8 Flash-low second read as a flag on Siku
manuscript pages, order-sensitive, against Kanripo. Not tested anywhere: a second engine on print, order-insensitive,
against a verdict from the image. Committed before any second read is made.

- **Pages.** Stage 2's 80 judged pages (`scripts/eval/results/paddle-self-agree-6871/print/key.json`, groups flagged
  and unflagged, 40 each, one a book; the 5 planted controls are left out). Truth: stage 2's blind Opus verdict,
  **bad = material or unusable** (17 of 80). No new Opus call.
- **Why this sample is close to the stream.** It was drawn 40/40 on stage 2's flag, which covers 48% of print pages, so
  the halves stand for nearly equal shares; rates are reported raw and reweighted 48/52.
- **Second read.** agy `gemini-3.8-flash-low`, one page a call, the same image file the judge saw, prompt
  `print-read-prompt.txt` (transcribe only, no draft shown, so the read is independent of Paddle's). At most 2
  attempts a page; about 80 to 100 agy calls, $0.
- **Signal.** bag = characters one read has and the other lacks, over both reads' lengths, Han only, folded as the
  self-agreement scorer folds them (the stage 3 definition, copied). Between the judged Paddle text and the Flash read.
- **Rule, fixed now.** There is no calibration set for a cross-engine threshold, so the flag is by rank: **the 16
  pages (20%) with the highest bag**. PASS if
  1. at least 8 of the 16 are bad (stage 2 and 3's "half of flagged pages are bad"), and
  2. the bad rate among the 16 is at least 2x the rate among the other 64.
- **Reported regardless.** The miss side (bad among the 64); AUROC of bag against bad, beside the AUROC on the same 80
  pages of stage 2's order-sensitive Paddle flip d and of the Paddle-flip bag (from stage 2's stored arms); the
  threshold the 20% cut lands on, as the candidate for a later test on fresh pages; pages Flash did not read.
- **Expected failure, stated now.** Flash misreads print too (median CER about 5% against CBETA, #6101), so the bag
  between two imperfect reads has a high floor and may rank hard pages, not wrong Paddle pages. And Paddle writes
  the library's label strip on some scans where Flash does not, which raises the bag without a body-text error.
- **Amendment 1, made after the first 4 reads came back and before any scoring** (no bag had been computed). One
  reply (p006) came from a call whose tool log shows the image was never opened: 22 characters, one a line, on a page
  of about 400. The live lanes refuse such a reply ("never opened the image"). Rule added: a read counts only if the
  call's tool log shows `read_file` or `view_file`; a page without such a read is retried once
  (`out-flashlow-retry.jsonl`), and if still unread it is reported as not read and left out of the ranking.
- **What this cannot show.** 80 pages, 17 bad: intervals are wide, and the threshold is picked on these pages, so a
  pass is a candidate rule, not a routing rule. It needs stage 3's judged pages or a fresh draw to confirm.
