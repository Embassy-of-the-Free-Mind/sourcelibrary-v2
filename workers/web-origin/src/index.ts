/**
 * Reader-origin split (#8384, #884): sends a share of anonymous `/book/*` readers to our own
 * web boxes, with Vercel as the live fallback.
 *
 * PRIOR ART: workers/image-resize (the zone's only other Worker) serves R2 images and
 * routes nothing; a Cloudflare Load Balancer was rejected in the plan because it splits a
 * whole hostname (logins, payments and /api would move too).
 *
 * Routes: `sourcelibrary.org/book` and `/book/*` (reader pages), the localized twins
 * `sourcelibrary.org/{es,la,nl,zh}/book/*` (#1315; only the twin shapes isLocaleBookPath() names go
 * to a box), and `sourcelibrary.org/_box/*` (the box build's own CSS and JS, which only box-rendered
 * pages reference).
 *
 * A /book request goes to a box only when ALL hold:
 *   - GET;
 *   - no session cookie (a signed-in reader always stays on Vercel);
 *   - not a known bot, unless the bot's bucket is under BOT_PERCENT (#1314; see below);
 *   - not `/book/<id>/read` (whole-book reading is metered by session and budget writes the
 *     box cannot make yet; it stays on Vercel until metering parity is proven, #904 item 1);
 *   - not a link-preview card (`…/opengraph-image`, `…/twitter-image`, isCardPath(), #1254);
 *   - for a localized twin (`/es/book/<id>`, isLocaleBookPath(), #1315): BOX_LOCALE_TWINS is `1`,
 *     or `staff` and the request is staff's;
 *   - the staff cookie matches STAFF_TOKEN (stage 0), or the reader's bucket is under PERCENT.
 * The bucket (0–99) is derived from the reader's address (CF-Connecting-IP, which Cloudflare
 * sets and a client cannot write), keyed with BOX_SECRET: one reader stays on one origin, no
 * cookie is set, and a client cannot choose the box by writing a cookie (#904 item 1, item 5).
 * Everything else passes straight to Vercel, untouched: the Vercel answer is returned as the
 * very Response object Vercel sent, so at PERCENT=0 no reader sees any change (#904 item 5).
 * Tenant hosts never reach this Worker: its routes are on the apex only (wrangler.toml), and
 * the box pins Host anyway.
 *
 * How a box is reached (#919, #898): through a Workers VPC binding per box, a Cloudflare Tunnel
 * that `cloudflared` on the box holds open. The box has no public port, DNS name or
 * certificate, so only this Worker can send it a request. BOX_BINDINGS lists the boxes as
 * `BINDING=origin`: the binding (a `[[vpc_services]]` entry in wrangler.toml) decides where
 * the request goes and names the box in the counters (`BOX_WEB2` → `web2`); the origin's host
 * sets only the Host header and the TLS SNI (Caddy's site address on the box), and its scheme
 * picks the VPC service's http or https port. A box whose
 * binding is missing is left out; with none, every reader stays on Vercel. When the tunnel or
 * the box is down, the binding's fetch() throws `ProxyError: <code>` within a tenth of a
 * second; the code becomes the error token `proxy_<code>` (`proxy_destination_unavailable` is
 * the tunnel, `proxy_connection_refused` the box behind it), so the stop can tell them apart.
 *
 * Two boxes (#884): the reader's bucket picks the
 * first box (the buckets under PERCENT split evenly between the boxes), so one reader stays
 * on one box; if it fails, the next box is tried, then Vercel. A box page FAILS (#904
 * item 2, item 3) when: the network errors; no headers within FIRST_BOX_TIMEOUT_MS (the
 * first box) or BOX_TIMEOUT_MS (the others); a 5xx; no `X-SL-Origin: box` header, which the
 * box's Caddy adds to every answer that came from Next and to nothing else (so its own
 * 403 for a wrong secret, its 404 for an unmatched path, or a Cloudflare block page all
 * fail); the whole body not in by the deadline; or a 200 page that is cut short or carries
 * React's mark of a render that failed after the shell was flushed (softError()). The page
 * is buffered whole before the reader gets it, so any of these can still fall back.
 * BOX_DEADLINE_MS bounds every box try of one request together, so the reader waits at most
 * that long before Vercel is asked; and a box that answered with a bad or slow PAGE is not
 * followed by the other box (both read the same replica set, so the second render would
 * most likely fail the same way): Vercel answers at once. A box that
 * failed BREAKER_FAILURES times in a row is skipped by this isolate for BREAKER_OPEN_MS, so
 * a dead box stops costing every reader the timeout. Only when every box failed (or is
 * skipped) does the reader get Vercel, counted as a fallback.
 *
 * The hedged first try (#1554, HEDGE_MS): a GET or HEAD page or API call whose first box has sent
 * no headers after HEDGE_MS is sent to the next box too, and the first whole, checked answer is the
 * reader's; the other request is aborted. One hedge per request, on the first box binding tried,
 * never for /_box files, images, the app box or any other method. A first box that loses the hedge
 * counts one failure toward its breaker (a hung box still opens it, and the stop sees
 * `breaker_open`), but it is not listed in blob6: it did not time out, the reader waited HEDGE_MS
 * for the second box, not FIRST_BOX_TIMEOUT_MS. blob12 says how the hedge ended, blob13 which box it
 * left (record()). HEDGE_MS unset or 0: no hedge, every try as before.
 *
 * Edge cache (#884): an anonymous box page is cached by the Worker itself, in the Cache API,
 * under ONE key for both boxes: `https://sourcelibrary.org/_box/page-cache<path>?<query>`.
 * That key is never the key of the Vercel copy (`https://sourcelibrary.org/<path>`), so a
 * box page (which references `/_box` assets) and a Vercel page are never served in each
 * other's place. How long, and which routes, comes from the box's own `CDN-Cache-Control`
 * header — the same `next.config.ts` rule Vercel's copy is cached by — so the two cannot
 * drift: `/book/*` is a day, the preview and `/read` routes are `private, no-store` and are
 * never stored. Stored only when: GET, no RSC/router header or `_rsc` query, no session
 * cookie (decide() already sent those to Vercel), status 200, or a permanent redirect (301 /
 * 308) whose Location stays on the apex (#1050: 45% of box answers were these, and Vercel's
 * identical copies are kept by the zone cache), no `Set-Cookie` from the box. Why an answer
 * was not stored is counted (blob9, notStoredWhy()).
 * Purge: `purge_everything`, or
 * a purge by URL of the key above (src/lib/cloudflare-cache.ts and
 * scripts/lib/cloudflare-purge.mjs add it beside every `/book` URL they purge).
 *
 * The box build's static files (`/_box/_next/static/*`, #928) are cached the same way, under
 * their own URL: the names carry a content hash, so a URL is one content on both boxes and in
 * every release. Stored only from a 200 that carries `X-SL-Origin: box`, says `public` and
 * `immutable` with a max-age, and sets no cookie; never a 404 (a box that has not built a
 * release yet answers 404 for a file the other box has), a 304 or a range. The stored copy is
 * the box's answer as sent (its Content-Type and Cache-Control). A hit is counted as box
 * `cache`, edge cache `hit`, as a page hit is.
 *
 * The shared copy (#1111): the Cache API above is per data centre, and the VPC bindings bypass
 * the zone cache, so with readers over 200+ data centres it answered 0.1% of box pages where a
 * shared copy could answer about 25%. With BOX_SHARED on (`1`, or `staff` for staff only) and
 * BOX_SHARED_ORIGIN set (`https://box-edge.sourcelibrary.org`: a proxied name on ONE tunnel
 * with a connector on each box, infrastructure/web-box/edge-hostname.sh), a box page is fetched
 * from that name with `cf: { cacheEverything, cacheTtlByStatus }`, so the zone cache and Tiered
 * Cache keep ONE copy every data centre reads (one name, so one key: custom cache keys need
 * Enterprise). Only 200, 301 and 308 are kept, for EDGE_TTL_MAX_S; every other status is never
 * kept (a negative TTL). A status TTL overrides the box's own headers, so what the Cache API
 * path decides from the ANSWER is decided here from the REQUEST, before the fetch: the same
 * requestNotStoredWhy(), plus privateBoxPath() (the `/book` routes next.config.ts marks
 * `private, no-store`; a test reads next.config.ts so the two cannot drift) and a last path
 * segment with a dot (a file extension is cache-eligible for a direct client too). The reader's
 * cookies and Authorization are not sent: one render serves every reader. Every answer, a hit
 * included, is checked as a box answer is (X-SL-Origin, no 5xx, whole body, softError(), an
 * on-site Location, no Set-Cookie); a failure is the shared path's (`shared:<why>`, its own
 * breaker), and the request goes on to the VPC bindings with what is left of BOX_DEADLINE_MS,
 * so a slow or dead box still fails over (shared first at FIRST_BOX_TIMEOUT_MS, then the boxes,
 * then Vercel), except a page fault (soft_error, body_timeout), which goes to Vercel at once as
 * it does after a box. Counted as box `shared`, edge cache hit | miss | bypass (blob9
 * `shared_<cf-cache-status>` when the zone did not cache). The Cache API is not read or written
 * for a page that took the shared path. Purge: the helpers name
 * `https://box-edge.sourcelibrary.org<path>` beside the two keys above.
 *
 * Crawlers (#1314): a known bot (isBot()) has its own share, BOT_PERCENT (default 0), checked
 * against the same address bucket; PERCENT never sends a bot. Bots were 75.5% of /book requests
 * on 2026-11-26 (#1095), about 600K a day: sending them with the readers' share at once would be
 * about 25x the boxes' load in one step, so they are staged on their own dial. A bot sent to a box
 * is counted as who `bot` (blob7, and blob2 on a box answer) so the stop judges bots and readers
 * apart, and it never reads or writes an edge copy (`bot` in blob9): the proxy answers crawlers
 * differently from readers on the same URL (a single page is a 301 to the book's front page for
 * crawlers, #1109, sent `no-store`), and the shared copy's status TTL overrides `no-store`, so a
 * crawler's 301 kept there would send every reader of that page to the front page for
 * EDGE_TTL_MAX_S, and a reader's copy served to a crawler would undo #1109. INCLUDE_BOTS=1 is kept
 * as a synonym for "bots at the readers' PERCENT" (BOT_PERCENT = max(BOT_PERCENT, PERCENT)), counted
 * as bots too. double5 carries the BOT_PERCENT the Worker runs with.
 *
 * The crawlers' copy of a book's front page (#1717): readers' page URLs rarely repeat inside
 * EDGE_TTL_MAX_S (9,434 of 9,658 were asked once on 2026-12-02), the search crawlers' front pages do
 * (188,236 a day over 48,639 URLs, every one a box render). With BOT_EDGE_COPY=1 a GET from a named
 * search crawler (COPY_CRAWLERS) for `/book/<book>` or a localized twin of it, with no query string
 * left after the tracking parameters, is answered from and kept in the Cache API under its own key,
 * `https://sourcelibrary.org/_box/crawler-cache<path>`: never the readers' key, so a reader never
 * gets a crawler's page nor a crawler a reader's. The box is asked exactly as before and its answer
 * decides, by the readers' rule (answerNotStoredWhy(), edgeTtl()): a 403, a `no-store` redirect or an
 * error is never kept. Every other bot request stays a box render: blob9 is `bot`, or for a named
 * crawler why its request may not use the copy (`not_front`, `query`, `rsc`, ...). A hit is counted
 * as box `cache`, edge cache `hit`, who `bot`. Off (the default) is the rule above, exactly.
 *
 * Page families (#1538): the pages outside /book (pageFamily(): the homepage, collections, gallery,
 * artwork, articles, encyclopedia, authors, library, works, search, editorial, give) run this Worker too,
 * each with its own share in FAMILY_PERCENT / FAMILY_BOT_PERCENT (default empty: 0 for every family, so
 * Vercel answers them untouched). They follow every rule above, except that an edge copy is kept only for
 * a page next.config.ts gives a public edge rule (publicCdnPath()), and their points carry blob11.
 *
 * The stored copy (#1602, option A of #902): when the boxes AND Vercel fail together (a Hetzner
 * outage takes the boxes and the database Vercel reads), a reader gets the last copy of the page this
 * data centre kept, instead of an error. STORED_COPY ships `0`: no copy is kept, read or served, and
 * every answer is what it was before. With it on (`staff`: staff requests only; `1`: every box page),
 * each box page the Worker may already keep at the edge (cacheableRequest(), answerNotStoredWhy(): an
 * anonymous, public 200 that sets no cookie; never a bot's) is also kept in the Cache API under its own
 * key, `https://sourcelibrary.org/_box/stored-copy<path>?<query>`, for STORED_COPY_MAX_S (a week), at
 * most once per EDGE_TTL_MAX_S per page and data centre. It is served only after every box failed (or
 * was skipped) AND Vercel then answered a 5xx, threw, or gave no headers within
 * STORED_COPY_VERCEL_TIMEOUT_MS: status 200, `X-SL-Origin: stored`, `X-SL-Stored-Age: <seconds>`,
 * `Cache-Control: no-store`, counted as outcome `stored`. Never to a session, an Authorization header, a
 * bot, a private path, an API call, an image, a /_box file or a non-GET; never past STORED_COPY_MAX_S;
 * never when Vercel answered below 500 (a Vercel 404 is the right answer). The Cache API is per data
 * centre and may drop an entry early (Cloudflare's docs), so a reader finds the pages that data centre
 * served lately, not the whole library. Staff can test it on purpose: with the staff cookie AND
 * `X-SL-Outage-Test: 1`, a box page is answered as if both origins had failed (forcedOutage()); nobody
 * else can trigger that. The purge helpers name the stored key beside the others.
 *
 * PERCENT is the kill switch: 0 (the default, and what any unparsable value means) sends
 * nobody but staff and bots under BOT_PERCENT; BOT_PERCENT=0 sends no bot. Deleting the route
 * removes the Worker entirely.
 */

export interface AnalyticsEngine {
  writeDataPoint(point: { blobs?: string[]; doubles?: number[]; indexes?: string[] }): void;
}

