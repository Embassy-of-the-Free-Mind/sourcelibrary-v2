# siku7263b (2026-11-04-zh-siku-route-matrix-7263, #7263)
Files: scripts/eval/zh-siku-route-matrix-7263/results/{texts.tar.gz, verdicts-setA/setB.jsonl.gz, cer.json, setB-draw.json}; set A page ids from zh-gemini-reocr-7263/results/plan-siku.json.gz (same 30 pages as siku7263a).
Rows: 60 = Siku set A 30 + set B 30, 60 books. The record's n_pages 120 = these 60 Siku + 60 print pages; the print half is skipped, so 60 not 120.
Per-page arms (accept 1/0, :wrong 1/0): S stored, P, F, PO, O, FF (57 pages; 3 had no text), PFL, SFL (single Opus judge). Plus cer_vs_kanripo:<arm> (CER marks excluded) on 52 pages with a Kanripo leaf.
Verdicts are keyed by sha16 of the arm text (verdict file groups identical texts under one arm list and omits some arms), so the extractor re-hashes each text from texts.tar.gz; '#retest' / '#matrix' repeats and wrong-page controls skipped.
Headline recomputed: accepted S 21, P 33, F 58, PO 60, O 55, FF 17, PFL 41, SFL 24 of 60; wrong-text pages 31, 19, 1, 0, 1, 32, 14, 25; median CER .041 .030 .021 .018 .025 .041 .023 .032 (FF .041 on 50). All match the record's Transcription table.
Not extracted: the English-translation arms (tS..tPFL), the mixed route M (set B only), and the print 60. Evidence 'judge' with a Kanripo edition CER secondary.
Ambiguous: set A's O reads came from 10-page calls, set B's from 1-page calls (record). 'S' is the stored Gemini text (file arm 'served').
