---
stage: image
measure: [judged]
languages: [la, de, fr, en, ru]
scripts: [Latn, Cyrl]
canons: []
n_books: 61
n_pages: 80
verdict: "A picture record written from the crop plus the book's words around it (arm C) quotes the book correctly (228/228 quotes found on the page they name), refuses wrong context (10/10 controls), sorts out stamps and bindings (kind right 80/80), and is about another picture only once in 66. It fails the 80% bar on meaning: 41/66 meanings (62% [50-73]) were judged supported, about this picture and free of anything invented. The misses are outside knowledge in the meaning (modern names, identifications the page never makes), meanings that rest on lines the record did not quote, and one misread sign. Search improves a little (right picture in the first ten of 2,000: 77/80 against 71/80 for today's description; 6 gained, 0 lost). Of the 283 named things C typed, 24 (8%) are not in C's own text even allowing for inflection, so the stored record can be the text and the categories derived later. The production engine, agy gemini-3.8-flash-low, written and judged the same way, scores the same on what it says (31/47 = 66% [52-78]) but says less: a meaning for 49 of 80 pictures against 66, and 7 of its 31 nulls were pictures the page does explain."
status: undecided
feeds: [prompt, surface]
decision: "Store the observation layer (kind, description, words in the picture, title, quotes with page and relation, figure label) from one call per picture; derive named things, types, topic terms and entity matches later from that text. Do not publish the meaning sentence until a prompt that forbids outside identification and makes every sentence cite its quote clears 80% supported on a fresh draw."
superseded_by: null
issue: [1353]
router_evidence: "none — a picture-record prompt test, no OCR or translation route compared"
defect_rates: "none — the judge scored record claims (supported / about this picture / invented), not OCR or translation defects per 1,000 words"
---
## 2026-11-29 · Can the book's own words say what a picture means? (#1353)

<!-- PRIOR ART: scripts/eval/image-search-6871/ (search over gallery rows, model-based; this test ranks with BM25 and no model) and scripts/lib/ocr-picture-boxes.mjs (the box and row id this builder reads). -->

**Why.** Readers search pictures by what they show and what they stand for: an ouroboros, Hermes Trismegistus, the Tower of Babel. Today a picture read by the OCR carries one short description written from the crop alone. The book usually says what the picture is, on the same page or the next, or under a figure label. This test asks whether a record written from the crop *and* those words is accurate enough to show readers, and whether it helps search.

**Sample (drawn 2026-11-29, seed 1353).** 60 OCR-read pictures (`detection_source: 'ocr_tag'`, `gallery_quality >= 0.5`, visible books): 10 each of woodcut, diagram, engraving, symbol, decorative, portrait, one per book. Plus 20 emblems from *Atalanta fugiens* (Oppenheim 1618), 80 pictures in 61 books. Stamps and bindings were left in so the record's `kind` could be tested.

**Arms.** A: today's description. B: a record written from the crop alone. C: a record written from the crop and the context builder's text (the page, both neighbours, every page using the figure label, the English where it exists); the writer did not get the page image, the judge did.

**Models.** Writer and judge are both Opus (`claude-opus-5-5`, `claude -p`, subscription). The brief asked for agy Flash as the writer, but every agy pool was below the enrich lane's 20% weekly reserve that day. Writer and judge therefore share a model, which probably makes the judge more lenient, not less. The judge was blind to the arm and had the page images and the cited pages' text open. 384 calls in all (80 queries, 80 B, 90 C, 134 judge); the account's week went from 6% to 8%.

### Against the thresholds stated before the run

| test | bar | C | pass |
|---|---|---|---|
| meaning judged supported, about this picture, nothing invented | ≥ 80% | 41/66 = 62% [50-73] (supported "yes" alone: 47/66 = 71%; yes or partly 66/66) | **no** |
| quotes found on the page named (mechanical) | ≥ 95% | 228/228 (226/228 before the fold joined line-end hyphens) | yes |
| wrong-context controls return none | all | 10/10; planted wrong meanings caught 8/8 | yes |
| right picture in the first ten of 2,000 | clearly more than A | 77/80 vs 71/80; 6 gained, 0 lost; top-1 63 vs 46 | yes, narrowly at top-10 |
| about something else | ≤ 1 in 10 | 1/66 | yes |