/** The part of the Workers Cache API this Worker uses (caches.default). */
export interface EdgeCache {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

export interface Ctx {
  waitUntil(p: Promise<unknown>): void;
}

export interface Env {
  /** Share of anonymous readers sent to the boxes, 0–100. Default 0. */
  PERCENT?: string;
  /**
   * The boxes, in order, comma-separated `BINDING=origin`, e.g.
   * `BOX_WEB2=https://box1.sourcelibrary.org,BOX_WEB3=https://box1.sourcelibrary.org` (#919).
   * BINDING names a VPC service binding on this Worker, and the box in the counters
   * (`web2`); the origin's host is the Host and SNI the box's Caddy answers to (it does not
   * route), its scheme picks the service's port.
   */
  BOX_BINDINGS?: string;
  /** Shared secret; each box's Caddy refuses any request without it. A Worker secret. */
  BOX_SECRET?: string;
  /** Stage 0: a reader whose sl_box_staff cookie equals this goes to a box. A Worker secret. */
  STAFF_TOKEN?: string;
  /** Time to response headers, per box after the first, before trying the next one. Default 3000. */
  BOX_TIMEOUT_MS?: string;
  /** Time to response headers for the FIRST box tried (#904 item 7). Default 1500. */
  FIRST_BOX_TIMEOUT_MS?: string;
  /**
   * Data centres far from the boxes (Falkenstein), comma-separated colo codes, whose first box
   * try gets FAR_FIRST_BOX_TIMEOUT_MS instead (#834). Default `HKG`: on 2026-11-30 HKG timed out
   * 125 of 819 box pages in 3 h (15%) while the boxes logged ~0 requests over 1.5 s, and every
   * other colo was under 1%. Widen it from the detector's per-colo counts, not by guess.
   */
  FAR_COLOS?: string;
  /** First-box header time for FAR_COLOS. Default 3000 (still inside BOX_DEADLINE_MS). */
  FAR_FIRST_BOX_TIMEOUT_MS?: string;
  /**
   * Time for every box try of one request together, headers and body, before Vercel is asked.
   * Default 5000: above the boxes' p95 for a book landing page (3.64-3.76 s, #886 timing
   * table, 2026-11-24), the slowest route; a reader page's p95 is under 0.2 s.
   */
  BOX_DEADLINE_MS?: string;
  /**
   * The hedged first try (#1554): no headers from the first box after this many ms, and the same GET/HEAD
   * page or API call goes to the next box too; the first good answer wins, the other is aborted. Unset or 0:
   * off. Only used when below the first box's header time (FIRST_BOX_TIMEOUT_MS or FAR_FIRST_BOX_TIMEOUT_MS).
   */
  HEDGE_MS?: string;
  /** Longest a box page is kept in the edge cache, seconds, whatever the box says. Default 600. */
  EDGE_TTL_MAX_S?: string;
  /**
   * Share of known bots (isBot()) sent to the boxes, 0–100, by the same address bucket (#1314).
   * Default 0: every bot stays on Vercel. Independent of PERCENT.
   */
  BOT_PERCENT?: string;
  /** Kept for old deploys: "1" means bots at the readers' PERCENT (botPercentOf()). Prefer BOT_PERCENT. */
  INCLUDE_BOTS?: string;
  /** "0" turns the Worker's edge cache off, for box pages and box static files alike. Default on. */
  BOX_EDGE_CACHE?: string;
  /**
   * The crawlers' copy of a book's front page (#1717, crawlerCopyNotUsedWhy()): `1` keeps one per data
   * centre under its own key for EDGE_TTL_MAX_S; anything else (the default) keeps none, and every bot
   * request is a box render as before.
   */
  BOT_EDGE_COPY?: string;
  /**
   * The boxes' shared public name (#1111), `https://box-edge.sourcelibrary.org`: one tunnel with
   * a connector on each box. Must be https on a subdomain of sourcelibrary.org other than the
   * apex (the Worker's own routes); anything else is ignored (sharedOrigin()).
   */
  BOX_SHARED_ORIGIN?: string;
  /** `1`: every box page tries the shared copy first; `staff`: staff requests only; else off (default). */
  BOX_SHARED?: string;
  /**
   * The localized book twins (`/es|la|nl|zh/book/*`, #1315): `1` routes them as /book is routed,
   * `staff` only staff requests, anything else (the default) none: Vercel answers them untouched,
   * counted as reason `locale_off` / `locale_staff_only`.
   */
  BOX_LOCALE_TWINS?: string;
  /**
   * The page families outside /book (#1538, PAGE_FAMILIES): `family=percent` pairs, e.g.
   * `collections=10,gallery=10`, or `all=10`; `family=staff` sends staff requests only. Default
   * empty: every family stays on Vercel, untouched (counted as reason `family_off`). PERCENT does not
   * apply to them, and they do not apply to /book.
   */
  FAMILY_PERCENT?: string;
  /** Known bots on family pages, the same form (no `staff`). Default empty: every bot stays on Vercel. */
  FAMILY_BOT_PERCENT?: string;
  /** Record one in this many Vercel-path requests (weighted, double3). Default 100. */
  VERCEL_SAMPLE?: string;
  /**
   * The API slice (#1539, isApiSlicePath()): share of anonymous API callers sent to a box, 0–100, by
   * the same address bucket; `staff` sends staff only. Default 0 (and anything unparsable): nobody,
   * staff included, so the Worker's API routes pass every call to Vercel untouched. Independent of PERCENT.
   */
  API_PERCENT?: string;
  /**
   * The image slice (#1561, decideImage()): share of anonymous `/api/image` calls whose source is our own image
   * host sent to a box, 0–100, by the same address bucket; `staff` sends staff only. Default 0 (and anything
   * unparsable): nobody, staff included. Independent of PERCENT and API_PERCENT.
   */
  IMAGE_PERCENT?: string;
  /** Header time for a box's image answer (it fetches and resizes before it answers). Default 4000. */
  IMAGE_BOX_TIMEOUT_MS?: string;
  /** How long the shared copy of a box image is kept at the edge, in seconds. Default 86400 (Vercel's is a week). */
  IMAGE_EDGE_TTL_S?: string;
  /**
   * The stored copy (#1602): `1` keeps a week-long copy of every storable box page and serves it when the
   * boxes and Vercel both fail; `staff` does both for staff requests only (and allows the staff outage
   * test); anything else (the default `0`) is off: nothing kept, read or served, every answer as before.
   */
  STORED_COPY?: string;
  /** Oldest stored copy a reader may get, in seconds; also its Cache-Control max-age. Default 604800 (a week). */
  STORED_COPY_MAX_S?: string;
  /** With a stored copy in hand, how long Vercel gets for its headers after every box failed. Default 8000. */
  STORED_COPY_VERCEL_TIMEOUT_MS?: string;
  /**
   * The app box (#1987): sign-in, signed-in readers, admin, keyed and write API calls (isAppRequest()). `0` or
   * unset (the default): the Worker does nothing new, every such request is answered exactly as before. `staff`:
   * staff-cookie requests only. `1`–`100`: that share of callers by address bucket. Vercel stays the fallback.
   */
  APP_PERCENT?: string;
  /** The app box(es) as `BINDING=origin` (`APP_APP1=https://app1.sourcelibrary.org`), as BOX_BINDINGS. */
  APP_BINDINGS?: string;
  /** The app box's Caddy secret (its SL_APP_SECRET). Never BOX_SECRET: a reader box must not take an app request. */
  APP_SECRET?: string;
  /** Time to the app box's response headers. Default 10000 (sign-in sends mail; admin pages are slow). */
  APP_TIMEOUT_MS?: string;
  /** Largest request body sent to the app box (kept to replay on Vercel). Default 4718592 (Vercel's own 4.5 MB cap). */
  APP_MAX_BODY_BYTES?: string;
  /** Workers Analytics Engine dataset: one point per request, for the fallback counters. */
  METRICS?: AnalyticsEngine;
  /** Reader-pass sightings (recordPassSighting), dataset sl_reader_pass. */
  PASS_METRICS?: AnalyticsEngine;
  /** Secret: the reader-pass START key (src/lib/reader-pass.ts readerStartKey), never the pass key. Unset = no clock starts. */
  READER_START_KEY?: string;
}

type Fetcher = (input: Request | string | URL, init?: RequestInit) => Promise<Response>;

/** A Workers VPC service binding (`[[vpc_services]]`): a fetch() that reaches one box's tunnel. */
export interface BoxBinding {
  fetch(input: Request | string | URL, init?: RequestInit): Promise<Response>;
}

/** One configured box: its binding, the origin it is addressed as, and its counter label. */
export interface Box {
  /** The binding's name on env, e.g. `BOX_WEB2`. Also the breaker's key. */
  binding: string;
  /** `https://box1.sourcelibrary.org`: Host and SNI only; the binding decides the destination. */
  origin: string;
  /** `web2` (from the binding, bindingLabel()): the name in the counters and error tokens. */
  label: string;
  fetcher: BoxBinding;
}

export const STAFF_COOKIE = 'sl_box_staff';
/** Prefix of the edge-cache key of a box page. Under /_box, so no real page ever has it. */
export const BOX_CACHE_PREFIX = '/_box/page-cache';
const APEX_HOST = 'sourcelibrary.org';
const CACHE_HOST = `https://${APEX_HOST}`;
const DEFAULT_VERCEL_SAMPLE = 100;
const DEFAULT_TIMEOUT_MS = 3000;
const DEFAULT_FIRST_TIMEOUT_MS = 1500;
const DEFAULT_FAR_FIRST_TIMEOUT_MS = 3000;
export const DEFAULT_FAR_COLOS = 'HKG';
export const DEFAULT_DEADLINE_MS = 5000;
/**
 * A box image is fetched from our image host and resized before its headers leave (#1539 comment 3: 0.21 s of
 * CPU on average, 0.63 s the largest of 100, fetch p95 0.14 s), so the page's 1.5 s first try would fail over
 * the slow tail and make two boxes resize it.
 */
export const DEFAULT_IMAGE_TIMEOUT_MS = 4000;
export const DEFAULT_IMAGE_EDGE_TTL_S = 86400;
/** Short until stage 0 has measured how often a box page is a soft error (#904 item 3). */
export const DEFAULT_EDGE_TTL_MAX_S = 600;

/**
 * Query parameters that only say where a reader came from. They are left out of the edge
 * cache key (#904 N5): each would otherwise be one more box render under a key no purge
 * names. The box still receives them.
 */
const TRACKING_PARAM_RE = /^(?:utm_.+|fbclid|gclid|gbraid|wbraid|dclid|msclkid|mc_cid|mc_eid|igshid|_ga|_gl)$/i;

/**
 * React's mark of a Suspense boundary the server gave up on and left to the browser:
 * `<!--$!--><template data-dgst="DIGEST">`. Only the template is read, never the page text, so
 * a book that quotes a marker cannot trip it (#904 review 914-4).
 */
const TEMPLATE_DIGEST_RE = /<template\b[^>]*?\sdata-dgst="([^"]*)"/g;
/**
 * Digests on healthy pages. BAILOUT_TO_CLIENT_SIDE_RENDERING is next/dynamic or
 * useSearchParams handing a boundary to the browser on purpose; '' is a boundary left to the
 * browser with no error at all. Both are on healthy production /book landing pages saved by
 * jobs (Historia critica philosophiae and Chilan Balam 2026-10-24/10-12; Kabbala denudata and
 * Atalanta fugiens 2026-10-30/11-04, tests/fixtures/web-origin). A real failure always has a
 * non-empty digest: Next hashes every thrown error into one, and gives notFound() and
 * redirect() theirs (NEXT_HTTP_ERROR_FALLBACK;404, NEXT_REDIRECT;...), see
 * node_modules/next/dist/server/app-render/create-error-handler.js.
 */
const HEALTHY_DIGESTS = new Set(['', 'BAILOUT_TO_CLIENT_SIDE_RENDERING']);
/** One chunk of the inline RSC payload: `self.__next_f.push([1,"<JSON string>"])`. */
const FLIGHT_PUSH_RE = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;
/**
 * An error row of an RSC payload (`b:E{"digest":"..."}`): a server component threw. Rows
 * start a line; a newline inside book text is escaped inside its JSON string, so text cannot
 * start a row.
 */
const FLIGHT_ERROR_ROW_RE = /(?:^|\n)[0-9a-f]+:E\{/;

/**
 * Why a 200 page from a box is not a page a reader should get, or null when it is whole and
 * clean (#904 item 3). HTML: it must end in `</html>`, carry no React digest except the two
 * healthy ones, and its inline RSC payload no error row. An RSC payload (text/x-component,
 * a client navigation): no error row. Anything else is not read.
 */
export function softError(text: string, contentType: string | null): string | null {
  const ct = (contentType ?? '').toLowerCase();
  if (ct.includes('text/x-component')) return FLIGHT_ERROR_ROW_RE.test(text) ? 'rsc_error' : null;
  if (!ct.includes('text/html')) return null;
  if (!/<\/html>\s*$/i.test(text)) return 'truncated';
  for (const m of text.matchAll(TEMPLATE_DIGEST_RE)) if (!HEALTHY_DIGESTS.has(m[1])) return 'digest';
  let flight = '';
  for (const m of text.matchAll(FLIGHT_PUSH_RE)) {
    try {
      flight += JSON.parse(m[1]) as string;
    } catch {
      // not a chunk we can read: judge the rest
    }
  }
  return FLIGHT_ERROR_ROW_RE.test(flight) ? 'rsc_error' : null;
}
export const BREAKER_FAILURES = 3;
export const BREAKER_OPEN_MS = 30_000;
/** Header on the stored copy holding the box's own Cache-Control, restored on a hit. */
const STORED_CC = 'X-SL-Box-Cache-Control';

// Matches every NextAuth/Auth.js session cookie, including chunked ones (`.0`, `.1`) and
// the `__Secure-` prefixed name production uses (src/lib/auth.ts).
const SESSION_COOKIE_RE = /(^|[._-])session-token(\.\d+)?$/;

// Known crawlers and scripted clients. Deliberately broad: a human misfiled as a bot just
// stays on Vercel, which is the safe side.
const BOT_RE =
  /bot\b|bot\/|crawl|spider|slurp|archiver|facebookexternalhit|embedly|preview|headless|phantom|python|curl|wget|httpclient|okhttp|java\/|go-http|axios|node-fetch|undici|scrapy|libwww|perl|ruby|semrush|ahrefs|mj12|petal|yandex|baidu|bytespider|gptbot|claude|anthropic|perplexity|ccbot|chatgpt|oai-search|amazonbot|applebot|bingpreview|duckduck|lighthouse|pagespeed|monitor|uptime|check_http|statuscake|pingdom/i;

export type Outcome = 'box' | 'vercel' | 'fallback' | 'error' | 'stored';
export type CacheState = 'hit' | 'miss' | 'bypass' | '';

export interface Decision {
  target: 'box' | 'vercel';
  reason: string;
  bucket: number | null;
  /** The page family (#1538), '' for /book and for a path no family holds. */
  family?: PageFamily | '';
}

export function parseCookies(header: string | null): Map<string, string> {
  const out = new Map<string, string>();
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    out.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
  }
  return out;
}

function share(v: string | undefined): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(100, n);
}

export function percentOf(env: Env): number {
  return share(env.PERCENT);
}

/**
 * The share of known bots sent to a box (#1314): BOT_PERCENT, 0 when unset or unparsable.
 * INCLUDE_BOTS=1 (the switch before #1314) raises it to PERCENT, as it used to send bots with
 * the readers; they are counted as bots either way.
 */
export function botPercentOf(env: Env): number {
  const bots = share(env.BOT_PERCENT);
  return env.INCLUDE_BOTS === '1' ? Math.max(bots, percentOf(env)) : bots;
}

const BINDING_NAME_RE = /^[A-Z][A-Z0-9_]*$/;

/**
 * A box's name in the counters, from its binding: `BOX_WEB2` → `web2`. Not from the origin's
 * host: both boxes' Caddy answer to the same site name (box1.sourcelibrary.org, #919 inbox
 * note 2026-11-24), so the host cannot tell them apart.
 */
export function bindingLabel(binding: string): string {
  return binding.replace(/^BOX_/, '').toLowerCase();
}

/**
 * BOX_BINDINGS as written, in order: `BINDING=origin` pairs with a valid binding name and an
 * http(s) origin, no binding or label twice (two boxes may share an origin). Pure: does not look at env's bindings (boxes()
 * does). workers/web-origin/check-config.mjs reads wrangler.toml with the same rules.
 */
