# latin7947reader (2026-11-03-latin-manuscript-reader-test-7947, #7947)
Files: scripts/eval/results/latin-ms-reader-7947/run/{sets/ms.json.gz, judge/ms/key.json, judge/ms/first/reviews/*.json, judge/ms/second/verdicts.json}; code read: scripts/eval/latin-ms-reader-7947/analyze.mjs, latin-strata-7947/lib.mjs.
Rows: 78 = record's n (26 books x 3 manuscript pages; the 24 incunabula 'inc' set skipped; microfilm strips already excluded by the record).
Per-page arms: S stored, A agy flash-low@4, B arm c (PERO>agy), C Opus reader; scores['S'] etc = accepted 1/0 (no CONFIRMED serious OCR/page call: first Opus reader + second reader), scores['S:wrong'] = wrong_text 1/0. Confirmed = second reader confirmed or reclassified.
Headline reproduced: accept S 38/78, A 54/78, B 47/78, C 77/78; wrong_text S 5, A 3, B 6, C 0. All match the record table exactly.
Ambiguous: the per-page rows are not stored; I rebuilt them from reviews+second verdicts by porting analyze.mjs (incl. its JS kindOf regexes, ASCII case-folding because JS /i does not fold long s). One judge only (Opus, same family as arm C).
Per-1,000-word rates not in rows (words are in note).
