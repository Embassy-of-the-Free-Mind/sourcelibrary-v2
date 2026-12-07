/**
 * Robots policy, served as a custom route (not the Next metadata convention)
 * because we emit Content-Signal directives and the CC0 Content Signals
 * Policy preamble, which MetadataRoute.Robots cannot express.
 *
 * Built here and served by two routes: src/app/robots.txt/route.ts on the main
 * host, and src/app/robots-partner.txt/route.ts on the partner hosts (bph,
 * bhutan), which next.config.ts rewrites /robots.txt to. The partner file is the
 * main one without the single-page closure of #1109: partner hosts are out of
 * that change (#620), and the proxy leaves their single pages open.
 *
 * PRIOR ART: this is src/app/robots.txt/route.ts moved, not a new policy; a route
 * file may export only route fields, so the builder both routes share lives here.
 *
 * Two intents, deliberately separated:
 *
 *  1. SEARCH-INDEX crawlers (Googlebot, Bingbot, Applebot, Claude-SearchBot,
 *     OAI-SearchBot, PerplexityBot)
 *     are ALLOWED on content. They are how readers discover and are sent to us;
 *     surfacing our pages in search/answers serves the mission. Single pages of a
 *     book are the exception (#1109, #1158): crawlers get the book's front page and
 *     its highlight pages (HIGHLIGHT_ALLOW), and no other single page
 *     (SINGLE_PAGE_DISALLOW). Googlebot and bingbot read that under '*' like the
 *     rest since 2026-12-03; a search engine SEARCH_ENGINES_KEPT_ON_PAGES names
 *     would get a group of its own without that Disallow (none is named).
 *
 *  2. TRAINING / BULK crawlers (ClaudeBot, GPTBot, Google-Extended, CCBot,
 *     Applebot-Extended, Meta-ExternalAgent, anthropic-ai, …) are RESERVED.
 *     Our translations are CC BY-NC-SA 4.0, non-commercial only, and the terms apply
 *     to site and API use, so commercial AI training / text-and-data-mining
 *     requires a SEPARATE license. See https://sourcelibrary.org/licensing and
 *     the machine-readable reservation at /.well-known/tdmrep.json (TDMRep) plus
 *     the TDM-Reservation HTTP header. A standing rate card is published at
 *     /licensing ($250/book floor, $200K/yr full corpus); bulk/training access
 *     is available through the API or MCP server under a license — not by scraping.
 *
 * The Content-Signal lines (contentsignals.org) express the same policy in the
 * emerging IETF aipref vocabulary: search=yes, ai-input=yes, ai-train=no.
 * ai-input=yes is deliberate — assistants reading/quoting on a user's behalf
 * (RAG, grounding) are welcome; that's the mission. Training is the reserved use.
 *
 * This is the honor-system + express-reservation layer; the server-side bot gate
 * (src/lib/bot-gate.ts) is the enforcement layer.
 */

import { PARTNER_TERMS_URL } from '@/lib/partner-terms-version';
import { TRIPWIRE_PATH } from '@/lib/tripwire';
import { pageStatusRobotsDisallow } from '@/lib/page-status';
import { huntDoorRobotsBlock } from '@/lib/hunt-doors';
import { PREFIXED_LOCALES } from '@/lib/locale-path';
import { highlightPageIds } from '@/lib/highlight-pages';
import { SEARCH_ENGINES_KEPT_ON_PAGES } from '@/lib/single-page-crawlers';

const BASE_URL = 'https://sourcelibrary.org';
const SEARCH_TEXT_PATH = '/search/text';
// One book's passages for an assistant (#8161). Allowed for the fetcher groups only.
const BOOK_SEARCH_TEXT_PATH = '/book/*/search/text';

// Our content signals: discovery and assistant reading are welcome; training
// is reserved (license available — see /licensing).
const CONTENT_SIGNAL = 'search=yes, ai-input=yes, ai-train=no';

