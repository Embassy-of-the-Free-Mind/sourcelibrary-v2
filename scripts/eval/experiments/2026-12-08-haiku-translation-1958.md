---
stage: translation
measure: judged
languages: [la, de, fr, zh, it, grc, es, pi]
scripts: []
canons: [pali]
n_books: 137
n_pages: 149
verdict: "Haiku (claude-haiku-5-5) FAILS the pre-registered rule against the live route in Latin, German and French (n 25/24/20; rate 12.2 vs 5.0, 9.4 vs 3.0, 8.4 vs 2.9 weighted defects per 1,000 words; serious-error pages 13/3, 6/1, 5/1) and is worse than Gemini 3.1 Flash-Lite in the same three (interval of the difference excludes 0). Chinese, Italian, Greek, Pali, Spanish: too few pages to decide, Haiku worse or level on every point estimate. Pooled panel accept: Haiku 27/68, Flash-Lite 40/69, Sonnet 43/68, Hydrogen Low 54/69, Opus 53/69. Controls held: wrong-page 20/20, planted 12/12, repeats 29/30."
status: rejected
decision: "No route bound. Default per language: do not bind Haiku for translation (Latin, German, French: FAILS; the rest: not shown). DECISION lines on #1958. No page written: no arm met the rule in any language."
feeds: [route, cost]
issue: [1958]
router_evidence: "none — per-language n of 5 to 33 pages, one draw; the result is a DECISION per language, not a router cell"
defect_rates: "scripts/eval/route-judge-6740/results/haiku-translation-1958/defect-rates.json"
---
<!-- PRIOR ART: 2026-12-07-flash-lite-vs-hydrogen-translation-1923.md and 2026-12-08-qwen4-gemma4-translation-1948.md (the 70-page panel, its stored Hydrogen Low and Flash-Lite English, judge and rubric: reused here, not re-made); 2026-11-30-account-week-capacity-1380.md (Haiku 28/70 accepted on the same 70 pages, claude-haiku-5-5); 2026-10-08-claude-subscription-arms-6182.md ("never Haiku": claude-haiku-4-5-20251001, 10 pages a subagent, against a published reference). -->
## 2026-12-08 · Is Haiku good enough to translate into English, per language, against the live route and Flash-Lite? (v3#1958)

