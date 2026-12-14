/**
 * Surfaces that exist only on the global library, never inside a partner
 * reading room (issue #3364).
 *
 * After the tenant-as-filter migration, every path on a tenant subdomain flows
 * through to its global counterpart and the route is expected to honor the
 * `x-tenant-*` headers the proxy stamps. These routes don't: they render
 * corpus-wide aggregations that have no tenant-scoped meaning, so on
 * bph.sourcelibrary.org they served the whole global library. Measured before
 * the fix, `/encyclopedia/Matthiolus` on the BPH host linked 121 books of which
 * 102 were NOT BPH holdings, and `/api/entities` returned byte-identical global
 * results on both hosts.
 *
 * Blocking rather than scoping is deliberate. The entity index is built across
 * the whole corpus (`entities.books[]`), the timeline and map plot global
 * entities, ngrams are corpus-wide frequency data by construction, and
 * `/libraries` credits every contributing institution. A tenant-scoped version
 * of each would be a different feature, not a filter — and until one exists a
 * partner reading room should say "not here" rather than show someone else's
 * holdings.
 *
 * NOT listed, because they already scope correctly (verified by diffing tenant
 * vs global responses): `/search` and `/api/search/unified`, `/gallery`,
 * `/collections`, `/browse` (see src/lib/tenant-browse.ts).
 *
 * This is one list so the proxy block and the site nav can never disagree —
 * the nav must not link to a path the proxy 404s.
 */

