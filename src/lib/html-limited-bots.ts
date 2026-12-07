/**
 * Clients that get a page's metadata in <head> (#1314), Next's `htmlLimitedBots`.
 *
 * PRIOR ART: Next's own list (node_modules/next/dist/shared/lib/router/utils/html-bots.js,
 * HTML_LIMITED_BOT_UA_RE), which this extends; setting the option REPLACES it, so it is copied
 * in full below and a test holds the copy equal to the installed version. BOT_RE in
 * workers/web-origin/src/index.ts and SINGLE_PAGE_CRAWLERS in src/lib/single-page-crawlers.ts
 * name crawlers for routing and for #1109; neither decides how a page is rendered.
 *
 * Why: Next 16 streams a page's metadata (title, canonical, robots, hreflang, description) into
 * <body> on any fresh render, unless the User-Agent is on this list. Googlebot is not on Next's
 * list (it runs JavaScript), nor are the AI crawlers. Vercel mostly answers crawlers from its page
 * cache, whose copy has the tags in <head>; a web box renders every crawler request fresh. Measured
 * on 2026-11-29 with Googlebot's name (#1314): 13 of 14 book landing pages from a box had every one
 * of those tags only in <body>, including `noindex` on the pages that carry it; the Vercel copies of
 * the same pages had them in <head>. A Vercel cache miss streams them too (1 of 6 single pages).
 * A crawler that reads HTML without running it, and Google's first pass, look for them in <head>.
 *
 * Cost: a client on this list waits for the metadata before the first byte (a blocking render),
 * as Bingbot and the social-card scrapers already do. Readers' browsers are not on it. No cache
 * changes: the site does not use PPR, the only mode in which Next routes this list around a
 * cached copy (next/dist/build/index.js, `bypassFor`).
 */

/** Next 16.3's HTML_LIMITED_BOT_UA_RE source, verbatim (tests/unit/html-limited-bots.test.ts). */
export const NEXT_HTML_LIMITED_BOTS =
  '[\\w-]+-Google|Google-[\\w-]+|Chrome-Lighthouse|Slurp|DuckDuckBot|baiduspider|yandex|sogou|bitlybot|tumblr|vkShare|quora link preview|redditbot|ia_archiver|Bingbot|BingPreview|applebot|facebookexternalhit|facebookcatalog|Twitterbot|LinkedInBot|Slackbot|Discordbot|WhatsApp|SkypeUriPreview|Yeti|googleweblight';

/**
 * Ours on top: Googlebot, any client that calls itself a bot, crawler or spider (GPTBot, ClaudeBot,
 * PerplexityBot, OAI-SearchBot, Amazonbot, CCBot, …), Bytespider, and the assistants that fetch a
 * page for a person (ChatGPT-User, Claude-User, Perplexity-User), which do not run scripts.
 */
export const OUR_HTML_LIMITED_BOTS = 'Googlebot|bot\\b|bot/|crawl|spider|Bytespider|(?:ChatGPT|Claude|Perplexity|Mistral)-User';

export const HTML_LIMITED_BOTS = new RegExp(`${NEXT_HTML_LIMITED_BOTS}|${OUR_HTML_LIMITED_BOTS}`, 'i');