// Canonical Content Signals Policy preamble (CC0, contentsignals.org).
// Keep verbatim — the wording is the shared legal instrument.
const POLICY_PREAMBLE = `# As a condition of accessing this website, you agree to abide by the following content signals:
#
# (a) If a content-signal = yes, you may collect content for the corresponding use.
# (b) If a content-signal = no, you may not collect content for the corresponding use.
# (c) If the website operator does not include a content signal for a corresponding use, the website operator neither grants nor restricts permission via content signal with respect to the corresponding use.
#
# The content signals and their meanings are:
#
# search: building a search index and providing search results (e.g., returning hyperlinks and short excerpts from your website's contents). Search does not include providing AI-generated search summaries.
# ai-input: inputting content into one or more AI models (e.g., retrieval augmented generation, grounding, or other real-time taking of content for generative AI search answers).
# ai-train: training or fine-tuning AI models.
#
# ANY RESTRICTIONS EXPRESSED VIA CONTENT SIGNALS ARE EXPRESS RESERVATIONS OF RIGHTS UNDER ARTICLE 4 OF THE EUROPEAN UNION DIRECTIVE 2019/790 ON COPYRIGHT AND RELATED RIGHTS IN THE DIGITAL SINGLE MARKET.
#
# AI training is licensable: a standing rate card and standard terms are at ${BASE_URL}/licensing (see also ${BASE_URL}/llms.txt).`;

// Our own notice, outside the verbatim preamble above (#8098).
const PARTNER_TERMS_NOTE = `# Books from the Embassy of the Free Mind's collection carry further terms: ${PARTNER_TERMS_URL}`;

// Endpoints a reserved AI crawler MAY still reach: the structured API, the
// partnership/licensing docs, and the articles. Everything else (full text) is reserved.
const AI_ALLOW_LIST = [
  '/articles',
  '/articles/',
  '/api/search',
  '/api/books/',
  '/api/verify',
  '/api/mcp',
  '/llms.txt',
  '/terms',
  '/licensing',
  '/developers',
];
// Reserved crawlers that aren't given API access still get the public docs + articles.
const DOCS_ONLY = ['/articles', '/articles/', '/llms.txt', '/terms', '/licensing', '/developers'];

const DEFAULT_DISALLOW = [
  '/talks/', // password-gated internal decks; the route also sends X-Robots-Tag: noindex
  '/shared/', // unlisted pages served from the private ops repo; also X-Robots-Tag: noindex
  '/book/*/pipeline',
  '/book/*/capture',
  '/book/*/qa',
  '/book/*/split',
  // Redirect-only URL. Every hit 308s to /book/{slug}/page/{pageId};
  // letting Google crawl this burns budget on tens of thousands of
  // redirects (showed up as "Blocked 403" / "Page with redirect" in GSC).
  '/book/*/page-number/',
  // The whole-book reading view (/book/{slug}/read, ?part=N). It is noindex, so
  // a search crawler gains nothing from it, and each fetch is an uncached
  // function call that reads the book's text from Mongo: search crawlers made
  // ~23.5K such fetches across 6.7K books in the week to 2026-11-08. Anchored
  // with `$`/`?` so no other path that happens to contain "/read" is caught.
  '/book/*/read$',
  '/book/*/read?',
  // Auto-generated thin concept stubs. Google classifies these as
  // soft-404 (see 2026-05-31 GSC Coverage report) and crawling them burns
  // budget that should go to the ~15K /book/ landing pages.
  '/encyclopedia/',
  '/api/',
  '/admin/',
  '/analytics',
  '/experiments/',
  '/jobs',
  '/processing',
  '/qa',
  '/data?admin=true',
  '/upload',
  // NOT '/auth/': those pages carry `noindex` (src/app/auth/layout.tsx), and
  // Google only sees a noindex on a page it may fetch. Disallowed, the sign-in
  // URLs stayed indexed from links and drew ~200 search landings/30d (#6398).
  '/beta/',
  '/unauthorized',
  '/reading-history',
  '/highlights',
  '/favorites',
  // Results pages for assistants (#8161): endless, thin and noindex. Each fetch is
  // a function call, so no crawler should walk them.
  SEARCH_TEXT_PATH,
  BOOK_SEARCH_TEXT_PATH,
  // Internal and draft pages from src/lib/page-status.ts (admins only).
  // Archived pages stay crawlable so search engines follow their redirect.
  ...pageStatusRobotsDisallow(),
  // Tripwire (#5995): disallowed for EVERY group, so a fetch of it means the
  // client ignored robots.txt. Groups ending in `Disallow: /` cover it already.
  TRIPWIRE_PATH,
];

