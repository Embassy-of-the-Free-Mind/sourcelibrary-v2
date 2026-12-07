# coptic5778 (2026-10-04-coptic-ocr-and-english-vs-scriptorium-5778, #5778)
Files read: scripts/eval/results/coptic-5778/scores.json (per-page cer by arm) and sample.jsonl (book_id). Tracked.
Rows 7 = the record's manuscript stratum (7 pages: Nag Hammadi Codex II x3 IA, Claremont x2, Vatican Borg.copt.109 x2). The 8 printed Bible pages are skipped; record n_pages 15.
Per-page arms: stored (5 pages; the Vatican pages have no stored OCR), flash-lite (stored 'lite'), flash (gemini-3-flash-preview). Metric 'cer' (Coptic-letter fold vs SCRIPTORIUM), evidence 'edition'.
Headline from rows: manuscript medians flash 0.0857, flash-lite 0.288, stored 0.246 (n=5) - match scores.json summary (record's pooled letter-weighted CERs 13.5/38.4/41.5% cannot be recomputed from rows alone, letter counts not in rows; the medians match the stored summary).
Claremont book_id is a UUID (d882e2d7-5639-...), not 24-hex, as stored in sample.jsonl.
The English fidelity part (judge) is a different measure and is not included.
