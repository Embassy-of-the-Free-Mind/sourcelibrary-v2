# The app box (#1987)

**Read this when:** touching sign-in, admin or keyed-API serving outside Vercel, `infrastructure/app-box/`, or the
Worker's `APP_*` settings.

Piece 1 of leaving Vercel (#1986). The reader boxes (`infrastructure/web-box`) were built never to write and never to
see a signed-in reader. Everything they must not do comes here instead:

| Served here | How the Worker knows (workers/web-origin `isAppRequest()`) |
|---|---|
| sign-in (`/api/auth/**`, `/login`, `/auth/**`, `/oauth/**`, `/welcome`) | the path |
| a signed-in reader, on any page | an Auth.js session cookie |
| `/admin/**`, `/platform/**`, `/account/**` | the path (and Cloudflare Access in front of the first two) |
| keyed and write API calls, MCP (`/api/mcp`) | an `Authorization` header, or any method but GET/HEAD |

`/launch` from the spec does not exist in `src/app` (2026-12-08); nothing is routed for it.

## The box

**`sl-web-4`** (Derek's yes, 2026-12-11; built and serving dark since then, #1987), the spare cax41 in fsn1 on the database private
network, already paid ($49.09 a month, `machines.json`): no new cost, and Hetzner's price for new servers no longer
applies. Its GitHub runners `sl-web-4-1..2` (pull-request code) were removed on 2026-12-11 before the box took production's
sign-in secret; gex45 took two more. It still runs the Mongo restore test (scratch mongod on loopback twice a week)
and the box previews (`infrastructure/preview-box`, ports 3201-3299: hence the app's 3301/3302). Memory: previews 14G
+ app 10G (+ a 12G cap on its build) + restore test 4.2 GB on a 30.5 GiB box, measured 2026-12-11 at 3 GB used. What is given up: `sl-web-4` is the
spare that keeps two reader boxes when one is lost; in that event it can be turned back (APP_PERCENT 0, then
`infrastructure/web-box/setup.sh`).

Ruled out: `sl-pg-2` (the Postgres replica), `main`, `gex45`, `cloudlayer`, `l7a` (they run jobs), `small-web-1`
(outside developers' deploy key). The new-box alternative: Hetzner **cax31** (8 ARM vCPU, 16 GB, 160 GB),
**€21.49 a month excl. VAT plus €0.50 for the IPv4 address** (hetzner.com/cloud/cost-optimized, read 2026-12-08),
listed for nbg1 and hel1 only (not fsn1) and marked "currently unavailable" that day. nbg1 is in the same network
zone as the database, so it can join the private network.

Layout (the reader boxes' pattern, `infrastructure/web-box/README.md`):

```
Worker (APP_BINDINGS) ─► VPC service ─► cloudflared (sl-app.token) ─► Caddy 127.0.0.1:8443 (APP_SECRET)
   ─► next start ×2 (localhost:3301, 3302) ─► Mongo `appbox` (private network) · PostgREST `app-box` key
```

| File | What |
|---|---|
| `setup.sh` | One-time setup on the box: Node 22, Caddy, cloudflared, user `slapp`, `/srv/sl-app`, units, firewall |
| `deploy.env` | Points the reader boxes' own `deploy.sh` (installed as `sl-app-deploy`) at this box: user, ports, units, env file, build guard |
| `sl-app@.service`, `sl-app.slice` | Two `next start` processes, 4 GB each, 10 GB together. No write guard at run time (below) |
| `sl-app-deploy.{service,timer}` | Builds the commit `release` points at every 5 min, as the reader boxes: a page from here never references a build Vercel does not serve |
| `Caddyfile` | Every path to Next once the secret matches; `/_app/_next/static` from the cumulative folder; `/_app/healthz` → `/api/health`. Keys, cookies and Set-Cookie are filtered out of its logs |
| `cloudflared-sl-app.service`, `firewall.sh` | The tunnel (dials out); the host firewall opens only ssh from main |
| `make-env.mjs` | `/etc/sl-app/env` and `caddy.env`, from main (below) |
| `write-scope.{mjs,json}` | What the app code writes, generated from the code: the source of the two grants |
| `mongo-role.js`, `pg-grants.sql` | The write logins. Applied 2026-12-11 (Derek's yes): Mongo with 121 collections; the three sign-in stores (`signin_codes`, `passkeys`, `passkey_challenges`) added the same day on his second yes: 124 (#1987) |
| `access-apply.mjs` | Cloudflare Access on `/admin` and `/platform`. The policy admits everyone the app makes a superadmin: the `memberships` rows plus `PLATFORM_ADMIN_EMAILS` (Derek's yes, 2026-12-11: all 9). **Run it again after adding or removing a superadmin**: the list is copied when it runs. Undo: `--remove` |
| `app-check.mjs` | One build started as the app box and as Vercel: the session cookie crosses both; partner-host lockdown |

## Database: what it may write

`write-scope.mjs` runs `scripts/audit/data-registry-refs.mjs` over the registry and keeps the collections and tables
written by code under `src/` (not `_archived`), plus the Auth.js adapter's four collections: 121 collections and 10
tables on 2026-12-08. `--write` rewrites `write-scope.json` and the generated blocks of both grant files;
`tests/unit/app-box.test.ts` fails when they disagree.

- **Mongo** (`mongo-role.js`): role `slAppBox` = built-in `read` on `bookstore` + insert/update/remove/createIndex on
  those collections; user `appbox`, pinned to the members' private addresses like `webbox`. No drop, rename, collMod
  or other database. Vercel's `web` login has `readWrite` on all of `bookstore`: this one is narrower.
- **Postgres** (`pg-grants.sql`): role `sl_app_box` (NOLOGIN, BYPASSRLS as service_role is), SELECT on `public`,
  EXECUTE on what `anon` may run, INSERT/UPDATE/DELETE on the ten tables; the caller check accepts it. Minted with
  `keys.py mint --callers app-box` (anon + sl_app_box keys); `app-box` is not in the default caller list.

A write outside the list fails with "not authorized" (it never succeeds silently). Static analysis misses a
collection named at run time, so the dark run below reads the box log for exactly that.

No write guard at run time: the reader guard refuses every write and every outside host, and this box must reach
Google (OAuth), email, Stripe and model APIs. Its walls are the two logins and Caddy's secret. The build still runs
under the guard in build mode (`SL_WEB_BUILD_GUARD`): no data socket while compiling.

## Env (`make-env.mjs`)

Derived, not hand-kept: every `process.env.NAME` the app code reads (`src/`, `next.config.ts`, destructuring
included), copied from production's env file, minus `VERCEL*`, production's `MONGODB_URI` and DB URLs. Replaced:
`MONGODB_URI` (the `appbox` URI), `SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY` (the `app-box` keys; it refuses
a write key whose role is `service_role`), `AUTH_SECRET` (production's: the cookie must decode on both origins).
Fixed: `SL_SHARED_SESSION_COOKIE=1` (`src/lib/auth.ts`: the `.sourcelibrary.org` cookie Vercel sets),
`SL_ASSET_PREFIX=/_app`, `SL_BOX_CLIENT_IDENTITY=cloudflare`, `SL_PUBLIC_ORIGIN`. A value pulled as empty stops it.
The rate counter is Mongo's `rate_limits`, shared with the reader boxes and Vercel (#900).

## Bring-up (once the box exists)

1. `bash infrastructure/app-box/setup.sh` on the box (from a checkout); a read-only deploy key in `/srv/sl-app/.ssh`.
2. Apply the logins (after Derek's yes): `mongo-role.js` on a member, `pg-grants.sql` on sl-pg-1, then
   `keys.py mint --callers app-box`.
3. On main: `make-env.mjs | ssh … install … /etc/sl-app/env`; `make-env.mjs --caddy` for `caddy.env` (APP_SECRET:
   a new Worker secret, never BOX_SECRET).
4. Tunnel: `wrangler tunnel create sl-app-1`, token to `/etc/cloudflared/sl-app.token`, `wrangler vpc service create
   app1 --type http --tunnel-id … --ipv4 127.0.0.1 --https-port 8443 --cert-verification-mode disabled`, then the
   service id in the Worker's `wrangler.toml` as `APP_APP1`, and `APP_BINDINGS=APP_APP1=https://app1.sourcelibrary.org`.
5. `systemctl enable --now sl-app-deploy.timer caddy cloudflared-sl-app`; the first deploy builds `release`.
6. The `app_box` uptime probe arms on its first OK (`/_app/healthz` through the Worker, any APP_PERCENT).

## Turning it on (the Worker dial)

`APP_PERCENT` ships at `0`: the Worker does nothing new, every request is answered exactly as today. Two caveats
from the review of #1992: `/_app/*` goes to the box whenever `APP_BINDINGS` names one, whatever `APP_PERCENT` is;
and the deploy adds the app routes (`/api/*` among them), so every API call then runs through the Worker. Before the
first raise:

- Run `node infrastructure/app-box/write-scope.mjs --check` (about 75 s; nothing runs it on a schedule yet).
- Time the long POST routes (AI calls, cron endpoints, MCP tool calls) in the dark run: a write that sends no headers
  within the Worker's 10 s gets a 502 and is not replayed, while the box may still finish it.

Then:

1. **Dark run**: `staff` sends only requests carrying the staff cookie. Sign in as staff by each method (Google,
   email link, code), open `/admin`, make one keyed call; read `next-*.log` for `not authorized` (a write outside the
   scope) and `42501` (a Postgres right missing). Each is a fix to `write-scope` or the grants, not a widening by hand.
2. Raise in steps on the #1554 ladder pattern. Vercel stays the fallback: a GET/HEAD that fails is asked of Vercel;
   a write is replayed on Vercel only when the box was never reached (the tunnel down or refused), else the reader
   gets a 502 rather than a second write.

## Returning to Vercel (#1986 piece 7)

Nothing here removes or narrows a Vercel path. `src/lib/auth.ts` still shares the cookie on `VERCEL_ENV=production`
(the app box's switch is an extra condition, not a replacement); `vercel.json`, Vercel's env and every Vercel-only
read stay as they are (`tests/unit/vercel-only-ratchet.test.ts`: no count changes). Returning these paths to Vercel
at any time is one setting: `APP_PERCENT=0` on the Worker (from then on the Worker passes every app request to Vercel
untouched, as before this box existed). Sessions survive the move both ways: the same cookie, the same secret.
What a return would NOT need: a deploy, a database change (Vercel's own logins are untouched) or a DNS change.

## Stop

The stop detector (`scripts/audit/web-origin-fallbacks.mjs`) judges kind `app` like the API slice (a 4xx is the
route's answer) and pages "set APP_PERCENT to 0" when only the app box fails. Dashboard → Workers →
`sourcelibrary-web-origin` → Variables → `APP_PERCENT = 0`, or `npx wrangler deploy --var APP_PERCENT:0`.
Undo of the whole box: `APP_PERCENT=0`, then disable the `app-box` caller (`keys.py disable app-box`) and drop the
`appbox` user (`mongo-role.js` header).
