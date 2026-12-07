/**
 * A release needs no Cloudflare purge for box pages, and this pins why (#1559 item f, from #903).
 *
 * A release purges nothing on either side (#4753): Vercel's HTML is safe because Skew Protection
 * keeps old assets longer than the edge keeps HTML (deploy-and-caching.md; that half lives in a
 * Vercel setting, so no test here can hold it). The box half lives in this repo, so it is held here:
 *
 *   1. The Worker keeps a box page at the edge for at most EDGE_TTL_MAX_S (wrangler.toml; the code's
 *      default when unset), for both the per-data-centre copy and the shared copy (#1111).
 *   2. Each box keeps every release's `/_box/_next/static` files in one cumulative folder and prunes
 *      it only by age, after switching to the new release (infrastructure/web-box/deploy.sh); the
 *      copy re-stamps every folder the new build has, so the live release's folders never age out.
 *   3. (1) is far shorter than (2), so a box page cached from the previous release still finds its
 *      CSS and JS: no unstyled page after a release, and no purge needed.
 *
 * Raising EDGE_TTL_MAX_S toward the prune age, pruning sooner, or making the copy replace rather
 * than add, fails here. A purge a release does add must clear the box copies too: a by-URL purge
 * goes through purgeUrls() (tests/unit/purge-through-shared-helper.test.ts covers workflows), and
 * purge_everything empties them with the rest of the zone.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_EDGE_TTL_MAX_S, edgeTtl, sharedCf, sharedTtl } from '../../workers/web-origin/src/index';

const ROOT = path.resolve(__dirname, '../..');
const read = (f: string) => readFileSync(path.join(ROOT, f), 'utf8');

const DAY_S = 86_400;
/** A box page held at the edge must be gone long before its assets are: one day at most, against a week. */
const MAX_EDGE_SHARE_OF_PRUNE = 1 / 7;

