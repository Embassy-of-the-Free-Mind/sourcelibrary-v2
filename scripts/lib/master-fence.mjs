/**
 * The master-fence key for SCRIPTS: a mirror of `withMasterFence()` in src/lib/master-fence.ts (#1464).
 *
 * PRIOR ART: src/lib/master-fence.ts — the same function for app code; a .mjs script run with plain
 * `node` cannot import a .ts module, so this file mirrors it. Keep the two in step: same header, same
 * host, same rule that a redirect is not followed while the key is attached (#1664 finding 11).
 *
 * Once the image host's master prefixes are fenced, the Worker in front of R2 answers a master only
 * to a caller from one of our boxes or one sending `x-sl-master-key: $MASTER_FENCE_KEY`. A script run
 * from the laptop is neither. The key goes ONLY to https://images.sourcelibrary.org, so a fetcher
 * that also reads archive.org or IIIF servers can call this on every URL. Without MASTER_FENCE_KEY
 * it returns `init` unchanged (the fence defaults off; on a box the address alone is enough).
 */
export const MASTER_KEY_HEADER = 'x-sl-master-key';
export const FENCED_IMAGE_HOST = 'images.sourcelibrary.org';

export function masterFenceHeaders(url, env = process.env) {
  const key = env.MASTER_FENCE_KEY;
  if (!key) return {};
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.host === FENCED_IMAGE_HOST ? { [MASTER_KEY_HEADER]: key } : {};
  } catch {
    return {};
  }
}

export function withMasterFence(url, init = {}, env = process.env) {
  const extra = masterFenceHeaders(url, env);
  if (Object.keys(extra).length === 0) return init;
  const headers = new Headers(init.headers);
  for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  const redirect = (init.redirect ?? 'follow') === 'error' ? 'error' : 'manual';
  return { ...init, headers, redirect };
}
