/**
 * Which addresses a Librarian answer may turn into a picture or a clickable
 * link (v3#636).
 *
 * PRIOR ART: src/lib/embassy/citation-fixes.ts — `isOwnImageHost` and the
 * tool-URL harvest in librarian.ts decide which embeds are "fabricated" once
 * the answer has finished; they run after the text has streamed and never
 * looked at links. This module is the rule the renderer applies to every
 * image and link as it appears, and the same rule applied to the saved text.
 * Also looked at: src/lib/csp-img-hosts.ts (site-wide image policy, step 2 of
 * #636, not this) and src/lib/markdown-prep.ts (link shaping, no policy).
 *
 * The rule:
 *   - an image renders only when its address is on our image host
 *     (`images.sourcelibrary.org`, which serves stored files and nothing
 *     else), or is exactly an address a tool returned this turn (`allowed`);
 *   - a link is clickable only when it points to a PAGE of the site (a
 *     relative path, or our own host), or is exactly an address a tool
 *     returned this turn.
 * Exact means the whole address: an allowed address with anything added to
 * it is a different address and is refused.
 *
 * Why the image rule names one host and not the whole site: some routes on
 * the main host answer with a file they fetch from another server, so "it is
 * on our domain" does not mean "the request stays with us". Measured before
 * narrowing (embassy_messages, 60 days to 2026-11-20): 2,792 of 2,836 image
 * embeds are on the image host; 3 are on the main host, all book-page links
 * that never were pictures.
 * Why the link rule excludes `/api/` and `/_next/`: an endpoint can act on a
 * plain visit (sign out) or pass the visitor on; a reader never needs a
 * model-written link to one.
 *
 * Client-safe: no server imports.
 */

/** The host that serves stored image files only (the R2 bucket's own domain). */
const OWN_IMAGE_HOST = 'images.sourcelibrary.org';

/** An image address on our image host. The only host whose pictures need no tool to have returned them. */
export function isOwnImageUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  return u.hostname.toLowerCase() === OWN_IMAGE_HOST;
}

/**
 * True when an address inside the site is a page, not an endpoint. The path
 * is read the way a browser will send it (dot segments resolved, `\` as `/`)
 * and percent-decoded once, so `/x/../api/…` and `/%61pi/…` are seen for
 * what they are. Anything that cannot be read is not a page.
 */
function isSitePage(href: string): boolean {
  let path: string;
  try {
    path = decodeURIComponent(new URL(href, 'https://sourcelibrary.org').pathname);
  } catch {
    return false;
  }
  return !/^\/+(?:api|_next)(?:\/|$)/i.test(path.replace(/\\/g, '/'));
}

/** sourcelibrary.org and its subdomains (images., tenant reading rooms). */
export function isOwnSiteUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  const host = u.hostname.toLowerCase();
  return host === 'sourcelibrary.org' || host.endsWith('.sourcelibrary.org');
}

/** A link that stays on whatever site is serving the page: `/book/x`, `#top`. */
function isSameSitePath(href: string): boolean {
  return (href.startsWith('/') && !href.startsWith('//') && !href.startsWith('/\\')) || href.startsWith('#');
}

function asSet(allowed: ReadonlySet<string> | readonly string[] | undefined | null): ReadonlySet<string> {
  if (!allowed) return new Set();
  return allowed instanceof Set ? allowed : new Set(allowed as readonly string[]);
}

export function isAllowedImageSrc(src: string | undefined | null, allowed?: ReadonlySet<string> | readonly string[] | null): boolean {
  if (!src) return false;
  if (isOwnImageUrl(src)) return true;
  return asSet(allowed).has(src);
}

export function isAllowedLinkHref(href: string | undefined | null, allowed?: ReadonlySet<string> | readonly string[] | null): boolean {
  if (!href) return false;
  if ((isSameSitePath(href) || isOwnSiteUrl(href)) && isSitePage(href)) return true;
  return asSet(allowed).has(href);
}

/** The host to show in place of a refused link, or null if there is none to show. */
export function linkHost(href: string | undefined | null): string | null {
  if (!href) return null;
  try {
    const host = new URL(href).hostname.toLowerCase();
    return host.replace(/^www\./, '') || null;
  } catch {
    return null;
  }
}

// Fields whose value is prose: page text, summaries, the `context` blocks a
// tool writes for the model. An address inside prose was not returned by the
// tool as an address; it is something the text says.
const PROSE_KEYS = new Set([
  'context', 'text', 'originalText', 'summary', 'snippet', 'description', 'passage', 'note', 'quote',
]);
const WHOLE_URL = /^https?:\/\/[^\s<>"'`]+$/;

/**
 * The addresses a tool result returned AS addresses: every string field whose
 * whole value is one http(s) URL (search_images `url`, search_artworks
 * `thumbnail`, search_wikipedia `url`), outside the prose fields above, plus
 * the `images` a tool declared. A gallery thumb carries a `?v=` cache-buster
 * (v3#250); the same address without its query is the same object, so it is
 * added too. Dropping a query cannot add anything to an address.
 */
export function harvestToolUrls(result: unknown, images?: ReadonlyArray<{ url?: string | null }>): string[] {
  const out = new Set<string>();
  const add = (u: string) => {
    if (!WHOLE_URL.test(u)) return;
    out.add(u);
    const q = u.indexOf('?');
    if (q > 0) out.add(u.slice(0, q));
  };
  const walk = (v: unknown, depth: number) => {
    if (depth > 8 || v == null) return;
    if (typeof v === 'string') { add(v); return; }
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
    if (typeof v === 'object') {
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        if (PROSE_KEYS.has(k) && typeof x === 'string') continue;
        walk(x, depth + 1);
      }
    }
  };
  walk(result, 0);
  for (const img of images ?? []) if (img?.url) add(img.url);
  return [...out];
}

