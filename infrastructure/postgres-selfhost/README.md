# Self-hosted Postgres (v3 #632, stages 0 and 1)

Stage 1 (production copy on `sl-pg-1`, 2026-11-21) is at the end: **[Stage 1](#stage-1-sl-pg-1-2026-11-21)**.

**The switch (stage 2) ran on 2026-11-28, 13:05 to 13:33 UTC: production reads and writes `sl-pg-1` since
13:13 UTC (report on #943).** Its runbook: **[CUTOVER.md](CUTOVER.md)**. The live copy from Supabase that it
needed (started 2026-11-25, #969): **[live-copy/README.md](live-copy/README.md)**. Its HTTPS front, caller keys
and box listener (in use since the switch): **[front/ACCESS.md](front/ACCESS.md)**. The stage 0 and stage 1
sections below are records of those dates, written before the switch.

Stage 0 was a rehearsal of leaving Supabase: PostgreSQL **17** (Supabase runs 17.6) with **pgvector**, **pg_cron** and
**PostgREST**, holding a copy of the Supabase database restored from our own backup, with pgBackRest for
backups and point-in-time restore. Done on `sl-web-1` (cax41, Helsinki, 16 vCPU, 32 GB, 320 GB disk) on
2026-11-20. Stage 0 wrote nothing to Supabase and did not change how the app connects; the production box
(stage 1) and the switch (stage 2) each had their own go on #632.

No addresses, connection strings or secrets live in this directory. Every script reads them from files on
the box. Boxes are named, never addressed.

## What runs where

| What | Where | Unit |
|---|---|---|
| Postgres 17 (PGDG packages), cluster `17/main`, checksums on; database `postgres` ICU `en-US` / `en_US.UTF-8` as Supabase's (#991; before 2026-11-25 `C.UTF-8`) | 127.0.0.1:5432 only | `postgresql@17-main` |
| PostgREST 16.6 (static binary, sha256-checked) | 127.0.0.1:3010 only | `postgrest.service` |
| pgBackRest 2.60, stanza `sl`, repo on the box's own disk (stage 0 only) | `/var/lib/pgbackrest` | WAL `archive_command` |

### Files on the box

| Path | What |
|---|---|
| `/etc/postgresql/17/main/conf.d/10-tuning.conf` | from `conf/10-tuning.conf` (memory, parallelism, pg_cron loaded with its jobs off) |
| `/etc/postgresql/17/main/conf.d/20-load.conf` | from `conf/20-load.conf`, only while a dump replays (no WAL archive, autovacuum off, 12 GB maintenance memory) |
| `/etc/postgresql/17/main/conf.d/20-steady.conf` | from `conf/20-steady.conf`, replaces the load profile: WAL archived to pgBackRest |
| `/etc/pgbackrest/pgbackrest.conf` | from `conf/pgbackrest.conf` |
| `/etc/sl-postgres/authenticator.pw` | PostgREST's login password, generated on the box, mode 600 |
| `/etc/sl-postgres/jwt.secret` | the secret PostgREST checks request JWTs against, generated on the box |
| `/etc/sl-postgres/postgrest.conf` | written by `install.sh` from the two files above (640 root:postgres) |
| `/opt/sl-postgres/src/postgres-selfhost/` | this directory |
| `/var/lib/sl-postgres/restore/` | restore logs: `progress.jsonl`, `done.json`, `post-timings.tsv`, `post-errors.txt` |
| `/var/lib/sl-postgres/pitr-<cluster>/` | point-in-time rehearsal logs |
| `/etc/postgresql/17/main/conf.d/40-logging.conf` | from `conf/40-logging.conf`: lock waits and temp files of 64 MB or more in the log (v3 #1000) |
| `/var/lib/sl-postgres/last-logship.json` | the last good nightly log copy (`logs/ship-logs.sh`) |

**Never print a password.** Read a config with secrets masked: `sed -E 's#(://[^:]*:)[^@]*@#\1***@#'
/etc/sl-postgres/postgrest.conf`. To reach the box's Postgres from main, tunnel
(`ssh -L 15432:127.0.0.1:5432 sl-web-1`) and read the password into the environment over ssh; never put it
in a command line.

### Roles

`conf/roles.sql` creates every role a Supabase dump refers to as a `NOLOGIN` stub, so the dump's owners,
grants and policies replay. Only `authenticator` logs in (PostgREST). PostgREST switches to `anon`,
`authenticated` or `service_role` from the request's JWT `role` claim, exactly as Supabase's does;
`service_role` has `BYPASSRLS`, as on Supabase. The app's keys are JWTs signed with Supabase's secret, so a
move mints two new keys (anon and service role) signed with `/etc/sl-postgres/jwt.secret`.

## Build a box

1. Copy this directory to the box: from `infrastructure/`,
   `tar czf - postgres-selfhost | ssh <box> 'rm -rf /opt/sl-postgres/src && mkdir -p /opt/sl-postgres/src && tar xzf - -C /opt/sl-postgres/src'`.
2. On the box: `bash /opt/sl-postgres/src/postgres-selfhost/install.sh`. PGDG apt repo, Postgres 17 +
   pgvector + pg_cron + pgBackRest, the cluster on localhost, the roles, PostgREST and its unit (not
   started). apt is told never to create a default cluster and `needrestart` never to restart Postgres.

## Load a copy

The source is the weekly Supabase backup (`scripts/workers/backup-supabase.sh`, restic tag `supabase`, a
plain-SQL `pg_dumpall`-style dump of about 209 GB). Reading it costs nothing at Supabase. Reading the live
database instead would be egress, billed by Supabase above the plan's quota; Supabase also accepts SQL only
from allow-listed addresses.

1. **On main** (holds the restic credentials): `restore/restore-from-restic.sh <box> [snapshot]`. It drops
   and recreates the box's `postgres` database, runs `restore/pre-fixups.sql`, and streams
   `restic dump | zstd | ssh | split-restore.py`. `split-restore.py` replays the schema and each table's
   `COPY` as its own psql session (timed, `progress.jsonl`) and keeps the dump's post-data section
   (indexes, constraints, policies, grants) in `post.sql` for phase 2. **Use restic ≥ 0.17**
   (`RESTIC=/path/to/restic`): 0.16, Ubuntu 24.04's package, dumps at 8–18 MB/s, 0.20.0 at 47 MB/s.
2. **Personal data is left out** (rows, not tables: the tables exist, empty): schemas `auth`, `storage`,
   `realtime`, `vault`; in `public`: `albert_users`, `albert_login_tokens`, `albert_comments`,
   `albert_suggestion_log`, eight `sp_*` tables, `blog_comments`, `donation_intentions`, `feedback`,
   `analytics_events`, `analytics_pageviews`, `loading_metrics`, `quiz_answers`, `volunteer_ratings`
   (`SKIP_SCHEMAS` and `SKIP_TABLES` in `split-restore.py`). `ALL=1 restore/restore-from-restic.sh` takes
   everything, for the production copy (stage 1).
3. **On the box**: `bash restore/post-data.sh` (detach it: it takes hours, see below). It runs `post.sql`
   with every statement timed, `ANALYZE`s, then swaps `20-load.conf` for `20-steady.conf` and restarts.
   Create the pgBackRest stanza **before** it finishes (`sudo -u postgres pgbackrest --stanza=sl
   stanza-create`), or every WAL segment fails to archive and piles up in `pg_wal` until the disk fills.

**Restore traps** (each found in this rehearsal):
- `bph_works` and five views on it are lost by a plain `psql -f` of the dump: pg_dump writes
  `normalize_bph_text()` before `immutable_unaccent()`, which it calls, and the table's generated column
  needs it. `pre-fixups.sql` creates `immutable_unaccent` first. `psql` with `ON_ERROR_STOP=0` carries on,
  so a restore that loses the table looks finished. Check `select count(*) from bph_works`.
- `supabase_vault` does not exist off Supabase: 2 harmless errors. Nothing in the code reads the vault.
- `pg_cron` is created `WITH SCHEMA pg_catalog` and the dump carries Supabase's jobs in `cron.job`. It must
  be in `shared_preload_libraries` for the extension to restore; `cron.launch_active_jobs = off` keeps the
  copied jobs from running on a copy.
- The HNSW index on `page_translations.embedding` (37 GB on Supabase) is larger than any
  `maintenance_work_mem` a 32 GB box can give it. Once its graph outgrows memory, the build slows several
  times over (cancelled at 48% after 1 h 39 min: 260 MB/s of reads at 40% iowait, the rate falling from 2,300 to 500 blocks a minute, so 16+ h more; the partial `idx_pt_embedding_untranslated_hnsw` (13 GB) was not attempted on `sl-web-1`). A move must not rebuild it: restore a physical (pgBackRest)
  backup or follow Supabase with logical replication, and never reload a dump on the critical path.

## Measured on `sl-web-1`, 2026-11-20

| Question | Measured |
|---|---|
| Restore | 136 tables loaded in 2 h 03 min from restic snapshot of 2026-11-18 ($0 at Supabase); post-data 1 h 47 min without the two `page_translations` HNSW indexes. No errors that matter. |
| Objects vs live Supabase | functions 53/53, views 14/14, materialized views 10/10, triggers 7/7. Tables 89 vs 88, policies 106 vs 96, FKs 37 vs 35: drift since the snapshot (a new `api_keys` table, 24 new `public_read` policies, RLS on 26 more tables) plus the two FKs to left-out personal rows. Re-dump the schema at cutover. |
| Size | database 141 GB without the two pt HNSW (Supabase: 212 GB with them, ~50 GB of index); other indexes 11 GB; `pg_wal` 58 GB left over from the load (16 GB steady, `max_wal_size`). Production estimate 210–230 GB. |
| Latency, p50/p90 ms, Supabase → local | `match_books_semantic` 206/1120 → 5.5/201; gallery text 715/2468 → 4.8/325; artworks 212/1116 → 7.8/134; `match_pages_in_books` 966/5155 → 276/627; collection grid 288/915 → 25/46; collection count 92/723 → 18/26; language grid 35/170 → 8.5/32; title search 276/513 → 11/54. `match_semantic` on Supabase 1242/4860; without its HNSW it times out locally (30 s). |
| supabase-js parity | 14/14 query shapes give the same result through PostgREST 16.6 behind a proxy that strips `/rest/v1` (count planned/estimated/exact, `or()`, `in()`, `ilike`, RPC with `halfvec`, `abortSignal`); `service_role` writes, `anon` writes are refused. |

**ANALYZE trap:** before `ANALYZE`, `count: 'planned'` answers PGRST103 (HTTP 416) because the planner has no
row estimate. `post-data.sh` analyzes; a physical restore carries statistics, a logical one does not.

**App roles:** the dump grants to `albert_app` and `yam_marks` (48 grants and policies); both are in
`conf/roles.sql` now. A role a newer dump names that `roles.sql` lacks fails its grants silently under
`ON_ERROR_STOP=0`; grep `post-errors.txt` for `role .* does not exist`.

## Backups and point-in-time restore

`backup/pitr-rehearsal.sh` proves a restore to a chosen minute:

```bash
CLUSTER=pitr bash backup/pitr-rehearsal.sh subset public.books_catalog public.ustc_editions public.entities public.works
CLUSTER=pitr bash backup/pitr-rehearsal.sh full       # stanza-create, check, full backup, timed
CLUSTER=pitr bash backup/pitr-rehearsal.sh markers    # three rows ~70 s apart; prints their times
CLUSTER=pitr bash backup/pitr-rehearsal.sh restore '2026-11-20 17:32:15+00'   # between markers 2 and 3
```

The stage 0 box has no room for a full backup of the 200+ GB copy on its own disk, so the mechanics are
proven on a 2.4 GB second cluster (`pitr`, 127.0.0.1:5433) copied from four real tables, and the full-size
backup is timed in stage 1 against its own bucket. Result: PASS on the subset: full backup 14 s (repo 689 MB); markers at 17:30:31, 17:31:41, 17:32:51; a restore to 17:32:15 came back with markers 1 and 2 only, in 21 s. zstd-3 ratios sampled per table (page_translations 0.41, pages 0.37, ngrams 0.14, clip 0.16) put a full repo at about 60–80 GB.

Stage 1: `repo1-type=s3` to a bucket of its own (key in `/etc/sl-postgres/`), `repo1-retention-full=2`, a
weekly full, daily differentials, WAL continuously; a restore test on a timer, as `mongo-selfhost` does.

## Cost

Supabase: $221.94 a month (September invoice, an upper bound; about $111 of it is the "Large" compute add-on).
One cax41: EUR 48.49 (~$56) a month, plus a few euros of bucket for pgBackRest. Saving if one box suffices:
about $160 a month, upper bound. It suffices only if the `page_translations` HNSW is either built once on a
bigger temporary box and shipped by physical backup, or dropped from Postgres with the l7a vector service
serving every page-vector query (see #632).

## Stage 1: `sl-pg-1`, 2026-11-21

`sl-pg-1` (ccx43, Falkenstein, x86, 16 dedicated vCPU, 64 GB, 360 GB disk) holds the production copy:
every table and every row (`ALL=1`, the personal rows included), from the restic snapshot of 2026-11-18. At
the end of stage 1 it served nothing: the app, the workers and l7a's sync still used Supabase (they moved on
2026-11-28, #943), and nothing here wrote to Supabase. `sl-pg-2` (cx53, 32 GB, x86) is the live copy; it is built from the same kit when Hetzner has room.

### Build, in order (each step is a script in this directory)

1. Copy the directory to the box (as in "Build a box": `tar czf` here, `scp`, untar into
   `/opt/sl-postgres/src`), then `bash install.sh` (primary) or `ROLE=replica bash install.sh`. pgvector is
   built from the tag Supabase runs (0.8.0) without `-march=native`, so a replica on another x86 CPU runs the
   primary's index pages. `install.sh` writes `15-memory.conf` for the box's RAM and installs the alarm,
   backup and verify units without enabling them. A replica's own cluster is an empty placeholder until the
   restore replaces its data directory; `install.sh` turns archiving off in it (`postgresql.auto.conf`, which
   the restore replaces), or the steady profile would push the placeholder's WAL at the production repo
   (pgBackRest refused it on the system-id on `sl-pg-2`, 2026-11-22, but it should not try).
2. Secrets on the box, all mode 600 under `/etc/sl-postgres/`: `s3.env` (bucket key), `backup.cipher` (the
   repository passphrase; a copy lives on main, and without it no backup can be read), `ntfy.env`. A replica
   also needs `authenticator.pw` and `jwt.secret` from the primary **before** `install.sh` (it stops without
   them), and `/opt/sl-postgres/ntfy.sh`. Copy them box to box through main by ssh pipes
   (`ssh <primary> cat <f> | ssh <replica> 'umask 077; cat > <f>'`), never into a file on main.
3. `backup/setup-repo.sh`, then `sudo -u postgres pgbackrest --stanza=sl stanza-create` **before** post-data
   finishes (the steady profile archives WAL at once).
4. On main: `ALL=1 restore/restore-from-restic.sh <box>`. On the box, detached:
   `setsid nohup bash restore/post-data.sh > /var/lib/sl-postgres/restore/post-data.out 2>&1 &`. It builds
   every index, ANALYZEs, switches to the steady profile and runs `restore/trim-wal.sh --apply`.
5. pg_cron: the copied jobs stay off twice over, `cron.launch_active_jobs = off` and
   `update cron.job set active = false`. The twelve jobs (ids 1–9, 14, 15, 16: seven matview refreshes, three
   90/30-day deletes of analytics rows, `gemini_usage_archive_run()` monthly) go back on at the switch:
   `update cron.job set active = true` and remove the `launch_active_jobs` line.
6. `touch /var/lib/sl-pg-alarms/archive-expected /etc/sl-postgres/is-primary`, `backup/backup.sh full`,
   `touch /var/lib/sl-pg-alarms/backup-expected`, then `systemctl enable --now sl-pg-alarms.timer
   sl-pg-backup.timer` (primary) or `sl-pg-alarms.timer sl-pg-verify.timer` (replica).

### Measured on `sl-pg-1`

| What | Measured |
|---|---|
| Load | 136 tables, all rows, 1 h 47 min; 4 expected errors (vault) |
| Post-data | 29 min 52 s for every index, constraint and policy; 16 errors, all expected (Supabase's `vault` objects and event triggers owned by `supabase_admin`). 352 of Supabase's 353 public indexes (the missing one belongs to `api_keys`, created after the snapshot), 0 invalid |
| Page-vector HNSW | `idx_pt_embedding_hnsw`: **14 min 42 s**, 33 GB, 8.68 M vectors, with `maintenance_work_mem = 45GB`; peak memory 52.5 GB used. The 32 GB rehearsal box needed 16 h or more. The partial untranslated HNSW: 4 min 46 s |
| Size | database 186 GB; disk 59 % after `trim-wal.sh` (78 % before: 62 GB of pre-allocated WAL) |
| Full backup | 3 min 45 s, 186 GB → **99.6 GB** in the bucket (zstd-3, AES-256) |
| Search, p90 ms (Supabase → `sl-pg-1`) | `match_semantic` 1633 → 324; with a language filter 14314 (17 of 48 timed out) → 8774 (none); `match_pages_in_books` 1368 → 510; `match_books_semantic` 295 → 12; gallery text 820 → 22; artworks 603 → 9.9; collection grid 106 → 31; collection count 69 → 26; language grid 46 → 22; title search 134 → 23 |
| 32 GB budget (Postgres capped at 30 GiB by cgroup, page cache included, `shared_buffers` 8 GB, cold) | 400 distinct vectors once each, p90: `match_semantic` 278, with a language filter 6611, `match_pages_in_books` 58. The cap was reached (file cache 31.5 GB), so the 33 GB index was served partly from disk. Same CPUs as `sl-pg-1`, not the cx53's shared ones |

**Bench trap (row-level security):** `book_embeddings` and `artwork_embeddings` have RLS with policies for
`anon`, `authenticated` and `service_role` only. A bench role with `pg_read_all_data` alone gets **0 rows in
0.1 ms**, which reads as a win. The bench role is a member of `anon`, and `bench.mjs summary` now counts a
0-row answer as `EMPTY`, not as a timing.

### Backups

pgBackRest, stanza `sl`, to a private bucket at Scaleway (Amsterdam) in a project of its own, with a key
that reaches only that project: WAL continuously (`archive_timeout` 60 s), a full each Sunday, a differential
on the other days (`sl-pg-backup.timer`, 02:40 UTC), two fulls kept. `pgbackrest verify` reads the whole
repository monthly on the replica (`sl-pg-verify.timer`). Cost: two fulls of ~100 GB plus differentials and
WAL is ~250–300 GB at ~EUR 0.015/GB-month, about **EUR 4–5 a month**. Egress is free to 75 GB a month, then
EUR 0.01/GB, so a monthly verify of ~100 GB adds ~EUR 0.25 and a weekly one would add ~EUR 3.6.

Restore to a chosen minute (the drill), on a box that is not serving:
`restore-drill.sh markers` on the primary (three rows ~70 s apart), then on the other box
`restore-drill.sh full '<a time between markers 2 and 3>' <label>`. It must come back with markers 1 and 2
only. It refuses to run where `/etc/sl-postgres/is-primary` exists, whether or not Postgres answers (a
primary whose Postgres is stopped is still the primary). Restored copies never archive
(`--archive-mode=off`), so they cannot write a new timeline into the production repository.

### Replica and failover

- **Make the replica:** `replica/setup-peer.sh <peer-private-address> <peer-name>` on both boxes (the
  primary first: it creates the `replicator` role, its password `/etc/sl-postgres/replicator.pw` and a
  physical slot named after the replica; copy that password file to the replica, by ssh pipe, before its
  own `setup-peer.sh`, or the replica makes a different one), then
  `replica/make-replica.sh <primary-private-address>` on the replica. `setup-peer.sh` takes a box for the
  primary only when `/etc/sl-postgres/is-primary` exists **and** it is out of recovery: a drill's promoted
  copy, or an old primary on its way back, is out of recovery too, and must not get the slot or the file. The slot is capped by
  `max_slot_wal_keep_size` (40 GB), so a dead replica cannot fill the primary's disk.
- **Failover (the primary is gone):** on the replica, `sudo -u postgres psql -c 'select pg_promote()'`,
  then `touch /etc/sl-postgres/is-primary /var/lib/sl-pg-alarms/archive-expected
  /var/lib/sl-pg-alarms/backup-expected`, `systemctl enable --now sl-pg-backup.timer postgrest`, and point
  readers at it. The fundraising database has its own PostgREST: `fundraising/setup.sh service` (v3 #2227). It archives to the same bucket on a new timeline (the `.history` file and the `.partial`
  segment go up at once). Do not start the old primary while it is out: started as a primary, it writes on
  its old timeline. **While the subscription from Supabase exists** (live copy, before the switch), the
  replica holds that subscription too, enabled (`pg_subscription` is copied with everything else), and the
  promoted box starts its apply worker against Supabase's one slot. That is what you want only when the old
  primary is truly gone. In a drill or switchover with the old primary alive, two subscribers would race for
  the slot, and the loser would come back past changes it never applied. So promote only a stopped-primary
  pair, or first restart the replica with `max_logical_replication_workers = 0` and run `ALTER SUBSCRIPTION …
  DISABLE` after the promote (a local change; never `DROP`, which drops Supabase's slot). `restore-drill.sh
  full` does this for its copies (v3 #1148).
- **The way back:** on the old primary (stopped), `rm /etc/sl-postgres/is-primary`, `systemctl disable --now
  sl-pg-backup.timer postgrest`; `setup-peer.sh` on the new primary (it creates the slot for the old one),
  and on the old one (with Postgres stopped it writes `pg_hba.conf` and `.pgpass` and stops there); then
  `make-replica.sh <new-primary-address>` on the old one. Its `--delta` restore downloads only the files
  that changed, and it installs the kit's `conf/20-steady.conf` first: a standby whose `max_wal_senders` (and
  the like) are below the primary's **pauses recovery** ("hot standby is not possible because of insufficient
  parameter settings") and never streams.
- **To return the roles** (a planned switchover, no data lost): on the current primary `systemctl disable --now
  sl-pg-backup.timer postgrest` and `rm /etc/sl-postgres/is-primary /etc/sl-postgres/expect-replica`, then
  `systemctl stop postgresql@17-main` (a clean stop sends the replica every last record); promote the other box
  as in "Failover"; `setup-peer.sh` on both (new primary first), `make-replica.sh` on the stopped one.

Drilled 2026-11-22 (`sl-pg-1` ccx43 Falkenstein, `sl-pg-2` cx53 Nuremberg, 186 GB):

| Step | Time |
|---|---|
| Failover: stop `sl-pg-1` → write committed on `sl-pg-2` | 3.0 s (stop 0.9 s, promote + write 2.1 s); receive = replay LSN at promote |
| `sl-pg-1` follows `sl-pg-2` | delta restore 46 s, then streaming 6.5 s after start (the first try paused on the stage-1 `20-steady.conf`, see above) |
| Switchover back: stop `sl-pg-2` → write committed on `sl-pg-1` | 4.9 s (stop 2.5 s, promote + write 2.3 s); the last row written on `sl-pg-2` is there |
| `sl-pg-2` follows `sl-pg-1` | delta restore 61 s, streaming 26 s after start |
| Restore to a chosen minute on `sl-pg-2` (full, from the bucket) | 299 s: files 209 s (~0.9 GB/s from Amsterdam), WAL replay + promote 90 s |
| Replica from the drill's files | delta restore 169 s, streaming 4 s after start |
| Lag, 1 GB write (937 MB of WAL in 3.6 s) | at most 15 MB behind, write lag ≤ 31 ms, replay lag ≤ 57 ms, 0 bytes behind within 1 s of the end; idle: 0 bytes |
| Network, `sl-web-2` (Falkenstein) → primary | `sl-pg-1` 0.75 ms, `sl-pg-2` (Nuremberg) 3.0 ms per round trip |

**These times were taken with both boxes on their own disks.** Since 2026-12-11 `sl-pg-2`'s database is on a
network volume that commits about 6.6 times slower (below), and nothing in the table has been run on it: the failover, the
switchback, both restores and the replay lag under a heavy write are **unmeasured on the volume**. The same holds for
production running on `sl-pg-2` after a promote. Idle streaming is measured: 0 bytes behind. Before a long
bulk write on `sl-pg-1` (a reload, a large index build), watch the slot's retained WAL: the volume took 65–94 MB/s in the
long copies below, and a standby that falls more than 40 GB behind loses its slot and must be rebuilt.

#### `sl-pg-2`'s data volume (2026-12-11)

`sl-pg-2`'s disk was 76% full, so its cluster moved to a 400 GB Hetzner volume (`sl-pg-2-data`, id 107838799, $30.68 a
month; ext4, 1% reserved). `sl-pg-1` keeps its data on its own disk.

- **The mount.** `/var/lib/postgresql/17`, by `/dev/disk/by-id/scsi-0HC_Volume_107838799` in `/etc/fstab`
  (`defaults,nofail 0 2`: a missing volume must not stop the box from booting). The data directory is still
  `/var/lib/postgresql/17/main`, so no Postgres setting changed. The mount is one level up to keep `lost+found` out of it.
- **Postgres never starts on an empty directory.** `systemd/postgresql-data-volume.conf` is installed as
  `/etc/systemd/system/postgresql@17-main.service.d/20-sl-data-volume.conf`: `RequiresMountsFor=` waits for the mount and
  fails with it, and `AssertPathIsMountPoint=` holds even if the fstab line is lost. The directory under the mount is empty
  and immutable (`chattr +i`), so `make-replica.sh` and `restore-drill.sh full`, which write to `17/main`, cannot
  fill the root disk by mistake when the volume is missing. Checked with `systemctl show` and `systemd-analyze condition`,
  not with a reboot.
- **If `postgres-down` pages after a boot:** `findmnt /var/lib/postgresql/17`. Empty: attach the volume in the Hetzner
  console, `mount /var/lib/postgresql/17`, `systemctl start postgresql@17-main`. The replica catches up from its slot.
- **If the volume is lost:** `umount` it if it is still there, remove its fstab line and the drop-in, `systemctl
  daemon-reload`, `chattr -i /var/lib/postgresql/17`, then `replica/make-replica.sh <primary-private-address>` builds a new
  copy on the root disk (about 230 GB on a 301 GB disk: it fits, above the 75% alarm). The old directory was deleted once
  the copy was proven, so there is no quicker way back to the root disk.
- **To grow it:** raise the size in the Hetzner console, then `resize2fs /dev/disk/by-id/scsi-0HC_Volume_107838799`,
  mounted and with Postgres running. A volume cannot be made smaller.

| The move | Measured |
|---|---|
| First copy, replica running (228 GB) | 987 s, 231 MB/s |
| Second pass, replica running (34.7 GB changed) | 532 s, 65 MB/s |
| Replica stopped | 184 s, of which 177 s the last pass (16.8 GB, 94 MB/s); 2,470 files and 228,865,943,125 bytes on both sides |
| Start to streaming (caught up) | 12 s; `sl-pg-1` kept at most 34 MB of WAL for it (cap 40 GB) |
| Every page read back with its checksum (`pg_basebackup` to nowhere), while streaming | 226.7 GB in 1,956 s (116 MB/s), no error |
| Commit speed, `pg_test_fsync`, 8 kB `fdatasync` | root disk 3,111 a second (0.32 ms), volume 471 a second (2.1 ms) |

### Alarms

`alarms/check.sh` every 5 minutes (`sl-pg-alarms.timer`) to ntfy: `postgres-down`, `replica-lag`, `disk-75`,
`disk-75-data` (the database's own disk where that is a volume; `disk-75` reads `/` only),
`wal-archive`, `backup-old`, `restore-test-failed`, `logship-old` (the nightly log copy, Logs below), and `logical-lag` where the subscription from Supabase exists
(#969; it and the copy's guard are in [`live-copy/README.md`](live-copy/README.md)). `wal-archive` pages on WAL that has not reached the bucket (a
failure newer than the last success, a finished segment waiting more than 30 min, or `archive_mode` not
on), never on silence: an idle primary writes no WAL (it paged for 7 h over an idle `sl-pg-1`, 2026-11-22). Each pages once, again every 6 h while it lasts, and once
when it clears. Test one: `ALARM_TEST=<name> alarms/check.sh` (it fires and clears it).
On the shared topic only `postgres-down` and `front-down` sound (#1431, Derek 2026-12-11); the rest, the disk alarms included,
go to the quiet topic that the 06:00 UTC digest reads.
To see a disk message without paging anyone: `ALARM_STATE=$(mktemp -d) DISK_MAX=10 NTFY_ENV_FILE=/nonexistent
NTFY_LIB=<a script that prints its arguments> alarms/check.sh`.

**The page channel (v3 #1155).** `postgres-down` on this box, and `peer-silent` (the other database box left no
heartbeat for 15 minutes: it is off, or its alarm timer stopped) also go to a topic that carries nothing else
(`NTFY_PAGE_URL` in `/etc/sl-postgres/ntfy.env`), at priority 5, and repeat every 10 minutes until a person
presses **Acknowledge** on the notification or the condition clears; the clear is paged too. Postgres is asked
twice, 20 s apart, before it counts as down. Heartbeats and acknowledgements travel on a control topic
(`NTFY_CTL_URL`), read back with ntfy's poll: no new network door between the boxes. The topic names are random
(the ntfy account has no reservation left) and are written only in the env files and in `/root/.sl-pg/page-topic.env`
on main, never in the repo.

**Both boxes silent (v3 #1186).** `alarms/pair-watch.sh` runs on main every 5 minutes (main's crontab, not a
timer on the pair) and reads both boxes' heartbeats from the control topic. When neither has left one for more
than 15 minutes (both off, or both alarm timers stopped, so neither can page) it pages the same channel under the
same rules: priority 5, Acknowledge, every 10 minutes, a cleared line when a heartbeat returns, one line on main's
shared alarm topic. One silent box is not its page (the other box pages for it). It arms on the first heartbeat it
sees; a control topic it cannot read is not a silent pair (no page), and 30 minutes of failed reads say so once on
the shared topic. On main: `pair-watch.sh --ack`, `pair-watch.sh --test-page <minutes>` (the next cron runs page
as TEST), state and history in `/var/lib/sl-pg-pair-watch/`, log `/var/log/sourcelibrary/pg-pair-watch.log`.
Test: `alarms/test/pair-watch.sh` (no root, no Postgres).

**Front (v3 #1179).** `front-down` pages the same way (shared topic and page channel, priority 5, every 10 min
until acknowledged, the clear paged) when the HTTP front does not answer on loopback **while Postgres does**:
PostgREST gives no answer or a 5xx on its `server-host:server-port`, or Caddy does not give its own 401 to a
request with no key on `/rest/v1/` (a 200 there is the #976 fall-through), or, once Postgres has been up 2 min,
PostgREST holds no session in `pg_stat_activity` (its `LISTEN pgrst` connection: a 401 needs no database, and it
answered 401 all through a 42 s Postgres stop on 27 Nov). Asked twice, 20 s apart. It runs only
where `postgrest.service` is enabled, which is the primary: the standby's is disabled, so it never pages for its
stopped PostgREST, and the failover's `systemctl enable --now ... postgrest` arms it there. While Postgres is down
it is not judged (DATABASE DOWN is that page). First command: `systemctl status postgrest caddy`; if postgrest is
inactive, `systemctl start postgrest`.
`postgrest.service` has `Wants=` on Postgres, not `Requires=`: with `Requires=` a Postgres stop stopped PostgREST
and the start after it did not start it again (26 Nov 2026: 72 min of 502s, nothing paged). Now PostgREST stays up
through a Postgres stop and reconnects by itself (27 Nov: Postgres down 42 s, PostgREST's session back 23 s after
the start, its retry interval doubling up to 32 s, same process throughout); `Restart=always` and no start limit cover
an exit. A unit change goes in with `install.sh --units postgrest` (daemon-reload only, restarts nothing).
Nothing outside the box asks the public name yet, so a stopped tunnel is silent (#1179, #1155).

| Command (on the box) | What |
|---|---|
| `alarms/check.sh --ack postgres-down` (or `peer-silent`, `front-down`) | acknowledge by hand: no more repeats for this outage |
| `alarms/check.sh --test-page postgres-down 25` (or `front-down`), then `systemctl start sl-pg-alarms.service` | a real test page through the timer for 25 min: page, repeat, acknowledge, clear |
| `cat /var/lib/sl-pg-alarms/page-*.ack /var/lib/sl-pg-alarms/page-history.log` | who acknowledged and when; one line per finished outage |

Test: `alarms/test/run.sh` (as root; a scratch Postgres and a stand-in ntfy on 127.0.0.1; every line fails on the
check.sh before #1155; the front's lines, with a stand-in PostgREST and Caddy, fail on the check.sh before #1179).

## Logs

Each box writes three logs, and since v3 #1000 a copy of each leaves the box every night:

| Log | On the box | In the bucket (`logs/<box>/<source>/<YYYY-MM-DD>.log.gz`) | Kept there |
|---|---|---|---|
| Postgres | `/var/log/postgresql/postgresql-17-main.log`, weekly by the package's logrotate, 10 files: statements over 2 s, checkpoints, lock waits over 1 s, temp files of 64 MB or more, errors | `postgres`, one object per UTC day | 90 days |
| PostgREST, Caddy (the front) and Postgres's own unit | journald (`journalctl -u postgrest -u caddy -u postgresql@17-main`) | `journal`, per UTC day | 90 days |
| The front's access log (who called, the path, the status) | `/var/log/caddy/sl-pg-front.log`, Caddy rolls it at 100 MiB | `front-access`, per UTC day | 30 days |

`logs/ship-logs.sh` runs at 01:10 UTC (`sl-pg-ship-logs.timer`) with the box's own bucket key (`/etc/sl-postgres/s3.env`,
the pgBackRest bucket; pgBackRest keeps its repository under `/sl`, so `logs/` is apart from it). `logs/collect.py`
cuts the files into finished UTC days: every Postgres line opens with its time (`log_line_prefix` `%m`), and every
Caddy line carries `ts`. A day already in the bucket is not cut again, so a second run sends nothing; a missed night
is sent the next night (it looks back 14 days). Today is never sent: it is not finished. Objects older than their
keep days are removed, only under the box's own prefix and only by the date in the name. The live log is read, never
changed: nothing restarts and nothing is rotated by this.

**On both boxes since 2026-11-25 18:34 UTC.** First runs: `sl-pg-1` 6 objects (929 KB, back to 2026-11-21),
`sl-pg-2` 4 (484 KB); second runs sent nothing; the 2026-11-22 and 2026-11-24 `postgres` objects read back from the
bucket were byte for byte the lines `collect.py --print-day` cuts from the box's files. About 1 MB a day for both
boxes: cents a month.

**The logs hold statements and callers' addresses.** The private bucket only; never a line of one in an issue,
a PR or a page. The scripts print keys, counts and sizes.

- **Read one back** (on the box): `logs/ship-logs.sh --relay get <box> logs/<box>/postgres/<day>.log.gz | less`
  with `S3_ENV=/etc/sl-postgres/s3.env` in front (the relay verbs default to the web boxes' bucket).
- **See what tonight's run would send**: `logs/ship-logs.sh --dry-run`.
- **Turn it on for a box** (`install.sh` installs the units and the AWS CLI, checked against the AWS CLI team's
  signing key in `conf/aws-cli-team.asc`, which expires 2027-07-01): `systemctl enable --now sl-pg-ship-logs.timer
  && systemctl start sl-pg-ship-logs.service`. `install.sh` restarts Postgres: on a box that serves, copy the new files
  and run only the step you need.
- **It failed**: the page (`log copy failed`) says which step. `could not list` or `sending ... ` is the bucket or the
  network; the next night sends what was missed. `no line for yesterday` means none of the three logs wrote a line
  for a whole day: Postgres's log has a checkpoint line every 15 minutes, so the log moved or logging stopped
  (`select name, setting from pg_settings where name like 'log%'`). `logship-old` (in `alarms/check.sh`) fires when
  the last good copy is over 50 h old while the timer is enabled: the timer stopped, or every night failed.
- `log_lock_waits` and `log_temp_files` are set in `conf/40-logging.conf` and went live by `select pg_reload_conf()`
  on both boxes (2026-11-25, no restart). A lock wait line says which statement waited on which process; a temp
  file line names the query that spilled, so a slow search can be told apart from a blocked one.

