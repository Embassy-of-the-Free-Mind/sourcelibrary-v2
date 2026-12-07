#!/usr/bin/env node
// PRIOR ART: scripts/eval/notes-step-7965/build.mjs builds v1's requests from the #7499 bench; this derives v2's from
// v1's kept request file instead, so both arms see byte-identical transcription, translation and previous notes.
/**
 * #7965 notes-step/v2, build (PREREGISTRATION-notes-step-v2-7965.md). In: $W/req/cli-notes.jsonl (v1, agy, the #6545
 * 132) and $W/inputs.json (v1's translation md5 per page). Out: $W/req/cli-notes-v2.jsonl. Each v1 prompt has its
 * header swapped for NOTES_STEP_V2 and its English shown with numbered sentences; nothing else changes. A page whose
 * English does not match the md5 v1 recorded is refused.
 *
 *   NOTES_W=/path/to/w node scripts/eval/notes-step-7965/build-v2.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { NOTES_STEP_V1, NOTES_STEP_V2, NOTES_STEP_V2_MD5, numberedText, md5 } from './lib.mjs';

const W = process.env.NOTES_W || `${process.env.JOB_SCRATCH}/w`;
const jl = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const inputs = JSON.parse(fs.readFileSync(path.join(W, 'inputs.json'), 'utf8')).pages;
const H1 = '**English translation of this page (anchor your notes to these words):**\n';
const H2 = '**English translation of this page, sentences numbered (anchor your notes to these words):**\n';
const END = '\n\n**Notes on the previous page:**';

const out = [];
let refused = 0;
for (const r of jl(path.join(W, 'req', 'cli-notes.jsonl'))) {
  const p = r.prompt;
  const a = p.indexOf(H1), b = p.indexOf(END, a);
  const want = inputs[`flash38|${r.uid}`]?.translation_md5;
  const translation = a >= 0 && b > a ? p.slice(a + H1.length, b) : null;
  if (!p.startsWith(NOTES_STEP_V1) || translation == null || md5(translation) !== want) {
    console.log(`REFUSED ${r.uid}: ${!p.startsWith(NOTES_STEP_V1) ? 'not a v1 prompt' : translation == null ? 'no English section' : 'English md5 differs from inputs.json'}`);
    refused++;
    continue;
  }
  const prompt = NOTES_STEP_V2 + p.slice(NOTES_STEP_V1.length, a) + H2 + numberedText(translation) + p.slice(b);
  out.push({ uid: r.uid, lang: r.lang, group: r.group, prompt, prompt_hash: md5(prompt), translation_md5: want });
}
fs.writeFileSync(path.join(W, 'req', 'cli-notes-v2.jsonl'), out.map((r) => JSON.stringify(r)).join('\n') + '\n');
console.log(`notes-step/v2: ${out.length} requests, ${refused} refused; v2 md5 ${NOTES_STEP_V2_MD5}`);
if (refused) process.exit(1);
