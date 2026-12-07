#!/usr/bin/env node
/**
 * PRIOR ART: scripts/audit/provenance-writers.mjs — same static shape (a file that writes a display key
 * must call the marking path); this one asks the same of master keys and the freeze guard.
 * scripts/audit/r2-key-book-scope.mjs reads stored URLs, not code.
 *
 * master-freeze-writers — a script that writes a page MASTER must load the freeze guard (v2#4406).
 *
 * WHY. scripts/lib/master-freeze.mjs keeps a master's old bytes in frozen/ before any overwrite, and
 * refuses the write otherwise. It works by patching S3Client.prototype.send when it is imported, so a
 * process that never imports it writes masters unguarded. It is imported by scripts/lib/r2-key.mjs and
 * src/lib/storage.ts; this check makes sure every master writer reaches one of them.
 *
 * WHAT IT FLAGS. A file that writes to storage AND names a page-master key (`archived/${…}`,
 * `pages/${…}/…-full.jpg`, `pagePaths(…).full`, `paths.full` / `keys.full`) AND imports none of: master-freeze.mjs, r2-key.mjs,
 * src/lib/storage, scripts/workers/lib/display-image.mjs (which imports r2-key.mjs).
 *
 * FILE-LEVEL, like provenance-writers: it catches a writer that forgot, nothing finer.
 *
 * WAIVER. `master-freeze-ok: <reason>` anywhere in the file, for a master-shaped string that is not a
 * write to our R2 (a read, a URL rewrite, another provider's bucket).
 *
 * Usage: node scripts/audit/master-freeze-writers.mjs   (exit 1 on findings; run by
 * tests/unit/master-freeze-writers.test.ts in CI)
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const WRITES = /PutObjectCommand|CopyObjectCommand|CreateMultipartUploadCommand|storagePut\(|uploadToR2\(|r2Put\(/;
// Page masters only: artwork/, gallery/ and covers/ `-full` files are not page masters and are not guarded.
const MASTER_KEY = /[`'"]\/?archived\/(?:\$\{|['"`]\s*\+)|[`'"]\/?pages\/\$\{[^}]+\}\/[^`'"]*-full\.|\bpagePaths\([^)]*\)\.full\b|\b(?:paths|keys)\.full\b/;
const GUARD = /from\s+['"][^'"]*(?:master-freeze\.mjs|r2-key\.mjs|src\/lib\/storage(?:\.ts)?|\/storage|workers\/lib\/display-image\.mjs|\/display-image\.mjs)['"]|import\s+['"][^'"]*master-freeze\.mjs['"]|require\(['"][^'"]*(?:master-freeze|r2-key)\.mjs['"]\)/;
const WAIVER = /master-freeze-ok:\s*\S/;
const EXCLUDE = /^scripts\/(?:_archived|eval|audit|analysis)\/|\.test\.|^scripts\/lib\/master-freeze\.mjs$/;

/** Files that write a master-shaped key without loading the freeze guard. */
export function findUnguardedMasterWriters(cwd = process.cwd()) {
  const files = execFileSync('git', ['ls-files', 'scripts', 'src'], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\n').filter((f) => /\.(?:mjs|js|ts|tsx|cjs)$/.test(f) && !EXCLUDE.test(f));
  const out = [];
  for (const f of files) {
    let src;
    try { src = readFileSync(`${cwd}/${f}`, 'utf8'); } catch { continue; }
    if (!WRITES.test(src) || !MASTER_KEY.test(src)) continue;
    if (GUARD.test(src) || WAIVER.test(src)) continue;
    out.push(f);
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const bad = findUnguardedMasterWriters();
  for (const f of bad) console.log(`UNGUARDED MASTER WRITER  ${f}`);
  console.log(`${bad.length} file(s) write a master-shaped key without loading scripts/lib/master-freeze.mjs.`);
  process.exit(bad.length ? 1 : 0);
}