// ── ASSISTANTS FETCHING FOR A PERSON ──
// Someone asked their assistant a question and it is reading on their behalf.
// /llms.txt sends these fetchers to the search and quote routes, so the default
// `Disallow: /api/` would close the door it just opened (#8161). Same names as
// USER_FETCH_AGENTS in src/lib/bot-gate.ts and the Cloudflare skip rule; see
// .claude/docs/invariants/crawler-access-gate.md, the layers must agree.
const USER_FETCHERS = ['Claude-User', 'ChatGPT-User', 'Perplexity-User'];
// One passage at a time. /api/books/*/text stays out on purpose: it returns a
// whole book, and that is the bulk path /licensing prices. robots.txt only
// declares this; the page budget in src/lib/api-budget.ts is what holds it.
const USER_FETCH_API = ['/api/search', '/api/books/*/quote', '/api/books/*/search', SEARCH_TEXT_PATH, BOOK_SEARCH_TEXT_PATH];

// ── AI SEARCH CRAWLERS ──
// They fill the search index an assistant answers from, so they read content like
// Googlebot does. A named group replaces '*', so it has to repeat the defaults: until
// #79 these two groups carried none of them and spent their crawl on URLs with nothing
// to index. Cloudflare, 2026-11-11: Claude-SearchBot made 20,087 of its 104,505
// requests to /book/*/page-number/ (redirect only); OAI-SearchBot, which renders
// pages, made 28,805 of 97,194 to /api/ (likes, session, presence).
// /encyclopedia/ stays open to them: it is where assistants find us for a general
// question today (v2#8161 baseline, 2026-11-05).
// One group with three User-agent lines (RFC 9309 2.1), not three copies: since #1158
// the group carries a line per highlight page, and three copies would triple the file.
// PerplexityBot joined on 2026-11-12 (Derek, #79). Perplexity's own page says it
// builds their search index and "is not used to crawl content for AI foundation
// models" (docs.perplexity.ai/guides/bots), so `Disallow: /` kept us out of its
// answers and reserved nothing. Cloudflare also enforces our robots.txt for AI bots
// at the edge, so the old group 403'd it even on /articles, which that group allowed.
const AI_SEARCH_CRAWLERS = ['Claude-SearchBot', 'OAI-SearchBot', 'PerplexityBot'];

// ── SINGLE PAGES OF A BOOK: closed to crawlers (#1109), but for highlights (#1158) ──
// A crawler gets the book's front page (/book/<book>), which says what the book is
// and holds its contents; it does not get each page as its own address. On
// 2026-11-25 crawlers asked for 516K single pages that reached Vercel, against 23K
// front pages. The proxy answers a crawler that asks anyway with a 301 to the front
// page (src/lib/single-page-crawlers.ts), and Cloudflare stops it first.
// Not in DEFAULT_DISALLOW: the fetcher groups repeat that list, and an assistant
// reading for a person keeps single pages. A search engine keeps them only if
// SEARCH_ENGINES_KEPT_ON_PAGES names it (src/lib/single-page-crawlers.ts, the one
// place that decides; empty since 2026-12-03, so Googlebot and bingbot read '*').
// `/read` is already in DEFAULT_DISALLOW for every group.
const SINGLE_PAGE_DISALLOW = ['', ...PREFIXED_LOCALES.map((l) => `/${l}`)].flatMap((prefix) => [
  `${prefix}/book/*/page/`,
  `${prefix}/book/*/page-number/`,
  // /book/<book>?page=N redirects to a single page.
  `${prefix}/book/*?page=`,
]);
// The highlight pages (#1158): one Allow per page, anchored with `$` so only the
// page's own address opens, not its /preview. The longer Allow beats the shorter
// `Disallow: /book/*/page/` under RFC 9309's longest-match rule, which Google and Bing
// follow. Same list the proxy, the sitemap and the page's canonical read
// (src/lib/highlight-pages.ts). Each line is ~46 bytes and appears in two groups;
// Google reads the first 500 KiB of the file (a test holds the total under that).
// These lines are most of the file, so the groups that carry them come last, and
// inside a group the Disallow lines come before them: a parser that reads only the
// head of the file still sees every short group, the Sitemap, and each long group's
// Disallow lines (a test holds the first 8 KB to that).
const HIGHLIGHT_ALLOW = highlightPageIds().map((id) => `/book/*/page/${id}$`);

