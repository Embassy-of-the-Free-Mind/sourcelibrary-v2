#!/usr/bin/env node
/**
 * Point the master URLs in a repo data file at their display copies (#1464, the master fence).
 *
 * PRIOR ART: scripts/maintenance/repoint-image-display-to-cdn.mjs (rewrites a Mongo field's host, not repo files and not
 * masters); the article-literal codemod in PR #2131 (one-off, not kept). The rule lives in scripts/lib/master-to-display.mjs.
 *
 *   node scripts/maintenance/fence-urls-to-display.mjs <file...>            # dry run: counts and failures, writes nothing
 *   node scripts/maintenance/fence-urls-to-display.mjs <file...> --write    # rewrite in place
 *   --thumb                                                                 # prefer the -thumb.jpg copy (starfield/atlas cards)
 *
 * Every replacement is HEAD-checked (200, image/*). A master with no display copy is left as it was and listed,
 * so nothing is repointed at a missing file. Reads the public image host only; writes only the named files.
 */
import fs from 'node:fs';
import { MASTER_URL, resolveDisplayUrl, pool } from '../lib/master-to-display.mjs';

const args = process.argv.slice(2);
const files = args.filter((a) => !a.startsWith('--'));
const WRITE = args.includes('--write');
const THUMB = args.includes('--thumb');
if (!files.length) { console.error('usage: fence-urls-to-display.mjs <file...> [--write] [--thumb]'); process.exit(2); }

const cache = new Map();
for (const f of files) {
  const text = fs.readFileSync(f, 'utf8');
  const urls = [...new Set(text.match(MASTER_URL) || [])];
  const repl = new Map();
  const missing = [];
  await pool(urls, 16, async (u) => {
    const r = await resolveDisplayUrl(u, { thumb: THUMB }, cache);
    if (r) repl.set(u, r); else missing.push(u);
  });
  let out = text;
  // longest first, so a URL that is a prefix of another is never half-replaced
  for (const [u, r] of [...repl].sort((a, b) => b[0].length - a[0].length)) out = out.split(u).join(r);
  console.log(`${f}: ${urls.length} distinct master URLs, ${repl.size} have a display copy, ${missing.length} do not${WRITE ? ' (written)' : ' (dry run)'}`);
  for (const m of missing.slice(0, 20)) console.log(`  no display copy: ${m}`);
  if (WRITE && out !== text) fs.writeFileSync(f, out);
}
