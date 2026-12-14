import type { NextConfig } from "next";
import collectionRedirects from './src/lib/collection-redirects.json';
import { CSP_IMG_SRC } from './src/lib/csp-img-hosts';
import { pageStatusSources } from './src/lib/page-status';
import { MAP_THEMES, sourcesHref } from './src/lib/explore-maps';
import { assetPrefixFromEnv, boxBuildId, withAssetOrigin } from './src/lib/asset-prefix';
import { HTML_LIMITED_BOTS } from './src/lib/html-limited-bots';

// Partner hosts get their own robots.txt (src/app/robots-partner.txt). The same
// hosts as TENANT_SUBDOMAINS in src/proxy.ts; tests/unit/single-page-crawlers.test.ts
// holds the two equal.
const PARTNER_ROBOTS_HOSTS = '(bph|bhutan)\\.sourcelibrary\\.org';

// Unset on Vercel. Set only on the reader-origin box (#8384, trap 1).
const ASSETS = assetPrefixFromEnv(process.env.SL_ASSET_PREFIX);

const nextConfig: NextConfig = {
  reactCompiler: true,
  // Crawlers get title, canonical, robots and hreflang in <head>, not streamed into <body> (#1314).
  // The list replaces Next's own, which it contains (src/lib/html-limited-bots.ts).
  htmlLimitedBots: HTML_LIMITED_BOTS,
  // Box only: the prefix, and a build id both web boxes share (#904 item 6). Vercel: neither key.
  ...(ASSETS.assetPrefix ? { assetPrefix: ASSETS.assetPrefix, generateBuildId: async () => boxBuildId() } : {}),
  staticPageGenerationTimeout: 180, // Allow 3min for build-time pages (Atlas can be slow under load)
  trailingSlash: false, // Normalize URLs to prevent duplicate content (no trailing slash)
  // The type check runs in CI, not in the Vercel build. `next build` type-checks after compiling, in the same 8 GB
  // container, and that step is what was SIGKILLed for OOM on 2026-10-29 21:16 and 2026-10-30 13:54 (release
  // builds, cache restored, compile passed). Every PR already runs `npx tsc --noEmit` in the required `test` job
  // (.github/workflows/unit-tests.yml), and production builds only merged PRs, so the in-build check was a second
  // copy of the same gate. Run `npx tsc --noEmit` before opening a PR (CLAUDE.md).
  typescript: { ignoreBuildErrors: true },
  experimental: {
    // Turbopack's build cache (on by default since Next 16) is what pushed
    // prod builds into OOM (#5887). It grows ~0.05–0.3 GB per build inside
    // Vercel's build cache; at 1.5 GB Vercel throws the whole cache away, and
    // the clean compile that follows ran out of the builder's 8 GB about half
    // the time. Turning it off makes every compile a cold one, but a cold
    // compile WITHOUT the cache layer peaks ~25% lower (measured locally from
    // an empty .next, compile-only, two runs each: 5.72 → 4.28 GB) and writes
    // nothing to .next/cache/turbopack, so the reset never comes. Cost: the
    // ~40s a warm compile used to save. Re-measure before turning it back on.
    turbopackFileSystemCacheForBuild: false,
    // Prerender workers, set by hand because the default follows the machine.
    // Each worker queries production Atlas. On the 8-core Enhanced machine the
    // default of 7 timed out the /works prerender and failed 1 build of 2,
    // where the 3 workers of the 4-core machine hit the same timeouts and
    // finished (#8364).
    cpus: 3,
    proxyClientMaxBodySize: 50 * 1024 * 1024, // 50MB // TODO: Remove if frontend logic changes to smaller uploads at a time.
  },
  // pdfkit must stay an unbundled runtime require: bundling it rewrites
  // __dirname to a literal /ROOT/... path, so its constructor's
  // readFileSync(__dirname + '/data/Helvetica.afm') throws ENOENT in
  // production and every pdf-* download 500s ("Download failed", feedback
  // 2026-07-21). Externalizing keeps the real node_modules/pdfkit on disk,
  // .afm metrics and all. Local dev never catches this — node_modules is
  // present there — so verify PDF downloads on a deploy after touching this.
  serverExternalPackages: ['pdfkit'],
  // Belt-and-suspenders for the pdf-translation/pdf-facsimile download formats
  // (issue #3283): src/lib/pdf-fonts.ts reads the bundled Noto Serif TTFs via
  // a static `path.join(process.cwd(), 'src/assets/fonts/…')`, which Vercel's
  // build-time file tracer should already pick up automatically — this pins
  // it explicitly in case static analysis ever misses it. The pdfkit data pin
  // is the same insurance for the externalized package's font metrics.
  outputFileTracingIncludes: {
    // Gated static deck served from outside public/ (see src/app/talks/ai-case-study).
    '/talks/ai-case-study/[[...path]]': ['./src/content/talks/ai-case-study/**'],
    '/api/books/[id]/download': ['./src/assets/fonts/**', './src/assets/ornaments/**', './node_modules/pdfkit/js/data/**'],
    '/api/[tenant]/books/[id]/download': ['./src/assets/fonts/**', './src/assets/ornaments/**', './node_modules/pdfkit/js/data/**'],
  },
  // /api/image serves files from public/ by path (route.ts reads process.cwd()/public),
  // so it traces the whole folder and sits at the 220 MB size guard. The AI-partners
  // page's images are served statically and never through it: keep them out (#7710).
  // Article heroes are pre-sized AVIFs, served statically too (26 MB; #7956).
  // The Household Book's pictures go through next/image (ArticleImage), never /api/image (#2054).
  // What's new pictures go through next/image or are linked directly, never /api/image (#593).
  outputFileTracingExcludes: {
    '/api/image': ['./public/ai-partners/img/**', './public/articles/heroes/**', './public/articles/the-household-book/**', './public/updates/**'],
  },
  images: {
    formats: ['image/avif', 'image/webp'],
    qualities: [60, 75, 80, 85, 90], // 60: article heroes, under a dark gradient (ParallaxImage)
    minimumCacheTTL: 31536000, // 1 year — R2 images are immutable, maximize CDN cache hits
    deviceSizes: [640, 828, 1200, 1920], // Matches grid breakpoints: mobile, tablet, desktop, wide
    imageSizes: [150, 400, 800], // Matches thumbnail tiers: thumb, card, display
    remotePatterns: [
      // Cloudflare R2 (primary image storage)
      { protocol: 'https', hostname: 'images.sourcelibrary.org' },
      { protocol: 'https', hostname: 'pub-466c3b04936d401bb77b8978960b60c5.r2.dev' },
      // Vercel Blob CDN (legacy — kept during migration)
      { protocol: 'https', hostname: '*.public.blob.vercel-storage.com' },
      // AWS S3 (legacy book data)
      { protocol: 'https', hostname: '**.amazonaws.com' },
      // Internet Archive (IIIF images & downloads)
      { protocol: 'https', hostname: 'iiif.archive.org' },
      { protocol: 'https', hostname: 'archive.org' },
      // National Diet Library, Japan (IIIF) — hotlink-walled, so images
      // must be archived to R2; keep in sync with ARCHIVABLE_SOURCES.
      { protocol: 'https', hostname: 'dl.ndl.go.jp' },
      // Gallica (BnF)
      { protocol: 'https', hostname: 'gallica.bnf.fr' },
      // MDZ (Bavarian State Library)
      { protocol: 'https', hostname: 'api.digitale-sammlungen.de' },
      { protocol: 'https', hostname: 'stacks.stanford.edu' },
      // e-rara (Swiss rare books)
      { protocol: 'https', hostname: 'www.e-rara.ch' },
      // Vatican Library
      { protocol: 'https', hostname: 'digi.vatlib.it' },
      // Bodleian (Oxford)
      { protocol: 'https', hostname: 'iiif.bodleian.ox.ac.uk' },
      { protocol: 'https', hostname: 'digital.bodleian.ox.ac.uk' },
      // Cambridge Digital Library
      { protocol: 'https', hostname: 'cudl.lib.cam.ac.uk' },
      // HAB Wolfenbüttel
      { protocol: 'https', hostname: 'diglib.hab.de' },
      // Wellcome Collection
      { protocol: 'https', hostname: 'iiif.wellcomecollection.org' },
      // Patrimonio Nacional (Spain)
      { protocol: 'https', hostname: 'imagenes.patrimonionacional.es' },
      // Library of Congress
      { protocol: 'https', hostname: '**.loc.gov' },
      // HathiTrust
      { protocol: 'https', hostname: 'babel.hathitrust.org' },
      // British Library (IIIF via Digirati)
      { protocol: 'https', hostname: 'bl.digirati.io' },
      // British Library Endangered Archives Programme
      { protocol: 'https', hostname: 'images.eap.bl.uk' },
      // Wikimedia Commons (Wikipedia images for collection thumbnails)
      { protocol: 'https', hostname: 'upload.wikimedia.org' },
      // Cambridge University Library
      { protocol: 'https', hostname: 'images.lib.cam.ac.uk' },
      // e-codices (Swiss manuscripts)
      { protocol: 'https', hostname: 'www.e-codices.unifr.ch' },
      // Laurentian Library / Florence (OCLC ContentDM)
      { protocol: 'https', hostname: 'cdm21059.contentdm.oclc.org' },
      // Leiden University
      { protocol: 'https', hostname: 'iiif.universiteitleiden.nl' },
      // Manchester University
      { protocol: 'https', hostname: 'image.digitalcollections.manchester.ac.uk' },
      // Heidelberg University
      { protocol: 'https', hostname: 'digi.ub.uni-heidelberg.de' },
      // Qatar Digital Library
      { protocol: 'https', hostname: 'iiif.qdl.qa' },
      // Portugal National Library
      { protocol: 'https', hostname: 'permalinkbnd.bnportugal.gov.pt' },
      // CDLI (Cuneiform Digital Library)
      { protocol: 'https', hostname: 'cdli.earth' },
      // University of Amsterdam (UBA)
      { protocol: 'https', hostname: 'images.uba.uva.nl' },
    ],
  },
  async headers() {
    return [
      // Security headers (all routes)
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          // X-Frame-Options is handled dynamically in proxy.ts so that
          // /book/* and /collections/* can be embedded by allowlisted partners.
          { key: 'X-XSS-Protection', value: '1; mode=block' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(self), microphone=(self), geolocation=()' },
          {
            key: 'Content-Security-Policy',
            value: [
              // Next.js requires 'unsafe-inline' for styles and 'unsafe-eval' for dev; in prod we need 'unsafe-inline' for React inline styles
              "default-src 'self'",
              "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob: data: https://translate.google.com https://translate.googleapis.com https://www.youtube.com",
              "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://translate.googleapis.com",
              "font-src 'self' https://fonts.gstatic.com",
              // Images: self + all configured remote image sources + data URIs for base64 thumbnails.
              // Host list lives in src/lib/csp-img-hosts.ts (shared with getBookThumbnailUrl's
              // renderability screen — edit it there, never inline here).
              CSP_IMG_SRC,
              // images.sourcelibrary.org is in img-src for rendering, but a
              // DOWNLOAD reads the bytes with fetch() — that is connect-src, and
              // its absence here silently killed both gallery download buttons
              // (with the R2 bucket's missing CORS header, #4630).
              // No *.supabase.co: no browser code calls Supabase, and our Postgres replaced it on 2026-11-28 (#943).
              "connect-src 'self' https://images.sourcelibrary.org https://generativelanguage.googleapis.com https://translate.googleapis.com https://api.elevenlabs.io wss://*.elevenlabs.io",
              "media-src 'self' blob: https://api.elevenlabs.io https://images.sourcelibrary.org",
              // YouTube: the IFrame API script and its player, for the podcast read-along
              // (/articles/solve-et-coagula), which falls back to our own MP4 when they fail.
              "frame-src 'self' https://translate.google.com https://www.youtube.com",
              "worker-src 'self' blob: data:",
              "object-src 'none'",
              "base-uri 'self'",
              "form-action 'self'",
            ].map((d) => withAssetOrigin(d, ASSETS.cspOrigin)).join('; '),
          },
          {
            key: 'Strict-Transport-Security',
            value: 'max-age=63072000; includeSubDomains; preload',
          },
          // Prevent Cloudflare from serving RSC flight data as HTML.
          // Next.js uses these headers for client-side navigation — without Vary,
          // CF caches the RSC payload and serves it to fresh page loads as raw text.
          { key: 'Vary', value: 'RSC, Next-Router-State-Tree, Next-Router-Prefetch' },
          // Text-and-data-mining reservation (TDMRep / EU DSM Art. 4 opt-out).
          // Expressly reserves AI-training / TDM rights site-wide in a
          // machine-readable way; the policy URL explains the separate license
          // required for training use. Mirrors /.well-known/tdmrep.json and the
          // robots.ts training-crawler reservation. See /licensing.
          { key: 'TDM-Reservation', value: '1' },
          { key: 'TDM-Policy', value: 'https://sourcelibrary.org/licensing' },
          // WebMCP origin-trial token (#4594): activates document.modelContext
          // in Chrome 149-156 / Edge 150+ so the reader/search tools registered
          // by ReaderWebMCP / SearchWebMCP work for real visitors. The token is
          // a public, signed blob bound to https://sourcelibrary.org:443 only —
          // on previews and tenant subdomains it fails validation and is inert.
          // Expires Nov 16, 2026 (or when Chrome 157 rolls out); renew at
          // https://developer.chrome.com/origintrials/#/trials/my (registered
          // under derek@sourcelibrary.org).
          {
            key: 'Origin-Trial',
            value:
              'AiGk3BeAh5JX8uvQoQHD6UyYXlrho5+ZVDLPXPX3N85h5ohG2aq57wG3t7ROHgN0vNO5heSiG6uhktqvuJkVXQ4AAABReyJvcmlnaW4iOiJodHRwczovL3NvdXJjZWxpYnJhcnkub3JnOjQ0MyIsImZlYXR1cmUiOiJXZWJNQ1AiLCJleHBpcnkiOjE3OTQ4NzM2MDB9',
          },
        ],
      },
      // CORS for the PUBLIC READ API (#4491). /developers advertises "direct
      // HTTP access, no authentication", but without these headers a browser
      // app on another domain cannot call any of it — only server-side callers
      // could. Scoped to the public read surface, NOT blanket /api: auth,
      // admin, and write routes keep the browser same-origin default.
      // `Access-Control-Allow-Origin: *` never enables credentialed requests
      // (browsers refuse to send cookies to a `*` origin), so cookie-gated
      // routes gain nothing even if a path were added here by mistake.
      // POST is for /api/mcp (JSON-RPC); the Mcp-* headers are its session
      // protocol, exposed so browser MCP clients can read the session id.
      {
        source: '/api/:root(search|books|gallery|collections|catalog|verify|mcp|image|locus|ngrams|openapi|dataset|works|libraries|vectors|identify)/:path*',
        headers: [
          { key: 'Access-Control-Allow-Origin', value: '*' },
          { key: 'Access-Control-Allow-Methods', value: 'GET, POST, OPTIONS' },
          { key: 'Access-Control-Allow-Headers', value: 'Content-Type, Authorization, Mcp-Session-Id, Mcp-Protocol-Version' },
          { key: 'Access-Control-Expose-Headers', value: 'Mcp-Session-Id' },
          { key: 'Access-Control-Max-Age', value: '86400' },
        ],
      },
      // Prevent Cloudflare from caching RSC (React Server Component) responses.
      // CF Free ignores Vary: RSC, so an RSC payload can poison the cache and
      // get served to browsers as raw flight data instead of HTML.
      // This rule sets CDN-Cache-Control: no-store for any request with the RSC header.
      {
        source: '/:path*',
        has: [{ type: 'header', key: 'rsc' }],
        headers: [{ key: 'CDN-Cache-Control', value: 'no-store' }],
      },
      // No *.vercel.app host may be indexed. alias-host-scope.ts already 308s
      // (bare production alias) or 403s (previews, anonymous content) the
      // library itself, but the allowlisted residue — /, the /embed/* landing
      // pages, UI shells — was indexable, and Google indexed it: GSC shows
      // 667k phantom "external links" from vercel.app and duplicate copies of
      // the site competing with sourcelibrary.org. Canonical + tenant domains
      // are unaffected; this matches only Vercel infrastructure hostnames.
      {
        source: '/:path*',
        has: [{ type: 'host', value: '.*\\.vercel\\.app' }],
        headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }],
      },
      // A search results URL is an empty shell to a crawler: the results come from
      // /api/search, which robots.txt disallows, so Google reports it as a Soft 404.
      // A header because the page is a client component and cannot read the query
      // in its metadata. `/search` itself stays indexable. Not robots.txt: Google
      // only sees a noindex on a page it may fetch (#8368).
      {
        source: '/:locale(es|la|zh)?/search',
        has: [{ type: 'query', key: 'q' }],
        headers: [{ key: 'X-Robots-Tag', value: 'noindex, follow' }],
      },
      // The private spend report (#5225) is behind a named allow-list, but a
      // sign-in redirect is still a URL a crawler can record. Belt and braces
      // with the page's `metadata.robots`; robots.txt already disallows /admin/.
      {
        source: '/admin/spend/:path*',
        headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow, noarchive' }, { key: 'Cache-Control', value: 'private, no-store' }],
      },
      {
        source: '/admin/spend',
        headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow, noarchive' }, { key: 'Cache-Control', value: 'private, no-store' }],
      },
      // Admin-only quality report (#5474): same belt and braces as the spend page.
      {
        source: '/admin/quality/:path*',
        headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow, noarchive' }, { key: 'Cache-Control', value: 'private, no-store' }],
      },
      {
        source: '/admin/quality',
        headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow, noarchive' }, { key: 'Cache-Control', value: 'private, no-store' }],
      },
      // Work in flight (#5705): same belt and braces as the spend and quality pages.
      {
        source: '/admin/work/:path*',
        headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow, noarchive' }, { key: 'Cache-Control', value: 'private, no-store' }],
      },
      {
        source: '/admin/work',
        headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow, noarchive' }, { key: 'Cache-Control', value: 'private, no-store' }],
      },
      // Token use (#8201): same belt and braces as the spend page.
      {
        source: '/admin/tokens/:path*',
        headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow, noarchive' }, { key: 'Cache-Control', value: 'private, no-store' }],
      },
      {
        source: '/admin/tokens',
        headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow, noarchive' }, { key: 'Cache-Control', value: 'private, no-store' }],
      },
      // Self-hosted Google Fonts (#7537). File names carry Google's version id, so a
      // changed face is a new URL and the old one can be cached for good.
      {
        source: '/fonts/google/:file',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
      },
      // The covers image behind the /about and homepage walls. Versioned file name,
      // so a new image is a new URL and this one can be cached for good.
      {
        source: '/about/covers-atlas.v1.avif',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
      },
      {
        // Short TTL for embed scripts so partner sites pick up fixes within minutes.
        // stale-while-revalidate means no latency hit during revalidation.
        source: '/embed/:path*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=300, stale-while-revalidate=3600' },
        ],
      },
      {
        // A hit at Cloudflare never reaches the proxy, so the Embassy's room would
        // be served past the gate that guards it (#8098). Only Cloudflare reads this
        // header; Vercel's own page cache still holds these pages.
        source: '/embed/bph/:path*',
        headers: [{ key: 'Cloudflare-CDN-Cache-Control', value: 'no-store' }],
      },
      // CDN-Cache-Control for Cloudflare edge caching.
      // Cloudflare strips this header before sending to browsers —
      // it only controls Cloudflare's edge cache behavior.
      // Admin/auth/API routes are excluded by Cloudflare Cache Rules (bypass).
      // The `missing` condition ensures these only apply to non-RSC requests
      // (RSC requests are handled by the no-store rule above).
      {
        source: '/book/:path*',
        missing: [{ type: 'header', key: 'rsc' }],
        headers: [{ key: 'CDN-Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=3600' }],
      },
      // Editor-only hidden-book preview routes are force-dynamic + auth-gated and
      // MUST NOT be edge-cached — a cached editor 200 would leak to anon users.
      // Placed AFTER the broad /book rule so these specific paths override it.
      {
        source: '/book/:id/preview',
        headers: [{ key: 'CDN-Cache-Control', value: 'private, no-store' }],
      },
      {
        source: '/book/:id/page/:pageId/preview',
        headers: [{ key: 'CDN-Cache-Control', value: 'private, no-store' }],
      },
      // The one-document reading mode (#5115) is force-dynamic because what it
      // serves depends on who asks — signed-in readers get the whole book,
      // anonymous readers the free sample. Edge-cached, one visitor's render
      // would be served to everyone for a day (the #3646 failure shape).
      {
        source: '/book/:id/read',
        headers: [{ key: 'CDN-Cache-Control', value: 'private, no-store' }],
      },
      {
        source: '/collections/:path*',
        missing: [{ type: 'header', key: 'rsc' }],
        headers: [{ key: 'CDN-Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=3600' }],
      },
      // /catalog is dynamic (it reads ?collection=) and was the only main-nav page
      // with no edge rule: every visit was a ~3.6s full render (#6092). Nothing
      // in it is per-user; Cloudflare keys the cache on the query string. Exact
      // path only — /catalog/scholar and /catalog/complete are not covered.
      {
        source: '/catalog',
        missing: [{ type: 'header', key: 'rsc' }],
        headers: [{ key: 'CDN-Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=3600' }],
      },
      // The main-site catalogue moved to /library; /catalog above stays for partner hosts.
      {
        source: '/library',
        missing: [{ type: 'header', key: 'rsc' }],
        headers: [{ key: 'CDN-Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=3600' }],
      },
      {
        source: '/author/:path*',
        missing: [{ type: 'header', key: 'rsc' }],
        headers: [{ key: 'CDN-Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=3600' }],
      },
      {
        source: '/browse/:path*',
        missing: [{ type: 'header', key: 'rsc' }],
        headers: [{ key: 'CDN-Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=3600' }],
      },
      {
        source: '/encyclopedia/:path*',
        missing: [{ type: 'header', key: 'rsc' }],
        headers: [{ key: 'CDN-Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=3600' }],
      },
      {
        source: '/gallery/:path*',
        // Not with `q`: the proxy sends assistant fetchers from /gallery?q= to a pictures
        // view, and a person's cached copy would answer them first for a day (#8161).
        missing: [{ type: 'header', key: 'rsc' }, { type: 'query', key: 'q' }],
        headers: [{ key: 'CDN-Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=3600' }],
      },
      {
        source: '/explore/:path*',
        missing: [{ type: 'header', key: 'rsc' }],
        headers: [{ key: 'CDN-Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=3600' }],
      },
      {
        source: '/libraries/:path*',
        missing: [{ type: 'header', key: 'rsc' }],
        headers: [{ key: 'CDN-Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=3600' }],
      },
      {
        source: '/languages/:path*',
        missing: [{ type: 'header', key: 'rsc' }],
        headers: [{ key: 'CDN-Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=3600' }],
      },
      {
        source: '/artwork/:path*',
        missing: [{ type: 'header', key: 'rsc' }],
        headers: [{ key: 'CDN-Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=3600' }],
      },
      // Static marketing/info pages. Without an edge TTL these render on every
      // request — a June 2026 scraper flood sent ~1.3M req/day at exactly these
      // pages and all of it reached Vercel.
      {
        source: '/(privacy|terms|dmca|support|sponsors|developers|contribute|beta)',
        missing: [{ type: 'header', key: 'rsc' }],
        headers: [{ key: 'CDN-Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=3600' }],
      },
      {
        source: '/about/:path*',
        missing: [{ type: 'header', key: 'rsc' }],
        headers: [{ key: 'CDN-Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=3600' }],
      },
      {
        source: '/articles',
        missing: [{ type: 'header', key: 'rsc' }],
        headers: [{ key: 'CDN-Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=3600' }],
      },
      {
        source: '/articles/:path*',
        missing: [{ type: 'header', key: 'rsc' }],
        headers: [{ key: 'CDN-Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=3600' }],
      },
      // Prevent Cloudflare from caching admin/auth routes
      {
        source: '/admin/:path*',
        headers: [{ key: 'CDN-Cache-Control', value: 'private, no-store' }],
      },
      {
        source: '/auth/:path*',
        headers: [{ key: 'CDN-Cache-Control', value: 'private, no-store' }],
      },
      {
        source: '/account',
        headers: [{ key: 'CDN-Cache-Control', value: 'private, no-store' }],
      },
      // Internal, draft and archived pages (src/lib/page-status.ts) are served
      // to admins only, so Cloudflare must never keep a copy and search engines
      // must never index one. Last in the list so they override the 24h
      // CDN rules above for the same path.
      ...pageStatusSources().map((source) => ({
        source,
        headers: [
          { key: 'CDN-Cache-Control', value: 'private, no-store' },
          { key: 'X-Robots-Tag', value: 'noindex' },
        ],
      })),
    ];
  },
  async rewrites() {
    return {
      // Before the app's own routes, or /robots.txt would match its route first.
      beforeFiles: [
        // Partner hosts keep the robots.txt they served before #1109: closing single
        // pages to crawlers is for the main host only, as in the proxy (#620).
        {
          source: '/robots.txt',
          has: [{ type: 'host' as const, value: PARTNER_ROBOTS_HOSTS }],
          destination: '/robots-partner.txt',
        },
      ],
      afterFiles: [
        // robots.txt points to /sitemap.xml. Next.js 16's generateSitemaps()
        // serves chunks at /sitemap/{id}.xml but doesn't auto-create the index
        // at /sitemap.xml. We can't put a route at app/sitemap.xml/route.ts
        // because that directory name collides with Next's internal
        // /sitemap/[__metadata_id__] route and breaks the build, so the
        // index lives at /sitemap-index and we rewrite from /sitemap.xml.
        { source: '/sitemap.xml', destination: '/sitemap-index' },
        // The strongest pages only (hubs, collections/works/authors, books), submitted
        // to Search Console on its own so its processing is reported separately.
        // Google spends ~150-250 HTML fetches a day here (crawl stats, Oct 2026). #3755
        { source: '/sitemap-core.xml', destination: '/sitemap-core' },
        // Each chunk at the site root, which is the URL the indexes list (#1092).
        // generateSitemaps() serves chunks inside /sitemap/, and a sitemap there may
        // only list URLs under /sitemap/ (Google's location rule), so Googlebot read
        // the index for months and never fetched a chunk. /sitemap/N.xml still serves.
        { source: '/sitemap-:id(\\d+).xml', destination: '/sitemap/:id.xml' },
        // The Source Library beta launch talk (embedded video + audio-aligned
        // transcript) lives in a standalone static deployment. Proxy it on-domain
        // at /launch so the email and site link to sourcelibrary.org, not a
        // *.vercel.app URL. The page sets
        // <base href="https://sourcelib-launch-talk.vercel.app/">, so its relative
        // assets (transcript.json, lecture.mp3, clips/) load from that deployment
        // directly — only the HTML document needs proxying here.
        { source: '/launch', destination: 'https://sourcelib-launch-talk.vercel.app/' },
      ],
      fallback: [],
    };
  },
  async redirects() {
    return [
      // Research Notes became Articles: /blog and every post under it moved
      // to /articles with the same slugs.
      // Renamed posts come first: the generic /blog/:path* rule below would
      // otherwise catch them and land on a 404 under the old slug. The prose
      // note was replaced by the document itself (PR #4991), then given its
      // own name.
      { source: '/partners', destination: '/ai-partners', permanent: true },
      // SKOS concept URIs (#794) are minted under /api/vocabulary/concepts/ because the edge 403s plain HTTP clients
      // on HTML paths. This keeps the shorter /concept/<slug> a browser (or a hand-typed URI) lands on working.
      // Path-relative, so a partner subdomain stays on its host.
      { source: '/concept/:path+', destination: '/api/vocabulary/concepts/:path+', permanent: true },
      // The plural is not a route, and people and AI answers write it. Same
      // tail under /book, where an unknown slug still 404s on arrival.
      // Path-relative, so a partner subdomain stays on its host (#102).
      { source: '/books/:path+', destination: '/book/:path+', permanent: true },
      // The in-site Rithmomachia game departed from the 1563 rules it cites; the
      // corrected game is a standalone app (#7821). Apex and www only: a tenant
      // host serves global routes directly and must never redirect off its
      // subdomain (tenant-lockdown.md). Temporary, so /rithmomachia stays the
      // address to hand out if the game moves.
      ...[
        { source: '/rithmomachia', hash: '' },
        { source: '/rithmomachia/guide', hash: '#rules' },
        { source: '/rithmomachia/scenarios', hash: '#learn' },
      ].map(({ source, hash }) => ({
        source,
        has: [{ type: 'host' as const, value: '(www\\.)?sourcelibrary\\.org' }],
        destination: `https://rithmomachia-game.vercel.app/${hash}`,
        permanent: false,
      })),
      { source: '/blog/where-the-instructions-are', destination: '/articles/techniques-of-the-body', permanent: true },
      { source: '/articles/where-the-instructions-are', destination: '/articles/techniques-of-the-body', permanent: true },
      // Choreia renamed to its main idea (2026-10-19).
      { source: '/articles/choreia', destination: '/articles/choreia-the-dance-of-the-cosmos', permanent: true },
      // Ledgers and Heavens was folded into Harmonic Justice as one post (2026-10-17).
      { source: '/blog/ledgers-and-heavens', destination: '/articles/harmonic-justice', permanent: true },
      // Superseded posts (UNLISTED_PAGES in src/app/articles/posts.ts): send readers
      // to the post that replaced each one. The page files are kept.
      { source: '/blog/2000-first-translations', destination: '/articles/counting-first-translations', permanent: true },
      { source: '/articles/2000-first-translations', destination: '/articles/counting-first-translations', permanent: true },
      { source: '/blog/worlds-largest-collection', destination: '/articles/how-big-is-the-library', permanent: true },
      { source: '/articles/worlds-largest-collection', destination: '/articles/how-big-is-the-library', permanent: true },
      { source: '/articles/english-translation-over-time', destination: '/articles/what-has-reached-english', permanent: true },
      // Withdrawn 2026-12-13 for a rewrite at the same address, so the redirect is temporary.
      { source: '/articles/the-household-book', destination: '/articles', permanent: false },
      { source: '/articles/ledgers-and-heavens', destination: '/articles/harmonic-justice', permanent: true },
      // The five-part "What the Bath Does" became one article (2026-11-16).
      { source: '/articles/what-the-bath-does-water-is-someone', destination: '/articles/what-the-bath-does', permanent: true },
      { source: '/articles/what-the-bath-does-spring-that-heals', destination: '/articles/what-the-bath-does', permanent: true },
      { source: '/articles/what-the-bath-does-held-by-others', destination: '/articles/what-the-bath-does', permanent: true },
      { source: '/articles/what-the-bath-does-doctors-of-water', destination: '/articles/what-the-bath-does', permanent: true },
      { source: '/articles/what-the-bath-does-where-insight-comes', destination: '/articles/what-the-bath-does', permanent: true },
      // Pages moved under /articles (2026-10-18). /in-memoriam is redirected in
      // src/proxy.ts instead, on the main site only: partner reading rooms keep it.
      { source: '/vision', destination: '/articles/vision', permanent: true },
      { source: '/specimen/aldine', destination: '/articles/aldine-roman', permanent: true },
      { source: '/collections/drebbel/beeckman', destination: '/articles/beeckman-on-drebbel', permanent: true },
      { source: '/about/meaning', destination: '/articles/search-by-meaning', permanent: true },
      { source: '/about/by-the-numbers', destination: '/articles/by-the-numbers', permanent: true },
      { source: '/blog', destination: '/articles', permanent: true },
      { source: '/blog/:path*', destination: '/articles/:path*', permanent: true },
      // Merged/retired collection slugs → successors (issue #3002). True HTTP
      // 308s at the routing layer — the page-level permanentRedirect in
      // /collections/[id] only yields a streamed meta-refresh because the
      // shell has already started streaming. Path-relative destinations keep
      // the request host (tenant-subdomain safe).
      ...Object.entries(collectionRedirects as Record<string, string>).map(([from, to]) => ({
        source: `/collections/${from}`,
        destination: `/collections/${to}`,
        permanent: true,
      })),
      // Say-aloud addresses for the Latin site (#6254). `/la` stays the real URL
      // (the locale prefix, same shape as `/es`); these are what goes on a slide
      // or into a podcast: sourcelibrary.org/latin. 307, not 308, so the names
      // stay ours to repoint.
      ...['latin', 'latine', 'latina'].flatMap((name) => [
        { source: `/${name}`, destination: '/la', permanent: false },
        { source: `/${name}/:path*`, destination: '/la/:path*', permanent: false },
      ]),
      // The same for the Dutch and Chinese sites (#6382).
      ...[['dutch', 'nl'], ['nederlands', 'nl'], ['chinese', 'zh'], ['zhongwen', 'zh']].flatMap(([name, code]) => [
        { source: `/${name}`, destination: `/${code}`, permanent: false },
        { source: `/${name}/:path*`, destination: `/${code}/:path*`, permanent: false },
      ]),
      // The atlas's body map already lives here as a blog document (#4922); the maps
      // index lists it, and this keeps the /explore/maps/<theme> shape for it too.
      {
        source: '/explore/maps/body',
        destination: '/blog/techniques-of-the-body',
        permanent: true,
      },
      // A map whose concept has a conceptual history became that history's sources view (#7646).
      ...MAP_THEMES.flatMap((t) => { const to = sourcesHref(t); return to ? [{ source: `/explore/maps/${t.slug}`, destination: to, permanent: true }] : []; }),
      // The processing page described the same steps as /how-it-works and drifted from
      // it; one page now tells it (#6074).
      {
        source: '/about/processing',
        destination: '/how-it-works',
        permanent: true,
      },
      {
        source: '/translation/:bookId/:pageId',
        destination: '/book/:bookId',
        permanent: true,
      },
      // Iconclass division pages retired (#4856) — codes were model-recalled and
      // largely wrong; subject browse now leads with plain subject terms.
      {
        source: '/browse/subjects/:code+',
        destination: '/browse/subjects',
        permanent: true,
      },
      {
        source: '/prototype',
        destination: '/',
        permanent: true,
      },
      {
        source: '/libraries/embassy-of-the-free-mind',
        destination: '/libraries/bibliotheca-philosophica-hermetica',
        permanent: true,
      },
      // Ficino Society not yet launched — redirect to support page
      {
        source: '/ficino-society',
        destination: '/support',
        permanent: false,
      },
      {
        source: '/ficino-society/:path*',
        destination: '/support',
        permanent: false,
      },
      // Fundraising outreach links to sourcelibrary.org/call so the emails carry
      // an on-domain URL rather than a raw calendar.app.google one. Points at the
      // 15-minute Google Calendar appointment schedule (the 30-minute page is
      // linked directly from the few drafts that ask for longer). Temporary: the
      // schedule can be rebuilt, which mints a new booking URL.
      {
        source: '/call',
        destination: 'https://calendar.app.google/rh2H63a7JxPkcgR87',
        permanent: false,
      },
      // SHWEP reading room taken down (collection hidden). Keep inbound podcast
      // links off a 404 — temporary so it can be restored.
      {
        source: '/shwep',
        destination: '/collections',
        permanent: false,
      },
      {
        source: '/shwep/:path*',
        destination: '/collections',
        permanent: false,
      },
      // The themed press pages were archived (src/app/_archived/press) when the
      // press room moved to /press-releases, but nothing was left in their place
      // — /press and all six /press/<theme> URLs 404 for inbound links.
      {
        source: '/press',
        destination: '/press-releases',
        permanent: true,
      },
      // ...except the unlisted English guide to the Trouw interview (#4049),
      // a live page under /press/ that this catch-all was swallowing.
      {
        source: '/press/:path((?!trouw-interview-english$).*)',
        destination: '/press-releases',
        permanent: true,
      },
      // Embassy → Reading Room → Librarian rename chain
      {
        source: '/embassy',
        destination: '/librarian',
        permanent: true,
      },
      {
        source: '/embassy/thread/:id',
        destination: '/librarian/thread/:id',
        permanent: true,
      },
      {
        source: '/embassy/room/:slug',
        destination: '/librarian/room/:slug',
        permanent: true,
      },
      // Reading Room → Librarian rename
      {
        source: '/reading-room',
        destination: '/librarian',
        permanent: true,
      },
      {
        source: '/reading-room/thread/:id',
        destination: '/librarian/thread/:id',
        permanent: true,
      },
      {
        source: '/reading-room/room/:slug',
        destination: '/librarian/room/:slug',
        permanent: true,
      },
      {
        source: '/reading-room/voice',
        destination: '/librarian/voice',
        permanent: true,
      },
      // Bare list-roots that users hit without a slug — send them somewhere useful
      // instead of 404. Tracked from `not_found_reports`: each gets 10+ distinct
      // IPs per week. `/book` was previously kept as a deliberate 404 (legacy
      // listing route), but `/search` is the closest match to user intent.
      {
        source: '/book',
        destination: '/search',
        permanent: false,
      },
      // The authors index exists now (/browse/authors) — a better landing than search.
      {
        source: '/author',
        destination: '/browse/authors',
        permanent: false,
      },
      {
        source: '/authors',
        destination: '/browse/authors',
        permanent: false,
      },
      {
        source: '/q',
        destination: '/',
        permanent: false,
      },
      // Library-scoped gallery URLs don't exist as routes — gallery is global
      // per the "Source Library is the destination" URL doctrine. Strip the
      // library prefix so external links resolve.
      {
        source: '/libraries/:slug/gallery/:path*',
        destination: '/gallery/:path*',
        permanent: true,
      },
      // The BPH catalogue on /libraries/<bph> linked each record to
      // /libraries/<slug>/catalog/<ubn>, which has no route (~150 404s a
      // month in not_found_reports, Oct 2026). Catalogue records live at
      // /embed/bph/catalog/<ubn|uuid>; send old and indexed links there.
      {
        source: '/libraries/:slug(bibliotheca-philosophica-hermetica|bph)/catalog/:key*',
        destination: '/embed/bph/catalog/:key*',
        permanent: true,
      },
      // Short, sayable aliases for the MCP setup guide ("sourcelibrary.org/mcp").
      // The guide's canonical URL is /connect; these exist to be typed and read aloud.
      ...['/mcp', '/claude', '/chatgpt'].map((source) => ({
        source,
        destination: '/connect',
        permanent: true,
      })),
      // Short share links for explore pages
      {
        source: '/map',
        destination: '/explore/map',
        permanent: false,
      },
      {
        source: '/timeline',
        destination: '/explore/timeline',
        permanent: false,
      },
      {
        source: '/constellation',
        destination: '/explore/constellation',
        permanent: false,
      },
    ];
  },
};

// No source maps are built or uploaded. Until 2026-11-24 a wrapper here built the
// browser's maps and sent them to the error tracker we used then; with it went the
// two build hooks that kept that upload inside the builder's memory (#7731, #800).
// botid's withBotId wrapper was removed in #8374: it only added rewrites to
// api.vercel.com/bot-protection, and nothing in src/ ever called checkBotId.
export default nextConfig;
