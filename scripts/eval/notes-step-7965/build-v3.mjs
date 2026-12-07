#!/usr/bin/env node
// PRIOR ART: scripts/eval/notes-step-7965/build-v2.mjs derives v2's requests from v1's; this derives v3's from v2's the
// same way (header swap only), so v2 and v3 see byte-identical page inputs.
/**
 * #7965 notes-step/v3, build (PREREGISTRATION-notes-step-v3-7965.md). In: $W/req/cli-notes-v2.jsonl. Out:
 * $W/req/cli-notes-v3.jsonl. Each v2 prompt has its NOTES_STEP_V2 header swapped for NOTES_STEP_V3; nothing else
 * changes. A row whose prompt does not start with NOTES_STEP_V2, or whose v2 prompt_hash does not match, is refused.
 *
 *   NOTES_W=/path/to/w node scripts/eval/notes-step-7965/build-v3.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { NOTES_STEP_V2, NOTES_STEP_V3, NOTES_STEP_V3_MD5, md5 } from './lib.mjs';

const W = process.env.NOTES_W || `${process.env.JOB_SCRATCH}/w`;
const jl = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

const out = [];
let refused = 0;
for (const r of jl(path.join(W, 'req', 'cli-notes-v2.jsonl'))) {
  if (!r.prompt.startsWith(NOTES_STEP_V2) || md5(r.prompt) !== r.prompt_hash) {
    console.log(`REFUSED ${r.uid}: ${!r.prompt.startsWith(NOTES_STEP_V2) ? 'not a v2 prompt' : 'prompt_hash differs'}`);
    refused++;
    continue;
  }
  const prompt = NOTES_STEP_V3 + r.prompt.slice(NOTES_STEP_V2.length);
  out.push({ uid: r.uid, lang: r.lang, group: r.group, prompt, prompt_hash: md5(prompt), translation_md5: r.translation_md5 });
}
fs.writeFileSync(path.join(W, 'req', 'cli-notes-v3.jsonl'), out.map((r) => JSON.stringify(r)).join('\n') + '\n');
console.log(`notes-step/v3: ${out.length} requests, ${refused} refused; v3 md5 ${NOTES_STEP_V3_MD5}`);
if (refused) process.exit(1);
