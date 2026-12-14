/**
 * Crawlers get a book's front page, not its single pages (v3 #1109).
 *
 * PRIOR ART: src/lib/bot-gate.ts names crawlers too, but it gates the content
 * APIs by a page percentage and is reached only from route handlers; HTML reader
 * pages never pass through it. BLOCKED_BOT_RE in src/proxy.ts refuses a crawler
 * everywhere, which is the wrong reach here: these crawlers keep the rest of the
 * site. SOCIAL_CARD_UAS in src/lib/image-gate.ts is the same list as
 * SOCIAL_CARD_SCRAPERS below, but that module imports auth and the key store,
 * which the proxy must not load. robots.txt (src/lib/robots-txt.ts) says the
 * same thing for crawlers that read it; Cloudflare holds the third copy
 * (.claude/docs/invariants/crawler-access-gate.md: the layers must agree).
 *
 * Measured on 25 November 2026 (Cloudflare, main host): crawlers asked for 516K
 * single-page addresses that reached Vercel in one day, against 23K crawler
 * requests for book front pages. A crawler needs to know what a book is and where
 * to send a person; the front page tells it both.
 *
 * The exception is a book's highlight pages (#1158, Derek 2026-11-26, confirmed on
 * #1681 decision 1): pages readers reach from search, that we quote, or that hold a
 * famous line, listed in src/generated/highlight-pages.json (src/lib/highlight-pages.ts).
 * Those are open to every search crawler, the AI search crawlers and Applebot included
 * (not to the training crawlers robots.txt reserves: RESERVED_CRAWLERS), and every
 * other single page is closed to them. Googlebot and bingbot are treated the same
 * since 2026-12-03 (Derek's word, #1681 decision 1): SEARCH_ENGINES_KEPT_ON_PAGES,
 * which kept them on every single page from #1116, is empty. That one constant
 * decides it for the proxy, robots.txt and the page's metadata (readerPageSeo below).
 *
 * Everything here is a string test on the URL and the User-Agent, a lookup in that
 * build-time list, and one address check for the three assistants. No database read
 * and no render: a crawler's request ends in the proxy with a redirect.
 */
import { NextResponse } from 'next/server';
import { verifiedAssistantFetcher } from '@/lib/assistant-fetchers';
import { isHighlightPage } from '@/lib/highlight-pages';

/** Locale prefixes with their own book routes (src/app/<locale>/book). Same set as PREFIXED_LOCALES. */
const LOCALE_PREFIX = '(?:/(?:es|la|nl|zh))?';

// /book/<book>/page/<id>, /book/<book>/page-number/<n> and /book/<book>/read, each
// with or without a locale prefix and with anything below them (/page/<id>/preview).
// The bare /book/<book>/page is redirected to the front page earlier in the proxy.
const SINGLE_PAGE_RE = new RegExp(
  `^(${LOCALE_PREFIX}/book/[^/]+)/(?:page/[^/]+|page-number/[^/]+|read)(?:/.*)?/?$`,
);
const FRONT_PAGE_RE = new RegExp(`^(${LOCALE_PREFIX}/book/[^/]+)/?$`);
// A highlight page's own address: the English reader page, nothing below it. Its
// /es /la /nl /zh twins stay closed to crawlers (but a search engine the list names)
// (the twin's own canonical is not the highlight page), and so do its /preview editor
// and its page-number alias.
const HIGHLIGHT_ADDRESS_RE = /^\/book\/[^/]+\/page\/([^/]+)\/?$/;

/** Is this address a highlight page, the one kind of single page crawlers may read (#1158)? */
export function isHighlightPageAddress(pathname: string): boolean {
  const m = pathname.match(HIGHLIGHT_ADDRESS_RE);
  return !!m && isHighlightPage(m[1]);
}

/**
 * The book's front page when this address is a single page of the book, else null.
 * `/book/<book>?page=N` counts as a single page: the proxy turns it into a page
 * redirect with a database read. Whether a highlight page is open to a given
 * crawler is closesSinglePagesTo's question.
 */
export function singlePageFrontPage(pathname: string, searchParams?: URLSearchParams): string | null {
  const page = pathname.match(SINGLE_PAGE_RE);
  if (page) return page[1];
  if (searchParams?.has('page')) {
    const front = pathname.match(FRONT_PAGE_RE);
    if (front) return front[1];
  }
  return null;
}

// Clients that fetch one address because a person asked for it, or that check a
// link someone else published. Open on every address.
// Citoid is Wikipedia's citation tool (#2247): an editor pastes one address and it
// reads that page's citation tags, once under its own name and once through
// Wikimedia's Zotero server. Both were already open here, because nothing in their
// user agents reads as a crawler; naming them keeps a later change to the generic
// test from closing them unnoticed.
const LINK_CHECKERS = ['iabot', 'internetarchivebot', 'archive.org_bot', 'wikidata', 'citoid/', 'zoterotranslationserver/'];
const SOCIAL_CARD_SCRAPERS = [
  'facebookexternalhit', 'twitterbot', 'linkedinbot', 'slackbot',
  'discordbot', 'whatsapp', 'telegrambot', 'pinterest', 'redditbot',
];
const OWN_CLIENTS = ['sourcelibrary-mcp'];

