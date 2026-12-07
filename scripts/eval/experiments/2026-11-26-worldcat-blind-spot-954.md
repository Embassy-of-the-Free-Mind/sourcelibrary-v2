---
stage: metadata
measure: [judged]
languages: [la, it, de, fr, nl, zh]
scripts: [Latn, Hani]
canons: []
n_books: 270
n_pages: null
verdict: "WorldCat (Search API v2, TU Delft Library key) found the English for 29 of 45 known translations (64.4% [49.8–76.8]); the earlier OpenAlex and Crossref probe found 13. Together they found 34 of 45 (75.6% [61.3–85.8]). Among the 225 works every instrument called untranslated, WorldCat found English for 3: one origin N (the Dutch Tien vermakelikheden des houwelyks, English 1682), one origin V, one origin E. Origin-N hidden rate 1 of 225 (0.44% [0.1–2.5]); corrected for the combined recall, point 0.59%, upper bound 4.03% (was 9.47% with the journal probe alone). On the strata of the paper's headline frame (no Chinese; Spanish not sampled): 1 of 200, recall 30 of 40, point 0.67%, upper bound 4.64%."
status: informational
feeds: figure
decision: "No write to any store. Paper C replaces the 10.66% sensitivity row with a point row (1.98%) and a bound row (5.90%), both from the headline-frame strata, and reports the one hidden translation found."
superseded_by: null
issue: [954]
---
## 2026-11-26 · Does WorldCat find English translations that every instrument missed? (#954)
<!-- PRIOR ART: scripts/analysis/translation-gap-g-831/offline-probe.mjs (the same 225 negatives and 45 controls against OpenAlex and Crossref; its screen and verify stages are reused unchanged) and the hand spot check of 2026-11-25 (scripts/analysis/eval-data/translation-gap-paper-954/worldcat-spot-check/, 30 works in WorldCat Discovery, stopped at a human check). -->

Part of Paper C (#954). Measurement only: nothing was written to Mongo, Supabase or any store a cron reads. Cost $0 marginal: the WorldCat key was requested for this project by TU Delft Library (ticket C261117900; the library deactivates it when the research is done), and the judging ran on the Claude subscription.

**What ran.** `worldcat-check.mjs` sent 767 queries for 270 works (author name tokens; surname with English-title words; original-title words with surname; an English-title query for works with no surname; a quoted phrase for Chinese-script titles), English-language brief records, up to 50 per query. All 767 returned HTTP 200. 218 works returned at least one record (10,491 records). `worldcat-to-probe.mjs` reshaped them for `offline-probe.mjs`, whose Sonnet screen kept a candidate for 63 works and whose Opus verify step, with web search, judged each of those. The 45 controls and 225 negatives were shuffled together (`makeRng(954)`) and judged without their labels; the answer key was joined afterwards by `worldcat-summary.mjs`.

The raw fetch (`queries.jsonl`) and the reshaped records (`search.jsonl`) are committed gzipped; `gunzip -k` both before re-running the converter or the summary.

**Result.** Counts and intervals are in `scripts/analysis/eval-data/translation-gap-paper-954/worldcat-api/tables.md`, and repeated here.

- Recall on known translations: 29 of 45, 64.4% [49.8–76.8]. All 29 were WorldCat records, not finds the judge made elsewhere. The earlier probe found 13; either probe found 34 of 45, 75.6% [61.3–85.8]; 21 were found only by WorldCat and 5 only by the earlier probe.
- Among the 225 negatives the judge returned "translated" for 3 and "uncertain" for 5.
  - DU712, origin N: *De tien vermakelikheden des houwelyks* (1678), complete in English as *The Ten Pleasures of Marriage* (London, 1682), catalogued only under its English title.
  - FR458, origin V: the French issue of the Latin bull *Cum occasione* (1653); English excerpts in the English Denzinger. The hand spot check found the same work.
  - DU562, origin E: a 1679 German version of George Fox's 1676 English tract. The English is the original.
- Origin-N hidden rate: 1 of 225, 0.44% [0.1–2.5]. Divided by the combined recall: point 0.59%; rate upper bound over recall lower bound: 4.03%. With the journal probe alone the bound was 9.47%.
- Latin: 0 confirmed in 100 negatives (1 uncertain); 11 of 20 Latin controls found.

- Headline-frame strata only (Latin, Italian, German, French, Dutch): both probes found 30 of 40 known translations (75.0% [59.8–85.8]); origin-N hidden rate 1 of 200 (0.50% [0.1–2.8]); point 0.67%, upper bound 4.64%. The paper's scenario rows use these, because the Chinese works are outside the six-language count.

**Limits.** The correction assumes the probes find hidden translations as often as they found the known ones. The known ones are those the web searches had already found, so recall on hidden translations is probably lower and the corrected rate is probably too low. An uncertain verdict counts as not found. The point estimate rests on one work. The origin of the three finds was set from the judge's reasoning and cited source, not by opening the sources a second time (`finds-origin.json`). The sample is stratified (100 Latin, 25 per other language) and the rate is pooled without weights, as in #831. 167 of the 767 queries had more than 50 matching records, so a translation ranked below 50 in a crowded author search would be missed; the controls' recall already carries that loss. Brief records do not say what a volume contains, so a translation inside an anthology is found only when the title or author field names the work.

**Two fixes to the fetch script on the way** (both in the script's history): its shuffle had copied the lossy LCG that `tests/unit/paired-stats-prng.test.ts` forbids, and it sent author names as one quoted phrase, which found 2 records for "Georg Zeämann" where the tokens in either order found 296.
