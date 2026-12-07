---
stage: metadata
measure: [judged, agreement]
languages: [zh]
scripts: [Hani]
canons: []
n_books: 1000
n_pages: null
verdict: "Of the 10,254 works in the Siku Quanshu Zongmu (1782), 27 of 995 well-posed in a seeded uniform draw have a published English translation, complete or substantial: 2.71% [1.87–3.92], about 280 works [190–400]. Corrected for the two reads' measured sensitivity (capture-recapture), 2.79% [1.82–3.89], 286 [187–399]. Another 32 (3.22%) exist in English only as excerpts. The translated works are mostly pre-Song classics and masters (19/62, 31%); Song–Yuan 7/239, Ming 0/419, Qing 1/273. The 1368–1700 window: 0 of 564 [0–0.68%]. Copied works 25/351 (7.1%) vs 存目 2/644 (0.3%). 21 of the 27 have a complete modern scholarly translation. A recall test with Wade-Giles, 字/號 and alternative titles found 0 new in 200. 2026-11-23."
status: informational
feeds: figure
decision: "No write. The Chinese row for the #782 table is ~280 works [190–400] of 10,254 (2.7%); the Ming–early Qing window comparable to the European 1400–1700 frames is 0/564 (≤0.7%)."
superseded_by: null
issue: [784, 782]
---
## 2026-11-23 · How many works in the Siku Quanshu Zongmu have ever been published in English? n=1,000 (#784)
<!-- PRIOR ART: scripts/analysis/siku-translation-census.mjs + siku-denominator.json (the June census: a recall floor over the 58 Wikidata works with an English label, no frame of the whole Zongmu, verdicts not reused); scripts/eval/experiments/2026-11-03-german-translation-share-n1000.md (the recipe and report shape this run follows); gap-validation-cli-adjudicate.mjs (extended with --lang chinese, --verify, --shard) and translation-share-estimate.mjs (the estimator siku-census-estimate.mjs adapts). -->

Part of #782.

**Question.** What share of the works that the Qianlong editors catalogued in 1782 has ever been published in English? This is the Chinese row of the #782 table, measured with the same instruments as the European languages (#783). It is a measurement only. Nothing was written to Mongo, Supabase, `translation_catalogs` or any store a cron reads. The cost was $0 marginal: subscription CLIs only, no Gemini API.

**Frame.** The whole 四庫全書總目提要, parsed from the 200 juan pages of zh.wikisource (`siku-zongmu-frame.py`): **10,254 entries**, asserted. Of these, 3,489 were copied into the Siku and 6,765 are 存目 (listed only). The published figures are 3,461 / 6,793, so 28 entries sit on the other side of the copied/存目 line in the Wikisource section headings. By part: 經 1,776 · 史 2,136 · 子 2,941 · 集 3,401. Each entry carries title, juan count, part and class, the opening clause of the tiyao, and the dynasty and author parsed from it.

A wider frame was not obtainable as a list. The 全國古籍普查 register holds 991,408 copy-level records, but it is search-only, capped at 500 hits, and is not a works list. The 中华古籍总目 exists in print only. Details are in the #784 frame comment.

**Draw.** `siku-census-sample.mjs --n 1000 --seed 7751`, a uniform draw: 經 175 · 史 214 · 子 274 · 集 337, with 647 存目. Blind cards carry the Chinese title, pinyin, author with pinyin, dynasty and Siku category, and no English label.

**Frame fixes before estimating** (dispatching-session notes, 14:11Z):
- **Dynasty.** Entries whose tiyao opens 舊本題 X were carrying the *attributed* dynasty. Opus read the tiyao of all 45 attributed rows in the sample and of a random 50 others, and took the editors' own dating. That changed 16 of the 45 (e.g. 續博物志: 晉 → 宋) and 1 of the 50 controls. 墨子 had been read as Song from 宋大夫 and is now 周. The audit is in `dynasty-audit.json` and the generator applies it. Attributed rows outside the sample were not audited.
- **Pinyin.** Surnames now take their surname readings (曾 Zeng, 樂 Yue, 查 Zha, 翟 Zhai, 尉遲 Yuchi …), and the given name is written as one word. This changed the spelling for 13 sampled authors. All 13 were re-read by both instruments and stayed untranslated on both.
- **FAILs.** Sonnet parse failures were recovered, not dropped: 54 by `--reparse` of the saved replies, and the rest by a retry. 0 remain.

**Instruments:**
- **agy:** Gemini 3.8 Flash-low with grounded `search_web`, on all 1,000, sharded over three pools. All 1,000 searched.
- **Sonnet:** blind, on all 1,000.
- **Opus verifier:** every work either read calls translated or partial, plus every dispute (container status included), with both reads shown and the sources opened: 77 works.

**Verdict.** The verifier's verdict is final wherever it ran. Elsewhere both reads agreed on not found. Containers and unsure verdicts are left out of the denominator, which leaves **n = 995** well-posed works. Tags:
- **N:** composed in Chinese.
- **V:** a Chinese translation of another language's work. None of the positives is V.
- **partial:** excerpts only.

### Result

| measure | share of 995 | → works (×10,254) |
|---|---|---|
| **translated, complete or substantial (N; N+V identical)** | **27 · 2.71% [1.87–3.92]** | **278 [192–402]** |
| capture-recapture adjusted | 2.79% [1.82–3.89] | 286 [187–399] |
| strict reading: drop the 2 doubt rows (below) | 25 · 2.51% [1.71–3.68] | 258 [175–378] |
| with a complete modern scholarly translation | 21 · 2.11% [1.38–3.20] | 216 [142–329] |
| excerpts only (partial) | 32 · 3.22% [2.29–4.50] | 330 [235–462] |
| any English, including excerpts | 59 · 5.93% [4.62–7.57] | 608 [474–777] |

