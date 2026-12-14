# Previews on our own box (#1988, piece 2 of #1986)

A preview is how a developer, a job or Derek sees a change before it is released. Until now Vercel built them. This
folder builds the same `preview/**` branches on one of our boxes and serves them, to staff only, behind Cloudflare
Access, so the Vercel plan can go (#1986). **The interface does not change:** label a PR `preview`, or run
`npm run preview` from a branch. Both push a `preview/<name>` branch; the box watches those.

```
label `preview` ─► preview-label.yml pushes preview/pr-<n> ─┐
npm run preview ─► git push preview/<branch> ───────────────┤
                                                           ▼
   sl-web-4: sl-preview-build (every minute) fetches preview/** with the box's read-only deploy key,
             builds what changed (npm ci + compile-only next build, as slpreview, under the write guard),
             starts sl-preview@<slug> (next start, its own port), writes the routes, reaps the old
                                                           │
staff browser ─► Cloudflare Access (staff emails) ─► tunnel sl-preview (access.required) ─► cloudflared on sl-web-4
               ─► sl-preview-proxy (Caddy, 127.0.0.1:8450; 403 without an Access token) ─► the picked preview's port
```

**The address.** `https://preview.sourcelibrary.org/_preview/<slug>` picks a preview for your browser (a cookie,
7 days) and sends you to `/`; `/_preview/<slug>/some/path` sends you to that path. Every later request on
`preview.sourcelibrary.org` is that preview, so links inside it work. `/_preview/` lists every preview with its branch,
commit, state and build time. The slug of `preview/pr-123` is `pr-123`; of `preview/feat-x` it is `feat-x`
(`preview-url.mjs`, the same function as `builder.sh`'s `slug`). The PR comment and `npm run preview` print it.

**What a preview can do.** A preview is code nobody has reviewed yet, so it gets walls, not trust:
- it reads production through a read-only login (`previewbox`: `find` on the reader collections, no write at all;
  `previewbox-user.js`), so it cannot write production. It can read, and with the public internet open could copy
  out, everything that role reads (below);
- it holds no paid key (no model key, so it cannot spend) and no provenance key (its text goes unmarked);
- the slice's address filter closes the private network the box shares with the database, except the database
  members themselves (`sl-preview.slice`); the public internet stays open (npm needs it);
- its server code never sees a staff member's cookies, the Access token or an Authorization header (the proxy strips
  them; the site's session cookie is set for `.sourcelibrary.org`, so the browser does send it here), and it cannot
  set a cookie in the browser (the proxy drops its `Set-Cookie`). The Access cookie is HttpOnly;
- the write guard is loaded too and refuses Mongo writes and outside hosts, but it lives inside Node, so it is a
  second wall for honest code, not a wall against a branch that means harm.

So: **no sign-in, no admin, no saving** (those need writes and cookies), no question-search re-ranking, unmarked
text, and a page that reads a collection outside the reader list (the `people` layer: likes, notebooks) degrades as
it does on a reader box. A preview is for what an anonymous reader sees. The reader collections it can read include
a few operational ones (`system_config`, `jobs`, `prompts`, `api_usage`, `analytics_salts`): the same list the
reader boxes read (#1609).

**What is new against Vercel previews: the same site.** Vercel previews ran on `*.vercel.app`, another site. A box
preview runs on a `sourcelibrary.org` name, so its *browser* code is same-site with production: a staff member's
production cookies ride along on GET requests it makes to sourcelibrary.org (an image or script tag, a navigation),
and script can write a cookie for `.sourcelibrary.org` with `document.cookie`. The Content Security Policy the proxy
adds (`connect-src`, `form-action`, `frame-src` 'self') stops fetches, form posts and frames to production, not those
two. The authors are the people who can push to this repository, whose code reaches production by merge anyway; the
way to close it fully is a name on another domain (a decision with a cost, #1988). Any account on the box (the CI
runners' `gha` among them) can also reach a preview on its loopback port; it serves only what an anonymous reader sees.
The other way round, previews and builds can reach every loopback listener on the box (the slice allows
`localhost`); the restore test's database there requires a login. A build has no disk quota: a runaway branch can
fill the disk the restore test and the runners share until its 25-minute timeout (open on #1988 before bring-up).

## Files

| File | What |
|---|---|
| `builder.sh` | `/usr/local/bin/sl-preview-build`: one pass (fetch `preview/**`, reap, build what changed, routes and index); `--seed`, `--status`, `--reap <slug>`, `--slug <branch>` |
| `preview-url.mjs` | The slug and address of a branch's preview; `--announce` for `npm run preview` |
| `Caddyfile` | The preview proxy: Access-header check, `/_preview/<slug>` cookie switch, the list, `import routes.caddy` |
| `sl-preview-build.service`, `.timer` | The builder, every minute, in `sl-preview.slice`; reads the repository with `/srv/sl-web/.ssh/id_ed25519` |
| `sl-preview@.service` | One preview's `next start -p <its port> -H localhost`, as `slpreview`, 3 GB cap |
| `sl-preview.slice` | Every preview process and build: 14 GB, 8 CPUs, and the address filter (private network closed but for the database members) |
| `sl-preview-proxy.service` | Caddy of its own (the reader box's Caddy is not touched), reloaded through a socket |
| `cloudflared-sl-preview.service` | The tunnel's connector: dials out, opens no port; token as a systemd credential |
| `previewbox-user.js` | The read-only login: role `slPreviewBox` (find on the reader collections read from users.js's generated list) and user `previewbox`, pinned like `webbox`. On its own, so creating it does not also apply users.js (and #1609's narrowing of `slWebBox`) |
| `make-env.mjs` | `/etc/sl-preview/env` from main: runs `../web-box/make-env.mjs` (same allowlist and reader-policy checks) and changes only the login (`previewbox`), the guard's writes (none), the origin and assets |
| `setup.sh` | Once per box, after `../web-box/setup.sh`: user, folders, units; starts the proxy and the timer; `--seed` |
| `edge.sh` | On main, with a Cloudflare token that can: Access application and policy FIRST, then tunnel and ingress (`access.required`), connector, and last the DNS name; `--check`, `--undo` |

Tests: `tests/unit/preview-box-builder.test.ts` (builder against a fake box and a local origin; the slug in bash and
JavaScript; the role and the env).

## Why it is built this way

- **A poller on the box, not a GitHub workflow.** Both ways to ask for a preview already end in a push to
  `preview/**`, so watching those refs keeps the interface exactly as it is. The box needs no inbound path and no
  GitHub token that can write: it reads with the read-only deploy key it already holds for releases. The
  self-hosted runners cannot keep a server running after their job, and triggering the box from one would need a
  key into it. The cost is up to a minute of latency, and the box cannot post on the PR; `preview-label.yml` posts
  the address when the label goes on (the address is known in advance) and the page itself says "building" until
  the build is live.
- **sl-web-4.** The CI, previews and restore-test box (not a held-ready web box, #2154): in Falkenstein beside the database (private network, so the login can be pinned
  like `webbox`), idle (load ~0.1, disk 15%), and not a reader box. It also runs two CI runners and the Mongo restore
  test, so everything here runs in `sl-preview.slice` (14 GB of its 32). When sl-web-4 is needed for readers, move
  previews with `setup.sh` on another box and `edge.sh --box <name> --apply` (the tunnel moves with the token).
- **One name.** The zone's free certificate covers `*.sourcelibrary.org`, one level only; `pr-12.preview.sourcelibrary.org`
  would need Advanced Certificate Manager, $10 a month. So one name and a cookie. The routes also match a Host of
  `<slug>.preview.sourcelibrary.org`; with that certificate, `edge.sh --wildcard --apply` gives every preview its own
  name with no other change. Cost: one preview per browser at a time (a second tab picks the same one).
- **Compile-only build.** As the reader boxes: no prerender, so the build reads no production data and cannot be
  stopped by it; every page renders on demand. 62–83 s from push-seen to live on gex45 (measured twice 2026-12-08, empty npm
  cache); expect more on sl-web-4's ARM cores.
- **Two users, and root's folders stay root's.** The builder (root) fetches with the deploy key; a build runs as
  `slpbuild` in a fresh folder root made for it, from `git archive` output, with a clean environment; when it ends
  every `slpbuild` process is killed and the folder is handed to `slpreview`, which the previews run as. Root reads
  and writes only in root's folders (state, logs, routes), so a build cannot plant a symlink where root writes, read
  a running preview's environment (another user), or touch a live preview. The runtime env file is root's 0600 and
  reaches a preview through systemd.
- **Two locks on the door.** cloudflared checks the Access token itself (`access.required` with the application's
  audience), so even an Access application deleted by mistake leaves the box closed; Caddy refuses any request with
  no `Cf-Access-Jwt-Assertion`. `edge.sh` creates the name last and stops before it unless the application, its
  policy and the ingress read back as written.
- **Reaping.** A preview goes when its branch goes (a PR closes or loses the label: `preview-label.yml` deletes
  `preview/pr-<n>`), when it was not rebuilt for 7 days, or when it is the least recently built beyond 6. A reaped
  preview is not rebuilt until its branch moves. `--seed` at setup marks the branches that already exist (Vercel's
  leftovers) as seen, so only new pushes build.

## Bring-up

Order matters: nothing is reachable from outside until step 4, and step 4 puts Access in front before the name exists.
**Steps 1, 2 and 4 are Derek's word** (#1988): a new database login; a box that builds unreviewed branches as a root
timer on the database network; a new Access application, tunnel and public name. Step 3 and 5 follow from them.

1. **The login.** On a member, write `/etc/sl-mongo/previewbox.pw` (`openssl rand -hex 24`, mode 600) and run
   `previewbox-user.js` as its header says (NOT users.js, which would also apply the #1609 narrowing of the reader
   boxes' role). Proof from sl-web-4: a `books` read answers; an insert into `api_usage` and a read of `users` are
   refused (code 13).
2. **The box.** From main: `scp -r infrastructure/preview-box infrastructure/web-box root@sl-web-4:/root/` and
   `ssh root@sl-web-4 bash /root/preview-box/setup.sh`. It stops if the web-box setup or the deploy key is missing.
   From here previews build (and are not started: no env).
3. **The env and the database's addresses.** On main, as the reader boxes' (`../web-box/README.md`, "Database"),
   with the previewbox password: `PREVIEW_MONGODB_URI=… GUARD_MONGO_HOSTS=… <reader-policy values> node
   --env-file=.env.production.local infrastructure/preview-box/make-env.mjs | ssh root@sl-web-4 'install -m 0600
   /dev/stdin /etc/sl-preview/env'`. Then the slice drop-in that lets previews reach the members (and nothing else
   private): `printf '[Slice]\nIPAddressAllow=%s\n' "<members' private addresses, space-separated>" | ssh root@sl-web-4
   'mkdir -p /etc/systemd/system/sl-preview.slice.d && cat > /etc/systemd/system/sl-preview.slice.d/db.conf &&
   systemctl daemon-reload'`. If the Postgres address in `SUPABASE_URL` is private, add it there too. The next pass
   rebuilds and starts what was built. Proof: as `slpreview`, a connection to a private address that is not a member
   fails, and a `/book/<id>` page through the proxy answers 200.
4. **The edge.** On main, with a token that has Access: Apps and Policies Edit, Access: Organizations Read,
   cloudflared Edit and DNS Edit (`--cf-env`): `bash infrastructure/preview-box/edge.sh --emails-file
   ~/sourcelibrary-ops/security/preview-access-emails.txt` (dry run), then `--apply`, then `--check`.
5. **Announce.** `gh variable set BOX_PREVIEWS --body 1` on the repository: the `preview` label's comment and
   `npm run preview` start naming the box address.

**Undo:** `gh variable delete BOX_PREVIEWS`; `edge.sh --undo` (name, connector, tunnel, Access application); on the
box `systemctl disable --now sl-preview-build.timer sl-preview-proxy` and `sl-preview@*`; the login: on a member, as
admin against the primary, `db.getSiblingDB('admin').dropUser('previewbox')` and `dropRole('slPreviewBox')`, then
remove `/etc/sl-mongo/previewbox.pw` (removing the file alone does not revoke the login). Nothing here touches the
reader box's units, Caddy or tunnels, or Vercel's previews.

**Who can start a build:** anyone who can push a `preview/**` branch to this repository (the label workflow runs for
same-repository pull requests only). That is the same set of people whose branches Vercel built.

## Operating

- **What is there:** `sl-preview-build --status` on the box, or `/_preview/` in a browser.
- **A build failed:** its address shows the end of the build log; the full log is `/srv/sl-preview/log/build-<slug>.log`.
  It is not retried until the branch moves (push again, or `--reap <slug>` and push).
- **Builder log:** `/srv/sl-preview/log/builder.log`; a preview's server: `/srv/sl-preview/log/<slug>.log`.
- **Staff sign-in:** One-time PIN (an emailed code) is the only login method on this app (`allowed_idps`, with
  `auto_redirect_to_identity`). The account's other provider, "Cloudflare", cannot prove an email, and offering it
  shows staff an "expired" page. `edge.sh --apply` does not set this yet: after `--undo` and a re-apply, set it again.
- **Agents and scripts:** the Access service token `sl-preview-agents` (expires 2027-12-09) is let in by the policy
  "Preview agents (service token)" and opens this app only. It is on main in `/root/.sl-db/preview-service-token.env`
  (root, 600). Send it as two headers and keep the cookie jar, because `/_preview/<slug>` picks the preview by cookie:
  `set -a; . /root/.sl-db/preview-service-token.env; set +a;`
  `curl -b j -c j -L -H "CF-Access-Client-Id: $PREVIEW_CF_ACCESS_CLIENT_ID" -H "CF-Access-Client-Secret: $PREVIEW_CF_ACCESS_CLIENT_SECRET" https://preview.sourcelibrary.org/_preview/<slug>/book/<slug>`.
  Headless browsers send the same two headers (Playwright `extraHTTPHeaders`). Never print the secret or put it in a
  URL. Revoke it at Zero Trust → Access controls → Service credentials. To renew it, create a new token through the API
  with the account token in `cf.env`; the dashboard shows the secret on screen.
- **Turning Vercel previews off** (`vercel.json` `"preview/**": false`) is a later PR, after a week of box previews
  in use (#1988).