/** Page routes. Also used to filter the site nav on tenant hosts. */
export const GLOBAL_ONLY_TENANT_PAGE_PATHS = [
  // Corpus-wide aggregations (#3364).
  '/encyclopedia',
  // Every Chinese book in the library, by class (#8035). Same reasoning as /works.
  '/sibu',
  '/explore',
  '/ngrams',
  '/libraries',
  // The works index groups editions by `work_id` across the entire corpus and
  // its whole point is the cross-library span — "31 editions across 4
  // libraries". On a partner host that is a list of other institutions'
  // holdings, and a tenant-scoped version would be a different feature (most
  // works would collapse to one witness). Same reasoning as /libraries.
  // Note `/work/[id]` (singular) is NOT listed: it is a per-book detail surface
  // reached from a book page and already tenant-gated via embedPolicy
  // .showRelatedEditions, the same gate as the RelatedEditions rail.
  '/works',
  // Printer pages (#1870): every live book with a verified USTC edition, grouped
  // by the press that printed it, built over the whole corpus (`printers`).
  // On a partner host that is a list of other libraries' holdings. Same
  // reasoning as /works. The book page's printer link is hidden on tenant hosts.
  '/printer',
  // Source Library's own institutional pages (#3370). A partner reading room is
  // not the place to tell Source Library's story, and these pages carry
  // hardcoded links into the wider corpus: /about alone embeds a figure linking
  // Michael Maier's Atalanta Fugiens plus four /q/ shortlinks to non-tenant
  // books, which was the last foreign-book link the leak audit could find on
  // bph.sourcelibrary.org. `/about` covers `/about/progress` by prefix.
  '/about',
  '/census',
  '/research',
  // Ideas across traditions (#6173): every page is a list of books from the
  // whole library, chosen for spanning traditions. Same reasoning as /works.
  '/ideas',
  // Works by the century they were written (#6873): every live dated book in
  // the corpus, grouped by work. Same reasoning as /works. Only this subtree:
  // the printing-date /timeline is a separate question.
  '/timeline/written',
  '/articles',
  '/contribute',
  '/support',
  // `/give` is /support's one-screen twin and the header's Support button. Both
  // solicit for Source Library specifically (the NAF form is the Source Library
  // designation, not the Embassy's general fund), so a partner reading room is
  // the wrong place for it — a BPH visitor asked for money on BPH's own domain
  // would reasonably think they were giving to BPH. The header filters on this
  // list, so listing it here also removes the button on tenant hosts.
  '/give',
  // The pledge page (#658) asks for Source Library the same way /give does.
  '/pledge',
  '/sponsors',
  // How to connect Claude/ChatGPT to Source Library (#5265). It is about the
  // whole library's MCP endpoint and links a non-BPH book (Chrysopoea of
  // Cleopatra); the nightly leak audit flagged it on bph.sourcelibrary.org the
  // day it shipped (2026-09-30).
  '/connect',
  // The journey film's curated instance (#5861): Source Library's own story,
  // told through one global (non-partner) book, with links into it.
  '/how-it-works',
  // Volunteer review queues. Items are drawn from `review_candidates`, a pool
  // built across every visible book in the corpus, so a partner reading room
  // would hand its visitors other libraries' pages to judge — the same content
  // leak as /encyclopedia, in a surface that also invites people to act on it.
  // A tenant-scoped review queue is a different feature, not a filter.
  '/review',
  // Personal reader-check links (#7573) serve pages drawn from the whole corpus,
  // the same leak as /review. The links are minted for sourcelibrary.org only.
  '/check',
  '/volunteers',
  // The public Quality Center (#5918): the whole library's quality figures, experiments and
  // feedback themes, with doors into /review. Corpus-wide by construction, like /research.
  '/quality',
  // The update log (#568): changes to sourcelibrary.org itself, most of them on global-only pages.
  // A partner reading room should not announce them.
  '/updates',
  // Private spend & unit-cost report (#5225): Source Library's own vendor
  // bills, backlog projections and people. Nothing about it belongs on a
  // partner's domain, and the admin layout's role gate is not the right tool
  // for "this host must not even answer" — refuse in the proxy like the rest.
  '/admin/spend',
  // Corpus-wide quality report (#5474): our own instruments over the whole library.
  '/admin/quality',
  // Work in flight (#5705): our own job boxes, issues and decisions. Nothing a partner host should answer.
  '/admin/work',
  // Laura's work record: unreleased work and open decisions. Same reasoning as /admin/work.
  '/admin/laura',
  '/admin/lauras-work',
  // Laura's 2027 goals proposal: internal plans. Same reasoning as /admin/work.
  '/admin/lauras-2027-goals',
  // Derek's retrospective: private, non-library work. Same reasoning as /admin/work.
  '/admin/retro',
  // Token use (#8201): our accounts, machines and job names. Same reasoning as /admin/work.
  '/admin/tokens',
  // Pipeline now (#7759): our boxes' cron lanes, quota pools and account meters. Same reasoning as /admin/work.
  '/admin/pipeline/now',
  // Router board (#7913): our router table, cron lanes and pages waiting. Same reasoning as /admin/work.
  '/admin/router',
  // Inner-circle curation surfaces (#3846): identity adjudication over the
  // whole corpus (work merges, edition keeper choices). Corpus-wide by
  // construction and actuating, so a partner host must refuse it outright —
  // the same reasoning as /review, with writes attached.
  '/curation',
  // Photo identification searches the ENTIRE corpus (CLIP index over every
  // library's images, Mongo across all books) and links to whatever it finds —
  // on a partner host that is a machine for surfacing other institutions'
  // holdings. Same content-leak reasoning as /encyclopedia and /review. The
  // museum QR use case points at sourcelibrary.org/identify, not a subdomain,
  // so nothing tenant-facing is lost. (#4232)
  '/identify',
  // The Librarian (#4330, decided 2026-10-07). It answers from the whole
  // library: its tools search, quote and link any book, and its threads and
  // rooms belong to the global site. A partner reading room that wants an
  // assistant over its own shelf needs a different feature, not this one on
  // its domain. The header and footer filter on this list, so the link goes too.
  '/librarian',
  // The whole catalogue with search and Ask the librarian (moved from
  // /catalog, 2026-10-18). On a partner host /catalog is rewritten to that
  // partner's own catalogue; /library is the global one and must not answer
  // there. Links shared by both hosts pick their target with catalogueHref.
  '/library',
  // The hidden-mark decoder (#8150). It names the book a mark belongs to, from
  // the whole library, and the riddles built on it lead into other books. A
  // Source Library feature, not a partner's.
  '/decode',
  // The hunt built on those marks (#8150 slice 3): its riddles lead through global books.
  '/hunt',
] as const;

