# Cutover: production from Supabase to our Postgres (v3 #632 stage 2, #943)

**Status: THE SWITCH RAN on 2026-11-28, 13:05 to 13:33 UTC. Production reads and writes our Postgres since
13:13 UTC. What was done, step by step, the way back and what is still owed: the report on #943 (comment of
2026-11-28 13:38 UTC). The text below is the runbook as written before the day; where the report differs, the
report is what happened.**

**Status before the day: "Staying current" steps 1 to 5 ran on 2026-11-25 (job pg-live-copy-969, #969): the subscription is
copying, watched by a guard and finished by a detached script; how, and what to do when it stops, is in
[`live-copy/README.md`](live-copy/README.md). Nothing else in this file has been run.** It was written on 2026-11-24 by job pg-switch-prep-943
on l7a, from the code on `main` (005adaea6), the kit in this directory, the stage 1 and replica reports on #632,
and read-only queries against Supabase. Nothing was written on Supabase, `sl-pg-1`, `sl-pg-2`, Vercel or any box.
The shape follows `infrastructure/mongo-selfhost/CUTOVER.md`, the Atlas runbook that ran on 2026-11-24.

Two things are not built and must be, each with its own go (DECISION lines on #943): the **subscription** that
keeps `sl-pg-1` current ("Staying current"), and the **public HTTPS front** for PostgREST plus a **SQL
listener** for the boxes ("How callers reach our Postgres"). Until both exist, the window below cannot start.

No address, password, key or connection string appears here, and none may be pasted into an issue. Boxes are
named, never addressed. Secrets live on the boxes (`/etc/sl-postgres/`) and on main (`/root/.sl-pg/`, to be
made: the mirror of `/root/.sl-db/`).

## What moves and what stays

- **Moves:** the `public` schema of the Supabase database (89 tables, 10 materialized views, 206 functions,
  106 policies, 20 sequences, 12 pg_cron jobs), served by PostgREST on `sl-pg-1` (primary) and `sl-pg-2`
  (streaming copy). Source Library code uses **only Postgres and PostgREST**: no Auth, Storage, Realtime, Edge
  Functions, Vault or Management API (checked by `git grep` 2026-11-24; `SUPABASE_ACCESS_TOKEN` is in the env
  files and no code reads it).
- **Stays on Supabase, and keeps Supabase alive:** three other apps live in the same Supabase project and are
  not in this repo: Albert (`albert_*`, 12 tables, role `albert_app`, writes up to about 2026-11-05),
  SmartPaper (`sp_*`, and a Storage bucket of 217 objects, 48 MB, newest 2026-10-06), and YAM (`yam_flags`,
  `yam_sightings`, role `yam_marks`). Supabase Auth holds 3 users (last sign-in 2026-11-04). They use Auth and
  Storage, which our box does not offer, so **Supabase cannot be cancelled after the switch** until those apps
  have an owner and a plan. What the switch can save at once is the "Large" compute add-on (about $111 of the
  $221.94 September invoice): after the month, step the project down to the smallest compute that the other
  three apps need. Their tables are copied too (they are in `public`), but nothing points them at our copy.

## The callers, and the value each one gets

Counts from `git grep` on 2026-11-24 (`main` 005adaea6). "Reads/writes" is what the code does there.

| Where the Supabase values live | Callers | Reads / writes | Value after the switch | Fixed address? | Who |
|---|---|---|---|---|---|
| **Vercel production and preview**: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (read in `src/lib/supabase.ts`; no `NEXT_PUBLIC_SUPABASE_*`, so no browser ever calls Supabase and CORS does not matter) | 87 files in `src/` | both. Writes: `volunteer_ratings`, `donation_intentions`, `gemini_usage`, `bph_works`, `bph_works_revisions`, `bph_works_pending_changes`, `books_catalog`, `library_catalog_records`, `page_translations` (withdrawn vectors). Reads: the catalogue and USTC tables, n-grams, every embeddings RPC (`match_semantic`, `match_pages_in_books`, `match_pages_in_scope`, `match_semantic_untranslated`, `match_page_texts*`, `match_site_pages*`, `search_page_texts`, `get_coverage_stats`, `get_translation_census`, `search_translation_census`, `bph_catalogue_worklist`), `dashboard_usage` and the other matviews | URL = our HTTPS name; two keys **per environment** minted on main (`web-prod`, `web-preview`), see "Keys" | **no** (key only) | [laptop] or [main] |
| Vercel **development** (what `vercel env pull` hands a laptop) | — | both | `laptop` keys | no | [laptop] |
| **Web boxes** `sl-web-2`, `sl-web-3`: `/etc/sl-web/env` (written by `infrastructure/web-box/make-env.mjs`, which passes only `SUPABASE_URL` and `SUPABASE_ANON_KEY`), read by the `sl-web@3101..3104` processes at start | the site's server code (the same `src/` as Vercel) | read | `web-box`: URL + a read key only (no write key is minted for it) | no (key only) | [main] (`make-env.mjs` piped to each box, then a rolling restart) |
| main `/root/sourcelibrary/.env.production.local`: the three above plus `SUPABASE_DB_URL` (SQL, port 6543 of Supabase's dedicated pooler) | 21 of 61 cron lines (`pipeline-orchestrator` ×6, `translate-worker`, `enrich-worker` [SQL], `batch-collector`, `sync-worker`, `paid-vs-got`, `spend-daily`, `ntfy-morning-digest`, `model-usage-snapshot`, `clip-index-integrity`, `embed-site-pages` [SQL], `rebuild-human-read-count-5048` [SQL], `catalog-csv-snapshot`, `daily-digest`, `siku-translate-lane`), workers, `claude -p` jobs | both | `pipeline` keys + `pipeline` SQL URL | yes, pinned | [main] |
| gex45 `.env.production.local` | 4 of 43 cron lines: `backup-supabase.sh` [SQL, the weekly dump], `pipeline-now-push`, `work-board-push`, `auto-pull` | read (the backup reads everything) | `pipeline`; `backup-supabase.sh` **off** after one last dump (step "Afterwards"): pgBackRest replaces it | yes | [laptop] or `box.sh gex45 start` |
| l7a `.env.production.local` | 9 of 24 cron lines in the repo, plus 4 live lines **not in the repo**: `/data/vector-search/app/sync-delta.mjs` three times (every 30 min; `--reconcile` two-hourly; 03:40 `--hash`) and `freshness-check.mjs` (:10, :40), all SQL through `SUPABASE_DB_URL`; `book-map-weekly` reads `book_embeddings` (~230 MB a run) | read | `pipeline` | yes | `box.sh l7a start` |
| l7a `vector-search.service` (`/etc/vector-search.env`) | holds only `VECTOR_SEARCH_*`, no Supabase value (read 2026-11-24) | — | nothing to change | — | — |
| cloudlayer `.env.production.local` | 5 of 19 cron lines (through `scripts/lib/`) | both | `pipeline` | yes | `box.sh cloudlayer start` |
| GitHub Actions | none: no workflow names a `SUPABASE_*` or `DATABASE_URL` secret, and the repo has no such secret | — | — | — | — |
| Laptop: every checkout's `.env.production.local` / `.env.local`, LaunchAgents, keychain | not checkable from l7a | both | `laptop` keys and a `laptop` SQL URL (or none: SQL from the laptop is rare) | no | [laptop] |
| Scripts reading aliases: `SUPABASE_KEY`, `SUPABASE_SERVICE_KEY`, `PGHOST`/`PGPASSWORD`, `DATABASE_URL`, `LOCAL_PG_URL`, `PG_URL` | a few hand-run scripts | | none of these names is set in l7a's env file (2026-11-24); they fall back to the main names | — | — |
| **Pinned to Supabase in code** (ignore the env): 20 files with `const SUPABASE_URL = 'https://<ref>.supabase.co'`; 52 more have it only as an `||` fallback (harmless once the env is set, `src/lib/supabase.ts` included) | **one is on cron:** `scripts/workers/pipeline-orchestrator.mjs:709` (inline metadata verification reads `ustc_enrichments`/`ustc_editions` with `SUPABASE_ANON_KEY`). After the switch it sends our key to Supabase, gets 401, and its lookups fail quietly | read | fix before the day: read `process.env.SUPABASE_URL` (a one-line PR of its own) | — | before the day 6 |
| Other hard-coded hosts | `scripts/migration/add-index-catalog-author-held.mjs:28` and `add-books-catalog-translation-rung.mjs:68` (Supabase pooler host); `scripts/backfill-clip-embeddings.mjs:78` and `scripts/migration/backfill-supabase-analytics.mjs:297` (host fallback) | hand-run migrations | do not run them after the switch until they read the env | — | — |
| **People** with the Supabase values on their own machine (outside authors, anyone who ran `vercel env pull`) | not checkable | | told before the day: after the switch their Supabase writes are not carried over (unless the reverse path below is on), and keys of their own come later | — | Derek |
| Albert, SmartPaper, YAM | not in this repo | | **stay on Supabase**, untouched | — | — |

Totals: 87 Vercel files; 335 script files reach Supabase directly (204 of them write; 143 with the service key,
118 by SQL, 58 with the anon key), 1,390 through `scripts/lib/`; **43 cron lines** on four boxes (21 main,
4 gex45, 13 l7a, 5 cloudlayer); 0 GitHub workflows.

`SUPABASE_ACCESS_TOKEN` (Management API) is left as it is: nothing reads it.

## How callers reach our Postgres (built as a kit, not installed: `front/`, #967)

**Built and tested on a scratch database on l7a, 2026-11-25; reviewed (PR #972) and fixed (#978)**
(`front/test/run.sh`: 103 HTTP/SQL checks, 61 checks that run the installers themselves, parity 16/16). Two
separate steps: **`front/install.sh`** installs the HTTPS front alone (`front/Caddyfile`, PostgREST's config,
`front/sql/callers.sql`, `front/sql/read-key-hardening.sql`; restarts PostgREST and Caddy, never Postgres) and
**`front/listener.sh`** installs the SQL listener (`front/sql/owner-role.sql`, `front/sql/box-role.sql`, TLS, the
nft table and its units, `pg_hba`, the listen address; refuses while `front/sql/superuser-jobs-check.sql` finds a
pg_cron job run by a superuser: fix with `front/sql/superuser-jobs-fix.sql`). Both `--dry-run` by default,
`--apply`, `--uninstall`. Keys: `front/keys.py`. Who can reach what, and what a leaked key or the box login can
do: **`front/ACCESS.md`**. The front is installed on `sl-pg-1`/`sl-pg-2` (#976, loopback, dark). Not done: the
tunnel and its name (`front/tunnel.sh`, needs a token with Tunnel rights), the listener, the Hetzner firewall rule,
Vercel settings. The text below is the design it implements; where they differ, the kit
and ACCESS.md win.

What the kit has today: Postgres 17 on `127.0.0.1` and the private network (`pg_hba.conf` allows only
replication there), PostgREST 16.6 on `127.0.0.1:3010` (`db-pool = 20`, no `db-max-rows`, OpenAPI on,
`db-schemas = public,graphql_public`, `db-anon-role = anon`), `conf/roles.sql` (bare `NOLOGIN` stubs for
`anon`, `authenticated`, `service_role`, `authenticator`), and `bench/postgrest-parity.mjs`, which passed
14/14 supabase-js shapes on 2026-11-20 through a throwaway proxy that stripped `/rest/v1`, with JWT keys.
Nothing outside the box can reach either service.

### 1. A public HTTPS name for PostgREST (Vercel, the laptop)

- **Name and certificate:** a new name in our Cloudflare zone (chosen on the day; not written here), reached
  through a **Cloudflare Tunnel** (`cloudflared` on `sl-pg-1` and `sl-pg-2`), as the web boxes are (#920): no
  open port, Cloudflare's edge certificate, the origin leg inside the tunnel. Two tunnel connectors, one per
  box, with the replica's route disabled until a failover (PostgREST on the replica answers reads only; a
  write there fails with `cannot execute ... in a read-only transaction`).
- **The front on a failover (v3 #1179).** On `sl-pg-2` `postgrest.service` stays disabled and stopped while it is
  the standby (Caddy and its tunnel run, and answer 502 for `/rest/v1/` with a key). What enables it is the failover
  step in README "Replica and failover": on the promoted box `systemctl enable --now sl-pg-backup.timer postgrest`.
  Enabling it is also what arms the `front-down` page there (`alarms/check.sh` watches the front only where
  `postgrest.service` is enabled); then the public name's route moves to that box's tunnel. The way back disables
  it again on the box that becomes the standby. Since #1179 the unit has `Wants=` on Postgres, not `Requires=`, so a
  Postgres stop and start on the serving box no longer leaves PostgREST stopped.
- **The SQL listener on a failover (v3 #1166, #1269).** The listener is installed on `sl-pg-1` only. `sl-pg-2`
  has the `sl_pipeline` role (it streams with everything else), but none of the rest: no `sl_pipeline.pw`, no
  `PIPELINE_SOURCES` or `DB_HOST` in its `front.env`, no listen address, `pg_hba` line or nft table, and no
  Hetzner rule for 5432 (`sl-pg-1-sql-listener` is applied to `sl-pg-1` alone). Read 2026-11-27. So after a
  promotion every job box's SQL scripts fail to connect until these run, in order:
  1. On `sl-pg-2` as root: `/etc/sl-postgres/sl_pipeline.pw` (600) must hold the **same** password as on
     `sl-pg-1`. That copy is "Before the day" step 3b. Without it, `listener.sh --apply` generates a new password
     and sets it, and the URL every box holds stops working.
  2. `PIPELINE_SOURCES` (the same four addresses) and `DB_HOST` (`sl-pg-2`'s public address) in
     `/etc/sl-postgres/front.env` on `sl-pg-2`, then `cd /opt/sl-postgres/src/postgres-selfhost && ROLE=primary bash
     front/listener.sh --dry-run`, then `--apply --restart`. The `superuser-jobs` check runs again here. The
     replica holds the primary's `cron.job` and passed it on 2026-11-26, but read it.
  3. On main, apply the `sl-pg-1-sql-listener` firewall to `sl-pg-2` as well (Hetzner API, `apply_to_resources`).
  4. On each job box, the host in `SUPABASE_DB_URL` becomes `sl-pg-2`'s address. The password stays the same. Write
     a new `pipeline.env` on main from `/etc/sl-postgres/pipeline-db.url` on `sl-pg-2`, then pipe it to each box
     as in window step 5.
  **Check:** the proof from #1166 from each box (`sl_pipeline sl_owner f`, TLS 1.3). Until step 4, PostgREST
  callers are already back (front failover above), and SQL scripts fail with a connection timeout.
- **A small proxy in front of PostgREST on each box** (Caddy or nginx on localhost, between `cloudflared` and
  `:3010`), because supabase-js calls `<url>/rest/v1/<table>`:
  - strip `/rest/v1`; answer **404** for `/auth/v1`, `/storage/v1`, `/realtime/v1`, `/functions/v1`,
    `/graphql/v1` and everything else;
  - refuse (401) any request without an `Authorization: Bearer` header. supabase-js always sends one.
- **Keys:** the keys on l7a today are Supabase's new format (`sb_publishable_…`, `sb_secret_…`): Supabase's
  gateway swaps them for a JWT, and our PostgREST verifies **only JWTs**. So the values must change: mint HS256
  JWTs signed with `/etc/sl-postgres/jwt.secret` (`role` = `anon` or `service_role`) and put them in
  `SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY`. supabase-js 2.119 then sends `Bearer <jwt>`, which is what
  the parity test used. (Vercel's current key format was not read: see "Not checked".)
- **One pair of keys per caller**, each carrying a `caller` claim (`web-prod`, `web-preview`, `laptop`,
  `pipeline`, and one per person later). PostgREST's `db-pre-request` calls a function that reads
  `request.jwt.claims ->> 'caller'` and raises unless that caller is enabled in a small table
  (`private.api_callers`, not exposed). Cutting one caller off is one `update`, not a secret rotation; rotating
  `jwt.secret` cuts everyone. Preview gets its own pair so it can be turned off without touching production.
- **No anonymous role:** remove `db-anon-role`. Every legitimate call carries a JWT, so a request without one
  should fail, not run as `anon`.
- **Limits to match Supabase**, because the code relies on them:
  - `db-max-rows = 1000`. Supabase answers at most 1,000 rows (`books_catalog?select=id` → `content-range
    0-999/*`, read 2026-11-24), and code paginates on that. Without it a careless select returns ~600 K rows.
  - Role settings, read from Supabase 2026-11-24 and **not** in `roles.sql`: `anon` `statement_timeout = 3s`,
    `authenticated` 8 s, `authenticator` `statement_timeout = 120s`, `lock_timeout = 8s`,
    `session_preload_libraries = supautils, safeupdate`. The 3 s on `anon` is load-bearing: the search code
    falls back when it fires (`.claude/docs/embeddings.md`). Add the three `ALTER ROLE … SET` to `roles.sql`.
    `safeupdate` (refuses `UPDATE`/`DELETE` without `WHERE`) needs the `pg-safeupdate` extension built for 17;
    whether a PGDG package exists was not checked. `supautils` is Supabase-only and is not needed.
  - `openapi-mode = disabled`; `db-schemas = public` only.
  - `db-pool`: Supabase's PostgREST held 27 connections on 2026-11-24; set 40 (our `max_connections` is 200).
  - Cloudflare closes a request after 100 s, so any RPC between 100 and 120 s answers 524 where Supabase
    finished it. None is known; watch for 524 in the first week.
  - ~~A Cloudflare rate-limit rule per client address~~: not made (#976, Derek 2026-11-25). The off switch for a
    leaked key is the caller table (`keys.py disable`).
- **Before the day: measure from Vercel's region**, as the Mongo move did: a scratch Vercel project calls the
  new name with the `web-preview` keys (the parity shapes plus the stage 1 search set) and reports p50/p90
  against Supabase. Delete the project after.

### 2. A SQL listener for the boxes

118 scripts and l7a's sync-delta speak SQL through `SUPABASE_DB_URL` (`scripts/lib/pg-client.mjs`). main,
gex45, l7a and cloudlayer are not on `sl-pg-1`'s private network. So, as the Mongo set's pinned listener does:

- Postgres on the public interface, a port of our choosing, **Hetzner firewall open only to the four box
  addresses**, `pg_hba.conf` `hostssl … scram-sha-256` for those four addresses and the `pipeline` role only.
- TLS: `pg-client.mjs` forces TLS (`rejectUnauthorized: false`), so the listener must offer it; Debian's
  snakeoil certificate is enough for that client, a real one is better.
- A login role `sl_pipeline`. On Supabase the scripts sign in as `postgres`, which owns every table; on ours
  `postgres` is a superuser and must not be handed out. Reassign ownership of `public` objects to a `NOLOGIN`
  `sl_owner` and make `sl_pipeline` a member, so migrations keep working without superuser.
- `SUPABASE_DB_URL` keeps its name. `supabaseDbUrl()`'s `:6543 → :5432` swap does nothing to our URL.

## Staying current: logical replication from Supabase (default on #632)

**Ran 2026-11-25 (#969).** Scripts: [`live-copy/`](live-copy/README.md). Where the day differed from the text
below, the text below now says so, marked *(2026-11-25)*.

Read from Supabase on 2026-11-24 (read-only): Postgres 17.6, `wal_level = logical`, `max_slot_wal_keep_size =
3072 MB`, `max_replication_slots = 10`, `max_wal_senders = 10`, `wal_sender_timeout = 60s`. No slots exist; the
only publications are Supabase's own `supabase_realtime*`. The `postgres` user has `REPLICATION`, is not a
superuser, owns all 89 `public` tables, and is a member of `pg_create_subscription`. *(2026-11-25)* `statement_timeout`
is **120 s for every role without its own setting, `postgres` included**: it comes from Supabase's configuration
file, not from `rolconfig` (which holds only `search_path` for `postgres`). A table copy runs as one `COPY`
statement, so the subscription's connection string carries `options='-c statement_timeout=0'`, or every table
bigger than two minutes of copying would be cancelled and restarted (billed each time). 89 tables have RLS
enabled, none forced (so the owner reads every row). The database host has an IPv6 address only; the direct
port 5432 accepts the replication protocol from l7a (`IDENTIFY_SYSTEM` answered). The `SUPABASE_DB_URL` on the
boxes points at port 6543 (a transaction-mode pooler that cannot carry replication): use 5432 direct.

**What it writes on Supabase:** two publications and, through `CREATE SUBSCRIPTION`, one replication slot (plus
up to two short-lived table-sync slots during the copy). Nothing else: no table, no row, no setting.

### Why two publications

`FOR ALL TABLES` and `FOR TABLES IN SCHEMA` need a superuser, so the tables are listed. 85 `public` tables have a
primary key. Four have none and default replica identity: `gemini_usage_archive` (1.4 GB, 5.8 M rows, insert-only
from the monthly job), `ustc_distinct_works`, `translation_census_matches`, `author_aliases` (0 writes ever). In a
publication that publishes `UPDATE`/`DELETE`, an `UPDATE` or `DELETE` on such a table **fails on Supabase** for
the app that issued it. So they go in a second publication that publishes inserts only.

### Steps (each a go on its own: nothing here is run yet)

1. **On `sl-pg-1`: a fresh schema to copy into.** The 11-18 restore cannot be used as the base: a logical slot
   cannot start at a past dump's point, and its rows would collide with the copy. So:
   - stop PostgREST and the alarm checks that read tables; leave pg_cron off (`launch_active_jobs = off`);
   - re-dump the **schema only** from Supabase (`pg_dump --schema-only`, over 5432 direct, a read; pg_dump **17**,
     so from `sl-pg-1`: main's is 16 and refuses a 17 server), replay it
     with `restore/pre-fixups.sql` first, into a new database: the pre-data section plus **primary keys and
     unique constraints only**. The rest of post-data (every other index, the foreign keys, triggers, policies,
     the two HNSW indexes) waits until after the copy (`split-restore.py` already keeps post-data apart in
     `post.sql`; the keys are taken out of it by hand). This also takes care of the
     schema drift since 11-18 (`api_keys`, 24 policies, RLS on 26 tables).
     *(2026-11-25)* `live-copy/fresh-schema.sh` does this step. Two things a schema-only dump leaves out, both
     handled there or after the copy: **pg_cron's jobs** (`cron.job` is extension configuration, dumped only with
     data; the 12 are copied across inactive with their ids) and the **materialized views' contents** (created
     `WITH NO DATA`; `post-copy.sh` refreshes them). 14 expected errors, all `supabase_vault`.
   - subscriber settings: `max_logical_replication_workers = 6`, `max_sync_workers_per_subscription = 2`
     (`max_worker_processes = 24` is enough). `wal_level = replica` is fine on a subscriber.
2. **On Supabase (the one write), as `postgres` over 5432 direct:**
   ```sql
   DO $$
   DECLARE pk text; nopk text;
   BEGIN
     SELECT string_agg(format('%I.%I', n.nspname, c.relname), ', ' ORDER BY c.relname) INTO pk
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'
        AND EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.oid AND i.indisprimary);
     SELECT string_agg(format('%I.%I', n.nspname, c.relname), ', ' ORDER BY c.relname) INTO nopk
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'
        AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.oid AND i.indisprimary);
     EXECUTE 'CREATE PUBLICATION sl_move_pk FOR TABLE ' || pk;
     EXECUTE 'CREATE PUBLICATION sl_move_nopk FOR TABLE ' || nopk || ' WITH (publish = ''insert'')';
   END $$;
   SELECT pubname, count(*) FROM pg_publication_tables WHERE pubname LIKE 'sl_move%' GROUP BY 1;  -- 85, 4
   ```
   A table created on Supabase after this is **not** in either publication: no schema change on Supabase from
   here to the switch (`scripts/migration/*` frozen; tell the other sessions). If one is needed, `ALTER
   PUBLICATION … ADD TABLE` on Supabase and create the table on ours first, then `ALTER SUBSCRIPTION … REFRESH
   PUBLICATION`.
3. **Freeze bulk rewriters during the copy.** Each table's copy keeps its own slot open until that table has
   caught up, and Supabase's 3 GB cap applies to every slot. Normal writing is 0.376 GB/h (average since
   2026-04-20) to 0.444 GB/h (150 s sampled 2026-11-24 23:12Z), so the cap is about **6.8 h** of ordinary WAL.
   A bulk rewrite can fill it in minutes: `ngram_series` has had 159 M row writes since April (52 M updates),
   `pages` 27 M, `page_translations` 21 M. Do not run `build-ngrams`, `embed-gemini --full`, big backfills
   (#594-style) or `VACUUM FULL` on Supabase while the copy runs. Run them before or after.
4. **On `sl-pg-1`: the subscription**, with the connection string piped from main into psql's stdin
   (`live-copy/create-subscription.sh`; *(2026-11-25)* not a file: the password then exists only in
   `pg_subscription.subconninfo`). **The session must log nothing:** `sl-pg-1` has `log_min_duration_statement =
   2000`, and a `CREATE SUBSCRIPTION` that takes two seconds (it creates a slot on Supabase) would be written to
   the server log with its password; so `log_statement`, `log_min_duration_statement`, `log_min_error_statement`
   and `pg_stat_statements.track_utility` are switched off for that session first.
   ```sql
   CREATE SUBSCRIPTION sl_from_supabase
     CONNECTION :'supabase_direct'          -- 5432 direct, sslmode=require, user postgres
     PUBLICATION sl_move_pk, sl_move_nopk
     WITH (copy_data = true, binary = true, streaming = on, origin = none, disable_on_error = false);
   ```
   `binary = true` sends `vector`/`halfvec` in pgvector's binary form (smaller, no text parsing: the 11-20
   restore was bound by parsing vector text on one core). `origin = none` is there for the way back (it lets a
   reverse subscription run at the same time without looping). Generated columns (`bph_works` `*_norm`,
   `books_catalog.sort_title`, `translation_catalogs` `*_lower`, `translation_catalog_ustc_links.combined_score`)
   are not sent; the subscriber computes them. Triggers on 7 tables do not fire for applied rows (replica role),
   which is what we want: the row is already final.
   **Check:** `select srsubstate, count(*) from pg_subscription_rel group by 1` moves from `i`/`d` to `r` for all
   89 tables; `pg_stat_subscription_stats.sync_error_count = 0`.
5. **The copy, and its cost.** About 150 GB of heap (`page_translations` 48 GB, `ngram_series` 44 GB, `pages`
   38 GB, `clip_embeddings` 3.3 GB, the rest small), two tables at a time. *(2026-11-25)* Measured: 145 GB of
   table data (`pg_table_size`: `page_translations` 52 GB, `ngram_series` 47 GB, `pages` 40 GB). Received at about
   1.1 GB a minute in total; `page_translations` alone grew 440 MB a minute (binary copy), so about 2 h for it.
   The first ten small tables were `r` within a minute. A table-copy slot starts about 57 MB behind (the WAL
   between its snapshot and the first read), not at zero. It is Supabase egress: about 150 GB, against the plan's included egress (this month's usage was not
   read; see "Not checked"); if all of it were billed at $0.09/GB, about $14.
6. **After every table is `r`: the indexes, on `sl-pg-1` only.** Run the held-back `post.sql` (every other index,
   the foreign keys, triggers and policies), then the HNSW indexes (*(2026-11-25)* **eight**, not two: besides the
   two on `page_translations`, `artwork_embeddings`, `book_embeddings`, `gallery_text_embeddings`, `page_concepts`,
   `page_texts` and `site_pages` have one each; `live-copy/split-post.py` sends every `USING hnsw` to
   `hnsw.sql`). The two big
   indexes with `maintenance_work_mem = 45GB`: measured on `sl-pg-1` 2026-11-21, `idx_pt_embedding_hnsw`
   **14 min 42 s** (33 GB, 8.68 M vectors, peak 52.5 GB) and the untranslated partial 4 min 46 s; all of
   post-data 29 min 52 s. Use `CREATE INDEX CONCURRENTLY` for the big ones so the apply worker is not blocked
   on `page_translations` (a plain build blocks it for 15 min, which holds about 0.1 GB on Supabase's slot:
   harmless either way). Then `ANALYZE` (without it `count: 'planned'` answers 416, README "ANALYZE trap").
   **This is how the copy avoids building the page-vector index on a 32 GB box:** it is built once, on the
   64 GB `sl-pg-1`; `sl-pg-2` is then rebuilt physically by `replica/make-replica.sh` (delta restore 169 s on
   2026-11-22), which copies index pages and never builds one. A 32 GB box needed 16 h or more (2026-11-20).
   *(2026-11-25)* The held post-data had **one** error, and it is expected: `translation_jobs_user_id_fkey`
   references `auth.users`, which is not published (no `auth` table is), so the one `translation_jobs` row with a
   `user_id` fails it on ours. It was created `NOT VALID` (#968): the definition matches Supabase's, existing rows
   are not checked, and applied rows never fire foreign keys. Every other table matched Supabase's per-table
   count of indexes, constraints by type, triggers, policies, RLS and grants; 353 indexes, 206 functions, 14
   views, 10 materialized views, 20 sequences on each side.
7. **Backups, then `sl-pg-2`** *(order corrected 2026-11-25)*. `replica/make-replica.sh` restores the bucket's
   **latest backup** and replays WAL from it, so take the new full first: before it, the latest backup is the old
   database's. `backup/backup.sh full` took 4 min 17 s (190.7 GB, 101.8 GB in the bucket, `20261125-111026F`).
   `sl-pg-2` had in fact followed physically through the drop, the copy and the index builds (0 bytes behind when
   checked); the rebuild from the new full was a `--delta` restore of 112 s, streaming 5 s after start. Its
   physical slot on `sl-pg-1` is capped at 40 GB. The 11-18 copy's backups expire on their own: with
   `repo1-retention-full=2`, the first Sunday full after the hand-run one (29 Nov) removes the 11-21 full, its
   differentials and their WAL. Until then they can only restore the database we dropped.
8. **Equal?** `live-copy/equality.py` on `sl-pg-1` ("Before the day" 2).

### Lag: how it is measured and alarmed (alarm built 2026-11-25, #969)

On Supabase (the publisher), read-only:
```sql
SELECT slot_name, active, wal_status, pg_size_pretty(safe_wal_size) AS left_before_cap,
       pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), confirmed_flush_lsn)) AS behind
  FROM pg_replication_slots WHERE slot_name LIKE 'sl_from_supabase%' OR slot_name LIKE 'pg_%_sync_%';
```
On `sl-pg-1` (the subscriber):
```sql
SELECT subname, received_lsn, latest_end_lsn, now() - latest_end_time AS since_last_report FROM pg_stat_subscription;
SELECT subname, apply_error_count, sync_error_count FROM pg_stat_subscription_stats;
```
The `logical-lag` check in `alarms/check.sh` on `sl-pg-1` (it reads Supabase through the subscription's own
connection string, `live-copy/pub-psql.py`; the query is read-only on Supabase) pages when `behind` passes **1 GB** (a third of the cap,
about 2 h of ordinary writing), page at high priority at **2 GB** or when `wal_status` is `unreserved`, and
page when `wal_status = 'lost'` or when `apply_error_count` rises or `since_last_report` passes 10 minutes. Each
pages once and on clearing, as the other checks do.

**What a stall does.** A subscription that stops (box down, network, an apply error looping) keeps the slot,
and Supabase keeps WAL for it. At 3 GB Supabase **invalidates the slot** (`wal_status = lost`): Supabase's disk
is safe, the other apps notice nothing, and our copy is broken. The repair is a fresh copy: drop the
subscription (`ALTER SUBSCRIPTION … DISABLE; ALTER SUBSCRIPTION … SET (slot_name = NONE); DROP SUBSCRIPTION`,
then drop the dead slot on Supabase with `pg_drop_replication_slot`), truncate, and repeat steps 4 to 6: another
~150 GB of egress and another index build. An apply error (a row that conflicts) stops progress and shows in
the log and `apply_error_count`; fix the row on ours, or `ALTER SUBSCRIPTION … SKIP (lsn = …)`.

**The network leg.** Supabase's database host answers on IPv6 only. `sl-pg-1` therefore needs IPv6 egress
(Hetzner gives every server a /64; not checked from l7a). If it has none, Supabase's IPv4 add-on is the
alternative (a recurring cost: its own decision). Supabase's pooler cannot carry replication.

## Before the day

1. **[main]** Subscription running, every table `r`, indexes built and `ANALYZE`d, `sl-pg-2` rebuilt from it and
   streaming, a fresh full backup, the `logical-lag` alarm installed and shown firing (`ALARM_TEST`).
   **Check:** `behind` under 100 MB for 24 h, through the 03:00–04:10 pg_cron hour on Supabase and the evening peak.
   *(2026-11-25)* `live-copy/behind-daily.sh` on main (05:10 UTC, 26–28 Nov, then it removes its own crontab
   line) comments on #968 with the highest `behind` of the guard's 10-minute samples, the hours over 100 MB and
   how many samples it had: a sample missing while our Postgres is down is a gap, not a zero.
2. **[sl-pg-1] Counts and a sample equal.** `python3 -I live-copy/equality.py` (read only on Supabase, through
   the subscription's connection). For every published table: `count(*)` on both sides started together, re-read
   while they differ; a hash per key (`md5(t::text)`, compared key by key, so collation cannot matter) of 1,000
   keys drawn on ours **and** 1,000 drawn on Supabase. Generated columns are in `t::text`, so they are compared
   too. *(2026-11-25)* A table over 5 GB on Supabase (`ngram_series`, `page_translations`, `pages`) gets
   Supabase's planner estimate instead of a scan, and the estimate does **not** answer: `ngram_series` read
   49.7 M against our exact 52.2 M, because Supabase's counters for it are stale (`n_live_tup` unchanged since
   July through 106 M counted inserts). The keys drawn on Supabase (`TABLESAMPLE SYSTEM`, a few MB of pages) are
   what shows nothing is missing on ours: a 1 % hole shows as about 10 of 1,000. First run: 89 of 89 equal, 7.5 min.
   **Not equal and not a row:** our database sorts text `C.UTF-8`, Supabase `en_US.UTF-8`, so the same `ORDER BY
   title` gives a different list (#991); decide before the day.
3. **[main] The front and the listener installed**, as two steps (`front/`, #967, #978). The front:
   `front/install.sh --dry-run`, then `--apply` (no Postgres restart). The listener: on `sl-pg-1`, read
   `front/sql/superuser-jobs-check.sql`'s output; if it FAILs, set `cron.use_background_workers = on`, restart,
   run `front/sql/superuser-jobs-fix.sql` and check again (until it passes, the box login is superuser-equivalent:
   ACCESS.md); then `front/listener.sh --dry-run`, then `--apply --restart`. No key is handed out before
   `sql/owner-role.sql` has run (the listener runs it). With `roles.sql` carrying the role timeouts,
   `db-max-rows = 1000`, `db-pre-request` and the caller table; the parity test (`bench/postgrest-parity.mjs`)
   run **through the public name** with the `web-preview` keys: 14/14. A request with no key → 401; `/auth/v1/…`
   → 404; `anon` write refused; a `select` of 5,000 rows returns 1,000.
   **3b. `sl-pg-2` ready to take the SQL listener** (v3 #1166, #1269). Copy `/etc/sl-postgres/sl_pipeline.pw` from
   `sl-pg-1` to `sl-pg-2` by an ssh pipe from main (`install -m 600 /dev/stdin …`). Compare the two by
   `sha256sum` and print neither value. Nothing reads the file on a standby. It is there so that a failover keeps
   the password every job box holds ("The SQL listener on a failover" above). **Check:** the two hashes are equal.
4. **[main] Keys and URLs built** on main in `/root/.sl-pg/cutover/` (600): `web-prod.env`, `web-preview.env`,
   `web-box.env`, `laptop.env`, `pipeline.env` (each: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and except `web-box`
   `SUPABASE_SERVICE_ROLE_KEY`; for `pipeline`/`laptop` `SUPABASE_DB_URL`). Save the current values: `grep ^SUPABASE_ .env.production.local >
   /root/.sl-pg/cutover/supabase.env` (600). That file is the way back.
5. **[main] Measured from Vercel's region** (the scratch project in "How callers reach"), p90 no worse than
   Supabase's on the search set.
6. **PRs merged before the day:** `pipeline-orchestrator.mjs:709` reads `process.env.SUPABASE_URL`; the two
   hard-coded pooler hosts read the env (or are marked do-not-run).
7. **Laptop inventory [laptop]:** `grep -l '^SUPABASE_' ~/*/.env* ~/*/*/.env*`, `grep -ls supabase
   ~/Library/LaunchAgents/*.plist`, secret-lover entries whose name starts `SUPABASE`.
8. **Tell the people** in the callers table (and the owners of Albert, SmartPaper and YAM that nothing changes
   for them, and that their tables on Supabase remain theirs).
9. **The evening before:** no merge to `main` after the 19:00 UTC release (`gh workflow disable auto-merge.yml`),
   as in the Mongo runbook, so the window's Vercel build is a plain redeploy and the 07:00 release has nothing
   to ship. Know what the entities interlock says (`scripts/audit/entities-sweep-active.mjs`): the
   `enrich-worker --agy` lane at :35 keeps it busy most mornings (Mongo runbook, Before the day 6).

## The window

Record each step's UTC time in `/root/.sl-pg/cutover/log.txt`. Readers should not notice; bulk writers pause
for about 20 minutes (steps 2 to 6).

1. **[main] T_switch.** `date -u +%FT%TZ > /root/.sl-pg/cutover/T_switch`.
2. **Pause bulk writers on every box.** `infrastructure/mongo-selfhost/cutover/writers.sh pause` on main, gex45,
   l7a, cloudlayer pauses every cron line that can write a database (it already covers the Supabase lines that
   also write Mongo; check that the 43 lines in the callers table are among those it comments, and add l7a's four
   `/data/vector-search` lines by hand: they are not under `scripts/`). TERM the workers it lists. The laptop's
   agents [laptop]. **Check, on Supabase** (read-only): `select usename, application_name, count(*) from
   pg_stat_activity where datname = current_database() and usename = 'postgres' group by 1, 2` shows only our
   own session and the subscription's walsender; and `n_tup_ins + n_tup_upd + n_tup_del` on `pages`,
   `page_translations`, `ngram_series`, `entities`, `books_catalog` (read twice, 60 s apart) does not move.
   Vercel still writes (`gemini_usage`, `volunteer_ratings`, `bph_works*`); that is expected. *Back:* `writers.sh
   resume`.
3. **Drain and line up.** On Supabase: `behind` = 0 bytes for the subscription's slot. Then **sequences** (not
   replicated): on Supabase `select schemaname, sequencename, last_value from pg_sequences where schemaname =
   'public'` (20 rows); on ours `select setval(format('%I.%I', s, n), coalesce(v, 1) + 100000)` for each. The
   margin of 100,000 covers what old Vercel deployments may still insert on Supabase in the next two days
   (step 6), so their ids, carried over by the subscription, cannot collide with ours. **Check:** each sequence
   on ours is ahead of `max(id)` of its table on both sides. *Back:* resume, nothing moved.
4. **Matviews and pg_cron on ours.** As the owner, never as the superuser (ACCESS.md, "The box login":
   `front/owner-psql.sh`, a session whose login is not a superuser; `SET ROLE sl_owner` under `sudo -u postgres
   psql` is no boundary, #983. Without the box login installed nobody else can change `public`, and the superuser
   may run it, naming tables in full), `REFRESH MATERIALIZED VIEW public.<name>` for each of the 10 (`coverage_stats_mv`,
   `dashboard_usage`, `entity_heatmap`, `entity_type_distribution`, `explore_stats`, `mv_index_catalog_works`,
   `pipeline_velocity`, `sl_progress_mv`, `top_entities_by_era`, `translation_census_by_language`): they are not
   replicated, and the copy has them empty or old. Then the 12 pg_cron jobs on: `update cron.job set active =
   true where jobid in (1,2,3,4,5,6,7,8,9,14,15,16)` (after `superuser-jobs-fix.sql` they run as `sl_cron`; `superuser-jobs-check.sql` PASS) and remove `cron.launch_active_jobs = off`, reload. (Their
   deletes of 90/30-day analytics rows also run on Supabase; a replicated delete of a row already gone is skipped.)
   **Check:** `select jobid, status, start_time from cron.job_run_details order by start_time desc limit 5` shows
   `pipeline_velocity` (every 5 min) succeeding. Start PostgREST.
   **Then enable the callers' keys.** On `sl-pg-1`, `python3 front/keys.py enable <caller>` for `web-prod`,
   `web-preview`, `web-box`, `laptop` and `pipeline`, then `keys.py list`. Every caller is disabled until this
   step: 0 of 9 keys were enabled on 2026-11-27. A disabled key gets `401 key not accepted`, and the site does not
   show that as an error. It shows an empty library with status 200 (#1269). **Check:** with each env file
   from main, a `books_catalog?select=id&limit=1` through the public name returns 200 and one row (send the key
   as a curl config on stdin, never as an argument).
5. **Switch the non-Vercel callers.** On each box: `cp .env.production.local .env.production.local.pre-pg`, replace
   the four `SUPABASE_*` lines from `pipeline.env` (by pipe, never on screen). l7a: nothing to restart
   (vector-search holds no Supabase value); its `sync-delta` reads the file at each start. Laptop files from
   `laptop.env`, and Vercel's **development** values [laptop]. **Check from each box:** `node
   --env-file=.env.production.local -e` a supabase-js `select id from books_catalog limit 1` and a `pg-client`
   `select inet_server_addr() is not null, current_user` both answer from ours (`current_user` = `sl_owner`: `sl_pipeline` signs in and every session acts as `sl_owner`).
   *Back:* restore `.pre-pg`.
6. **Switch Vercel, writers still paused.** Set production and preview to `web-prod.env` / `web-preview.env`. An
   env change reaches readers only with a **new build**: if `release` = `main`, `npx vercel inspect
   sourcelibrary.org`, then `npx vercel redeploy <that deployment>`; otherwise `gh workflow run release.yml -f
   reason="Postgres cutover #943" -f force=true`. The entities interlock must be clear first. After Ready: the
   Cloudflare purge and `/api/deploy-warm` (`deploy-and-caching.md`); a redeploy does not run them.
   **The web boxes too:** they serve readers from the same code and read `/etc/sl-web/env` only at start. On
   main, `make-env.mjs` with `SUPABASE_URL`/`SUPABASE_ANON_KEY` from `web-box.env`, piped to `sl-web-2` and
   `sl-web-3` (`install -m 0640 -g slweb /dev/stdin /etc/sl-web/env`, as `web-box/make-env.mjs` says), keep the
   old file as `env.pre-pg`; then on each box restart `sl-web@3101` … `sl-web@3104` **one at a time**, each
   answering before the next (the rolling loop in `web-box/deploy.sh`). Until restarted, a process keeps
   reading Supabase. *Back:* `env.pre-pg`, the same rolling restart.
   **The old deployments keep their old settings.** Vercel's skew protection on this project is 172,800 s (two
   days, read 2026-11-24): clients holding a page built before the switch keep being routed to the deployment
   that built it, and that deployment still has the Supabase values. After the Atlas switch of 2026-11-24, all
   four pre-switch deployments still answered requests 15 hours later, and 161 rows landed on Atlas only (#346,
   comment 7146949774). So for **two days** after this step some production requests still read and write
   Supabase. That is why the subscription stays on (it carries those writes to ours) and the sequences have a
   margin. Earliest moment no old deployment answers: the creation time of the last pre-switch deployment plus
   the window (`npx vercel api "/v6/deployments?projectId=sourcelibrary-v2&target=production&limit=6"`). To cut
   them off sooner, set the skew-protection threshold (Project Settings → Advanced) to the new build.
   **Check:** `vercel inspect` names a deployment created after the env change, Ready; a reader page, a search, a
   BPH catalogue edit and a volunteer rating on production. **A status code is not enough here.** With a wrong,
   missing or disabled key, every reader page still answers 200 (#1269): `/library` lists 0 books, the
   homepage's catalogue shelves are empty, a book page loses its BPH record and its holder strip, and search
   answers without its book lane (`partial: true`). Only `/api/books/browse`, `/api/search?year=…` and page-level
   `/api/search/semantic` (when the vector service does not answer it) return 500. No watcher pages on any of this: `web-box-errors` does not count the
   `[catalog] list failed:` lines, and the Worker's stop counts a 200 as served. So check the CONTENT: `/library`
   on production (a fresh `?_c=` query) and, on each web box after its restart, `curl -s -H 'Host:
   sourcelibrary.org' http://127.0.0.1:<port>/library` on each of 3101–3104. Each must list books: a count of
   `/book/` links over 0 (on 2026-11-27 the same code with the right key returned 48 books on page 1 out of 71,550).
   Also, on each box, `grep -c 'list failed\|query failed' /srv/sl-web/log/next-*.log`
   must not rise after the restart; on ours, `select max(created_at) from gemini_usage`
   moves; PostgREST's log on `sl-pg-1` shows `web-prod` calls; no 5xx at the Cloudflare edge for the name.
   *Back:* the saved values, rebuild the same way (5 to 6 min).
7. **Resume bulk writers.** `writers.sh resume` on each box; relaunch what was TERMed. **Check:** on ours,
   `n_tup_upd` of `pages`/`page_translations` moves within 15 minutes, and on Supabase it does **not** (other than
   what the old Vercel deployments write, which shows on Vercel-written tables only).
8. **Reverse on, if the way back is wanted lossless** (DECISION on #943; see "The way back"). Otherwise skip.

## Stop rule

The window ends by **06:45 UTC**, before the 07:00 release. Go back at the first row that holds; do not debug
inside the window.

| At | Go back if | How |
|---|---|---|
| Before step 1 | a Before the day row is not checked; `behind` > 100 MB; the alarm is not installed; the parity test through the public name is not 14/14 | do not start |
| Step 2 | a writer to `pages`/`page_translations` cannot be stopped in 5 minutes | `writers.sh resume` |
| Step 3 | `behind` is not 0 within 10 minutes of the pause | resume; nothing moved |
| Step 4 | a matview refresh fails, or a pg_cron job fails twice | resume; ours is not serving yet. Turn the jobs off again |
| Step 5 | a box's check fails and is not fixed in 5 minutes | put back every `.pre-pg`; resume |
| Step 6 | the build is not Ready by **06:20**; a reader page, search, edit or rating fails; `/library` lists 0 books on production or on any web box (a 200 is not a pass); edge 5xx | Vercel back to the saved values, rebuilt; boxes back to `.pre-pg`; resume. The subscription is still on, so ours keeps following Supabase and nothing is lost: writes the switched boxes made on ours in steps 5–6 are the only ones at risk (writers were paused, so few) |
| After step 7 | anything | there is no deadline: use the way back at a calm hour |

## The way back (any time in the month)

Supabase is untouched apart from the two publications and the slot. What a way back loses depends on one choice
made before the day:

- **(R1) Reverse replication, lossless (recommended if the month must have a way back).** On `sl-pg-1`: `CREATE
  PUBLICATION sl_back FOR TABLE <the same 85>` and `… <the same 4> WITH (publish = 'insert')`. On Supabase (a
  second write there; `postgres` is a member of `pg_create_subscription`, read 2026-11-24): `CREATE SUBSCRIPTION
  sl_to_supabase CONNECTION '<ours>' PUBLICATION sl_back WITH (copy_data = false, origin = none, binary = true)`
  at window step 8. `origin = none` on both subscriptions is Postgres 16+'s way to run both directions without
  looping: each side forwards only what was written on it. Needs: Supabase to reach `sl-pg-1`'s replication
  port over the internet (a TLS listener open to Supabase's egress, which Supabase does not publish as fixed
  addresses: open to all with a replication-only role and a long password, or the IPv4 add-on's address), a
  replication slot on `sl-pg-1` capped by our own `max_slot_wal_keep_size`. Conflict: a row written on both sides
  in the same seconds ends with whichever arrived last; rare once Vercel and the boxes are on ours.
- **(R2) No reverse.** Going back loses every write made on ours after the switch, except what a hand copy
  carries (`updated_at`/`created_at` after T_switch on the write tables). Fine in the first hours; after a week
  it is not a way back.

The way back, with R1 on:
1. Pause bulk writers. 2. Boxes back to `.pre-pg`; laptop and Vercel development to `supabase.env`.
3. Vercel back to the saved values and rebuilt (purge, warm). 4. On ours `behind` of `sl_to_supabase`'s slot = 0;
counts equal on both sides. 5. On ours: pg_cron jobs off (Supabase's own are still on). 6. Drop `sl_to_supabase`
on Supabase; the forward subscription `sl_from_supabase` (if still there) keeps ours current for another try.
7. Resume writers. **Check:** on Supabase `n_tup_upd` of `pages` moves; reader page, sign-in, search.

## Afterwards

- **Two days after step 6** (the skew window): the crawler and Vercel-written rows stop arriving on Supabase
  (`select max(created_at) from gemini_usage` and `analytics_events` on Supabase stop at about the switch,
  other than what R1 copies back). Then `DROP SUBSCRIPTION sl_from_supabase` on ours (it drops its slot on
  Supabase) and `DROP PUBLICATION sl_move_pk, sl_move_nopk` on Supabase, unless the way back needs the forward
  direction kept. **A disabled subscription still holds its slot, and the slot still holds WAL up to the 3 GB cap:
  drop it, do not just disable it.**
- **Stray callers, daily for the month:** on Supabase, `pg_stat_activity` grouped by `usename`,
  `application_name` and `client_addr` (only `supabase_admin`, Supabase's own PostgREST `authenticator`, the
  R1 subscription and the other apps' roles should appear; a `postgres` session that is not ours is a script
  still on the old `SUPABASE_DB_URL`); and for the SL write tables, rows on Supabase newer than T_switch that are
  not on ours (by primary key, last 24 h; with R1 on, compare the other way too). PostgREST traffic to Supabase
  cannot be told apart by caller from SQL: Supabase's API log in the dashboard (Derek) shows it by key. Comment
  on #943 with the result each day.
- **The pg_cron jobs** run on ours (12, check `cron.job_run_details` daily the first week). The same jobs keep
  running on Supabase; harmless (they refresh and delete on a database nobody reads) and they are the other apps'
  only concern if they share those tables (they do not).
- **Schema drift:** compare `pg_dump --schema-only` of both sides once more (functions, policies, grants), then
  freeze Supabase's `public` schema for good. *(2026-11-27, #1176)* Two function bodies differ **on purpose**, on
  ours only: `match_clip_text` sets `ivfflat.probes` 4 and `match_semantic_untranslated` sets `hnsw.ef_search` 1000
  (Supabase: 1 and 400), so that our rebuilt indexes recall as well as Supabase's (#1147). Not drift; do not copy
  Supabase's bodies over them. File and way back: `scripts/migration/pg-search-settings-1176.sql` / `.rollback.sql`.
- **gex45 `backup-supabase.sh`:** one last dump after the switch (the record of Supabase's final state), then its
  cron line off: pgBackRest on `sl-pg-1` is the backup. Its restic snapshots stay. *(2026-12-02, #943)* The cron
  line is off (gex45, 15:57Z; `/root/backups/crontab-20261202T155721Z.before-supabase-dump-off`). The 2 Dec cron run
  failed first: the box's `SUPABASE_DB_URL` is ours since the switch, and `sl_pipeline` cannot read `auth` and nine
  other schemas, so a whole-database `pg_dump` stops at once. The last dump was started by hand at 15:57Z against
  Supabase's address from the kept `.env.production.local.pre-pg-20261128` (`/root/jobs/last-supabase-dump-943/run.sh`
  on gex45). **It finished OK on 2026-12-03 03:26Z:** restic snapshot `9ae37b37` (tag `supabase`), taken 15:57Z to
  18:24Z, and the script's restore rehearsal passed (137 tables, 98,982,085 rows, 213.6 GB, no problems; result on
  #943). That snapshot is the record of Supabase's final state; six `supabase` snapshots are kept (29 Oct to 2 Dec)
  and nothing prunes them now. Do not point this script at our Postgres: its login is not a backup role.
- **Shrink:** after a fresh full backup, replace `sl-pg-1` (64 GB) with a 32 GB box made by `make-replica.sh`,
  promote it, give `sl-pg-1` back (about $290 a month, #632 replica report of 2026-11-22). Only after the month:
  any later fresh `copy_data` needs the 64 GB box for the HNSW again.
- **Supabase:** after the month, drop the compute add-on to what Albert, SmartPaper and YAM need, and revoke the
  `sb_secret_`/`sb_publishable_` keys Source Library used, if they are not the ones those apps use (not checked).
- **The "tables left on Supabase" (2026-12-11, #943):** `bph_works*`, `feedback`, `api_keys`, `translation_jobs`,
  the ISTC/USTC/catalogue tables and the other small tables that the 2026-12-04 drop left on Supabase were
  **already served from ours since 13:13Z on 28 Nov.** They were in the switch (the `sl_move_*` publications listed
  them), and every SL caller reaches them through `SUPABASE_URL` / `SUPABASE_DB_URL`, which name ours. What stayed
  on Supabase is a copy frozen at 4 Dec 00:28Z (the subscription drop). Checked row by row over PostgREST, 45 tables:
  no primary key exists on Supabase that is missing on ours; ours has the newer rows (`bph_works` 29,914 vs 29,902,
  `bph_works_revisions` 20,274 vs 20,248, newest revision on ours 10 Dec, on Supabase 26 Nov; `volunteer_ratings`
  973 vs 491). The rows that differ are later edits on ours (9 of 12 `bph_works` rows have a newer revision
  on ours, the other 3 are `sl_book_id` links from the sync cron; 2 `translation_catalogs` rows were set to
  `partial` by `ft-search/recheck-credits.mjs`), or the same float printed to fewer digits (`match_validations`).
  The scripts and `src/lib/supabase.ts` that still had the Supabase project's address as a constant or as a
  fallback now fall back to `https://pg-api.sourcelibrary.org` (the bare constants only ever failed: they sent
  ours' key to Supabase). Scripts that open SQL to a fixed host now require `PGHOST` instead. Left as they are:
  `scripts/_archived/`, the decoy `scripts/migration/verify-pages-archive.mjs`, and docs that describe history.
- **Docs:** `.claude/docs/embeddings.md`, `.claude/docs/system-map.md` and the `supabase-js` 1,000-row note in
  `CLAUDE.md` still hold (our `db-max-rows` keeps the cap); update where they name Supabase as the host.

## Not checked from l7a (2026-11-24)

*(2026-11-25, #969)* Now checked: `sl-pg-1` reaches Supabase's database over IPv6 (its two public ranges were
added to Supabase's allowlist that day) and had 135 GB free with the old copy, 341 GB after dropping it; the
kit of 2026-11-22 was on it. Bulk rewriters of Supabase tables in the four crontabs: only main's weekly
`sync-books-catalog.mjs --full` (Sunday 03:00); none on gex45, l7a or cloudlayer. Supabase's WAL rate over
10 minutes at 07:18 UTC: 0.56 GB/h. Still not checked: this month's egress against the plan's quota.

l7a does not reach `sl-pg-1` or `sl-pg-2`, and the job did not try through another box.

- `sl-pg-1`: IPv6 egress to Supabase's database host; whether it has the 2026-11-22 kit (`20-steady.conf`,
  alarms); free disk for a second database during the copy (186 GB used, 360 GB disk: the copy goes into a
  fresh database only after the 11-18 one is dropped, or the disk will not hold both).
- Vercel: the variable names and the key format actually set (no `.vercel/project.json` on l7a, and `vercel env
  ls` waits for a link); Vercel's function region and its latency to the new name.
- The env files on main, gex45 and cloudlayer (names counted from the code and l7a's file only), the laptop,
  and outside developers' machines.
- Supabase: this month's egress against the plan's quota; the network-restrictions list (whether `sl-pg-1`'s
  address must be added before it can connect; l7a's is allowed); whether Albert, SmartPaper and YAM share
  Source Library's API keys; Supabase's egress addresses for R1.
- Whether a `pg-safeupdate` package exists for Postgres 17 in PGDG.
- How long `copy_data` takes for `page_translations` over the network (not measured; the brief forbade
  re-running the rehearsal).
