# jabir7341 (2026-10-25-arabic-manuscript-ocr-gate-jabir-7341)
Files: scripts/eval/results/arabic-mss-gate-7341/gate-rows.jsonl (also checked draw.json, judge-scores.json).
Rows: 26 manuscript pages from 13 books (record n_pages 30 incl. 4 Kraus print pages, skipped). Page keys include the leaf r/l for split BnF openings.
Arms: lite (Flash-Lite), agy-flash-low, opus. Scores: 'strict:<arm>' usable (USABLE or NOTICEABLE) under the stricter of two judges, 'opus-judge:<arm>' and 'gemini-judge:<arm>' usable per judge, 'misleading-strict:<arm>', 'skelcer-key-o:<arm>' skeleton CER vs MODEL-BUILT key (directional; absent where agy was filter-cut/refused).
Headline reproduced: strict usable lite 11/26 (42%), agy 8/26 (31%), opus 22/26 (85%); misleading lite 15, agy 2, opus 4. All match the record.
Ambiguous: one Gemini judge verdict is missing for one Opus page (no gemini-judge score there). Evidence is judge primarily; CER is against model keys, not human.
