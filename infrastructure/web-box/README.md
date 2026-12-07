# Reader-origin boxes (#8384, #834, #884)

Two Hetzner boxes in Falkenstein, `sl-web-2` and `sl-web-3`, that render `/book/*` (and since #1315 its localized twins, `/es/book/*` etc.) for a
share of anonymous readers, behind the `workers/web-origin` Cloudflare Worker, with Vercel
as the live fallback. They serve nothing else. They read our own MongoDB replica set over
the database private network; Atlas has not been the database since 2026-11-24. Plan and
stages: #834 (stage 1) and #8384; load numbers: #8374. (`sl-web-1`, the first box, in
Helsinki, read Atlas and is not one of the two.)

```
reader → Cloudflare → Worker ──(bucket/staff, GET, no session)──► edge cache hit? ──► served
                         │                                            └─ miss ─► box A (bucket's) ─► box B ─► Vercel
                         │      each box: tunnel binding ─► cloudflared ─► Caddy 127.0.0.1:8443 ─► next start ×4 (localhost:3101–3104) ─► our replica set (`webbox`, secondaryPreferred, private network), Supabase (anon)
                         └──(everything else)──► Vercel (unchanged)
```

## Files

| File | What |
|---|---|
| `setup.sh` | One-time, idempotent: Node 22, Caddy, user `slweb`, `/srv/sl-web`, systemd units, Caddyfile, firewall |
| `firewall.sh` | ufw: 22 from `ADMIN_IPS` (main), 443 from Cloudflare's published ranges only. Since the tunnel (#920) nothing listens on 443 and the Hetzner firewall keeps it closed |
| `make-env.mjs` | Writes `/etc/sl-web/env` from an allowlist, piped over ssh (no value is printed); needs the `webbox` URI |
| `set-setting.mjs` | On main: ONE secret or setting to Vercel, every box's `/etc/sl-web/env` and `.env.production.local` together, or nowhere. Dry run by default (names only); the value comes from stdin and is never printed. Refuses a name `make-env.mjs` would not carry to a box (#903 item c) |
| `deploy.sh` | `sl-web-deploy [sha]`: fetch the repo with the box's deploy key, build the commit `release` points at and roll it out one process at a time |
| `rollback-all.sh` | On main: every box back to the build before the live one, held there until `resume` (#903, Rollback) |
| `sl-web-deploy.service` | Runs the deploy; sets `SL_WEB_REPO` (the ssh address) and strict host-key checking |
| `sl-web-deploy.timer` | Runs the deploy every 5 min; a no-op unless `release` moved |
| `sl-web@.service`, `sl-web.slice` | `next start -p <port> -H localhost`, four instances, 5 GB each, 24 GB together |
| `cloudflared-sl-web.service` | The Cloudflare Tunnel the Worker reaches the box through (#920): dials out, opens no port, runs as a throwaway user |
| `cloudflared-sl-web-edge.service` | The box's connector of the SHARED tunnel `sl-web-edge` behind `box-edge.sourcelibrary.org` (#1111): one name served by both boxes, fetched by the Worker through the zone cache |
| `edge-hostname.sh` | On main: creates (`--apply`), reads back (`--check`), purge-tests (`--purge-test`) and removes (`--undo`) that tunnel, its ingress, both connectors and the DNS name |
| `Caddyfile` | Secret check, `/book/*`, the localized twins `/{es,la,nl,zh}/book/*` (#1315) and `/_box/_next/static/*` only, Host pinned, client identity mapped |
| `guard.cjs` | Write guard preloaded into every Next process (from #8374): lets through only the writes in `GUARD_MONGO_WRITES` (the `webbox` role's page-view writes, #886), refuses every other write and every unlisted socket; also counts Mongo round trips. With `GUARD_MONGO_READS` set (off on the boxes today) it also refuses a read outside that list (#1609). Since #1561 it lets `/api/image` GET from `images.sourcelibrary.org` (exact name, https, public addresses only) and from no other outside host; it reaches a box only by hand, workers/web-origin/README.md "The image slice" |
| `guard-control.mjs`, `sl-web-guard-control` | Positive control: 15 writes and sockets must be refused, one read allowed, and the listed writes reported as allowed (not executed) |
| `pr-check.mjs` | On every PR (`next-build.yml`, #903 item a): the CI build is compiled as `deploy.sh` compiles it, then started as a box starts it (make-env's environment, the guard, an in-memory Mongo holding only `pr-check-fixtures.json`, a loopback Supabase that answers no rows) and asked a dozen routes with the headers Caddy sends, plus the partner-host lockdown with each partner's Host (#1603); red when it does not come up, a page answers 5xx, its CSS is not the box's, the guard refused a write, or a partner host renders what it must refuse or redirects off itself, or a route read a collection outside the read list (#1609) |
| `read-scope.mjs` | What `webbox` may read (#1609), from the data registry's `web_box_read` flags: the dry run (the role as it would be, and what it stops reading), `--write` (the list into `users.js`), `--check`, `--guard` (the guard's list). Connects to nothing |
| `stage0-check.mjs` | Loopback stage-0 check through Caddy: assets, secret, tenant host, redirect origin, page cache, reader policy (`SL_STAGE0_GATED_PATH`) |
| `reidentify.sh` | A box restored from another web box's snapshot: its own machine-id, no inherited secrets or logs (#699) |
| `time-pages.mjs` | The same `/book` pages timed warm on a box (through Caddy, with Mongo round trips) or on production (#699) |
| `logrotate-sl-web` | `/etc/logrotate.d/sl-web`: `next-<port>.log` and `deploy.log` daily, `copytruncate`, dateext, 14 days (#1000) |
| `ship-logs-from-main.sh` | On main, nightly: the box's logs to the private bucket through `sl-web-4`; no bucket key on the box (#1000, Logs) |

## Bring-up

```
scp -r infrastructure/web-box root@<box>:/root/web-box && ssh root@<box> bash /root/web-box/setup.sh
BOX_MONGODB_URI=… GUARD_MONGO_HOSTS=… node --env-file=.env.production.local infrastructure/web-box/make-env.mjs | ssh root@<box> 'install -m 0640 -g slweb /dev/stdin /etc/sl-web/env'
# ONE secret for both boxes (the Worker's BOX_SECRET): make it once, outside the loop over boxes.
SECRET=$(openssl rand -hex 32)
printf "SL_BOX_SECRET=%s\nSL_BOX_SITE=box1.sourcelibrary.org:8443\nSL_BOX_TLS=internal\nSL_BOX_BIND=127.0.0.1 ::1\n" "$SECRET" | ssh root@<box> 'umask 027; cat > /etc/sl-web/caddy.env; chgrp caddy /etc/sl-web/caddy.env'
ssh root@<box> 'sl-web-deploy && systemctl enable --now sl-web@3101 sl-web@3102 sl-web@3103 sl-web@3104 caddy sl-web-deploy.timer'
```

Caddy listens on loopback only, which is also what the loopback stage-0 check uses: since #919
the Worker reaches it through a Cloudflare Tunnel (`cloudflared` on the box) and a Workers VPC
service pointed at `127.0.0.1:8443`, https. `SL_BOX_SITE`'s name must be the host of that box's
entry in the Worker's `BOX_BINDINGS` (`box1.sourcelibrary.org` for both, as both boxes have it): it is
the Host and SNI the Worker sends, not a DNS record; the box's name in the counters comes from the binding (`workers/web-origin/README.md`, "Reaching the boxes").

### Reached through a Cloudflare Tunnel (#920)

Derek chose this on 2026-11-24 (#898) over a DNS record, an origin certificate and port 443 per box. Each box runs
`cloudflared`, which dials out to Cloudflare and keeps four connections open; the Worker has a **binding** to a
"VPC service" that names where on the box that tunnel may connect. No port is opened: the only listener that is
not on loopback is ssh, and the Hetzner firewall is as it was.

One tunnel and one VPC service per box, each named after its box (`sl-web-2`, `sl-web-3`), so the Worker can
address either and fail over between them. The service ids are in `workers/web-origin/wrangler.toml`; the tunnel
ids are on #920 and in `npx wrangler tunnel list`.

Both services have the certificate check off: Caddy's certificate is from its own internal CA, and the hop the
check would protect is `cloudflared` to Caddy on the same machine. The tunnel **token** is the secret here:
it lives only in `/etc/cloudflared/sl-web.token` on its box (root, 0600) and reaches the process as a systemd
credential, so `cloudflared` itself runs as a throwaway unprivileged user.

Nothing updates `cloudflared` by itself: the unit runs it with `--no-autoupdate` and the box has no unattended
upgrade for Cloudflare's repository. Update by hand, one box at a time, so the other keeps serving:
`apt-get update && apt-get install --only-upgrade cloudflared && systemctl restart cloudflared-sl-web`, then
four "Registered tunnel connection" lines in its journal before the second box.

A new box, from a machine with the Cloudflare login (`setup.sh` has already installed `cloudflared` and the unit):

```
npx wrangler tunnel create <box>                      # prints the tunnel id
# The token: GET accounts/<account>/cfd_tunnel/<tunnel id>/token. Pipe it; never print it. Compare a hash prefix at both ends.
… | ssh root@<box> 'umask 077; cat > /etc/cloudflared/sl-web.token; sha256sum /etc/cloudflared/sl-web.token | cut -c1-8'
ssh root@<box> 'systemctl enable --now cloudflared-sl-web'   # 4 "Registered tunnel connection" lines in its journal
npx wrangler vpc service create <box> --type http --tunnel-id <tunnel id> --ipv4 127.0.0.1 --https-port 8443 --cert-verification-mode disabled
```

then a `[[vpc_services]]` entry with the new service id in the Worker's `wrangler.toml`.

What the Worker sees when a box is unwell (measured on both boxes, 2026-11-24, #920):

| On the box | The Worker's `fetch()` on the binding |
|---|---|
| tunnel stopped | throws `ProxyError: destination_unavailable` in 14 to 42 ms |
| Caddy stopped | throws `ProxyError: connection_refused` in 32 to 61 ms |
| the four app processes stopped, Caddy up | does not throw: Caddy answers 502 or 503 without `X-SL-Origin`, after 2.07 s until #1233; since then after one retry, about 0.27 s (measured on a local Caddy 2.11.9) |
| no secret, or a wrong one | 403 without `X-SL-Origin` |

Who can reach a box this way: a Worker on our Cloudflare account that is given the binding. Someone who can create
a VPC service on the account could point one at another loopback port on a box, which is the same trust as the
account; Caddy still refuses every request without the box secret.

Way back, each box: `systemctl disable --now cloudflared-sl-web`, remove `/etc/cloudflared/sl-web.token`, then
`npx wrangler vpc service delete <service id>` and `npx wrangler tunnel delete <tunnel id>`.

### The shared name, box-edge.sourcelibrary.org (#1111)

Beside each box's own tunnel, both boxes run a connector (`cloudflared-sl-web-edge`) of one more tunnel,
`sl-web-edge`, whose ingress sends `box-edge.sourcelibrary.org` to Caddy on the box's loopback with Caddy's
site name as Host and SNI (certificate check off, as for the VPC services); everything else is 404. The name is
a proxied CNAME to that tunnel. The Worker fetches book pages from it through the zone cache, so one copy of a
page serves every data centre; the per-box tunnels stay its fallback. Caddy is unchanged: it still refuses any
request without the box secret, and an edge rule refuses the name without it before the cache
(`workers/web-origin/README.md`, "The shared copy"). Created on 2026-11-26 with `edge-hostname.sh --apply`:
the tunnel healthy with 2 connectors and 8 connections, `cloudflared-sl-web` untouched on both boxes. A box's
connector is stopped with `systemctl stop cloudflared-sl-web-edge` (the other box keeps the name answering);
`edge-hostname.sh --undo` removes all of it. Updating `cloudflared` restarts both units on that box.

### A box restored from another web box's snapshot

`sl-web-2` and `sl-web-3` were restored from the `sl-web-1` snapshot (2026-11-20/21). Cloud-init gave each its own
hostname and ssh host keys, but everything else was sl-web-1's: the same `/etc/machine-id` (so journald filed the
new box's log under sl-web-1's id, beside sl-web-1's own boots), the same `/etc/sl-web/env` and `caddy.env` byte for
byte (one box secret and one `AUTH_SECRET` for three boxes), sl-web-1's deploy and guard logs and Mongo counters in
`/srv/sl-web/log`, and the four `sl-web@` processes enabled and serving its 2026-11-07 build against Atlas. Run
`setup.sh`, then `bash reidentify.sh <hostname>` on the box, then the four lines above. The snapshot predates the
Mongo and Postgres rehearsals on sl-web-1, so no database or rehearsal data came across.

### Database: our own set, as `webbox` (#886)

The web boxes in Falkenstein sit on the database private network, under a millisecond from `sl-db-2`/`sl-db-3`,
and read the set there with their own login, `webbox` (role `slWebBox` as applied on 2026-11-24: the built-in `read` on all of `bookstore`, narrowed in `users.js` by #1609 but not applied yet, see "Database: read scope" below; `insert` and
`createIndex` on `api_usage`; `insert` and `update` on `analytics_agent_requests`; `insert`, `update` and
`createIndex` on `bot_reads` (#917); pinned to the members' private
addresses like `pipeline`; `infrastructure/mongo-selfhost/listener/users.js`). Its password is on main at
`/root/.sl-db/webbox.pw`; the members' private addresses are in main's server list. Neither is written into this
repo or printed: build the two values in a shell on main and pipe `make-env.mjs` straight to the box.

- `BOX_MONGODB_URI` = `mongodb://webbox:<pw, URI-encoded>@<sl-db-2 private>:27017,<sl-db-3 private>:27017/?replicaSet=rs0&authSource=admin`.
  `make-env.mjs` refuses any other login (production's own URI can write anything) and sets
  `readPreference=secondaryPreferred`: reads go to the one visible secondary and fall back to the primary while it
  is down (`sl-db-1` is hidden, so `secondary` alone would fail every page then).
- `GUARD_MONGO_HOSTS` = the members the set announces (`sl-db-2`, `sl-db-3` private addresses), comma-separated;
  the guard refuses a socket to any other database host.
- `GUARD_MONGO_WRITES` (set by `make-env.mjs`) = `bookstore.api_usage:insert,createIndexes;bookstore.analytics_agent_requests:update;bookstore.bot_reads:update,createIndexes`.
  These are wire commands, not role actions: an upsert is one `update` command, so the guard refuses a plain
  `insert` on `bot_reads` although the role needs `insert` for the upsert. `tests/web-box-guard-writes.test.ts`
  checks the guard list, the role in `users.js` and the code that writes against each other.

**The write guard after #886.** The database now enforces the scope, so the guard no longer has to refuse every
write. It lets through exactly the writes listed above, so a page view served by a box is counted in `api_usage`
like one served by Vercel, and refuses every other write, even one `webbox` could make. It stays loaded because it
also refuses unlisted sockets and non-read HTTP (Supabase, outside hosts), and it is the Mongo round-trip counter
that `time-pages.mjs` reads. Proof on 2026-11-24, both boxes: `webbox` refused (code 13) an update on `books`, a
delete on `api_usage` and a read of `admin`; one `/read` page through Caddy left its `book_read` row in
`api_usage`; `sl-web-guard-control` passed all checks.

Before changing a box's env, keep the old one beside it (`/etc/sl-web/env.before-886` holds the one from before #886, which reads Atlas, retired as the database on 2026-11-24, so it is a way back for the processes, not for the data). Way back:
`install -m 0640 -g slweb /etc/sl-web/env.before-886 /etc/sl-web/env && systemctl restart sl-web@3101 sl-web@3102 sl-web@3103 sl-web@3104`.

### Database: read scope (#1609, built, not applied)

The role as applied reads all of `bookstore`, which also holds the `people` layer (accounts, reading history,
messages). `users.js` now gives `slWebBox` `find` on a list instead, and nothing else to read: the collections whose
row in `infrastructure/data-registry.json` says `"web_box_read": true`. The registry refuses that flag on a `people`
row, a row with no layer, a dead row and a Postgres row, and a collection nobody registered has no row to carry it.
The three writes are as before. `tests/web-box-read-scope.test.ts` keeps the registry, the list in `users.js`, the
role's writes and the guard's list in step; `pr-check.mjs` starts the box-style build with the guard refusing every
read outside the list (`GUARD_MONGO_READS`), so a page that reads an unlisted collection fails its pull request.
Two `people` reads by anonymous pages were found and stay refused: `likes` (the home page's "most liked" shelf,
gallery like counts, `/api/likes`) and `research_notebooks` (`/librarian`). Each page degrades without it, so
`pr-check.mjs` reports them (`KNOWN_REFUSED_READS`) instead of failing; the fix is to move the page off the read,
never to grant it (#1624).

A page that needs a new collection: flag its row (never a `people` row), run
`node infrastructure/web-box/read-scope.mjs --write`, and re-apply the role (below) before that page reaches a box.

**Apply** (with Derek's word; on main, nothing here is automatic):

1. `node infrastructure/web-box/read-scope.mjs` — the dry run: the role as it will be and what it stops reading.
   Connects to nothing.
2. Measure first, on one box, for a day: rebuild its env as in "Database" above with
   `BOX_GUARD_MONGO_READS="$(node infrastructure/web-box/read-scope.mjs --guard)" BOX_GUARD_MONGO_READS_MODE=log`
   added to the `make-env.mjs` command, restart its four processes, then
   `grep '"kind":"mongo_read"' /srv/sl-web/log/guard.jsonl` names every read the new role would refuse (collection
   and command only). Each one is either a collection to flag or a page to change; a `people` collection is never
   flagged. Rebuild the env without the two names afterwards (or keep them without `_MODE`, see #1609 on the second
   wall).
3. Copy the merged `users.js` to a member and run it there as in its header (admin, against the primary,
   `PIPELINE_SERVER_ADDRESSES` set). It updates `slWebBox` in place; the users' passwords and pins are unchanged.
4. Proof, from each box (the `webbox` URI as `make-env.mjs` builds it, never printed):
   - a read of a private collection is refused with code 13: `db.users.findOne()` and `db.reading_history.findOne()`
     → `MongoServerError … not authorized … (code 13)`; so is `db.getCollectionNames()` (no `listCollections`);
   - a read of `books` still answers; a `/book/<id>` page and a `/book/<id>/page/<pageId>` page through Caddy answer
     200, and the page view still lands in `api_usage` (the counters' writes are unchanged, but they ran beside the
     old `read` until now);
   - `sl-web-guard-control` passes all checks.

**Undo:** re-run the previous `users.js`
(`git show <the #1609 merge>^:infrastructure/mongo-selfhost/listener/users.js`), whose `webBoxRoles` is
`[{ role: 'read', db: 'bookstore' }]`, on a member as in step 3. Nothing else changed on the boxes.

### A new secret or setting: `set-setting.mjs` (#903 item c)

A variable a feature needs must reach Vercel and both boxes, or a box serves what Vercel does not (or fails where
Vercel works). One run does all three, from main:

```
node --env-file=.env.production.local infrastructure/web-box/set-setting.mjs NAME            # dry run: names only
<value source> | node --env-file=.env.production.local infrastructure/web-box/set-setting.mjs NAME --apply
```

- It reads every target first (Vercel's names, each box's names, the env file on main); if one cannot be read it
  writes nothing anywhere. A box's previous file is kept beside it (`env.before-set-NAME-<time>`).
- It asks `make-env.mjs` itself (runs it with throwaway inputs and the name) whether a box would keep the name. A name
  make-env does not copy is refused: the next make-env run would drop it from the boxes. Add it to `make-env.mjs` in a
  reviewed PR first, since that list keeps model, email, payment and write keys off the boxes (trap 4), or pass
  `--vercel-only`. A reader-policy switch is checked with the real value on `--apply`.
- Nothing takes effect at once: Vercel reads the variable at its next build, a box at its next restart, which
  `deploy.sh` does when it rolls the next release. Both sides switch at the same release.
- Needs a Vercel token (`VERCEL_TOKEN`, else `VERCEL_API_TOKEN`, the name main's env file holds it under) and the
  Hetzner token, as `rollback-all.sh` does. Main's checkout must have the script: check `git log -1` there first. Options: `--vercel-targets`, `--sensitive`,
  `--env-file`; tests: `tests/unit/web-box-set-setting.test.ts`.

### Reader policy: the same switches as production (#886)

`make-env.mjs` copies the variables that decide what an anonymous reader gets, and has **no default** for them
(#904 review 909-1): `METERED_READER` (the free sample, then a sign-in), `API_AUTH_ENFORCE`,
`API_ANON_LIMIT_PER_HOUR` and `AUTHOR_THESAURUS_READPATH` must be in its environment. Missing, empty (a "sensitive"
variable pulls as empty) or malformed stops it before anything reaches the box, and `METERED_READER=0` needs
`BOX_ALLOW_UNMETERED=1`, because it serves the whole text past the sample. `.env.production.local` does not carry
them, so pull production's values first (`npx vercel env pull --environment=production <file>`, or read them from
the Vercel API) and pass that file or the four values. Production on 2026-11-24: `1`, `1`, `120`, `1`; the boxes
carry the same. The gating variables production leaves unset (`READ_PAGE_BUDGET`, `API_*_PAGES_PER_DAY`,
`IMAGE_GATE_ENFORCE`, `IMAGE_*_PAGES_PER_DAY`, `API_ASSISTANT_LIMIT_PER_HOUR`, `API_SESSION_LIMIT_PER_HOUR`) are
copied if the environment sets them, so the code defaults apply on both. `CANONICAL_ENTITIES_READPATH` only
changes which entity records a landing page shows; it is "sensitive" on Vercel, so it is copied when readable and
otherwise left to the code default, with a note. `EMBED_ALLOWED_ORIGINS` is not copied (embeds are not served here).

`stage0-check.mjs` checks the result: with `SL_STAGE0_GATED_PATH=/book/<slug>/page/<page id past the free sample>`
it asks for that page anonymously and fails unless it carries the sign-in notice (unset is a FAIL). Before #886
that page served its whole text with no notice. Checked on loopback, both boxes: page 42 of a 209-page book
(sample to page 41) carries the same sign-in notices as production and none of its text; `/book/<slug>/read` shows
the sample and withholds page 42, as on production.

Caddy's access log drops the `X-SL-Origin-Secret` request header (`format filter`); before #886 the plain `json`
format wrote the secret on every line. Caddy's error lines (a `reverse_proxy` 502, for one) go to its default
logger, stderr → journald, with the incoming request's headers, so the global `log default` block filters the
same header there (#904 review 909-2: on a throwaway Caddy with a dummy value, the 502 line carried it without
the filter and not with it). Both filters also drop `X-SL-Operator-Pass`, the edge's pass for staff checks: the
Worker removes it before a box, and the filter is the second lock (#834).

**Caddy must not start with `--environ` (#917).** The packaged unit runs `caddy run --environ`, which prints the
whole environment, `SL_BOX_SECRET` included, to the journal and to syslog at every start or restart (a reload
does not). Both boxes had one such line per Caddy start since 11-21, and sl-web-1's in the syslog the snapshot
carried. `setup.sh`'s drop-in (`caddy.service.d/sl-web.conf`) starts Caddy without it. After a secret change,
count the old value, the header name and `SL_BOX_SECRET` in the access log, every `/var/log/syslog*` (read the
`.gz` ones with `zcat` and grep with `-a`: an unclean shutdown leaves NUL bytes, and grep then treats the file as
binary and stops writing lines) and `journalctl -o cat`; journald cannot drop one line, so the way to empty it is
`journalctl --rotate && journalctl --vacuum-time=1s`.

Answers past the secret check carry `X-SL-Origin: box`: pages through `header_down`, and since #917 the whole
`/_box/*` branch (assets, and the 404 for an unknown one), so the Worker can require it for assets as for pages.
A 403 for a wrong or missing secret carries no such header.

### Releases by deploy key (#886)

The repository is private. Each box pulls it itself with a **read-only deploy key** on this repository: the key
pair is `/srv/sl-web/.ssh/id_ed25519` (user `slweb`), and GitHub's host key is pinned in
`/srv/sl-web/.ssh/known_hosts`, written from GitHub's own API (no trust on first use). `sl-web-deploy.service` sets
`SL_WEB_REPO=git@github.com:Embassy-of-the-Free-Mind/sourcelibrary-v3.git` and a `GIT_SSH_COMMAND` with
`BatchMode` and `StrictHostKeyChecking=yes`, so a changed host key fails the deploy instead of prompting.
`deploy.sh` points an existing clone at `SL_WEB_REPO` if it was made from another address. A key reads this
repository only (checked 2026-11-24: another private repository returns no refs). Nothing on main takes part.

`sl-web-deploy.timer` runs the deploy every 5 minutes; a run that finds `release` where the box already is exits
in about 2 s and writes nothing to `deploy.log`. A real release builds in about 40 s and rolls the four processes
in about 15 s. To deploy by hand: `systemctl start sl-web-deploy.service` (the unit's environment, not a shell's).
To revoke a box: remove its key in the repository's deploy keys.

### Rollback (#903)

Each box keeps its three newest builds in `/srv/sl-web/releases/`. To put **every** box back on the build before
the live one, from main:

```
bash infrastructure/web-box/rollback-all.sh status      # live release, hold and built releases, per box
bash infrastructure/web-box/rollback-all.sh rollback    # or: rollback <sha>
bash infrastructure/web-box/rollback-all.sh resume      # follow `release` again
```

It first checks that every box has that release built, and changes nothing if one does not. Then each box, one
after the other, runs `sl-web-deploy --rollback <sha>`: the same four-process roll as a deploy (about 15 s), with
no call to GitHub or npm, so it works on a day when those are the problem. The box then writes
`/srv/sl-web/HOLD`, and while that file exists the 5-minute timer does nothing. Without the hold the timer would
put the box back on the bad release within 5 minutes. `resume` removes the hold; the timer's next run builds and
rolls whatever `release` points at.

Three things a rollback does not do:

- **Vercel.** Every page outside `/book` is Vercel's and stays on the release the boxes just left. Roll it back
  there too (`npx vercel rollback`), or readers move between two releases.
- **The next release window.** `release.yml` will ship the bad commit again at 07:00, 13:00 or 19:00 UTC, to
  Vercel and (after `resume`) to the boxes. Revert the commit on `main` before resuming.
- **End the hold.** A held box no longer follows `release` until `resume`. The release check below pages once
  when a hold appears and once more if it is still there a day later; `rollback-all.sh status` shows it.

### A box behind release (#903 item d)

Vercel builds every release and says so. A box builds `release` from its 5-minute timer and, when the build
fails, keeps serving the last good release without a word. `scripts/audit/web-box-release.mjs` runs on main every
5 minutes (beside `web-box-errors.mjs`) and asks each box, over ssh, what it serves: `sl-web-deploy --status`, the
deploy timer's state in systemd, and `deploy.sh`'s own failure lines in `deploy.log`. It compares that with
`git ls-remote origin refs/heads/release`. It writes nothing on a box.

| Page | When | Priority |
|---|---|---|
| `<box>: behind release` | the box is not on release's commit 20 minutes after this check first saw it there, and is not held. The page says why, from the box (`BUILD FAILED for <sha>`, a port that did not come up, a failing or missing deploy run). | high |
| `<box>: cannot follow the next release` | the box is on release, but for three runs in a row its timer is not active, no deploy run happened for 20 minutes, or the last run exited non-zero | default |
| `<box>: held on an older release` | `/srv/sl-web/HOLD` exists; once more after 24 h | default |
| `<box>: cannot read the release state` | three runs in a row could not read the box (or the release branch) | high |

Each has one all-clear. Two boxes with the same news in one run are one page. A healthy box takes 2 to 6 minutes
to follow a release (up to 5 for the timer, about 45 s to build, 20 s to roll), so 20 minutes is three to ten
times that. A failing build is one page, `behind`: `cannot follow` is only for a box that is on release.

- **Read it**: `tail /var/log/sourcelibrary/web-box-release.log` on main, one line per box per run.
- **Test it on purpose** (on main; nothing on a box changes): `--test-head <40 hex>` makes the check believe
  release points at that commit, with a throwaway state file:
  `WEB_BOX_RELEASE_STATE=/tmp/relcheck.json WEB_BOX_RELEASE_BEHIND_MIN=0 node scripts/audit/web-box-release.mjs --test-head 0000000000000000000000000000000000000000`
  pages `behind release`, marked TEST; the same command without `--test-head` and `BEHIND_MIN` pages the
  all-clear. Then remove the state file. Done on 2026-12-02 07:30 UTC: both pages arrived on the alarm topic.
- **What it does not see**: a release that built and rolled but renders wrong (that is `web-box-errors.mjs` and the
  Worker's stop). Code that builds on Vercel and fails on a box is meant to be stopped before merge by
  `pr-check.mjs` in the `next-build` check (#903 item a).

## Logs (#1000)

| Log | On the box | In the bucket (`logs/<box>/<source>/<YYYY-MM-DD>.log.gz`) | Kept there |
|---|---|---|---|
| Caddy's access log (every request: reader address, path, status, time) | `/var/log/caddy/sl-web.log`, Caddy rolls it at 100 MiB and keeps 5 | `access`, per UTC day | **30 days** |
| Each site process's output and errors | `/srv/sl-web/log/next-<port>.log`, rotated daily by `logrotate-sl-web`, 14 days | `next-<port>`, the file cut that morning | 90 days |
| The deploy's build and roll log | `/srv/sl-web/log/deploy.log`, likewise | `deploy` | 90 days |
| Caddy's own error lines (a 502), the tunnel, the deploy unit | journald: `caddy`, `cloudflared-sl-web`, `sl-web-deploy` | `journal`, per UTC day | 90 days |

**No bucket key is on a web box.** Main holds ssh to every box and no bucket key; `sl-web-4`, which serves nobody,
holds the Mongo backup bucket's key. At 01:20 UTC main's cron runs `ship-logs-from-main.sh sl-web-2 sl-web-3`:
it asks `sl-web-4` which keys are already in the bucket (`/opt/sl-web-logs/ship-logs.sh --relay list`), sends
`infrastructure/postgres-selfhost/logs/collect.py` to the box inside the ssh command (nothing is installed there),
and pipes the tar of what is missing from the box through main to `sl-web-4` (`--relay put`), which uploads each
object, checks it is there, and refuses any member outside `logs/<box>/`. Main keeps no copy. A day already in
the bucket is not sent again; a missed night is sent the next night (14 days back); today's access log is never
sent (it is not finished). Then `--relay retain`, and main writes `/var/lib/sourcelibrary/web-logship-<box>.json`.

**The access log holds readers' addresses and paths.** Private bucket only, 30 days, and never a line of it in an
issue, a PR or a page: the scripts print keys, counts and sizes.

**Rotation.** `next-<port>.log` is held open by its process (systemd's `StandardOutput=append:`) and `deploy.log`
is appended by `deploy.sh`, so logrotate copies and empties them in place (`copytruncate`): no process restarts.
Forced once on both boxes on 2026-11-25 18:37 UTC: the four process ids and Caddy's were the same before and after,
and every process still answered.

**On both boxes since 2026-11-25 18:36 UTC.** First runs sent 3 objects per box (the access log of 11-21 and 11-24,
the journal of 11-24: 170 KB and 84 KB), then 5 rotated files each after the forced rotation; second runs sent
nothing. Read back through `sl-web-4`: the access and journal objects of 11-24 equal what `collect.py --print-day`
cuts on the box (1,100 and 586 access lines), and the `next-3101` and `deploy` objects equal the rotated files'
sha256. About 0.3 MB a day for both boxes at 5% of anonymous readers: cents a month.

- **Read one back** (on `sl-web-4`): `/opt/sl-web-logs/ship-logs.sh --relay get sl-web-2 logs/sl-web-2/access/<day>.log.gz | less`.
- **See what tonight's run would send** (on main): `bash infrastructure/web-box/ship-logs-from-main.sh --dry-run sl-web-2`.
- **Set up the relay** (once, on `sl-web-4`, which already has the AWS CLI and `/etc/sl-mongo/s3.env`): copy
  `infrastructure/postgres-selfhost/logs/ship-logs.sh` to `/opt/sl-web-logs/ship-logs.sh` (mode 755).
- **It failed**: the page (`web-box log copy failed`) names the step. `could not list` or `uploading ... on sl-web-4`
  is the bucket or `sl-web-4`; `collect.py on <box> exited` is the box (run `--dry-run`); `no line for yesterday`
  means neither the access log nor the journal wrote a line for a whole day; `logrotate on <box>` means the daily
  rotation did not succeed (`logrotate -d /etc/logrotate.d/sl-web`). The 5-minute check below pages
  `nightly log copy is old` when the last good copy is over 50 h old.

### 5xx and error lines, every 5 minutes

`scripts/audit/web-box-errors.mjs` runs on main every 5 minutes (beside the stop, `web-origin-fallbacks.mjs`, which
counts what the Worker sees). It reads each box over ssh with a fixed probe that reads only the bytes each file
gained since the last run and prints counts, never a line. It pages once when a box crosses the line and once when
it is back under it:

| What | Line | Clears |
|---|---|---|
| 5xx answers in Caddy's access log, last 15 min | 10 or more **and** 5% or more of that box's requests | under 5, or under 2.5% |
| Error events in `next-*.log` (`⨯`, `[onRequestError]`, an unhandled rejection or uncaught exception, a fatal heap error), last 15 min | 10 or more | under 5 |

The source numbers, the boxes' last 24 h on 2026-11-25 18:21 UTC: `sl-web-2` 2,221 requests and 2 5xx, `sl-web-3`
1,640 and 3; the most 5xx in any 15 minutes was 2 and the most requests 484. Error events: 12 on `sl-web-2` and 8 on
`sl-web-3` in all of `next-*.log` since the boxes came up. A page that renders with an error caught inside it
answers 200 and reaches the Worker as a success; this is where it shows.

Test it on purpose, on a box: write lines like Caddy's (`{"ts":<now>,"status":503}`) to
`/var/tmp/sl-errcheck-seed-caddy.jsonl` and lines like Next's (` ⨯ Error: seeded`) to
`/var/tmp/sl-errcheck-seed-next.log`; the next run pages, marked TEST. Remove both; the alarm clears once 15
minutes have passed. Done on `sl-web-2`, 2026-11-25: 30 seeded 503s and 12 error lines paged both alarms, `sl-web-3`
stayed quiet, the next run did not page again.

## Why it is built this way

- **`-H localhost`**, not `127.0.0.1`: with the IP, every proxy rewrite (tenants, `/book/<id>`) became an HTTP proxy from the server to itself (#8374).
- **The build reads no production data.** `GUARD_MODE=build` refuses every socket except loopback. Book routes generate on demand (`generateStaticParams` returns `[]`), so the box needs no data at build time, and pages that do prerender data are never served here.
- **Assets under `/_box`** (trap 1): `SL_ASSET_PREFIX=/_box`, so box pages ask for `/_box/_next/static/*`, which the Worker routes here. A separate asset host would be blocked by the site's CSP (`'self'` only) and need CORS for fonts. Caddy serves those files from `/srv/sl-web/static`, which keeps every build of the last 7 days, so a tab holding the previous release's HTML still finds its chunks.
- **Client identity** (trap 2): the Worker sends `X-SL-Client-IP` / `X-SL-Client-Country`. Caddy turns them into `CF-Connecting-IP` / `CF-IPCountry` and `X-Forwarded-For`, and strips every client-writable identity header. The app reads only those, because `SL_BOX_CLIENT_IDENTITY=cloudflare`.
- **No ISR cache on the box; the edge cache is the Worker's.** A compile-only build marks every route on demand, so book landing pages answer `Cache-Control: private, no-store` and render on every hit (measured: about 22 Mongo round trips and 134 KB each). The box therefore cannot serve a stale page that a `revalidatePath` on Vercel would have cleared (trap 6). Its answers still carry the `CDN-Cache-Control` of `next.config.ts` (the same build), and the Worker caches anonymous box pages at the Cloudflare edge for that time, one copy for both boxes, under a key of its own, cleared by the same purges as the Vercel copy (`workers/web-origin/README.md`, "Edge cache for box pages"). Stage 0 confirms the box sends that header: `curl -sI` a `/book` page through Caddy and read `cdn-cache-control`; without it the Worker stores nothing and every box reader renders.
- **Same commit as production:** the timer builds `origin/release`, which is what Vercel builds (#7008). A build takes about 4–5 minutes here. Until it finishes, the box serves the previous release, as Vercel does during its build. Each box builds on its own, so the two have different Next build ids; the Worker tries the other box when a `/_box` asset 404s. Since #886 each box fetches the private repository with its own read-only deploy key and the timer is on (Releases by deploy key, above).

## Trap 3: the box's own Mongo user (done, #886)

What a reader render writes, measured on the box (2026-11-07, 129 renders: 17 `api_usage` inserts, each process's
`createIndexes` once; nothing else) and in #8374 (the same, plus `analytics_agent_requests` upserts from agent
traffic), is what `slWebBox` allows (Database, above):

| Collection | Write | From |
|---|---|---|
| `api_usage` | `insert`, `createIndex` (idempotent, once per process) | `src/lib/api-usage.ts` |
| `analytics_agent_requests` | `update` with upsert | `src/lib/agent-requests.ts` |
| `bot_reads` | `update` with upsert, `createIndex` (two indexes, once per process) | `src/lib/bot-reads.ts` (#917: a crawler's `/book/*` read, from `src/proxy.ts`) |

Pageviews and events are written by the browser through `/api/track` and `/api/analytics/*`,
which stay on Vercel, so the box needs no write on those collections.

## Needs Derek (#834, from the laptop)

For each of the two boxes (#920; the route Derek chose on #898 replaces the DNS record, Origin CA
certificate and port 443 this list used to ask for):

1. ~~`cloudflared` as a service on the box, holding one tunnel open (outbound only; no port opens)~~
   (done on both, 2026-11-24, #920: "Reached through a Cloudflare Tunnel", above).
2. ~~A Workers VPC service on that tunnel: type `http`, ipv4 `127.0.0.1`, `https_port` 8443 and no
   `http_port`, certificate verification disabled (the hop is loopback on the box). Its id goes in
   the Worker's `wrangler.toml` under that box's binding (`BOX_WEB2`, `BOX_WEB3`)~~ (done on both, #920).
3. ~~`caddy.env` as in Bring-up: `SL_BOX_SITE=<the host in BOX_BINDINGS>:8443`, `SL_BOX_TLS=internal`,
   `SL_BOX_BIND=127.0.0.1 ::1`~~ (done on both). The 443 rule of `firewall.sh` is not needed on this route.

Once:

4. ~~The Mongo user above, and both boxes pointed at our own set with it~~ (done: `webbox`, #886).
5. ~~One `SL_BOX_SECRET`, the same on both boxes (the Worker sends one secret to either)~~ (done: a fresh value on 2026-11-24, #917; the old ones are refused and no log holds either).
6. ~~The Worker deploy and its two secrets (`workers/web-origin/wrangler.toml`) and the Workers plan check~~ (done 2026-11-24: deployed at `PERCENT=0`, stage 0 passed, #834). Still his: the stop's detector on the main box and the first `PERCENT` (`workers/web-origin/README.md`, "Before the first reader").
