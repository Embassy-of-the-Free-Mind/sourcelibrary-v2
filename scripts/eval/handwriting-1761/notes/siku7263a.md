# siku7263a (2026-11-03-zh-gemini-reocr-cell-7263, #7263)
Files: scripts/eval/zh-gemini-reocr-7263/results/{plan-siku.json.gz (30 pages, book_id, page_number), verdicts-siku.jsonl.gz}
Rows: 30 (record: 30 Siku pages, 30 books; the 30 print pages skipped). Controls (wrong_page) skipped; identical texts share one verdict (arms list).
Arms: S stored, P Paddle whole-page lane, O Opus correction (gemini>opus); accept 1/0 and :wrong (any defect severity wrong_text). Single Opus judge, no prefix.
Headline recomputed: accepted S 8/30, P 14/30, O 26/30; wrong-text pages 18, 14, 1 - all match the record's Siku table exactly.
Note: pages are tagged `print` by OCR but belong to the hand-copied Siku Quanshu cohort (the record infers handwriting from the cohort, #5600, not page by page). Language zh (Classical Chinese), Hani.
These same 30 pages are set A of siku7263b. The cheap-arms results (results/cheap-arms) belong to another record and were not read.
