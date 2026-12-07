# bentham6547 (2026-10-12-replicate-published-llm-transcription-6547, #6547)
Files read: scripts/eval/replicate-6547/manifest.json (33 Bentham R0 Test page ids), results/replicate-6547/{bentham,greif}-score.json, experiment record. German city directories (30 print pages) skipped.
Rows: 33; record states 33 pages (arms read 33 / 30 Pro after 3 restarts / 31 Flash after 2 duplicates). Match. page_key = Bentham page id e.g. 096_028_001; shelfmark = box_folio work id (first two fields). This is the Test partition; 6544 Set A used the Validation partition (no overlap; 33 + 50 pages).
Per-page scores: NONE stored. bentham-score.json has aggregates only (single/{pro,flash,opus,resolve}, disagreement, correction, anchoring). anchoring detail lists planted-error outcomes for 10 pages (uids such as 035_327_001), not CER. So scores {}.
Headline check: pages = 33 matches; Pro "did not read" 3 restarted / Flash 2 duplicated are in the score file but not by page id, so a k/n from rows is not possible.
Other tracked per-page stores: none found (git grep of 096_028_001 hits only the manifest). Raw reads/scores per page are in job scratch ($JOB_SCRATCH/bentham/out) on Hetzner, untracked.
Evidence 'human' (Transcribe Bentham references, PAGE XML). Metric label 'cer' (page strict/modified CER were computed but not stored per page).
