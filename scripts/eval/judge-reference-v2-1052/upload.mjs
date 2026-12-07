#!/usr/bin/env node
// PRIOR ART: scripts/eval/typed-refs-6012/lib.mjs — the private-bucket client (`r2`, `sha256File`, `sha256Remote`) is
//   reused; its `putVerified` is not, because `keyOf` pins every key under eval-refs/typed-refs-6012/.
/**
 * #1052: put the v2 reference texts (all 240 pages, CHURRO included) in the PRIVATE bucket and prove the upload by a
 * full read-back. CHURRO-DS is research use only, so its v2 texts live there and never in the repo.
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/judge-reference-v2-1052/upload.mjs
 *
 * Writes results/r2.json: { bucket, key, bytes, sha256, at }.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { BUCKET, r2, sha256File, sha256Remote } from '../typed-refs-6012/lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRATCH = process.env.JOB_SCRATCH || '/mnt/HC_Volume_105839809/jobs/clean-refs-1052';
const file = path.join(SCRATCH, 'run', 'v2-texts.json.gz');
const key = 'eval-refs/reference-v2-1052/v2-texts.json.gz';

const sha = await sha256File(file);
const bytes = fs.statSync(file).size;
await r2().send(new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: fs.readFileSync(file), ContentType: 'application/gzip',
  Metadata: { sha256: sha, issue: '1052', licence: 'mixed; CHURRO-DS research use only' } }));
const back = await sha256Remote(key);
if (back.sha256 !== sha || back.bytes !== bytes) throw new Error(`read-back mismatch: ${back.sha256}/${back.bytes} vs ${sha}/${bytes}`);
const rec = { bucket: BUCKET, key, bytes, sha256: sha, at: new Date().toISOString() };
fs.writeFileSync(path.join(HERE, 'results', 'r2.json'), JSON.stringify(rec, null, 2) + '\n');
console.log(rec);
