# fable92 (2026-11-13-fable-manuscripts-92, #92)
Files read: scripts/eval/results/fable-mss-92/{score-setA,score-setB}.json/.txt, byeye-setA.md; identities from results/mss-thinking-6544/{setA-pages,setB-draw}.json. The module imports mss6544.py (same folder) for identities.
Rows: 114 = 75 Set A + 39 Set B. Record: 75 + 39. Match. Set A = 6544's 76 minus rasam|BULAC_MS_ARA_417_0069 (truncated image on the box); Set B = 6544's 40 minus 699067ef249ce014347d4e4f:260 (no usable key). Page lists are not stored in the 92 files; they are reconstructed from the record text plus the 6544 draws (counts by stratum agree: Bentham 20, CREMMA 18, HTRomance 20, RASAM 17).
Per-page scores: NONE. score-set{A,B}.json have per arm aggregates [mean,lo,hi], by_group aggregates, pairs, spread, and `worst` (10) and `fable_vs_opus2_pages` (15 largest gaps): both are biased subsets, NOT used. So every row has scores {}.
Arms in the store (aggregate only): FABLE-d1/d2, OPUS2-d1/d2, OPUSX-d1/d2 (partial), stored-opus, stored-pro, best2/mean2 combos.
Headline check from rows: only the page count/strata (75 = 20+18+20+17) -- the CER headline (FABLE d1 6.9, OPUS2 9.4) cannot be recomputed from rows.
Other tracked per-page: none for Fable. arabic-rows.jsonl holds the 6544-era arms (stored Opus/Pro) for RASAM pages, but no Fable rows; not copied into this module (see mss6544 note). Job scratch (/data/scratch/sl/jobs/fable-ocr-mss-92) holds per-page reads, untracked.
Evidence: Set A 'human' (expert refs), Set B 'model-key'. Metric 'cer'.