/**
 * Who reads the file. 'main': sourcelibrary.org, with single pages closed to
 * crawlers (#1109). 'partner': a partner host (bph, bhutan), which keeps the file
 * it served before #1109, since that change leaves partner hosts alone (#620).
 */
export type RobotsAudience = 'main' | 'partner';

type Group = { userAgent: string | string[]; allow?: string[]; disallow?: string[] };

// The robots.txt token for a kept search engine (RFC 9309 matches it case-blind; this
// is the spelling each engine documents).
const ROBOTS_TOKEN: Record<string, string> = { googlebot: 'Googlebot', bingbot: 'bingbot' };

// ── SEARCH-INDEX crawlers: explicitly welcome on content ──
// (Googlebot/bingbot read under '*', and get groups of their own only if
// SEARCH_ENGINES_KEPT_ON_PAGES names them; these AI search crawlers are named so the
// intent is unambiguous and they're never swept up with the training crawlers below.)
// ── TRAINING / BULK crawlers: RESERVED — see /licensing ──
// GPTBot/Claude-Web keep structured-API access (use the API/MCP, not
// scraping); the rest get the public docs + blog only. None get the full text.
//
// Groups in the order they are written: short groups first (the reserved training
// crawlers, then the assistants fetching for a person and the kept search engines),
// then the two long ones that carry a line per highlight page. robotsTxtBody puts
// Sitemap and License between the reserved groups and the rest. Order changes no
// answer: each crawler obeys only its own group, and inside it the longest match
// (RFC 9309 2.2.2).
function groupsFor(
  audience: RobotsAudience,
  kept: readonly string[] = SEARCH_ENGINES_KEPT_ON_PAGES,
): { reserved: Group[]; short: Group[]; long: Group[] } {
  const main = audience === 'main';
  const singlePages = main ? SINGLE_PAGE_DISALLOW : [];
  const highlights = main ? HIGHLIGHT_ALLOW : [];
  const aiSearchDisallow = [...DEFAULT_DISALLOW.filter((path) => path !== '/encyclopedia/'), ...singlePages];
  const reserved: Group[] = [
    { userAgent: 'GPTBot', allow: AI_ALLOW_LIST, disallow: ['/'] },
    { userAgent: 'Claude-Web', allow: AI_ALLOW_LIST, disallow: ['/'] },
    { userAgent: 'ClaudeBot', allow: DOCS_ONLY, disallow: ['/'] },
    { userAgent: 'Anthropic-AI', allow: DOCS_ONLY, disallow: ['/'] },
    { userAgent: 'Google-Extended', allow: DOCS_ONLY, disallow: ['/'] },
    { userAgent: 'Applebot-Extended', allow: DOCS_ONLY, disallow: ['/'] },
    // Previously blog-only; upgraded to DOCS_ONLY so every reserved crawler can
    // read the licensing terms it is being asked to honor.
    { userAgent: 'Meta-ExternalAgent', allow: DOCS_ONLY, disallow: ['/'] },
    { userAgent: 'CCBot', allow: DOCS_ONLY, disallow: ['/'] },
    { userAgent: 'Bytespider', allow: DOCS_ONLY, disallow: ['/'] },
    { userAgent: 'Diffbot', allow: DOCS_ONLY, disallow: ['/'] },
    { userAgent: 'Omgilibot', allow: DOCS_ONLY, disallow: ['/'] },
    { userAgent: 'FacebookBot', allow: DOCS_ONLY, disallow: ['/'] },
    // No `Applebot` group, on purpose (Derek 2026-11-12, #79): Applebot is Apple's
    // search crawler (Siri, Spotlight, Safari), so it reads under '*' (front pages
    // of books and their highlight pages, since #1109 and #1158).
    // Apple's training control is `Applebot-Extended`, which stays reserved above.
    // Amazon is the same split: `Amazonbot` is reserved here, and `Amzn-SearchBot`
    // has no group, so '*' allows it.
    { userAgent: 'Amazonbot', allow: DOCS_ONLY, disallow: ['/'] },
    { userAgent: 'cohere-ai', allow: DOCS_ONLY, disallow: ['/'] },
  ];
  const short: Group[] = [
    // A named group replaces '*' for this fetcher, so it repeats the defaults, without
    // the search it is allowed: Allow and Disallow on one path is a tie parsers may differ on.
    ...USER_FETCHERS.map((userAgent) => ({
      userAgent,
      allow: ['/', ...USER_FETCH_API],
      disallow: DEFAULT_DISALLOW.filter((path) => path !== SEARCH_TEXT_PATH),
    })),
    // Search engines that keep every single page (#1116): none as shipped, so this
    // adds no group and Googlebot and bingbot read under '*', highlight pages only.
    // A named engine gets a group that replaces '*' for its crawler, repeating the
    // defaults and nothing more: no single-page Disallow, so no highlight Allow.
    ...(main ? kept.map((n) => ({ userAgent: ROBOTS_TOKEN[n] ?? n, allow: ['/'], disallow: DEFAULT_DISALLOW })) : []),
    // Sogou (partner hosts only): on 2026-10-25 it walked ~9K reader pages an hour
    // (/book/<slug>/page/<id>), most of them noindex (#2688). On the main host '*'
    // closes single pages to every crawler since #1109, and Sogou gets the highlight
    // pages under '*' like the others (#1158). A named group replaces '*' for this
    // crawler, so it repeats the defaults.
    ...(main ? [] : [{ userAgent: 'Sogou web spider', allow: ['/'], disallow: [...DEFAULT_DISALLOW, '/book/*/page/'] }]),
  ];
  const long: Group[] = [
    { userAgent: '*', allow: ['/', ...highlights], disallow: [...DEFAULT_DISALLOW, ...singlePages] },
    { userAgent: AI_SEARCH_CRAWLERS, allow: ['/', ...highlights], disallow: aiSearchDisallow },
  ];
  return { reserved, short, long };
}

