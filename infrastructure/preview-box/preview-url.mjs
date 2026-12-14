#!/usr/bin/env node
// The address of a branch's box preview (#1988): https://preview.sourcelibrary.org/_preview/<slug>.
//
// PRIOR ART: builder.sh's slug() — the same function in bash, which the builder on the box uses to name the preview.
// tests/unit/preview-box-builder.test.ts checks the two agree. Used by `npm run preview` (prints the address after the
// push) and by .github/workflows/preview-label.yml (the comment on the PR).
//
//   node infrastructure/preview-box/preview-url.mjs preview/pr-123      -> https://preview.sourcelibrary.org/_preview/pr-123
//   node infrastructure/preview-box/preview-url.mjs --slug preview/x    -> x
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const PREVIEW_HOST = 'preview.sourcelibrary.org';

export function previewSlug(branch) {
  const raw = String(branch).replace(/^preview\//, '');
  let s = raw.replace(/[A-Z]/g, (c) => c.toLowerCase()).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!s) s = 'x';
  if (s.length > 40) {
    const h = createHash('sha1').update(raw, 'utf8').digest('hex').slice(0, 6);
    s = `${s.slice(0, 33).replace(/-+$/, '')}-${h}`;
  }
  return s;
}

export function previewUrl(branch, path = '') {
  return `https://${PREVIEW_HOST}/_preview/${previewSlug(branch)}${path}`;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const args = process.argv.slice(2);
  const flag = args[0]?.startsWith('--') ? args.shift() : '';
  const branch = args[0];
  if (!branch) { console.error('usage: preview-url.mjs [--slug|--announce] <branch>'); process.exit(2); }
  if (flag === '--slug') console.log(previewSlug(branch));
  else if (flag === '--announce') {
    // `npm run preview`: name the box preview only once the box serves (the repository variable BOX_PREVIEWS=1,
    // README "Bring-up"), so nobody is handed a dead link before then. Without gh, or before then: silent.
    const { spawnSync } = await import('node:child_process');
    const v = spawnSync('gh', ['variable', 'get', 'BOX_PREVIEWS'], { encoding: 'utf8', timeout: 15000 });
    if (v.status === 0 && v.stdout.trim() === '1') {
      console.log(`Box preview (staff, Cloudflare Access; builds in about 6 minutes): ${previewUrl(branch)}`);
    }
  } else console.log(previewUrl(branch));
}
