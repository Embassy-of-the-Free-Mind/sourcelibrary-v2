#!/usr/bin/env node
// Write the preview box's runtime environment (#1988) to stdout: /etc/sl-preview/env (root, 0600; systemd reads it
// for each sl-preview@<slug> process).
//
// PRIOR ART: infrastructure/web-box/make-env.mjs — the reader boxes' allowlist and its reader-policy checks. This runs
// that script (so the allowlist and the policy checks are the same ones, with no copy to drift) and changes only what
// a preview does differently:
//   - the database login is `previewbox` (users.js: `find` on the reader collections, NO write at all), never
//     `webbox` and never production's; anything else is refused;
//   - GUARD_MONGO_WRITES is empty, so the guard refuses every Mongo write (a preview counts no page views either);
//   - no question-search key (AI_GATEWAY_API_KEY) and no provenance key (PROVENANCE_SECRET_KEY, which marks the
//     text readers copy): a preview is unreviewed code and holds no key worth taking; its text goes unmarked;
//   - assets from the preview itself (no /_box prefix), its own public origin, its own guard and log paths.
//
// Run where the production env file lives (main), with PREVIEW_MONGODB_URI built there from the previewbox
// password, and pipe straight to the box (no value is printed):
//
//   PREVIEW_MONGODB_URI=… GUARD_MONGO_HOSTS=… <reader-policy values> node --env-file=.env.production.local \
//     infrastructure/preview-box/make-env.mjs | ssh root@<box> 'install -m 0600 /dev/stdin /etc/sl-preview/env'
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ORIGIN = 'https://preview.sourcelibrary.org';

const uri = process.env.PREVIEW_MONGODB_URI || '';
const user = (uri.match(/^mongodb:\/\/([^:@/]+)[:@]/) || [])[1];
if (!user || decodeURIComponent(user) !== 'previewbox') {
  console.error('preview make-env: PREVIEW_MONGODB_URI is not a mongodb:// URI for the previewbox login (read-only) — refusing');
  process.exit(1);
}

// The web-box script requires PROVENANCE_SECRET_KEY; it is given a placeholder and the line is dropped below.
const env = { ...process.env, BOX_MONGODB_URI: uri, BOX_ALLOW_OTHER_USER: '1', PROVENANCE_SECRET_KEY: 'not-on-a-preview' };
delete env.AI_GATEWAY_API_KEY;
delete env.BOX_GUARD_MONGO_WRITES;
const r = spawnSync(process.execPath, [join(HERE, '..', 'web-box', 'make-env.mjs')], { env, encoding: 'utf8' });
if (r.stderr) process.stderr.write(r.stderr.replace(/^make-env:/gm, 'web-box make-env:'));
if (r.status !== 0) { console.error('preview make-env: the web-box make-env refused; nothing written'); process.exit(1); }

const out = new Map();
for (const line of r.stdout.split('\n')) {
  if (!line) continue;
  const i = line.indexOf('=');
  out.set(line.slice(0, i), line.slice(i + 1));
}
const set = {
  HOME: '/srv/sl-preview/run',
  NEXT_PUBLIC_URL: ORIGIN,
  SL_PUBLIC_ORIGIN: ORIGIN,
  NODE_OPTIONS: '--require /etc/sl-preview/guard.cjs --max-old-space-size=2048',
  GUARD_MONGO_WRITES: '',
  GUARD_STATS: '/srv/sl-preview/run/stats/mongo',
  SL_PREVIEW: '1',
};
// GUARD_LOG and GUARD_APP_DIR are per preview (sl-preview@.service). SL_ASSET_PREFIX: a preview serves its own assets.
for (const k of ['SL_ASSET_PREFIX', 'GUARD_LOG', 'GUARD_APP_DIR', 'AI_GATEWAY_API_KEY', 'PROVENANCE_SECRET_KEY']) out.delete(k);
for (const [k, v] of Object.entries(set)) out.set(k, v);

const login = (out.get('MONGODB_URI').match(/^mongodb:\/\/([^:@/]+)[:@]/) || [])[1];
if (login !== 'previewbox') { console.error('preview make-env: the written MONGODB_URI is not the previewbox login — refusing'); process.exit(1); }
for (const [k, v] of out) process.stdout.write(`${k}=${v}\n`);
console.error(`preview make-env: ${out.size} variables; login previewbox (read-only); no paid or provenance key`);