Judge noise: 4 of 6 repeated items got the same verdict, so a few points either way are within noise. Null meanings judged right 14/14 (pictures the text says nothing about). B (crop alone): 30/80 gave a meaning, 21 survived the quote check (quotes 56/65), and 18/21 were strict-supported; B rarely says anything, so a high rate on few records is no evidence for the crop-alone arm.

By stratum (C strict): woodcut 6/7, diagram 8/10, engraving 6/7, decorative 2/2, portrait 5/10, symbol 4/10, emblem 10/20. Symbols and emblems carry the failures.

**Why C falls short, from the judge's notes, sorted:**
- Outside knowledge in the meaning: "Tábor in Bohemia" for a plate engraved "Thabor."; "the usual sign for aqua fortis / salt"; the modern name form "Publius Licinius Valerianus" where the book prints "Publius Cornelius Licinianus Valerianus"; Lermontov, Apollo and Diana named where the page does not name them.
- True but resting on unquoted lines: most emblem "partly" verdicts. The meaning used the epigram's other lines, which are on the page but were not cited.
- A misread sign: a circle with a *vertical* bar (nitre) read as the salt sign. I opened the crop: the bar is vertical.
- A library stamp ("B.R.") put among the words in the picture.

### The derived layer (no model call; `analyze.mjs`, 2026-11-29)

Per Derek's note on #1353, the record is two layers: the observation written with the image, and the typed named things derived from it.

- **Named things not in C's own text.** 283 named things on 80 records. 240 appear as all their words in C's own text (meaning, words in the picture, quotes and their English). 43 do not by exact words; 24 (8%) do not even allowing inflection ("Roma" vs "Romae"). The 24 are names the record's own quotes do not carry: some are on the page but not quoted ("Simson", "Dagon", "Gasa" for the Samson woodcut), some are the writer's gloss ("rejuvenation", "Saturn", "snow"). So typing can be derived from the text, provided the description and quotes are full.
- **Types.** The writer used its own list (person 79, idea 67, substance 42, object 32, place 26, animal 14, other 12, plant 11). Mapped onto the issue's axes: person 79, object 74, subject 67, place 26, motif 25, unmapped 12; scene and work never came up as such (the emblem scenes went to "idea"). Typing belongs to the later pass, with the axis list in its prompt.
- **Matches.** 207/283 (73%) equal an `entities` name or alias, but that list holds 1.5M names, generic words among them, so this is loose. 39/283 (14%) equal a symbol or figure string on 100+ pictures.
- **Topic terms** through the existing raw-string map (`image-subject-map.json`): pictures with at least one term 62/80 from A, 72/80 from A + C; terms 145 to 292.
- **Real queries** (`mcp_tool_calls`, `search_images`, last 30 days: 4,026 calls, 2,567 distinct queries; counted, no query text kept). Queries whose words all appear in one of the 80 sampled pictures' text: 46 with A, 85 with A + C (39 gained, 0 lost). Of the 90 commonest, 6 either way: the 80 pictures are a small target, so the gain is the measure, not the rate.

### C on agy Flash (added 2026-11-29, Derek's note on #1353)

The question: does the engine that would run this in production reach the same result? Arm C again, same prompt, same context, same crop, written by agy `gemini-3.8-flash-low` on the milo account (through agy-guard, the crop attached in a gated workspace that allows read_file only; every call opened it). It was quote-checked the same way and judged by the same Opus judge with the same prompt, blind. Planted positives and repeats were not re-run: they measure the judge, which did not change.

