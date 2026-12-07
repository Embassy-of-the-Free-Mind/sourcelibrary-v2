/**
 * Every script that purges URLs from Cloudflare goes through scripts/lib/cloudflare-purge.mjs
 * purgeUrls() (#904 item 8). Only that helper names the web-origin Worker's box copy of a
 * /book page (boxCacheTwin); a script with its own purge loop leaves the box copy, metered
 * gating or withheld text included, on the edge for up to a day.
 *
 * A by-URL purge is a POST to /purge_cache with a `files` list. `purge_everything` empties
 * the whole zone, the box copies with it, so those callers are not this rule's business.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const HELPER = 'scripts/lib/cloudflare-purge.mjs';

/**
 * Tracked script, workflow and box files that mention purge_cache at all (git grep exits 1 on no
 * match). Workflows and infrastructure since #1559 (f): a purge added to a release must clear the
 * box copies too, so it goes through purgeUrls() like any script.
 */
function scriptFiles(): string[] {
  let out = '';
  try {
    out = execFileSync('git', ['grep', '-l', 'purge_cache', '--', 'scripts', '.github/workflows', 'infrastructure', ':!scripts/eval/results'], { encoding: 'utf8' });
  } catch (e) {
    if ((e as { status?: number }).status !== 1) throw e;
  }
  return out.split('\n').filter((f) => /\.(mjs|cjs|js|ts|sh|ya?ml)$/.test(f));
}

/** A file that calls the purge_cache endpoint in code (not in a comment) with a files list. */
function ownsUrlPurge(text: string): boolean {
  const code = text
    .split('\n')
    .filter((l) => !/^\s*(\*|\/\/|#)/.test(l))
    .join('\n');
  if (!/purge_cache/.test(code)) return false;
  if (/purge_everything/.test(code) && !/\bfiles\b/.test(code)) return false;
  return /\bfiles\b/.test(code);
}

describe('URL purges go through purgeUrls() (#904 item 8)', () => {
  it('the detector tells a by-URL purge loop from a purge_everything and from a comment', () => {
    expect(ownsUrlPurge("await fetch(`${api}/purge_cache`, { body: JSON.stringify({ files: chunk }) });")).toBe(true);
    expect(ownsUrlPurge("await fetch(`${api}/purge_cache`, { body: JSON.stringify({ purge_everything: true }) });")).toBe(false);
    expect(ownsUrlPurge(' *   curl -X POST ".../purge_cache" -d \'{"files":["..."]}\'')).toBe(false);
    expect(ownsUrlPurge('        run: curl -X POST "$CF/purge_cache" -d \'{"files":["https://sourcelibrary.org/book/x"]}\'')).toBe(true);
  });

  // Fails on the code as merged (acd096ee8): flag-indexable-pages, shift-repairs-5803-driver,
  // revert-bad-artwork-upgrades, cleanup-orphan-gallery-images and audit-covers had their own loops.
  it('no script, workflow or box file but the shared helper posts its own purge_cache files list', () => {
    const offenders = scriptFiles().filter((f) => f !== HELPER && ownsUrlPurge(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
