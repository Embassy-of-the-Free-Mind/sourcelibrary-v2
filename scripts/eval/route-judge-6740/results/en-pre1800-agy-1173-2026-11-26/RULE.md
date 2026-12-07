# #1173 router cell test — english-blank-pre1800 × agy-flash-low first read — decision rule, fixed 2026-11-26T15:05:47Z, BEFORE the draw and the judge stage

Cell: `english-blank-pre1800` (English print before 1800, no stored text). Route: `agy-flash-low` (agy 3.8 Flash-low,
one page a call, the live default OCR prompt, `cli-ocr.mjs read`), written by `cli-ocr.mjs apply --first-read-only
--print-only` (`agy-flash-low-written`). The router default for an untested cell (routing.md: "an untested cell gets agy").

Frame: the first 30 books of the #1173 reading order (group A first) that were read and applied, all EEBO microfilm
scans on the Internet Archive (`ia_microfilm`), single portrait leaves (manifest canvases checked, 0 landscape).
Sample: one interior page per book (15%-95% of its pages, not p.1), seeded by page id (salt `en-pre1800-agy-1173`).
n = 30.

Judge: Opus (`claude -p`, subscription), judge.mjs `judgePrompt` against the page image, blind, one output a call,
shuffled. Controls: 2 wrong-page items (another book's text against this image), 2 planted items (plant-ocr-errors kinds
D and B on accepted outputs), 5 repeat items (the same output judged again under another id: the noise floor).

Measures, from score.json:
 (a) all drawn pages; a refused / failed / unwritten read counts NOT accepted (the #7517 convention).
 (b) WRITTEN: the drawn pages apply wrote (`ocr.pipeline = agy-first-read-1173`). A page not written stays without
     text: no reader-facing change.

PASS iff, on (b):
 - wrong-text pages / n <= 0.04 (switch.wrong_text_max, as #7701 and #6871);
 - P(acc >= 0.8) >= 0.9 under Beta(1 + k, 1 + n - k) (rules.json `hold`);
 - the hard floor (rules.json `hard_floor`: classes O1 O2 I1 I2 I6 T14) does not block: blocked when at least one such
   page and P(rate > 0.02) >= 0.9 under Beta(0.5 + f, 0.5 + n - f);
 - both wrong-page controls refused (accept false, fidelity <= 2); not both planted errors missed.
Reported, not deciding: wrong-text defects per 1,000 words (the rule's no-text ceiling is 1.0), the repeat flips.

On PASS the wave publishes past its first 30 books. On FAIL it publishes nothing past them, reads nothing further, and
reports the failure classes on #1173 (the brief).

**Frame amendment, 2026-11-26T17:11:11Z, before the draw.** From 17:01Z the wave reads on two boxes (l7a, and job
america-wave-1173-gex45 on gex45, because l7a's agy slots were saturated). The frame is now the first 30 books whose
read ended, on either box, ordered by the time of the book's last page written under `ocr.pipeline =
agy-first-read-1173` (a book counts as read once 20 minutes pass with no such write, or when l7a's results file has it
applied). Every interior page of those books is in the draw, since every page was tried; a refused page counts against
measure (a). The rule, bars and controls are unchanged.
