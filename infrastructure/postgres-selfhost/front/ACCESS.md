# Who can reach our Postgres, and with what (v3 #967, #978)

**Status (2026-11-26, #976): the HTTPS front is installed on `sl-pg-1` (primary) and `sl-pg-2` (replica), on
loopback only; `sql/owner-role.sql` is applied. The public name `pg-api.sourcelibrary.org` answers through a
Cloudflare Tunnel to `sl-pg-1` (`sl-pg-2`'s tunnel runs with routing off); without a key it gives exactly the answers
under "What anyone on the internet gets", checked through the name on 2026-11-26. Keys are minted
for the five callers and held on main; every caller but `web-preview` is disabled in the caller table until the
access review. No caller uses it. The SQL listener is not installed.** This page is what to read before any caller
is given a key. Test: `front/test/run.sh` (105 HTTP/SQL checks, 95 checks of the installers themselves, parity
16/16). No address, port or key is written here.

Two steps, installed separately:

| Step | Script | Opens to the network | Restarts |
|---|---|---|---|
| **the HTTPS front** | `front/install.sh --dry-run`, then `--apply` | nothing itself: Caddy on 127.0.0.1, for cloudflared | PostgREST and Caddy. **Never Postgres** |
| **the SQL listener** | `front/listener.sh --dry-run`, then `--apply --restart` | Postgres on the public address, to the job boxes only | Postgres (`--restart`) |

`install.sh` never touches `listen_addresses`, `pg_hba`, a firewall or the box login. `listener.sh` refuses to run
while a superuser runs a pg_cron job, while `pg_hba` lets a superuser in over TCP from beyond loopback, or while
`PIPELINE_SOURCES` holds anything but single IPv4 hosts. Both refuse when `ROLE` disagrees with Postgres
(`primary` = not in recovery, `replica` = in recovery; #983), and `install.sh` refuses a missing or short
`jwt.secret` or `authenticator.pw` before it writes anything.

## The two doors

| Door | Who uses it | Reached from | What it lets in |
|---|---|---|---|
| **HTTPS API** (PostgREST behind Caddy, behind a Cloudflare Tunnel) | the website (production, previews, the web boxes), the laptop, box scripts that use supabase-js | anywhere on the internet, but only with a key | `/rest/v1/…` on the `public` schema. Everything else is 404 |
| **SQL listener** (Postgres itself, TLS) | box scripts that use `SUPABASE_DB_URL` | the four job boxes' addresses only (Hetzner firewall, nft table, `pg_hba`) | one login, `sl_pipeline`, one database, password + TLS |

The superuser (`postgres`) has no network login: only on the box, as root. `listener.sh` checks the server's
own `pg_hba` (and its includes) for that before it opens anything.

## The tunnel and the name (#976)

`front/tunnel.sh`, run on main (dry run by default), one remotely-managed tunnel per box, named after the box:

```
front/tunnel.sh --box sl-pg-1 --ip <addr> --name pg-api.sourcelibrary.org --route on  --apply
front/tunnel.sh --box sl-pg-2 --ip <addr> --name pg-api.sourcelibrary.org --route off --apply
```

`--route on`: the tunnel's ingress sends the name to Caddy on the box's loopback (everything else 404), and the name
is a proxied CNAME to that tunnel. `--route off` (the replica): its tunnel runs with a 404-only ingress and the name
never points at it; a write there would fail anyway (read-only transaction). Failover after a promotion: `--route on`
on the new primary (rewrites the CNAME), then `--route off` on the old one. The token for each box goes by pipe to
`/etc/cloudflared/sl-pg.token` (root, 0600) and `cloudflared-sl-pg.service` runs it as a throwaway user, as on the
web boxes. **No rate-limit rule** (decided 2026-11-25, #976); the off switch is the caller table.

The Cloudflare token needs **Account > Cloudflare Tunnel > Edit** (in the dashboard now called *Cloudflare One
Connector: cloudflared > Edit*) and **Zone > DNS > Edit**. The one on main (`/root/.sl-db/cf.env`) has both since
2026-11-26.

**The edge.** Super Bot Fight Mode answers every non-browser client with a managed challenge ("manage definite
bots"), which a server cannot pass, so the name skips SBFM through a host clause on the custom skip rule
"Our own machine clients and machine-facing paths skip Super Bot Fight Mode" (the zone is at its 20-rule limit).
The other custom rules and rate limiting still apply. The tell, if a caller gets HTML instead of JSON: a 403 with
`cf-mitigated: challenge` is the edge, a 401 with JSON is the key check.

The Caddy site matches any Host (`http://:<port>`, `bind 127.0.0.1`): cloudflared passes the public name as Host,
and a site address of `127.0.0.1` matched only `Host: 127.0.0.1`, so a tunnelled request got Caddy's empty 200
and never reached the key check. `checks.mjs` sends a public Host since.

To close: `systemctl disable --now cloudflared-sl-pg` on the box (the name then answers 530), or delete the DNS
record; `front/install.sh --uninstall` removes Caddy's front as well.

## Keys for the HTTPS API

Callers: `web-prod`, `web-preview` (Vercel), `web-box` (the web boxes `sl-web-2`/`sl-web-3`), `laptop`, `pipeline`.
Keys are minted by `front/keys.py` on the box and written to a 600 file that nobody prints:

- **read key** (`SUPABASE_ANON_KEY`, role `anon`): reads what Supabase's anon key reads today, by the same
  row-level policies; a 3 s statement limit; at most 1,000 rows per answer. Every caller has one.
- **write key** (`SUPABASE_SERVICE_ROLE_KEY`, role `service_role`): reads and writes every table in `public`,
  as Supabase's service key does; 120 s limit; 1,000 rows per answer. Every caller **except `web-box`**: the web
  boxes are given only `SUPABASE_URL` and `SUPABASE_ANON_KEY` (`infrastructure/web-box/make-env.mjs`), so their
  file has no write key and the caller table has no `service_role` row for them.

**Expiry: 365 days.** The off switch is the caller table, not the expiry; the expiry only bounds a key copied
somewhere and forgotten while its caller stays enabled. One rotation a year per caller, at a planned hour
(Vercel needs a rebuild, the web boxes a restart of their `sl-web@` processes). `keys.py list` shows what is due.

**Before the first key is handed out**, the functions in `public` must not be owned by a superuser: a
`SECURITY DEFINER` function a key may call runs with its owner's rights, and on our box `postgres` is a superuser
(on Supabase it is not). `listener.sh` moves them to `sl_owner` (`sql/owner-role.sql`); if the front is used
before the listener, run `sql/owner-role.sql` on its own first. `install.sh --dry-run` prints how many there are.
**`keys.py mint` and `rotate` refuse** while any key role may execute a superuser-owned `SECURITY DEFINER` function
in any schema but the catalog's, except `private.check_caller()` (#983; on `sl-pg-1`, 2026-11-26: none).

## Cutting a key off, and how fast

| To cut off | Do | Takes effect |
|---|---|---|
| one caller (its keys) | `keys.py disable <caller>` | its next request (measured: 6 ms after the update), no restart |
| only a caller's write key | `keys.py disable <caller> --role service_role` | next request |
| one leaked key, keep the caller | `keys.py rotate <caller>` then hand out the new file | old key: next request |
| everyone | replace `/etc/sl-postgres/jwt.secret`, restart PostgREST | seconds; every caller needs new keys |
| a box's SQL login | remove its address from `PIPELINE_SOURCES`, re-run `listener.sh --apply`; or change the `sl_pipeline` password | new connections at once; open ones until closed (`pg_terminate_backend`) |
| the whole SQL listener | `listener.sh --uninstall --restart` | at once; the firewall table stays until Postgres has stopped listening |

Every request runs `private.check_caller()` first (cost: 18 µs inside Postgres, +0.4 ms p50 over HTTP on
loopback). The table lives in a schema no key and no box login can read or change; only its owner holds any
right on it, re-revoked at every install, whatever a dump's default privileges say (tested).

## If one key leaks

| Leaked | The holder can | The holder cannot |
|---|---|---|
| a read key (any caller) | read what the public site can already read through the API, including the tables Supabase exposes to anon today (see below); insert where a policy lets anon insert (feedback, comments, crowd validations, quiz answers, donation intentions…) and update feedback rows | write `books`, `pages` or any table without an anon policy; write through a view; run a statement over 3 s; get more than 1,000 rows per request |
| `web-preview` write key | everything a write key does, below | — so previews get their own pair, cut off without touching production |
| any write key | read, change and delete any row of any `public` table, 1,000 rows per answer but any number per `PATCH`/`DELETE` (there is no `safeupdate` for Postgres 17 on PGDG, so a filter-wide delete is possible) | run DDL, reach the caller table, reach `/auth`, `/storage` or any other service, log in over SQL |
| the box login (`SUPABASE_DB_URL`) | only from one of the four boxes (or from the database box itself, over loopback, for `front/owner-psql.sh`): everything the scripts do — read and write every table, DDL, indexes, `REFRESH`, `TRUNCATE`, `DROP`, and **replace any function, trigger or operator in `public`** | from anywhere else: nothing (no `pg_hba` line). For what it can reach through a superuser, see "The box login" below |

The worst case is a write key or the box login: treat both like Supabase's service key today. The mitigation is
the same as now (backups, the way back in CUTOVER.md) plus a cut-off in one command.

## What anyone on the internet gets

Exact answers (tested, `checks.mjs`):

- **401** on `/rest/v1/…` without a key; and for a key signed with another secret, expired (even inside
  PostgREST's 30 s clock skew), without an expiry or with a non-numeric one, from an older generation, with no
  `caller` claim or a `null` one, naming an unknown caller, or naming a role the table does not list for it
  (`authenticated`). Always the same message.
- **403** for a correctly signed key that names a role PostgREST's login cannot switch to (`postgres`): PostgREST
  refuses it before the caller check runs. It still gets nothing.
- **404** on everything else (`/auth/v1`, `/storage/v1`, `/realtime/v1`, `/functions/v1`, `/graphql/v1`, `/`).

There is no anonymous role, no OpenAPI description, no schema listing. The SQL port answers only the listed boxes.
Keys are filtered out of Caddy's and PostgREST's logs, and out of Postgres' own log: PostgREST hands each
request's headers to Postgres as a statement parameter, so `conf/roles.sql` sets `log_parameter_max_length = 0`
for its login (tested with every statement logged). **Never set `log_parameter_max_length` back up for
`authenticator`**, and do not turn `log_statement` up on the box while callers hold keys without knowing that.

## Narrower than Supabase today (deliberately)

Read from Supabase on 2026-11-25 (read-only): six views run with their owner's rights and let the **anon key
update and delete base rows** past the tables' policies (`bph_early_modern`, `bph_works_with_ia`,
`ia_early_modern`, `ia_incunabula`, `latin_incunabula`, `translation_job_progress`), and anon may run
`refresh_index_catalog_works()`. `sql/read-key-hardening.sql` takes those writes away from the read key; reads
stay. No code writes through a view. A view created later gets the write grants back: re-run `install.sh`.

## Same as Supabase today (not changed by this kit)

What the read key may read and insert is decided by the row-level policies that come over in the dump. Anon
can read about 80 relations, including personal ones (`feedback`, `donation_intentions`, `blog_comments`,
`saved_prompts`, `loading_metrics`). Narrowing that is its own change, after the switch.

## The box login: what it can reach, honestly

`sl_pipeline` acts as `sl_owner`, which owns everything `postgres` owned on Supabase: so it can replace any
function, trigger, operator, column default or index expression in `public`. **Whoever then runs that code
with superuser rights hands the box login the superuser.** On Supabase that could not happen (its `postgres` is
not a superuser); on our box it can, by these paths, and this is what closes each:

| Path to superuser | Closed by | Tested |
|---|---|---|
| a pg_cron job run by `postgres` that calls, writes or refreshes something in `public` (the 12 jobs copied from Supabase carry `postgres`) | `sql/superuser-jobs-fix.sql`: the jobs run as `sl_cron` (LOGIN, **no password**, not a superuser, a member of `sl_owner`; needs `cron.use_background_workers = on`). `listener.sh` refuses while `sql/superuser-jobs-check.sql` lists any job run by a superuser, active or not, unless `--accept-superuser-jobs` | reproduced before the fix (the login made itself superuser through a 2 s job); after it, the same attack fails "permission denied" and the job still runs |
| a job that must stay superuser because it cleans pg_cron's own tables (`cron.…`) | left as it is by the fix and listed; the check still FAILs until it is rewritten (`cron.job_run_details` cleanup by `sl_cron` needs a grant) or the reason for `--accept-superuser-jobs` is written on the issue | listed by the check |
| a superuser session resolving an unqualified name to something `sl_owner` put in `public` (shadowing) | the fix sets every superuser's `search_path` to `pg_catalog` | `show search_path` as `postgres` |
| **a human, as `postgres`, running SQL that touches `public`** (a hand `UPDATE`, a `REFRESH` from the CUTOVER window) | not closable by a setting. Triggers, defaults and functions run with the caller's rights. **`SET ROLE sl_owner` is no boundary**: code `sl_owner` wrote runs `RESET ROLE` (or `RESET SESSION AUTHORIZATION`) and is the superuser again, because the session's login is. Do SQL in `public` with `front/owner-psql.sh`: a session whose login is `sl_pipeline` (not a superuser), over loopback, refused if that login is a superuser. `REFRESH`, `VACUUM`, `ANALYZE`, `REINDEX` and `CREATE INDEX` already run as the table's owner, in a restricted context | the escape reproduced with `SET ROLE` and with `SET SESSION AUTHORIZATION`; through `owner-psql.sh` the same trigger is refused (#983) |
| **the kit's own superuser scripts** (#983 item 2, every one listed below) | each is pinned, runs as the owner, or refuses while a box login is open | as listed |
| the logical subscription's apply worker (owned by `postgres`) firing a trigger `sl_owner` marks `ENABLE ALWAYS` | Postgres 16+ applies each change as the table's owner (`run_as_owner = false`, the default). **Keep it false** on the subscription; `listener.sh` refuses otherwise (below) | a `run_as_owner = true` subscription → refused (#983) |
| a superuser-owned `SECURITY DEFINER` function `sl_owner` (or a role it can become) may execute; an event trigger (fires on the login's own DDL); anything in `public` still owned by a superuser (autovacuum, `ANALYZE` and `REFRESH` run as the owner) | `sql/listener-preconditions.sql`, run by `listener.sh` after `owner-role.sql` on either role, **no override**. On `sl-pg-1` 2026-11-26: PASS | each of the four planted → refused, naming it (#983) |

Every statement the kit runs as the superuser that reads or changes `public` (#983 item 2; catalog-only queries,
`pgbackrest`, `setval` and `cron.*` updates are not listed, they run no code from `public`):

| Script | What it runs in `public` as the superuser | Now |
|---|---|---|
| `backup/restore-drill.sh full` (by hand, on a box that is not serving) | `count(*)` of `page_translations` in the restored copy | **pinned**: `sql/plain-count.sql` reads it only if it is a plain table (locked by oid, `search_path` `pg_catalog`); a view there is refused unread |
| `live-copy/equality.py` (before the switch) | counts and row samples of every replicated table | **as the owner** through `front/owner-psql.sh` when the box login is installed; otherwise the superuser only while `sql/box-login-closed.sql` says closed |
| `live-copy/post-copy.sh` | the held post-data (triggers, policies, FKs, grants), the HNSW builds, `REFRESH` of the 10 matviews | **refuses while a box login is open** (`sql/box-login-closed.sql`): it needs the superuser, so the login is closed for its duration |
| `live-copy/fresh-schema.sh`, `restore/post-data.sh` (a re-copy or a restore) | the whole schema and its post-data | **refuses while a box login is open**, as above. The guard sees whether a login is open *now*, not where the code came from: a dump taken after the login was misused replays what it planted (a `CHECK`, a domain check, a trigger) as the superuser. Restore from a dump taken before; `fresh-schema.sh` dumps Supabase, which the login never reached |
| `backup/backup.sh`, `alarms/check.sh`, `live-copy/guard.sh`, `logs/` | catalog and statistics views only | nothing to change |
| `scripts/migration/materialize-sl-progress-and-tune-cron.mjs` (by hand) | creates a matview and **schedules pg_cron jobs as the superuser** | a job it adds runs as `postgres` until `sql/superuser-jobs-fix.sql` is run again; run `sql/superuser-jobs-check.sql` after it |

Until `superuser-jobs-check.sql` passes on `sl-pg-1`, the box login is **superuser-equivalent**; `listener.sh`
says so when overridden. What the login itself cannot do (tested): `ALTER ROLE` (itself or another),
`cron.alter_job`, `CREATE EXTENSION` for one not yet installed (`build-census.mjs`'s `IF NOT EXISTS pg_trgm` is
fine once pg_trgm is installed), `ALTER SYSTEM`, `COPY` from a server file (`COPY … FROM STDIN` works), create
roles, databases, schemas or publications, end other roles' sessions, read the caller table, or schedule
`pg_cron` jobs (`scripts/migration/materialize-sl-progress-and-tune-cron.mjs` is the one script that does; run it
as the superuser on the box, and run `superuser-jobs-check.sql` after).

Uninstalling the listener drops `sl_pipeline` only. `sl_owner` (no login, not a superuser) keeps what it owns:
nothing a box made is handed to the superuser.

## What keeps the SQL port closed

In order: the Hetzner firewall (outside the box; set by the install job); nft table `inet sl_pg_listener` (drops
every source not listed, at a priority before ufw); `pg_hba` (only `sl_pipeline`, only from the listed hosts,
TLS + SCRAM). `listener.sh` loads the table, reads it back, starts its unit, reads it back again, and only then
writes `pg_hba` and the listen address; any failure stops it with nothing opened (tested with `nft` failing and
with `nft` loading nothing). The Postgres unit `Requires=` the firewall unit, so Postgres does not start without
the table. If another tool flushes the whole rule set (`nft flush ruleset`, a restart of `nftables.service`),
a 30 s timer loads the table again (tested in a network namespace); during those seconds `pg_hba` and the
Hetzner firewall still hold.

Passwords (`sl_pipeline`, `authenticator`) are set from a SCRAM verifier computed on the box
(`conf/scram-verifier.py`) and sent on psql's stdin with statement logging off: never on a command line, never
in the server log or `pg_stat_statements` (tested with every statement logged).
