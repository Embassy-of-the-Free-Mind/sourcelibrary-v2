# typed1028 (2026-11-26-typed-edition-decides-1028, #1028)
Files read: scripts/eval/route-judge-6740/results/typed-edition-1028/{sample-zh,sample-tib,scores-zh,scores-tib}.json (all tracked).
Rows: 69 (40 zh Siku + 29 bo Kangyur) = record n_pages 69.
Per-page arms: zh paddle, paddle>agy-flash-low, paddle>opus (stored as paddle>opus-correct, renamed); bo yigdzin, yigdzin>agy-flash-low, yigdzin>opus (22 pages only; 7 folios have no Opus read, as the record says).
Metric: zh 'cer' (cer_fold); bo 'syllable_err' (stored under the name cer_fold = 1 - syllable identity).
Headline reproduced from rows (medians): paddle 8.4%, agy 6.7%, opus 5.8%; yigdzin 5.5%, agy 2.9%, opus 3.2%. All match the record table.
page_key = page_id; book_id and page_num from the sample files.
Ambiguity: the brief's arm name 'paddle>opus' is stored as 'paddle>opus-correct'; I normalised it.