/** The variable's value; the code's default only when the line is absent, never when it fails to parse. */
function wranglerEdgeTtl(toml: string): number {
  const line = toml.match(/^\s*EDGE_TTL_MAX_S\s*=.*$/m);
  if (!line) return DEFAULT_EDGE_TTL_MAX_S;
  const m = line[0].match(/=\s*"?(\d+)"?\s*(#.*)?$/);
  if (!m) throw new Error(`cannot read ${line[0].trim()} in wrangler.toml`);
  return Number(m[1]);
}

/** Days a box keeps a static folder: the `-mtime +N` of the prune of $ROOT/static. */
function pruneDays(deploySh: string): number | null {
  const m = deploySh.match(/^find "\$ROOT\/static\/_next\/static"[^\n]*-mtime \+(\d+)/m);
  return m ? Number(m[1]) : null;
}

describe('box pages after a release (#1559 f)', () => {
  const deploySh = read('infrastructure/web-box/deploy.sh');
  const ttl = wranglerEdgeTtl(read('workers/web-origin/wrangler.toml'));
  const days = pruneDays(deploySh);

  it('deploy.sh prunes the cumulative static folder by age, and the age is readable here', () => {
    expect(days, 'the prune line of $ROOT/static/_next/static moved or changed shape: re-read it and update this test').not.toBeNull();
    expect(days!).toBeGreaterThanOrEqual(1);
  });

  it('the Worker keeps a box page far less long than a box keeps its assets', () => {
    expect(ttl).toBeGreaterThan(0);
    // The code's default too, in case the variable is ever dropped from wrangler.toml.
    expect(DEFAULT_EDGE_TTL_MAX_S).toBeLessThanOrEqual(days! * DAY_S * MAX_EDGE_SHARE_OF_PRUNE);
    expect(
      ttl,
      `EDGE_TTL_MAX_S (${ttl} s) must stay at or under a seventh of the ${days}-day asset prune (${days! * DAY_S * MAX_EDGE_SHARE_OF_PRUNE} s), or a box page cached before a release can outlive its CSS`,
    ).toBeLessThanOrEqual(days! * DAY_S * MAX_EDGE_SHARE_OF_PRUNE);
  });

  it('both edge copies honour that cap, whatever the box\'s own CDN-Cache-Control says (a day)', () => {
    const env = { EDGE_TTL_MAX_S: String(ttl) } as Parameters<typeof edgeTtl>[1];
    const dayLong = new Response('<html></html>', { status: 200, headers: { 'cdn-cache-control': 'public, max-age=86400' } });
    expect(edgeTtl(dayLong, env)).toBe(ttl);
    expect(sharedCf(sharedTtl(env)).cacheTtlByStatus['200']).toBe(ttl);
    expect(sharedCf(sharedTtl({} as typeof env)).cacheTtlByStatus['200']).toBe(DEFAULT_EDGE_TTL_MAX_S);
  });

  it('a release adds its static files to the cumulative folder without replacing or deleting any', () => {
    const copy = deploySh.match(/^\s*as_web cp [^\n]*"\$rel\/\.next\/static\/\." "\$ROOT\/static\/_next\/static\/"[^\n]*$/m);
    expect(copy, 'the static copy line of deploy.sh moved or changed shape').not.toBeNull();
    expect(copy![0]).toMatch(/\bcp -a\b/);
    expect(copy![0]).toMatch(/--update=none/);
    expect(copy![0]).not.toMatch(/--delete|--remove-destination/);
    // Nothing else in deploy.sh removes from the static folder.
    const removals = deploySh.split('\n').filter((l) => /\$ROOT\/static/.test(l) && /\brm\b|-delete\b|rsync/.test(l) && !/^\s*#/.test(l));
    expect(removals.every((l) => /^find "\$ROOT\/static\/_next\/static"[^\n]*-mtime \+\d+/.test(l))).toBe(true);
  });

  it('the prune runs after the switch to the new release', () => {
    const lines = deploySh.split('\n');
    const sw = lines.findIndex((l) => /^switch_to "\$SHA"/.test(l));
    const prune = lines.findIndex((l) => /^find "\$ROOT\/static\/_next\/static"/.test(l));
    expect(sw).toBeGreaterThan(-1);
    expect(prune).toBeGreaterThan(sw);
  });

  // The prune ages top-level folders (chunks/, media/, <buildId>/), not files. A folder whose files
  // are the same in every release (media/: fonts) gets no new entry, so it would age out while the
  // live release still uses it, unless the copy stamps it. `cp -a` does: it gives an existing
  // destination folder the source folder's mtime, the new build's. Shown here, not assumed.
  it('the copy re-stamps a folder the new build also has, so the prune spares it', () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'box-static-'));
    try {
      const src = path.join(tmp, 'rel', '.next', 'static');
      const dst = path.join(tmp, 'static', '_next', 'static');
      for (const d of [path.join(src, 'media'), path.join(dst, 'media'), path.join(dst, 'oldbuild')]) mkdirSync(d, { recursive: true });
      writeFileSync(path.join(src, 'media', 'font.woff2'), 'x');
      writeFileSync(path.join(dst, 'media', 'font.woff2'), 'x');
      const old = new Date(Date.now() - (days! + 3) * DAY_S * 1000);
      for (const d of [path.join(dst, 'media', 'font.woff2'), path.join(dst, 'media'), path.join(dst, 'oldbuild')]) utimesSync(d, old, old);
      execFileSync('cp', ['-a', '--update=none', `${src}/.`, `${dst}/`]);
      execFileSync('find', [dst, '-mindepth', '1', '-maxdepth', '1', '-type', 'd', '-mtime', `+${days}`, '-exec', 'rm', '-rf', '{}', '+']);
      expect(existsSync(path.join(dst, 'media', 'font.woff2')), 'a folder the live release uses was pruned').toBe(true);
      expect(existsSync(path.join(dst, 'oldbuild')), 'a folder no release has added to for the prune age stays').toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
