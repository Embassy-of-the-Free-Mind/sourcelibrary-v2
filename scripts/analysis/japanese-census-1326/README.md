# Japanese census (#1326): how much of Japanese print 1400–1700 is in English

Catalogue data: **国書データベース (Kokusho Database), National Institute of Japanese Literature (NIJL)**,
https://kokusho.nijl.ac.jp/. The records are reused under NIJL's terms of use (§6: reuse with credit). The files
under `scripts/analysis/eval-data/japanese-census-1326/` hold catalogue fields only (ids, titles, authors, dates,
genre words, held-copy dates), no text from the books.

Result and method: `scripts/eval/experiments/2026-12-03-japanese-census-1326.md`.

## Pipeline

Scratch is `$JOB_SCRATCH` (`/root/jobs/japanese-census-1326` on gex45). The frame list is #1310's
`scripts/analysis/eval-data/catalog-frames-1310/nijl-kokusho-works.jsonl.gz` (514,301 works).

```
F=scripts/analysis/eval-data/catalog-frames-1310/nijl-kokusho-works.jsonl.gz; S=$JOB_SCRATCH; D=scripts/analysis/japanese-census-1326
python3 $D/frame.py strata $F $S/frame --plan L=700,P_win=1200,P_und=5000,P_out=1500,NP=500
python3 $D/fetch-details.py $S/frame/detail-wids.txt $S/nijl/detail          # NIJL workDetail, one at a time, starts >= 1.2 s apart
python3 $D/frame.py classify $F $S/frame $S/nijl/detail                       # pool.jsonl, frame-estimate.json
python3 $D/cards.py select $S/frame --alloc L=525,P_win=143,P_und=320,P_out=12
python3 $D/cards.py tag $S/frame                                              # Sonnet: script, ephemeral, translation-into, Hepburn
python3 $D/cards.py cards $S/frame                                            # blind.json + answer-key.json
node scripts/analysis/gap-validation-cli-adjudicate.mjs --in $S/frame/blind.json --lang japanese --model sonnet --out $S/verdicts-A.jsonl
node scripts/analysis/gap-validation-cli-adjudicate.mjs --in $S/frame/blind.json --lang japanese --model sonnet --out $S/verdicts-B.jsonl
node scripts/analysis/gap-validation-cli-adjudicate.mjs --in $S/frame/blind.json --lang japanese --model opus \
     --verify $S/verdicts-A.jsonl,$S/verdicts-B.jsonl --out $S/verdicts-opus.jsonl
python3 $D/estimate.py $S                                                     # estimate.json
python3 $D/export.py $S                                                       # the committed eval-data files
python3 $D/worldcat-ja-sample.py --stage sample|variants|queries --census $S  # WorldCat step A (#1304's shape)
```

| script | what it does |
|---|---|
| `frame.py` | strata from the list record; the frame rule on the detail record; the frame-size estimate |
| `fetch-details.py` | polite NIJL detail fetch (reuses `catalog-frames-1310/nijl-harvest.py`: User-Agent, stop after two refusals) |
| `cards.py` | the census draw, the Sonnet tags and the blind cards |
| `estimate.py` | final verdicts, weighted shares, Kish-Wilson and stratified-bootstrap intervals, splits |
| `export.py` | writes the committed frame, sample and verdict files |
| `worldcat-ja-sample.py` | the WorldCat probe's blind sample, name variants and planned queries |

## The frame rule, and one trap in `syear`

A work is in the frame if (a) a held printed copy (刊) is dated 1400–1700, or (b) the work's own catalogue date is a
printing date (`…刊`) in 1400–1700. NIJL stores a copy's date as a range, `syear`–`eyear`; a copy dated only
「江戸」 (Edo, undated) is `1603–1868`. Reading `syear` alone puts every undated Edo print in 1603. Rule (a) therefore
takes a copy's `syear` only when its range is a single year or one era (≤ 20 years). Before this fix, 76 of about
2,000 in-window copy dates in the first detail records were such ranges, and the stratum of printed works dated
outside 1350–1750 went from 0.3% in the frame to 4.3%.
