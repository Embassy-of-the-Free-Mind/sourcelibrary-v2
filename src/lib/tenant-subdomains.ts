/**
 * The partners whose reading room has its own host, `<slug>.sourcelibrary.org`.
 *
 * PRIOR ART: src/proxy.ts kept this map privately, so a page that wanted to name
 * a partner's host could only guess it from the slug: #2217's citation tags named
 * `https://<tenant>.sourcelibrary.org` for every tenant, including those with no
 * such host. src/lib/cloudflare-cache.ts keeps its own purge list (bph only, on
 * purpose: it lists what Cloudflare caches); not merged here.
 */
export const TENANT_SUBDOMAINS: Record<string, string> = {
  'bph.sourcelibrary.org': 'bph',
  // 'kloss.sourcelibrary.org' removed 2026-07-08 — CMC/Museum of Freemasonry
  // takedown request; tenant soft-disabled (status: 'deleted'), re-add both
  // together if the partnership is formalized.
  'bhutan.sourcelibrary.org': 'bhutan',
  // 'ritman.sourcelibrary.org': 'ritman',
};

/** `https://<slug>.sourcelibrary.org` when that partner has its own host; null otherwise. */
export function tenantOrigin(slug: string | null | undefined): string | null {
  if (!slug) return null;
  const host = Object.keys(TENANT_SUBDOMAINS).find(h => TENANT_SUBDOMAINS[h] === slug);
  return host ? `https://${host}` : null;
}
