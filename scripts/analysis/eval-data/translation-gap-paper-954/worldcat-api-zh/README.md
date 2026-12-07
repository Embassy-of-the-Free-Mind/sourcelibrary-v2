# WorldCat probe of the Chinese frame: step A inputs (#1304)

The Siku census (#784) puts 2.7% of the Zongmu in English (27 of 995 well-posed works). The six-language waves
(#954, #1217) checked how much an English-record search finds that the census missed. The Chinese frame got 30
works in the first wave and none in the second, so it has no measured blind spot. This directory holds the blind
sample and the exact queries for that check. Nothing here has been searched yet.

Built 2026-11-28 by `scripts/analysis/translation-gap-paper-954/worldcat-zh-sample.mjs` (stages `sample`, `variants`,
`queries`), then `worldcat-check.mjs --frame zh --build-only --out <this dir>`.

## The sample (seed 1304)

| | n | rule |
|---|---|---|
| negatives | 300 | census `final: not_found`, no partial English find, not `unsure`; split across the four 部 in proportion to the 10,254-work frame: 經 52, 史 62, 子 86, 集 100 (pools 166 / 195 / 241 / 311) |
| controls | 25 | every census-translated work (`tag: N`) not in wave 1 (22: 20 complete, 2 substantial), plus 3 partial finds that are standalone English books (`partial_book`: 浣花集, 嶺外代答, 明儒學案) |
| left out | 30 | the Chinese works of `worldcat-api/` (wave 1: 25 negatives, 5 controls); `worldcat-api-wave2/` had none |

The census found only 27 translated works in its 1,000, so 40 controls were not possible. Two controls are unlikely to
be in WorldCat at all: 教坊記 (a blog translation) and 東京夢華錄 (a 2024 ebook). A miss on either says nothing about
recall. `controls.json` has each control's tier and its known English citation. `draw.json` has the rules, quotas and
pool sizes.

## Files

- `probe-sample.jsonl`, `control-sample.jsonl`: the draw, labelled by file. `sample.jsonl`: both, shuffled, no label.
- `variants.jsonl`: Sonnet (claude -p, subscription, no tools), 15 works a call, blind to role. It has the wave-2 shape
  (`surname`, `author_variants`, `short_title`, `latin_title`, `english_titles`, `keywords`) plus `author_zh`,
  `author_pinyin`, `author_wade_giles`, `title_zh`, `title_pinyin` (word-divided, ALA-LC style), `title_pinyin_joined`,
  `title_wade_giles`, `title_literal` and `subject`.
- `works.json`: the blind list, shuffled with seed 1304. `answer-key.json`: key → control | negative. Keep it away
  from the screen step.
- `planned-queries.jsonl`: one row per query, `{key, type, q}`. These are the exact strings `worldcat-check.mjs` sends.
  Terms are ANDed and the English limit is `inLanguage=eng`, as in both waves.

## Queries: 2,164 for 325 works (5 to 7 each)

| type | n | example (太玄經, Yang Xiong) |
|---|---|---|
| pinyin_title | 325 | `kw:Tai AND kw:xuan AND kw:jing` |
| pinyin_joined (≤14 letters, multi-word) | 231 | `kw:Taixuanjing` |
| wade_giles_title | 325 | `kw:"T'ai hsüan ching"` |
| characters_title | 325 | `kw:"太玄經"` |
| author_english_title | 277 | `kw:Yang AND kw:Xiong AND kw:Supreme` |
| author_subject | 277 | `au:Yang AND au:Xiong AND kw:philosophy` |
| wade_giles_author_title | 270 | `kw:"Yang Hsiung" AND kw:Supreme` |
| english_title (anonymous works) | 46 | |
| literal_title (anonymous works) | 46 | |
| pinyin_subject (anonymous works) | 42 | |

## Step B: the laptop command

```
secret-lover run -- node scripts/analysis/translation-gap-paper-954/worldcat-check.mjs --frame zh --out scripts/analysis/eval-data/translation-gap-paper-954/worldcat-api-zh --delay-ms 1000
```

It needs `OCLC_WSKEY` and `OCLC_SECRET` (the TU Delft key). It writes `queries.jsonl` here and is resumable. It sends
2,164 queries: at a 1 s delay, about 40 to 75 minutes. With `--out` pointing at another directory it copies this
`works.json` and `answer-key.json` there first. Gzip `queries.jsonl` before committing, as the waves did.

`--frame zh` reads this directory's sample and planned queries. Without it, the script works as before: waves 1 and 2
rebuild byte-identical `works.json` and `answer-key.json` (checked 2026-11-28).

Steps B (search) and C (screen and verify) are not part of this PR.
