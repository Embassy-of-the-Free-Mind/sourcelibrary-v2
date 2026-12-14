---
stage: pipeline
measure: [judged_vs_reference, judged]
languages: [la, zh, grc, fr, de, he, it, en, es, pi]
scripts: []
canons: [pali]
n_books: null
n_pages: 382
verdict: "Per usable item, agy Flash low and Haiku are the cheap engines, and Sonnet and Opus cost 3 to 12 times more without a usable share shown to be higher, except Opus in translation (57/70 against agy's 49/70, p = 0.08, judge is Opus). Haiku is about 4 times cheaper than agy for page reads (40/57 usable each, but it wins Latin 26/28 against 22/28 and loses Chinese 1/15 against 6/15) and for picture records (45/80 against 50/80, not shown different). For translation, Haiku is cheaper but usable on 28/70 against 49/70 (p < 0.001), so agy stays. Summaries: agy and Haiku cost the same. One Claude weekly point bought about $20.80 of list-price calls (range $13.4 to $25.0)."
status: adopted
decision: "route-costs.json: Sonnet and Opus image OCR get measured claude_points_per_page (were null, unmetered); a disabled Haiku route is added with its points. No routing change: route changes are out of scope for #1380. The pre-registered rule names three candidates for a router cell test: Haiku page reads (Latin), Haiku picture records, agy for Pali."
feeds: [cost]
landed: ["scripts/eval/estimator/ocr/route-costs.json"]
router_evidence: "none — 57 pages over 9 languages, one draw for capacity, not a router cell (cells need k/n per language and script); the Latin split is a pointer for a cell test, not evidence for one"
defect_rates: "none — usable was CER against a typed reference (page reads) or the Opus judge's accept (translation, pictures, summary); no per-1,000-word defect counts were judged"
issue: [1380]
models: [claude-haiku-5-5, claude-sonnet-5-5, claude-opus-5-5, "gemini-3.8-flash-low"]
---
<!-- PRIOR ART: scripts/eval/estimator/ (route-costs.json, chain/capacity.json: cost per usable page by route), 2026-10-27-agy-quota-pool-6740.md (agy share from /quota), 2026-10-13-sonnet-haiku-correct-vs-opus-6667.md (Claude tiers on correction), 2026-11-29-picture-derive-1358.md and 2026-11-29-picture-meaning-from-context-1353.md (the picture tasks and their judges). They measured one engine or one task at a time, at different times and on different pages; this run puts all four engines on the same items in one session against one meter. -->
## 2026-11-30 · What does one $200 subscription account buy in a week, agy Flash against Haiku, Sonnet and Opus? (v3#1380)

**Question.** Derek (2026-11-29): how many usable items does one account produce in a week on agy Flash low, Haiku, Sonnet and Opus, which is cheapest per usable item, and is Haiku translation the cheapest? His notes of 23:35Z and 23:38Z added a hard-language cell, a summary task, a function map and the share of each output that differs between engines. The first answer was put together from runs on different pages at different times. This run puts every engine on the same items in one session.

**Rule, set before the run (issue body).** A difference in capacity under 1.5 times, or in usable share inside the judge's repeat noise, is reported as "no difference shown". The routing recommendation changes only for a task where one engine is at least 1.5 times cheaper per usable item **and** has a usable share that is not lower.

