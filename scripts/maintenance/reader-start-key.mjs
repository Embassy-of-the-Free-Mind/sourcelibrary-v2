#!/usr/bin/env node
// PRIOR ART: none — looked in scripts/maintenance (only api-key-usage-monitor, edition-key
// scripts) and workers/web-origin; no existing helper derives a Worker secret from an app secret.
//
// Sets the web-origin Worker's READER_START_KEY secret from READER_PASS_SECRET, without the
// value ever reaching the terminal. The derivation must match readerStartKey() in
// src/lib/reader-pass.ts: base64url HMAC-SHA256(passKey, 'sl-reader-start').
//
// Why a derived key: the Worker signs the "reading started" cookie with it, and a key that
// can sign that cookie must not be able to sign a pass (the edge accepts any value signed
// with the pass key). Changing READER_PASS_SECRET means re-running this.
//
// Usage (Derek's go only, from main — see workers/web-origin/wrangler.toml):
//   secret-lover run --project sourcelibrary --secret READER_PASS_SECRET -- \
//     node scripts/maintenance/reader-start-key.mjs            # sets the secret
//   ... node scripts/maintenance/reader-start-key.mjs --hash   # prints only a sha256 prefix
import { createHmac, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const passKey = process.env.READER_PASS_SECRET;
if (!passKey || passKey.length < 32) {
  console.error('READER_PASS_SECRET is missing or shorter than 32 characters; nothing set.');
  process.exit(1);
}
const startKey = createHmac('sha256', passKey).update('sl-reader-start').digest('base64url');
const fingerprint = createHash('sha256').update(startKey).digest('hex').slice(0, 12);

if (process.argv.includes('--hash')) {
  console.log(`READER_START_KEY sha256 prefix: ${fingerprint}`);
  process.exit(0);
}

const workerDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../workers/web-origin');
const run = spawnSync('npx', ['wrangler', 'secret', 'put', 'READER_START_KEY'], {
  cwd: workerDir,
  input: startKey,
  stdio: ['pipe', 'inherit', 'inherit'],
});
if (run.status !== 0) {
  console.error(`wrangler secret put failed (exit ${run.status}).`);
  process.exit(run.status ?? 1);
}
console.log(`READER_START_KEY set (sha256 prefix ${fingerprint}).`);
