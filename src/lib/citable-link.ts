/**
 * A citation as the reader's own browser should print it: the link on the main
 * address or the partner's own, the access date today.
 *
 * PRIOR ART: src/lib/citation.ts — the one writer of the text, which takes the
 * host and the link as given because the API and cached renders have no window;
 * src/lib/reader-share-events.ts `readerShareLink` — the reader's share link,
 * which knows nothing of a partner's frame. Moved here from CiteButton.tsx so
 * the bibliographic and editions panels print the same link as the Cite menu.
 *
 * Client only. Call it when a menu or panel is open, not during the first render.
 */
import { buildCitation, type BuildCitationInput, type Citation } from '@/lib/citation';
import { isTenantSubdomain } from '@/hooks/useEmbedContext';

/**
 * The host a printed link is written on: a partner's own address in a partner's
 * room (tenant-lockdown.md, invariant 4), the main one everywhere else. The site
 * also answers on aliases, previews and localhost, and a footnote must not name those.
 */
export function citableOrigin(): string {
  const here = typeof window === 'undefined' ? null : window.location;
  return here && isTenantSubdomain(here.hostname) ? here.origin : 'https://sourcelibrary.org';
}

function getEmbedHostUrl(): URL | null {
  if (typeof window === 'undefined') return null;
  if (window.self === window.top) return null;
  if (!document.referrer) return null;

  try {
    const ref = new URL(document.referrer);
    const params = new URLSearchParams(window.location.search);
    const hostPathParam = params.get('host_path');
    const hostPath = hostPathParam || sessionStorage.getItem('sl_embed_host_path') || '';

    if (hostPathParam) {
      sessionStorage.setItem('sl_embed_host_path', hostPathParam);
    }

    // Cross-origin referrers often include only origin; restore the real host page pathname.
    if (hostPath && ref.pathname === '/') {
      ref.pathname = hostPath.startsWith('/') ? hostPath : `/${hostPath}`;
    }

    return ref;
  } catch {
    return null;
  }
}

/**
 * The address inside a partner's own page, when this is running in their frame;
 * undefined everywhere else, where src/lib/citation.ts makes the link from the
 * host: /book/{slug} for a book, /q/{code} for a page. Both are canonical on
 * every host (proxy.ts 308s /{tenant}/book/... back to /book/...), so a
 * citation never carries a tenant prefix (B13).
 */
function buildCitableUrl({ book, page }: BuildCitationInput): string | undefined {
  const embedHostUrl = getEmbedHostUrl();
  if (!embedHostUrl) return undefined;
  embedHostUrl.searchParams.set('book', book.slug || book.id);
  if (page) embedHostUrl.searchParams.set('page', page.id);
  else embedHostUrl.searchParams.delete('page');
  const version = book.editions?.find(e => e.status === 'published')?.version;
  if (version) embedHostUrl.searchParams.set('v', version);
  else embedHostUrl.searchParams.delete('v');
  return embedHostUrl.toString();
}

/** `buildCitation`, on this host and dated today. */
export function citationHere(input: Omit<BuildCitationInput, 'baseUrl' | 'link' | 'accessed'>): Citation {
  return buildCitation({ ...input, baseUrl: citableOrigin(), link: buildCitableUrl(input) });
}
