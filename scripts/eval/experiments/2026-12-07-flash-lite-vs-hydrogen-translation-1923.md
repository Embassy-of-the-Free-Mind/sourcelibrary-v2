---
stage: translation
measure: judged
languages: [la, de, fr, it, grc, es, pi]
scripts: []
canons: [pali]
n_books: 110
n_pages: 110
verdict: "On these 70 #1380 pages, with Hydrogen's agy prompt, Flash-Lite translates into English worse than Hydrogen Low. On the same pages, judged blind together, Hydrogen Low is accepted on 55/70 and Flash-Lite on 41/70 (Hydrogen only 16, Flash-Lite only 2, p = 0.001), and Flash-Lite has more pages with invented text (18 against 11). The Flash-Lite Spanish already served (pivoted from the English) is accepted on 35/40, with no invented text or omissions found."
status: undecided
decision: "No router change from this run. For the 100,000-book plan it is evidence against Flash-Lite as the English translation model: about 20 points fewer accepted pages than Hydrogen Low. Flash-Lite costs about $1.80 per 1,000 pages at list price ($0.90 on Batch); Hydrogen ran on the agy subscription, which is now suspended, and its paid-API price was not measured, so the cash difference between the two is not in this run. The Spanish pivot step (English to Spanish) on Flash-Lite showed no reason to change it; Part B did not judge Spanish whose English changed later, nor Spanish end to end against the source."
feeds: [route, cost]
landed: ["scripts/eval/route-judge-6740/results/flash-lite-vs-hydrogen-translation-1923/scores.json"]
supersedes: []
superseded_by: null
issue: [1923]
router_evidence: "none — 70 pages over 7 languages and 40 Spanish pages over 15 source languages, one draw each; no language reaches a router cell's n (the #1476 write-up's reason, same pages)"
defect_rates: "none — invented-text counts are per page per arm, in the body and results/flash-lite-vs-hydrogen-translation-1923/scores.json; no per-1,000-word rate"
---
<!-- PRIOR ART: 2026-12-01-gemini4-replaces-flash-low-1476.md (same 70 pages, same judge and rubric; Hydrogen Low's stored translations from that run are this run's Hydrogen arm); 2026-11-30-account-week-capacity-1380.md (the pages and the rubric). -->
## 2026-12-07 · Is Flash-Lite as good as Hydrogen Low for translation, and how good is the Flash-Lite Spanish we serve? (#1923)

**Why.** Derek is pricing the 100,000-book plan and asked for a judged test before choosing Flash-Lite (paid API, cheap) or Hydrogen Low (agy, the current router choice) for translation.

### Part A: Flash-Lite against Hydrogen Low, into English, on the 70 #1380 pages

**What ran.**
- **Hydrogen Low arm:** its stored #1476 translations of the 70 pages (Latin 15, German 15, French 10, Italian 10, Pali 10, Greek 5, Spanish 5). Hydrogen was not run again.
- **Flash-Lite arm:** `gemini-3.1-flash-lite` on the paid API through `scripts/lib/gemini-script-client.mjs`, one page a call, sent the **byte-identical prompt** each Hydrogen page was sent in #1476 (same source text and context). 73 calls (3 retries after the strict one-page split refused a reply), $0.13 at list price. Script: `scripts/eval/lite-vs-hydrogen-1923/lite-arm.mjs`.
- **Judge:** #1380's blind Opus judge and rubric, page image open, through `scripts/lib/claude-cli.mjs`. Both arms were judged **in the same blind batches** under neutral codes, because the judge drifted between 11-30 and 12-01 (Hydrogen Low scored 59/70 on 12-01 and 55/70 today). 12 wrong-page controls and 8 repeats. `paired-arm.mjs check` passed before any judge call.

**Results** (ranges are Wilson 95%).

| arm | accepted | Wilson 95% | mean fidelity | pages with invented text (T7, T10, O1) | wrong-text pages | controls caught | repeats agree |
|---|---|---|---|---|---|---|---|
| Hydrogen Low (stored) | **55/70** | 68–87% | 4.1 | 11 (21 defects: T7 9, T10 11, O1 1) | 10 | 6/6 | 4/4 |
| Flash-Lite | **41/70** | 47–69% | 3.7 | 18 (27 defects: T7 10, T10 12, O1 5) | 21 | 6/6 | 4/4 |