Intervals are Wilson 95%.

| cut | n | translated | partial |
|---|---|---|---|
| pre-Song | 62 | 19 · 30.6% [20.6–43.0] | 8 · 12.9% |
| Song–Yuan (incl. Liao, Jin) | 239 | 7 · 2.9% [1.4–5.9] | 15 · 6.3% |
| Ming | 419 | 0 · 0% [0–0.91] | 5 · 1.2% |
| Qing | 273 | 1 · 0.37% [0.06–2.05] | 4 · 1.5% |
| **1368–1700 window** (composition year; dynasty where none) | **564** | **0 · 0% [0–0.68]** | 8 · 1.4% |
| 經 classics | 174 | 3 · 1.7% | 1 |
| 史 histories | 214 | 7 · 3.3% | 7 |
| 子 masters | 271 | 16 · 5.9% [3.7–9.4] | 8 |
| 集 collections | 336 | 1 · 0.3% | 16 · 4.8% |
| copied into the Siku | 351 | 25 · 7.1% [4.9–10.3] | 23 |
| 存目 (listed only) | 644 | 2 · 0.31% [0.09–1.13] | 9 |

Two dynasty-unknown works are not shown. The window has 564/995 of the draw, about 5,800 works in the frame, so at most about 40 of them are in English at the 95% bound. The one Qing positive is 異域錄 (Tulišen's embassy report, Staunton 1821).

**Agreement and sensitivity.** agy and Sonnet agreed on 979 of 995. Of the 27 confirmed positives, agy found 24 and Sonnet 22; both found 19, and none was found by neither. The Chapman estimate is 27.75, which means about 0.75 positives missed by both. The verifier rejected 3 agy positives and 1 Sonnet positive.

**Pace: decade of the first English translation of the 27.** 1820s 1 · 1880s 2 · 1910s 1 · 1920s 1 · 1940s 3 · 1950s 1 · 1970s 1 · 1980s 3 · 1990s 4 · 2000s 1 · 2010s 3 · 2020s 6. 16 of the 27 first appeared in 1989 or later, and six since 2020 (Kurz 2021, Lynn 2022, Xiong 2023, Liu 2024, Hsu 2025, Lin–Vankeerberghen 2025). The count is still rising.

**Translation type** (dispatching-session note 14:15Z; Opus over the verifier's evidence, `translation-types.json`):
- **Of the 27 translated:**
  - 21 complete modern scholarly (1950 on).
  - 4 complete pre-1950: Staunton 1821, Balfour 1884 胎息經, Hirth–Rockhill 1911 諸蕃志, and Erkes 1945–50 老子注.
  - 2 abridged or doubtful, the **doubt rows**: 東京夢華錄 (a 2024 ebook not stated to be complete) and 教坊記 (a self-published, unfinished blog). The strict reading above drops them.
- **Of the 32 partials:** 31 are excerpts, in an anthology 12, websites, magazines and single-part books 12, a monograph 3, an article 2, an appendix 1, a thesis 1. The other one is an abridged selection (明儒學案, Ching 1987). Three partials rest on thin evidence (淮海詞, 理性元雅, 須溪集).

**Recall test for title and name variants** (note 14:15Z; `siku-recall-enrich.py`). This took a seeded 200 (seed 784) of the 936 works read as untranslated and not partial, and re-read them with an enriched card. The card adds:
- the title and author in Wade-Giles;
- the author's 字/號 from the tiyao (101 cards);
- other titles of the work (10 cards);
- the category in English;
- an instruction to search older romanisations and descriptive English titles.

Both reads ran again. Sonnet raised 2 leads and agy none, and the verifier rejected both: 方言 (Serruys 1959 is a study, not a translation) and 西京雜記 (a self-hosted parallel text with no publisher). **0 new translations in 200, at most 1.9% at the 95% bound.** Scaled to the untranslated pool, that is at most about 180 works. The point estimate needs no variant correction.

**Caveats.**
- Opus is the single verifier.
- The doubt rows show that the rule on self-published translations was applied unevenly: 教坊記's blog was kept as translated, while 西京雜記's self-hosted text was rejected. The strict row removes the first.
- The dynasty audit covers the sampled rows only.
- A 宋 entry is read as Liu Song when its neighbours in a date-ordered section are pre-Tang. This is a heuristic.
- 咸淳臨安志 opens 元潛說友 in the Wikisource text, where the received Zongmu has 宋. This is a source-text question and was left as parsed.
- The window cut uses the reads' composition-year estimates and falls back to dynasty where none was given.

**Files** (`scripts/analysis/eval-data/siku-census-784/`):
- the frame and draw: `zongmu-frame.json`, `siku-blind.json`, `dynasty-audit.json`;
- the main-pass verdicts: `verdicts-{agy,sonnet,opus}.jsonl`;
- the outputs: `siku-final-verdicts.jsonl`, `siku-estimate.json`, `translation-types.json`;
- the recall test: `siku-recall-blind.json`, `recall-verdicts-{agy,sonnet,opus}.jsonl`.

Rerun the estimate with `node scripts/analysis/siku-census-estimate.mjs --agy <agy jsonl> --sonnet <sonnet jsonl> --opus <opus jsonl>`.