**Why.** Derek (2026-12-08): "I imagine haiku is good enough for translation in many routes with ocr... can you confirm?", then "is it better than gemini 3.1 flash lite? could it handle most reader requests?" Every translation route but Pali runs on agy, which is suspended on every account (#182). Haiku is the cheapest Claude engine. The stored results say no (28/70 accepted on 11-30; "never Haiku" on 10-08), but they are thin per language, and the 10-08 run used an older Haiku in 10-page batches.

## Written before the first judge call (2026-12-08, this commit)

### 1. The decision this feeds
Per language: may Haiku (`claude -p --model haiku`, one page a call, the production prompt through `scripts/batch/claude-translate.mjs`) be bound as a translation route?
- **(A) In place of the live route**, the long-run question.
- **(B) As a stop-gap while agy is out** (and for the last-hour lane, #1950), where the alternative that can run today is Flash-Lite on the paid API, or no English at all.

No route is bound by this run. Each language's answer comes back as a `DECISION:` line with a default.

### 2. The rule (numbers fixed now)
**The measure.** One blind Opus judge reads each English output alone, page image and transcription open (`route-judge-6740/judge.mjs` judgePrompt, the #1923 driver, `MAX_THINKING_TOKENS=0`). It tags every defect with a taxonomy class and a severity. Per page and arm:
- **Weighted defects** = 1 × `misleads` + 3 × `wrong_text`. `cosmetic` counts 0.
- **Rate** = weighted defects per 1,000 words. The words are the page's English length: the median word count of the arms judged on that page. Every arm on a page gets the same denominator, so an arm that drops text is not rewarded with a smaller one.
- **Serious-error page** = a page with at least one `wrong_text` defect. The judge prompt defines these as invented, dropped, duplicated, another page's text, or a wrong word that changes the sense.

**Comparisons are on shared pages only** (eval-design: the same pages, the same judge, one blind stream).
- **Against the live route (A):** the incumbent English. On the panel this is Hydrogen Low, the live route's engine, read in #1476. On new pages it is the stored English, whatever engine wrote it; results are split by that engine.
- **Against Flash-Lite (B):** on new pages, `gemini-3.1-flash-lite` sent the byte-identical prompt Haiku was sent. On the panel, the stored #1923 Flash-Lite English (it was sent Hydrogen's prompt, which differs: a caveat).

**Haiku MEETS the bar against comparator C in a language when all of these hold:**
1. n ≥ 20 shared pages in that language. Below 20 the verdict is "too few to decide", reported but not decided.
2. Haiku's rate minus C's rate (the point estimate) ≤ the margin. **Margin = max(1.0, 0.2 × C's rate) weighted defects per 1,000 words.**
3. Haiku's serious-error pages ≤ C's serious-error pages, on the same pages.
4. The judge's controls hold: wrong-page controls caught (accept = false) on at least 90% of controls; planted errors caught on at least 75%.

**Haiku FAILS** when its rate minus C's rate has a 90% by-book bootstrap interval lying wholly above the margin, or when it has 3 or more serious-error pages more than C. Anything between MEETS and FAILS is **NOT SHOWN**, which binds nothing.

**Better than Flash-Lite** (Derek's question) means: Haiku's rate is lower, and the 90% by-book interval of the difference excludes 0. Otherwise "not shown different", with the point estimate.

**Reader requests.** The report gives the share of translation requests (last 90 days: 118 rows; and the 4 books with pages waiting today) whose book language is one where Haiku MEETS (A), and separately (B).

**Stop-gap default (B).** If Haiku MEETS against Flash-Lite in a language, the DECISION default is "yes, as a stop-gap while agy is out" only if its serious-error page share there is also no more than 10 points above the incumbent's on the same pages. Otherwise the default is no.

### 3. Results that would NOT change the decision
- An accept-share difference alone (the older measure). It is reported, but the rule above decides.
- Sonnet's result. Sonnet is context for the Claude tiers (a cost ratio), not a candidate here.
- Pali, Greek, Spanish, Italian and Sanskrit at n 5 to 15. They are reported and not decided.
- Haiku beating Flash-Lite while failing against the live route. That answers (B) at most, never (A).
- A Haiku variant (several pages a call, glossary or context). At most one is tried, and only if the base arm lands within 1.5 × the margin. A variant that passes is a new route to test on a new draw, not a verdict here.

### 4. The pages (drawn 2026-12-08, `scripts/eval/haiku-translation-1958/draw.mjs`, salt `haiku-translation-1958`)
- **Panel, 70 pages:** the #1380/#1476/#1923/#1948 translation pages (Latin 15, German 15, French 10, Italian 10, Pali 10, Greek 5, Spanish 5), one per book. This is the sealed panel for these languages that holds Hydrogen Low. All 70 transcriptions are byte-identical to the ones judged on 12-07/12-08.
- **New, 64 pages:** Latin, German, French and Chinese. These carry the most reader requests in 90 days (Latin 59/118, German 15, Chinese 14) and the most pages waiting with a transcription but no English: Chinese 1.39M, German 497K, Latin 251K, French 96K, Greek 44K, Italian 13K, Spanish 12K, Dutch 7.9K, Sanskrit 4.5K (live books, `pages_ocr − pages_translated`). Per language, 10 pages with current English (one per book) and 6 with none. Transcriptions come only from the stronger readers (Gemini 3 Flash, 3.8 Flash-low, Hydrogen Low, Opus, Paddle); raw Flash-Lite OCR is excluded.
- **Reader requests, 20 pages:** 5 untranslated, non-adjacent pages from each of the 4 books with an open request and pages waiting (Sanskrit, German, Latin, Italian). These pages are several per book, so their intervals are by book (4 books). Their transcriptions are whatever is stored (5 are Flash-Lite).
- **Per language with both arms:** Latin 15+16+5, German 15+16+5, French 10+16, Chinese 16, Italian 10+5, Pali 10, Greek 5, Spanish 5, Sanskrit 5. Against the incumbent: Latin 25, German 25, French 20, Chinese 10, other languages ≤ 10.

### 5. Arms
- **Haiku:** `claude-translate.mjs read --model=haiku --per-call=1`. The model id is taken from each call's own output.
- **Sonnet:** the same with `--model=sonnet`, on the panel only (70 pages). It matched agy there on 11-30. Sonnet is judged last. The account is over its weekly pace, and the box's pace guard allows 2 `claude -p` calls at a time, shared with other jobs. If that runs out, Sonnet is the arm cut, and this file will say so.
- **Flash-Lite:** `gemini-3.1-flash-lite` through `gemini-script-client.mjs` (`lite-vs-hydrogen-1923/lite-arm.mjs`, which re-sends Haiku's saved prompt byte for byte; thinking off). New pages only; capped at $5.
- **Incumbent:** stored, never re-made.
- **Opus is not an arm**: Opus is the judge. *(Changed 2026-12-08 15:20Z, before the first judge call, on Derek's note "And haiku vs sonnet vs opus?": Opus was added as a panel arm, and a Sonnet second judge (`MAX_THINKING_TOKENS=0` set; not verified off, see Results) reads every arm of 16 panel pages as the self-preference check. Opus is reported, not decided.)*

### 6. Judge controls
- Arms are blind under neutral ids, in one shuffled stream.
- Wrong-page controls: at least 2 per arm per group. This is the arm's own English for another book's page in the same language.
- At least 5 repeats per arm (the noise floor).
- 12 planted errors, in copies of judged outputs: a negation flipped, a number changed, a sentence dropped, a sentence invented.
- The panel's Hydrogen Low verdicts from #1948 (12-08) are not reused; every arm here is judged again in this stream.

## Results (2026-12-08; written after judging)

**Run.** Writers and both judges ran on cloudlayer (job `haiku-1958-cloudlayer`, login derek@playpowerlabs, week 17% → 22%), because team@ on l7a was over its weekly pace. Models, from each call's own output: Haiku **`claude-haiku-5-5`** (the 10-08 "never Haiku" run used `claude-haiku-4-5-20251001`, ten pages a call); Sonnet `claude-sonnet-5-5`; Opus `claude-opus-5-5`; Flash-Lite `gemini-3.1-flash-lite`. 69 panel reads by Haiku and Sonnet, and 10 by Opus, were reused from #1380's kept reads (same prompt, same transcription hash); everything else was called fresh. 532 judged outputs on 149 pages of 137 books, plus 62 controls: 594 Opus judge calls and 80 Sonnet second-judge calls, both with `MAX_THINKING_TOKENS=0` set. **That setting did not turn thinking off** (Derek's tests on CLI 2.1.339 and on cloudlayer's 2.1.316, #1958 issuecomment-7523861491 and -7524199549: Opus 262 thinking tokens with it, 182 without), so both judges in this run thought; it was not verified off. The judge configuration was not changed mid-run.

**Missing outputs.** 14 Flash-Lite calls on new and reader-request pages failed with `API key not valid` (one bad key in the rotation, no spend). They were not re-run: the Latin, German and French verdicts below are already outside the margin with them missing, and Chinese stays under n = 20 either way. One page (6a16d6e8… p.59) was refused by every Claude arm (`page tags do not match`).

### The opening table: same pages, every arm (the 70-page panel)
Weighted defects per 1,000 words (misleads 1, wrong text 3), 90% by-book interval, and pages with a serious error. All five arms on the same pages, one blind Opus stream. Hydrogen Low is the live route's engine.

| language (panel n) | Haiku | Sonnet | Opus (judge is Opus) | Flash-Lite | Hydrogen Low (live) |
|---|---|---|---|---|---|
| Latin (15) | 12.9 [8.8–17.5] · 7 | 11.7 [5.9–19.7] · 5 | 5.6 [1.8–9.8] · 3 | 10.0 [5.7–14.9] · 5 | 5.8 [1.5–10.3] · 2 |
| German (14) | 11.4 [5.4–21.1] · 4 | 7.3 [1.8–16.8] · 1 | 2.6 [0.2–7.2] · 1 | 7.5 [3.8–12.0] · 4 | 2.9 [1.0–5.8] · 0 |
| French (10) | 7.9 [3.7–12.9] · 2 | 3.3 [0.6–7.4] · 1 | 0.0 · 0 | 5.9 [2.1–11.0] · 2 | 2.3 [0.3–5.2] · 1 |
| Italian (9–10) | 5.6 [3.1–8.9] · 1 | 3.5 [2.1–5.3] · 0 | 1.5 [0.4–3.2] · 0 | 3.6 [2.0–6.0] · 1 | 2.0 [1.0–3.6] · 0 |
| Pali (10) | 11.1 [6.6–16.4] · 5 | 6.3 [2.9–10.9] · 3 | 6.7 [2.1–12.7] · 3 | 10.9 [6.1–18.2] · 5 | 4.8 [1.0–10.9] · 3 |
| Greek (5) | 20.9 · 3 | 18.6 · 3 | 14.1 · 1 | 21.5 · 2 | 15.3 · 3 |
| Spanish (5) | 15.6 · 1 | 4.5 · 0 | 3.0 · 1 | 9.6 · 3 | 7.1 · 1 |
| **pooled (68–69)** | **11.4 [9.0–14.0] · 23** | **7.7 [5.2–10.5] · 13** | **4.4 [2.6–6.4] · 9** | **9.0 [6.7–11.5] · 22** | **4.9 [3.0–7.0] · 10** |
| accepted | 27/68 | 43/68 | 53/69 | 40/69 | 54/69 |
| weekly points per 1,000 pages | 0.18–0.38 | ~1.7 (not metered here; #1380) | 2.9–6.2 | paid: $2.07 list per 1,000 pages | agy (suspended) |

Haiku is last or level-last in every language. **Thinking:** the Claude writers think by default (Haiku: median 3,144 output tokens for a 2,490-character reply, about four fifths of it thinking); Flash-Lite ran with thinking off. Haiku's points above include that thinking. **Thinking could not be turned off for Haiku on these CLIs (post-hoc, 2026-12-08).** On cloudlayer (2.1.316) the first `--settings '{"alwaysThinkingEnabled":false}'` Haiku call thought 2,916 tokens, and 3,019 on a second try. On l7a (2.1.319), one 100-word Latin prompt, 4 calls per setting: plain 1,025–1,537 thinking tokens; with the setting 951–1,379; `--effort low` 0, 843, 937, 990; the setting plus `--effort low` plus `MAX_THINKING_TOKENS=0` 908–1,081. A single 0 is the model skipping thinking on its own, not a switch (two earlier single calls that read 0 did not reproduce). So the post-hoc thinking-off arms (Haiku writer; Opus judge) were not run, and every Claude call in this run, writers and judges, thought. On the panel, Flash-Lite was sent Hydrogen's prompt (#1923), not Haiku's; on the new pages it was sent Haiku's byte-identical prompt, and the order is the same there (below).

### The rule, per language (shared pages only)
`haiku_vs_live`: against the incumbent (Hydrogen Low on the panel, the stored English on new pages). `haiku_vs_lite`: against Flash-Lite. Margin = max(1.0, 0.2 × comparator). Diff interval is 90% by book.

| language | comparison | n | Haiku | comparator | diff [90%] | serious pages H/C | accepted H/C | verdict | Haiku vs comparator |
|---|---|---|---|---|---|---|---|---|---|
| Latin | live | 25 | 12.16 | 4.97 | 7.18 [4.63, 10.00] | 13/3 | 7/15 | **FAILS** | worse |
| Latin | Flash-Lite | 33 | 11.00 | 7.45 | 3.55 [1.89, 5.32] | 16/7 | 11/18 | **FAILS** | worse |
| German | live | 24 | 9.36 | 2.97 | 6.39 [3.40, 10.29] | 6/1 | 9/22 | **FAILS** | worse |
| German | Flash-Lite | 29 | 10.41 | 5.53 | 4.88 [1.99, 8.45] | 9/6 | 11/19 | **FAILS** | worse |
| French | live | 20 | 8.36 | 2.90 | 5.46 [1.87, 9.33] | 5/1 | 11/17 | **FAILS** | worse |
| French | Flash-Lite | 25 | 7.52 | 4.03 | 3.49 [0.50, 6.79] | 7/3 | 14/20 | **FAILS** | worse |
| Chinese | live | 10 | 29.76 | 15.98 | 13.77 [5.97, 21.96] | 8/5 | 1/1 | too few | worse |
| Chinese | Flash-Lite | 14 | 32.50 | 30.09 | 2.40 [−3.29, 7.89] | 13/11 | 0/1 | too few | not shown different |
| Italian | live | 9 | 5.61 | 1.60 | 4.01 [1.53, 7.28] | 1/0 | 3/9 | too few | worse |
| Italian | Flash-Lite | 12 | 8.44 | 6.39 | 2.05 [0.18, 4.97] | 2/1 | 4/11 | too few | worse |
| Pali | live | 10 | 11.08 | 4.84 | 6.25 [0.56, 11.84] | 5/3 | 4/7 | too few | worse |
| Pali | Flash-Lite | 10 | 11.08 | 10.88 | 0.20 [−5.75, 6.00] | 5/5 | 4/2 | too few | not shown different |
| Greek | live / Flash-Lite | 5 | 20.89 | 15.25 / 21.46 | 5.65 / −0.56 | 3/3, 3/2 | 0/2, 0/2 | too few | not shown different |
| Spanish | live / Flash-Lite | 5 | 15.60 | 7.05 / 9.56 | 8.56 / 6.04 | 1/1, 1/3 | 2/3, 2/2 | too few | worse / not shown |
| **pooled** | live | 108 | 12.57 | 5.55 | 7.02 [5.36, 8.64] | 42/17 | 37/76 | FAILS | worse |
| **pooled** | Flash-Lite | 133 | 13.26 | 10.07 | 3.19 [1.83, 4.61] | 56/38 | 46/75 | FAILS | worse |

**New pages only** (Flash-Lite sent Haiku's byte-identical prompt): Haiku 15.5 vs Flash-Lite 11.5 on 55 pages, diff [2.0, 6.2], serious pages 29/15, accepted 18/64 vs 30/55. Against the stored English on 40 pages: 14.5 vs 6.8, serious 19/7. **By the incumbent's engine** (Haiku/incumbent, serious H/C): Gemini 3.8 Flash-low 16.5/7.2 (n 21, 11/5); 3 Flash 7.7/4.2 (n 9, 3/0); 3.1 Flash-Lite and its preview 11.1–19.2/4.6–11.8 (n 10, 5/2). Haiku is worse than every incumbent engine, including stored Flash-Lite English.

**Reader-request pages** (3 books, 15 pages; Sanskrit dropped, its OCR is nonsense): Haiku 9.3 [6.7–14.1], 4 serious pages, 5/15 accepted; Flash-Lite 9.6 on 10 pages, 2 serious, 5/10. Too few to decide.

**The other arms against the live route (reported, not decided).** Sonnet: pooled 7.7 vs 4.8 on 68 pages, diff [1.4, 4.5], FAILS; level with Flash-Lite (7.7 vs 9.0, not shown different). Opus: pooled 4.4 vs 4.9 on 69 pages, diff [−1.4, 0.4], within the margin with 9 serious pages to 10; Opus is the judge, so see the self-preference check below.

### What Haiku gets wrong
Per 1,000 words across all its pages (n 147): meaning changed 3.1 misleads + 1.0 wrong text; **invented or added 1.25 + 0.31** (Flash-Lite 0.56 + 0.11; Hydrogen 0.45 + 0.15); **wrong page or wrapper 0.40 + 0.19** (Flash-Lite 0.04 + 0.06), most of it names pulled out of the running text into a `<note>`; omitted 0.24 + 0.35; names and numbers 0.09 + 0.21. Defects touching loaded terms (God, soul, spirit, mercury, the stone…): Haiku 41, Flash-Lite 23, Hydrogen 6, Opus 2.

1. **A sentence turned into its opposite.** Latin, [6a4c3e4d… p.18](https://sourcelibrary.org/book/6a4c3e4d15bd376a4bbb4f58?page=18) and [69dbca0e… p.106](https://sourcelibrary.org/book/69dbca0e1040d1d5e20a8ef4?page=106). Source (p.106, Pliny quoted): *Nec non aliquem ex priuatis audiuimus iuſſiſſe ſpargi parietes balnearum unguento.* Haiku: "Nor have we heard that some private person ordered the walls of baths to be sprinkled with unguent." Incumbent: "And we have heard that someone among private citizens ordered the walls of baths to be sprinkled with unguent." (*Nec non* = "and indeed". Flash-Lite made the same error here.) On p.18 Haiku adds a "not" that reverses who keeps the power.
2. **A fact invented in the summary.** Latin, [6a4ca714… p.22](https://sourcelibrary.org/book/6a4ca71419ae103166960c82?page=22), a cast list of a Jesuit school play. Source: names and school forms, no date. Haiku's summary: "A cast list from a Jesuit school drama of 1664…", keywords "Rieger, 1664, … Japanese martyrs, Maximilian Rieger". The judge: "The page gives no date. The year 1664 is made up"; the keywords name people and a subject not on the page. Incumbent: the cast list, nothing added.
3. **The name moved into a note, so the sentence loses its noun.** French, [697b0796… p.512](https://sourcelibrary.org/book/697b079611cc8928b55ea388?page=512). Source: *ceux d'Hermès & des autres Philosophes … les tristes cendres de la Bibliothèque d'Alexandrie.* Haiku: "those of <note>Hermes Trismegistus, a legendary Egyptian sage…</note> and of the other Philosophers … the sad ashes of the <note>The great library of Alexandria…</note>". A reader sees "those of and of the other Philosophers". Hydrogen Low: "those of Hermes <note>…</note> and of the other Philosophers". The same pattern hits "Jacobins" (German, 69c811ed p.213) and "Mistral" (French, 69af415d p.307).

### The judge's controls
- Wrong-page controls rejected: **20/20** (every arm 2/2 or better).
- Planted errors caught: **12/12** (negation 3/3, number 3/3, dropped sentence 3/3, invented sentence 3/3).
- Noise floor: 30 outputs judged twice, accept agrees on 29/30 and serious-error flag on 29/30; mean absolute difference 2.2 weighted defects per 1,000 words. Every FAILS above has a difference larger than that.
- **Second judge (Sonnet, `MAX_THINKING_TOKENS=0` set, thinking not verified off) on every arm of 16 panel pages (79 outputs):** accept agrees with Opus on 61/79, serious-error flag on 67/79. Ranks by rate: Opus judge: Hydrogen, Opus, Flash-Lite, Sonnet, Haiku. Sonnet judge: Opus, Hydrogen, Sonnet, Flash-Lite, Haiku. Haiku is last under both. The Opus arm ranks first under the judge that is not Opus, so its good showing is not an artefact of self-preference on this subsample (n 16, so a coarse check). The second judge ran without controls (by design: it is an agreement check), which is why `paired-arm.mjs score` marks its cells "control FAIL".
- Order: one shuffled stream for Haiku, Flash-Lite and the live route, Sonnet and Opus after; the panel's Hydrogen verdicts were not reused. Both orders were not run (single-output judge, not pairwise: the skill's single-stream design).

### Cost, from this run's own calls
- List price per page (from the CLI's own figure): Haiku **$0.0037**, Opus **$0.060** (60 fresh calls). Sonnet made no fresh panel calls here (reads reused), so its figure is #1380's.
- This login: $58.3 list across the run for 5 weekly points (17% → 22%, whole-percent readings, so 4 to 6): **about $11.7 a point** ($9.7–14.6). #1380 measured $20.8 a point ($13.4–25.0) on team@. Using both: Haiku 0.18–0.38 points per 1,000 pages, so one account-week would translate about **260K–560K pages** with Haiku; Opus 2.9–6.2 points per 1,000 pages, **16K–35K pages** a week; Sonnet about 1.7 points per 1,000 (#1380: 41K usable a week at 70% usable).
- Flash-Lite (paid): **$0.113 list** for 65 pages ($1.74 per 1,000 pages; $2.07 counting only the 55 new pages). Within the $5 cap.
- Judging: $51.5 list for 589 Opus judge calls, $3.4 for 80 Sonnet calls.

### Pages left better
None. No arm met the rule in any language, so nothing was applied (`cli-translate.mjs apply` not run). Every output is kept with its provenance in `scripts/eval/route-judge-6740/results/haiku-translation-1958/arms/{haiku,sonnet,opus,flash-lite}.jsonl.gz` (text, model, prompt hash, OCR hash).

### Reader requests
Last 90 days, 118 translation requests: Latin 59, German 15, Chinese 14, Arabic 8, French 4, Persian 4, Greek 3, Italian 3, Sanskrit 2, six others 1 each. Haiku met the rule in **no** language, so **0%** of requests fall where it is good enough. 78/118 (66%) are in languages where it FAILS (Latin, German, French); 23 more (Chinese 14 + Classical Chinese 1, Greek 3, Italian 3, Sanskrit 2) were too few to decide, and 17 (Arabic, Persian and others) untested. Of the 4 books waiting today (859 pages), Latin and German hold 569 pages: FAILS.

### What was not tested
Arabic, Persian, Hebrew, Sanskrit, Dutch (no clean transcriptions drawn, or n 0); Chinese, Italian, Greek, Pali and Spanish at n 5 to 16, too few. No Haiku variant (several pages a call, glossary, previous page): the base arm was not within 1.5× the margin anywhere. Not a pairwise judge with both orders. One draw, no held-out replication.

### Post-hoc (labelled; run after the main judge, on Derek's inbox notes of 16:41Z, 17:04Z, 17:18Z)
- **Haiku with thinking off, and the judge thinking check: not run.** No CLI switch turned thinking off: the first-call guard stopped the Haiku arm twice on cloudlayer (2,916 and 3,019 thinking tokens with `alwaysThinkingEnabled:false`), and on l7a the setting, `--effort low` and `MAX_THINKING_TOKENS=0` each still thought on 15 of 16 calls. Record: `2026-12-08-judge-thinking-check-1958.md`. So there is no thinking-off figure for Haiku's quality or its points, and the judge stays as run.
- **Translator wobble (C):** 40 pages Haiku already translated (fixed seed, 5 in each of 8 languages), translated once more exactly as run (same saved prompt, thinking as run), judged once by the Opus judge as run. Weighted defects per 1,000 words, first call against second: mean 14.9 vs 14.1, **mean difference −0.8 [90%: −3.9, 2.5]**, **mean absolute difference 8.3**; serious-error flag changes on **13/40** pages (15 then 18 pages serious), accept on 13/40. The judge alone, on the same text twice (the main run's 30 repeats): mean absolute difference 2.2, serious flag changes 1/30. **So most of the page-to-page noise in Haiku's scores is Haiku, not the judge:** the same page, translated twice, lands on a different serious-error verdict about one time in three. This does not move the verdicts above: the second call is no better on average (the difference interval spans 0), and the FAILS intervals are bootstrapped over pages that each carry one draw of that noise. It does mean a single Haiku page is a weak guide to the next one.
- Cost from these calls: 40 Haiku calls, $0.118 list ($0.0030 a page), on average 3,768 output tokens of which **2,765 thinking (73%)**, 36 s a call; 40 Opus judge calls $3.92 list. cloudlayer's login went 23% → 24% for all three post-hoc jobs together. Outputs and verdicts: `scripts/eval/route-judge-6740/results/haiku-translation-1958/posthoc/` (`posthoc-scores.json`).

### Replicated?
Direction agrees with #1380 (Haiku 28/70 accepted, same panel, same model, different judge stream: 27/68 here) and 10-08 #6182 (older Haiku, below Gemini everywhere). A second judge family (Sonnet) gives the same last place on a 16-page subsample.
