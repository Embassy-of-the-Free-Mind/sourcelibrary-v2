# persian5525b (2026-10-01-persian-manuscript-ocr-flash-vs-kraken-5525, #5525 stage 1b)
Files read: scripts/eval/results/persian-ganjoor-2026-10-01-stage1b/{served,flash-prod,flash-couplet,kraken-*}-folded.jsonl; page identities from stage-1 sample.jsonl + strata.json (same 20 manuscript pages).
Rows 20 = record n_pages 20.
Per-page arms (seq_acc, higher is better, only where located): served, flash, flash+couplet, kraken-ppocrv6-medium, kraken-openiti-printed-persian, -arabic-script, -ms-mellon, -ms-pretrained. line_global per arm is in the note.
Headline reproduced: median seq served 0.414 (n=9), flash 0.697 (n=13), flash+couplet 0.674 (n=12), kraken ppocrv6 0.446 (n=8). All match the record table. The 3 other Kraken arms have 1 weak located page each (the record's asterisk).
Not returned: by-eye ceiling transcription row (ceiling-folded.jsonl) - not a model arm.