/**
 * The saved form of an answer: the same rule as the renderer, applied to the
 * markdown text, so a stored thread never holds an off-site picture or a
 * clickable off-site link that no tool returned. Covers inline
 * `![alt](url)` / `[words](url)`, reference-style `[words][id]` with its
 * `[id]: url` definition, `<url>` autolinks and bare addresses.
 *
 * A refused picture is dropped (its caption line stays, as with
 * applyImageRemovals). A refused link keeps its words and shows its host as
 * text: `words (host)`. A bare refused address becomes its host.
 *
 * The renderer (MessageBody) applies the same rule element by element, so
 * this pass is the stored copy's guard, not the only one.
 */
export function stripOffsiteMarkdown(text: string, allowedIn?: ReadonlySet<string> | readonly string[] | null): string {
  if (!text) return text;
  const allowed = asSet(allowedIn);
  const okImg = (u: string) => isAllowedImageSrc(u, allowed);
  const okLink = (u: string) => isAllowedLinkHref(u, allowed);
  const hostText = (u: string) => linkHost(u) ?? 'link removed';
  const looksLikeUrl = (w: string) => /^\s*(?:https?:\/\/|www\.)/i.test(w);
  const unlinked = (words: string, url: string) =>
    !words.trim() || looksLikeUrl(words) ? hostText(url) : `${words} (${hostText(url)})`;

  // Reference definitions: `[id]: url "title"`, from the whole text, since a
  // use and its definition may sit in different parts.
  const defs = new Map<string, string>();
  for (const m of text.matchAll(/^[ \t]{0,3}\[([^\]\n]+)\]:[ \t]*<?([^\s>]+)>?.*$/gm)) {
    defs.set(m[1].trim().toLowerCase(), m[2]);
  }

  // Protect fenced and inline code: an address in code is shown as code and
  // is neither fetched nor clickable.
  const parts = text.split(/(```[\s\S]*?```|`[^`\n]*`)/);
  for (let i = 0; i < parts.length; i += 2) {
    let s = parts[i];

    // Reference-style images and links: `![alt][id]`, `[words][id]`, `[words][]`.
    s = s.replace(/(!?)\[([^\]\n]*)\]\[([^\]\n]*)\]/g, (m, bang: string, words: string, id: string) => {
      const url = defs.get((id || words).trim().toLowerCase());
      if (!url) return m;
      if (bang) return okImg(url) ? m : '';
      return okLink(url) ? m : unlinked(words, url);
    });
    // Drop refused definitions so nothing can be resolved against them.
    s = s.replace(/^[ \t]{0,3}\[([^\]\n]+)\]:[ \t]*<?([^\s>]+)>?.*(?:\r?\n|$)/gm, (m, _id: string, url: string) =>
      okLink(url) || okImg(url) ? m : '');

    // Inline images, own line first so the prose does not gain a gap.
    const img = /!\[([^\]\n]*)\]\(\s*<?([^\s)>]+)>?(?:\s+"[^"]*")?\s*\)/;
    s = s.replace(new RegExp(`^[ \\t]*${img.source}[ \\t]*\\r?\\n`, 'gm'), (m, _alt: string, url: string) => (okImg(url) ? m : ''));
    s = s.replace(new RegExp(img.source, 'g'), (m, _alt: string, url: string) => (okImg(url) ? m : ''));

    // Inline links. `words` may hold an image (`[![a](x)](y)`), already
    // resolved above.
    s = s.replace(/(?<!!)\[((?:[^\][\n]|\[[^\]\n]*\])*)\]\(\s*<?([^\s)>]+)>?(?:\s+"[^"]*")?\s*\)/g, (m, words: string, url: string) =>
      okLink(url) ? m : unlinked(words, url));

    // Autolinks `<https://…>` and bare addresses.
    s = s.replace(/<(https?:\/\/[^\s>]+)>/g, (m, url: string) => (okLink(url) ? m : hostText(url)));
    s = s.replace(/(?<![\w(<\["'=/])(?:https?:\/\/|www\.)[^\s<>()\]]+/g, (m) => {
      const trail = m.match(/[.,;:!?'"*_]+$/)?.[0] ?? '';
      const url = trail ? m.slice(0, -trail.length) : m;
      const full = url.startsWith('www.') ? `https://${url}` : url;
      return okLink(full) || okLink(url) ? m : `${hostText(full)}${trail}`;
    });

    parts[i] = s;
  }
  return parts.join('');
}
