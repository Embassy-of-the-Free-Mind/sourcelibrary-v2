# #1052 results: what is here and under which licence

Regenerate with `run.mjs corrections && run.mjs v2 && run.mjs score` (inputs in `$JOB_SCRATCH`; see the record
`scripts/eval/experiments/2026-11-26-judge-reference-v2-1052.md`).

- `corrections.jsonl`: one row per adjudicated place (3,398): page key, stratum, source, position, both families'
  answers and classes, status. **CHURRO-DS and DTA rows carry no words** (ids, offsets, edit sizes, classes only).
- `pages.jsonl`: per reference: differences, asked, corrected, unsettled, convention, stands, full/partial, the
  reference's own error rate.
- `score.json`: step 1 counts and step 2 (both judges re-scored on v2). Every number in the record comes from here.
- `v2-texts.json`: corrected texts of the 36 pages with at least one patch whose source allows redistribution:
  EEBO-TCP (CC0 1.0, 12 pages), CAMENA (CC BY-SA, 3 pages; attribution: CAMENA, Universität Mannheim), Kanripo
  (CC BY-SA 4.0, 21 pages; attribution: Kanseki Repository). These derivatives keep the same licence.
- `r2.json`: where all 240 v2 texts are (private bucket `sl-corpus-snapshots`, key
  `eval-refs/reference-v2-1052/v2-texts.json.gz`, sha256 checked by a full read-back).

Not committed: **CHURRO-DS** (research use only) and **DTA** (each text has its own licence, some
non-commercial, and the per-text manifest is only on R2 (#6012)). Both are in the private R2 object only.
