#!/usr/bin/env node
// PRIOR ART: scripts/eval/notes-step-7965/build-v4.mjs derives v4's requests from v3's by a header swap; this derives
// v5's the same way, for both v5 runs: the 37 #1417 reference pages (from build-ref.mjs's frozen req/ref-v3.jsonl) and
// the #6545 panel (from notes-step-7965's kept req/cli-notes-v3.jsonl), so v3 and v5 see byte-identical page inputs.
/**
 * #1433 notes-step/v5, build (PREREGISTRATION-notes-step-v5-1433.md).
 *   NOTES_W=… node scripts/eval/notes-v5-1433/build-v5.mjs ref     $W/req/ref-v3.jsonl       → $W/req/ref-v5.jsonl
 *   NOTES_W=… node scripts/eval/notes-v5-1433/build-v5.mjs panel   $W/req/cli-notes-v3.jsonl → $W/req/cli-notes-v5.jsonl
 * A row whose prompt does not start with NOTES_STEP_V3, or whose prompt_hash does not match, is refused.
 */
import fs from 'node:fs';
import path from 'node:path';
import { NOTES_STEP_V3, NOTES_STEP_V5, NOTES_STEP_V5_MD5, md5 } from '../notes-step-7965/lib.mjs';

const W = process.env.NOTES_W || `${process.env.JOB_SCRATCH}/w`;
const which = process.argv[2];
const [IN, OUT] = which === 'ref' ? ['ref-v3.jsonl', 'ref-v5.jsonl'] : which === 'panel' ? ['cli-notes-v3.jsonl', 'cli-notes-v5.jsonl'] : [];
if (!IN) { console.error('usage: build-v5.mjs ref|panel'); process.exit(2); }
const jl = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

const out = [];
let refused = 0;
for (const r of jl(path.join(W, 'req', IN))) {
  if (!r.prompt.startsWith(NOTES_STEP_V3) || md5(r.prompt) !== r.prompt_hash) {
    console.log(`REFUSED ${r.uid}: ${!r.prompt.startsWith(NOTES_STEP_V3) ? 'not a v3 prompt' : 'prompt_hash differs'}`);
    refused++;
    continue;
  }
  const prompt = NOTES_STEP_V5 + r.prompt.slice(NOTES_STEP_V3.length);
  out.push({ ...r, prompt, prompt_hash: md5(prompt), header_md5: NOTES_STEP_V5_MD5 });
}
fs.writeFileSync(path.join(W, 'req', OUT), out.map((r) => JSON.stringify(r)).join('\n') + '\n');
console.log(`notes-step/v5 ${which}: ${out.length} requests, ${refused} refused; v5 md5 ${NOTES_STEP_V5_MD5}`);
if (refused) process.exit(1);
