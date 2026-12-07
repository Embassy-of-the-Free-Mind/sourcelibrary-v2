#!/usr/bin/env node
// Checks a paper's claim ledger: every claim's wording must be in the draft,
// and every claim's quote must be a verbatim line of its committed record.
//
// Usage: node paper/verify-ledger.mjs paper/judge-test-ledger.json [--ref origin/main]
//
// Records are read with `git show <ref>:<path>` so a stale checkout cannot pass
// (default ref: origin/main). The draft is read from disk, because it is the
// file being edited. Exit 1 if any claim fails.
//
// What it does NOT check: that the number in `in_paper` is the number in
// `quote`. The ledger pairs them by hand, so a reviewer still reads each pair.
// The script only stops either side drifting after the pairing was made.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const refAt = args.indexOf('--ref');
const ref = refAt >= 0 ? args[refAt + 1] : 'origin/main';
// The value after --ref is not the ledger path, wherever the flag sits.
const ledgerPath = args.find((a, i) => !a.startsWith('--') && (refAt < 0 || i !== refAt + 1));
if (!ledgerPath || !ref) {
  console.error('usage: node paper/verify-ledger.mjs <ledger.json> [--ref origin/main]');
  process.exit(2);
}

const ledger = JSON.parse(readFileSync(resolve(ledgerPath), 'utf8'));
const draft = readFileSync(resolve(repo, ledger.paper), 'utf8');

const records = new Map();
function record(name) {
  if (!records.has(name)) {
    const path = `${ledger.records_dir}/${name}`;
    let text = null; // null = the record is not at this ref; every claim on it fails
    try {
      text = execFileSync('git', ['-C', repo, 'show', `${ref}:${path}`], { encoding: 'utf8', maxBuffer: 64e6, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      console.log(`MISSING ${path} at ${ref}`);
    }
    records.set(name, text);
  }
  return records.get(name);
}

let failed = 0;
for (const c of ledger.claims) {
  const inDraft = draft.includes(c.in_paper);
  const inRecord = record(c.record)?.includes(c.quote) ?? false;
  if (!inDraft || !inRecord) {
    failed++;
    console.log(`FAIL ${c.id}: ${inDraft ? '' : 'wording not in draft; '}${inRecord ? '' : `quote not in ${c.record}`}`);
  }
}
console.log(`${ledger.claims.length - failed}/${ledger.claims.length} claims verified against ${ref} (${records.size} records)`);
process.exit(failed ? 1 : 0);
