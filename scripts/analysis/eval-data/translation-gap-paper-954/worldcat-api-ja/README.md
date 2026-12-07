# WorldCat probe of the Japanese frame: step A inputs (#1326)

The Japanese census (#1326) puts 4.30% [3.08–5.56] of printed Japanese works 1400–1700 in English, complete or
substantial, as works composed in Japan (43 of 997 sampled works, weighted). Like the Chinese frame before #1304, it
has no measured blind spot: nothing has checked how many translations an English-record search finds that the two
census reads missed. This directory holds the blind sample and the exact queries for that check. Nothing here has
been searched yet.

Built 2026-12-03 by `scripts/analysis/japanese-census-1326/worldcat-ja-sample.py` (stages `sample`, `variants`,
`queries`), then `worldcat-check.mjs --frame ja --build-only --out <this dir>`. Catalogue fields come from the
国書データベース (Kokusho Database), National Institute of Japanese Literature (NIJL), reused under its terms of
use §6 with credit.

## The sample (seed 1326)

| | n | rule |
|---|---|---|
| negatives | 300 | census final verdict negative: no English at any extent, not unsure, not a container; split across the census strata in proportion to each stratum's estimated in-frame size: L 156, P_und 100, P_win 36, P_out 8 (pools 497 / 239 / 128 / 8) |
| controls | 40 | census works with a complete or substantial English translation of a work composed in Japan (origin N). The census found 43; the first 40 by census key (a hash, so in effect arbitrary) |

`controls.json` has each control's tier and its known English citation. `draw.json` has the rules, quotas and pool
sizes. The P_out pool had only 8 works, so all 8 are in.

## Files

- `probe-sample.jsonl`, `control-sample.jsonl`: the draw, labelled by file. `sample.jsonl`: both, shuffled, no label.
- `variants.jsonl`: Sonnet (claude -p, subscription, no tools), 15 works a call, blind to role. It has the shape of
  the earlier waves (`surname`, `author_variants`, `short_title`, `latin_title`, `english_titles`, `keywords`) plus
  `author_ja`, `author_hepburn`, `author_hepburn_plain` (no macrons), `title_ja`, `title_kana`, `title_hepburn`
  (ALA-LC word division, macrons), `title_hepburn_plain`, `title_hepburn_joined`, `title_literal` and `subject`.
- `works.json`: the blind list, shuffled with seed 1326. `answer-key.json`: key → control | negative. Keep it away
  from the screen step.
- `planned-queries.jsonl`: one row per query, `{key, type, q}`. These are the exact strings `worldcat-check.mjs`
  sends. Terms are ANDed and the English limit is `inLanguage=eng`, as in the earlier waves.

## Queries: 2,014 for 340 works (4 to 7 each)

| type | n | example |
|---|---|---|
| hepburn_title | 340 | `kw:Tendai AND kw:sandaibu AND kw:ehon AND kw:jomoku` |
| kanji_title | 340 | `kw:"天台三大部会本条目"` |
| kana_title | 337 | `kw:"てんだいさんだいぶえほんじょうもく"` |
| author_english_title | 214 | `kw:Kosa AND kw:Tales` |
| author_subject | 214 | `au:Kosa AND kw:fiction` |
| hepburn_joined (short multi-word titles) | 171 | `kw:Bashoogyojoki` |
| hepburn_subject | 125 | `kw:sandaibu AND kw:Buddhism` |
| english_title (anonymous works) | 113 | `kw:Topical AND kw:Outline AND kw:Three` |
| literal_title (anonymous works) | 111 | `kw:Itemized AND kw:headings AND kw:combined-text` |
| artname_subject | 49 | `kw:Taijin AND kw:Buddhism` |

Hepburn without macrons is how most English-language catalogue records spell a Japanese title; the kanji and kana
queries catch records whose 880 fields carry the original script.

## Step B: the laptop command

```
secret-lover run -- node scripts/analysis/translation-gap-paper-954/worldcat-check.mjs --frame ja --out scripts/analysis/eval-data/translation-gap-paper-954/worldcat-api-ja --delay-ms 1000
```

It needs `OCLC_WSKEY` and `OCLC_SECRET` (the TU Delft key). It writes `queries.jsonl` here and is resumable. It sends
2,014 queries: at a 1 s delay, about 35 to 70 minutes. With `--out` pointing at another directory it copies this
`works.json` and `answer-key.json` there first. Gzip `queries.jsonl` before committing, as the earlier waves did.
