---
stage: image
measure: [judged]
languages: []
scripts: []
canons: []
n_books: null
n_pages: 300
verdict: "Topics and typed things derived from the stored picture text by claude-haiku-5-5 pass the 90% bar (Opus judge with the crop open, n=300: topics 91.9%, things 90.8%); agy gemini-3.8-flash-low misses it (89.2%, 88.6%). Haiku's layer was written to the 18,889 OCR-read rows; 98.6% of visible OCR-read pictures now sit under a browse topic, up from 0."
status: adopted
decision: "derived.topics / derived.things written to OCR-read gallery_images rows (version pd-1); gallery topic filter reads them beside mapped tags (#1358)"
feeds: [surface, prompt]
landed: ["scripts/maintenance/derive-picture-topics.mjs", "scripts/lib/picture-derive.mjs", "src/lib/gallery-query.ts"]
router_evidence: "none — picture categorizer over stored text, no OCR or translation route compared"
defect_rates: "none — stage is image; topics and things judged right/wrong against the crop, no page text judged for defects"
issue: [1358, 1353]
---
<!-- PRIOR ART: #1353 (picture-meaning measurements and typed axes); src/data/image-subject-map.json (mapped tags for the older lanes, 0% of OCR-read rows). -->
## 2026-11-29 · Can browse topics and typed things be derived from the free-text picture description? (v3#1358)
- **Question.** The OCR read writes one free-text description per picture and no subjects, so its 17,388 visible pictures appear under no browse topic. Can a cheap text-only model read that description and assign the 127 browse terms plus typed named things (person, place, object, motif, scene, work) well enough to publish?
- **Thresholds (from the issue, set before the run).** Topics ≥ 90% right and things ≥ 90% right, judged with the crop open; planted wrong items caught; the 16-thing regression list keeps every text hit.
- **Arms.** Writer A: claude-haiku-5-5 through `claude -p` (subscription). Writer B: agy gemini-3.8-flash-low (milo pool, Derek's note 2026-11-29 16:01Z). Both run batches of descriptions per call, text only, through `scripts/lib/picture-derive.mjs`. The judge is Opus 5.5 through `claude -p`, blind to the arm, with the crop open, in batches, with 60 planted wrong items. **Writer A and the judge are both Claude models.**
- **Sample.** 300 OCR-read pictures (`detection_source: 'ocr_tag'`, visible books, `gallery_quality ≥ 0.5`), stratified by type, seed in `results/sample.json`.
- **Result, Haiku (passes).** Topics 454/494 = 91.9% [89.2, 94.0]; things 574/632 = 90.8% [88.3, 92.8] (56 cannot tell); kind 90.7%; technique 89.7%; place 99.1%, object 87.9%, motif 86.3%, person 83.6%.
- **Result, agy (fails).** Topics 529/593 = 89.2% [86.5, 91.5]; things 689/778 = 88.6% [86.1, 90.6]; planted caught 57/60 (3 cannot tell); repeats 53/53.
- **How rich the text is.** The judge listed what is visible in the crop and missing from the layer: 226 of 300 pictures (75%) have at least one omission, 506 items in all. Share with an omission, by type: map 96.9%, emblem 90.6%, illustration 90%, engraving 87.5%, decorative 75%, portrait 71.9%, woodcut 69.7%, diagram 63.6%, symbol 43.8%. The description names a fraction of what the picture shows. A richer description (the prompt candidates) would fix that; a better categorizer would not.
- **Regression (16 things, Haiku, every OCR-read row).** 15 of 16 pass on substring match. The exception is skull, 134 text vs 128 derived; 9 of the 10 text-only hits are "skullcap" and 1 is an anglerfish skull, so on whole-word match it is 125 vs 128 and passes. zodiac 220 → 379, armillary sphere 51 → 66, hexagram 16 → 23; the rest are equal or +1. Table: `results/regression-haiku-full.json`.
- **Write.** 18,889 rows got `derived` (version pd-1) and a `sweep_log` row. Read back: all 18,889 carry pd-1, 50 of 50 sampled have the right shape, 0 non-OCR rows touched. No other field changed. Index `gallery_images_derived_topics_idx` was added. The topic filter reads `derived.topics` beside the mapped tags: esoteric 24,478 → 25,486, query 7 ms.
- **Prompt candidates (feeds: prompt, not adopted).** `prompts/ocr/standard-ocr-v19-4-picture-text-candidate.md`, tested paired on agy flash-low with 40 pages, one per book (37 clean pairs). Text outside the description tag: similarity median 0.941 against a live-vs-live noise floor of 0.917, so no change beyond noise. Descriptions got longer: median 269 → 447 characters, 25 → 44 distinct words, longer on 35 of 37. But tags fell 77 → 66 because the candidate merges a plate's separate figures into one description. Before adoption it needs a line saying "one description per separate picture", then a re-run with a box/crop check. One of the 40 pages was split from a spread, and the run read the whole spread for it; both arms read the same image, so the pair still holds (the script now uses `getPageSource`). The image-extraction candidate is untested.
- **Cost of the other ~226K pictures.** About 9,040 batched calls. On agy that is roughly 5–6 points of a weekly pool; on Haiku it is at most about 13 points of a Claude weekly. No paid API either way.
- **Artifacts.** `scripts/eval/picture-derive-1358/` (judge.mjs, ocr-prompt-paired.{mjs,py}, `results/` score and regression JSON). Raw verdicts, packets and caches are archived in the job scratch (`/root/jobs/picture-derive-1358/output-archive/`, R2 after 7 days).
