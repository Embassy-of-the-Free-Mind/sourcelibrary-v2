# archived-fallback Worker (v2#5989, #1637, #1613, #1464 PR 4, #1664)

Sits in front of the master prefixes of `images.sourcelibrary.org` (`archived/`, `archive/`,
`books/`, `uploads/`; `deepzoom/` later, see `wrangler.toml`). It is two things:

- **A fallback.** It passes every request to R2's own custom domain unchanged (`fetch(request)`).
  Only when R2 answers `404` for a GET or HEAD of a master does it ask the **master relay**
  (`scripts/workers/master-relay.mjs`), which reads the same key off the Hetzner Storage Boxes. A master
  that has left R2 keeps its URL. (Until #1613 step 3 this leg asked IDrive e2. e2 was cancelled on
  2026-12-04, #1832, and is not a store or a read path.)
- **The fence** for those prefixes, off by default (below).

**Not deployed.** Rules: the header of `src/index.ts`. The copy that fills the boxes:
`scripts/maintenance/copy-r2-to-storage-box.mjs` (#1614, #1818).

Who meets this code: every reader who zooms or downloads a page, and every OCR lane. With the
fence off, a master that is in R2 must come back exactly as R2's domain answers it today: same
status, same body, same headers. The record of today's answers is
`tests/fixtures/archived-fallback/r2-domain-2026-12-03.txt`, and the Worker's test table holds it
to every row.

- **Why pass-through and not the R2 binding (#1664).** R2's domain already answers ranges, 416,
  multi-range, conditionals, the bucket's CORS policy and `OPTIONS`, and it sits behind Cloudflare's
  edge cache (masters are `cf-cache-status: HIT` today). A Worker runs before the cache, and its own
  `fetch()` reads through the cache, so HITs stay HITs. A response built from the binding never
  reaches that cache, and every rule copied by hand from R2 is one more thing that can drift. The
  Worker holds no R2 binding.
- Every answer to a GET or HEAD of a master carries `X-SL-Store`:
  - `r2`: R2's domain answered, and the Worker passed the answer on unchanged.
  - `box`: R2 had no copy and a Storage Box did (the relay's `x-sl-box` names which).
  - `box-cache`: an earlier Storage Box copy, answered from Cloudflare's cache.
  - `none`: R2's own 404, passed on unchanged; no box has a copy either.
  - `box-error`: a 502; the relay was unreachable, sent no headers within `COLD_TIMEOUT_MS`, refused
    the key, or could not ask a box. That is not the same as "no image": `scripts/lib/master-read.mjs`
    treats it like a 404 and reads the boxes itself.
  - `r2-error`: a 502; R2's domain could not be reached at all.
- A `none` answer may carry `X-SL-Cold`: `unconfigured` (COLD_FALLBACK is "1" but `COLD_URL` is empty or
  not https, or the `COLD_KEY` secret is missing, so the Worker is R2-only), or `miss-cached` (the relay
  said "no such key" within the last `COLD_MISS_TTL` seconds, 300 by default, and was not asked again).
- It also carries `X-SL-Fence`: `off`, `off-no-key`, `open-prefix`, `key`, `ip` or `denied`.
- Kill switches:
  - `npx wrangler deploy --var COLD_FALLBACK:0` makes it R2 only: R2's domain then answers every
    request exactly as it would with no Worker.
  - Deleting the route removes the Worker.
- Tests: `npx vitest run tests/unit/archived-fallback-worker.test.ts tests/unit/master-relay.test.ts`.

## The fence (`FENCE`, default `"0"`)

Masters should leave our hands to no one. Readers get them resized and marked through
`/api/image`: 1600 px for anyone, 4000 px marked for signed-in and BPH readers (#1466). With
`FENCE = "1"` a master answers only:

- a request carrying `x-sl-master-key: <FENCE_KEY>`. Vercel functions and `/api/image` send it
  from the env var `MASTER_FENCE_KEY`, and only to `images.sourcelibrary.org`
  (`src/lib/master-fence.ts`). The Worker does not pass the key on to R2;
- a request from an address in `FENCE_ALLOW_IPS`: our boxes (OCR lanes, sweeps).

Everyone else gets `403` and a pointer to the reader. `FENCE = "1"` without the `FENCE_KEY` secret
stays open and answers `x-sl-fence: off-no-key`.

- **`FENCE_PREFIXES`** names the prefixes the fence covers. Case and a missing `/` are forgiven
  (` Archived` means `archived/`). An entry that names no master prefix (a typo) makes the fence
  cover **every** prefix, and each master answer then says so in
  `x-sl-fence-config: unknown-prefix <entry>; covering all` (#1664 finding 13).
- **`FENCE_ALLOW_IPS`** takes IPv4 and IPv6 addresses and CIDR blocks. IPv6 is compared by value,
  so `2a01:4f8:0:0::2` and `2A01:4F8::2` are the same address. A bare IPv6 address stands for its
  /64, because a server's IPv6 is a /64 of its own and it may send from another address in it. A bare
  IPv4 address stands only for itself. Keep the zone's Pseudo IPv4 setting off (or "add header"): on
  "overwrite headers" it would put a `240.x` address in `cf-connecting-ip` (#1664 finding 9).
- **Encoded paths.** R2's domain decodes the path before it looks up the key: `archived%2F<id>%2F4.jpg`
  and `%61rchived/<id>/4.jpg` both serve `archived/<id>/4.jpg` (measured 2026-12-03). The real routes
  therefore end in `*` with no slash (`archive*`, `books*`, `uploads*`), so `archived%2F…` still
  reaches the Worker, which decodes the path before it checks the key (#1664 finding 4). A route
  cannot catch `%61rchived`, nor a letter encoded further in (`a%72chived`, `archiv%65d`, `book%73`,
  `upload%73`): none of them matches `archive*`, `books*` or `uploads*` as written, and R2 decodes
  them all. Only the zone's URL normalization can: Rules > Settings > "Normalize incoming URLs",
  which is on by default and decodes unreserved characters such as `%61` to `a` before Workers see
  the URL. Either normalization type does: the default type is RFC-3986, which percent-decodes
  unreserved characters (`%61`-`%7A` among them), and the "Cloudflare" type runs the same RFC 3986
  step after folding backslashes and merging slashes (checked against
  https://developers.cloudflare.com/rules/normalization/settings/ and
  https://developers.cloudflare.com/rules/normalization/how-it-works/ on 2026-12-08, #1693 L10; the
  docs say "Workers", not "Workers routes", so control 8 is the proof). The Worker also refuses,
  with the fence on, any path under a master prefix it cannot read as a key, including a `%` sequence
  that does not decode (#1693 L1). If that setting cannot be
  on, add a WAF custom rule that blocks a request when the host is `images.sourcelibrary.org` and
  the raw first path segment contains `%`, before turning the fence on (#1664 second read, M4).

**Order (joined design on #1613, 2026-12-03):**
1. Deploy with `FENCE = "0"` (fallback only), through the stages below, and watch it a week.
2. Turn the fence on only after all three of:
   - (a) every public page and JSON stops handing out master URLs, and zoom goes through `/api/image`
     (#1464 PR 2);
   - (b) every visible page has a display copy (#1464 PR 3; `books/` imports have none today);
   - (c) `MASTER_FENCE_KEY` is set in Vercel production, and the Worker's `FENCE_KEY` holds the same value.
3. Then run fence controls 5-8.

## Before deploying

1. The relay runs and answers its controls (see "The relay" below): `/healthz` is `200`; a request
   without the key is `403`; the control `archived/_e2-control/ctl-1637.jpg` is `200` with md5
   `9a30150c910e4d149296e157535fc236`; an absent `archived/_e2-control/absent-<n>.jpg` is `404`.
2. `COLD_URL` in `wrangler.toml` is the relay's https URL, and the Worker's `COLD_KEY` secret equals the
   relay's `MASTER_RELAY_KEY`. A wrong key answers `502 box-error` with "cold store answered 403".
3. Nothing has been deleted from R2. With every object still in R2 the Worker answers
   `X-SL-Store: r2` for all real traffic, so deploying it changes nothing readers see.
4. Save today's answers: `bash workers/archived-fallback/probe.sh > before.txt`, and diff it
   against the committed record (see Probes). Any difference means R2's domain itself has changed
   since 2026-12-03. Understand that difference before deploying, so it is not later blamed on the Worker.

## Deploy, in three stages (Derek's laptop; the session deploys, never a job)

`wrangler.toml` lists only the routes of the current stage. A deploy puts the Worker on those
routes and no others, and each stage widens the list **by PR**, after the checks of the stage
before it pass.

Once, before stage 1:
1. Put the relay's URL in `wrangler.toml` (`COLD_URL`), and set `COLD_FALLBACK = "1"` in the same PR
   (it is `"0"` until then, #1664 finding 3).
2. `cd workers/archived-fallback`
3. `npx wrangler secret put COLD_KEY` and paste the relay key.
4. `npx wrangler secret put FENCE_KEY` and `npx wrangler secret put FENCE_ALLOW_IPS`. These are
   needed only before the fence is turned on, and harmless before.

**Stage 1, the canary: `archived/_e2-control/*` only.** Nothing a reader loads lives there.
`npx wrangler deploy` prints the routes: there must be exactly one,
`images.sourcelibrary.org/archived/_e2-control/*`. A failure that mentions the route means another
Worker or the zone login owns it. Then:
- **The Worker is on the canary and nowhere else.** The real master
  `https://images.sourcelibrary.org/archived/69dc272039623978967d8df4/4.jpg` carries **no**
  `x-sl-store` header.
- **No loop, and R2's 404 comes through.** `https://images.sourcelibrary.org/archived/_e2-control/absent-$(date +%s).jpg`
  answers `404` with `x-sl-store: none`, `content-type: text/html` and `cache-control: max-age=604800`,
  which is R2's own 404. Two other answers mean stop and remove the route:
  - a Cloudflare error page (1101, 1019, 522) or a hang: the Worker's `fetch()` loops back into itself;
  - a `404` with no `x-sl-store`: the Worker is not on the route.

  In either case pass-through does not work on this zone, and the binding design would have to be rebuilt (#1664).
- **The fallback works.** Run controls 1 and 2 below on the standing canary
  `archived/_e2-control/ctl-1637.jpg` (on `sl-masters-1` under `r2/_control/`, not in R2; the
  `_e2-control` name is historical).

**Stage 2: add the probe book, `archived/69dc272039623978967d8df4/*`.** Then
`bash workers/archived-fallback/probe.sh > after.txt` and diff it against the record (Probes).
Every probe on that book now goes through the Worker. The diff must be empty, apart from the
`pages` row's `cache-control`, which follows its cache state (that key is not routed).
Run control 3.

Stage 2 result (2026-12-09, version 45975713): every GET, HEAD and range row equal to the record, each
`x-sl-store: r2`, repeats `cf-cache-status: HIT`. Two known differences, both harmless:
- The `e2-only control` row answers `200` from the relay, because stage 1 serves it.
- The `OPTIONS` (both), `POST` and `DELETE` rows carry `vary: Origin, accept-encoding` where R2 alone
  sends `vary: Origin`. The Worker's subrequest always carries `Accept-Encoding`, and R2 then adds it to
  `vary`. R2 already sends that `vary` on every GET, and none of these four methods is cached or used by
  a reader.

Expect these two in later diffs. Any other difference is new. A `HEAD` for an absent key answers
`text/plain` both with and without the Worker: that is R2's own behaviour.

**Stage 3: the real routes.** Uncomment them in `wrangler.toml`, remove the two stage routes, PR,
deploy. Run `probe.sh` and the diff again, then control 4. Watch a week before the fence.

## Probes (`probe.sh`)

`bash workers/archived-fallback/probe.sh` reads one master in R2 (148,455 bytes, md5
`65d3479f909e7149d6cbcb25bf05a292`) 33 ways. It prints each answer in the record's format. Diff a run
against the record like this:

    diff <(bash workers/archived-fallback/probe.sh --normalise < tests/fixtures/archived-fallback/r2-domain-2026-12-03.txt) \
         <(bash workers/archived-fallback/probe.sh --normalise < after.txt)

`--normalise` drops what differs between two runs against the same unchanged origin: `x-sl-*`,
`cf-cache-status`, the multipart boundary and the absent key's random name. It also sorts the
headers within each answer. The probes:
- a plain GET (body md5 and length) and a HEAD;
- the ranges `0-99`, `-500`, `100000-`, `0-`, `0-99999999` and `-999999` (each `206`, clamped);
- `200000-` and `148455-` (`416` with `content-range: bytes */148455`), a malformed range (`200`), and
  a multi-range (`206 multipart/byteranges`);
- `If-None-Match` on GET and on HEAD (`304`), `If-Modified-Since` 2100 (`304`), `If-Match: "nope"` (`200`);
- a query string, which the zone does not cache-key the same way (`200`, `MISS`);
- CORS from `https://sourcelibrary.org` (ACAO and expose-headers present), from another origin
  (absent), and the `OPTIONS` preflight (`204`; `400` without an Origin);
- an absent key and the box-only control (`404`; R2's own 404 is cached a week);
- `PUT`, `POST` and `DELETE` (`401`: R2's domain has no write path);
- the encoded forms `archived%2F…` and `%61rchived` (both `200`, because R2 decodes them; see the fence;
  with the fence on, control 8 expects `403` for both),
  a `%2E` segment (`200`) and a double slash (`404`);
- a `pages/` display key (not routed).

The Worker's test table (`tests/unit/archived-fallback-worker.test.ts`) serves these same recorded
answers as R2's domain. It requires the Worker's answer to equal each one, which makes the probe
list and the tests one list.

## Controls

`KEY` below is a control object that exists **only on the Storage Boxes**. The standing one is
`archived/_e2-control/ctl-1637.jpg` (md5 `9a30150c910e4d149296e157535fc236`, 304 bytes, at
`r2/_control/archived/_e2-control/ctl-1637.jpg` on `sl-masters-1`, not in R2; #1637; read 2026-12-08).
The relay reads `archived/_e2-control/` keys from the boxes' `r2/_control/` folder without a
moved-masters marker; every other key is read from `r2/` and needs its folder's marker.

Confirm it is absent from R2 before the deploy: `curl -s -o /dev/null -w '%{http_code}\n' <url>` must
print `404`. If it prints `200`, the control proves nothing; pick another key.

1. **Positive control: a key only on a Storage Box serves 200 with the right bytes.**
   `curl -s -D - https://images.sourcelibrary.org/archived/_e2-control/ctl-1637.jpg -o /tmp/got && md5sum /tmp/got`
   Expect `HTTP/2 200`, `x-sl-store: box`, `x-sl-box: sl-masters-…`, and the md5 above. How to read the other answers:
   - a `502` with `x-sl-store: box-error`: the URL or key is wrong, or the relay could not reach a box (the body says which status the relay returned; its log says why);
   - a `404` with `x-sl-store: none`: the Worker reached the relay, and no box has the key;
   - a `404` with no `x-sl-store` header: the Worker is not on the route.
2. **It is cached.** Run the same curl again and expect `x-sl-store: box-cache`. Cloudflare's cache
   is per data centre, so a second request from another region may read `box` once more. The same
   curl with `?n=1` appended must also read `box-cache` (the query is not part of the cache key).
   Then the miss: request `archived/_e2-control/absent-<n>.jpg` twice. The first answers
   `x-sl-store: none` with no `x-sl-cold`; the second also carries `x-sl-cold: miss-cached` (the relay was not asked).
3. **R2 is unchanged.** This is the stage 2 `probe.sh` diff. Its first rows are the GET (md5 equal to
   the ETag) and the ranges the S3-style readers use (`206`, `content-range: bytes 0-99/148455`).
4. **Negative control.** A random absent key under `archived/` answers R2's own `404` with
   `x-sl-store: none`. `https://images.sourcelibrary.org/pages/<any book>/0001.jpg` must carry
   **no** `x-sl-store` header, because the Worker is not on that path.

Fence controls, after `FENCE = "1"`:

5. **Outside caller is refused.** From a laptop, `curl -s -D - -o /dev/null https://images.sourcelibrary.org/archived/69dc272039623978967d8df4/4.jpg`
   must answer `403` with `x-sl-fence: denied`. `x-sl-fence: off-no-key` means the secret is missing.
6. **The proxy still reads.** `https://sourcelibrary.org/api/image?url=<that master>&w=1200` answers
   `200` with an image, because it sends the key. A 502 there means Vercel lacks `MASTER_FENCE_KEY`.
   6b. **Each web box's proxy still reads** (#1693 L7). `/api/image` on sourcelibrary.org is sent to the
   web boxes for the web-origin Worker's `IMAGE_PERCENT` share, so control 6 can pass on Vercel while a
   box fails. Ask each origin by name: on every box running `sl-web@<port>` (infrastructure/web-box),
   `curl -s -o /dev/null -w '%{http_code}\n' 'http://127.0.0.1:<port>/api/image?url=<that master>&w=1200'`
   for each port. Every one prints `200`. A 502 means that box has neither `MASTER_FENCE_KEY` in its env
   nor its address in `FENCE_ALLOW_IPS`.
7. **A box still reads.** On each box, run `curl -4` and `curl -6` with
   `-s -o /dev/null -w '%{http_code}\n' <that master>`. Both print `200` (`x-sl-fence: ip`); a box
   with no IPv6 route skips `-6`. Add the attack canary's master probe expecting `403` (#1464 PR 4).
8. **Encoded forms are fenced too.** From a laptop, each of these must answer `403` with
   `x-sl-fence: denied`. A `200`, or an answer with no `x-sl-fence`, means it walked around the Worker:
   - `/archived%2F69dc272039623978967d8df4%2F4.jpg`
   - `/archived/69dc272039623978967d8df4%2F4.jpg`
   - `/%61rchived/69dc272039623978967d8df4/4.jpg` (needs URL normalization or the WAF rule; see the fence)
   - `/a%72chived/69dc272039623978967d8df4/4.jpg` and `/archiv%65d/69dc272039623978967d8df4/4.jpg`
     (a letter encoded inside the prefix; same need)
   - `/%62ooks/…`, `/book%73/…`, `/%75ploads/…` and `/upload%73/…` for one real master under each.

   Also: no master answer carries `x-sl-fence-config`.

## Cost

- **Worker requests.** Every request on the routes is one Worker request, edge-cache HITs included,
  because Workers run before the cache. The measured `archived/*` traffic is about 2.4M requests a
  week, about 10M a month (#1664 review). The account's 10M included requests are shared with
  `web-origin`, so count all 10M at $0.30 per million: **about $3 a month**, plus CPU time
  (milliseconds per request; pass-through does no work on the body).
- **Subrequests are not billed** ("Cloudflare does not bill for subrequests you make from your Worker",
  Workers pricing page).
- **R2 reads: unchanged.** The Worker's `fetch()` reads through the zone's cache, so a HIT is still a
  HIT, and a MISS is the same one Class B read R2's domain makes today. The Worker adds no R2
  operation of its own.
- **The relay:** one request, only on R2's `404` for a master, and only with `COLD_FALLBACK = "1"`.
  A full copy is then cached by path (a query string does not make a new entry), and a "no such key"
  is remembered for `COLD_MISS_TTL` seconds, so a script cycling through absent keys or query strings
  costs at most one relay request per key per data centre per five minutes. The relay itself reads a
  box only for folders recorded as moved, holds one box connection, and answers `503` past
  `MASTER_RELAY_MAX_WAITING` requests in flight. The boxes are paid flat; there is no per-read cost.
  A zone rate-limit rule on the master paths would bound the rest; that is a zone setting. **Still
  open:** such a rule must not count the Worker's own same-zone subrequests, or readers trip it at half
  the intended rate (#1693 L9; Cloudflare's rate-limiting troubleshooting page). Add
  `and (cf.worker.upstream_zone == "" or cf.worker.upstream_zone ne "sourcelibrary.org")` to its expression.

## The relay (`scripts/workers/master-relay.mjs`)

A small Node HTTP server on one of our boxes. It answers `GET|HEAD /master/<key>` only with the header
`x-sl-cold-key: <MASTER_RELAY_KEY>`, reads through `scripts/lib/master-read.mjs` (R2 is not asked again;
the moved-masters marker, then `sl-masters-1`, then `sl-masters-2`), and never writes. It binds to
`127.0.0.1:8787`; the box's Caddy puts TLS in front of it. Run:

    node --env-file=<R2 env> --env-file=/root/.master-relay.env scripts/workers/master-relay.mjs

`/root/.master-relay.env` (mode 600) holds `MASTER_RELAY_KEY` (at least 32 characters; the Worker's
`COLD_KEY`). The box also needs the read-only Storage Box sub-account (`/root/.storage-box-masters-ro.env`,
#1637) and R2 read access for the markers.

**Where it runs: cloudlayer, `https://relay-masters.sourcelibrary.org`** (Derek's yes 2026-12-08, #1977;
installed the same day). Unit, Caddy block, secrets, checks, alarm and undo: `infrastructure/master-relay/README.md`.
Until the Worker's `COLD_URL` points there (`https://relay-masters.sourcelibrary.org/master`, with `COLD_KEY` =
the relay key), the Worker is R2-only for masters; boxes read moved masters themselves through master-read.

## What this does not cover

- **`pages/*`, including `pages/…-full.jpg` masters.** They are not routed, so they are neither
  fenced nor falling back; keep those masters in R2 (#1637).
  - The copy script's `hidden` group also copies hidden books' `pages/<id>/` objects, but no route
    covers `pages/`.
  - Deleting those `pages/` objects from R2 would break the reader for editors on hidden books, and
    for any book published later, unless they are copied back at publish time or `pages/*` is routed
    through a Worker too (which bills a request for every page image a reader loads).
  - That choice belongs with the delete decision.
- **Readers that use the S3 API instead of the public URL.** Our boxes read moved masters through
  `scripts/lib/master-read.mjs` (R2, then the two Storage Boxes; #1637), not through this Worker.
  S3 readers are not fenced (they hold R2 keys).
- **A master put back into R2 after its 404 was cached.** R2's domain sends its 404 with
  `cache-control: max-age=604800`, and the zone keeps it. Until that entry expires or is purged, the
  Worker sees the cached 404 and answers from a Storage Box (or 404s if no box has a copy). Purge the URL after
  restoring a master.
- **A wider image Worker.** `workers/image-resize` declares `images.sourcelibrary.org/*` but is not
  routed today. If it is ever deployed, this narrower route takes precedence for `archived/*`, so
  resize parameters would stop applying there.

Not verified against Cloudflare in this repo, and proved instead by stage 1:
- that a route Worker's `fetch(request)` reaches R2's custom domain and does not re-enter the Worker
  (the docs do not settle it);
- that a Worker subrequest reaches the relay's host (a Worker cannot fetch a bare IP or a non-standard
  port on some plans: use a hostname on 443).
