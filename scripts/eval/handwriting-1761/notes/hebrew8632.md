# hebrew8632 (2026-11-13-hebrew-mss-cell-8632, #8632)
Files: scripts/eval/route-judge-6740/results/hebrew-mss-cell-8632/{key.json, sample.json, verdicts-opus.jsonl, verdicts-gemini.jsonl}
Rows: 44 (record n = 44 pages / 44 books). One page per book, all manuscript (router script class).
Per-page arms (accept 1/0 and :wrong 1/0): opus-judge:{3flash, 3flash>opus-correct (29 pages), opus-read, 3flash>agy-flash-low (41)};
gemini-judge:{opus-read (44), 3flash>opus-correct (28; 1 unparsed)}.
Wrong text = any defect with severity wrong_text in the stored verdict.
Skipped: wrong_page and repeat items (key.json kind). Gemini verdicts with verdict None (exit_1) skipped; first valid kept.
Quirk: one 3flash item and its agy-corrected item share one judged id (agy changed nothing); the verdict is applied to both.
Headline reproduced (record table): Opus accept 3flash 0/44, opus-read 20/44, correct 13/29, agy 0/41; wrong text 44/44, 16/44, 13/29, 41/41;
Gemini accept opus-read 9/44, correct 10/28, wrong 35/44, 18/28. All match the record exactly.
Ambiguous: hand type (cursive etc.) not stored per page except free text in OCR warnings; note says so.