// An assistant reading for a person: open only from its operator's published
// addresses (src/lib/assistant-fetchers.ts). From anywhere else the name is not
// that assistant, and the address is treated as a crawler's.
const PROVABLE_ASSISTANTS = ['claude-user', 'chatgpt-user', 'perplexity-user'];

// Search engines that keep EVERY single page, not only the highlight pages. EMPTY
// since 2026-12-03 (Derek's word, #1681 decision 1): Googlebot and bingbot get a
// book's front page and its highlight pages, like every other search crawler.
// THE ONE PLACE that decides it: the proxy (closesSinglePagesTo), robots.txt (a named
// engine gets a group of its own without the single-page Disallow; with none named,
// both read under '*': src/lib/robots-txt.ts) and the page's metadata (readerPageSeo:
// every reader page but a highlight page is `noindex`) all read this list.
//
// What it costs, measured before the change. Over the 30 days to 2026-11-26, 6,489
// visits arrived on single pages from google.com and 473 from Bing, Yandex, DuckDuckGo
// and Ecosia, against 601 Google arrivals on front pages (analytics_pageviews, readers
// only). The highlight list holds a part of those arrivals: held out, a list built
// from older landings held 40 of 285 later search landings on single pages of open
// books (14%, list from days 31-90, scored on the last 30 days) and 13 of 41 (32%,
// days 8-90, scored on the last 7), read on 2026-12-03 (#1708 review). Expect search
// arrivals on single pages to fall over the following weeks, not at once: robots.txt
// closing a page hides the 301 and the noindex from the engine, so pages already in
// its index fade as it gives up on them. Keeping the list fresh is what limits the
// loss (#1739).
//
// To reopen every single page to them: name them here again, ['googlebot', 'bingbot'].
// The proxy, robots.txt and the metadata follow (tests/unit/single-page-crawlers.test.ts
// and tests/unit/reader-page-seo.test.ts cover both states). The engines then have to
// crawl the pages again, which took weeks the last time (#1116).
//
// Bing also crawls as msnbot (retired) and adidxbot (its ads crawler, which checks ad
// landing pages, not the search index): neither was kept. Both were already closed
// through the generic `…bot/` rule.
export const SEARCH_ENGINES_KEPT_ON_PAGES: readonly string[] = [];

// Crawlers by name: Google's and Bing's (closed unless SEARCH_ENGINES_KEPT_ON_PAGES
// names them), the AI search crawlers, Apple's and the other search
// engines', and the training crawlers robots.txt reserves. Lower case, matched as
// substrings ('applebot' covers Applebot-Extended, 'googlebot' covers Googlebot-Image
// and Googlebot-News).
export const SINGLE_PAGE_CRAWLERS = [
  'googlebot', 'bingbot', 'msnbot', 'adidxbot',
  'perplexitybot', 'applebot', 'claude-searchbot', 'oai-searchbot',
  'gptbot', 'claudebot', 'claude-web', 'anthropic-ai',
  'googleother', 'google-cloudvertexbot',
  'duckduckbot', 'yandexbot', 'baiduspider', 'amzn-searchbot', 'amazonbot',
  'qwantbot', 'seznambot', 'exasearchbot', 'exabot', 'youbot', 'mojeekbot', 'yeti',
  'cohere-ai', 'meta-externalagent', 'ccbot', 'bytespider', 'diffbot', 'petalbot',
  'timpibot', 'imagesiftbot', 'omgilibot', 'facebookbot',
  'semrushbot', 'ahrefsbot', 'mj12bot', 'dotbot', 'dataforseobot', 'blexbot',
];

// The training crawlers robots.txt sends `Disallow: /` (all but the docs). A highlight
// page is open to search crawlers, not to these: they keep the front-page answer on
// every single page, as robots.txt tells them. Same names as those groups
// (tests/unit/single-page-crawlers.test.ts holds the two equal).
export const RESERVED_CRAWLERS = [
  'gptbot', 'claude-web', 'claudebot', 'anthropic-ai', 'meta-externalagent', 'ccbot',
  'bytespider', 'diffbot', 'omgilibot', 'facebookbot', 'amazonbot', 'cohere-ai',
];

// Any other client that calls itself a crawler: "crawler", "spider" (Sogou's and
// Baidu's crawlers among them), or a name ending in "bot" followed by a version
// ("FooBot/2.1"). Not a bare "bot": Cubot phones send "CUBOT" in an ordinary
// browser string. Not "sogou" either: Sogou's browser sends it too.
const GENERIC_CRAWLER_RE = /crawler|spider|[a-z0-9_-]bot\//i;

