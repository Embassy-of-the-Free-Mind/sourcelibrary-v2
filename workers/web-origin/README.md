# web-origin Worker (#8384, #834, #884)

Sends a share of anonymous `/book/*` readers to our own web boxes, `sl-web-2` and
`sl-web-3` in Hetzner Falkenstein (`infrastructure/web-box/`), with Vercel as the live
fallback. The boxes read our own MongoDB replica set over the private network; Atlas has
not been the database since 2026-11-24. **Deployed 2026-11-24 at `PERCENT=0`** (only a
request with the staff cookie reached a box). **At `PERCENT=50` since 2026-11-27 09:25 UTC (5 from 2026-11-25 10:52 UTC, 25 from 2026-11-26 14:00 UTC)**
(Derek's word, #834): 50 in 100 anonymous `/book` readers get their page from a box, the rest
and every signed-in reader and known bot from Vercel. The header of `src/index.ts` states the routing rules; `wrangler.toml` holds the
deploy steps. Raising `PERCENT` is Derek's call.

Who goes to a box: anonymous GET `/book` and `/book/*` on the apex host, except
`/book/<id>/read` and link-preview cards, and only when the staff cookie matches or the reader's bucket is under
`PERCENT`, or, for a known bot, under `BOT_PERCENT` ("Crawlers", below). Signed-in readers (any session cookie), known bots over `BOT_PERCENT`,
`/book/<id>/read` (metered by session and budget writes the box cannot make; off the boxes
until metering parity is proven, #904 item 1), link-preview cards (`…/opengraph-image`,
`…/twitter-image`, reason `card`, #1254: the card fetches its cover and scan from our image host
or another library's, the box's write guard refuses both, and the box has never served one; a
box must render cards itself before Vercel goes, #834), every other method and every tenant host stay
on Vercel. A box page loads its own CSS and JS from `/_box/*`. The localized twins
(`/es|la|nl|zh/book/*`) follow the same rules behind their own switch, `BOX_LOCALE_TWINS`
("Localized twins (#1315)" below).

**The bucket** (0–99) is an HMAC of the reader's address (`CF-Connecting-IP`, whole IPv4 or
the IPv6 /64) keyed with `BOX_SECRET`. One reader stays on one origin, no cookie is set, and
a client cannot pick the box by writing a cookie: before #904 a client-written `sl_bucket=0`
put any script on a box at any `PERCENT ≥ 1`. A reader with no address stays on Vercel.

**At `PERCENT=0`** a reader sees nothing new: a Vercel-path answer is the very Response
Vercel sent, no header added, no cookie (tested). One Vercel-path request in `VERCEL_SAMPLE`
(100) is recorded, weighted (`double3`). An exception inside the Worker is answered by
Vercel and counted as outcome `error`, never Cloudflare's error 1101.

## Crawlers (#1314)

**Why a dial of their own.** Bots were 75.5% of `/book` requests on 2026-11-26 (about 600K a day,
#1095) and about $576 a month of the Vercel bill. `INCLUDE_BOTS=1` would have put them all in the
readers' buckets at once: about 25 times the boxes' load in one step, and search engines served box
pages with no staged check.

**The rule.** A request `isBot()` names goes to a box only when its address bucket (the same HMAC
bucket as a reader's) is under `BOT_PERCENT` (default 0); `PERCENT` never sends a bot and
`BOT_PERCENT` never sends a reader. Staff still wins over the bot check. `/read` and link-preview
cards stay on Vercel for bots as for readers. The bots' buckets split evenly over the boxes by
`BOT_PERCENT`. `INCLUDE_BOTS=1` still works, as a synonym for "bots at the readers' share"
(`BOT_PERCENT = max(BOT_PERCENT, PERCENT)`); leave it at `0`.

**No reader's edge copy for a bot.** A bot sent to a box never takes the shared copy and never reads or writes
the readers' Cache API copy (blob9 `bot`, blob5 `bypass`). The proxy answers crawlers differently from readers
on the same URL: a single page is a 301 to the book's front page for the crawlers #1109 closes, sent
`no-store`. The shared copy's status TTL overrides `no-store` (above), so one crawler's 301 kept there
would send every reader of that page to the front page for `EDGE_TTL_MAX_S`; and a reader's stored
page served to a crawler would undo #1109. Every bot request is therefore a box render. At
`BOT_PERCENT=10` that is about 60K renders a day (0.7 a second); the boxes held 17 to 25 pages a
second during the #916 bursts.

**The crawlers' own copy of a book's front page (#1717, `BOT_EDGE_COPY`).** Readers' page URLs rarely
repeat inside `EDGE_TTL_MAX_S` (9,434 of 9,658 were asked once on 2026-12-02), so no cache setting
raises the readers' share much. The search crawlers' front pages do repeat: 188,236 a day over 48,639
URLs, 96% of them through four data centres, and every one was a box render. With `BOT_EDGE_COPY=1`:

- **Who.** A request `decide()` sent as a bot whose User-Agent names one of `COPY_CRAWLERS` (Googlebot,
  bingbot, Applebot, DuckDuckBot, YandexBot, Baiduspider, PerplexityBot, OAI-SearchBot,
  Claude-SearchBot, ExaSearchBot, SeznamBot, Qwantbot). A test holds that each is on the
  `htmlLimitedBots` list (one rendering for all of them, #1319) and that none is on the proxy's blocked
  list (those get a 403 and must never read a page from a copy). Every other bot stays a box render.
- **What.** GET `/book/<book>` or `/es|la|nl|zh/book/<book>` with no query string left after the tracking
  parameters; no RSC request, Authorization header or session cookie. Not a single page (a crawler's is a
  `no-store` 301, #1109), not a family page.
- **Where.** The Cache API, one copy per data centre, key
  `https://sourcelibrary.org/_box/crawler-cache<path>`, for at most `EDGE_TTL_MAX_S`. Never the readers'
  key and never the shared copy: a reader cannot get a crawler's page, nor a crawler a reader's.
- **What is kept.** The box is asked exactly as before and its answer decides, by the readers' rule
  (`answerNotStoredWhy()`): a 200 or an on-site 301/308 with a public `CDN-Cache-Control` and no cookie.
  A 403, a 404 (Vercel decides), an error, a soft error or a `no-store` answer is never kept.
- **Purge.** Both helpers name the key beside the others for a front page and its twins
  (`boxCrawlerUrlForPath()`, `boxCrawlerTwin()`), so a withheld book's front page leaves with the rest.
- **Counted.** A hit is blob4 `cache`, blob5 `hit`, blob7 `bot`, header `X-SL-Edge-Copy: crawler`; a
  crawler request that may not use the copy carries why in blob9 (`bot`, `not_front`, `query`, `rsc`, …).
  The stop leaves hits out of its shares, as it does for readers. A hit never reaches the app, so the
  app's crawler-read log (`logBotRead`, #4309) counts box renders; the edge log
  (`analytics_edge_log`) still counts every request.
- **Undo.** `npx wrangler deploy --var BOT_EDGE_COPY:0`: no copy is read or written from then on, and
  those already kept run out within `EDGE_TTL_MAX_S`. Then change the `wrangler.toml` line to `"0"` by PR:
  until it is, the next plain `wrangler deploy` from main turns the copy back on.
- **First deploy.** After the release that carries the purge twins (`src/lib/cloudflare-cache.ts`), so a
  withheld book's front page is purged from the crawlers' copy as it is from the readers'. Before that
  release a kept copy only runs out (at most `EDGE_TTL_MAX_S`).

**Counted apart.** A bot on a box is blob7 `bot` (blob2 `bot` on a box answer; a fallback's blob2 is
the error, as for readers), and a `/_box` file a bot asks for (Googlebot's renderer fetches the page's
CSS and JS) is blob7 `bot` too. double5 is the Worker's `BOT_PERCENT`. The stop
(`scripts/audit/web-origin-fallbacks.mjs`) judges bots and readers as two groups with the same 2% /
3 rule, so a reader failure is not diluted by a crowd of healthy crawlers, and a failure only the bots
show pages "boxes failing crawlers — set BOT_PERCENT to 0" (readers keep their boxes). Its silent
check counts readers only. The daily row (`edge-cache-daily.mjs`) gives bots their own speed path,
`box_bot`, and leaves them out of the box hit share.

**What the edge does for bots on a box** (read from the zone on 2026-11-29). The Worker runs after the
zone's custom and rate-limiting rules, so a bot reaches a box only if it would have reached Vercel.
But the crawl brake (rate-limit rule `6cb05d35`: over 60 `/book` loads a minute from one address,
managed challenge for 10 minutes) leaves out verified bots (`not cf.client.bot`), and the skip rule
for verified crawlers (`8b83150b`) skips the rate-limit phase too. **Verified crawlers (Googlebot,
bingbot, …) have no edge rate limit**, on either origin. What bounds them on a box: `BOT_PERCENT`
itself, the crawlers' own back-off (Googlebot slows on slow answers and 5xx; a box failure is answered
by Vercel, so it sees a slower page, not an error), the per-isolate breaker, and the stop. Unverified
clients `isBot()` names (curl, python, scrapers) are under the brake as before.

**Parity first.** `scripts/audit/web-origin-bot-parity.mjs` fetches book pages as Googlebot from both
origins through the live Worker (the staff cookie gets the box page) and compares what an indexer
reads from `<head>` (status, Location, X-Robots-Tag, title, canonical, robots, hreflang, JSON-LD,
description, og:url), plus the h1 and the text length, and names any tag found only in `<body>`. Run
it on main, where the staff token and the operator pass are. Box pages load `/_box/_next/static/*`,
which `robots.txt` does not disallow, so a rendering crawler can fetch them; nothing an indexer keys
on (canonical, hreflang, JSON-LD) names `/_box`.

**Stages.** 10 → 25 → 50 → 100, each after a clean 24 h, each from the laptop (the only wrangler login
on the zone) with `npx wrangler deploy --var BOT_PERCENT:<n>`, then a PR setting `BOT_PERCENT` in
`wrangler.toml`, so a later plain deploy does not quietly put the bots back to an older value. Back:
`npx wrangler deploy --var BOT_PERCENT:0`.

## Reaching the boxes: a tunnel binding per box (#919)

Derek chose on 2026-11-24 (#898) to reach the boxes through Cloudflare Tunnels with Worker
bindings (Workers VPC, in beta), not a public hostname and port 443. Each box runs
`cloudflared`, which holds an outbound tunnel open; a **VPC service** on that tunnel points
at Caddy on the box's loopback; the Worker has one `[[vpc_services]]` binding per box. The
boxes have no public port, no DNS record and no certificate from a public CA, so nothing but
this Worker can send them a request. The secret header stays as a second lock.

`BOX_BINDINGS` lists the boxes in order as `BINDING=origin`
(`BOX_WEB2=https://box1.sourcelibrary.org,BOX_WEB3=https://box1.sourcelibrary.org`). The
binding decides where the request goes, and names the box in the counters (`BOX_WEB2` →
`web2`). The origin is never resolved or fetched: through a VPC service the URL's host sets
only the `Host` header and the TLS SNI, and its scheme picks the service's port
(Cloudflare's VPC services page: the port in the URL is ignored). Both boxes' Caddy answer to
the same site name, so both origins are the same and only the bindings tell the boxes apart.
A box whose binding is missing on the Worker is left out; with none, every reader stays on
Vercel (tested).

**What each VPC service must point at** (Caddy's loopback listener, `infrastructure/web-box/Caddyfile`;
the box settings were read on both boxes on 2026-11-24 and need no change):

| Binding | Box | VPC service | Caddy on the box (`/etc/sl-web/caddy.env`) |
|---|---|---|---|
| `BOX_WEB2` | `sl-web-2` | type `http`, ipv4 `127.0.0.1`, **`https_port` 8443, no `http_port`**, cert verification `disabled`, on sl-web-2's tunnel | `SL_BOX_SITE=box1.sourcelibrary.org:8443`, `SL_BOX_TLS=internal`, loopback only |
| `BOX_WEB3` | `sl-web-3` | the same, on sl-web-3's tunnel | the same |

Why each part:
- **https on 8443, no `http_port`.** Caddy serves its site with TLS on the port in
  `SL_BOX_SITE`; giving the service only an `https_port` makes `https://` the only scheme it
  takes (Cloudflare: "provide values for only one of `http_port` or `https_port` to enforce
  the use of a particular scheme"). The Worker's origins are `https://`.
- **The host is Caddy's site name.** Caddy matches the site block on `Host`, and `tls
  internal` issues its certificate for that name, which the SNI must ask for. An origin host
  that differs from `SL_BOX_SITE` gets no page (a bare 404 or a TLS failure). No DNS record
  is needed for it; Caddy still pins the upstream Host to `sourcelibrary.org`.
- **Certificate verification disabled.** The hop it would check is `cloudflared` to Caddy
  on the same box's loopback; Caddy's internal CA is not one Cloudflare trusts. Uploading
  each box's Caddy root (`/var/lib/caddy/.local/share/caddy/pki/authorities/local/root.crt`)
  as the service's `certificate_authority` with `verify_full` would add one proof the
  setting cannot: that each service points at a box with its own Caddy. Not needed for stage 0.
- **Caddy stays on loopback.** `cloudflared` connects to 127.0.0.1:8443 from the box itself;
  the 443 rule in `firewall.sh` and the Origin CA steps are not needed on this route.

**When the tunnel or the box is down**, the binding's `fetch()` throws within a tenth of a
second (measured on #898, and again on sl-web-2/3 on 2026-11-24): `ProxyError:
destination_unavailable` (the tunnel, 14–42 ms) or `ProxyError: connection_refused` (tunnel
up, Caddy stopped, 32–61 ms). With Caddy up and Next stopped nothing throws: Caddy answers
502 or 503 without `X-SL-Origin`, counted `status_502`: after 2.07 s (its `lb_try_duration`) until
#1233, when the first box tried was given up at `FIRST_BOX_TIMEOUT_MS` (1.5 s) before that 502
arrived and two boxes down this way cost a reader about 3.6 s of the 5 s deadline before Vercel.
Since #1233 Caddy retries once and answers in about 0.27 s (measured on a local Caddy 2.11.9), so
two boxes down cost about 0.6 s. The
Worker records `proxy_<code>` as that box's error token (`web2:proxy_destination_unavailable`),
moves on to the other box, then Vercel, and counts it toward the breaker like any box failure.
Any other thrown error is `network`.

**A deploy with a placeholder id fails.** The two service ids in `wrangler.toml` are the
services the laptop session created on 2026-11-24 (#920). `check-config.mjs` runs as the Worker's custom build (`[build] command` in `wrangler.toml`),
so `npx wrangler deploy` and `npx wrangler dev` stop before uploading anything while a
service id is not a real id, two services share one id, a box has no service, or a service
is in no box. Run it alone with `node workers/web-origin/check-config.mjs`. It also refuses
the shape the file had before #919, where `routes` sat below `[observability]` and so
belonged to that table: that Worker would have deployed with no route.

## Two boxes

`BOX_BINDINGS` is a comma-separated list. The reader's bucket picks the first box: the
buckets under `PERCENT` are split evenly (at `PERCENT=4`, buckets 0–1 to the first box,
2–3 to the second), so a reader stays on one box. If it fails, the other box is tried,
then Vercel.

**What counts as a box failure** (#904 items 2, 3, 7): a thrown fetch (a `ProxyError` or a network error); no headers within
`FIRST_BOX_TIMEOUT_MS` (1.5 s, the first box tried; `FAR_FIRST_BOX_TIMEOUT_MS`, 3 s, from a data
centre in `FAR_COLOS`, `HKG,BKK,KIX,NRT` in `wrangler.toml` (the code's default is `HKG`), #834, #2293) or `BOX_TIMEOUT_MS` (3 s, the next); a
5xx; a page answer without `X-SL-Origin: box` (Caddy adds it to every answer from Next and
to nothing else, so its own 403 for a wrong secret, its 404 for an unmatched path, or a
Cloudflare block page all count as failures, not pages); the page body not whole by the
deadline or broken mid-stream; or a 200 that `softError()` refuses. The Worker buffers the
box page whole before the reader gets it, so each of these still falls back.

**One deadline** (#904 review 914-1): `BOX_DEADLINE_MS` (5 s) covers every box try of one
request together, headers and body, so a reader waits at most 5 s before Vercel is asked
(under the first version it was about 10 s: 5 s of body per box). 5 s is above the boxes'
p95 for a book landing page, the slowest route (3.64-3.76 s in the #886 timing table of
2026-11-24; reader pages are under 0.2 s at p95). A box that answered with a bad page
(`soft_error`) or did not finish it in time (`body_timeout`) is not followed by the other
box: both read the same replica set, so the second render would most likely fail the same
way, and Vercel answers at once. A box that failed as a box (network, no headers, 5xx, no
`X-SL-Origin`) is followed by the other box, with whatever time is left.

**`softError()`** reads only React's own marks, never the page text, so a book that quotes
a marker cannot trip it: a 200 HTML page must end in `</html>`; every
`<template data-dgst="…">` must carry one of the two digests healthy pages carry (`""` and
`BAILOUT_TO_CLIENT_SIDE_RENDERING`, a boundary handed to the browser on purpose); and its
inline RSC payload (`self.__next_f.push`) must hold no error row (`b:E{"digest":…}`). An
RSC answer (a client navigation, `text/x-component`) must hold no error row. Checked in
tests against real production `/book` landing pages from the same build (two pass, a real
soft 404 fails; `tests/fixtures/web-origin/`). The first version matched `data-dgst=`
anywhere and refused 19 of 37 healthy landing pages saved by jobs. Not yet checked against
a page rendered BY a box: stage 0 runs `softError()` on one box page of each route.

**What it cannot see** (#904 item 3, still open; tracked in #918): a page that is complete but quietly
missing a section. The landing page turns many failed reads into empty sections
(`.catch(() => null)` / `[]` in `src/app/book/[id]/page.tsx`, and a 3.5 s race that renders
a fallback). Such a page ends in `</html>` with no digest, passes, and is cached for up to
`EDGE_TTL_MAX_S` (600 s) in each colo that stored it. What would close it: the page marks
itself degraded (one flag set by every fallback, rendered as a header or meta tag the
Worker refuses to cache), or a success marker only a complete render emits.

An asset answer must be 200, 304 or 404; a 404 is tried on the other box (a page rendered
by a box that has deployed a release may ask a box that has not yet for a new chunk). An
asset answer must also carry `X-SL-Origin: box`, like a page: Caddy sets it on the whole
`/_box` branch, its 404 included (#917; #904 review 914-6), so an answer without it is a box
failure (`unproven_<status>`). The box subrequest goes through the box's binding,
never through the zone, so no zone cache rule can answer in the box's place (#904 item 10
cannot happen on this route); it carries only the abort signal, no `cache` option, which
Workers VPC does not list among its fetch options. Each discarded box body is cancelled at once.

**A box page 404** is not believed alone (#904 N4): the box's replica may lag an import, so
Vercel answers it, counted as reason `box_404` with Vercel's status (a 200 there means the
box was wrong).

Each Worker isolate skips a box that failed 3 times in a row for 30 s (one try after
that; one more failure skips it again). A dead box then stops costing readers the timeout.

### The hedged first try (#1554, `HEDGE_MS`)

**Why.** From 9 December one path, Cloudflare LAX → `sl-web-2`, timed out 3.6% of first tries at
`FIRST_BOX_TIMEOUT_MS` (1.5 s) while `sl-web-3` from LAX timed out 0.1% and both boxes logged no 5xx. A
restart of web2's tunnel did not change it (2.7% after it), and the cause is not found. Readers were covered
by failover but waited the 1.5 s first, and the stop's per-box rule held every automatic raise.

**How.** For a GET or HEAD page or API call, if the first box tried has sent no headers after `HEDGE_MS`
(800), the same request goes to the next box too, and the first whole, checked answer is the reader's; the
other request is aborted. One hedge per request, on the first box binding tried (after a failed shared copy
too); never for `/_box` files, images (a second resize), the app box, or any other method. A first box
that fails before `HEDGE_MS` is followed by the other box as before. A hedge at or above the try's own
header time never fires. Successful LAX answers measured p50 about 500 ms, and about 5% of them took over
800 ms whole (10 December), so expect a few percent of first tries to be asked twice.

**Counted.** blob12 says how a hedge ended (`first`: the first box answered after all; `second`: the other
box did; `none`: both failed), blob13 the first box; blob4 is still the box that answered. On a hedged point
blob11 is written too ('' on `/book`). A first box that only lost the race is not in blob6 and the point's
reason is not `failover`: it did not time out, and the reader waited `HEDGE_MS`, not the timeout. It does
count one failure toward that box's breaker, so a hung box still opens it and the stop sees `breaker_open`.
A first box that reaches its own timeout, or fails, while the hedge is in flight is in blob6 as before.

```sql
SELECT blob10 AS colo, blob13 AS first_box, blob12 AS hedge, SUM(_sample_interval * double3) AS n
FROM sl_web_origin WHERE timestamp > NOW() - INTERVAL '1' DAY AND blob12 != ''
GROUP BY colo, first_box, hedge ORDER BY n DESC
```

**Undo.** `npx wrangler deploy --var HEDGE_MS:0`, then `HEDGE_MS = "0"` in `wrangler.toml` by PR.

## Edge cache for box pages

**Where:** the Worker caches box pages itself, in the Workers Cache API, under one key for
both boxes: `https://sourcelibrary.org/_box/page-cache/book/<path>?<query>`.

**Why the Worker and not Cloudflare's own cache of the box's answer:** a box answer comes
through a VPC binding, not through the zone, so no zone cache holds it; the Worker's own
copy is the only edge copy there is, one for both boxes.
One key of our own is also the guarantee that a box copy (which loads `/_box` assets) and
the Vercel copy (`https://sourcelibrary.org/book/...`) are never served in each other's
place: they are different keys.

**How long, and which routes:** from the box's own `Cloudflare-CDN-Cache-Control` if it
sends one (Cloudflare gives that header priority too), else its `CDN-Cache-Control`, which
comes from the same `next.config.ts` rules as Vercel's copy, **capped at `EDGE_TTL_MAX_S`
(600 s)** until stage 0 has measured soft-error rates (#904 item 3): `/book/*` is a day on
Vercel and 10 minutes here; the preview routes and `/book/:id/read` never (`private, no-store`).
Tracking parameters (`utm_*`, `fbclid`, `gclid`, `msclkid`, …) are left out of the key
(#904 N5). No route list is copied
into the Worker, so the two cannot drift. `stale-while-revalidate` is not honoured by the
Cache API; a box copy expires after the day and the next reader's visit renders it.

**Never stored:** a non-GET; a request with an RSC or Next router header or an `_rsc`
query (flight data under a page key is the poisoning shape `next.config.ts` guards
against); any session cookie (those readers never reach a box anyway); an answer that is
not 200 (or a permanent redirect, below), sets a cookie, or whose `CDN-Cache-Control` is
missing, private, no-store or no-cache.

**Permanent redirects are stored too (#1050).** On 2026-11-25, 45% of box answers were
301/308s (`/book/<slug>?page=N` → `/book/<slug>/page/<id>`, `/book/<id>` → `/book/<slug>`,
`/page-number/N` → `/page/<id>`), and the Worker had stored none of them, while Vercel's
identical copies carry the same `public, max-age=86400` edge rule and the zone cache keeps
them. A 301 or 308 is stored under the same key and the same cap as a page, with every guard
a page has, and only when its `Location` is a path on this site or `https://sourcelibrary.org/…`
(`onSiteLocation()`): a stored redirect can never send a later reader anywhere a Vercel
redirect would not. A 302 or 307 is temporary by definition and never stored. Purge: the
`/book` purge names the same key, so an edit clears a stored `/book/<id>` → slug redirect;
a `?page=N` redirect is not named by the path-only purge and lives out the 600 s cap.

**Why not stored, and where (#1050).** Each box page point carries `blob9`, why it was not
stored (`''` when stored, a hit, or no cache was asked): `rsc`, `session`, `auth`, `method`,
`path`, `off` (`BOX_EDGE_CACHE=0`), `status_<n>`, `location`, `set_cookie`, `cdn_cc`; and
`blob10`, the Cloudflare data centre (`AMS`). The Cache API is per data centre, so a repeat
only becomes a hit in the same one; `blob10` is what decides whether a store every data
centre shares is worth building. The box hit share, and why the rest missed:

```sql
SELECT blob5 AS cache, blob9 AS why, SUM(_sample_interval * double3) AS n
FROM sl_web_origin
WHERE timestamp > NOW() - INTERVAL '1' DAY AND blob3 = 'page' AND blob1 = 'box' AND blob7 != 'staff'
GROUP BY cache, why ORDER BY n DESC
```

**What a reader sent to a box sees:** `X-SL-Origin: box` and `X-SL-Edge-Cache: HIT | MISS | BYPASS`, plus `X-SL-Edge-Copy: shared` when the answer came through the shared name (#1111).

### The box build's static files (#928)

A box page loads its CSS and JS from `/_box/_next/static/*`. Before #928 the Worker fetched
each file from a box on every request (stage 0: median 0.45–0.57 s per file through the
Worker from the Netherlands, against 0.18 s for Vercel's edge-cached copy). Now the Worker
keeps them in the same Cache API.

**The key is the file's own URL**, query included (`https://sourcelibrary.org/_box/_next/static/chunks/<hash>.css`).
That is safe because Next puts a content hash in every file name under `_next/static`: one
URL is one content, on both boxes and across releases (stage 0: both boxes' pages ask for
the same 28 of 28 file names). It needs no prefix of ours: nothing but a box ever answers a
`/_box` URL, and the page keys live under `/_box/page-cache`, which is not under
`/_box/_next/static`, so the two can never be served for each other. Only paths under
`/_box/_next/static/` are cached; any other `/_box` path is fetched from a box as before.

**Stored only when:** a GET without a `Range` header; the box answered 200 with
`X-SL-Origin: box` (the proof #926 added, checked again before the store); no `Set-Cookie`;
and its `Cache-Control` says `public` and `immutable` with a max-age (Next sends
`public, max-age=31536000, immutable`). **Never stored:** a 404 (a box that has not built a
release yet answers 404 for a file the other box has; that 404 is still tried on the other
box, whose 200 is then the one stored), a 304, a 206, a 5xx, or any answer from a box that
failed.

**What the browser gets on a hit:** the box's answer as it was stored: its `Content-Type`,
its `Cache-Control: public, max-age=31536000, immutable`, never a cookie (stripped on the way
in and again on the way out), plus `X-SL-Origin: box` and `X-SL-Edge-Cache: HIT`. A file the
Worker fetched from a box says `MISS` (stored) or `BYPASS` (not storable, or the cache off).
The Cache API keeps the copy by that same `Cache-Control`, so up to a year in each data
centre, or until Cloudflare evicts it; longer than a box keeps the build (7 days) is fine,
since the content under a hashed name never changes.

**How a copy leaves:** a purge by URL of the file's URL removes it (the next request in each
data centre fetches it from a box again); `purge_everything` empties every stored file with
the rest of the zone, which costs one box fetch per file per data centre and nothing else. A
release purges nothing and need not: its new files have new names. `BOX_EDGE_CACHE=0` turns
off the cache for static files and pages together.

**Counted** like a page hit: outcome `box`, reason `asset`, blob4 `cache`, blob5 `hit`. A box
answer has blob4 the box and blob5 `miss` or `bypass`. The stop
(`scripts/audit/web-origin-fallbacks.mjs`) already leaves every `hit` row out of `sent` and
out of each box's tries, so an asset hit is neither a box answer nor a failure: the share is
over the files a box was asked for (tested).

**How a copy leaves the cache:**

| What clears the Vercel copy today | Clears the box copy | How |
|---|---|---|
| Its 24 h `CDN-Cache-Control` max-age | yes | the box copy is stored for at most `EDGE_TTL_MAX_S` (10 min) |
| `purge_everything` (`scripts/purge-warm.sh`, run by `deploy-prod.sh`; the manual purge in `deploy-and-caching.md`) | yes | it empties the zone's cache, Cache API entries included per Cloudflare's docs; not run at stage 0 (it empties every reader's cache), so still unshown |
| `purgeCloudflareUrls()` (`src/lib/cloudflare-cache.ts`): `revalidate-book`, `revalidate`, a book edit, a visibility flip, identity review | yes | it now adds the `/_box/page-cache` URL beside every apex `/book` path |
| `purgeUrls()` (`scripts/lib/cloudflare-purge.mjs`) from scripts | yes | same: `boxCacheTwin()` adds the box key for every apex `/book` URL |
| The shared copy (#1111, `https://box-edge.sourcelibrary.org/book/...`) | yes | both helpers name it beside the apex URL (`boxSharedUrlForPath()`, `boxSharedTwin()`); purge by URL clears every tier (measured, "The shared copy") |
| The stored copy (#1602, `https://sourcelibrary.org/_box/stored-copy/book/...`) | yes | both helpers name it beside the other two (`boxStoredUrlForPath()`, `boxStoredTwin()`); kept a week, served only when the boxes and Vercel both fail ("The stored copy") |
| The crawlers' copy of a front page (#1717, `https://sourcelibrary.org/_box/crawler-cache/book/<book>`) | yes | both helpers name it for a front page and its twins (`boxCrawlerUrlForPath()`, `boxCrawlerTwin()`); kept `EDGE_TTL_MAX_S` per data centre ("Crawlers") |
| A script or workflow with its own by-URL purge loop | (none left) | `tests/unit/purge-through-shared-helper.test.ts` fails on one in `scripts/`, `.github/workflows/` or `infrastructure/`: use `purgeUrls()` (#904 item 8, #1559) |
| A release (`release.yml`) | neither, and the box copy needs none | a release does not purge Cloudflare (#4753). A box copy from the previous release still finds its assets: it is kept at most `EDGE_TTL_MAX_S` (10 min), and each box keeps 7 days of `/_box` builds. Pinned by `tests/unit/web-box-release-cache.test.ts` (#1559) |

The box's static files (previous section) are not in this table: no purge helper names
them and none needs to, since a new build means new file names. A purge by URL of one file,
or `purge_everything`, removes them like any entry.

A `revalidatePath` on Vercel needs no twin on the box: the box keeps no page cache of its
own (every render reads the database), so the edge copy is the only box copy there is.

Caveats, measured at stage 0, not assumed: the Cache API is per Cloudflare data centre (no
tiered cache: "The Cache API is not compatible with tiered caching",
https://developers.cloudflare.com/workers/reference/how-the-cache-works/), so a box page
is rendered once per data centre per TTL; and Cloudflare's docs say a purge by URL removes
Cache API entries ("A purge by URL does", https://developers.cloudflare.com/workers/runtime-apis/cache/)
and that purge everything removes "all assets associated with a Cloudflare zone from cache
in all data centers regardless of the method set" (how-the-cache-works), but nothing here
has shown it, so stage 0 checks it: load a page twice (`MISS`, then `HIT`), purge its
`/_box/page-cache` URL, load it again (`MISS`); the same for `purge_everything` once.

## The shared copy (#1111)

**Why.** The Cache API copy above is per Cloudflare data centre, and Tiered Cache does not cover it;
the VPC bindings bypass the zone cache entirely. With readers and crawlers spread over 200+ data
centres, it answered about 0.1% of box pages (8 repeats of about 3,200 stored pages in the day to
2026-11-26 10:00 UTC), where the boxes' own logs show about 24% of `/book` requests repeat a path
asked in the previous 10 minutes. Derek chose option A on #1111 (2026-11-26).

**How.** One public, proxied name, `box-edge.sourcelibrary.org`, a CNAME to ONE Cloudflare Tunnel,
`sl-web-edge`, with a connector on each box (`infrastructure/web-box/edge-hostname.sh`). The Worker
fetches a box page from that name with `cf: { cacheEverything: true, cacheTtlByStatus }`, so the zone
cache and Tiered Cache keep one copy every data centre reads.

| Design point | Settled as | Why |
|---|---|---|
| Cache key | the name's URL: `https://box-edge.sourcelibrary.org<path>?<query>`, tracking parameters left out | The key includes the host, and custom keys need Enterprise. One name for both boxes means one copy per page; two names would mean two copies and half the hits. |
| Both boxes behind one name | one tunnel, two connectors (cloudflared replicas) | The per-box tunnels and VPC services are not touched: they stay the fallback, with the per-box failover they have today. |
| Failover | shared name first, with `FIRST_BOX_TIMEOUT_MS` (1.5 s); on any failure the VPC bindings in the reader's bucket order with `BOX_TIMEOUT_MS`, within the same `BOX_DEADLINE_MS`; then Vercel | A connector whose box is down still takes requests (cloudflared does not health-check Caddy), so the name can fail when one box does; the bindings then serve, as now. A page fault (`soft_error`, `body_timeout`) goes to Vercel at once, as it does after a box. The shared path has its own breaker (`shared`). |
| What is kept | 200, 301 and 308, for `EDGE_TTL_MAX_S` (600 s); every other status never (negative TTL) | A status TTL overrides the box's headers, so the Cache API path's answer checks become request checks before the fetch: `requestNotStoredWhy()` (RSC, session, Authorization, method), `privateBoxPath()` (the `private, no-store` routes of `next.config.ts`; a test reads that file, so they cannot drift), and no file extension in the last segment. |
| Cookies | the reader's `Cookie` and `Authorization` are not sent to the name | One render serves every reader. A session cookie never gets this far (`decide()`), and is checked again. |
| Every answer checked | hit or miss: `X-SL-Origin: box`, not 5xx, whole body, `softError()`, a 301/308 `Location` on this site, no `Set-Cookie` | A bad answer is the shared path's failure; the reader gets a box over its binding, or Vercel. A bad copy that was kept costs a render per request until the copy expires or is purged; no reader is served it. |
| Counters | blob4 `shared`, blob5 `hit` / `miss` / `bypass`, blob9 `shared_<cf-cache-status>` on a bypass, `shared_failed` on a binding answer after the shared path failed; blob6 `shared:<why>` | `edge-cache-daily.mjs` counts shared hits as hits and names them (`shared_hit`); the stop leaves hits out and treats `shared` as a box with its own share, naming `BOX_SHARED=0` as the remedy. |
| Freshness | `purgeCloudflareUrls()` and `purgeUrls()` name the shared URL beside the apex URL and the Cache API key, for every apex `/book` URL | Tested (`tests/unit/web-origin-shared-copy.test.ts`), and on the zone: below. |
| The Cache API | not read or written for a page that took the shared path | The zone copy in the same data centre answers as fast. Assets keep the Cache API: their names are content hashes. |

**The switch.** `BOX_SHARED`: `0` (or unset) is the path before #1111, exactly; `staff` sends only
staff requests through the name (the first deploy, 2026-11-27); `1` sends every box page
(`wrangler.toml` ships with it since 2026-11-27 15:27 UTC).
`BOX_SHARED_ORIGIN` names the origin; `check-config.mjs` refuses a deploy with `BOX_SHARED` on and an
origin the Worker would ignore.

**The second lock: an edge rule.** The zone cache answers before Caddy's secret check, so a request
the zone may answer from cache must be refused without the secret before the cache. Book pages are
not cache-eligible for a direct client (no Cache Rule names the host, and Cloudflare keeps HTML only
when told to: a direct `/book/...` request is `DYNAMIC` and reaches Caddy, which refuses it), but a
URL with a file extension is: on 2026-11-26 a `.js` file fetched once with the secret was then served
to a request without it (`HIT`, from Warsaw). The Worker never sends such a path to the name
(`extension`), and the rule closes the rest. It is not made by `edge-hostname.sh`: the zone is at its 20
custom-rule limit (#976), so it is one more `or` clause of an existing rule whose action is **Block**,
added by `infrastructure/web-box/edge-rule.sh --apply` on main (in place since 2026-11-27, on rule
`f5ff5f80c744`; it needs `/root/.config/cf-waf.env`, a Zone WAF Edit token that expires 2026-12-31):

```
(http.host eq "box-edge.sourcelibrary.org" and not any(http.request.headers["x-sl-origin-secret"][*] eq "<SL_BOX_SECRET>"))
```

The value is the one in `/etc/sl-web/caddy.env` on either box (the Worker's `BOX_SECRET`). It is then
readable by anyone who can read the zone's WAF rules; rotating `BOX_SECRET` means changing it here too.
`infrastructure/web-box/edge-hostname.sh --check` shows it in place: a request with no secret gets
Cloudflare's block page (`cf-page`) instead of Caddy's empty 403, and `--purge-test`'s fifth line is a
403 instead of a `HIT`.

**Who the rule does not stop.** The Block rule sits below the zone's skip rules, and five of them skip
every later custom rule: the E2E token, the operator pass, verified search and preview crawlers, device
preview names (WhatsApp, Discord, Bluesky, Mastodon) and the MCP and policy paths. A request that matches
one of those reaches Caddy, which still refuses it without the secret (checked 2026-11-27 with a
`WhatsApp` user agent on a book page the shared copy held: `403`, `DYNAMIC`, empty). What such a request
could read from the zone cache is a file with an extension, and the Worker sends none through the name.
This is also why the check's no-secret probe sends no operator pass.

**Measured on the zone, 2026-11-26** (no Worker change deployed; a content-hashed box file under a
query of our own, so no reader's copy was touched; `edge-hostname.sh --purge-test`): through the name
with the secret, `MISS`, `HIT`, `purgeUrls()` of the name's URL (`purged 1`), `MISS`, `HIT`. Fetched
once from Paris (`CDG`, main), it was a `HIT` from Warsaw (`WAW`, sl-web-1): Tiered Cache keeps one copy
for both. Through the name without the secret: `/book/...` 403 from Caddy (`DYNAMIC`); an unknown path
with the secret 404.

**TTL.** The purge test passed, so a longer TTL than 600 s is possible. It is not worth it yet: the
boxes' logs put the repeat share at 24.1% within 10 minutes, 24.5% within an hour and 27.7% within a
day, so a day's TTL adds about 3.6 points, and it would keep a page that rendered complete but
quietly missing a section (#918) for a day instead of 10 minutes. Proposal: keep 600 until #918 gives
pages a degraded marker the Worker refuses, then `EDGE_TTL_MAX_S=86400` (Vercel's copy is kept a day and
cleared by the same purges).

**Not covered.** A `?page=N` redirect is purged only by its own URL, as before. A script with its own
inline purge loop leaves the shared copy too (the Cache API row of the table below).

### Deploy (Derek's laptop; PERCENT stays as it is)

1. The edge rule above. Then on main: `infrastructure/web-box/edge-hostname.sh --check` (the no-secret
   line must read `403|...|cf-page`).
2. `cd workers/web-origin && npx wrangler deploy` (`BOX_SHARED=staff` from `wrangler.toml`; readers see
   no change: only staff requests take the name).
3. Staff check from two data centres, on a book that is NOT a tenant's: a tenant book (`tenant_slug`
   set, e.g. `atalanta-fleeing-maier`) answers 308 to `bph.sourcelibrary.org`, which the shared path
   never keeps (`BYPASS`, blob6 `shared:location`). A unique query, so no earlier copy answers, the same on both:
   from the laptop, then from main (Paris), each with the staff cookie and the operator pass in a curl
   config on a pipe (`-K -`, as in "To repeat a check" below):
   `https://sourcelibrary.org/book/works-and-days-hesiod?shared-check=<n>`. The first answer carries
   `X-SL-Origin: box`, `X-SL-Edge-Copy: shared`, `X-SL-Edge-Cache: MISS`; the second, from the other data
   centre, `HIT`. Or read the counters:
   `SELECT blob4, blob5, blob10, blob6 FROM sl_web_origin WHERE timestamp > NOW() - INTERVAL '10' MINUTE AND blob7 = 'staff' AND blob3 = 'page'`
   shows `shared miss <colo1>` then `shared hit <colo2>`. If the answers are a box over a binding with
   blob6 `shared:unproven_403`, the edge's bot rules challenge the Worker's subrequest: add
   `(http.host eq "box-edge.sourcelibrary.org")` to the Super Bot Fight Mode skip rule (`1e6e3ac9`), as
   was done for `pg-api` on #976, and repeat.
4. Purge on the staff path: on main,
   `node --env-file=.env.production.local --input-type=module -e "const {purgeUrls}=await import('./scripts/lib/cloudflare-purge.mjs'); console.log(await purgeUrls(['https://sourcelibrary.org/book/works-and-days-hesiod?shared-check=<n>']))"`,
   then the same request: `MISS`, then `HIT`.
5. Every box reader: `npx wrangler deploy --var BOX_SHARED:1`. Watch the stop's next runs
   (`/var/log/sourcelibrary/web-origin-fallbacks.log`: `per box: shared .../...`) and the next daily row
   (`box ... (N from the shared copy)`). A PR then sets `BOX_SHARED = "1"` in `wrangler.toml` so a plain
   deploy keeps it.

### Undo, each step

- The Worker's use of the name: `npx wrangler deploy --var BOX_SHARED:0` (under a minute; the path
  before #1111, exactly). Copies already kept expire within `EDGE_TTL_MAX_S`.
- The edge rule: remove its clause in the dashboard.
- The name, both connectors and the tunnel: on main, `infrastructure/web-box/edge-hostname.sh --undo`
  (stops and removes `cloudflared-sl-web-edge` on both boxes, deletes the DNS record, deletes the
  tunnel; `cloudflared-sl-web` and the VPC services are left as they are).

## Localized twins (#1315)

**Why.** The translated copies are about $152 a month of the Vercel bill, 83% of them `/xx/book/*`
(#1095: 279K requests a day at Cloudflare, 179K reach Vercel, 25% of those readers). Before #1315 the
Worker's routes covered only `/book`, so every one stayed on Vercel. Only readers move: bots stay on
Vercel here as on `/book` (`INCLUDE_BOTS=0`), so at `PERCENT=50` this takes roughly half of the $38
reader share off the bill. The $114 bot share is a separate question (#1095).

**What goes to a box.** Exactly the twin shapes under `src/app/<locale>/book/`
(`isLocaleBookPath()`): `/<loc>/book/<id>`, `/<loc>/book/<id>/page/<pageId>` and
`/<loc>/book/<id>/page-number/<n>`, for `es`, `la`, `nl`, `zh` (`LOCALE_PREFIXES`; a test holds it
equal to `PREFIXED_LOCALES` in `src/lib/locale-path.ts`, to the routes in `wrangler.toml` and to
Caddy's `@reader` line). Anything else under a locale prefix, the twins' link-preview cards
included, is passed to Vercel untouched (reason `path`); a test walks `src/app/<loc>/book/` so a new
twin route that the pattern does not name fails. Every other rule of `/book` applies unchanged:
apex only, GET, no session cookie, no bot, the reader's bucket under `PERCENT`.

**The switch.** `BOX_LOCALE_TWINS`: `0` or unset, none (reason `locale_off`); `staff`, staff only
(`locale_staff_only` for the rest; `wrangler.toml` ships with it); `1`, as `/book`. Neither reason is
`bucket`, so the stop's silent check does not count those readers as expected on a box.

**Measured on sl-web-2's loopback before the change** (job `web-loc-1315-boxcheck`, 2026-11-29,
https://github.com/Embassy-of-the-Free-Mind/sourcelibrary-v3/issues/1315#issuecomment-7252838522):
the box renders every shape of every locale with the same status, redirect target and size (within
1%) as Vercel; all nine 200s pass `softError()`; the id form 308s to the slug, `page-number` 308s to
the page, a book with no edition in the language 307s to the English page (passed on, never kept),
a BPH book 308s to `bph.sourcelibrary.org` (passed on, never kept, as on `/book`).

**Caching.** Next gives the twins no `CDN-Cache-Control` (`next.config.ts` has the rule for
`/book/:path*` only) and `Cache-Control: private, no-store`, on Vercel and on a box alike, so
Cloudflare keeps none of Vercel's copies (`cf-cache-status: BYPASS`, measured) and Vercel renders
each one (`x-vercel-cache: MISS`). On the box path: the shared copy keeps a twin's 200, 301 or 308
for `EDGE_TTL_MAX_S` (600 s), as it keeps a `/book` page (its status TTL does not read the box's
headers; the twin is the same component as the English page, rendered for an anonymous reader, with
no cookie sent); the Cache API fallback stores none of them (`cdn_cc`). Giving the twins the `/book`
edge rule in `next.config.ts` would let Cloudflare keep Vercel's copies too; not done here, because
no purge names the apex `/xx/book` URLs.

**Purges.** `purgeCloudflareUrls()` and `purgeUrls()` name, for every apex `/book/...` path, the two
box copies (Cache API key and shared URL) of the path AND of its four twins (`boxBookPathForms()`,
`boxBookUrlForms()`): an edit to a book changes every language's page of it. That is 11 URLs per
`/book` path where there were 3. A twin path given directly names only its own copies.

### Deploy, in this order

The box release already serves the twins (above); only Caddy and the Worker change. Caddy first:
with the Worker routing twins to a Caddy that 404s them, every twin is a box failure
(`unproven_404`) and the stop pages.

1. **Caddy, both boxes** (a box step; main has ssh to both), from a main checkout at the merge
   commit, with `addr()` defined first as in `infrastructure/web-box/edge-rule.sh` (the box's
   address from the Hetzner API, never printed):
   ```
   for b in sl-web-2 sl-web-3; do
     A=$(addr $b)
     scp infrastructure/web-box/Caddyfile root@$A:/etc/caddy/Caddyfile.new
     ssh root@$A 'set -e; cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.before-1315
       # Not `. caddy.env`: SL_BOX_BIND holds a space (systemd reads it, a shell does not), so read it line by line.
       while IFS= read -r line; do [ -n "$line" ] && export "${line%%=*}=${line#*=}"; done < /etc/sl-web/caddy.env
       caddy validate --adapter caddyfile --config /etc/caddy/Caddyfile.new >/dev/null
       install -m 0644 /etc/caddy/Caddyfile.new /etc/caddy/Caddyfile && systemctl reload caddy
       for p in /es/book/works-and-days-hesiod /book/works-and-days-hesiod /es/collections/x; do
         code=$(printf "header = \"X-SL-Origin-Secret: %s\"\n" "$SL_BOX_SECRET" | curl -sk -K - -o /dev/null -D /tmp/h1315 -w "%{http_code}" \
           --resolve box1.sourcelibrary.org:8443:127.0.0.1 "https://box1.sourcelibrary.org:8443$p")
         echo "$p $code $(grep -i "^x-sl-origin" /tmp/h1315 | tr -d "\r")"
       done; rm -f /tmp/h1315'
   done
   ```
   Want, on each box: `/es/book/...` `200` with `x-sl-origin: box`; `/book/...` `200` with it;
   `/es/collections/x` `404` without it (Caddy's own). Undo:
   `cp /etc/caddy/Caddyfile.before-1315 /etc/caddy/Caddyfile && systemctl reload caddy`.
2. **The Worker, staff only** (laptop): `cd workers/web-origin && npx wrangler deploy`
   (`BOX_LOCALE_TWINS=staff` from `wrangler.toml`; `PERCENT` and `/book` unchanged).
   `check-config`'s `ok` line prints first. The four new routes appear under the Worker in the
   dashboard.
3. **Staff check**, with the staff cookie and the operator pass in a curl config on a pipe (as in
   "To repeat a check"), a unique query, one twin of each locale:
   `https://sourcelibrary.org/es/book/works-and-days-hesiod?loc-check=<n>`,
   `/la/book/jan-moninckx-maria-moninckx-moninckx-atlas-vol-9-1686-moninckx?loc-check=<n>`,
   `/nl/book/book-of-hours-manuscript-ca-1500-church?loc-check=<n>`,
   `/zh/book/the-true-meaning-of-the-lord-of-heaven-ricci/page/69af12380092756351e4478d?loc-check=<n>`.
   Each: `X-SL-Origin: box`, `X-SL-Edge-Copy: shared`, `MISS`, then `HIT` on a repeat. Without the
   staff cookie the same URL carries no `X-SL-Origin` (Vercel, reason `locale_staff_only`).
   Purge on the staff path: `purgeUrls(['https://sourcelibrary.org/book/works-and-days-hesiod?loc-check=<n>'])`
   on main (as in "The shared copy", step 4) names the `/es` twin's shared URL too; the `/es` URL
   with that query then answers `MISS`.
4. **Every reader**: `npx wrangler deploy --var BOX_LOCALE_TWINS:1`, then a PR setting
   `BOX_LOCALE_TWINS = "1"` in `wrangler.toml` so a plain deploy keeps it. Watch the stop's next runs
   (`/var/log/sourcelibrary/web-origin-fallbacks.log`) and the counters:
   `SELECT blob1, blob4, blob5, SUM(_sample_interval * double3) AS n FROM sl_web_origin WHERE timestamp > NOW() - INTERVAL '15' MINUTE AND blob3 = 'page' GROUP BY blob1, blob4, blob5`.

**Undo.** `npx wrangler deploy --var BOX_LOCALE_TWINS:0` (under a minute; the twins go back to
Vercel untouched, the routes stay and cost one Worker request each, about 4.5M a month at #1095's
volume, about $1.35 on Workers Paid). To take the routes out as well: remove the four
`/xx/book/*` lines from `wrangler.toml` and deploy.

## The API slice (#1539)

**State: `API_PERCENT = 50` since 2026-12-08 (taken after an independent read, #1554; crawlers on families `all=25`, home/search/library 0).** Before that, `API_PERCENT = 25` since 2026-12-03 08:43 UTC (version `d8c1617a`; Derek's yes; both gates of
#1554 met: the alarm of PR #1553 on main's cron, and every run of the stop ok from 1 December). Next: 50 after a
clean 24 h, with the 2 December Vercel bill read first. Before that: `API_PERCENT = 10` since 2026-12-02 07:14 UTC (version `f66881f4`; Derek's "defaults" to the
job's DECISION on #1539). Caddy on both boxes carries `@api` (installed 07:0x UTC, backup
`/etc/caddy/Caddyfile.before-1538`); as staff all nine routes answered `X-SL-Origin: box`. **No
step past 10 before both gates of #1554 are met:** the box-behind-release alarm (PR #1553) merged and
on main's cron, and 24 clean hours of the stop at 10, so not before 3 December 07:15 UTC. Read the
2 December Vercel bill before 50.

Nine read-only GET routes that need no sign-in, about 148,600 calls a day and roughly $43 of the
$190 a month the API costs on Vercel (#1539, comment 2): `/api/likes`, `/api/presence/count`,
`/api/prompts`, `/api/books/<id>` (the book itself; `/text`, `/pages` and every other sub-path stay
on Vercel), `/api/gallery/image/<id>`, `/api/analytics/stats`, `/api/access`, `/api/gallery/stats`,
`/api/gallery/collections`.

Who goes to a box (`decideApi()`): a GET to exactly one of those paths, on the apex, with no
session cookie, **no `Authorization` header** (checking a key writes `api_keys`, which the box's
database user may not, so every API key stays on Vercel), from a caller who is not a known bot,
whose address bucket is under `API_PERCENT`. Staff (the `sl_box_staff` cookie) go to a box when
`API_PERCENT` is `staff` or above 0. Everything else, every POST included, passes to Vercel
untouched. An API answer is never kept in the Worker's edge cache or the shared copy. A box that
fails, times out or answers 5xx is covered by Vercel; a box 404 is checked with Vercel, as for a
page. Counted as kind `api`; the stop judges it on its own and pages "set API_PERCENT to 0".

`API_PERCENT = "0"` (the default, and anything unparsable) sends nobody, staff included: the
routes then only add the Worker's own hop. Writes from the slice: `/api/books/<id>` inserts an
`api_usage` row, which the box's user may already do (#886); nothing else writes.

To turn it on:

1. Both boxes' Caddy must carry the `@api` block (`infrastructure/web-box/Caddyfile`): install it
   with `setup.sh`'s Caddyfile step and reload Caddy, one box at a time. Until then a box answers
   these paths 404 without `X-SL-Origin: box`, and the Worker falls back to Vercel.
2. `npx wrangler deploy --var API_PERCENT:staff`, and check as staff that
   `curl -sI -b sl_box_staff=… https://sourcelibrary.org/api/presence/count` answers
   `X-SL-Origin: box`.
3. `npx wrangler deploy --var API_PERCENT:10`; then 25, 50, 100, each after a clean 24 h of the stop.
   Change the `API_PERCENT` line here by PR at each stage, so a later plain deploy keeps it.

Back: `npx wrangler deploy --var API_PERCENT:0` (under a minute).

## The image slice (#1561)

**State: `IMAGE_PERCENT = 50` since 2026-12-08 (taken after an independent read, #1554; crawlers on families `all=25`, home/search/library 0).** Before that, `IMAGE_PERCENT = 25` since 2026-12-03 21:28 UTC (version `4371c545`; taken after an
independent read, as #1554 sets for a reversible step; at 10 the stop counted 0 failed of 250 box image
answers in 30 hours). Next: 50 after a clean 24 h. The slice is small: about 700 eligible calls a day on
3 December, against about 4,800 signed calls that stay on Vercel, so this dial moves little of the bill.
Before that: `IMAGE_PERCENT = 10` since 2026-12-02 15:27 UTC (Derek's "yes"; Worker version `4e9d58cd`):
10 in 100 anonymous image calls whose source is our own image host were answered by a box. Steps 1 to
5 below were run that day, in order; both boxes carry the guard (`/etc/sl-web/guard.cjs.before-1561`
is the old one) and the Caddyfile with `@image` (`/etc/caddy/Caddyfile.before-1561`). Each further step
waits on #1554's gate (a clean 24 h) and one independent read (Derek's rule of 2026-12-03 for reversible steps).

`/api/image` resizes page images: about 7,800 calls a day reached Vercel on 1 December, about $43 of
the $49 a month the image routes and `/_next/image` cost (#1539 comment 1, #1554). Cloudflare's own
cache answers almost none of them (1K of 112K on 25 November, #1095). A box can carry the load: 0.21 s
of CPU a call, nothing written to disk, 486 MB peak (#1539 comment 3).

Who goes to a box (`decideImage()`): a GET to exactly `/api/image` on the apex, with no session
cookie, no `Authorization` header, no signed `itk` (our own exports: the box holds no production
signing secret and would budget them as an anonymous script), no `clean`, from a caller who is not a
known bot, whose `url` is `https://images.sourcelibrary.org/…` exactly, and whose address bucket is
under `IMAGE_PERCENT`. Any other source host stays on Vercel (reason `source`): the box's guard lets
Next fetch from our own image host and from no other outside host. 99.8% of the image calls that
reach Vercel fetch from that host (#1539 comment 3). `/api/crop-image`, `/api/iiif` and
`/_next/image` are not in the slice.

How a box answers: through the shared copy first (`BOX_SHARED`, box-edge, kept `IMAGE_EDGE_TTL_S`, a
day by default), so a repeat is an edge hit and not a second resize; a width above 1,600 px (answered
`private, no-store`) skips it. Then the boxes' own bindings, not stored. A box gets
`IMAGE_BOX_TIMEOUT_MS` (4 s) for its headers, since it fetches and resizes before it answers. A box
that fails, is slow or answers 5xx is covered by Vercel; a 404 is checked with Vercel; a 400, 413 or
429 is the route's own answer and is passed on. Images keep their own breakers, per box and on the
shared name, so a failing or slow image cannot move page readers off a box or off the shared copy,
and an image that works cannot clear a box's page failures. An image 5xx (the route's 502 when our
image host has no such file) is asked of Vercel and marks nothing failing. A shared-path timeout goes
straight to Vercel, so a slow image is not resized on a second box.
Counted as kind `image`; the stop judges it apart and pages "set IMAGE_PERCENT to 0", and does not
count a fallback that Vercel answered 5xx too (the source, not the box). The box error alarm (`scripts/audit/web-box-errors.mjs`) counts
every 5xx in Caddy's log, so an image whose source is missing (the route's 502) counts there too:
watch it at the staff step.

The guard (`infrastructure/web-box/guard.cjs`, `IMAGE_HOSTS`): `images.sourcelibrary.org` by exact
name, written in the file and not read from the environment; https on 443, GET and HEAD only; the
socket only as an options object on 443, resolved through a lookup that refuses the answer if any
address in it is private, loopback, link-local, CGNAT or reserved (IPv6: global unicast only). Every
other outside host, any private address and any redirect to either stay refused. Proven in
`tests/web-box-guard-image-host.test.ts`.

### Turn it on, in this order

Each step from a checkout of main at the merge commit; the box steps from main (it has ssh to both
boxes), with `addr()` from `infrastructure/web-box/edge-rule.sh` (the address from the Hetzner API,
never printed). One box at a time, sl-web-3 first.

1. **The guard, one box at a time.** It reaches a box only by hand (as `setup.sh` installs it), and
   the four site processes read it when they start:
   ```
   A=$(addr sl-web-3)
   scp infrastructure/web-box/guard.cjs root@$A:/etc/sl-web/guard.new.cjs
   ssh root@$A 'set -e; cp /etc/sl-web/guard.cjs /etc/sl-web/guard.cjs.before-1561
     node --check /etc/sl-web/guard.new.cjs; install -m 0644 /etc/sl-web/guard.new.cjs /etc/sl-web/guard.cjs
     for p in 3101 3102 3103 3104; do systemctl restart sl-web@$p; sleep 20; systemctl is-active sl-web@$p; done  # or wait for /favicon.ico 200, as sl-web-deploy does: about 4 s a process
     curl -s -o /dev/null -w "%{http_code} %{size_download}\n" -H "Host: sourcelibrary.org" -H "Sec-Fetch-Dest: image" \
       "http://localhost:3101/api/image?url=https%3A%2F%2Fimages.sourcelibrary.org%2Farchived%2F674057212677591a7c897d60%2F2.jpg&w=400"
     tail -n 3 /srv/sl-web/log/guard.jsonl | cut -c1-160'
   ```
   (`localhost`, not `127.0.0.1`: the processes listen on `-H localhost`. The new file needs a `.cjs`
   name for `node --check` to read it, and with `set -e` the check must be its own command, not the left
   side of `&&`.) Pass: each process `active`; the image `200` with some tens of KB (it was `500` before); the
   guard log shows no refusal of `images.sourcelibrary.org`. Watch the stop and
   `web-box-errors.mjs` for 15 minutes (pages and the API slice are unchanged by this step), then
   sl-web-2 the same way. Undo, per box:
   `install -m 0644 /etc/sl-web/guard.cjs.before-1561 /etc/sl-web/guard.cjs` and the same restarts.
2. **Caddy, one box at a time**, with the `@image` block: the recipe of "Localized twins" step 1,
   backup `/etc/caddy/Caddyfile.before-1561`, and these paths in its loop:
   `/api/image?url=https%3A%2F%2Fimages.sourcelibrary.org%2Farchived%2F674057212677591a7c897d60%2F2.jpg&w=400`
   and `/api/crop-image`. Pass, on each box: the first `200` with `x-sl-origin: box`; the second
   `404` without it (Caddy's own). Undo: `cp /etc/caddy/Caddyfile.before-1561 /etc/caddy/Caddyfile && systemctl reload caddy`.
   Not before step 1 on that box: an `@image` block in front of the old guard answers 500, which the
   Worker covers with Vercel but the box error alarm counts.
3. **The Worker at 0** (laptop, a fresh origin/main worktree): `cd workers/web-origin && npx wrangler deploy`.
   The new route `sourcelibrary.org/api/image*` appears under the Worker. Pass: as staff and
   anonymous, an `/api/image?url=…` answer has no `X-SL-Origin` header (Vercel's own answer). From
   here the Worker runs on every image call that passes the firewall (about 37,000 a day on 25
   November, #1095: about a million Worker requests a month, under $1). Undo: remove the
   route line and deploy, or leave it: at 0 it changes no answer.
4. **Staff check**: `npx wrangler deploy --var IMAGE_PERCENT:staff`, then with the staff cookie (and
   the operator pass, as in "Localized twins" step 3) fetch two image URLs taken from a real book
   page, one at `w=400` and one at `w=2000`. Pass: `X-SL-Origin: box`, `Content-Type: image/jpeg`;
   the first `X-SL-Edge-Copy: shared` with `X-SL-Edge-Cache: MISS`, then `HIT` on a repeat; the
   second `X-SL-Edge-Cache: BYPASS` and `Cache-Control: private, no-store`; each image the same
   width as Vercel's answer for the same URL without the cookie; a URL on another host (an
   `archive.org` scan) still without `X-SL-Origin`. Open one book page as staff and look at it.
   Undo: `--var IMAGE_PERCENT:0`.
5. **10%**: `npx wrangler deploy --var IMAGE_PERCENT:10`, and change the `IMAGE_PERCENT` line in
   `wrangler.toml` by PR so a later plain deploy keeps it. Pass: the next stop runs print
   `images: 0 of N box misses failed`, and `web-box-errors.mjs` stays quiet. Then 25, 50, 100,
   each after a clean 24 h, under #1554's gates.

Back at any step: `npx wrangler deploy --var IMAGE_PERCENT:0` (under a minute). The guard and Caddy
may stay as they are at 0: nothing is sent to them.

## Page families (#1538)

**State: `FAMILY_PERCENT = all=50` since 2026-12-08 (taken after an independent read, #1554; crawlers on families `all=25`, home/search/library 0).** Before that, `FAMILY_PERCENT = all=25` since 2026-12-03 08:43 UTC (version `d8c1617a`; Derek's yes; both
gates of #1554 met). Next: 50 after a clean 24 h, with the 2 December Vercel bill read first.

**Crawlers: `FAMILY_BOT_PERCENT = all=10,home=0,search=0,library=0` since 2026-12-03 22:55 UTC** (version
`d47372d9`; taken after an independent read, #1554). About 104,000 crawler requests a day were on family
pages, all on Vercel; this moves about 9,000 of them. "Crawler" is everything `isBot()` names: search
engines, and also scripts (`python`, `curl`, `axios`, `node-fetch`, headless browsers, monitors) and any
User-Agent under 10 characters. The share is 10% of crawler *addresses* (the bucket), so one busy address
can bring more than 10% of the requests. Each is a fresh box render: a crawler never reads or writes an
edge copy.
- **Parity first**, as for `/book`: `scripts/audit/web-origin-bot-parity.mjs` takes family paths too. On
  57 addresses crawlers had asked for (2 to 5 per family, 12 localized, 9 with a query string), 49 were the
  same on every field an indexer reads and 2 were a 404 from both. The other 6 are the three families left out.
- **Left out, and why.** `home`: the tool adds a query string and a homepage with a query has no route
  (#1551), so a homepage cannot be compared with it. `search`: the box page carries an `<h1>` and about
  twice the text of Vercel's cached one (`/search`, `/es/search`, `/search?q=…`); same title, canonical
  and robots; not explained. `library`: `/browse/titles/other?page=N` is a `soft_error` on a box for every
  N above 1 (readers get Vercel's page), and a crawler walking those pages would page the stop. Bring each
  back with its own parity run.
- **Reading the stop.** Family pages are one group for readers and crawlers, so the clean 24 h before the
  readers' next step is read split by `blob7`. The page for that group says to empty both shares; to take
  only the crawlers off: `npx wrangler deploy --var FAMILY_BOT_PERCENT:`. The `/_box` files a rendering
  crawler fetches from a family page carry no family and count in the `bots` group ("set BOT_PERCENT to 0").
- **Deploy a value with commas from the file**, not `--var`: set it in `wrangler.toml`, compare the live
  vars with the file, `npx wrangler deploy`, read the value back.
- Next: 25 after a clean 24 h. Before that: `FAMILY_PERCENT = all=10` since 2026-12-02 07:14 UTC (version `f66881f4`; Derek's "defaults"
to the job's DECISION on #1538); `FAMILY_BOT_PERCENT` empty then, so every crawler was still on Vercel.
Steps 1 to 4 of "Deploy, in this order" are done: as staff one page of every family answered
`X-SL-Origin: box`, public pages `X-SL-Edge-Copy: shared` with `MISS` then `HIT`. **No
crawlers and no step past 10 before both gates of #1554 are met:** the box-behind-release alarm
(PR #1553) merged and on main's cron, and 24 clean hours of the stop at 10, so not before 3 December
07:15 UTC. Read the 2 December Vercel bill before 50. The end state Derek chose there: everything an
anonymous visitor or crawler reads moves to the boxes; Vercel keeps sign-in, admin, previews and the standby.

**Why.** Derek, 2 Dec 2026: "we do want to reduce vercel pricing to very very little." After `/book`,
the pages that are not book pages are the next share of the Vercel bill (the dollar table is on #1538).
Each family below was checked box against Vercel on 20 real addresses (#1538, comment "1. The table"):
same status and title everywhere except `/how-it-works`, which a box answers 500.

**What goes to a box** (`pageFamily()`, `PAGE_FAMILIES`), each family by its own share:

| Family | Paths |
|---|---|
| `home` | `/`, `/es`, `/la`, `/nl`, `/zh` |
| `collections` | `/collections`, `/collections/*`, `/es/collections*`, `/zh/collections*` |
| `gallery` | `/gallery`, `/gallery/*` except `/gallery/review` and `/gallery/curate` (curator tools) |
| `artwork` | `/artwork*`, `/artist/<name>` |
| `articles` | `/articles*`, `/es/articles*`, `/es/blog*` |
| `encyclopedia` | `/encyclopedia*` |
| `authors` | `/author/<name>` |
| `library` | `/library`, `/browse*`, `/explore*` |
| `works` | `/works`, `/work/<id>`, `/work/<id>/compare` |
| `search` | `/search`, `/es/search`, `/la/search`, `/zh/search` (the page only; results come from `/api/search`, on Vercel) |
| `about` | `/about*` and its four translations, and the editorial pages: `/ai-partners`, `/for-researchers`, `/privacy`, `/terms`, `/licensing`, `/dmca`, `/sponsors`, `/developers`, `/brand`, `/connect`, `/identify`, `/curated`, `/volunteers`, `/librarian` (+ `/es`, `/zh`), `/support` (+ `/es`), `/contribute*`, `/quality*`, `/updates*`, `/lists*` |
| `give` | `/give`, `/pledge` (the visitor's country picks the tax route; the Worker passes it to the box) |

Never, whatever the shares say: `/how-it-works` (500 on a box: its page search times out there),
`/search/text` (it writes the search log, which the box's database user may not), every file (a dot
in the last segment: favicon, robots, sitemaps), every link-preview card, a trailing slash, the
librarian's rooms and threads, and everything not listed: `/auth`, `/account`, `/admin`, `/api`,
`/embed`, `/review`, tenant hosts (the Worker runs on the apex only, and a box pins the Host,
`tenant-lockdown.md`). Every other rule of `/book` holds: GET, no session cookie, staff by cookie,
the reader's bucket.

**The switch.** `FAMILY_PERCENT` (readers) and `FAMILY_BOT_PERCENT` (crawlers), each
`family=percent` pairs: `collections=10,gallery=10`, or `all=10` for every family a pair does not
name; `family=staff` sends staff only. Empty, the default and how #1545 shipped: every
family page is answered by Vercel untouched (the very Response it sent, reason `family_off`), staff
and crawlers included. `PERCENT` and `BOT_PERCENT` never apply to a family, and the family shares
never apply to `/book`. A test runs every family with the shipped `[vars]` and both family shares
empty, and proves it.

**Caching** (#1538, comment "2. The cache decision"). The box build keeps no page cache, so the only
copy that can be stale is an edge copy, and a family page gets one only where `next.config.ts`
already gives Vercel's copy a public edge rule (`publicCdnPath()`: collections, gallery without `q`,
artwork, articles, encyclopedia, authors, library, browse, explore, `/about*`, `/privacy`, `/terms`,
`/dmca`, `/support`, `/sponsors`, `/developers`, `/contribute`). Those take the shared copy, kept
`EDGE_TTL_MAX_S` (600 s; Vercel's copy is kept a day). Every other family page (the homepage,
`/give`, `/pledge`, search, works, the translated pages, the rest of the editorial pages) is
rendered by a box on every visit and kept nowhere (blob9 `not_public`). A test runs
`next.config.ts`'s own rules, with Next's matcher, over every family path and fails when the Worker
differs. Crawlers never use an edge copy, as on `/book`.

**Purges.** `purgeCloudflareUrls()` and `purgeUrls()` name the two box copies (the Cache API key and
the shared URL) of every public family page they purge, beside the page itself.

**The stop** (`scripts/audit/web-origin-fallbacks.mjs`) judges family pages as their own group
(blob11): a failure only they show pages "boxes failing family pages — empty FAMILY_PERCENT", with
each family's failed/sent in the summary, and `/book` keeps its boxes. Family pages are left out
of the readers' silent check.

**Cost of the routes.** The Worker now runs on every family request, about 500K a day (#1095),
about 15M a month: about $4.50 on Workers Paid, whatever the shares are.

### Deploy, in this order

Caddy first: with the Worker sending a family to a Caddy that 404s it, every page is a box failure
(`unproven_404`, then Vercel) and the stop pages.

1. **Caddy, both boxes**, as in "Localized twins" step 1 (backup to `Caddyfile.before-1538`,
   `caddy validate`, reload), checking `/collections`, `/` and `/give`: each `200` with
   `x-sl-origin: box`, and `/how-it-works` `404` without it. The change only adds the `@family`
   block, whose proxy block is `@reader`'s line for line (a test pins it).
2. **The Worker** (laptop): `cd workers/web-origin && npx wrangler deploy` with `FAMILY_PERCENT`
   empty. Nothing changes for any reader; the new routes appear in the dashboard.
3. **Staff check**: `npx wrangler deploy --var FAMILY_PERCENT:all=staff`, then with the staff cookie
   one page of each family: `X-SL-Origin: box`; a public one (`/collections/alchemy?fam-check=<n>`)
   `X-SL-Edge-Copy: shared`, `MISS` then `HIT`; `/give` no edge copy.
4. **10% of each family**: `npx wrangler deploy --var FAMILY_PERCENT:all=10`, then a PR writing
   `FAMILY_PERCENT = "all=10"` so a plain deploy keeps it. Watch the stop's `families:` part.

**Undo.** `npx wrangler deploy --var FAMILY_PERCENT: --var FAMILY_BOT_PERCENT:` (under a minute; every
family back to Vercel untouched). To take the routes out as well: remove the family lines from
`wrangler.toml` and deploy.

## The stored copy (#1602)

**Why.** After the move the boxes and the database sit at one provider in one place. If Hetzner is
down, every box fails and Vercel fails too, because it reads the same database. Derek chose option A
on #902 (2026-12-02): readers then get the copy of the page the edge already holds, even past its
normal life, instead of an error. It must be on before any page family reaches 100% (#1554 step 6).

**What a reader sees in an outage.** A page this Cloudflare data centre served from a box in the last
week: that page as it was then, with a 200. Nothing on the page says it is old (the HTML is the box's
own); the headers do: `X-SL-Origin: stored`, `X-SL-Stored-Age: <seconds>`, `Cache-Control: no-store`
(no browser or later cache keeps it as fresh). Its CSS and JS come from `/_box`, which the edge keeps
for a year per data centre (#928), so a page read recently is usually styled; if a file was dropped,
the text still reads, unstyled. Any other page, search, a signed-in reader, the API and images: the
error Vercel gave, as before.

**Where the copy lives, and for how long** (Cloudflare's docs, read 2026-12-02): the Workers Cache API.
"The contents of the cache do not replicate outside of the originating data center", and `cache.put`
"is not compatible with tiered caching" (https://developers.cloudflare.com/workers/runtime-apis/cache/),
so each data centre holds only the pages its own readers loaded. It honours the `Cache-Control` max-age
given to `put()`, documents no maximum, and returns nothing for an expired entry; retention "is
determined by the object's relative popularity and the size of the cache, and is not configurable"
(https://developers.cloudflare.com/cache/concepts/retention-vs-freshness/), so a rarely read page may
be gone before its week is up. `stale-if-error` and `stale-while-revalidate` "are not supported when
using the `cache.put` or `cache.match` methods" (same pages), which is why the Worker keeps a copy of
its own, under its own key, instead of asking the cache to serve stale. The zone cache's own
`stale-if-error` (the shared copy's path) fires only on an origin 5xx and is ignored when Always Online
is on (https://developers.cloudflare.com/cache/concepts/cache-control/); the docs do not say it covers a
Worker subrequest whose tunnel is down, so it is not relied on. Workers KV or R2 would hold one copy for
every data centre, but each write is billed and a purge would need its own delete: not chosen.

| Design point | Settled as | Why |
|---|---|---|
| Key | `https://sourcelibrary.org/_box/stored-copy<path>?<query>`, tracking parameters left out | Apart from the 10-minute copy (`/_box/page-cache`), so each keeps its own life, and an older Worker (a rollback) never reads a week-old entry as fresh. |
| What is kept | exactly what the 10-minute copy may keep, and only a 200: `cacheableRequest()` + `answerNotStoredWhy()` on the Cache API path; on the shared path (whose status TTL overrides the box's headers) the same request rules + no `Set-Cookie`; never a bot's answer, never a `privateBoxPath()` | One set of rules, not a looser second one. |
| Life | `STORED_COPY_MAX_S`, a week (604800): the `put()` max-age, and checked again on every read from the copy's own `X-SL-Stored-At` | A Hetzner outage is hours; a week covers a weekend nobody noticed. A popular page is rewritten every `EDGE_TTL_MAX_S` while readers load it, so its copy is minutes old when the outage starts. |
| Write cost | at most one `put()` per page per data centre per `EDGE_TTL_MAX_S`, after the answer (`waitUntil`); a younger copy is left as it is | 23K reader pages a day took the shared path in the week to 2026-12-02 (below): one `match()` each, a `put()` for most. |
| When served | every box failed or was skipped (breaker), including a page fault on the shared path, AND Vercel then answered 5xx, threw, or gave no headers within `STORED_COPY_VERCEL_TIMEOUT_MS` (8 s) | A Vercel answer below 500 (a 404, a redirect) is the right answer, not an outage. Without a usable copy, Vercel is asked exactly as before, with no time limit added. |
| Never served | a session cookie, an `Authorization` header, a bot, a private path, an RSC request, an API call, an image, a `/_box` file, a non-GET, a family page without a public edge rule, a copy older than `STORED_COPY_MAX_S`, a copy with no time or one from the future | The rules `decide()`, `requestNotStoredWhy()` and `privateBoxPath()` already hold. A reader on the Vercel path (outside PERCENT) is not sent to a box and gets Vercel's answer untouched. |
| Counters | blob1 `stored`, blob2 the first box error (or `forced` / `forced_none` for the staff test), blob4 `stored`, blob5 `hit`, blob6 every box error then `vercel:<status_5xx\|timeout\|network>`, double2 200 (503 for `forced_none`) | Its own outcome: the stop (`scripts/audit/web-origin-fallbacks.mjs`, #1601) does not count it yet. |
| Purge | `purgeCloudflareUrls()` and `purgeUrls()` name the stored key beside the other two box keys (`boxStoredUrlForPath()`, `boxStoredTwin()`) | A withdrawn or corrected page must not come back in an outage. `purge_everything` clears it with the rest. |

**How much an outage would find (measured 2026-12-02, Analytics Engine, the 7 days before).** Reader
(not bot) pages that answered 200 through the shared copy, the ones the stored copy would keep: 161,731
in 7 days (about 23K a day), over 250 data centres; the top 10 (MIA, SIN, IAD, EWR, GRU, …) took 59%,
the top 50, 92%. A reader finds a copy only if a reader in the same data centre loaded the same URL in
the week before and Cloudflare kept it: likely for the popular books in the big data centres, rarely
for the long tail. Bots (BOT_PERCENT=100, about 550K box pages a day) never keep or get one. How many
readers an outage would actually reach is not measurable before one; the `stored` counter shows it.

**The switch.** `STORED_COPY`: `0` (or unset; `wrangler.toml` ships it) is off: nothing kept, read or
served, every answer exactly as before (tested over 7,680 request, origin and setting combinations
against the Worker before #1602: 0 differences). `staff`: kept and served for staff requests only, and the
staff outage test works. `1`: every box page. `check-config.mjs` refuses any other value (a typo would
read as off).

**The staff outage test** (`workers/web-origin/stored-copy-check.mjs`): a request with the staff cookie
(compared in constant time, as everywhere) AND `X-SL-Outage-Test: 1` is answered as if both origins had
failed: no box, no Vercel. Without the staff cookie the header does nothing. Off, it does nothing.

**State: `STORED_COPY = 1` since 2026-12-03 08:52 UTC** (version `10e83690`; Derek's yes), with
`STORED_COPY_MAX_S = 86400`: a day, not the week this section describes as the default. A script that withholds a
page without a purge leaves its copy until the life runs out, and a day is the gap the CDN's HTML copy already
has; raise it only after the withhold and containment scripts are shown to purge (#1602). The steps below ran in
order: `0` at 08:34 UTC (two clean runs of the stop), `staff` at 08:47, the staff test PASS four of four from main
(colo FRA) and from the laptop (colo AMS, the two values piped from main into the process, since secret-lover
does not hold them), then `1`.

### Turn it on, in this order (a laptop session; PERCENT and every share stay as they are)

1. **Deploy with the setting off.** `cd workers/web-origin && npx wrangler deploy` (`STORED_COPY = "0"`).
   Pass: `check-config.mjs` prints its `ok` line; the stop's next runs read as before; the counters
   show no `stored` row (`SELECT blob1, count() FROM sl_web_origin WHERE timestamp > NOW() - INTERVAL '15' MINUTE GROUP BY blob1`).
2. **Staff only.** `npx wrangler deploy --var STORED_COPY:staff`. Readers see no change.
3. **Staff test**, from the laptop and again from main (two data centres), under secret-lover for both
   values: `WEB_ORIGIN_STAFF_TOKEN=… SL_EDGE_OPERATOR_PASS=… node workers/web-origin/stored-copy-check.mjs /book/works-and-days-hesiod`.
   Pass: four `PASS` lines and `stored-copy check: PASS`: (1) `200 X-SL-Origin=box`, (2) `200
   X-SL-Origin=stored X-SL-Stored-Age=<a few seconds>`, (3) the test header without the cookie is not
   `stored`, (4) `503 X-SL-Origin=stored-none`, all from one colo. The counters show `stored forced`
   and `stored forced_none` with blob7 `staff`. If step 2 fails with the colos differing, run again.
4. **Every reader.** `npx wrangler deploy --var STORED_COPY:1`, then a PR sets `STORED_COPY = "1"` in
   `wrangler.toml` so a plain deploy keeps it. Pass: no `stored` row while the boxes are up (a `stored`
   row means the boxes and Vercel failed together; read blob6); the stop's runs unchanged.

### Undo

`npx wrangler deploy --var STORED_COPY:0` (under a minute): nothing is served or kept from then on. The
copies already kept stay in the Cache API until their week is up or a purge clears them; nothing reads
them, and a Worker without this code (a rollback) does not know their key. `purge_everything` empties
them at once if wanted.

## The app box (#1987)

Everything a reader box must never do goes to a separate **app box** (`infrastructure/app-box/README.md`):
sign-in (`/api/auth/*`, `/login`, `/auth/*`, `/oauth/*`, `/welcome`), a signed-in reader (any Auth.js session
cookie, on a path this Worker runs on), `/admin`, `/platform`, `/account`, `/favorites`, `/reading-history`,
`/upload`, MCP (`/api/mcp`), any `/api` call with an `Authorization` header, and any write (a method other than
GET, HEAD or OPTIONS, on any routed path). `isAppRequest()` in `src/index.ts`.

| Setting | Meaning |
|---|---|
| `APP_PERCENT` | `0` (shipped, and the undo): nothing new runs; every app request is answered exactly as before. `staff`: staff-cookie requests only. `1`-`100`: that share by address bucket. No bot rule (a keyed client is a script). |
| `APP_BINDINGS` | `APP_APP1=https://<the box's SL_APP_SITE host>`, with a `[[vpc_services]]` entry `APP_APP1`. Empty until the box exists. A reader box's binding is refused here (`check-config.mjs`). |
| `APP_SECRET` | Worker secret = the box's `SL_APP_SECRET`. Never `BOX_SECRET`. |
| `APP_TIMEOUT_MS` | Time to the app's response headers (default 10000). The body streams (MCP, downloads). |
| `APP_MAX_BODY_BYTES` | Bodies up to this (default 4.5 MB, Vercel's own cap) go to the box, buffered so they can be replayed; a bigger one, or one with no `Content-Length`, stays on Vercel. |

`/_app/*` (the app build's own files and `/_app/healthz`, the uptime probe `app_box`) goes to the app box whenever
`APP_BINDINGS` names one, at any `APP_PERCENT`: it exists nowhere else. Until then it is passed on untouched.

**Fallback.** A read (GET, HEAD, OPTIONS) is asked of Vercel on any failure (thrown, timed out, an answer without
`X-SL-Origin: app`, a 5xx). A write is replayed on Vercel only when the box was certainly not reached: the breaker is
open, the tunnel is down (`proxy_destination_unavailable`), nothing listens behind it (`proxy_connection_refused`), or
Caddy refused it before Next (an answer under 500 without `X-SL-Origin: app`). Any other failure of a write (a
timeout, a broken connection, Caddy's 502) may have written, so the caller gets a 502 `X-SL-Origin: app-failed` and
nothing is sent twice. The app's own answers, 4xx and a write's 5xx included, are passed on. Counted as kind `app`;
the stop pages "set APP_PERCENT to 0" when only the app box fails.

**Routes.** `/api/*` and the app pages are routed to this Worker (`wrangler.toml`), so every API call now runs it,
not only the slices: at the request price of Workers Paid, beyond the plan's included requests. A signed-in reader
on a path with no route stays on Vercel.

**Returning to Vercel** (#1986 piece 7): `npx wrangler deploy --var APP_PERCENT:0`. From then on every app request
is answered by Vercel untouched, as before the app box existed. Sessions survive both ways (same cookie, same secret).

## The automatic stop

The rule (#904 item 4): more than 2% (and at least 3) of the requests sent to a box in
5 minutes that the edge cache did not answer were failed by a box, for pages or for
`/_box` assets (a static file the edge answered is a hit too, #928); or one box failed more than 2% of the requests that tried it, even when
the other box covered for it. "Failed" is: served by Vercel after every box failed, a
Worker exception, a box page 404 that Vercel then answered, or a box answer of 400 or
more (an asset 404 is an unstyled page). Cache hits never touch a box, so they are left
out of the share instead of diluting it. An asset one box did not have (`not_found`) that
the other box then served is not counted against either: the boxes deploy a release minutes
apart, and until the second has it, a page from the first asks it for new chunks (#904
review 908-1). Pages keep serving through a box's own release (a rolling restart, and old
chunks are kept 7 days, `infrastructure/web-box/deploy.sh`).

Left out of the count: a `/_box` request that no page of this site asked for and that a box
answered 4xx (#953). `/_box` is open to anyone, and a box answers a made-up path with a 404
like any server; three of those in five minutes used to read as "boxes failing". The Worker
records who asked (blob8: `page` when the request's `Referer` is a URL on this site, as a
browser sends for a page's own CSS, JS and fonts; else `none`), and the detector drops a 4xx
marked `none` from both sides of the share and says how many (`3 left out`). A file a page
did ask for, any 5xx, and a request every box failed still count. The header can be forged,
so this sorts noise from signal and is not a control. What it does not sort: a tab left open
more than 7 days that asks for a chunk of a build no longer kept sends a real `Referer`, and
counts.

**What happens by itself:**

1. Each Worker isolate skips a failing box after 3 failures in a row (above), so readers
   stop waiting on a dead box at once, with no person and no credential.
2. `scripts/audit/web-origin-fallbacks.mjs` reads the Worker's counters (Analytics Engine
   SQL API, with the existing `CF_ANALYTICS_TOKEN`, Account Analytics: Read) and pages ntfy
   through the shared alarm path (`scripts/lib/ntfy-send.mjs`) on each transition. With
   `WEB_ORIGIN_WATCH_TOPIC` unset it pages `NTFY_URL` from the box's env file, the locked
   alarm topic the phone app subscribes to (`scripts/maintenance/install-ntfy-env.sh`, #904 N9).
3. Each run sends one **canary**: a staff request (`sl_box_staff` cookie, the Worker's
   `STAFF_TOKEN`, given to the cron as `WEB_ORIGIN_STAFF_TOKEN`) with a unique query so the
   edge cache cannot answer it. Anything but `200` with `X-SL-Origin: box` pages "canary
   failed" (a `fail` only when the readers' counts fail too): a WAF or bot rule on the cron
   box's address answers 403 with every reader served (#904 review 908-3). If the
   last canary passed and the dataset holds no point in 15 minutes, the counters are broken
   and the run says so (exit 2). Without the token the canary is skipped, and every line
   says so: the Analytics Engine SQL API answers an empty table, not an error, for a
   dataset that does not exist, so without it a dead pipeline reads like no traffic.
   **The operator pass** (#933): from the main box, Cloudflare's bot rules answer a request
   shaped like the canary `403` with `cf-mitigated: challenge` before the Worker runs
   (measured 2026-11-24). With `SL_EDGE_OPERATOR_PASS` in the cron's env (64 hex characters,
   the value `scripts/qa/by-eye.mjs` sends) the canary carries it as `X-SL-Operator-Pass`,
   only to `sourcelibrary.org`, and every canary line ends `operator pass sent` or
   `operator pass not sent: <why>`. The value is never printed. A `403` with `cf-mitigated`
   is its own level, **challenged** ("canary challenged at the edge"): the canary never
   reached the Worker, so it says nothing about the boxes. It pages once at default
   priority (and once when it clears), exits 2 like an unreadable counter, and becomes a
   `fail` only when the readers' own counts fail.
4. **Silent:** PERCENT above 0 and no READER reaching a box (staff, so the canary, left
   out: #904 review 908-2) while about 10 were expected, it pages high ("went silent"):
   the Worker routes nobody by bucket. The expectation comes from the Worker's sampled
   Vercel-path points (readers kept on Vercel by bucket, times PERCENT / (100 − PERCENT)),
   summed over consecutive quiet runs, so at PERCENT=1 (about 3.5 expected readers in five
   minutes at November's traffic) silence is called after about three runs, not on one
   quiet window. It is also never called on fewer than three quiet runs in a row (15
   minutes, `SILENT_MIN_RUNS`), whatever the estimate says: one sampled Vercel-path point
   stands for 100 readers, so at PERCENT=5 two points in a window already read "10
   expected". On 2026-11-25 at 15:27 UTC that paged "went silent" on a single window with
   no box reader (5 points, "26 expected"), while over seven hours 5.04% of anonymous book
   requests reached a box; of the 88 five-minute windows from 10:55 to 18:15 UTC one had no
   box reader and no three in a row did. The cost: a Worker that really stops routing is called after 15 minutes, not 5;
   those readers are on Vercel meanwhile. A line in between says `quiet run 1 of 3`.
   A move from fail to idle pages "idle", never "back under the line".
5. **Tunnel, Caddy or Next** (#919): each box's line names what broke: `tunnel down`
   (`proxy_destination_unavailable`: `cloudflared` on the box is not connected), `Caddy down
   behind a live tunnel` (`proxy_connection_refused`: nothing listens at the service's port),
   `Next down behind Caddy` (`status_502`/`status_503`: Caddy's own answer after its 2 s
   upstream retry, no `X-SL-Origin`; seen only on the second box tried: the first is given up
   at 1.5 s, before it, as `timeout`), `TLS` (`proxy_tls_*`) or `Workers VPC error` (any
   other code), e.g. `per box: web2 40/540 (tunnel down: cloudflared on the box is not
   connected ×40)`. The page carries that line. All three shapes were produced on sl-web-2/3
   on 2026-11-24 (laptop session, #919).
6. **PERCENT** is read from the Worker's own points (`double4`), so the watch follows the
   deployed value and cannot drift from a copy kept by hand. `WEB_ORIGIN_PERCENT` on the
   cron line, then the last value seen (state file), stand in only for a window with no
   point at all, which the canary and the pulse check judge.

Exit 0 ok or idle, 1 fail, silent or canary failed, 2 cannot read (counters unreadable, or the canary challenged at the edge).

**What it leaves to a person:** setting `PERCENT` to 0 (the page says how: dashboard →
Workers → `sourcelibrary-web-origin` → Settings → Variables, or
`npx wrangler deploy --var PERCENT:0` from the laptop). Takes effect in under a minute.

**Making it set PERCENT=0 itself** needs a Cloudflare API token that no box holds today:
an account-scoped token with **Account → Workers Scripts → Edit** on the account that owns
the zone (Cloudflare cannot narrow it to one script, so it can change every Worker on the
account), kept on the main Hetzner box as e.g. `CF_WORKERS_EDIT_TOKEN`. With it, the
detector would write `PERCENT=0` through the Workers script-settings API on a fail. Not
built: creating that token is Derek's decision (#884).

**Installed** on the main Hetzner box on 2026-11-25 at 07:37 UTC (Derek's yes, #834), as this line
(also in `scripts/workers/crontab.production`):

```
2-59/5 * * * * cd /root/sourcelibrary && flock -n /tmp/sl-web-origin-fallbacks.lock bash -c "set -a; source .env.production.local; set +a; WEB_ORIGIN_PERCENT=0 node scripts/audit/web-origin-fallbacks.mjs" >> /var/log/sourcelibrary/web-origin-fallbacks.log 2>&1
```

`WEB_ORIGIN_PERCENT` is a seed only (the watch reads PERCENT from the Worker's points);
leave it at 0. Put the Worker's `STAFF_TOKEN` in that env file as `WEB_ORIGIN_STAFF_TOKEN`
to turn the canary on, and beside it the edge's operator pass as `SL_EDGE_OPERATOR_PASS`, or
every run from the main box is challenged at the edge (#933). Both are in that file on the
main box. After a change to either, check with one run by hand: the line should end
`canary 200 (after a 301 to the book's slug), X-SL-Origin: box, operator pass sent`
(seen from the main box on 2026-11-24, and 60 times out of 60 in a 30-minute watch of
`canary()` alone on 2026-11-25, 1.1 to 4.3 s). The default canary names its book
by id, which never changes; a box answers an id with a 301 to the slug, and the canary
follows that once, on the same host and under `/book` only, with its unique query put back.
The live crontab is changed by hand on the box; a change to this line goes there and, by
PR, into `scripts/workers/crontab.production`.

## The automatic raise (#1554)

Since 8 December 2026 the main box holds a deploy token (`/root/.cf-web-origin-token`: account Workers Scripts
Edit and Connectivity Directory Bind, zone Workers Routes Edit; usable only from main's addresses; it can change
every Worker on the account), and `scripts/maintenance/web-origin-raise.mjs` raises the shares itself,
hourly at :35, one step of [`raise-ladder.json`](raise-ladder.json) per clean day.

**A clean day:** the live Worker deployed 24 h ago or more; the stop ran through the day (276 runs or more, no
gap over 15 min) and every run was `ok` on its announced level, on its own reading, and on the stop's rule
applied to every failed/sent pair the line prints (per box and per family too: a single bad run prints the
announced `ok`); the standby `ok` on every run; no minute at 30% of a web box's cores (a step doubles a slice), outside the 25 minutes
after a release (a box build pegs the CPU); and nothing on main the live Worker lacks (any `[vars]` value, a
commit to `src/`, a non-comment non-var line of `wrangler.toml`).

**Two halves**, so nothing is deployed that is not on main: the job opens a PR changing the step's lines of
`wrangler.toml` (titled `web-origin raise: …`, tier:auto, merges itself); a later run, the day still clean and
not in a release window, deploys a fresh origin/main tree, reads every var back, comments on #1554 and sends a
default-priority ntfy. A failed deploy or read-back pages high once and pauses the job on main until `--resume`. Its log: `/var/log/sourcelibrary/web-origin-raise.log`.

**It leaves to a person:** a live deployment that is not a plain wrangler deploy (a rollback or dashboard deploy
can put older code live with a newer date, and its "nothing undeployed" test reads dates); main a step ahead by
any commit but its own raise; any other difference between main and live. **After a rollback, or a deploy
from an old tree, set `"paused": true` too**: the job sees only how the last deployment was made, not what it held.

**To stop it:** `"paused": true` in the ladder by PR, or `blocked` on its open PR (closing its PR also makes it
wait a week). **Undo a raise:** on main,
`node scripts/maintenance/web-origin-raise.mjs --lower` (deploys origin/main with the last raised step back at
its first values, reads back, and pauses the job on that box), then revert the line on main by PR, then
`--resume`. What it never does: lower a share on a stop failure (the stop pages a person), or touch `home`,
`search` and `library` for crawlers (each needs its own parity run).

## The standby canary (#1601)

Vercel is the answer when a box fails (#1554, "What standby has to mean", item 3). Once readers
are all on the boxes, no real request proves Vercel still answers, so the same detector, every
run, sends one request to Vercel on purpose, through the front door a reader uses (Cloudflare,
this Worker, Vercel), and prints a second line:

```
2026-12-02T18:36:32Z standby: ok: Vercel 200 (after a 301 to the book's slug), operator pass sent, deployment dpl_… on b1ffea89 = release
```

**How it asks for Vercel, with no Worker change.** The request is the box canary's `/book`
page with a session-shaped cookie, `__Secure-authjs.session-token=sl-standby-canary`.
`decide()` keeps every session cookie on Vercel (`session`), as it keeps every signed-in
reader, before it looks at the staff cookie or PERCENT. The value is not a token: Auth.js
finds no session in it, and the page is the anonymous one. Nobody gains anything by sending
it. The operator pass goes as with the box canary.

**What it reads.** Vercel answered: `200`, no `X-SL-Origin` (this Worker adds none on its
Vercel path and always adds one to a box answer), and Vercel's own `x-vercel-id`. Which
commit: the page's asset URLs carry `dpl=<deployment id>` (Vercel's skew protection); the
detector reads that deployment's commit from the Vercel API (`VERCEL_API_TOKEN` from the env
file, as the `vercel-prod-watch` line uses it) and compares it with
`git ls-remote origin refs/heads/release`, the commit `web-box-release.mjs` holds the boxes to.

**What the line says, and what pages** (titles all start `web-origin standby:`, never a box page's):

| level | when | page |
|---|---|---|
| `ok` | Vercel answered on release's commit, or on the one before while release is younger than 20 minutes (`a release building`) | none; `Vercel answers on release again` / `measured again` when it clears |
| `fail`, answer | not a 200, a box answered, or no `x-vercel-id`, **three runs in a row** (15 min) | high: `Vercel is not answering — a box failure would reach readers as errors` |
| `fail`, release | Vercel on another commit than release, 20 minutes after the detector first saw release there. At once: the 20 minutes are the confirmation. Measured 2026-12-02 over the 95 release builds since 7 November: push to READY 3.5 to 12.7 min, median 5.4. Once firing, a release that moves again does not restart the clock. | default: `Vercel is on another release than the boxes` |
| `unknown` | challenged at the edge, no `dpl=` in the page, the Vercel API or the release branch unreadable, **three runs in a row** | default: `cannot measure the standby`. Never `fail`. |

Until a level is announced the line shows both: `ok (this run: fail)`. Its own state file:
`/var/lib/sourcelibrary/web-origin-standby.json` (`WEB_ORIGIN_STANDBY_STATE`). A standby `fail`
makes the exit 1, an `unknown` makes it 2 when the boxes' half is not 1.

**What to do when it pages.** Readers are not affected while the boxes answer; the risk is the
next box failure. In order:

1. Read the `standby:` lines in `/var/log/sourcelibrary/web-origin-fallbacks.log` for when it began.
2. **Not answering:** open the canary's book page in a private window with any session cookie,
   or `curl -s -o /dev/null -D -` it with the cookie above (a GET: a HEAD stays on Vercel for another reason) (and the operator pass, from the main box), and look
   at the status and `x-vercel-id`. A 5xx: Vercel's production deployment is broken (its
   dashboard, `npx vercel inspect sourcelibrary.org`); roll back there (`deploy-and-caching.md`).
   `X-SL-Origin: box`: the Worker no longer keeps sessions on Vercel, a code change to
   `decide()`; that is a sign-in bug too, so treat it as one.
3. **Another release:** `npx vercel ls sourcelibrary-v2 --meta githubCommitSha=<release sha>`.
   `● Error`: the build failed (`vercel-prod-watch.mjs` pages that too), fix and release again.
   No deployment: the release never reached Vercel; `gh workflow run release.yml -f reason="..."`.
   An older deployment promoted by hand: promote the release's.
4. **Unknown:** the line says which part could not be read. Challenged: the operator pass
   (as for the box canary). No `dpl=`: skew protection was turned off in Vercel's project
   settings, and the commit can no longer be read from a page. The API: `VERCEL_API_TOKEN` in
   the env file.

**Test the page on purpose** (on the main box; the boxes' half writes nothing and pages nothing):

```
cd /root/sourcelibrary && set -a && . ./.env.production.local && set +a && \
  WEB_ORIGIN_STANDBY_STATE=/tmp/standby-test.json node scripts/audit/web-origin-fallbacks.mjs --test-standby
rm /tmp/standby-test.json
```

It pages once, high, with a title starting `TEST`, and refuses the real state file.

## Before deploy (even at PERCENT=0)

- **Workers plan.** Every `/book` request runs this Worker, also the ones it passes to
  Vercel, so `PERCENT=0` does NOT fit the free limit: on the Workers Free plan the account
  stops at 100,000 Worker requests a day, then answers error 1027 on the route for every
  reader (fail closed) or skips the Worker (fail open). As of 2026-10-04 the account was on
  the Free plan (`scripts/eval/experiments/2026-10-04-clef-vs-jev-instruction-page-screen.md`).
  Workers Paid before `wrangler deploy` (#904 item 5).
- **Analytics Engine.** Workers Paid includes 10M data points a month, then $0.25 per
  million (not billed yet, per Cloudflare's pricing page). Vercel-path points are sampled
  1 in 100, so the dataset holds about box traffic plus 1% of `/book`.

## Stage 0: done 2026-11-24, staff only, through the deployed Worker (#834)

Report with the numbers: https://github.com/Embassy-of-the-Free-Mind/sourcelibrary-v3/issues/834#issuecomment-7145870250.
Seen in the real Worker, test book `atalanta-fleeing-maier`:

- A reader is unchanged: nine URLs with no cookie, before and after the deploy, same status
  and size, no `X-SL-Origin` on any `/book` answer.
- A landing page, an open reader page and a gated one from a box each pass `softError()`;
  the gated page carries the same sign-in notices as Vercel's.
- `X-SL-Edge-Cache` goes `MISS` → `HIT`; a purge of the page's `/_box/page-cache` URL makes
  it `MISS` again and leaves other pages `HIT`. `purge_everything` was not run.
- All of a page's `/_box` assets answer 200; both boxes' pages ask for the same file names.
- First box's tunnel stopped: the other box serves, blob4 names it (`web3`), blob6 reads
  `web2:proxy_destination_unavailable` (the token is `proxy_<code>`, not `network`).
- First box accepts and never answers (app processes frozen): given up at
  `FIRST_BOX_TIMEOUT_MS` (the box logged 499 at 1.45 s), blob6 `web2:timeout`, the other box serves.
- The binding does not follow redirects: `/book/<objectid>` answers a 301 to the slug.
- `X-SL-Client-IP` arrives at each box's Caddy as the staff address. This is read in
  Caddy's access log, not in `api_usage`: the routes a box serves write no `api_usage` row
  (only `/read` does, and it stays on Vercel).
- `npx wrangler deploy` printed check-config's `ok` line first.

To repeat a check: curl from a laptop is challenged by the edge bot rules, so send the
operator pass (`X-SL-Operator-Pass`, as `scripts/qa/by-eye.mjs` does) beside the cookie
`sl_box_staff=<STAFF_TOKEN>`, with a unique query so the cache cannot answer; pass both to
curl in a config on a pipe (`-K`), never in the command line. A box answer carries
`X-SL-Origin: box`; run `softError()` from `src/index.ts` over the saved body and it must
print `null`. The Worker drops the operator pass before a box (`boxRequest()`), and the box's
log filter drops it again: it is for the edge's rules only.

## Before the first reader

- Done: box CSS and JS kept at the edge (#928), live since the Worker deploy of 2026-11-24
  23:59 UTC. Checked on 28 files of one box page: `MISS` then `HIT`, the same bytes and
  `Content-Type`, `Cache-Control: public, max-age=31536000, immutable`, no `Set-Cookie`;
  0.21 s on the first fetch, 0.11 s after (0.45 to 0.57 s before). To recheck after a Worker
  deploy, staff only: fetch one `/_box/_next/static/...` file twice from the laptop
  (`curl -sI` with the operator pass) and compare a hash of the two bodies; the counters show
  the second as blob4 `cache`, blob5 `hit`, kind `asset`.
- Done: the uncached landing render on a box measured (#929). Median 1.0 s on the box itself
  (138 loads); from a laptop 1.8 s (23 loads) against 1.65 s for a page Vercel renders (17
  loads). The time is the related-books rail and the shelf, two catalogue queries in the
  first render; moving them out of it helps Vercel as much and is not built. Not a reason to
  hold the first percentage.
- Done: the stop's detector runs on the main box ("The automatic stop", above), since
  2026-11-25.
- Done: a made-up `/_box` path no longer counts as a box failure (#953, PR #975), live since
  the Worker deploy of 2026-11-25 10:30 UTC (Derek's yes; still `PERCENT=0`). Checked with
  two made-up files at 10:32 UTC, one sent with no `Referer` and one with a book page's: the
  scheduled run at 10:37 UTC read `assets: 1 of 1 failed (100.0%), 1 left out`, level `ok`,
  nothing paged. To recheck after a Worker deploy, send the same two requests once (one
  counted failure is under the stop's floor of 3) and read the next line of the log.
- Done: Derek's go for the first `PERCENT`, at 5 (2026-11-25, in the conversation). Deployed
  10:52 UTC with `npx wrangler deploy --var PERCENT:5`; `wrangler.toml` says 5 since, so a
  plain deploy keeps it. The counters for the first 15 minutes (to 11:08 UTC): 13 reader pages
  and 7 redirects answered by a box (both boxes took part), 75 asset fetches, every answer 2xx
  or 3xx, none passed back to Vercel. One page ran past the first box's 1.5 s on `web2` and
  `web3` served it, 3.1 s in all. The detector read `ok` on each of its three runs.

## Operating

- Kill switch: set `PERCENT` to `0` (`npx wrangler deploy --var PERCENT:0`, or the
  dashboard). Takes effect in under a minute. `BOT_PERCENT=0` takes only the crawlers off.
  `BOX_EDGE_CACHE=0` turns off only the cache.
- Stage 0: staff set the cookie `sl_box_staff=<STAFF_TOKEN>` on sourcelibrary.org and sign
  out (a session cookie always wins and keeps you on Vercel). A box answer carries
  `X-SL-Origin: box` (or `vercel-fallback` when every box failed); a plain Vercel answer
  carries no `X-SL-Origin` at all.
- Counters: Analytics Engine dataset `sl_web_origin`: blob1 outcome (`box`, `vercel`,
  `fallback`, `error`, `stored`: a stored copy served when the boxes and Vercel failed, #1602), blob2 reason
  (`failover` when the second box answered), blob3 page|asset, blob4 the box (`web2`,
  `web3`, or `cache`), blob5 edge cache, blob6 box errors, blob7 who was routed to a box
  (`staff`, `bucket`, `bot`; blob2 says `failover` once a box failed; `bot` also on a `/_box`
  file a crawler asked for, #1314), blob8 who asked for a `/_box`
  file (`page`, `none`; empty on pages, #953); double1 ms, double2 status,
  double3 weight (count with `SUM(_sample_interval * double3)`), double4 the Worker's
  PERCENT, double5 its BOT_PERCENT. For example
  `SELECT blob1 AS outcome, blob4 AS box, blob5 AS cache, SUM(_sample_interval) AS n FROM sl_web_origin WHERE timestamp > NOW() - INTERVAL '5' MINUTE GROUP BY outcome, box, cache`.
- Tests: `tests/unit/web-origin-worker.test.ts` (run with the repo's vitest).
