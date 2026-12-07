# collate734 (2026-11-22-collate-734, #734)
Files: scripts/eval/route-judge-6740/results/collate-734/{key.json, collate-score.json (per_page hand), verdicts-opus.jsonl, verdicts-opus-noref.jsonl}
Rows: 30 (record n = 30 pages / 30 books). All Hebrew-script manuscripts. page_num not stored (page_id only as page_key).
Arms per page: free-read, collate (30 each), collate-wrong (10 pages; copy-rate control, wrong edition, kept as an arm), each with :wrong;
plus noref:free-read / noref:collate (+:wrong) = same Opus judge re-run without the edition. Single judge family so no opus-/gemini- prefix.
wrong = verdict.invented_spans non-empty. Wrong-page controls and repeats skipped (key.json kind).
Hand type is stored (Opus triage by eye) and put in each row's note: 20 semi-cursive, 1 cursive, 2 mixed, 7 square (record: same, 23 not square).
Headline recomputed: accept free-read 19/30, collate 27/30, collate-wrong 7/10; invented pages 12/30, 5/30, 3/10 (judge with edition);
noref accept 23/30 and 27/30, invented 7/30 and 3/30. All match the record table.
Ambiguous: judge "with edition" is the headline judge (edition given as reference); noref is a re-judge by the same model.