/**
 * Does this User-Agent, from this address, get the front page instead of a single
 * page? `highlight`: the page asked for is a highlight page (isHighlightPageAddress),
 * which only the reserved training crawlers are refused. `kept`: the search engines
 * that keep every single page (SEARCH_ENGINES_KEPT_ON_PAGES; a parameter only so the
 * tests can try the empty list). Credentials (API key, signed-in session) are checked
 * by the caller, which may need a database read and so asks only when one is present.
 */
export function closesSinglePagesTo(
  userAgent: string | null | undefined,
  ip: string | null | undefined,
  { highlight = false, kept = SEARCH_ENGINES_KEPT_ON_PAGES }: { highlight?: boolean; kept?: readonly string[] } = {},
): boolean {
  const ua = (userAgent || '').toLowerCase();
  if (!ua) return false;
  if (highlight) return RESERVED_CRAWLERS.some((n) => ua.includes(n));
  if (OWN_CLIENTS.some((n) => ua.includes(n))) return false;
  if (LINK_CHECKERS.some((n) => ua.includes(n))) return false;
  if (SOCIAL_CARD_SCRAPERS.some((n) => ua.includes(n))) return false;
  if (PROVABLE_ASSISTANTS.some((n) => ua.includes(n))) {
    return verifiedAssistantFetcher(userAgent, ip) === null;
  }
  if (kept.some((n) => ua.includes(n))) return false;
  if (SINGLE_PAGE_CRAWLERS.some((n) => ua.includes(n))) return true;
  return GENERIC_CRAWLER_RE.test(ua);
}

/**
 * The answer: a permanent redirect to the book's front page, which a search index
 * reads as "this address now lives there", so it keeps the book and drops the
 * page. Never stored by Cloudflare or a browser, because a reader asking for the
 * same address gets the page.
 */
export function singlePageCrawlerResponse(location: string): NextResponse {
  return new NextResponse(
    `Single pages of this book are not open to crawlers. The book's page is ${location}\n`,
    {
      status: 301,
      headers: {
        Location: location,
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'private, no-store',
        'CDN-Cache-Control': 'no-store',
        'Cloudflare-CDN-Cache-Control': 'no-store',
      },
    },
  );
}

/**
 * May a search engine index this reader page (/book/<book>/page/<id> and its /es /la
 * /nl /zh twins)? Read by the page's metadata and its JSON-LD, so they agree with the
 * proxy and robots.txt.
 *   - a partner's reading room (any tenant context): yes, as before #1109 (#620);
 *   - an English highlight page on the main host: yes;
 *   - any other page: no, while SEARCH_ENGINES_KEPT_ON_PAGES is empty (as shipped);
 *     yes if it names an engine (they crawl it, so it is as it was since #8536).
 */
export function readerPageIndexable(
  { lang, tenant, pageId, kept = SEARCH_ENGINES_KEPT_ON_PAGES }:
  { lang: string; tenant: boolean; pageId: string | null | undefined; kept?: readonly string[] },
): boolean {
  if (tenant) return true;
  if (lang === 'en' && isHighlightPage(pageId)) return true;
  return kept.length > 0;
}

/**
 * robots and canonical (plus hreflang on a localized twin) for a reader page.
 * `bookPath`/`ownId`: the book's slug (or id) and the page's stored id, for English.
 * `urlId`/`urlPageId`: the ids as written in the URL, which a localized twin's
 * canonical has always used.
 *
 * English: a highlight page on the main host names itself; every other page names its
 * book's front page (#3755), indexable or not as readerPageIndexable says.
 * A localized twin: while the list is not empty, or in a reading room, it is its own
 * canonical with its English and localized alternates (#4082), as before #1158. Once
 * the list is empty it is noindex and names its book's front page in that language.
 */
export function readerPageSeo(o: {
  lang: string;
  tenant: boolean;
  bookPath: string;
  ownId: string | null | undefined;
  urlId: string;
  urlPageId: string;
  kept?: readonly string[];
}): { index: boolean; canonical: string; languages?: Record<string, string> } {
  const kept = o.kept ?? SEARCH_ENGINES_KEPT_ON_PAGES;
  const index = readerPageIndexable({ lang: o.lang, tenant: o.tenant, pageId: o.ownId, kept });
  if (o.lang === 'en') {
    const self = !o.tenant && !!o.ownId && isHighlightPage(o.ownId);
    return { index, canonical: self ? `/book/${o.bookPath}/page/${o.ownId}` : `/book/${o.bookPath}` };
  }
  if (!index) return { index, canonical: `/${o.lang}/book/${o.urlId}` };
  const path = `/book/${o.urlId}/page/${o.urlPageId}`;
  return { index, canonical: `/${o.lang}${path}`, languages: { en: path, [o.lang]: `/${o.lang}${path}`, 'x-default': path } };
}
