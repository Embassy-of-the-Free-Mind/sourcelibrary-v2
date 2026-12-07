# train1734 (2026-12-03-train-our-own-ocr-model-1734, #1734)
Files read: scripts/eval/experiments/2026-12-03-train-our-own-ocr-model-1734.md; tracked dir scripts/eval/ocr-train-scope-1734/ (count.mjs, latin-refs-exclude.json, latin-test-pages.json, 71-latin-distill-v2.sh).
Rows: 0 (record n_pages null; stated "Nothing was trained, read or judged"; front matter: "router_evidence: none - a census and a plan; no route was read or judged"). latin-test-pages.json is the 288 typed LATIN PRINT leaf-checked pages for a future run, not a handwriting test.
It tested no handwritten pages at all, so the extractor returns [].
What it concluded about training for manuscripts (quotes):
- "Never for a small student. Hands do not transfer (the Greek run)." (Latin/Greek/Arabic/Hebrew manuscripts, 26K-76K pages each)
- "Greek manuscripts (10-23) | no transfer to another hand (Whish 147 hand B 0.62 vs 0.24)"; re-run conditions "line-level labels: No. None made" and "a base model that reads minuscule: No. Opus itself passes 11/30 there".
- "NDL Japanese manuscripts 0/23" and "MAKHZAN alone 0/60": "No bare GPU read has passed a write gate in any cell".
- "Persian manuscript ... Trained already; waits on a human judge" (as Opus's draft the MAKHZAN LoRA "equals a two-read route at a quarter of the price").
- "Mongolian ... the one script where no general model reads at all, so training is the only road, and it waits on a Mongolist's labels" (516 of >= 1,000 columns; 56.8% -> 23.6% CER on 494 columns in the 2026-10-19 pilot, which is a separate record).
- "All 344 keys are Latin print"; typed labels for every manuscript row of the census: 0.
Headline reproducible from rows: none (no rows). Decision line: "No GPU money for training... Latin print: one preregistered run on the gex45, $0".
