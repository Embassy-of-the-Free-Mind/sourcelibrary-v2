# typedgt845 (2026-11-25-typed-gt-845, #845/#851)
Files read: scripts/eval/route-judge-6740/results/typed-gt-845/{candidates.tsv,scores.json,spans.json}.
Rows 53 = all handwritten test pages: 30 Persian manuscript ('manuscript' cell) + 23 Japanese manuscript ('jms' cell); the other cells (kor, jpr, print) are printed and skipped. Only the 3 Persian manuscript pages with an accepted span have scores (record: 3 matched; Japanese manuscript 0 matched) - the other 50 rows have scores {} and a note giving the candidates.tsv status (no edition found / no-span / rejected by eye). Includes the 3 'reserve' draws (candidates.tsv draw column).
Per-page arms (folded CER, lower better) for the 3 scored pages: agy, opus-read, strips, two-read, makhzan, makhzan>opus. Raw CER also in scores.json (cer_raw), not returned.
Headline reproduced: medians over 3 pages: agy 0.108, opus-read 0.115, strips 0.140, two-read 0.145, makhzan>opus 0.161, makhzan 0.516 = record results table (manuscript rows). Matches.
Caveat from the record: the Persian floor is ~10% (Ganjoor is a critical text), CER under it does not rank routes.
page_key = page_id; book_id and page number from candidates.tsv. Unscored pages are identified (page_id, book_id, page) so can be joined for another measure.