/**
 * Institutional pages that stay reachable on tenant hosts, deliberately.
 *
 * `/terms`, `/privacy`, `/dmca` and `/licensing` are legal and rights notices —
 * a public site must serve them on whatever host it answers, and the first three
 * plus `/developers` sit in the crawler-readable allow-lists that the
 * three-layer AI-access gate depends on (`BOT_READABLE_PATHS` in src/proxy.ts,
 * the path-scoped Cloudflare skip rule, and robots.txt DOCS_ONLY). Blocking them
 * per-host would make the policy layer inconsistent for anything crawling a
 * subdomain. `/in-memoriam` honours Joost Ritman, whose library IS the BPH
 * collection — more apt on that subdomain than on the global site.
 *
 * Not enforced in code; recorded so the next person adding to the block list
 * above knows these were considered and kept.
 */
export const TENANT_REACHABLE_INSTITUTIONAL_PATHS = [
  '/terms',
  '/privacy',
  '/dmca',
  '/licensing',
  '/developers',
  '/in-memoriam',
] as const;

/**
 * API routes backing those pages. Listed separately because these surfaces
 * render client-side: blocking only the page would leave the unscoped data
 * reachable, since the browser fetches it from the tenant host.
 */
export const GLOBAL_ONLY_TENANT_API_PATHS = [
  '/api/entities',
  '/api/explore',
  '/api/ngrams',
  // The queue pages render client-side and fetch their items from the host
  // they were served on, so blocking only the page would leave the unscoped
  // corpus reachable from a tenant subdomain.
  '/api/review',
  // The answer endpoint behind /check (#7573).
  '/api/check',
  // Behind /pledge (#658): it stores a pledger's name and email for Source
  // Library's director, and its list must not answer to a partner's admin.
  '/api/pledge',
  // /identify posts the photo from the client, so blocking only the page would
  // leave corpus-wide visual search callable from a tenant host.
  '/api/identify',
  // Everything behind the Librarian: chat, voice, voice-search, threads, rooms.
  // Blocking only the page would leave the whole-library agent callable from
  // the partner host.
  '/api/embassy',
  // The /library page's list and counts: whole-catalogue queries.
  '/api/catalog/results',
  '/api/catalog/stats',
  '/api/decode',
  '/api/hunt',
  // Not under /api, but a route handler with no page, like its twin /api/search.
  // It searches the whole library, while a partner's /search stays scoped (#8161).
  '/search/text',
  // Also a route handler with no page: the page list above is pinned to page.tsx
  // files and filters the nav. From an Internet Archive item to our copy of it
  // (#8161). It resolves against the whole library and redirects to
  // sourcelibrary.org, so it has no place on a partner's host.
  '/ia',
] as const;

const ALL_GLOBAL_ONLY_PATHS: readonly string[] = [
  ...GLOBAL_ONLY_TENANT_PAGE_PATHS,
  ...GLOBAL_ONLY_TENANT_API_PATHS,
];

/** Exact match or a path segment beneath it — `/explore` and `/explore/map`,
 *  but never `/exploration`. */
/** The catalogue a shared link should open: a partner's own, or the whole library. */
export function catalogueHref(isTenantHost: boolean): string {
  return isTenantHost ? '/catalog' : '/library';
}

/**
 * /book/<slug>/search/text: one book's passages for an assistant (#8161). A route
 * handler with no page, like /search/text, and its links and quote URLs point at
 * sourcelibrary.org, so a reading room must not serve it. Not a prefix, so it is
 * matched on its own rather than listed above.
 */
const BOOK_SEARCH_TEXT_RE = /^\/book\/[^/]+\/search\/text\/?$/;

export function isBookSearchTextPath(pathname: string): boolean {
  return BOOK_SEARCH_TEXT_RE.test(pathname);
}

export function isGlobalOnlyTenantPath(pathname: string): boolean {
  return isBookSearchTextPath(pathname) || ALL_GLOBAL_ONLY_PATHS.some(
    p => pathname === p || pathname.startsWith(`${p}/`)
  );
}

/** True for a nav href that the proxy would 404 on a tenant host. */
export function isGlobalOnlyNavHref(href: string): boolean {
  return GLOBAL_ONLY_TENANT_PAGE_PATHS.some(
    p => href === p || href.startsWith(`${p}/`)
  );
}