| test | bar | C on Opus | C on agy Flash |
|---|---|---|---|
| meaning supported, about this picture, nothing invented | ≥ 80% | 41/66 = 62% [50-73] | 31/47 = 66% [52-78] |
| supported "yes" alone / yes or partly | | 47/66 = 71% / 66/66 | 33/47 = 70% / 47/47 |
| quotes found on the page named | ≥ 95% | 228/228 | 82/85 = 96% [90-99] |
| wrong-context controls return none | all | 10/10 | 10/10 |
| about something else | ≤ 1 in 10 | 1/66 | 0/49 |
| anything invented | | 18/66 | 11/47 |
| null meanings judged right | | 14/14 | 24/31 |

The rate is the same within noise; the coverage is not. Agy gave a meaning for 49 of 80 pictures (Opus 66), and 47 survived the quote check (3 quotes failed: two in a German geometry text that quote a "†" sign, one that joins two passages with "…"; not opened). Picture by picture, a strict-supported meaning came out of both writers for 23, Opus alone 18, agy alone 8, neither 31: Opus gives a reader a good meaning for 41 of 80 pictures, agy for 31. Agy never gave a meaning where Opus gave none. It cites fewer lines (1.7 quotes per meaning against 3.5), and that is where it stops short. The 7 wrong nulls (judge notes, text only) are three portraits with the sitter's biography printed beside them (Trajan, Valerian, Trivulzio), an Ecce Homo woodcut, a line of printed music, the mercury sign in a recipe and a geomantic dot figure whose line is printed next to it.

`kind` was judged right 75/80 against 80/80, but this is the judge, not the writer: on the five misses (four inline alchemical signs, one line of music) Opus wrote the same `kind: "picture"` and was passed because its meaning said what the sign was. Inline signs should get their own kind in the next prompt either way.

By stratum (strict): woodcut 5/6, diagram 5/7, engraving 4/4, portrait 4/5, symbol 2/5, emblem 11/20. Calls: 90 agy calls, none retried, 14.7 s and about 13.5K tokens in, 0.8K out each. Milo's Gemini weekly bucket read 9.36% left before (two reads, 16:06Z) and 9.28% after (9.283, 9.280, 16:19Z); its 5-hour bucket went from 99.6% to 99.3%. That is about 0.09 points of an account's week per 100 pictures, an upper bound if anything else ran on milo in those 13 minutes. 18,790 rows would take about 17 points of one account's weekly Gemini bucket; at about 40 pictures per 1,000 pages read, 0.035 points per 1,000 pages. The prompt fix in the recommendation must also ask agy to quote the line it rests on and not to leave a picture unexplained when its heading or the paragraph beside it names it.

### Cost

One writer call per picture: about 16K tokens in (crop and context text) and 1K out, 10-12 s. On Opus, 384 mixed calls moved this account's week by 2 points, about 190 calls per point. The meter shows whole points, so this could be off by half either way. 18,790 OCR-read rows would take about one account-week of Opus, roughly half to one and a half weeks. The planned writer is agy Flash, which costs Claude nothing but needs the agy pools above their reserve. From the frame (18,889 picture rows over 475,366 pages whose OCR changed since 2026-11-20), about 40 pictures per 1,000 pages read: 40 calls, about 0.2 of an Opus account-week point. The derived layer is one text call per record, no image, and can run in batches.

### Recommendation

Written once, with the image and the context:
- `kind` (picture, decoration, binding or stamp): 80/80 right.
- A description that names every figure, object and symbol by its plain and its usual name, says the technique where it can be seen, and lists what is to *mention*, not a list to choose from.
- The words in the picture, verbatim, with an English rendering.
- The title from the book, in the original and English, and the figure label.
- Evidence: page, quote, English, relation. Quotes passed 228/228.
- The meaning, stored but not shown to readers until the prompt is fixed and re-tested. The fixes: no identification the page does not make; every sentence cites the line it rests on; an uncertain sign is called uncertain; stamps are not words in the picture.

Derived later from that text, re-runnable without reading an image: named things and their types (subject, motif, person, place, scene, object, work), the 127 topic terms, the technique label, entity matches, search text and vectors.

Files: `scripts/lib/picture-context.mjs` (builder, with `tests/unit/picture-context.test.ts`), `scripts/eval/picture-meaning-1353/{draw,run,score,analyze}.mjs`. Outputs are scratch, not committed.
