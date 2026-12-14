#!/bin/bash
# v3#1958 POST-HOC (Derek's inbox notes 2026-12-08 16:41Z, 17:04Z, 17:18Z). Runs on the box that holds the main run's
# directory (Haiku's saved prompts are there). Resumable: every step skips what it has.
# PRIOR ART: scripts/eval/haiku-translation-1958/run.sh — the main run's stage order; this is the post-hoc tail it lacks.
#   RUN=/data/scratch/sl/jobs/haiku-1958-cloudlayer/run bash scripts/eval/haiku-translation-1958/posthoc.sh [ENV_FILE] [DEST]
# Order (Derek): Haiku thinking-off arm, the wobble re-reads, their judging (Opus as run), then the judge thinking check
# (Opus thinking really off on 40 judged items, after its first call proves 0 thinking tokens; a plain repeat on 10).
# DEST (default the repo's results dir) receives the outputs, small and gzipped.
set -u
E=${1:-/root/sourcelibrary/.env.production.local}
HERE=$(cd "$(dirname "$0")" && pwd); REPO=$(cd "$HERE/../../.." && pwd); cd "$REPO"
R=${RUN:?set RUN to the main run directory}; PH=$R/posthoc
DEST=${2:-scripts/eval/route-judge-6740/results/haiku-translation-1958/posthoc}
NOTHINK='{"alwaysThinkingEnabled":false}'
# WOBBLE_ONLY=1 runs only C (translator wobble) and its judging. Thinking could not be turned off on this CLI
# (2.1.316/2.1.319, 2026-12-08): with --settings alwaysThinkingEnabled:false, --effort low, MAX_THINKING_TOKENS=0, all
# three together, and with CLAUDE_EFFORT unset, Haiku still thought on 15 of 16 calls (one adaptive 0), so A and B are
# not run; the first-call check below stopped them twice on cloudlayer.
WO=${WOBBLE_ONLY:-0}
meter() { node -e "import('./scripts/lib/model-limits.mjs').then(m=>{const u=m.claudeUsage();console.log(JSON.stringify({at:new Date().toISOString(),stage:'$1',weekly:u?.weekly??null}))})" >> "$PH/meter.jsonl"; }

node scripts/eval/haiku-translation-1958/posthoc.mjs pick --run="$R" || exit 1
meter start
if [ "$WO" != 1 ]; then
node --env-file="$E" scripts/eval/haiku-translation-1958/posthoc.mjs write --run="$R" --arm=nothink --par=3; rc=$?
[ $rc -eq 0 ] || { echo "nothink writer stopped (rc=$rc)"; exit $rc; }
fi
node --env-file="$E" scripts/eval/haiku-translation-1958/posthoc.mjs write --run="$R" --arm=wobble --par=3 || { echo "wobble writer stopped"; exit 3; }
meter writers-end
node scripts/eval/haiku-translation-1958/posthoc.mjs packet --run="$R" $([ "$WO" = 1 ] && echo --arms=wobble) || exit 1
# The two Haiku arms, by the Opus judge exactly as the main run ran it.
MAX_THINKING_TOKENS=0 node scripts/eval/haiku-translation-1958/judge.mjs --out="$PH" --model=opus --par=3 || { echo "post-hoc judge stopped"; exit 3; }
meter judge-arms-end
if [ "$WO" != 1 ]; then
# Judge thinking check: one call first, and its thinking tokens must be 0 before the other 39.
node -e "const f=require('fs');const a=JSON.parse(f.readFileSync('$PH/check40.json'));f.writeFileSync('$PH/check1.json',JSON.stringify(a.slice(0,1)))"
MAX_THINKING_TOKENS=0 node scripts/eval/haiku-translation-1958/judge.mjs --out="$R/judge" --model=opus --tag=opus-nothink --settings="$NOTHINK" --ids="$PH/check1.json" --par=1 || exit 3
node -e "const r=require('fs').readFileSync('$R/judge/verdicts-opus-nothink.jsonl','utf8').trim().split('\n').map(JSON.parse)[0];console.log('first thinking-off judge call: thinking_tokens',r.thinking_tokens,'output',r.usage?.output);const est=Math.round((r.reply_chars||0)/3.2);console.log('reply about',est,'tokens');process.exit(r.thinking_tokens===0||(r.thinking_tokens==null&&r.usage?.output<1.6*est+200)?0:4)" || { echo "STOP: the judge's thinking is not off (thinking_tokens not 0)"; exit 4; }
MAX_THINKING_TOKENS=0 node scripts/eval/haiku-translation-1958/judge.mjs --out="$R/judge" --model=opus --tag=opus-nothink --settings="$NOTHINK" --ids="$PH/check40.json" --par=3 || exit 3
MAX_THINKING_TOKENS=0 node scripts/eval/haiku-translation-1958/judge.mjs --out="$R/judge" --model=opus --tag=opus-repeat --ids="$PH/check10.json" --par=3 || exit 3
fi
meter all-end

mkdir -p "$DEST"
for a in nothink wobble; do
  [ -f "$PH/$a/calls.jsonl" ] && { [ "$a" = wobble ] || [ "$WO" != 1 ]; } || continue
  node -e "const f=require('fs'),p=require('path'),d='$PH/$a';const rows=f.readdirSync(d).filter(x=>x.endsWith('.meta.json')).map(x=>{const id=x.replace('.meta.json','');return {page_id:id,text:f.readFileSync(p.join(d,id+'.txt'),'utf8'),meta:JSON.parse(f.readFileSync(p.join(d,x)))}});f.writeFileSync('$DEST/haiku-$a.jsonl',rows.map(r=>JSON.stringify(r)).join('\n')+'\n')"
  gzip -f "$DEST/haiku-$a.jsonl"; cp "$PH/$a/calls.jsonl" "$DEST/calls-$a.jsonl"
done
cp "$PH"/key.json "$PH"/verdicts-opus.jsonl "$PH"/wobble-ids.json "$PH"/check40.json "$PH"/check10.json "$PH"/meter.jsonl "$DEST/"
gzip -c "$PH/packet.json" > "$DEST/packet.json.gz"
[ "$WO" = 1 ] || cp "$R/judge/verdicts-opus-nothink.jsonl" "$R/judge/verdicts-opus-repeat.jsonl" "$DEST/"
echo "POSTHOC DONE"
