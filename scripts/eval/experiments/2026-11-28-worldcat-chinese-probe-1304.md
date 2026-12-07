---
stage: metadata
measure: [judged]
languages: [zh]
scripts: [Hani]
canons: []
n_books: 325
n_pages: null
verdict: "WorldCat probe of the Siku Zongmu frame. 300 works the census called untranslated and 25 it found in English were searched with 2,164 queries. Every record was screened blind with its full catalogue entry (Sonnet, 961 calls), and Opus with web tools verified the 88 works with a screened record. WorldCat found 23 of the 25 known translations (92.0% [76.7–98.3], Jeffreys): 21 of 22 published on their own and 1 of 2 printed inside another work. Both misses are search misses. Among the 300 there is one hidden translation, an excerpt: six tales of Ren Fang's Shuyi ji in Campany's A Garden of Marvels (2015). That is 1 of 300 (0.33% [0.06–1.86], Wilson), or 0.65% [0.06–2.84] corrected by form. Four works stay uncertain, each at most an excerpt. No find is complete or substantial, so the census's 2.7% share (27 of 995) is unchanged at the point estimate: adjusted, 2.71% [1.95–4.42]. 300 works cannot separate the hidden share from zero."
status: informational
feeds: figure
decision: "No write to any store. Paper C §4.3 gains one paragraph: the Chinese share is not shown to be understated by hidden translations, but its 95% bound rises from 3.92% to 4.42%. The one hidden find belongs to the excerpt tier (3.22%), not the 2.7% tier."
superseded_by: null
issue: [1304]
---
## 2026-11-28 · WorldCat probe of the Chinese frame: screen, verify, unblind (#1304, step C)
<!-- PRIOR ART: scripts/eval/experiments/2026-11-28-worldcat-second-screen-954.md (the six-language screen and verify with full records, whose script this run extends) and scripts/analysis/translation-gap-paper-954/worldcat-recall-by-form.py (the form correction, re-done here for one frame in worldcat-zh-probe-summary.py). -->

Part of Paper C (#954, #1304). This is measurement only: nothing was written to any store and WorldCat was not called again. Models ran on subscriptions only: Sonnet and Opus via `claude -p` on gex45. No agy calls, no paid API.

**Why.** The Siku census (#784) puts 27 of 995 Zongmu works in English (2.7%). The six-language WorldCat waves measured how many translations the European censuses missed, mostly ones printed inside other books. The Chinese frame had 30 works in wave 1 and no measured blind spot. Steps A (#1305) and B (branch `paper/worldcat-zh-1304`) drew 300 negatives (split by 部 in proportion to the frame) and 25 controls, and ran 2,164 queries (21,675 records, all fetched as full records).

**What ran.**
1. `worldcat-to-probe.mjs --dir <scratch copy> --samples worldcat-api-zh` built `worldcat-api-zh/search.jsonl.gz`: 315 of 325 works returned at least one record, 29,468 records in all.
2. `worldcat-screen-v2.mjs --stage screen --frame zh --engine claude --chunk-chars 24000`. This is the v2 prompt and enrichment (uniform title, contents, includes, notes, subjects) run through `claude -p --model sonnet` with no tools. The `--engine claude` and `--frame zh` options are new; agy stays the default and its calls are unchanged. The run took 961 calls, blind to role, in 10 minutes. Five attempts failed and were rerun, 0.5% of calls. One reply kept failing because Sonnet answered twice (an answer, then a "Correction" with a second object). The parser now takes the last balanced object when the first-to-last-brace parse fails, so no reply that parsed before parses differently.
3. `--stage verify`: Opus with WebSearch and WebFetch verified all 88 works with a screened record. There is no first screen here, so every record counts as new. No call failed. It took about 20 minutes at concurrency 5.
4. Unblind and adjudicate: `worldcat-screen-zh/adjudication.json` holds the by-eye reading against the full records of every verdict other than not_translated and every control miss. `worldcat-zh-probe-summary.py` writes `summary.json` and `tables.md`.

**Adjudications.**
- ZH0473 述異記 (Ren Fang) is held as a find. Full record OCLC 903361580 lists in its contents "Shuyi ji / by Ren Fang (items 85-90)". That is an excerpt inside an anthology (form C), origin N, 2015.
- ZH0811 明小史 is overruled to not translated. The only candidate translates Li Boyuan's 文明小史 (1903-05), which postdates the Zongmu.
- ZH0513 古周易 (Lü Zuqian) is overruled to not translated. The candidate translates the Zhou yi itself, and the census counts a named scholar's edition or commentary as its own work.
- Kept uncertain, each at most an excerpt:
  - ZH0174 韻語陽秋: a dissertation on the author;
  - ZH0467 鴻苞: Lin Yutang's *Travels of Mingliaotse* (1929), possibly a separate work by Tu Long;
  - ZH0450 顏魯公集: possible single pieces in anthologies;
  - ZH0593 南雷文定: an unnamed Huang Zongxi selection in *Poetry and Prose of the Ming and Qing*.
- Two controls were found through an English other than the one the census cited:
  - ZH0587 教坊記: the census cited a blog; WorldCat found Faye Fei's anthology (1999), whose contents list "Conservatory Records / Cui Lingqin", an excerpt.
  - ZH0210 東京夢華錄: WorldCat found Saric (2026).
  Both count as found.
- Control misses: ZH0963 帝範 (Twitchett's *Asia Major* article) and ZH0640 嶺外代答 (Almonte's 2020 book). Neither record was among those the queries returned, so both are search misses, not screen misses.

**Result** (`worldcat-screen-zh/tables.md`).

| | n | value |
|---|---|---|
| recall, all controls | 23 of 25 | 92.0% [76.7–98.3] |
| recall, own publication (S) | 21 of 22 | 95.5% [80.7–99.5] |
| recall, inside another work (C) | 1 of 2 | 50.0% [6.1–93.9] |
| C recall pooled with the waves | 17 of 33 | 51.5% [34.9–67.8] |
| origin-N finds among 300 (any extent) | 1 (C, excerpt) | 0.33% [0.06–1.86] Wilson |
| corrected by form (C pooled with waves) | | 0.65% [0.06–2.84] |
| complete or substantial finds | 0 | corrected 0.00% [0.00–1.31] |
| census share 27 of 995, adjusted by the complete-or-substantial rate | | 2.71% [1.95–4.42] |
| every uncertain counted as a C find (any extent) | 5 | 3.24% [1.15–7.44] |

**What it means.** The Chinese census looks less blind than the European ones. WorldCat finds Chinese translations published on their own almost every time (21 of 22, against 64 of 77 in the waves). Its one hidden find is an excerpt in an anthology, which the census would have put in its separate excerpt tier (3.22%), not in the 2.7%. Every uncertain verdict is at most an excerpt too. So the hidden complete-or-substantial share is 0 of 300. Corrected for recall, the bound is 1.31%, and the census share stays 2.71% with its upper bound raised from 3.92% to 4.42%. Three hundred works cannot separate the hidden share from zero. The probe rules out a large understatement, but not one of up to about 1.7 points. The C recall rests on two Chinese controls, so the correction borrows the waves' 31 C controls. With the two Chinese ones alone, the any-extent interval widens to [0.06–7.25].

Data: `scripts/analysis/eval-data/translation-gap-paper-954/worldcat-screen-zh/` (`screen-v2.jsonl`, `verify-v2.jsonl`, `adjudication.json`, `summary.json`, `tables.md`) and `worldcat-api-zh/search.jsonl.gz`.
