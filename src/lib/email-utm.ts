/**
 * Campaign tags for links in outgoing email, and the reader side that records them.
 *
 * PRIOR ART: none — searched src/ and scripts/email/ for "utm"; nothing tagged or read campaign parameters.
 *
 * Why: mail apps strip the referrer, so a click from a newsletter lands in the
 * analytics as "direct" and cannot be told apart from someone typing the URL
 * (the Solve et Coagula letter, 2026-11-10, doubled traffic for an hour and all
 * of it read "direct"). Tagging our own links with utm_* parameters, and having
 * /api/track store them, makes each letter's clicks countable.
 *
 * Kept free of imports and non-erasable TypeScript so scripts/email/*.mjs can
 * import it directly under Node's type stripping.
 */

const OWN_HOST = /^https?:\/\/(?:www\.)?sourcelibrary\.org(?=[/?#"']|$)/i;

/** Turn a subject or name into a short campaign id: "New Podcast!" -> "new-podcast". */
export function campaignSlug(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

/**
 * Add utm_source=newsletter, utm_medium=email, utm_campaign=<campaign> to every
 * href pointing at sourcelibrary.org. Other hosts (YouTube, archives) are left
 * alone, as are links that already carry a utm_ parameter and Resend's
 * unsubscribe merge tag. `content` adds utm_content: which version of the letter, when a
 * campaign goes out in more than one.
 */
export function tagEmailLinks(html: string, campaign: string, content?: string): string {
  const slug = campaignSlug(campaign);
  const version = campaignSlug(content || '');
  if (!slug) return html;
  return html.replace(/href=(["'])(.*?)\1/gi, (whole: string, quote: string, url: string) => {
    if (!OWN_HOST.test(url) || /[?&]utm_/i.test(url)) return whole;
    const hashAt = url.indexOf('#');
    let base = hashAt === -1 ? url : url.slice(0, hashAt);
    if (/^https?:\/\/[^/?]+$/i.test(base)) base += '/';
    const hash = hashAt === -1 ? '' : url.slice(hashAt);
    const sep = base.includes('?') ? '&amp;' : '?';
    const tags = `utm_source=newsletter&amp;utm_medium=email&amp;utm_campaign=${slug}${version ? `&amp;utm_content=${version}` : ''}`;
    return `href=${quote}${base}${sep}${tags}${hash}${quote}`;
  });
}

export type UtmTags = { source?: string; medium?: string; campaign?: string; content?: string };

export type TagLinkResult = { ok: true; url: string } | { ok: false; error: string };

/**
 * Tag one link to the site for a social post (#1225): utm_source, utm_medium, utm_campaign
 * and an optional utm_content, each cleaned with campaignSlug() so readUtm() below keeps it.
 * Existing utm_ parameters are replaced. Refuses links that are not ours, and /q/ shortlinks:
 * the /q/ redirect does not carry the query string to the page it opens, so the tag would be
 * lost before the page tracker sees it (checked 2026-11-27, src/app/q/[code]/route.ts).
 */
export function tagLink(raw: string, tags: { source: string; medium: string; campaign: string; content?: string }): TagLinkResult {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, error: 'Paste a full address, starting with https://sourcelibrary.org/' };
  }
  if (!/^(?:[a-z0-9-]+\.)*sourcelibrary\.org$/i.test(url.hostname)) {
    return { ok: false, error: 'Only links to sourcelibrary.org can be tagged: other sites do not record our tags.' };
  }
  if (/^\/q\//i.test(url.pathname)) {
    return { ok: false, error: 'A /q/ short link loses its tag when it redirects. Open it, then copy the address of the page it lands on and tag that.' };
  }
  const values = { source: campaignSlug(tags.source), medium: campaignSlug(tags.medium), campaign: campaignSlug(tags.campaign), content: campaignSlug(tags.content || '') };
  if (!values.source || !values.medium || !values.campaign) {
    return { ok: false, error: 'Source, medium and campaign are all needed (letters, numbers and dashes).' };
  }
  for (const key of [...url.searchParams.keys()]) if (/^utm_/i.test(key)) url.searchParams.delete(key);
  url.searchParams.set('utm_source', values.source);
  url.searchParams.set('utm_medium', values.medium);
  url.searchParams.set('utm_campaign', values.campaign);
  if (values.content) url.searchParams.set('utm_content', values.content);
  return { ok: true, url: url.toString() };
}

const UTM_KEYS = ['source', 'medium', 'campaign', 'content'] as const;

/**
 * Read utm_* tags from a query string, keeping only short, plain values.
 * Returns null when there are none, so rows without a campaign stay unchanged.
 */
export function readUtm(search: string | null | undefined): UtmTags | null {
  if (!search) return null;
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(search);
  } catch {
    return null;
  }
  const out: UtmTags = {};
  for (const key of UTM_KEYS) {
    const value = params.get(`utm_${key}`);
    if (value && /^[\w.\-]{1,60}$/.test(value)) out[key] = value;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * The campaign a visit arrived on, so a press of Donate three pages later still says which
 * letter brought the reader. Before 2026-12-13 a press carried no campaign, and could be
 * joined to a letter only through the visit key, which is one browser on one day (#658).
 *
 * KEPT IN MEMORY ONLY, never in a cookie, sessionStorage or localStorage: /privacy says our
 * counting stores nothing in the reader's browser. It lives as long as the open page does
 * (in-site links keep it, a reload or a new tab drops it), and then the visit key is the join.
 */
let arrivedOn: { campaign?: string; content?: string } = {};

function campaignIn(search: string | null | undefined): { campaign?: string; content?: string } | null {
  const tags = readUtm(search);
  if (!tags?.campaign) return null;
  return { campaign: tags.campaign, ...(tags.content ? { content: tags.content } : {}) };
}

/** Called on every page view. A tagged address replaces what was kept; an untagged one leaves it. */
export function rememberVisitCampaign(search: string | null | undefined): void {
  arrivedOn = campaignIn(search) ?? arrivedOn;
}

/** The address first, then what this page load remembers. Empty when the visit came on no campaign. */
export function visitCampaign(search: string | null | undefined): { campaign?: string; content?: string } {
  return campaignIn(search) ?? arrivedOn;
}

/** visitCampaign() for the page we are on. */
export function currentVisitCampaign(): { campaign?: string; content?: string } {
  return typeof window === 'undefined' ? {} : visitCampaign(window.location.search);
}