**What "usable" means** (posted on #1380 at 23:50Z and 00:10Z, before any output was scored):
- **Page read from the image.** CER against the typed reference at or under 0.15 for print and 0.25 for manuscript (`quality-bars.json`), using `benchmark-score.mjs` normalisation. The pages are 60 rows of sealed frame `test-set-264`, one per book. The table uses the 57 pages every engine was sent: agy's image-set gate (v3#466) refused 3. An empty or failed read counts as unusable.
- **Translation from stored text.** The blind Opus judge (`route-judge-6740` judge prompt, image and source open) accepts it. 70 pages: Latin 15, German 15, French 10, Italian 10, Greek 5, Spanish 5, Pali 10. Pali is the one cell the live router sends to Opus.
- **Picture record.** The #1353 record from the crop plus its context passes the quote check and its meaning is judged supported, about this picture and with nothing invented, or it has a null meaning the judge calls right. 80 pictures, seed 1353.
- **Categorizing.** The #1358 categorizer, 25 pictures a call. Usable means the #1358 judge marks none of the topics or things wrong. 60 pictures from the #1358 sample.
- **Book summary.** The live `enrich-agy-lane` summary prompt with the book's whole English text. Usable means the blind Opus judge, with the text open, finds nothing invented or wrong that would mislead a reader. 15 books. Opus was not a summary writer.

**Engines.** agy `gemini-3.8-flash-low` (milo pool, through agy-guard). `claude -p --model haiku|sonnet|opus` on one Claude login. Each call went through the production read stage, one item a call except the categorizer. Nothing was written to pages, books, pictures, Supabase or R2 (`CANDIDATE_READS=off`). **The judge is Opus for every task except page reads (CER), so Opus wrote one of the arms it judged for translation, pictures and categorizing.** That is noted beside those numbers.

### How a call becomes dollars
- **Claude.** Each call's own `claude -p` result gives its list-price cost. The login was used only by this job: it read 1% after its 11-28 reset and 7% at the end (meter read every 90 s, 23:41Z to 02:34Z). Writers ($26.66), judges ($76.23) and this job's own session ($21.92, priced from its transcript up to the last meter read) came to $124.81 list for 6 points, so **$20.80 list per weekly point**. The meter shows whole points only, so the true value lies between $17.83 and $24.96. The ops ledger's history (2026-W45..W48) gives $13.4 to $17.7. The ranges below run from $13.4 to $24.96.
- **One assumption.** Haiku's whole run cost $0.73 list, well under one meter point, so Haiku's own rate never showed on the meter. The Haiku figures assume the meter charges Haiku at the same list-to-points ratio as Sonnet and Opus. That has not been measured.
- **agy.** 240 Flash-low requests moved milo's weekly remaining from 0.0929 to 0.0917 (five matching `/quota` reads, 02:08Z to 02:32Z): **5.0e-6 of a week per request**. The 10-27 figure over a whole week and 30,103 calls is 9.6e-6, and the agy ranges use both. route-costs.json keeps the 10-27 figure.
- **Fee.** $200 a month for each plan, $46.15 an account-week. A Claude point is 1% of an account-week. Dollars per 1,000 usable = fee × share of the week per item ÷ usable share. This is the plan fee spread over the work. It is not a marginal price: a week that is not used is gone.

### The table (2026-11-29/30; ranges combine Wilson 95% on usable with the conversion range)

| task | engine | usable (n) | usable per account-week | $ per 1,000 usable |
|---|---|---|---|---|
| page read | agy | 40/57 (70%) | 130K [55K–149K] | 0.36 [0.31–0.84] |
| page read | Haiku* | 40/57 (70%) | 490K [258K–674K] | 0.09 [0.07–0.18] |
| page read | Sonnet | 38/57 (67%) | 41K [21K–57K] | 1.14 [0.81–2.19] |
| page read | Opus | 37/57 (65%) | 18K [9K–25K] | 2.58 [1.84–5.01] |
| translation | agy | 49/70 (70%) | 141K [61K–236K] | 0.33 [0.20–0.76] |
| translation | Haiku* | 28/70 (40%) | 299K [141K–464K] | 0.15 [0.10–0.33] |
| translation | Sonnet | 49/70 (70%) | 41K [22K–56K] | 1.13 [0.83–2.10] |
| translation | Opus (judge is Opus) | 57/70 (81%) | 23K [13K–30K] | 1.99 [1.52–3.55] |
| picture record | agy | 50/80 (63%) | 126K [54K–155K] | 0.37 [0.30–0.86] |
| picture record | Haiku* | 45/80 (56%) | 521K [271K–740K] | 0.09 [0.06–0.17] |
| picture record | Sonnet | 50/80 (63%) | 39K [21K–54K] | 1.19 [0.86–2.24] |
| picture record | Opus (judge is Opus) | 53/80 (66%) | 20K [11K–27K] | 2.36 [1.72–4.39] |
| categorize (25 a call) | agy | 36/60 (60%) | 3.0M [1.2M–4.1M] | 0.02 [0.01–0.04] |
| categorize | Haiku* | 44/60 (73%) | 5.8M [3.1M–7.9M] | 0.01 [0.01–0.01] |
| categorize | Sonnet | 44/60 (73%) | 617K [331K–837K] | 0.07 [0.06–0.14] |
| categorize | Opus (judge is Opus) | 35/60 (58%) | 227K [114K–326K] | 0.20 [0.14–0.40] |
| book summary | agy | 13/15 | 174K [65K–193K] | 0.27 [0.24–0.71] |
| book summary | Haiku* | 11/15 | 165K [70K–240K] | 0.28 [0.19–0.66] |
| book summary | Sonnet | 13/15 | 14K [7K–19K] | 3.24 [2.43–7.02] |

\* The Haiku points rest on the list-ratio assumption above.

The table is per task, as if the whole account did that one task all week. It does not count the 5-hour windows, the concurrency limits or the other work these accounts already carry, and none of those were measured. Pages per call matter: the categorizer's 25 a call is why its numbers are 20 to 40 times the others.

**Translation by language** (usable k/n for agy / Haiku / Sonnet / Opus): Latin 9/4/7/13 of 15; German 10/6/12/14 of 15; French 9/7/9/10 of 10; Italian 10/5/8/9 of 10; Spanish 3/2/3/3 of 5; Greek 3/0/3/3 of 5; **Pali 5/4/7/5 of 10**. Dollars per 1,000 usable for Pali: agy 0.46, Haiku 0.15, Sonnet 1.13, Opus 3.24.

**Page reads by script** (usable k/n for agy / Haiku / Sonnet / Opus): Latin 22/26/23/24 of 28; other print (Greek, French, German, Hebrew, Italian, English) 12/13/11/12 of 14; Chinese 6/1/4/1 of 15. For 12 of the 57 pages, the image the stage served is not the image the reference was typed from (sha differs; 10 of them are Chinese). On the 45 pages that match, the shares are agy 35, Haiku 37, Sonnet 33 and Opus 35 of 45. The Chinese numbers are weak evidence either way.

### Paired, same items (sign test on the items where only one of the pair was usable)
- **Page read.** No pair differs (agy against Haiku 6 v 6; every p ≥ 0.37).
- **Translation.** Haiku is lower than each of the other three (agy 25 v 4, Sonnet 23 v 2, Opus 30 v 1; p < 0.001). Opus against agy 12 v 4 (p = 0.08) and against Sonnet 11 v 3 (p = 0.06): not shown.
- **Picture record.** No pair differs (agy against Haiku 20 v 15, p = 0.5).
- **Categorize.** Sonnet against Opus 11 v 2 (p = 0.02). Haiku against agy 11 v 3 (p = 0.06): not shown.
- **Summary.** No pair differs at n = 15.

### Controls (the judge, not the writers)
- **Translation.** Wrong-page controls caught 20/20; repeats agreed 7/8.
- **Picture record.** Wrong-context controls caught 40/40; planted 8/8; repeats 6/6.
- **Categorize.** Planted wrong items caught 95–100% per arm (cannot-tell counted as missed); repeat agreement 95–100%.
- **Summary.** Wrong-book controls 3/3; repeats 3/3.

### What the pre-registered rule says
- **Page read (live: agy, plus GPU on some cells).** Haiku is 4 times cheaper with the same usable share (40 v 40), and the ranges do not overlap, so the rule is met. Two caveats keep this short of a recommendation to switch: the Haiku cost is an assumption, and the result splits by script (Latin better, Chinese worse). **Next step:** a router cell test of Haiku on Latin print, with Haiku metered by itself on an idle login.
- **Translation (live: agy).** Haiku is 2.2 times cheaper but its usable share is lower, so the rule says no change. Opus is 6 times dearer. Its higher share is not shown, and the judge is Opus. **No change.**
- **Pali (live: Opus).** agy is 7 times cheaper and its share is the same (5/10 against 5/10), so the rule is met. n = 10, and the judge is Opus, which if anything favours the Opus arm. **Next step:** a Pali router cell test with agy before the `pali-cli-opus` row changes.
- **Picture record (planned on agy, #1353).** Haiku is 4 times cheaper. Its share is 6 points lower (not shown, p = 0.5) but lower as a point estimate, so the strict rule is not met. **No difference shown.** A larger paired run would settle it.
- **Categorize (live: Haiku since #1358).** Haiku is the cheapest and has the highest share. **No change.**
- **Summary (live: agy).** agy and Haiku cost the same per usable item. **No difference shown.** Sonnet is 12 times dearer for the same share.

### How far apart the engines' outputs are (Derek's note of 23:38Z; `results/diff.json`)
Share of items where a pair's outputs differ at all, and the mean share of words that differ (word edit distance over the first 2,500 tokens):
- Page read: every pair differs on every item; 21–39% of words (Sonnet against Opus is closest at 21%, agy against Haiku furthest at 39%).
- Translation: every item differs; 49–58% of words.
- Picture record: 76–84% of items differ; 67–75% of words over the record's string fields.
- Categorize: 82–90% of items differ; 25–35% of the label set.
- Summary: every item differs; 81–85% of words.

Repeats of the same engine were not run, so these figures have no same-engine floor to compare against. The span-only re-judging check was not run (out of scope by the note).

### Function map (every model-using step)
| step | engine today | cheapest per usable item measured | measured here? |
|---|---|---|---|
| page read from image (`cli-ocr-lane`) | agy Flash low; GPU on some cells | Haiku (assumed rate), then agy | yes, 57 pages |
| OCR correction (`correct.mjs`) | agy / Opus by cell | — | no |
| translation (`cli-translate-lane`) | agy Flash, Pali on Opus | agy (Haiku cheaper but far fewer usable) | yes, 70 pages |
| Pali translation | Opus | agy, same share, n = 10 | yes |
| picture record (crop + context, #1353) | planned agy | Haiku, share not shown different | yes, 80 pictures |
| picture categorize (#1358) | Haiku | Haiku | yes, 60 pictures |
| book summary (`enrich-agy-lane`) | agy Flash | agy ≈ Haiku | yes, 15 books |
| chapters and index (same enrich call) | agy Flash | — | no |
| catalogue details (`catalogue-agy-lane`) | agy Flash low | — | no |
| image extraction (`images-agy-queue`) | agy Flash | — | no |
| prior-translation search (`ft-fresh-search`) | Sonnet | — | no |
| first-translation verification (`ft-verify`) | Claude subagents | — | no |
| quality judging (spot checks, route judges) | Opus | — | no (Opus is the instrument here) |

### What was opened by eye
Nothing, by this job's own eye. Every quality verdict in this file comes from the Opus judge (images open) or from CER against a reference. The by-script split and the image-mismatch count come from the stored hashes, not from viewing.

### Artifacts
- `scripts/eval/capacity-1380/`: draws, writers, judges, `capacity.mjs` (the conversion and the table) and `diff.mjs`.
- `results/`: `capacity.json`, `capacity-table.txt`, `cost-rows.jsonl` (one row per call, no text), `usable-items.jsonl` (per-item verdicts, no text), `ocr-scores.jsonl` (CER, no text), `diff.json`, `stages.jsonl`, and `meter.jsonl` with the login name removed.
- Full outputs per arm (same item ids) and judge packets are kept in the job scratch (`/data/scratch/sl/jobs/capacity-1380/run`), which goes to R2 after 7 days.
