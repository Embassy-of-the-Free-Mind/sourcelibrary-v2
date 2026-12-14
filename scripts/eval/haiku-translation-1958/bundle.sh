#!/bin/bash
# PRIOR ART: scripts/eval/engine-wave1-6011/bundle-outputs.mjs — the same idea (one file per arm, so an arm is one file
#   in the PR), but it packs the #6011 OCR bench layout (<bench>/<stratum>/out/<engine>/<slug>.txt); this run's arms are
#   claude-translate.mjs read folders (<page_id>.txt + .meta.json), and the judge files and usage logs go with them.
# v3#1958: copy the run's outputs into the results directory, to be committed (no page text is written anywhere else).
#   JOB_SCRATCH=... bash scripts/eval/haiku-translation-1958/bundle.sh
# Writes results/haiku-translation-1958/: arms/<arm>.jsonl.gz (every read: page_id, text, meta), the judge files
# (key.json, packet.json.gz, verdicts-*.jsonl, second-judge-ids.json, packet-skipped.json) and usage (writer calls.jsonl,
# Flash-Lite tokens, judge claude-calls, meter.jsonl).
set -eu
HERE=$(cd "$(dirname "$0")" && pwd); REPO=$(cd "$HERE/../../.." && pwd); cd "$REPO"
R=$JOB_SCRATCH/run; D=scripts/eval/route-judge-6740/results/haiku-translation-1958
mkdir -p "$D/arms" "$D/usage"
node -e "
const fs=require('fs'),p=require('path'),zlib=require('zlib');
for (const [arm,dir] of [['haiku','arms/haiku'],['sonnet','arms/sonnet'],['opus','arms/opus'],['flash-lite','arms/lite/tr']]) {
  const d=p.join('$R',dir); if(!fs.existsSync(d)) continue;
  const rows=fs.readdirSync(d).filter(f=>f.endsWith('.meta.json')).map(f=>{const meta=JSON.parse(fs.readFileSync(p.join(d,f)));const t=p.join(d,f.replace('.meta.json','.txt'));return {page_id:meta.page_id,text:fs.existsSync(t)?fs.readFileSync(t,'utf8'):'',meta};});
  fs.writeFileSync(p.join('$D','arms',arm+'.jsonl.gz'),zlib.gzipSync(rows.map(r=>JSON.stringify(r)).join('\n')+'\n'));
  console.log(arm,rows.length);
}"
for f in key.json second-judge-ids.json packet-skipped.json verdicts-opus.jsonl verdicts-sonnet.jsonl recipe.json; do [ -f "$R/judge/$f" ] && cp "$R/judge/$f" "$D/$f"; done
gzip -c "$R/judge/packet.json" > "$D/packet.json.gz"
for a in haiku sonnet opus; do [ -f "$R/arms/$a/calls.jsonl" ] && cp "$R/arms/$a/calls.jsonl" "$D/usage/writer-$a-calls.jsonl"; done
[ -f "$R/arms/lite/tr/tokens.jsonl" ] && cp "$R/arms/lite/tr/tokens.jsonl" "$D/usage/flash-lite-tokens.jsonl"
[ -f "$JOB_SCRATCH/claude-calls.jsonl" ] && gzip -c "$JOB_SCRATCH/claude-calls.jsonl" > "$D/usage/claude-calls.jsonl.gz"
[ -f "$R/meter.jsonl" ] && cp "$R/meter.jsonl" "$D/usage/meter.jsonl"
ls -la "$D" "$D/arms" "$D/usage"
