# jms845b (2026-11-25-cjk-gpu-opus-845, #845)
Files: scripts/eval/route-judge-6740/results/cjk-gpu-opus-845/{key.json, sample.json, jms-types.json, verdicts-opus.jsonl.gz, verdicts-gemini.jsonl.gz}
Rows: 23 jms leaves (same pages as jms845a). Kor/jpr cells skipped; planted, wrong-page, repeat items skipped; first valid verdict kept (Gemini had retries and 16 unparsed rows).
Arms: base-n, n-full, n-opus, each with opus-judge: and gemini-judge: prefixes, accept and :wrong (any defect severity wrong_text).
Headline recomputed: Opus accept 0/23, 0/23, 15/23; wrong text 22, 21, 4; Gemini accept 0, 0, 4; wrong 23, 23, 19. All match the record table.
Page type (kana-heavy 14 / kanji-heavy 9) from jms-types.json is in each row's note; the record's by-type n-opus counts 7/14 and 8/9 (Opus) were not re-derived.