export function parseBoxBindings(value: string | undefined): { binding: string; origin: string; label: string }[] {
  const out: { binding: string; origin: string; label: string }[] = [];
  for (const raw of (value ?? '').split(/[,\s]+/)) {
    if (!raw) continue;
    const i = raw.indexOf('=');
    if (i <= 0) continue;
    const binding = raw.slice(0, i);
    if (!BINDING_NAME_RE.test(binding)) continue;
    let u: URL;
    try {
      u = new URL(raw.slice(i + 1));
    } catch {
      continue;
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') continue;
    const label = bindingLabel(binding);
    if (!label || out.some((b) => b.binding === binding || b.label === label)) continue;
    out.push({ binding, origin: u.origin, label });
  }
  return out;
}

/**
 * The boxes this Worker can reach, in order: those in BOX_BINDINGS whose binding exists on
 * env and has a fetch(). A box whose binding is missing (a deploy without its
 * `[[vpc_services]]` entry) is left out, never fetched by hostname instead.
 */
export function boxes(env: Env): Box[] {
  const out: Box[] = [];
  for (const b of parseBoxBindings(env.BOX_BINDINGS)) {
    const fetcher = (env as unknown as Record<string, unknown>)[b.binding] as BoxBinding | undefined;
    if (!fetcher || typeof fetcher.fetch !== 'function') continue;
    out.push({ ...b, fetcher });
  }
  return out;
}

/**
 * The order to try the boxes in for this bucket: its own box first, then the others. The
 * buckets under `percent` are split evenly (bucket mod n would give web2 3 of 5 buckets at
 * PERCENT=5, #904 N6); a bucket at or over it (staff) falls back to bucket mod n.
 */
export function boxOrder<T>(origins: T[], bucket: number | null, percent = 100): T[] {
  const n = origins.length;
  if (n < 2) return origins.slice();
  const b = bucket ?? 0;
  const start = b < percent ? Math.min(n - 1, Math.floor((b * n) / percent)) : b % n;
  return [...origins.slice(start), ...origins.slice(0, start)];
}

export function isBot(ua: string | null): boolean {
  if (!ua || ua.length < 10) return true;
  return BOT_RE.test(ua);
}

/**
 * The part of a client address that identifies one reader: the whole IPv4 address, or the
 * /64 of an IPv6 one (privacy addresses rotate inside it). '' when there is none.
 */
export function addressKey(ip: string | null): string {
  const v = (ip ?? '').trim().toLowerCase();
  if (!v) return '';
  if (!v.includes(':')) return /^\d{1,3}(\.\d{1,3}){3}$/.test(v) ? v : '';
  const [head, tail = ''] = v.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  if (!v.includes('::') && h.length !== 8) return '';
  const full = [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  return full.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

/**
 * The reader's bucket, 0–99: HMAC-SHA256(BOX_SECRET, address key), so it is the same on
 * every request from one address, cannot be predicted without the secret, and cannot be
 * chosen by the client (CF-Connecting-IP is written by Cloudflare). null without an address
 * or a secret: that reader stays on Vercel.
 */
export async function bucketFor(request: Request, env: Env): Promise<number | null> {
  const key = addressKey(request.headers.get('cf-connecting-ip'));
  if (!key || !env.BOX_SECRET) return null;
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey('raw', enc.encode(env.BOX_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(`sl-web-origin-bucket:${key}`)));
  return (((mac[0] << 24) | (mac[1] << 16) | (mac[2] << 8) | mac[3]) >>> 0) % 100;
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/**
 * The locale prefixes that own a book twin (`/es/book/<id>`, #1315): PREFIXED_LOCALES in
 * src/lib/locale-path.ts, copied so the Worker bundles nothing from the app. A test fails when
 * the two differ, and when a prefix here has no route in wrangler.toml or no path in the
 * Caddyfile.
 */
export const LOCALE_PREFIXES = ['es', 'la', 'nl', 'zh'] as const;

/**
 * A localized book page a box may serve (#1315): exactly the twin shapes that exist under
 * `src/app/<locale>/book/` (BOOK_PATTERNS in src/lib/locale-path.ts): the landing page
 * `/<loc>/book/<id>`, a reader page `/<loc>/book/<id>/page/<pageId>` and the
 * `/<loc>/book/<id>/page-number/<n>` redirect. Nothing else under a locale prefix: a shape no
 * route serves would only cost a box 404 and then Vercel's, and the twins' link-preview cards
 * (`…/opengraph-image`) stay on Vercel as the English ones do (#1254).
 */
const LOCALE_BOOK_RE = new RegExp(`^/(?:${LOCALE_PREFIXES.join('|')})/book/[^/]+(?:/page/[^/]+|/page-number/[^/]+)?$`);

export function isLocaleBookPath(pathname: string): boolean {
  return LOCALE_BOOK_RE.test(pathname);
}

/** A path the Worker may send to a box: `/book`, `/book/*`, or a localized book twin (isLocaleBookPath()). */
export function isReaderPath(pathname: string): boolean {
  return pathname === '/book' || pathname.startsWith('/book/') || isLocaleBookPath(pathname);
}

// ── API slice (#1539) ───────────────────────────────────────────────────────

/** The API routes a box may answer (#1539 comment 2): GET, read only, no sign-in. Exact paths. */
export const API_SLICE_PATHS = [
  '/api/likes',
  '/api/presence/count',
  '/api/prompts',
  '/api/analytics/stats',
  '/api/access',
  '/api/gallery/stats',
  '/api/gallery/collections',
] as const;
/** `/api/books/<id>` (the book, no sub-path: /text and /pages are metered per key) and `/api/gallery/image/<id>`. */
const API_SLICE_RE = /^\/api\/(?:books|gallery\/image)\/[^/]+$/;

export function isApiSlicePath(pathname: string): boolean {
  return (API_SLICE_PATHS as readonly string[]).includes(pathname) || API_SLICE_RE.test(pathname);
}

/** Any /api path. The Worker's API routes are wider than the slice (`/api/books/*`); the rest pass to Vercel. */
export function isApiPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/');
}

/** API_PERCENT as a number, 0–100; `staff` and anything unparsable are 0. */
export function apiPercentOf(env: Env): number {
  return share(env.API_PERCENT);
}

/**
 * Which origin an API call goes to, and why (#1539). Pure. Stricter than decide(): a request with an
 * Authorization header stays on Vercel (`key`), because checking a key writes `api_keys`, which the
 * box's database user may not; so does any bot, whatever BOT_PERCENT says. Staff reach a box only
 * once API_PERCENT is `staff` or above 0, so the default sends nobody.
 */
export function decideApi(request: Request, env: Env, bucket: number | null): Decision {
  const base = { bucket };
  const vercel = (reason: string): Decision => ({ target: 'vercel', reason, ...base });
  const mode = (env.API_PERCENT ?? '').trim().toLowerCase();
  const percent = apiPercentOf(env);
  if (mode !== 'staff' && percent === 0) return vercel('api_off');
  if (boxes(env).length === 0 || !env.BOX_SECRET) return vercel('unconfigured');
  const url = new URL(request.url);
  if (url.hostname !== APEX_HOST) return vercel('host');
  if (request.method !== 'GET') return vercel('method');
  if (!isApiSlicePath(url.pathname)) return vercel('path');
  if (request.headers.has('authorization')) return vercel('key');
  const cookies = parseCookies(request.headers.get('cookie'));
  for (const name of cookies.keys()) if (SESSION_COOKIE_RE.test(name)) return vercel('session');
  const staff = cookies.get(STAFF_COOKIE);
  if (staff && env.STAFF_TOKEN && timingSafeEqual(staff, env.STAFF_TOKEN)) return { target: 'box', reason: 'staff', ...base };
  if (mode === 'staff') return vercel('api_staff_only');
  if (isBot(request.headers.get('user-agent'))) return vercel('bot');
  if (bucket === null) return vercel('no_address');
  if (bucket < percent) return { target: 'box', reason: 'bucket', ...base };
  return vercel('bucket');
}

// ── Image slice (#1561) ─────────────────────────────────────────────────────

/** The image route a box may answer. Exact path: `/api/crop-image` and `/api/iiif` stay on Vercel. */
export const IMAGE_PATH = '/api/image';
/**
 * The one source host a box may fetch from: its write guard (infrastructure/web-box/guard.cjs IMAGE_HOSTS) allows
 * this name and no other outside host. A call whose `url` is on any other provider stays on Vercel (`source`).
 */
export const IMAGE_SOURCE_HOST = 'images.sourcelibrary.org';
/**
 * READING_MAX_PX in src/lib/image-gate.ts (a test keeps them equal). Above it the route answers `private,
 * no-store`, so such a call goes to a box over its own binding and never takes the shared copy.
 */
export const IMAGE_READING_MAX_PX = 1600;

/** IMAGE_PERCENT as a number, 0–100; `staff` and anything unparsable are 0. */
export function imagePercentOf(env: Env): number {
  return share(env.IMAGE_PERCENT);
}

/** The width `/api/image` reads from `w` (its own parse: 400 when absent or not a positive number). */
export function imageWidth(url: URL): number {
  const n = parseInt(url.searchParams.get('w') || '400', 10);
  return Number.isFinite(n) && n > 0 ? n : 400;
}

/**
 * Which origin an `/api/image` call goes to, and why (#1561). Pure. decideApi()'s rules (anonymous, key-less,
 * non-bot GETs on the apex), plus three of its own: the source must be https on IMAGE_SOURCE_HOST exactly
 * (`source`: a box may fetch nothing else); a signed internal call (`itk`) stays on Vercel (`signed`: the box
 * holds no production signing secret, so it would budget our own exports as an anonymous script); so does
 * `clean` (it needs a key). Staff reach a box only once IMAGE_PERCENT is `staff` or above 0.
 */
export function decideImage(request: Request, env: Env, bucket: number | null): Decision {
  const base = { bucket };
  const vercel = (reason: string): Decision => ({ target: 'vercel', reason, ...base });
  const mode = (env.IMAGE_PERCENT ?? '').trim().toLowerCase();
  const percent = imagePercentOf(env);
  if (mode !== 'staff' && percent === 0) return vercel('image_off');
  if (boxes(env).length === 0 || !env.BOX_SECRET) return vercel('unconfigured');
  const url = new URL(request.url);
  if (url.hostname !== APEX_HOST) return vercel('host');
  if (request.method !== 'GET') return vercel('method');
  if (url.pathname !== IMAGE_PATH) return vercel('path');
  if (request.headers.has('authorization')) return vercel('key');
  const cookies = parseCookies(request.headers.get('cookie'));
  for (const name of cookies.keys()) if (SESSION_COOKIE_RE.test(name)) return vercel('session');
  if (url.searchParams.has('itk')) return vercel('signed');
  if (url.searchParams.has('clean')) return vercel('clean');
  let source: URL | null = null;
  try {
    source = new URL(url.searchParams.get('url') ?? '');
  } catch {
    source = null;
  }
  if (
    !source || source.protocol !== 'https:' || source.hostname !== IMAGE_SOURCE_HOST ||
    source.port !== '' || source.username !== '' || source.password !== ''
  ) return vercel('source');
  const staff = cookies.get(STAFF_COOKIE);
  if (staff && env.STAFF_TOKEN && timingSafeEqual(staff, env.STAFF_TOKEN)) return { target: 'box', reason: 'staff', ...base };
  if (mode === 'staff') return vercel('image_staff_only');
  if (isBot(request.headers.get('user-agent'))) return vercel('bot');
  if (bucket === null) return vercel('no_address');
  if (bucket < percent) return { target: 'box', reason: 'bucket', ...base };
  return vercel('bucket');
}

/**
 * Why this image call does not take the shared copy ('' when it does): `shared_off`, `shared_staff_only` (as
 * sharedNotUsedWhy()), `off` (BOX_EDGE_CACHE=0), `wide` (above reading size: answered `private, no-store`, so
 * never kept), `shared_breaker`. sharedNotUsedWhy() itself is for pages: it refuses every path that is not one.
 * decideImage() has already kept keys and sessions off the box.
 */
export function imageSharedNotUsedWhy(request: Request, env: Env, reason: string): string {
  const mode = (env.BOX_SHARED ?? '').trim().toLowerCase();
  if ((mode !== '1' && mode !== 'staff') || !sharedOrigin(env)) return 'shared_off';
  if (mode === 'staff' && reason !== 'staff') return 'shared_staff_only';
  if (env.BOX_EDGE_CACHE === '0') return 'off';
  if (imageWidth(new URL(request.url)) > IMAGE_READING_MAX_PX) return 'wide';
  if (breakerOpen(SHARED_IMAGE_KEY)) return 'shared_breaker';
  return '';
}

/** Header time for a box's image answer: IMAGE_BOX_TIMEOUT_MS, 4 s by default. */
export function imageTimeoutMs(env: Env): number {
  return ms(env.IMAGE_BOX_TIMEOUT_MS, DEFAULT_IMAGE_TIMEOUT_MS);
}

/** The shared copy's TTL for a box image: IMAGE_EDGE_TTL_S, a day by default. */
export function imageEdgeTtl(env: Env): number {
  const n = Number(env.IMAGE_EDGE_TTL_S);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_IMAGE_EDGE_TTL_S;
}

// ── Page families: the pages that are not book pages (#1538) ─────────────────

/**
 * The page families outside /book a box may serve (#1538), each with its own share in
 * FAMILY_PERCENT (default 0: Vercel answers them untouched). Each was checked box against Vercel
 * on 20 real addresses before it was listed here (#1538, comment "1. The table").
 */
export const PAGE_FAMILIES = [
  'home', 'collections', 'gallery', 'artwork', 'articles', 'encyclopedia', 'authors', 'library', 'works', 'search', 'about', 'give',
] as const;
export type PageFamily = (typeof PAGE_FAMILIES)[number];

/** `(?:/<anything>)?`: the path itself or any path below it. */
const SUB = '(?:/[^/]+)*';
/** The editorial pages, by exact path (`about` family). Not /how-it-works: a box answers it 500 (#1538 table). */
const EDITORIAL = [
  'ai-partners', 'for-researchers', 'privacy', 'terms', 'licensing', 'dmca', 'sponsors', 'developers', 'brand', 'connect',
  'identify', 'curated', 'volunteers', 'librarian', 'support', 'contribute', 'quality', 'updates', 'lists',
];

/**
 * Each family's paths. Left out on purpose, so they stay on Vercel whatever the shares say:
 * /how-it-works (500 on a box: its page search times out there), /search/text (it writes the
 * search log, which the box's database user may not), /gallery/review and /gallery/curate (curator
 * tools), the librarian's rooms and threads, every file (a dot in the last segment: favicon,
 * robots.txt, sitemaps), every link-preview card, and everything not listed (auth, account, admin,
 * api, embed, review, tenant routes, …).
 */
const FAMILY_RES: [PageFamily, RegExp][] = [
  ['home', /^\/(?:es|la|nl|zh)?$/],
  ['collections', new RegExp(`^(?:/es|/zh)?/collections${SUB}$`)],
  ['gallery', new RegExp(`^/gallery(?!/review(?:/|$)|/curate(?:/|$))${SUB}$`)],
  ['artwork', new RegExp(`^/(?:artwork${SUB}|artist/[^/]+)$`)],
  ['articles', new RegExp(`^(?:/articles|/es/articles|/es/blog)${SUB}$`)],
  ['encyclopedia', new RegExp(`^/encyclopedia${SUB}$`)],
  ['authors', /^\/author\/[^/]+$/],
  ['library', new RegExp(`^/(?:library|browse${SUB}|explore${SUB})$`)],
  ['works', /^\/(?:works|work\/[^/]+(?:\/compare)?)$/],
  ['search', /^(?:\/es|\/la|\/zh)?\/search$/],
  [
    'about',
    new RegExp(
      `^(?:(?:/es|/la|/nl|/zh)?/about${SUB}|/(?:${EDITORIAL.join('|')})|/quality/[^/]+|/updates${SUB}|/lists/[^/]+|/contribute/[^/]+|/support/business|/developers/pipeline|/es/support|/es/librarian|/zh/librarian)$`,
    ),
  ],
  ['give', /^\/(?:give|pledge)$/],
];

/**
 * The family of a path a box may serve outside /book, or null (#1538). Never a file (a dot in
 * the last segment), a link-preview card, a path with an empty segment or a trailing slash (Next
 * answers those with its own redirect, which Vercel gives as well), or a /book path (isReaderPath()).
 */
export function pageFamily(pathname: string): PageFamily | null {
  if (pathname !== '/' && (pathname.endsWith('/') || pathname.includes('//'))) return null;
  if ((pathname.split('/').pop() ?? '').includes('.')) return null;
  if (/\/(?:opengraph|twitter)-image(?:-[a-z0-9]+)?(?:\/|$)/i.test(pathname)) return null;
  if (isReaderPath(pathname)) return null;
  for (const [family, re] of FAMILY_RES) if (re.test(pathname)) return family;
  return null;
}

/** A page the Worker may send to a box: a reader path, or a page in a family (pageFamily()). */
export function isBoxPagePath(pathname: string): boolean {
  return isReaderPath(pathname) || pageFamily(pathname) !== null;
}

/** One family's setting: a share 0–100, or `staff` (staff requests only). */
export interface FamilyShare {
  percent: number;
  staff: boolean;
}

/**
 * FAMILY_PERCENT / FAMILY_BOT_PERCENT as written: `family=value` pairs, comma- or space-separated,
 * value a number 0–100 or `staff`; `all=value` sets every family a pair does not name. Unknown
 * families and unreadable values are ignored, so a typo sends nobody. Empty (the default): 0 for all.
 */
export function parseFamilyShares(value: string | undefined): Map<PageFamily, FamilyShare> {
  const named = new Map<string, FamilyShare>();
  for (const raw of (value ?? '').split(/[,\s]+/)) {
    const i = raw.indexOf('=');
    if (i <= 0) continue;
    const name = raw.slice(0, i).trim().toLowerCase();
    const v = raw.slice(i + 1).trim().toLowerCase();
    if (name !== 'all' && !(PAGE_FAMILIES as readonly string[]).includes(name)) continue;
    if (v === 'staff') named.set(name, { percent: 0, staff: true });
    else if (/^\d+(?:\.\d+)?$/.test(v)) named.set(name, { percent: share(v), staff: false });
  }
  const out = new Map<PageFamily, FamilyShare>();
  for (const f of PAGE_FAMILIES) out.set(f, named.get(f) ?? named.get('all') ?? { percent: 0, staff: false });
  return out;
}

/** The share of readers of `family` sent to a box (FAMILY_PERCENT), 0 by default. */
export function familyPercentOf(env: Env, family: PageFamily): FamilyShare {
  return parseFamilyShares(env.FAMILY_PERCENT).get(family)!;
}

/** The share of known bots on `family` pages sent to a box (FAMILY_BOT_PERCENT), 0 by default; never `staff`. */
export function familyBotPercentOf(env: Env, family: PageFamily): number {
  return parseFamilyShares(env.FAMILY_BOT_PERCENT).get(family)!.percent;
}

/**
 * The family pages `next.config.ts` gives a public edge rule (`CDN-Cache-Control: public,
 * max-age=86400`, sent only without the RSC header): the only family pages that may take the
 * shared copy (#1538 step 2). Every other family page (the homepage, /give and /pledge, which
 * differ by country, search, works, the translated pages, the editorial pages with no rule) is
 * rendered by a box on every visit and never kept at the edge. `/gallery` with a `q` query is not
 * public (next.config.ts `missing: q`, #8161), and the archived and draft pages of
 * src/lib/page-status.ts are private. tests/unit/web-origin-page-families.test.ts runs
 * next.config.ts's own rules over every family and fails when this differs.
 */
const PUBLIC_CDN_RE = new RegExp(
  `^(?:/collections${SUB}|/library|/author${SUB}|/browse${SUB}|/encyclopedia${SUB}|/gallery${SUB}|/explore${SUB}|/libraries${SUB}|/languages${SUB}|/artwork${SUB}|/(?:privacy|terms|dmca|support|sponsors|developers|contribute|beta)|/about${SUB}|/articles${SUB})$`,
);
/** src/lib/page-status.ts PAGE_STATUS keys (private, no-store); a test holds the two equal. */
export const PAGE_STATUS_PATHS = ['/about/previous'] as const;

export function publicCdnPath(url: string | URL): boolean {
  const u = new URL(String(url));
  if (!PUBLIC_CDN_RE.test(u.pathname)) return false;
  if ((PAGE_STATUS_PATHS as readonly string[]).includes(u.pathname)) return false;
  if (/^\/gallery(?:\/|$)/.test(u.pathname) && u.searchParams.has('q')) return false;
  return true;
}

export function isBoxAssetPath(pathname: string): boolean {
  return pathname.startsWith('/_box/');
}

/**
 * `/book/<id>/read` and below: whole-book reading, metered by session and by a budget the
 * box cannot write (#904 item 1). Never sent to a box until metering parity is proven.
 */
export function isWholeBookPath(pathname: string): boolean {
  return /^\/book\/[^/]+\/read(?:\/|$)/.test(pathname);
}

/**
 * A link-preview card under /book: `/book/<id>/opengraph-image`, `/book/<id>/page/<p>/opengraph-image`
 * (and `twitter-image`, and Next's `-<hash>` or `/<id>` forms). Never sent to a box (#1254): the card
 * fetches its cover and scan, which for a third of live books sit on another library's host, and the box's
 * write guard refuses every outside host, so the render fails, Caddy answers 502 and the Vercel fallback
 * served every card anyway, after about ten error lines per box. Until a box can draw the card itself
 * (owed before Vercel goes, #834), it goes to Vercel untouched, as `/read` does.
 */
export function isCardPath(pathname: string): boolean {
  return /^\/book\/.*\/(?:opengraph|twitter)-image(?:-[a-z0-9]+)?(?:\/[^/]*)?$/i.test(pathname);
}

/** Which origin a /book request goes to, and why. Pure: no I/O; the bucket comes from bucketFor(). */
export function decide(request: Request, env: Env, bucket: number | null): Decision {
  const cookies = parseCookies(request.headers.get('cookie'));
  const base = { bucket };
  const vercel = (reason: string): Decision => ({ target: 'vercel', reason, ...base });

  if (boxes(env).length === 0 || !env.BOX_SECRET) return vercel('unconfigured');
  const url = new URL(request.url);
  // Routes are on the apex only; a tenant host reaching here is a misrouted request and
  // stays on Vercel, where the tenant lockdown lives (tenant-lockdown.md).
  if (url.hostname !== APEX_HOST) return vercel('host');
  if (request.method !== 'GET') return vercel('method');
  const family = pageFamily(url.pathname);
  if (family) return decideFamily(request, env, bucket, family, cookies);
  if (!isReaderPath(url.pathname)) return vercel('path');
  if (isWholeBookPath(url.pathname)) return vercel('read');
  if (isCardPath(url.pathname)) return vercel('card');
  for (const name of cookies.keys()) if (SESSION_COOKIE_RE.test(name)) return vercel('session');

  // The localized twins have their own switch (#1315), so they can start staff-only while /book
  // keeps its PERCENT: `0` or unset, none; `staff`, staff only; `1`, as /book.
  const twin = isLocaleBookPath(url.pathname);
  const twinMode = (env.BOX_LOCALE_TWINS ?? '').trim().toLowerCase();
  if (twin && twinMode !== '1' && twinMode !== 'staff') return vercel('locale_off');

  const staff = cookies.get(STAFF_COOKIE);
  if (staff && env.STAFF_TOKEN && timingSafeEqual(staff, env.STAFF_TOKEN)) {
    return { target: 'box', reason: 'staff', ...base };
  }
  if (twin && twinMode === 'staff') return vercel('locale_staff_only');
  // A bot has its own share (#1314): never PERCENT's. Same bucket, so one crawler address stays
  // on one origin. Who `bot` on both sides: a box answer, and the Vercel-path sample.
  if (isBot(request.headers.get('user-agent'))) {
    if (bucket !== null && bucket < botPercentOf(env)) return { target: 'box', reason: 'bot', ...base };
    return vercel('bot');
  }
  if (bucket === null) return vercel('no_address');
  if (bucket < percentOf(env)) return { target: 'box', reason: 'bucket', ...base };
  return vercel('bucket');
}

/**
 * A family page (#1538), after decide() has checked the boxes, the host and the method: as /book
 * (no session, staff by cookie, bots on their own share, readers by bucket), with the family's own
 * share from FAMILY_PERCENT / FAMILY_BOT_PERCENT. Share 0 (the default) answers `family_off` before
 * the staff cookie is read, so at 0 nobody, staff included, is sent: a family's paths are not in
 * the boxes' Caddy until its config is applied, and staff must not be the first to find that out.
 */
function decideFamily(request: Request, env: Env, bucket: number | null, family: PageFamily, cookies: Map<string, string>): Decision {
  const base = { bucket, family };
  const vercel = (reason: string): Decision => ({ target: 'vercel', reason, ...base });
  for (const name of cookies.keys()) if (SESSION_COOKIE_RE.test(name)) return vercel('session');
  const readers = familyPercentOf(env, family);
  const bots = familyBotPercentOf(env, family);
  if (readers.percent <= 0 && !readers.staff && bots <= 0) return vercel('family_off');
  const staff = cookies.get(STAFF_COOKIE);
  if (staff && env.STAFF_TOKEN && timingSafeEqual(staff, env.STAFF_TOKEN)) return { target: 'box', reason: 'staff', ...base };
  if (isBot(request.headers.get('user-agent'))) {
    if (bucket !== null && bucket < bots) return { target: 'box', reason: 'bot', ...base };
    return vercel('bot');
  }
  if (readers.staff) return vercel('family_staff_only');
  if (readers.percent <= 0) return vercel('family_off');
  if (bucket === null) return vercel('no_address');
  if (bucket < readers.percent) return { target: 'box', reason: 'bucket', ...base };
  return vercel('bucket');
}

/** The share a box request's bucket was drawn under, for boxOrder(): the family's, BOT_PERCENT, or PERCENT. */
export function shareFor(env: Env, decision: Decision): number {
  const bot = decision.reason === 'bot';
  if (decision.family) return bot ? familyBotPercentOf(env, decision.family) : familyPercentOf(env, decision.family).percent;
  return bot ? botPercentOf(env) : percentOf(env);
}

// ── Edge cache ──────────────────────────────────────────────────────────────

/** The edge-cache key of a box page: one key for every box, never the Vercel copy's key. */
export function boxCacheKey(url: string | URL): string {
  return `${CACHE_HOST}${BOX_CACHE_PREFIX}${keyedPath(url)}`;
}

/** Path and query as a cache key holds them: tracking parameters left out (#904 N5). */
function keyedPath(url: string | URL): string {
  const u = new URL(String(url));
  for (const k of [...u.searchParams.keys()]) if (TRACKING_PARAM_RE.test(k)) u.searchParams.delete(k);
  return `${u.pathname}${u.search}`;
}

/**
 * May this request be answered from, or stored in, the edge cache? Only plain HTML
 * navigations: an RSC payload (header or `_rsc` query) must never be cached under a page's
 * key (next.config.ts sends no-store for those), and a session cookie never gets here
 * (decide() sends it to Vercel) but is checked again so this stands on its own.
 */
export function cacheableRequest(request: Request, env: Env): boolean {
  return requestNotStoredWhy(request, env) === '';
}

/**
 * Why this request may not use the edge cache ('' when it may): `off` (BOX_EDGE_CACHE=0),
 * `method`, `path` (another host, or not a box page path), `not_public` (a family page next.config.ts
 * gives no public edge rule, publicCdnPath(), #1538), `rsc` (an RSC payload or router request),
 * `auth` (an Authorization header), `session` (a session cookie). Counted as blob9.
 */
export function requestNotStoredWhy(request: Request, env: Env): string {
  if (env.BOX_EDGE_CACHE === '0') return 'off';
  if (request.method !== 'GET') return 'method';
  const url = new URL(request.url);
  if (url.hostname !== APEX_HOST || !isBoxPagePath(url.pathname)) return 'path';
  // A family page is kept at the edge only where next.config.ts already lets Vercel's copy be kept (#1538).
  if (!isReaderPath(url.pathname) && !publicCdnPath(url)) return 'not_public';
  if (url.searchParams.has('_rsc')) return 'rsc';
  for (const h of ['rsc', 'next-router-state-tree', 'next-router-prefetch', 'next-router-segment-prefetch']) {
    if (request.headers.has(h)) return 'rsc';
  }
  if (request.headers.has('authorization')) return 'auth';
  for (const name of parseCookies(request.headers.get('cookie')).keys()) {
    if (SESSION_COOKIE_RE.test(name)) return 'session';
  }
  return '';
}

/**
 * Seconds the edge may keep this box answer, from the box's `Cloudflare-CDN-Cache-Control`
 * if it sends one (Cloudflare itself reads only that header when both are present, #904 N3,
 * https://developers.cloudflare.com/cache/concepts/cdn-cache-control/), else its
 * `CDN-Cache-Control` (the same next.config.ts rule Vercel's copy is cached by), capped at
 * EDGE_TTL_MAX_S; 0 for "do not store". Refuses any answer that sets a cookie, is not a
 * 200 or a permanent redirect to this site, or says private / no-store / no-cache.
 */
export function edgeTtl(res: Response, env: Env = {}): number {
  if (answerNotStoredWhy(res)) return 0;
  const ttl = cdnMaxAge(res);
  const cap = Number(env.EDGE_TTL_MAX_S);
  return Math.min(ttl, Number.isFinite(cap) && cap > 0 ? cap : DEFAULT_EDGE_TTL_MAX_S);
}

/** The max-age the edge rule gives, 0 when it is missing or says the edge must not keep it. */
function cdnMaxAge(res: Response): number {
  const cdn = (res.headers.get('cloudflare-cdn-cache-control') ?? res.headers.get('cdn-cache-control') ?? '').toLowerCase();
  if (!cdn) return 0;
  const parts = cdn.split(',').map((s) => s.trim());
  if (!parts.includes('public')) return 0;
  if (parts.some((p) => p === 'private' || p === 'no-store' || p === 'no-cache' || p.startsWith('private='))) return 0;
  const m = parts.map((p) => /^(?:s-maxage|max-age)=(\d+)$/.exec(p)).find(Boolean);
  const ttl = m ? Number(m[1]) : 0;
  return Number.isFinite(ttl) && ttl > 0 ? ttl : 0;
}

/**
 * A redirect Location the edge may keep: a path on this site ("/book/x", never "//host"), or
 * an absolute https URL on the apex. Anything else (a box's own host, a tenant, another site)
 * is passed on to the reader but never stored, so a stored redirect cannot send a later
 * reader anywhere a Vercel redirect would not.
 */
export function onSiteLocation(location: string | null): boolean {
  if (!location) return false;
  if (location.startsWith('/')) return !location.startsWith('//') && !location.startsWith('/\\');
  try {
    const u = new URL(location);
    return u.protocol === 'https:' && u.hostname === APEX_HOST && !u.port && !u.username && !u.password;
  } catch {
    return false;
  }
}

/**
 * Why this box answer may not be stored ('' when it may): `status_<n>` (not a 200, 301 or
 * 308; a 302/307 is temporary by definition), `location` (a redirect off this site),
 * `set_cookie`, `cdn_cc` (no public max-age in the edge rule). Counted as blob9.
 */
export function answerNotStoredWhy(res: Response): string {
  const s = res.status;
  if (s !== 200 && s !== 301 && s !== 308) return `status_${s}`;
  if (s !== 200 && !onSiteLocation(res.headers.get('location'))) return 'location';
  if (res.headers.has('set-cookie')) return 'set_cookie';
  if (cdnMaxAge(res) <= 0) return 'cdn_cc';
  return '';
}

/** The copy that goes into the cache: the box's answer with a TTL the Cache API obeys. */
function storedCopy(res: Response, ttl: number): Response {
  const copy = new Response(res.body, res);
  copy.headers.set(STORED_CC, res.headers.get('cache-control') ?? '');
  copy.headers.set('Cache-Control', `public, max-age=${ttl}`);
  copy.headers.delete('cdn-cache-control');
  copy.headers.delete('cloudflare-cdn-cache-control');
  copy.headers.delete('set-cookie');
  return copy;
}

/** A stored copy, turned back into what the box sent (its own Cache-Control for the browser). */
function fromStored(res: Response): Response {
  const out = new Response(res.body, res);
  const cc = out.headers.get(STORED_CC);
  out.headers.delete(STORED_CC);
  if (cc) out.headers.set('Cache-Control', cc);
  else out.headers.delete('Cache-Control');
  // A cached answer must never set a cookie, whatever went in.
  out.headers.delete('set-cookie');
  return out;
}

// ── Edge cache for the box build's static files (#928) ──────────────────────

/** The box build's hashed static files: the only /_box path the edge keeps. */
export const BOX_STATIC_PREFIX = '/_box/_next/static/';

/**
 * The edge-cache key of a box static file: its own URL, query included. The file name carries
 * a content hash (Next's build), so one URL is one content on every box and in every release;
 * it needs no prefix of ours, because nothing else (Vercel, a page) ever answers a `/_box` URL,
 * and a purge by URL of the file is a purge of this key. It never begins with BOX_CACHE_PREFIX.
 */
export function boxAssetCacheKey(url: string | URL): string {
  const u = new URL(String(url));
  return `${CACHE_HOST}${u.pathname}${u.search}`;
}

/**
 * May this asset request be answered from, or stored in, the edge cache? A GET for a file
 * under BOX_STATIC_PREFIX on the apex, without a Range header (a stored whole file must not
 * answer a range, and a 206 is never stored), unless BOX_EDGE_CACHE=0.
 */
export function cacheableAssetRequest(request: Request, env: Env): boolean {
  if (env.BOX_EDGE_CACHE === '0') return false;
  if (request.method !== 'GET') return false;
  const url = new URL(request.url);
  if (url.hostname !== APEX_HOST || !url.pathname.startsWith(BOX_STATIC_PREFIX)) return false;
  return !request.headers.has('range');
}

/**
 * May this box answer for a static file be stored? Only a 200 proven to be the box's own
 * (`X-SL-Origin: box`, the check fetchBox() already made, repeated so this stands alone),
 * that sets no cookie and says `public` + `immutable` with a max-age (what Next sends for
 * /_next/static). Never a 404 (a box that has not built the release yet answers 404 for a
 * file the other box has), a 304, or anything from a box that failed.
 */
export function storableAsset(res: Response): boolean {
  if (res.status !== 200) return false;
  if ((res.headers.get('x-sl-origin') ?? '').toLowerCase() !== 'box') return false;
  if (res.headers.has('set-cookie')) return false;
  const parts = (res.headers.get('cache-control') ?? '').toLowerCase().split(',').map((s) => s.trim());
  if (!parts.includes('public') || !parts.includes('immutable')) return false;
  if (parts.some((p) => p === 'private' || p === 'no-store' || p === 'no-cache')) return false;
  const m = parts.map((p) => /^max-age=(\d+)$/.exec(p)).find(Boolean);
  return !!m && Number(m[1]) > 0;
}

/**
 * The copy that goes into the cache: the box's answer as sent (its Content-Type and its
 * `public, max-age=31536000, immutable`, which the Cache API also keeps it by), no cookie.
 */
function storedAsset(res: Response): Response {
  const copy = new Response(res.body, res);
  copy.headers.delete('set-cookie');
  copy.headers.delete('cdn-cache-control');
  copy.headers.delete('cloudflare-cdn-cache-control');
  return copy;
}

// ── The shared copy: one zone-cache copy for every data centre (#1111) ──────

/** The box label of an answer that came through the shared name, in the counters and errors. */
export const SHARED_LABEL = 'shared';
/**
 * The shared name's breaker key for images (#1561): its own, so an image path that fails (a box whose Caddy has no
 * @image block yet) cannot take the shared copy away from pages. The counters still name it `shared`.
 */
export const SHARED_IMAGE_KEY = 'shared_image';
/** A box's breaker key for images (#1561): `BOX_WEB2:image`, apart from its pages' `BOX_WEB2`. */
export function imageBreakerKey(binding: string): string {
  return `${binding}:image`;
}

/**
 * BOX_SHARED_ORIGIN as an origin, or null: https, no port, credentials or path, on a subdomain
 * of the apex and never the apex itself (the Worker's own routes are there: a fetch to it would
 * run this Worker again).
 */
export function sharedOrigin(env: Env): string | null {
  let u: URL;
  try {
    u = new URL(env.BOX_SHARED_ORIGIN ?? '');
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.port || u.username || u.password) return null;
  if (u.pathname !== '/' || u.search || u.hash) return null;
  if (u.hostname === APEX_HOST || !u.hostname.endsWith(`.${APEX_HOST}`)) return null;
  return u.origin;
}

/**
 * The `/book` routes next.config.ts gives `CDN-Cache-Control: private, no-store`: the editor
 * previews and the whole-book reader (which decide() never sends to a box). The shared path's
 * status TTL would override that header, so these never take it; the Cache API path, which
 * reads the header, still handles them. tests/unit/web-origin-worker.test.ts reads every
 * private `/book` rule in next.config.ts and fails if one is not matched here.
 */
export function privateBoxPath(pathname: string): boolean {
  return (
    /^\/book\/[^/]+\/(?:preview|read)(?:\/|$)/.test(pathname) ||
    /^\/book\/[^/]+\/page\/[^/]+\/preview(?:\/|$)/.test(pathname)
  );
}

/**
 * Why this request does not take the shared path ('' when it does): `shared_off` (BOX_SHARED
 * off or no valid BOX_SHARED_ORIGIN), `shared_staff_only` (BOX_SHARED=staff and not staff),
 * any requestNotStoredWhy() reason (rsc, session, auth, method, path, off), `private_path`,
 * `extension` (a dot in the last path segment: Cloudflare keeps such a URL for a direct client
 * too, ahead of the box's secret check), `shared_breaker` (it failed BREAKER_FAILURES times
 * in a row in this isolate).
 */
export function sharedNotUsedWhy(request: Request, env: Env, reason: string): string {
  const mode = (env.BOX_SHARED ?? '').trim().toLowerCase();
  if ((mode !== '1' && mode !== 'staff') || !sharedOrigin(env)) return 'shared_off';
  if (mode === 'staff' && reason !== 'staff') return 'shared_staff_only';
  // A crawler's answer may differ from a reader's on the same URL (#1109's 301, no-store), and the
  // status TTL here would keep it for every reader (#1314). Bots never take the shared copy.
  if (reason === 'bot') return 'bot';
  const why = requestNotStoredWhy(request, env);
  if (why) return why;
  const path = new URL(request.url).pathname;
  if (privateBoxPath(path)) return 'private_path';
  if ((path.split('/').pop() ?? '').includes('.')) return 'extension';
  if (breakerOpen(SHARED_LABEL)) return 'shared_breaker';
  return '';
}

/** The URL of a page's shared copy: the shared origin, the page's path and query, no tracking parameters. */
export function sharedUrl(url: string | URL, origin: string): string {
  return `${origin}${keyedPath(url)}`;
}

/**
 * The request the shared name receives: what a box gets (secret, client identity, operator
 * pass dropped), without the reader's cookies or Authorization (the copy serves every reader).
 */
export function sharedRequest(request: Request, env: Env, origin: string): Request {
  const viaBox = boxRequest(request, env, origin);
  const headers = new Headers(viaBox.headers);
  headers.delete('cookie');
  headers.delete('authorization');
  return new Request(sharedUrl(request.url, origin), { method: 'GET', headers, redirect: 'manual' });
}

/**
 * The cf options of the shared fetch: kept by the zone cache (cacheEverything; Tiered Cache
 * then holds one copy for every data centre), 200 / 301 / 308 for `ttl` seconds, every other
 * status never (a negative TTL: "instructs Cloudflare not to cache at all").
 */
export function sharedCf(ttl: number): { cacheEverything: true; cacheTtlByStatus: Record<string, number> } {
  return {
    cacheEverything: true,
    cacheTtlByStatus: { '100-199': -1, '200': ttl, '201-299': -1, '300': -1, '301': ttl, '302-307': -1, '308': ttl, '309-599': -1 },
  };
}

/** The shared copy's TTL: EDGE_TTL_MAX_S (600 by default). The box's own rule for /book is a day. */
export function sharedTtl(env: Env): number {
  const cap = Number(env.EDGE_TTL_MAX_S);
  return Number.isFinite(cap) && cap > 0 ? Math.floor(cap) : DEFAULT_EDGE_TTL_MAX_S;
}

/** The zone cache's word on a shared answer: `hit` (HIT, STALE, UPDATING, REVALIDATED), `miss` (MISS, EXPIRED), else `bypass`. */
export function sharedCacheState(res: Response): { state: CacheState; status: string } {
  const status = (res.headers.get('cf-cache-status') ?? '').trim().toLowerCase();
  if (['hit', 'stale', 'updating', 'revalidated'].includes(status)) return { state: 'hit', status };
  if (status === 'miss' || status === 'expired') return { state: 'miss', status };
  return { state: 'bypass', status: status || 'none' };
}

function defaultCache(): EdgeCache | null {
  const c = (globalThis as unknown as { caches?: { default?: EdgeCache } }).caches;
  return c?.default ?? null;
}

// ── The crawlers' copy of a book's front page (#1717) ───────────────────────

/** Prefix of the crawlers' copy's key. Under /_box, so no real page has it, and apart from the readers' keys. */
export const CRAWLER_COPY_PREFIX = '/_box/crawler-cache';

/**
 * The search crawlers that may share a copy, by the name each sends. Three things must hold for a name
 * here, and tests/unit/web-origin-crawler-copy.test.ts holds each: isBot() names it (else it is a reader);
 * src/lib/html-limited-bots.ts names it, so a box renders its page one way, metadata in <head>, whichever
 * of them asked first (#1319); and src/proxy.ts does not refuse it (BLOCKED_BOT_PATTERNS get a 403 pitch
 * and must never read a page from a copy). An assistant fetching for a person, a training crawler and a
 * scripted client are not here: each stays a box render.
 */
export const COPY_CRAWLERS = [
  'Googlebot', 'bingbot', 'Applebot', 'DuckDuckBot', 'YandexBot', 'Baiduspider', 'PerplexityBot',
  'OAI-SearchBot', 'Claude-SearchBot', 'ExaSearchBot', 'SeznamBot', 'Qwantbot',
] as const;
const COPY_CRAWLER_RE = new RegExp(COPY_CRAWLERS.join('|'), 'i');

/**
 * The names src/proxy.ts refuses with a 403 (its BLOCKED_BOT_PATTERNS; the test holds the two lists equal).
 * A User-Agent carrying one of these AND a COPY_CRAWLERS name (`CCBot/2.0 ... Googlebot`) is refused by the
 * proxy on a render, so it must not read a copy either: it stays a box render and gets the proxy's answer.
 */
export const REFUSED_CRAWLERS = [
  'CCBot', 'Bytespider', 'Diffbot', 'Omgilibot', 'FacebookBot', 'PetalBot', 'SemrushBot', 'AhrefsBot',
  'MJ12bot', 'DotBot', 'BLEXBot', 'DataForSeoBot', 'serpstatbot', 'Seekport', 'MegaIndex', 'Linguee',
  'Amazonbot', 'Lightpanda',
] as const;
const REFUSED_CRAWLER_RE = new RegExp(REFUSED_CRAWLERS.join('|'), 'i');

/** A book's front page, or its localized twin: the one page a crawler is given of a book (#1109). */
const FRONT_PAGE_RE = new RegExp(`^(?:/(?:${LOCALE_PREFIXES.join('|')}))?/book/[^/]+$`);

/** The crawlers' copy's Cache API key. Only ever built for a URL crawlerCopyNotUsedWhy() passed (no query left). */
export function crawlerCopyKey(url: string | URL): string {
  return `${CACHE_HOST}${CRAWLER_COPY_PREFIX}${keyedPath(url)}`;
}

/**
 * Why this request may not use the crawlers' copy ('' when it may): `not_bot` (decide() did not send it as
 * a bot: readers and staff have their own copies), `bot` (BOT_EDGE_COPY off, or a bot outside COPY_CRAWLERS, or one that also
 * carries a name the proxy refuses: the token every bot request carried before #1717), any requestNotStoredWhy() reason (off, method, path,
 * rsc, auth, session), `not_front` (not a book's front page: a crawler's single page is a `no-store` 301),
 * `extension` (a dot in the last segment: a file, not a page), `query` (a query string is left after the
 * tracking parameters: the purge helpers name the bare path only, so every kept copy has a key a purge names).
 */
export function crawlerCopyNotUsedWhy(request: Request, env: Env, reason: string): string {
  if (reason !== 'bot') return 'not_bot';
  if ((env.BOT_EDGE_COPY ?? '').trim() !== '1') return 'bot';
  const ua = request.headers.get('user-agent') ?? '';
  if (!COPY_CRAWLER_RE.test(ua) || REFUSED_CRAWLER_RE.test(ua)) return 'bot';
  const why = requestNotStoredWhy(request, env);
  if (why) return why;
  const url = new URL(request.url);
  if (!FRONT_PAGE_RE.test(url.pathname)) return 'not_front';
  if ((url.pathname.split('/').pop() ?? '').includes('.')) return 'extension';
  if (new URL(crawlerCopyKey(url)).search) return 'query';
  return '';
}

// ── The stored copy: served when the boxes and Vercel both fail (#1602) ─────

/**
 * Prefix of the stored copy's key. Under /_box, so no real page has it, and apart from BOX_CACHE_PREFIX:
 * the short copy keeps its own life, and a Worker without this code never reads a week-old entry as fresh.
 */
export const STORED_COPY_PREFIX = '/_box/stored-copy';
export const DEFAULT_STORED_COPY_MAX_S = 604800;
export const DEFAULT_STORED_VERCEL_TIMEOUT_MS = 8000;
/** The staff outage test (#902): with the staff cookie, `X-SL-Outage-Test: 1` treats both origins as failed. */
export const OUTAGE_TEST_HEADER = 'X-SL-Outage-Test';
/** Epoch ms when the box rendered the stored copy. Never sent to a reader. */
const STORED_AT = 'X-SL-Stored-At';

/** STORED_COPY as a mode: `on` (`1`), `staff`, or `off` (anything else, the default). */
export function storedCopyMode(env: Env): 'on' | 'staff' | 'off' {
  const v = (env.STORED_COPY ?? '').trim().toLowerCase();
  return v === '1' ? 'on' : v === 'staff' ? 'staff' : 'off';
}

/** The oldest copy a reader may get, seconds: STORED_COPY_MAX_S, a week by default. */
export function storedMaxS(env: Env): number {
  const n = Number(env.STORED_COPY_MAX_S);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_STORED_COPY_MAX_S;
}

/** The stored copy's Cache API key: tracking parameters left out, as for the short copy. */
export function storedCopyKey(url: string | URL): string {
  return `${CACHE_HOST}${STORED_COPY_PREFIX}${keyedPath(url)}`;
}

/**
 * Why this request may not keep or get a stored copy ('' when it may): `stored_off`, `stored_staff_only`,
 * `bot` (a crawler's answer may differ from a reader's, #1109, #1314), `api` / `asset` / `image` (never a
 * page), any requestNotStoredWhy() reason (method, path, not_public, rsc, auth, session, off), and
 * `private_path` (privateBoxPath(): the `private, no-store` routes). The same rules as the short copy;
 * this only adds the switch, and says out loud what those rules already refuse.
 */
export function storedNotUsedWhy(request: Request, env: Env, reason: string): string {
  const mode = storedCopyMode(env);
  if (mode === 'off') return 'stored_off';
  if (mode === 'staff' && reason !== 'staff') return 'stored_staff_only';
  if (reason === 'bot') return 'bot';
  const path = new URL(request.url).pathname;
  if (path === IMAGE_PATH) return 'image';
  if (isApiPath(path)) return 'api';
  if (isBoxAssetPath(path)) return 'asset';
  const why = requestNotStoredWhy(request, env);
  if (why) return why;
  if (privateBoxPath(path)) return 'private_path';
  return '';
}

/**
 * Why this box answer may not become a stored copy ('' when it may). Only a 200, and by the rule of the
 * path that kept the short copy: `cache` (the Cache API path) is answerNotStoredWhy(), the box's own
 * public `CDN-Cache-Control` included; `shared` is the shared path's, whose status TTL overrides the box's
 * headers (the zone may also drop CDN-Cache-Control from what it kept), so there the rule is the request
 * (storedNotUsedWhy() and sharedNotUsedWhy(), already passed) and no Set-Cookie (fetchShared()).
 */
export function storedAnswerNotKeptWhy(res: Response, path: 'cache' | 'shared' = 'cache'): string {
  if (res.status !== 200) return `status_${res.status}`;
  if (path === 'shared') return res.headers.has('set-cookie') ? 'set_cookie' : '';
  return answerNotStoredWhy(res);
}

/**
 * Keep a stored copy of a box page that is about to go to a reader, after the answer (ctx.waitUntil).
 * `text` is its whole body, already checked (fetchChecked()). Written at most once per EDGE_TTL_MAX_S per
 * page and data centre: a younger copy is left as it is, so a busy page costs one read here, not a write.
 */
function keepStoredCopy(
  request: Request,
  text: string,
  res: Response,
  env: Env,
  ctx: Ctx | null,
  cache: EdgeCache | null,
  reason: string,
  path: 'cache' | 'shared',
  now = Date.now(),
): void {
  if (!cache || storedNotUsedWhy(request, env, reason) || storedAnswerNotKeptWhy(res, path)) return;
  const max = storedMaxS(env);
  // A copy the zone cache already held is as old as its Age: count from the render, not from now.
  const age = Number(res.headers.get('age'));
  const ageS = Number.isFinite(age) && age > 0 ? Math.min(Math.floor(age), max) : 0;
  const storedAt = now - ageS * 1000;
  const copy = new Response(text, { status: 200, headers: res.headers });
  for (const h of ['set-cookie', 'cdn-cache-control', 'cloudflare-cdn-cache-control', 'age', STORED_CC]) copy.headers.delete(h);
  copy.headers.set('Cache-Control', `public, max-age=${Math.max(1, max - ageS)}`);
  copy.headers.set(STORED_AT, String(storedAt));
  const key = new Request(storedCopyKey(request.url), { method: 'GET' });
  const refreshMs = sharedTtl(env) * 1000;
  const job = (async () => {
    try {
      const old = await cache.match(key);
      if (old) {
        const at = Number(old.headers.get(STORED_AT));
        discard(old);
        if (Number.isFinite(at) && at <= storedAt && storedAt - at < refreshMs) return;
      }
      await cache.put(key, copy);
    } catch {
      // a store that fails costs only the copy, never the reader's answer
    }
  })();
  if (ctx) ctx.waitUntil(job);
}

interface Stored {
  res: Response;
  ageS: number;
}

/** This request's stored copy in this data centre, or null: none, off, not allowed, not a 200, or past STORED_COPY_MAX_S. */
async function findStored(request: Request, env: Env, cache: EdgeCache | null, reason: string, now = Date.now()): Promise<Stored | null> {
  if (!cache || storedNotUsedWhy(request, env, reason)) return null;
  let hit: Response | undefined;
  try {
    hit = await cache.match(new Request(storedCopyKey(request.url), { method: 'GET' }));
  } catch {
    return null;
  }
  if (!hit) return null;
  const at = Number(hit.headers.get(STORED_AT));
  const ageS = Math.floor((now - at) / 1000);
  // A copy with no time, from the future (past a minute of clock skew), or past the limit is never served.
  if (hit.status !== 200 || !Number.isFinite(at) || at <= 0 || ageS < -60 || ageS > storedMaxS(env)) {
    discard(hit);
    return null;
  }
  return { res: hit, ageS: Math.max(0, ageS) };
}

/** The stored copy as a reader gets it: 200, `X-SL-Origin: stored`, its age, and `no-store` so nobody keeps it as fresh. */
function storedAnswer(stored: Stored): Response {
  const out = new Response(stored.res.body, { status: 200, headers: stored.res.headers });
  for (const h of [STORED_AT, STORED_CC, 'set-cookie', 'cdn-cache-control', 'cloudflare-cdn-cache-control', 'age', 'x-sl-edge-cache', 'x-sl-edge-copy']) {
    out.headers.delete(h);
  }
  out.headers.set('Cache-Control', 'no-store');
  out.headers.set('X-SL-Origin', 'stored');
  out.headers.set('X-SL-Stored-Age', String(stored.ageS));
  return out;
}

/**
 * The staff outage test (#902): a box page asked with the staff cookie (matched in constant time) AND
 * `X-SL-Outage-Test: 1`, while STORED_COPY is on or `staff`. Off, the header means nothing. Without the
 * staff cookie it means nothing either: no reader can make the Worker skip an origin.
 */
export function forcedOutage(request: Request, env: Env, decision: Decision): boolean {
  if (storedCopyMode(env) === 'off' || decision.target !== 'box' || decision.reason !== 'staff') return false;
  if ((request.headers.get(OUTAGE_TEST_HEADER) ?? '').trim() !== '1') return false;
  const staff = parseCookies(request.headers.get('cookie')).get(STAFF_COOKIE);
  return !!staff && !!env.STAFF_TOKEN && timingSafeEqual(staff, env.STAFF_TOKEN);
}

/** Vercel's answer within `timeoutMs`, or why it failed: `status_<5xx>`, `timeout`, `network`. */
async function vercelWithin(request: Request, fetchImpl: Fetcher, timeoutMs: number): Promise<{ res: Response; why: '' } | { res: null; why: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('vercel_timeout')), timeoutMs);
  const aborted = onAbort(ctrl.signal, () => 'timeout');
  aborted.catch(() => {});
  try {
    const res = await Promise.race([fetchImpl(request, { signal: ctrl.signal }), aborted]);
    if (res.status >= 500) {
      discard(res);
      return { res: null, why: `status_${res.status}` };
    }
    return { res, why: '' };
  } catch (e) {
    return { res: null, why: ctrl.signal.aborted ? 'timeout' : thrownToken(e) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Every box failed (or was skipped) for a page: Vercel answers, as it always has, unless this data
 * centre holds a stored copy and Vercel fails too (5xx, threw, no headers in time); then the copy.
 * Without a usable copy (STORED_COPY off, a request that may not have one, none kept, too old) this is
 * the fallback exactly as before: the same fetch, the same point, the same headers.
 */
async function fallbackPage(
  request: Request,
  env: Env,
  fetchImpl: Fetcher,
  cache: EdgeCache | null,
  decision: Decision,
  why: string,
  errors: string[],
  t0: number,
  hedge?: Hedge,
): Promise<Response> {
  const family = decision.family ?? '';
  const stored = await findStored(request, env, cache, decision.reason);
  if (!stored) {
    const res = await fetchImpl(request);
    record(env, 'fallback', why, 'page', Date.now() - t0, res.status, { family, error: errors.join(' '), who: decision.reason, hedge });
    return withHeaders(res, 'vercel-fallback');
  }
  const ms_ = Number(env.STORED_COPY_VERCEL_TIMEOUT_MS);
  const v = await vercelWithin(request, fetchImpl, Number.isFinite(ms_) && ms_ > 0 ? ms_ : DEFAULT_STORED_VERCEL_TIMEOUT_MS);
  if (v.res) {
    discard(stored.res);
    record(env, 'fallback', why, 'page', Date.now() - t0, v.res.status, { family, error: errors.join(' '), who: decision.reason, hedge });
    return withHeaders(v.res, 'vercel-fallback');
  }
  record(env, 'stored', why, 'page', Date.now() - t0, 200, {
    family,
    box: 'stored',
    cache: 'hit',
    error: [...errors, `vercel:${v.why}`].join(' '),
    who: decision.reason,
    colo: coloOf(request),
    hedge,
  });
  console.log(JSON.stringify({ stored: why, errors: [...errors, `vercel:${v.why}`], path: new URL(request.url).pathname, age: stored.ageS }));
  return storedAnswer(stored);
}

// ── Breaker (per isolate) ───────────────────────────────────────────────────

/** Keyed by the box's binding name. */
const breaker = new Map<string, { fails: number; openUntil: number }>();

/** Test hook: forget every box's failures. */
export function resetBreaker(): void {
  breaker.clear();
}

export function breakerOpen(binding: string, now = Date.now()): boolean {
  const b = breaker.get(binding);
  return !!b && b.openUntil > now;
}

function noteBox(binding: string, ok: boolean, now = Date.now()): void {
  if (ok) {
    breaker.delete(binding);
    return;
  }
  const b = breaker.get(binding) ?? { fails: 0, openUntil: 0 };
  b.fails += 1;
  // Opens after BREAKER_FAILURES in a row; after the open window one request tries again
  // (half-open), and one more failure re-opens it at once.
  if (b.fails >= BREAKER_FAILURES) b.openUntil = now + BREAKER_OPEN_MS;
  breaker.set(binding, b);
}

// ── Requests ────────────────────────────────────────────────────────────────

/** The request as a box receives it: same path and query, plus the secret and the client. */
export function boxRequest(request: Request, env: Env, origin?: string): Request {
  const src = new URL(request.url);
  const base = origin ?? boxes(env)[0]?.origin;
  if (!base) throw new BoxError('unconfigured');
  const url = new URL(src.pathname + src.search, base);
  const headers = new Headers(request.headers);
  headers.set('X-SL-Origin-Secret', env.BOX_SECRET ?? '');
  // The operator pass is for the edge's rules, which have already run. A box has no use
  // for it, so it does not travel there (and cannot land in a box's access log).
  headers.delete('X-SL-Operator-Pass');
  // A Worker subrequest to another host may carry Cloudflare's own address in
  // CF-Connecting-IP, so the reader's address and country travel in our own headers.
  // The box's Caddy turns them back into CF-Connecting-IP / CF-IPCountry (trap 2).
  const cf = (request as unknown as { cf?: { country?: string } }).cf;
  headers.set('X-SL-Client-IP', request.headers.get('cf-connecting-ip') ?? '');
  headers.set('X-SL-Client-Country', cf?.country ?? request.headers.get('cf-ipcountry') ?? '');
  return new Request(url.toString(), { method: request.method, headers, redirect: 'manual' });
}

function withHeaders(res: Response, origin: string, cache: CacheState = ''): Response {
  const out = new Response(res.body, res);
  out.headers.set('X-SL-Origin', origin);
  if (cache) out.headers.set('X-SL-Edge-Cache', cache.toUpperCase());
  // Cloudflare strips CDN-Cache-Control from its own cached answers; a Worker answer must too.
  if (origin !== 'vercel-fallback') {
    out.headers.delete('cdn-cache-control');
    out.headers.delete('cloudflare-cdn-cache-control');
  }
  return out;
}

/**
 * One data point per request. blob1 outcome (box | vercel | fallback | error | stored: the stored copy of
 * #1602, served when every box and Vercel failed, or the staff outage test), blob2 reason,
 * blob3 kind (page | asset | api, the API slice of #1539 | image, the image slice of #1561), blob4 the box that answered (`web2`, `cache` for an edge hit,
 * '' for Vercel), blob5 edge cache (hit | miss | bypass | ''), blob6 the first box error
 * when a box answered after another failed, or why every box failed, blob7 who was sent to a
 * box (`staff` | `bucket`, '' for assets and the Vercel path: blob2 says `failover` or the
 * error once a box failed, so the stop needs this to leave staff out of its silent check,
 * #904 review 908-2), blob8 who asked for a /_box file (`page` | `none`, '' for pages:
 * assetAskedBy(), #953), blob9 why a box page was not stored at the edge ('' when it was
 * stored, was a hit, or never reached the cache: requestNotStoredWhy() / answerNotStoredWhy(),
 * #1050), blob10 the Cloudflare data centre (colo) that ran the Worker, so a repeat can be
 * counted per data centre, where the Cache API lives (#1050). double1 ms, double2 status, double3 weight (how many requests this
 * point stands for: VERCEL_SAMPLE on the sampled Vercel path, else 1; count with
 * SUM(_sample_interval * double3)), double4 the PERCENT this Worker runs with, so the stop
 * reads the deployed value instead of a copy kept by hand (908-2), double5 its BOT_PERCENT (#1314).
 * blob7 is `bot` for a crawler sent to a box (#1314), and on a /_box file a bot asked for.
 * blob11 is the page family of a page outside /book (#1538, pageFamily()), '' for /book and assets.
 * blob12 and blob13, only on a request whose first box try was hedged (#1554; blob11 is then written, '' or the
 * family): blob12 how the hedge ended (`first` the first box answered after all, `second` the hedge's box did,
 * `none` both failed), blob13 the first box (`web2`); blob4 stays the box that answered.
 */
function record(
  env: Env,
  outcome: Outcome,
  reason: string,
  kind: string,
  ms: number,
  status: number,
  extra: {
    box?: string; cache?: CacheState; error?: string; weight?: number; who?: string; asked?: string; why?: string; colo?: string; family?: string;
    hedge?: Hedge;
  } = {},
) {
  try {
    env.METRICS?.writeDataPoint({
      blobs: [
        outcome, reason, kind, extra.box ?? '', extra.cache ?? '', extra.error ?? '', extra.who ?? '', extra.asked ?? '',
        extra.why ?? '', extra.colo ?? '',
        // blob11 only on a family page, so a /book point keeps its ten blobs (#1538); blob12-13 only on a hedge (#1554).
        ...(extra.family || extra.hedge ? [extra.family ?? ''] : []),
        ...(extra.hedge ? [extra.hedge.state, extra.hedge.from] : []),
      ],
      doubles: [ms, status, extra.weight ?? 1, percentOf(env), botPercentOf(env)],
      indexes: [outcome],
    });
  } catch {
    // never let a counter fail a reader's request
  }
}

/**
 * Who asked for a /_box file (#953): `page` when the request's Referer is a URL on this site
 * (a box page asking for its CSS and JS, or one of those files asking for a font), else
 * `none`. /_box is open to anyone, and a box answers a made-up path with a 404 like any
 * server; without this the stop cannot tell that 404 from a page whose own files are missing.
 * A browser sends the full Referer on a same-site request under the site's
 * `Referrer-Policy: strict-origin-when-cross-origin` (next.config.ts). The header can be
 * forged: it sorts noise from signal, it is not a control.
 */
export function assetAskedBy(request: Request): 'page' | 'none' {
  const referer = request.headers.get('Referer');
  if (!referer) return 'none';
  try {
    const from = new URL(referer);
    return from.protocol === 'https:' && from.hostname === APEX_HOST ? 'page' : 'none';
  } catch {
    return 'none';
  }
}

/** The Cloudflare data centre that ran this request (`AMS`), '' outside Cloudflare. */
export function coloOf(request: Request): string {
  const colo = (request as unknown as { cf?: { colo?: unknown } }).cf?.colo;
  return typeof colo === 'string' && /^[A-Z]{3,4}$/.test(colo) ? colo : '';
}

/**
 * The reader pass (src/lib/reader-pass.ts, v3 #1935, #2020): a signed cookie
 * `<asn>x<id>.<ts>-<mac>` that lets a browser skip the door check on book pages. It is
 * bound to the reader's network so it cannot be shared (Derek, 2026-12-09). The edge checks
 * the signature (so the ASN in it cannot be edited) but Cloudflare will not let a rule feed
 * the request's ASN into that check, so this Worker does the rest:
 *   - on /api/reader-pass it sets READER_PASS_ASN_HEADER from Cloudflare's own data,
 *     overwriting whatever the client sent, and passes the call to Vercel untouched;
 *   - on a page whose pass names another network (readerPassVerdict 'copied') it clears the
 *     cookie and sends the browser back to the same URL, where the door check meets it as a
 *     browser without a pass. A reader who changed networks sees one check and earns a new
 *     pass; a scraper replaying a copied cookie never gets the page.
 */
export const READER_PASS_PATH = '/api/reader-pass';
export const READER_PASS_ASN_HEADER = 'x-sl-reader-asn';

/** The request's ASN as Cloudflare saw it, '' outside Cloudflare. */
export function asnOf(request: Request): string {
  const asn = (request as unknown as { cf?: { asn?: unknown } }).cf?.asn;
  return typeof asn === 'number' && Number.isInteger(asn) && asn > 0 ? String(asn) : '';
}

export function withReaderNetwork(request: Request): Request {
  const headers = new Headers(request.headers);
  headers.delete(READER_PASS_ASN_HEADER);
  const asn = asnOf(request);
  if (asn) headers.set(READER_PASS_ASN_HEADER, asn);
  return new Request(request, { headers });
}

/**
 * The cookies named sl_reader, in header order, with the name as sent. Names are
 * URL-decoded first because Cloudflare decodes them for http.request.cookies: the edge
 * would honour a genuine pass sent as `sl%5Freader=`, so this Worker must see it too
 * (independent read, 2026-12-09).
 */
function readerPassCookies(cookieHeader: string | null): { name: string; value: string }[] {
  const found: { name: string; value: string }[] = [];
  for (const part of (cookieHeader ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const name = part.slice(0, eq).trim();
    let decoded = name;
    try {
      decoded = decodeURIComponent(name);
    } catch {
      /* keep it as sent */
    }
    if (decoded === 'sl_reader') found.push({ name, value: part.slice(eq + 1).trim() });
  }
  return found;
}

/** The value the edge checks (the first sl_reader), or null when there is none. */
function readerPassCookie(cookieHeader: string | null): string | null {
  return readerPassCookies(cookieHeader)[0]?.value ?? null;
}

/** The network, id and issue time of a well-formed sl_reader cookie, else null. The signature is the edge's job. */
export function readerPassOf(cookieHeader: string | null): { asn: string; id: string; issued: string } | null {
  const m = /^([1-9]\d{0,9})x([0-9a-f]{16})\.(\d{10})-[A-Za-z0-9_-]{43}$/.exec(readerPassCookie(cookieHeader) ?? '');
  return m ? { asn: m[1], id: m[2], issued: m[3] } : null;
}

/**
 * '' no pass; 'ok' the pass names this request's network; 'copied' it names another one;
 * 'malformed' an sl_reader of any other shape, or one sent under an encoded name or twice. The edge accepts ANY validly signed value,
 * so only the exact shape is let through (an independent read found that a rearranged
 * old start token would have passed the edge). Without a known request ASN a well-formed
 * pass is let through: a Cloudflare gap must not lock readers out.
 */
export function readerPassVerdict(request: Request): '' | 'ok' | 'copied' | 'malformed' {
  const cookieHeader = request.headers.get('cookie');
  const all = readerPassCookies(cookieHeader);
  if (all.length === 0 || (all.length === 1 && all[0].value === '')) return '';
  if (all.length > 1 || all[0].name !== 'sl_reader') return 'malformed';
  const pass = readerPassOf(cookieHeader);
  if (!pass) return 'malformed';
  const asn = asnOf(request);
  return !asn || pass.asn === asn ? 'ok' : 'copied';
}

/**
 * The answer to a copied or malformed pass: clear it and send the browser back, where the
 * door check applies. sl_reader_reset (readable by the page) tells ReaderPass.tsx to start
 * earning a pass for this network at once instead of after its daily wait.
 */
export function refuseCopiedPass(request: Request): Response {
  const headers = new Headers({ 'Cache-Control': 'private, no-store' });
  const cookieHeader = request.headers.get('cookie');
  // Clear every variant: the plain name, any encoded name, and one set for the whole domain.
  const names = new Set(['sl_reader', ...readerPassCookies(cookieHeader).map((c) => c.name)]);
  for (const name of names) {
    headers.append('Set-Cookie', `${name}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax`);
    headers.append('Set-Cookie', `${name}=; Domain=${APEX_HOST}; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax`);
  }
  headers.append('Set-Cookie', 'sl_reader_reset=1; Path=/; Max-Age=600; Secure; SameSite=Lax');
  // Already sent back once and the cookie is still here: it cannot be cleared from this
  // host, so refuse rather than redirect forever. Never serve the page: the edge let it in.
  if (/(?:^|;\s*)sl_reader_reset=1/.test(cookieHeader ?? '')) {
    headers.set('Content-Type', 'text/plain; charset=utf-8');
    return new Response('Your browser holds a reader cookie this site cannot clear. Delete the sourcelibrary.org cookies and reload.', { status: 403, headers });
  }
  headers.set('Location', request.url);
  return new Response(null, { status: 302, headers });
}

const BOOK_PAGE_RE = /^\/(?:(?:es|la|nl|zh)\/)?book\//;

/**
 * The start token (src/lib/reader-pass.ts makeStartToken): `<asn>.<ts>.<mac>`, HMAC-SHA256
 * base64url (no padding) of `<asn>.<ts>` under READER_START_KEY. That key is derived from the
 * pass key and cannot make a pass.
 */
export async function makeStartToken(startKey: string, nowSec: number, asn: string): Promise<string> {
  const message = `${asn}.${Math.floor(nowSec)}`;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(startKey), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message)));
  let bin = '';
  for (const b of sig) bin += String.fromCharCode(b);
  return `${message}.${btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

/**
 * Whether this answer should start a reader's two-minute clock: a desktop browser's GET for
 * a book page that came back as HTML. This Worker runs after the door check, so such a
 * request has passed it (or holds a pass, which is excluded here). A request claiming to
 * be signed in is excluded too: signed-in readers get a pass by their session, and the
 * door check lets anyone through who merely names that cookie.
 */
export function startsReaderClock(request: Request, response: Response, env: Env): boolean {
  if (!env.READER_START_KEY || env.READER_START_KEY.length < 32) return false;
  if (request.method !== 'GET' || response.status !== 200) return false;
  if (!(response.headers.get('content-type') ?? '').includes('text/html')) return false;
  const url = new URL(request.url);
  if (url.hostname !== APEX_HOST || !BOOK_PAGE_RE.test(url.pathname)) return false;
  const ua = request.headers.get('user-agent') ?? '';
  if (!ua.startsWith('Mozilla/') || ua.includes('Mobile') || request.headers.has('rsc')) return false;
  const cookie = request.headers.get('cookie') ?? '';
  if (/(?:^|;\s*)sl_reader_start=/.test(cookie) || readerPassCookies(cookie).length > 0) return false;
  // The same substring test the door check uses, so nobody earns a pass on a door it waved through.
  if (cookie.includes('authjs.session-token')) return false;
  return asnOf(request) !== '';
}

/** Adds the start token to an answer that starts the clock; any other answer is returned as is. */
export async function withReaderStart(request: Request, response: Response, env: Env, nowSec = Date.now() / 1000): Promise<Response> {
  try {
    if (!startsReaderClock(request, response, env)) return response;
    const token = await makeStartToken(env.READER_START_KEY!, nowSec, asnOf(request));
    const out = new Response(response.body, response);
    out.headers.append('Set-Cookie', `sl_reader_start=${token}; Path=/; Max-Age=21600; Secure; HttpOnly; SameSite=Lax`);
    return out;
  } catch {
    return response; // never let the pass fail a reader's page
  }
}

/**
 * One point per page request that carries a pass, for scripts/audit/reader-pass-use.mjs:
 * blob1 the pass id, blob2 the request's ASN, blob3 its country, blob4 the colo, blob5 the
 * verdict (`ok` | `copied`); index the pass id. Inside its own network a pass is a bearer
 * token: one pass loading thousands of pages a day is a shared pass; `copied` points are
 * replays from elsewhere, refused here.
 */
export function recordPassSighting(request: Request, env: Env, verdict: string): void {
  try {
    if (!env.PASS_METRICS || !verdict) return;
    // A malformed cookie has no id; it is still recorded (id "-") so refused attempts can be counted.
    const pass = readerPassOf(request.headers.get('cookie'));
    const country = (request as unknown as { cf?: { country?: unknown } }).cf?.country;
    env.PASS_METRICS.writeDataPoint({
      // id, network, country, colo, verdict, book, the pass's issue time: scripts/audit/reader-pass-use.mjs reads them in this order
      blobs: [pass?.id ?? '-', asnOf(request), typeof country === 'string' ? country : '', coloOf(request), verdict, bookOf(request.url), pass?.issued ?? ''],
      indexes: [pass?.id ?? '-'],
    });
  } catch {
    // never let a counter fail a reader's request
  }
}

/** The book a page URL names (`/book/<slug>`, also under /es /la /nl /zh), else ''. Only the slug, never the page. */
export function bookOf(url: string): string {
  const m = /^\/(?:(?:es|la|nl|zh)\/)?book\/([^/?#]+)/.exec(new URL(url).pathname);
  return m ? m[1].slice(0, 96) : '';
}

export class BoxError extends Error {}

/** What a box is asked for: a page (buffered and checked), a /_box asset or an image (#1561; both streamed). */
type BoxKind = 'page' | 'asset' | 'image';

/**
 * The error token of a binding fetch() that threw: `proxy_<code>` for Workers VPC's
 * `ProxyError: <code>` (https://developers.cloudflare.com/workers-vpc/reference/troubleshooting/:
 * `destination_unavailable` when the tunnel is down, `connection_refused` when it is up and
 * nothing listens behind it; both measured on #898), else `network`. Tokens hold only
 * [a-z0-9_]: blob6 is split on spaces and on the first colon.
 */
export function thrownToken(e: unknown): string {
  const text = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  // The name may repeat the prefix the message already carries ("ProxyError: ProxyError: x").
  const m = /ProxyError:\s*(?:ProxyError:\s*)*([A-Za-z][A-Za-z0-9_]*)/.exec(text);
  return m ? `proxy_${m[1].toLowerCase()}`.slice(0, 48) : 'network';
}

const ms = (v: string | undefined, d: number) => (Number(v) > 0 ? Number(v) : d);

/**
 * Header time for the first box tried from this colo (#834): FAR_FIRST_BOX_TIMEOUT_MS for a
 * colo in FAR_COLOS, else FIRST_BOX_TIMEOUT_MS. The long haul to Falkenstein from a far colo
 * can pass 1.5 s with the box itself answering fast; failing over then only adds a second trip.
 */
export function firstTimeoutMs(env: Env, colo: string): number {
  const far = (env.FAR_COLOS ?? DEFAULT_FAR_COLOS).split(',').map((c) => c.trim().toUpperCase()).filter(Boolean);
  if (colo && far.includes(colo)) return ms(env.FAR_FIRST_BOX_TIMEOUT_MS, DEFAULT_FAR_FIRST_TIMEOUT_MS);
  return ms(env.FIRST_BOX_TIMEOUT_MS, DEFAULT_FIRST_TIMEOUT_MS);
}

/** Drop a body we will not use, so its connection is released now, not at GC (#904 N7). */
function discard(res: Response): void {
  try {
    void res.body?.cancel().catch(() => {});
  } catch {
    // already locked or consumed: nothing to release
  }
}

/** A promise that rejects with BoxError(why) when the signal aborts. */
function onAbort(signal: AbortSignal, why: () => string): Promise<never> {
  return new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new BoxError(why()))));
}

/**
 * Fetch from one box, and prove the answer is the box's own (#904 item 2):
 *   - headers within FIRST_BOX_TIMEOUT_MS (`first`) or BOX_TIMEOUT_MS, and before `deadline`;
 *   - not a 5xx;
 *   - a page: `X-SL-Origin: box` (Caddy's header_down, on proxied answers only), the whole
 *     body before `deadline` (an epoch ms shared by every box try of the request), and a 200
 *     passing softError() (item 3); the page comes back buffered;
 *   - an asset: 200, 304 or 404, carrying `X-SL-Origin: box` like a page (Caddy sets it on
 *     the whole /_box branch, 404 included, since #917; its 403 for a wrong secret carries
 *     none and is caught by status first; 404 is retried on the other box by the caller).
 * Throws BoxError otherwise; a fetch() that throws is `proxy_<code>` (thrownToken()) or
 * `network`. The request goes through the box's binding, never through the zone: no
 * hostname, so no zone cache rule can answer in the box's place (#904 item 10 cannot happen,
 * #919), and no `cache` option is sent (it is not among the options Workers VPC documents).
 */
async function fetchBox(
  request: Request,
  env: Env,
  box: Box,
  kind: BoxKind,
  first: boolean,
  deadline: number,
  hooks: TryHooks = {},
): Promise<Response> {
  return fetchChecked((signal) => box.fetcher.fetch(boxRequest(request, env, box.origin), { signal }), env, kind, first, deadline, coloOf(request), hooks);
}

/**
 * For the hedged first try (#1554): `lost` aborts this try from outside (the other box answered first;
 * it ends as BoxError `hedge_lost`), and `onHeaders` is told when this box's headers are in.
 */
interface TryHooks {
  lost?: AbortSignal;
  onHeaders?: () => void;
}

/**
 * One page from the shared name (#1111), through the zone cache, held to every check a box
 * page is (fetchChecked()), plus two the zone cache makes necessary: a 301/308 must stay on
 * this site (`location`: a stored redirect off it would send every later reader there), and
 * no Set-Cookie (`set_cookie`: a copy for everyone must not be one reader's). Both fall back
 * to the boxes' bindings, which pass such an answer on without keeping it, as before.
 */
async function fetchShared(
  request: Request,
  env: Env,
  origin: string,
  deadline: number,
  fetchImpl: Fetcher,
  kind: 'page' | 'image' = 'page',
): Promise<Response> {
  const cf = sharedCf(kind === 'image' ? imageEdgeTtl(env) : sharedTtl(env));
  const res = await fetchChecked(
    (signal) => fetchImpl(sharedRequest(request, env, origin), { cf, signal } as RequestInit),
    env,
    kind,
    true,
    deadline,
    coloOf(request),
  );
  if ((res.status === 301 || res.status === 308) && !onSiteLocation(res.headers.get('location'))) throw new BoxError('location');
  if (res.headers.has('set-cookie')) throw new BoxError('set_cookie');
  return res;
}

async function fetchChecked(
  send: (signal: AbortSignal) => Promise<Response>,
  env: Env,
  kind: BoxKind,
  first: boolean,
  deadline: number,
  colo = '',
  hooks: TryHooks = {},
): Promise<Response> {
  const left = Math.max(0, deadline - Date.now());
  // An image (#1561) is resized before its headers leave: its own header time on every try.
  const headerMs = Math.min(
    left,
    kind === 'image' ? imageTimeoutMs(env) : first ? firstTimeoutMs(env, colo) : ms(env.BOX_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
  );
  const ctrl = new AbortController();
  let phase: 'headers' | 'body' = 'headers';
  const headerTimer = setTimeout(() => ctrl.abort(new Error('box_timeout')), headerMs);
  const bodyTimer = kind === 'page' ? setTimeout(() => ctrl.abort(new Error('box_body_timeout')), left) : null;
  let lost = false;
  const lose = () => {
    lost = true;
    ctrl.abort(new Error('hedge_lost'));
  };
  if (hooks.lost?.aborted) lose();
  else hooks.lost?.addEventListener('abort', lose);
  const why = () => (lost ? 'hedge_lost' : phase === 'headers' ? 'timeout' : 'body_timeout');
  const aborted = onAbort(ctrl.signal, why);
  aborted.catch(() => {});
  try {
    const res = await Promise.race([send(ctrl.signal), aborted]);
    clearTimeout(headerTimer);
    if (lost) {
      discard(res);
      throw new BoxError('hedge_lost');
    }
    hooks.onHeaders?.();
    if (res.status >= 500) {
      discard(res);
      throw new BoxError(`status_${res.status}`);
    }
    if (kind === 'asset' && res.status !== 200 && res.status !== 304 && res.status !== 404) {
      discard(res);
      throw new BoxError(`status_${res.status}`);
    }
    // Pages and assets alike: an answer the reader may get must come from past the box's
    // secret check, which is where Caddy adds the header (assets since #917).
    if ((res.headers.get('x-sl-origin') ?? '').toLowerCase() !== 'box') {
      discard(res);
      throw new BoxError(`unproven_${res.status}`);
    }
    // An asset or an image is binary and passed on as a stream: never read as text (#1561).
    if (kind === 'asset' || kind === 'image') return res;
    phase = 'body';
    let text: string;
    try {
      text = await Promise.race([res.text(), aborted]);
    } catch (e) {
      if (e instanceof BoxError) throw e;
      throw new BoxError('body_error');
    }
    if (res.status === 200 && softError(text, res.headers.get('content-type'))) throw new BoxError('soft_error');
    return new Response(text, res);
  } catch (e) {
    if (e instanceof BoxError) throw e;
    throw new BoxError(ctrl.signal.aborted ? why() : thrownToken(e));
  } finally {
    clearTimeout(headerTimer);
    if (bodyTimer) clearTimeout(bodyTimer);
    hooks.lost?.removeEventListener('abort', lose);
  }
}

interface BoxAnswer {
  res: Response;
  box: Box;
  /** Errors of the boxes tried before this one, e.g. ['web2:timeout']. */
  errors: string[];
  hedge?: Hedge;
}

/**
 * How a hedged first try ended (#1554), for record()'s blob12 and blob13: `first` (the first box
 * answered after all), `second` (the hedge's box did), `none` (both failed); `from` is the first box.
 */
export interface Hedge {
  state: 'first' | 'second' | 'none';
  from: string;
}

/** HEDGE_MS as a number, 0 when unset, not a number, or not above 0 (hedging off). */
export function hedgeMsOf(env: Env): number {
  const n = Number(env.HEDGE_MS);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** May this request's first box try be hedged? GET or HEAD only: a hedge sends the request twice. */
export function hedgeable(request: Request): boolean {
  return request.method === 'GET' || request.method === 'HEAD';
}

type Try = { ok: true; res: Response } | { ok: false; why: string };
const settle = (p: Promise<Response>): Promise<Try> =>
  p.then(
    (res) => ({ ok: true as const, res }),
    (e) => ({ ok: false as const, why: e instanceof BoxError ? e.message : thrownToken(e) }),
  );

/**
 * The first box try, hedged (#1554): `first` is asked; when it has sent no headers after `hedgeMs` (and has not
 * failed or answered), `spare` is asked too, and the first good answer wins while the other is aborted (its
 * Try is then `hedge_lost`). `hedged: false` means the hedge never fired: `a` is the first box's try, exactly
 * as an unhedged try would have ended, and the caller goes on as before.
 */
async function hedgedFirstTry(
  request: Request,
  env: Env,
  first: Box,
  spare: Box,
  isFirst: boolean,
  deadline: number,
  hedgeMs: number,
): Promise<{ hedged: false; a: Try } | { hedged: true; a: Try; b: Try }> {
  const kind: BoxKind = 'page';
  const lostA = new AbortController();
  let headersIn: () => void = () => {};
  const headers = new Promise<'headers'>((ok) => (headersIn = () => ok('headers')));
  const a = settle(fetchBox(request, env, first, kind, isFirst, deadline, { lost: lostA.signal, onHeaders: headersIn }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const fire = new Promise<'hedge'>((ok) => (timer = setTimeout(() => ok('hedge'), hedgeMs)));
  const early = await Promise.race([a.then(() => 'a' as const), headers, fire]);
  clearTimeout(timer);
  if (early !== 'hedge' || Date.now() >= deadline) return { hedged: false, a: await a };
  const lostB = new AbortController();
  const b = settle(fetchBox(request, env, spare, kind, false, deadline, { lost: lostB.signal }));
  const tagged = [a.then((t) => ({ who: 'a' as const, t })), b.then((t) => ({ who: 'b' as const, t }))];
  const one = await Promise.race(tagged);
  if (one.t.ok) {
    // The winner: abort the other at once, and wait for it to end, so its Try says `hedge_lost`.
    (one.who === 'a' ? lostB : lostA).abort();
  }
  let [ta, tb] = await Promise.all([a, b]);
  // Both whole before the abort landed: the race's winner stays the winner, the other body is dropped.
  if (one.t.ok && ta.ok && tb.ok) {
    if (one.who === 'a') {
      discard(tb.res);
      tb = { ok: false, why: 'hedge_lost' };
    } else {
      discard(ta.res);
      ta = { ok: false, why: 'hedge_lost' };
    }
  }
  return { hedged: true, a: ta, b: tb };
}

/**
 * A box that failed with one of these rendered (or was rendering) the page: the fault is the
 * page or the data both boxes read, not the box, so the next box is not asked to render it
 * again (#904 review 914-1, 914-5). Vercel answers.
 */
const PAGE_FAULTS = new Set(['soft_error', 'body_timeout']);

/**
 * Try the boxes in this bucket's order, skipping any whose breaker is open (unless every
 * box is open: then none is tried), all within one deadline (BOX_DEADLINE_MS from the first
 * try): a box is not tried once it has passed, and is not listed as failed for it.
 * `retryOn404` is for assets: a page rendered by a box that has deployed a release may ask
 * a box that has not yet for a new chunk; the box that rendered it has the file.
 */
async function tryBoxes(
  request: Request,
  env: Env,
  bucket: number | null,
  retryOn404 = false,
  after: { errors: string[]; tried: number; deadline: number } | null = null,
  percent = percentOf(env),
  answerKind: 'page' | 'image' = 'page',
): Promise<BoxAnswer | { res: null; errors: string[]; hedge?: Hedge }> {
  // `after`: the shared path was tried first and failed (#1111); its error, its try (so the
  // first box gets BOX_TIMEOUT_MS, not the first-try timeout) and its deadline carry on.
  const errors: string[] = after ? after.errors.slice() : [];
  // The buckets under this request's own share split evenly over the boxes (a bot's is BOT_PERCENT).
  const order = boxOrder(boxes(env), bucket, percent);
  let notFound: BoxAnswer | null = null;
  let tried = after?.tried ?? 0;
  const deadline = after?.deadline ?? Date.now() + ms(env.BOX_DEADLINE_MS, DEFAULT_DEADLINE_MS);
  // Images keep their own breaker per box (#1561): a slow or failing image must not move a box's page
  // readers, and an image that succeeds must not clear the failures its pages have run up.
  const keyOf = (box: Box) => (answerKind === 'image' ? imageBreakerKey(box.binding) : box.binding);
  // The hedged first try (#1554): pages and API calls only, GET/HEAD only, on the first box binding tried.
  const hedgeMs = !retryOn404 && answerKind === 'page' && hedgeable(request) ? hedgeMsOf(env) : 0;
  let hedgeDone = false;
  let hedge: Hedge | undefined;
  const asked = new Set<Box>();
  for (const [i, box] of order.entries()) {
    if (asked.has(box)) continue; // the hedge's box: already asked
    const key = keyOf(box);
    if (breakerOpen(key)) {
      errors.push(`${box.label}:breaker_open`);
      continue;
    }
    if (tried > 0 && Date.now() >= deadline) break;
    const spare = !hedgeDone && hedgeMs > 0 ? order.slice(i + 1).find((b) => !breakerOpen(keyOf(b))) : undefined;
    hedgeDone = true;
    // Only when the hedge comes before this try's own header time: otherwise it would never fire.
    const isFirst = tried === 0;
    const headerMs = isFirst ? firstTimeoutMs(env, coloOf(request)) : ms(env.BOX_TIMEOUT_MS, DEFAULT_TIMEOUT_MS);
    if (spare && hedgeMs < headerMs) {
      tried++;
      const h = await hedgedFirstTry(request, env, box, spare, isFirst, deadline, hedgeMs);
      if (h.hedged) {
        asked.add(spare);
        tried++;
        let won: BoxAnswer | null = null;
        for (const [bx, t] of [[box, h.a], [spare, h.b]] as const) {
          if (t.ok) {
            noteBox(keyOf(bx), true);
            won = { res: t.res, box: bx, errors, hedge: { state: bx === box ? 'first' : 'second', from: box.label } };
          } else if (t.why === 'hedge_lost') {
            // The other box answered first. A first box that lost counts toward its breaker (a hung box must still
            // open it), but is no error: it did not time out. The hedge's box that lost was only later.
            if (bx === box) noteBox(keyOf(bx), false);
          } else {
            noteBox(keyOf(bx), false);
            errors.push(`${bx.label}:${t.why}`);
          }
        }
        if (won) return won;
        hedge = { state: 'none', from: box.label };
        if ([h.a, h.b].some((t) => !t.ok && PAGE_FAULTS.has(t.why))) break;
        continue;
      }
      if (h.a.ok) {
        noteBox(key, true);
        return { res: h.a.res, box, errors };
      }
      noteBox(key, false);
      errors.push(`${box.label}:${h.a.why}`);
      if (PAGE_FAULTS.has(h.a.why)) break;
      continue;
    }
    try {
      const res = await fetchBox(request, env, box, retryOn404 ? 'asset' : answerKind, tried++ === 0, deadline);
      noteBox(key, true);
      if (retryOn404 && res.status === 404) {
        notFound ??= { res, box, errors: errors.slice() };
        errors.push(`${box.label}:not_found`);
        continue;
      }
      return { res, box, errors };
    } catch (e) {
      const why = e instanceof BoxError ? e.message : thrownToken(e);
      // An image 5xx is the route's word on its source (502 when our image host has no such file): Vercel is
      // asked, but the box is not marked failing for images either, or missing scans would close it (#1561).
      if (!(answerKind === 'image' && /^status_5\d\d$/.test(why))) noteBox(key, false);
      errors.push(`${box.label}:${why}`);
      if (PAGE_FAULTS.has(why)) break;
    }
  }
  if (notFound) return notFound;
  return { res: null, errors, hedge };
}

function firstReason(errors: string[]): string {
  if (errors.length === 0) return 'network';
  // The reason recorded for a fallback is the first box's error, without the box name, so
  // the existing counters (`status_502`, `timeout`, `network`) keep their meaning.
  return errors[0].split(':').slice(1).join(':') || 'network';
}

/** Should this Vercel-path request be recorded? One in VERCEL_SAMPLE, weighted. */
function vercelSample(env: Env, rand: () => number): number {
  const n = Math.floor(Number(env.VERCEL_SAMPLE));
  const every = Number.isFinite(n) && n >= 1 ? n : DEFAULT_VERCEL_SAMPLE;
  return every === 1 || rand() < 1 / every ? every : 0;
}

export type BucketOf = (request: Request, env: Env) => Promise<number | null>;

export async function handle(
  request: Request,
  env: Env,
  fetchImpl: Fetcher = fetch,
  ctx: Ctx | null = null,
  cache: EdgeCache | null = defaultCache(),
  bucketOf: BucketOf = bucketFor,
  rand: () => number = Math.random,
): Promise<Response> {
  const t0 = Date.now();
  const url = new URL(request.url);
  const path = url.pathname;

  // The reader pass: tell Vercel the reader's network, then step aside.
  if (path === READER_PASS_PATH) return fetchImpl(withReaderNetwork(request));
  // Pages only (the door check guards pages): a pass from another network is refused, and every
  // pass is counted against the network it came from.
  if (!isBoxAssetPath(path) && !isAppAssetPath(path) && !isApiPath(path) && path !== IMAGE_PATH) {
    const verdict = readerPassVerdict(request);
    // A link prefetch is the browser guessing, not the reader opening a book: not counted.
    if (verdict && !request.headers.has('next-router-prefetch')) recordPassSighting(request, env, verdict);
    if ((verdict === 'copied' || verdict === 'malformed') && (request.method === 'GET' || request.method === 'HEAD')) return refuseCopiedPass(request);
  }

  // The box build's assets: only a box page asks for them, so there is nothing on Vercel
  // to fall back to. A failure of every box is counted and answered as a plain 502.
  if (isBoxAssetPath(path)) {
    // Only the apex serves box assets: the workers.dev or a preview hostname must never
    // proxy the box with the secret (#904 N1). wrangler.toml turns those hostnames off too.
    if (url.hostname !== APEX_HOST) return new Response('', { status: 404 });
    if (boxes(env).length === 0 || !env.BOX_SECRET || request.method !== 'GET') return fetchImpl(request);
    // The hashed static files are kept at the edge (#928): a hit never reaches a box, and is
    // counted as the box `cache` with edge cache `hit`, as a page hit is, so the stop leaves
    // it out of its share (scripts/audit/web-origin-fallbacks.mjs).
    const useCache = !!cache && cacheableAssetRequest(request, env);
    const asked = assetAskedBy(request);
    // A crawler rendering a box page (Googlebot's renderer) asks for its files too: counted apart (#1314).
    const who = isBot(request.headers.get('user-agent')) ? 'bot' : '';
    const key = useCache ? new Request(boxAssetCacheKey(request.url), { method: 'GET' }) : null;
    if (useCache && key) {
      let hit: Response | undefined;
      try {
        hit = await cache!.match(key);
      } catch {
        hit = undefined; // a cache failure is a miss, never an error answer
      }
      if (hit) {
        record(env, 'box', 'asset', 'asset', Date.now() - t0, hit.status, { box: 'cache', cache: 'hit', asked, who });
        const out = withHeaders(hit, 'box', 'hit');
        out.headers.delete('set-cookie'); // a cached answer never sets a cookie, whatever went in
        return out;
      }
    }
    const bucket = await bucketOf(request, env);
    const got = await tryBoxes(request, env, bucket, true);
    if (got.res) {
      const a = got as BoxAnswer;
      let res = a.res;
      let state: CacheState = useCache ? 'miss' : 'bypass';
      if (useCache && key && storableAsset(res)) {
        // One stream for the cache, one for the reader. A body that breaks fails the put,
        // so nothing half-written is kept.
        const [toCache, toReader] = res.body ? res.body.tee() : [null, null];
        const put = cache!.put(key, storedAsset(new Response(toCache, res))).catch(() => {});
        if (ctx) ctx.waitUntil(put);
        res = new Response(toReader, res);
      } else if (useCache) {
        state = 'bypass';
      }
      record(env, 'box', a.errors.length ? 'failover' : 'asset', 'asset', Date.now() - t0, res.status, {
        box: a.box.label,
        cache: state,
        error: a.errors.join(' '),
        asked,
        who,
      });
      return withHeaders(res, 'box', state);
    }
    record(env, 'fallback', firstReason(got.errors), 'asset', Date.now() - t0, 502, { error: got.errors.join(' '), asked, who });
    return new Response('', { status: 502, headers: { 'X-SL-Origin': 'box-failed' } });
  }

  // The app box (#1987): its own files and health check, then sign-in, signed-in readers, admin and writes.
  // At APP_PERCENT 0 (the default) isAppRequest() is never asked: every request takes the path below, as before.
  if (isAppAssetPath(path)) return handleAppAsset(request, env, fetchImpl, t0);
  if (appMode(env) !== 'off' && isAppRequest(request)) {
    const answered = await handleApp(request, env, fetchImpl, bucketOf, t0);
    if (answered) return answered;
  }

  if (path === IMAGE_PATH) return handleImage(request, env, fetchImpl, bucketOf, rand, t0);
  if (isApiPath(path)) return handleApi(request, env, fetchImpl, bucketOf, rand, t0);

  const decision = decide(request, env, await bucketOf(request, env));
  const family = decision.family ?? '';
  if (decision.target === 'vercel') {
    // Untouched: the very Response Vercel sent, no header added (#904 item 5).
    const res = await fetchImpl(request);
    const weight = vercelSample(env, rand);
    if (weight) record(env, 'vercel', decision.reason, 'page', Date.now() - t0, res.status, { family, weight });
    return res;
  }

  const colo = coloOf(request);

  // The staff outage test (#902, #1602): both origins are treated as failed; no box, no Vercel.
  if (forcedOutage(request, env, decision)) {
    const stored = await findStored(request, env, cache, decision.reason);
    if (stored) {
      record(env, 'stored', 'forced', 'page', Date.now() - t0, 200, { family, box: 'stored', cache: 'hit', error: 'forced', who: decision.reason, colo });
      return storedAnswer(stored);
    }
    record(env, 'stored', 'forced_none', 'page', Date.now() - t0, 503, { family, error: 'forced', who: decision.reason, colo });
    return new Response('No stored copy of this page in this data centre.\n', {
      status: 503,
      headers: { 'X-SL-Origin': 'stored-none', 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }

  // The shared copy first (#1111): one zone-cache copy for every data centre.
  let after: { errors: string[]; tried: number; deadline: number } | null = null;
  const origin = sharedOrigin(env);
  if (origin && sharedNotUsedWhy(request, env, decision.reason) === '') {
    const deadline = Date.now() + ms(env.BOX_DEADLINE_MS, DEFAULT_DEADLINE_MS);
    try {
      const res = await fetchShared(request, env, origin, deadline, fetchImpl);
      const { state, status } = sharedCacheState(res);
      // Only an answer that reached a box says the path to the boxes works: a hit never touched one,
      // and counting it would keep the breaker shut while every miss times out.
      if (state !== 'hit') noteBox(SHARED_LABEL, true);
      if (res.status === 404) {
        // As a box 404 (#904 N4): Vercel, which reads the primary, decides.
        discard(res);
        const v = await fetchImpl(request);
        record(env, 'vercel', 'box_404', 'page', Date.now() - t0, v.status, {
          family,
          box: SHARED_LABEL,
          error: `${SHARED_LABEL}:404`,
          who: decision.reason,
          colo,
        });
        return withHeaders(v, 'vercel-fallback');
      }
      record(env, 'box', decision.reason, 'page', Date.now() - t0, res.status, {
        family,
        box: SHARED_LABEL,
        cache: state,
        who: decision.reason,
        why: state === 'bypass' ? `shared_${status}`.slice(0, 32) : '',
        colo,
      });
      let answer = res;
      if (storedCopyMode(env) !== 'off' && res.status === 200 && state !== 'bypass') {
        // The stored copy (#1602): the page is whole and checked (fetchShared()); keep it after the answer.
        // Never from an answer the zone itself declined to keep (`bypass`): what was not fit to share for
        // ten minutes is not kept for a week.
        const text = await res.text();
        keepStoredCopy(request, text, res, env, ctx, cache, decision.reason, 'shared');
        answer = new Response(text, res);
      }
      const out = withHeaders(answer, 'box', state);
      out.headers.set('X-SL-Edge-Copy', SHARED_LABEL);
      out.headers.delete('set-cookie'); // checked in fetchShared(); a shared copy never sets one
      return out;
    } catch (e) {
      noteBox(SHARED_LABEL, false);
      const why = e instanceof BoxError ? e.message : thrownToken(e);
      const errors = [`${SHARED_LABEL}:${why}`];
      if (PAGE_FAULTS.has(why)) {
        // The page itself failed (soft_error, body_timeout): a box would render it the same way.
        console.log(JSON.stringify({ fallback: why, errors, path, ms: Date.now() - t0 }));
        return fallbackPage(request, env, fetchImpl, cache, decision, why, errors, t0);
      }
      after = { errors, tried: 1, deadline };
    }
  }

  // The boxes' own bindings: the path before #1111, and the fallback after the shared copy failed
  // (then the Cache API is left alone: the shared copy is this page's edge copy).
  // A bot never reads or writes the Cache API copy either (#1314): a reader's stored page must not
  // answer a crawler the proxy would have redirected (#1109).
  // Except the crawlers' own copy of a book's front page (#1717), under its own key: a named search
  // crawler never reads or writes the readers' key, nor a reader this one. Every other bot request
  // is a box render as before: no copy read, none written.
  const bot = decision.reason === 'bot';
  const requestWhy = after
    ? 'shared_failed'
    : bot
      ? cache ? crawlerCopyNotUsedWhy(request, env, decision.reason) : 'bot'
      : cache ? requestNotStoredWhy(request, env) : 'off';
  const useCache = !!cache && requestWhy === '';
  const key = useCache ? new Request(bot ? crawlerCopyKey(request.url) : boxCacheKey(request.url), { method: 'GET' }) : null;
  if (useCache && key) {
    let hit: Response | undefined;
    try {
      hit = await cache!.match(key);
    } catch {
      hit = undefined; // a cache failure is a miss, never an error page
    }
    if (hit) {
      record(env, 'box', decision.reason, 'page', Date.now() - t0, hit.status, { family, box: 'cache', cache: 'hit', who: decision.reason, colo });
      const out = withHeaders(fromStored(hit), 'box', 'hit');
      if (bot) out.headers.set('X-SL-Edge-Copy', 'crawler');
      return out;
    }
  }

  const got = await tryBoxes(request, env, decision.bucket, false, after, shareFor(env, decision));
  if (got.res && got.res.status === 404) {
    // A box 404 for a page (#904 N4): the box's replica may lag an import, so Vercel, which
    // reads the primary, decides. Counted as `box_404` with Vercel's status: a 200 there is
    // a box that is wrong, which the stop counts (scripts/audit/web-origin-fallbacks.mjs).
    const a = got as BoxAnswer;
    discard(a.res);
    const res = await fetchImpl(request);
    record(env, 'vercel', 'box_404', 'page', Date.now() - t0, res.status, {
      family,
      box: a.box.label,
      error: [...a.errors, `${a.box.label}:404`].join(' '),
      who: decision.reason,
      hedge: a.hedge,
    });
    return withHeaders(res, 'vercel-fallback');
  }
  if (got.res) {
    const a = got as BoxAnswer;
    let state: CacheState = useCache ? 'miss' : 'bypass';
    let res = a.res;
    const why = useCache ? answerNotStoredWhy(res) : requestWhy;
    const ttl = useCache && !why ? edgeTtl(res, env) : 0;
    if (useCache && key && ttl > 0) {
      // The body is already whole and checked (fetchBox): one copy for the cache, one for the reader.
      const text = await res.text();
      const put = cache!.put(key, storedCopy(new Response(text, res), ttl)).catch(() => {});
      if (ctx) ctx.waitUntil(put);
      // The stored copy (#1602), only when STORED_COPY is on: the same page, kept longer under its own key.
      if (storedCopyMode(env) !== 'off') keepStoredCopy(request, text, res, env, ctx, cache, decision.reason, 'cache');
      res = new Response(text, res);
    } else if (useCache) {
      state = 'bypass';
    }
    record(env, 'box', a.errors.length ? 'failover' : decision.reason, 'page', Date.now() - t0, res.status, {
      family,
      box: a.box.label,
      cache: state,
      error: a.errors.join(' '),
      who: decision.reason,
      why: state === 'bypass' ? why : '',
      colo,
      hedge: a.hedge,
    });
    return withHeaders(res, 'box', state);
  }

  const why = firstReason(got.errors);
  console.log(JSON.stringify({ fallback: why, errors: got.errors, path, ms: Date.now() - t0 }));
  return fallbackPage(request, env, fetchImpl, cache, decision, why, got.errors, t0, got.hedge);
}

/**
 * An API call (#1539): decideApi(), then a box, else Vercel. Kind `api` in the counters. Never the
 * edge caches (an API answer may depend on query and headers the page keys leave out) and never the
 * shared copy: a box answers it, or Vercel does. A box 404 is checked with Vercel (replica lag), as
 * for a page; a box that fails, is slow or answers 5xx is covered by Vercel.
 */
async function handleApi(
  request: Request,
  env: Env,
  fetchImpl: Fetcher,
  bucketOf: BucketOf,
  rand: () => number,
  t0: number,
): Promise<Response> {
  // API_PERCENT unset or 0: no bucket asked, nothing read; the very Response Vercel sent.
  const decision = decideApi(request, env, apiPercentOf(env) > 0 ? await bucketOf(request, env) : null);
  if (decision.target === 'vercel') {
    const res = await fetchImpl(request);
    const weight = vercelSample(env, rand);
    if (weight) record(env, 'vercel', decision.reason, 'api', Date.now() - t0, res.status, { weight });
    return res;
  }
  const got = await tryBoxes(request, env, decision.bucket, false, null, apiPercentOf(env));
  if (got.res && got.res.status === 404) {
    const a = got as BoxAnswer;
    discard(a.res);
    const res = await fetchImpl(request);
    record(env, 'vercel', 'box_404', 'api', Date.now() - t0, res.status, {
      box: a.box.label,
      error: [...a.errors, `${a.box.label}:404`].join(' '),
      who: decision.reason,
      hedge: a.hedge,
    });
    return withHeaders(res, 'vercel-fallback');
  }
  if (got.res) {
    const a = got as BoxAnswer;
    record(env, 'box', a.errors.length ? 'failover' : decision.reason, 'api', Date.now() - t0, a.res.status, {
      box: a.box.label,
      cache: 'bypass',
      error: a.errors.join(' '),
      who: decision.reason,
      colo: coloOf(request),
      hedge: a.hedge,
    });
    return withHeaders(a.res, 'box', 'bypass');
  }
  const why = firstReason(got.errors);
  console.log(JSON.stringify({ fallback: why, errors: got.errors, path: new URL(request.url).pathname, ms: Date.now() - t0 }));
  const res = await fetchImpl(request);
  record(env, 'fallback', why, 'api', Date.now() - t0, res.status, { error: got.errors.join(' '), who: decision.reason, hedge: got.hedge });
  return withHeaders(res, 'vercel-fallback');
}

/**
 * An `/api/image` call (#1561): decideImage(), then a box, else Vercel. Kind `image` in the counters.
 *
 * The shared copy first (BOX_SHARED, #1111), kept IMAGE_EDGE_TTL_S at the edge: Cloudflare's zone cache answers
 * almost no `/api/image` call today (1K of 112K on 25 November, #1095), so without a copy every call in the share
 * would be a resize on a box, and a repeat would be slower than Vercel's own cache. Not for a width above reading
 * size: the route answers that one `private, no-store`, and the shared path's status TTL would keep it anyway.
 * Then the boxes' own bindings, never stored. A box 404 is checked with Vercel, as for a page; a box that fails,
 * is slow or answers 5xx is covered by Vercel. A box 4xx (400, 413, 429) is the route's own answer, passed on.
 */
async function handleImage(
  request: Request,
  env: Env,
  fetchImpl: Fetcher,
  bucketOf: BucketOf,
  rand: () => number,
  t0: number,
): Promise<Response> {
  // IMAGE_PERCENT unset or 0: no bucket asked, nothing read; the very Response Vercel sent.
  const decision = decideImage(request, env, imagePercentOf(env) > 0 ? await bucketOf(request, env) : null);
  if (decision.target === 'vercel') {
    const res = await fetchImpl(request);
    const weight = vercelSample(env, rand);
    if (weight) record(env, 'vercel', decision.reason, 'image', Date.now() - t0, res.status, { weight });
    return res;
  }
  const colo = coloOf(request);
  const percent = imagePercentOf(env);
  const deadline = Date.now() + ms(env.BOX_DEADLINE_MS, DEFAULT_DEADLINE_MS);
  let after: { errors: string[]; tried: number; deadline: number } | null = null;

  const origin = sharedOrigin(env);
  const notShared = imageSharedNotUsedWhy(request, env, decision.reason);
  if (origin && notShared === '') {
    try {
      const res = await fetchShared(request, env, origin, deadline, fetchImpl, 'image');
      const { state, status } = sharedCacheState(res);
      if (state !== 'hit') noteBox(SHARED_IMAGE_KEY, true);
      if (res.status === 404) {
        discard(res);
        const v = await fetchImpl(request);
        record(env, 'vercel', 'box_404', 'image', Date.now() - t0, v.status, {
          box: SHARED_LABEL,
          error: `${SHARED_LABEL}:404`,
          who: decision.reason,
          colo,
        });
        return withHeaders(v, 'vercel-fallback');
      }
      record(env, 'box', decision.reason, 'image', Date.now() - t0, res.status, {
        box: SHARED_LABEL,
        cache: state,
        who: decision.reason,
        why: state === 'bypass' ? `shared_${status}`.slice(0, 32) : '',
        colo,
      });
      const out = withHeaders(res, 'box', state);
      out.headers.set('X-SL-Edge-Copy', SHARED_LABEL);
      out.headers.delete('set-cookie');
      return out;
    } catch (e) {
      const why = e instanceof BoxError ? e.message : thrownToken(e);
      if (!/^status_5\d\d$/.test(why)) noteBox(SHARED_IMAGE_KEY, false);
      const errors = [`${SHARED_LABEL}:${why}`];
      if (why === 'timeout') {
        // A box took IMAGE_BOX_TIMEOUT_MS on this image and is likely still resizing it: a second box would
        // resize it again in the deadline's last second. Vercel answers.
        const v = await fetchImpl(request);
        record(env, 'fallback', why, 'image', Date.now() - t0, v.status, { error: errors.join(' '), who: decision.reason, colo });
        return withHeaders(v, 'vercel-fallback');
      }
      after = { errors, tried: 1, deadline };
    }
  }

  const got = await tryBoxes(request, env, decision.bucket, false, after ?? { errors: [], tried: 0, deadline }, percent, 'image');
  if (got.res && got.res.status === 404) {
    const a = got as BoxAnswer;
    discard(a.res);
    const res = await fetchImpl(request);
    record(env, 'vercel', 'box_404', 'image', Date.now() - t0, res.status, {
      box: a.box.label,
      error: [...a.errors, `${a.box.label}:404`].join(' '),
      who: decision.reason,
      colo,
    });
    return withHeaders(res, 'vercel-fallback');
  }
  if (got.res) {
    const a = got as BoxAnswer;
    record(env, 'box', a.errors.length ? 'failover' : decision.reason, 'image', Date.now() - t0, a.res.status, {
      box: a.box.label,
      cache: 'bypass',
      error: a.errors.join(' '),
      who: decision.reason,
      why: after ? 'shared_failed' : notShared,
      colo,
    });
    return withHeaders(a.res, 'box', 'bypass');
  }
  const why = firstReason(got.errors);
  console.log(JSON.stringify({ fallback: why, errors: got.errors, path: IMAGE_PATH, ms: Date.now() - t0 }));
  const res = await fetchImpl(request);
  record(env, 'fallback', why, 'image', Date.now() - t0, res.status, { error: got.errors.join(' '), who: decision.reason, colo });
  return withHeaders(res, 'vercel-fallback');
}

// ── The app box (#1987) ─────────────────────────────────────────────────────
//
// Everything a reader box must never do (it holds no write login and never sees a signed-in reader) goes to a
// separate app box (infrastructure/app-box): sign-in, a signed-in reader on any page this Worker runs on, admin,
// keyed and write API calls, MCP. Dark by default: at APP_PERCENT 0 none of this runs but /_app/* (the box's own
// files and health check, which exist on no other origin). Vercel stays the fallback, and returning every app
// path to Vercel is APP_PERCENT=0 (#1986 piece 7).

/** The app box's own files (its build's asset prefix, make-env.mjs SL_ASSET_PREFIX) and `/_app/healthz`. */
export const APP_ASSET_PREFIX = '/_app/';
export const DEFAULT_APP_TIMEOUT_MS = 10_000;
/** Vercel refuses a request body over 4.5 MB; a bigger one is never sent to the app box (it could not be replayed). */
export const DEFAULT_APP_MAX_BODY_BYTES = 4_718_592;

/**
 * Pages and routes that are the app's whatever the caller carries: sign-in (Auth.js under /api/auth, the sign-in
 * pages, OAuth for MCP clients), the signed-in reader's own pages, admin and the platform, MCP.
 */
const APP_PATH_RE =
  /^\/(?:api\/auth|api\/mcp|admin|platform|account|login|auth|oauth|welcome|favorites|reading-history|upload)(?:\/|$)/;

export function isAppAssetPath(pathname: string): boolean {
  return pathname.startsWith(APP_ASSET_PREFIX);
}

/** APP_PERCENT read as a mode: `off` (0, unset, unparsable), `staff`, or `share` (1–100). */
export function appMode(env: Env): 'off' | 'staff' | 'share' {
  const raw = (env.APP_PERCENT ?? '').trim().toLowerCase();
  if (raw === 'staff') return 'staff';
  return share(raw) > 0 ? 'share' : 'off';
}

/** GET, HEAD and OPTIONS change nothing, so a failure may be asked again of Vercel. */
export function idempotent(method: string): boolean {
  return method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
}

/**
 * Is this a request for the app box (#1987)? Pure. The path (APP_PATH_RE), an Auth.js session cookie on any path,
 * or an /api call that writes (any method but GET/HEAD/OPTIONS) or carries a key (`Authorization`). Also any other
 * method that writes on any path (a server action posts to its page). No bot rule: a keyed client is a script.
 */
export function isAppRequest(request: Request): boolean {
  const url = new URL(request.url);
  if (APP_PATH_RE.test(url.pathname)) return true;
  if (!idempotent(request.method)) return true;
  if (isApiPath(url.pathname) && request.headers.has('authorization')) return true;
  for (const name of parseCookies(request.headers.get('cookie')).keys()) if (SESSION_COOKIE_RE.test(name)) return true;
  return false;
}

/** `APP_APP1` → `app1`: the app box's name in the counters. */
export function appLabel(binding: string): string {
  return binding.replace(/^APP_/, '').toLowerCase();
}

/** The app boxes this Worker can reach (APP_BINDINGS whose binding exists on env), as boxes(). */
export function appBoxes(env: Env): Box[] {
  const out: Box[] = [];
  for (const b of parseBoxBindings(env.APP_BINDINGS)) {
    const fetcher = (env as unknown as Record<string, unknown>)[b.binding] as BoxBinding | undefined;
    if (!fetcher || typeof fetcher.fetch !== 'function') continue;
    out.push({ ...b, label: appLabel(b.binding), fetcher });
  }
  return out;
}

/** The breaker key of an app box: apart from any reader box's. */
export function appBreakerKey(binding: string): string {
  return `app:${binding}`;
}

/**
 * Which origin an app request goes to, and why. Pure. As decideApi(), but no bot or method rule (the app box
 * is for exactly those callers) and its own secret. `off` sends nobody, staff included.
 */
export function decideApp(request: Request, env: Env, bucket: number | null): Decision {
  const base = { bucket };
  const vercel = (reason: string): Decision => ({ target: 'vercel', reason, ...base });
  const mode = appMode(env);
  if (mode === 'off') return vercel('app_off');
  if (appBoxes(env).length === 0 || !env.APP_SECRET) return vercel('unconfigured');
  // Partner hosts keep their own sign-in on Vercel (tenant-lockdown.md); routes are on the apex only anyway.
  if (new URL(request.url).hostname !== APEX_HOST) return vercel('host');
  const staff = parseCookies(request.headers.get('cookie')).get(STAFF_COOKIE);
  if (staff && env.STAFF_TOKEN && timingSafeEqual(staff, env.STAFF_TOKEN)) return { target: 'box', reason: 'staff', ...base };
  if (mode === 'staff') return vercel('app_staff_only');
  if (bucket === null) return vercel('no_address');
  if (bucket < share(env.APP_PERCENT)) return { target: 'box', reason: 'bucket', ...base };
  return vercel('bucket');
}

/** The request as the app box receives it: path, query, method and body, its own secret, the client's address. */
export function appRequest(request: Request, env: Env, origin: string, body: ArrayBuffer | null): Request {
  const src = new URL(request.url);
  const url = new URL(src.pathname + src.search, origin);
  const headers = new Headers(request.headers);
  headers.set('X-SL-Origin-Secret', env.APP_SECRET ?? '');
  headers.delete('X-SL-Operator-Pass');
  const cf = (request as unknown as { cf?: { country?: string } }).cf;
  headers.set('X-SL-Client-IP', request.headers.get('cf-connecting-ip') ?? '');
  headers.set('X-SL-Client-Country', cf?.country ?? request.headers.get('cf-ipcountry') ?? '');
  return new Request(url.toString(), { method: request.method, headers, body, redirect: 'manual' });
}

/**
 * Thrown errors after which a request with a body is replayed on Vercel: the box was never reached (the tunnel
 * is down, or nothing listens behind it), so nothing was written. Any other failure of a write (a timeout, a
 * connection that broke mid-answer) may have written, and the reader gets a 502 rather than a second write.
 */
const NOT_REACHED = new Set(['breaker_open', 'proxy_destination_unavailable', 'proxy_destination_not_found', 'proxy_connection_refused']);

/** One app box try: its answer (headers in APP_TIMEOUT_MS, streamed), or the error token. Never reads the body. */
async function fetchApp(box: Box, req: Request, env: Env): Promise<{ res: Response; why: '' } | { res: null; why: string }> {
  const key = appBreakerKey(box.binding);
  if (breakerOpen(key)) return { res: null, why: 'breaker_open' };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('app_timeout')), ms(env.APP_TIMEOUT_MS, DEFAULT_APP_TIMEOUT_MS));
  const aborted = onAbort(ctrl.signal, () => 'timeout');
  aborted.catch(() => {});
  try {
    const res = await Promise.race([box.fetcher.fetch(req, { signal: ctrl.signal }), aborted]);
    noteBox(key, true);
    return { res, why: '' };
  } catch (e) {
    noteBox(key, false);
    return { res: null, why: e instanceof BoxError ? e.message : ctrl.signal.aborted ? 'timeout' : thrownToken(e) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * An app request (#1987), once isAppRequest() said so and APP_PERCENT is not 0. Returns null when decideApp()
 * keeps it on Vercel: the caller then handles it exactly as before this existed. Otherwise the app box answers,
 * streamed (MCP and sign-in redirects pass as they come), never stored at the edge. Its answer must be the app's
 * (`X-SL-Origin: app`, set by the box's Caddy on proxied answers only). Fallback to Vercel:
 *   - GET/HEAD/OPTIONS: any failure (thrown, timed out, unproven, 5xx);
 *   - a write: only when the box was certainly not reached (NOT_REACHED, or an unproven answer under 500, e.g.
 *     Caddy's 403 for a wrong secret); else 502 `X-SL-Origin: app-failed`, never a second write.
 * A body without Content-Length, or over APP_MAX_BODY_BYTES, stays on Vercel (it could not be replayed).
 */
async function handleApp(request: Request, env: Env, fetchImpl: Fetcher, bucketOf: BucketOf, t0: number): Promise<Response | null> {
  const decision = decideApp(request, env, await bucketOf(request, env));
  if (decision.target === 'vercel') return null;
  const safe = idempotent(request.method);
  let body: ArrayBuffer | null = null;
  if (!safe && request.body) {
    const len = request.headers.get('content-length');
    if (len === null || !(Number(len) <= ms(env.APP_MAX_BODY_BYTES, DEFAULT_APP_MAX_BODY_BYTES))) return null;
    body = await request.arrayBuffer();
  }
  const colo = coloOf(request);
  const box = boxOrder(appBoxes(env), decision.bucket, appMode(env) === 'share' ? share(env.APP_PERCENT) : 100)[0];
  const got = await fetchApp(box, appRequest(request, env, box.origin, body), env);
  let why = got.why;
  let replay = safe || NOT_REACHED.has(why);
  if (got.res) {
    const res = got.res;
    const proven = (res.headers.get('x-sl-origin') ?? '').toLowerCase() === 'app';
    // A proven answer is the app's own, a 4xx or a write's 5xx included: passed on as it streams.
    if (proven && (res.status < 500 || !safe)) {
      record(env, 'box', decision.reason, 'app', Date.now() - t0, res.status, { box: box.label, cache: 'bypass', who: decision.reason, colo });
      return withHeaders(res, 'app');
    }
    discard(res);
    why = `${proven ? 'status' : 'unproven'}_${res.status}`;
    // Unproven under 500 is Caddy's own answer before Next (403 wrong secret, 413 too big): nothing was written.
    // An unproven 5xx may be Caddy's after Next took the request, so a write is not replayed.
    replay = safe || (!proven && res.status < 500);
  }
  const error = `${box.label}:${why}`;
  console.log(JSON.stringify({ app_fallback: why, path: new URL(request.url).pathname, method: request.method, ms: Date.now() - t0 }));
  if (replay) {
    const v = await fetchImpl(body === null ? request : new Request(request, { body }));
    record(env, 'fallback', why, 'app', Date.now() - t0, v.status, { error, who: decision.reason, colo });
    return withHeaders(v, 'vercel-fallback');
  }
  record(env, 'fallback', why, 'app', Date.now() - t0, 502, { error: `${error} no_replay`, who: decision.reason, colo });
  return new Response('The request reached the app server and did not finish; it was not repeated. Please try again.\n', {
    status: 502,
    headers: { 'X-SL-Origin': 'app-failed', 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

/**
 * `/_app/*` (#1987): the app box's own build files and `/_app/healthz`, on the apex only. Exists on no other origin,
 * so it is sent to the app box whenever the Worker has one, whatever APP_PERCENT is (the uptime probe watches the
 * box while it is dark). No app box configured: passed on untouched, as before this route existed (Vercel's 404).
 */
async function handleAppAsset(request: Request, env: Env, fetchImpl: Fetcher, t0: number): Promise<Response> {
  const url = new URL(request.url);
  if (url.hostname !== APEX_HOST) return new Response('', { status: 404 });
  const box = appBoxes(env)[0];
  if (!box || !env.APP_SECRET || (request.method !== 'GET' && request.method !== 'HEAD')) return fetchImpl(request);
  const got = await fetchApp(box, appRequest(request, env, box.origin, null), env);
  const asked = assetAskedBy(request);
  if (got.res && (got.res.headers.get('x-sl-origin') ?? '').toLowerCase() === 'app' && got.res.status < 500) {
    record(env, 'box', 'asset', 'app', Date.now() - t0, got.res.status, { box: box.label, cache: 'bypass', asked });
    return withHeaders(got.res, 'app');
  }
  const why = got.res ? `${(got.res.headers.get('x-sl-origin') ?? '').toLowerCase() === 'app' ? 'status' : 'unproven'}_${got.res.status}` : got.why;
  if (got.res) discard(got.res);
  record(env, 'fallback', why, 'app', Date.now() - t0, 502, { error: `${box.label}:${why}`, asked });
  return new Response('', { status: 502, headers: { 'X-SL-Origin': 'app-failed', 'Cache-Control': 'no-store' } });
}

/**
 * The Worker's entry: any exception inside handle() is answered by Vercel, never by
 * Cloudflare's error 1101, and is counted (outcome `error`) so the stop can see it (#904 item 4).
 */
export async function failOpen(
  request: Request,
  env: Env,
  fetchImpl: Fetcher = fetch,
  ctx: Ctx | null = null,
  run: () => Promise<Response> = () => handle(request, env, fetchImpl, ctx),
): Promise<Response> {
  const t0 = Date.now();
  // Kept before handle() reads anything, so a thrown error can still forward the request.
  const spare = request.method === 'GET' || request.method === 'HEAD' ? null : request.clone();
  try {
    return await run();
  } catch (e) {
    const p = new URL(request.url).pathname;
    const kind = isBoxAssetPath(p) ? 'asset' : isAppAssetPath(p) ? 'app' : p === IMAGE_PATH ? 'image' : isApiPath(p) ? 'api' : 'page';
    record(env, 'error', 'exception', kind, Date.now() - t0, 0, { error: String((e as Error)?.message ?? e).slice(0, 120) });
    return fetchImpl(spare ?? request);
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: Ctx): Promise<Response> {
    return withReaderStart(request, await failOpen(request, env, fetch, ctx), env);
  },
};