function renderGroup(g: Group): string {
  const agents = Array.isArray(g.userAgent) ? g.userAgent : [g.userAgent];
  const lines = [...agents.map((a) => `User-agent: ${a}`), `Content-Signal: ${CONTENT_SIGNAL}`];
  // Disallow lines first, then Allow: the highlight Allows run to thousands of lines,
  // and a parser that stops early must still have read the group's Disallows.
  // Deduped: a page in src/lib/page-status.ts can also be in DEFAULT_DISALLOW. A path
  // the group also Allows is left out: the fetcher groups repeat DEFAULT_DISALLOW, and
  // an Allow and a Disallow on one path is a tie parsers may differ on (#8161).
  const allowed = new Set(g.allow ?? []);
  for (const d of new Set(g.disallow ?? [])) if (!allowed.has(d)) lines.push(`Disallow: ${d}`);
  for (const a of g.allow ?? []) lines.push(`Allow: ${a}`);
  return lines.join('\n');
}

/** The file's text. `kept` is SEARCH_ENGINES_KEPT_ON_PAGES; a parameter only so tests can try both states. */
export function robotsTxtBody(audience: RobotsAudience = 'main', kept: readonly string[] = SEARCH_ENGINES_KEPT_ON_PAGES): string {
  const { reserved, short, long } = groupsFor(audience, kept);
  return [
    POLICY_PREAMBLE,
    PARTNER_TERMS_NOTE,
    // A comment block of its own, for people who read robots.txt (#8150 slice 4). It changes no group.
    huntDoorRobotsBlock(),
    ...reserved.map(renderGroup),
    // Right after the reserved groups, inside the file's first 8 KB, so a parser that
    // reads only the head of the file finds them (a test holds this).
    // RSL (Really Simple Licensing, rslstandard.org): machine-readable license
    // terms for automated agents — same policy as the Content-Signal lines and
    // /licensing, in the vocabulary the licensing marketplaces read (#4366).
    `License: ${BASE_URL}/license.xml`,
    `Sitemap: ${BASE_URL}/sitemap.xml`,
    ...short.map(renderGroup),
    ...long.map(renderGroup),
  ].join('\n\n') + '\n';
}

export function robotsTxtResponse(audience: RobotsAudience = 'main'): Response {
  const body = robotsTxtBody(audience);

  return new Response(body, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}
