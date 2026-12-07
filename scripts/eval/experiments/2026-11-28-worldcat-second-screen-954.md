---
stage: metadata
measure: [judged]
languages: [la, de, fr, it, nl, es]
scripts: [Latn]
canons: []
n_books: 1310
n_pages: null
verdict: "A second blind screen of every WorldCat record, with its full catalogue entry, by Gemini 3.8 Flash (about 1% of a week's agy quota for 2,405 calls) kept 86 of the 90 records Opus had confirmed after the first (Sonnet, brief records, a 12,000-character cut that hid 24% of records), and named 380 new records on 104 works for Opus. Pooled over both screens: WorldCat recall 82 of 110 (74.5% [65.7–81.8]), 64 of 77 on own publications and 16 of 31 inside other works; seven origin-N finds in 1,200 (from five), six of them inside other works. Corrected by form and language group: point 0.63%, bound 2.36% (from 0.43% / 2.23%). Flash alone is not a replacement: two of the four records it dropped are hidden finds."
status: informational
feeds: figure
decision: "No write to any store. Paper C v1.7: §4.5 hidden rows become 13,175 works (1.94%) and 24,690 (3.64%), from 11,840 (1.75%) and 23,853 (3.52%). For future WorldCat screens: run both screens and pool, or Flash plus a second Flash pass; never the brief-record cut alone."
superseded_by: null
issue: [954, 1217]
---
## 2026-11-28 · WorldCat screened twice, with full catalogue records (#954, #1217)
<!-- PRIOR ART: scripts/eval/experiments/2026-11-27-worldcat-recall-by-form-1243.md (the form-and-language correction this note re-runs on pooled verdicts) and scripts/analysis/translation-gap-g-831/offline-probe.mjs (the first screen and verify; its prompts are reused). -->

Part of Paper C (#954). Measurement only: nothing was written to any store. Models on subscriptions only: Gemini 3.8 Flash via agy (laptop), Opus via `claude -p` on gex45 (derek@sourcelibrary.org login).

**Why.** The first screen (`offline-probe.mjs`) showed Sonnet each work's brief WorldCat records up to 12,000 characters. A replay (`worldcat-screen-replay.py`) found that the cut hid 12,273 of 50,812 records (24%) on 406 works, 75 of them controls. A brief record (title, heading, date) is also the one that describes a translation printed inside another book worst, and those are six of the seven hidden finds. A rule filter on titles alone would have lost 5 of the 90 confirmed records, so a cheap model was tried instead.

**What ran.**
1. `worldcat-full-records.mjs` fetched `/bibs/{oclc}` (scope `wcapi:view_bib`) for all 45,279 distinct OCLC numbers: all HTTP 200, 276 MB, kept locally and not committed. The 2,878 records the second screen named are committed as `worldcat-screen-v2/full-records-hits.jsonl`. 9,588 records have a uniform title, 15,646 a contents note and 4,850 an analytic entry (`includes`).
2. `worldcat-screen-v2.mjs --stage screen`: every record, enriched with uniform title, contents, includes, notes and subjects, in chunks of 24,000 characters; 2,405 calls; blind to controls vs negatives. One call failed and was rerun. The agy weekly Gemini quota read 8% at the start and 7% after 2,300 calls.
3. `--stage verify`: Opus with WebSearch and WebFetch, only on records the first screen had not named, only on works the first verify had not confirmed: 380 records on 104 works, in 25 minutes; 4 failed to parse and were rerun.
4. `worldcat-screen-v2-summary.py` scores retention and writes the union of verdicts (translated if either verify says so; else uncertain if either does). `worldcat-recall-by-form.py --union` re-runs the correction on it.

**Adjudications** (`worldcat-screen-v2/finds-v2.json`, after a web-fetch check of the source pages on 2026-11-28):
- FR915, the 1617 manifesto of Vendôme, Mayenne and Bouillon: held. Printed complete as "A Remonstrance of the Princes, to the French King" in *The French Kings declaration against the Dukes of Vendosme and Mayenne* (London, 1617; STC 16834, TCP A06365). Origin N, form C.
- IT688, one madrigal text from Lacorcia's *Il secondo libro* (1616), translated in a CD booklet (Pan Classics, 2019): held, as an excerpt. Origin N, form C.
- FR911, a Vaugelas extract in Ayres-Bennett's *A History of the French Language through Texts*: downgraded to uncertain, since no page opened shows the book translates it.
- G692, a control: the record Opus confirmed is Dalrymple's 1596 **Scots** translation of Leslie's history, so it is not counted as WorldCat finding the English.

**Result** (`worldcat-recall-by-form-union/tables.md`).

| | first screen | both screens pooled |
|---|---|---|
| recall, all | 80 of 110 | 82 of 110 (74.5% [65.7–81.8]) |
| own publication (S) | 63 of 77 | 64 of 77 (83.1%) |
| inside another work (C) | 15 of 31 | 16 of 31 (51.6%) |
| Latin, C | 5 of 14 | 6 of 14 |
| origin-N finds in 1,200 | 5 (4 C) | 7 (6 C) |
| weighted rate, uncorrected | 0.27% | 0.38% |
| corrected point (D) | 0.43% | 0.63% |
| corrected 95% bound (D) | 2.23% | 2.36% |
| blind labeler's forms, bound | 2.32% | 2.53% |
| complete or substantial only, bound | 1.85% | 1.88% |
| every uncertain a C find, bound | 5.52% (12) | 5.79% (15) |

**Retention.** The second screen kept 86 of the 90 records confirmed after the first. Lost: IT533 and G199 (both hidden finds), FR683 and G234 (controls). G199 and G234 got no hit at all. So Flash with full records finds new things but drops some old ones, and neither screen alone is enough; the paper pools them.

**What the 30 missed controls say.** Only 10 of the 30 controls the first screen missed had any record named by the second screen, and two were recovered (Erasmus in CWE; *Barnevels Apology*), with a third confirmed only in Scots. Most misses are search misses, not screen misses: the English record was never returned. The next gain is in the queries (name variants, uniform-title searches), not the screen.

Data: `scripts/analysis/eval-data/translation-gap-paper-954/worldcat-screen-v2/` (`screen-v2.jsonl`, `verify-v2.jsonl`, `verdicts-union.json`, `finds-v2.json`, `summary.json`, logs) and `worldcat-recall-by-form-union/`.
