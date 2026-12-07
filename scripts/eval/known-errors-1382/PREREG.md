# #1382 validation bars, fixed 2026-11-30T10:11:12Z, before any candidate read was scored
1. Settling survival: settled / items with a usable second read >= 0.70, per cell.
2. Ranking: the typed-reference panel (#1380 ocr-scores.jsonl, test-set-264 typed refs, page CER, paired sign test p<0.10)
   separates 5 pairs: Latin print (n=30): haiku, sonnet and opus each better than agy; Chinese manuscript (n=15): agy better
   than haiku, sonnet better than haiku. German print has 2 typed pages: no ranking. PASS = this set orders all 5 pairs the
   same way by fixed share (open half, settled items), and no pair the panel separates is reversed with a by-book range
   excluding zero. Also reported: Kendall tau of the four engines' order per cell.
3. Noise floor: haiku vs haiku-2 (same engine, same prompt, fresh) — |difference in fixed share| per cell smaller than the
   largest gap the set reports between two different engines in that cell; and the gap of each pair called different must
   exceed the A-vs-A difference.
4. Mechanical vs judged: on a 60-page sample of candidate reads (error pages), Opus (blind to the arm, image open, planted
   controls) reads the whole page; per settled item, the judge flags an error at the spot (yes/no) vs mechanical
   (repeated/other/missing = error; fixed = no error). PASS = agreement >= 0.85 and Cohen kappa >= 0.6.

## Addendum 2026-11-30T10:19:50Z: written after 4 interim controls (2 right) and BEFORE any candidate read was scored
If the settling controls fail (fewer than 0.9 right of >= 15), every settle answer is void (settle.mjs already does
this): validation 1 FAILS, and validations 2-4 are run on the extracted items with the first verdict only (status
"unsettled"), reported as such: a weaker instrument, not the one the issue specified. The scorer takes --status=any.