- **Paired:** both accepted 39, Flash-Lite only 2, Hydrogen only 16, neither 13; sign test p = 0.001. Flash-Lite is 20 points lower (paired-arm: −20 [−31, −9]). Fidelity difference −0.4.
- **Why Flash-Lite pages fail:** mostly misreadings of the source (O6 37 defects, T8 17). Hydrogen's rejections are mostly O6 (15) and O7 (12).
- **By language** (Hydrogen / Flash-Lite): French 9/9 of 10, Latin 10/9 of 15, German 14/8 of 15, Italian 10/8 of 10, Pali 6/3 of 10, Greek 2/2 of 5, Spanish 4/2 of 5. The gap is largest in German and Pali; French, Latin and Greek are level on these pages.
- **Noise floor:** the same arm judged twice flips accept on 0/8 pages.
- **Output format:** 18/70 Flash-Lite replies tagged the page with its printed page number instead of the expected one; with one page a call these were accepted as the page. Two pages (Latin 69dbcbde…, Italian 6a16d6e8…) were refused twice by the strict split (a note outside the tag; an invented second page tag). They were judged from the raw reply and both were rejected anyway, so the headline equals the as-judged count.

**Flash-Lite cost.** Per page (retries included): 3,464 input, 625 output, 0 thinking, 29 cached tokens. At list price ($0.25 / $1.50 per million): **$1.80 per 1,000 pages standard, $0.90 on Batch**. (Hydrogen's agy input for the same prompt was about 6.9K tokens, agy's own system prompt included; it runs on the subscription, not the paid API.)

### Part B: the Flash-Lite Spanish already served

**What ran.** 40 pages carrying `translations.es` with `source: 'ai-pivot-en'` and model `gemini-3.1-flash-lite`, one page per book, from live books (`visible: true, pages_count > 0`), found through `books.pages_translated_es` and spread over 15 source languages (40 of the 102 live books with Spanish; 5 of 45 books tried were skipped because no sampled page passed the filter: Flash-Lite pivot Spanish, non-empty English and Spanish, and English not edited after the Spanish was made). The same Opus judge read the Spanish against the English it was made from, page image open. 8 wrong-page controls (another page's Spanish from the same book) and 5 repeats. Script: `scripts/eval/lite-vs-hydrogen-1923/draw-b.mjs`, `judge.mjs`.

**Results.** Accepted **35/40** (Wilson 74–95%), mean fidelity 4.53, one wrong-text page. Defects that mislead or are wrong: omission 0, invented text 0, wrong sense 5 pages, untranslated English 0, broken or truncated 1 (margin markup, D1). Rejections: Latin 3 of 4, German 1 of 5, Mixtec 1 of 1; every other language accepted. Controls 8/8 caught, repeats 5/5 agree.

**One arm only.** Part B has no Hydrogen comparison: the agy (Google) plans are suspended, and running Hydrogen on the paid API is spend this job may not take (#1923). It measures the Spanish step alone (English → Spanish); errors already in the English are judged against the page image but are not this step's fault.

### Cost of the run
- Flash-Lite arm: 73 calls; 242,496 input, 43,764 output, 0 thinking, 2,033 cached tokens; $0.1263 list.
- Opus judge (subscription): 213 calls; 1,138 input, 1,341,332 cache-read, 1,704,987 cache-create, 188,347 output tokens; $17.68 list.

### Caveats
- n is small: 70 pages in Part A (5 to 15 per language), 40 in Part B. Greek (5), Spanish (5) and every Part B language but a few have too few pages to say anything per language.
- One draw, one judge family (Opus). Not replicated.
- Flash-Lite was sent Hydrogen's agy prompt variant, not the exact prompt `translate-worker` builds for the paid API. Temperature 1 (Gemini 3.x default), maxOutputTokens scaled to the source length.
- Stored Hydrogen outputs against fresh Flash-Lite outputs: same prompt bytes, different days.

### Replicated?

No. A held-out draw of German and Pali pages would test where the gap is largest.

### Reproducing
- `lite-arm.mjs` calls the paid Gemini API (capped at $5) and `callGemini` writes one `gemini_usage` metering row per call to production Mongo.
- `judge.mjs packet-a` reads the #1476 outputs from `/root/jobs/gemini4-1476` on gex45, and the packets carry absolute box paths; the run is not reproducible from the repo alone. The `lenient` flag on the two double-refused Flash-Lite pages was set by hand in the arm's meta files.
