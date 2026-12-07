# persian5525a (2026-10-01-persian-ocr-vs-ganjoor-5525, #5525 stage 1)
Files read: scripts/eval/results/persian-ganjoor-2026-10-01/{sample.jsonl,scores-folded.jsonl}; scripts/eval/persian-ganjoor/strata.json (stratum per page). Shared helper extractors/_persian.py (imported by a and b).
Rows 20 vs record n_pages 21: the record text says '21 manuscripts' but strata.json has 20 manuscript + 3 typeset + 1 excluded front-matter (24 sampled); the 21 appears to count the excluded cataloguing page. I return the 20 manuscripts only. The record's own stage-1b says 20.
Metric 'seq_acc' (sequence accuracy vs Ganjoor, higher is better). Per-page arm: 'served' (14 pages flash-lite, rest gemini-3-flash-preview; model per page in note). Only the 9 pages 'located' have a seq score; the others have scores {} (line_global is in the note; it is order-free, available for 16 in-Ganjoor pages).
Headline reproduced: median seq over 9 located manuscript pages = 0.414 (record 0.414). Matches.
Ambiguity: the 'weak location' page (cov 0.062) is kept as scored, as the record does. Scores are higher-is-better accuracy, not error.
