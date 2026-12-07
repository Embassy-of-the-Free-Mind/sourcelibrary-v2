#!/usr/bin/env node
/**
 * Translation network (#889), step 0: cache the whole USTC frame from Supabase `ustc_editions` (read-only).
 *
 * PRIOR ART: scripts/translation-layer/11-work-graph.mjs pullEditions() — the same keyset pull, but one language at a time
 * and 1400–1700 only; the network needs every language in one file, with the second–fourth languages and authors.
 *
 * Writes: <out>/ustc-all.jsonl.gz (one edition per line). Usage:
 *   node --env-file=.env.production.local scripts/analysis/translation-network-889/pull-ustc.mjs --out $JOB_SCRATCH
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { supa } from '../../translation-layer/lib.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const OUT = arg('out', process.env.JOB_SCRATCH || '.');
const COLS = 'id,sn,type,author_1,author_role_1,author_2,author_3,title,year,place,country,language_1,language_2,language_3,language_4,classification_1,work_cluster_id';
const sb = supa();
const gz = zlib.createGzip();
const ws = fs.createWriteStream(path.join(OUT, 'ustc-all.jsonl.gz.part'));
gz.pipe(ws);
let last = 0, n = 0;
for (;;) {
  let data, error;
  for (let t = 0; t < 5; t++) {
    ({ data, error } = await sb.from('ustc_editions').select(COLS).gt('id', last).order('id', { ascending: true }).limit(1000));
    if (!error) break;
    await new Promise((r) => setTimeout(r, 2000 * (t + 1)));
  }
  if (error) throw new Error(error.message);
  if (!data.length) break;
  for (const r of data) gz.write(JSON.stringify(r) + '\n');
  n += data.length; last = data[data.length - 1].id;
  if (n % 50000 < 1000) console.log(`editions ${n}`);
  if (data.length < 1000) break;
}
gz.end();
await new Promise((r) => ws.on('finish', r));
fs.renameSync(path.join(OUT, 'ustc-all.jsonl.gz.part'), path.join(OUT, 'ustc-all.jsonl.gz'));
console.log(`done ${n}`);
