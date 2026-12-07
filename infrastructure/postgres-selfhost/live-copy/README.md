# The live copy from Supabase to `sl-pg-1` (v3 #969)

`sl-pg-1` follows Supabase by logical replication: two publications on Supabase (`sl_move_pk`, 85 tables;
`sl_move_nopk`, 4 tables without a primary key, inserts only), one subscription on ours (`sl_from_supabase`).
This directory is how it was started on 2026-11-25 and what watches it. The runbook it carries out is
[`../CUTOVER.md`](../CUTOVER.md), "Staying current".

No address, password or key is in these files. The Supabase password reaches `sl-pg-1` only by pipe
(`send-url.sh | ssh … create-subscription.sh`) and lives only in `pg_subscription.subconninfo` (superuser only).
Everything that must talk to Supabase from the box (`guard.sh`, the `logical-lag` alarm) borrows that connection
through `pub-psql.py`, which passes it to psql as environment variables.

## The one command

From main: `/root/.sl-pg/live-copy/finish.sh status` (the finisher's progress file, with the guard's last state
inside it). On the box: `bash /opt/sl-postgres/src/postgres-selfhost/live-copy/guard.sh status`.

## The pieces, in the order they ran

| Step | Script | Where | What |
|---|---|---|---|
| 1 | `fresh-schema.sh` | sl-pg-1 | dumps Supabase's schema (pre-data and post-data, read only), drops the old database, loads pre-data plus primary keys and unique constraints (`split-post.py` → `keys.sql`), holds the rest back (`held.sql`, `hnsw.sql`), copies pg_cron's 12 jobs inactive, installs `conf/30-subscriber.conf`, restarts |
| 2 | (the runbook's DO block) | Supabase | the two publications: the only DDL on Supabase |
| 3 | `rewriters.sh pause` | main, gex45, l7a, cloudlayer | marks bulk Supabase rewriters in root's crontab `# paused-for-969 ` |
| 4 | `create-subscription.sh` | sl-pg-1 | the runbook's `CREATE SUBSCRIPTION`, in a session that logs no statement |
| 5 | `guard.sh` (timer `sl-pg-live-copy-guard.timer`, every 10 min) | sl-pg-1 | see "Guard" |
| 6 | `alarms/check.sh` `logical-lag` (timer `sl-pg-alarms.timer`, every 5 min) | sl-pg-1 | see "Lag alarm" |
| 7 | `finish.sh` (transient unit `sl-live-copy-finish-<issue>`) | main | waits for 89 `r`, starts `post-copy.sh` on the box, resumes the rewriters, comments on `$ISSUE`, starts job `$NEXT_JOB` (environment; defaults are the first copy's: #969, `pg-live-copy-finish-968`) |
| 8 | `post-copy.sh` | sl-pg-1, started by `finish.sh` | `held.sql` timed, the 8 HNSW indexes `CONCURRENTLY`, each with memory worked out from the box (at most RAM minus `shared_buffers` minus 8 GB), `ANALYZE`, matviews refreshed, backup timer back on, PostgREST started |

**After any run of `post-copy.sh` (or `fresh-schema.sh`), run `front/install.sh --apply` again** (v3 #976). The
front's install narrows the read key (`front/sql/read-key-hardening.sql`: no write through the six owner's-rights
views, no `refresh_index_catalog_works()`), and `post-copy.sh` replays the dump's statements as the superuser,
Supabase's `GRANT ALL … TO anon` among them, which undoes that without a word. Then check with
`front/install.sh --dry-run`: "views/matviews the read key may write today" must say 0. A `fresh-schema.sh` run
also drops the caller table and the `sl_owner` ownership: run `front/sql/owner-role.sql` (the dry run must count
0 superuser-owned `SECURITY DEFINER` functions in `public`) and load the caller rows saved before the drop, which
keeps every key valid ("Copying again", step 6); mint again (`front/ACCESS.md`) only if nothing was saved.

Files on the box: `/var/lib/sl-postgres/live-copy/` (`state.json` and `guard.jsonl` from the guard,
`copy-start.json`, the dumps, `post-copy.log`, `post-copy.json`). On main: `/root/.sl-pg/live-copy/`
(`progress.json`, `finish.log`).

## Copying again (the second copy, v3 #991)

The first copy loaded into a database with the cluster's `C.UTF-8` collation, so text sorted differently from
Supabase. Supabase's database is ICU, locale `en-US` (`LC_COLLATE` `en_US.UTF-8`). Measured on 2026-11-25 with
four whole-table orderings (`books_catalog` by `title` and by `sort_title`, `bph_works` by `title` and by `author`):
a scratch database with ICU `en-US` gave exactly Supabase's order, and libc `en_US.UTF-8` differed in 86–99.9% of
positions. `fresh-schema.sh` now creates the database from `template0` with ICU `en-US`. It refuses before dropping
anything if the publisher's locale has changed, and loads nothing if the new database came out with another locale. It is a new
**database**, not a new cluster: the cluster keeps its roles, settings, pgBackRest stanza and `sl-pg-2`'s stream.

To copy again, the order that ran on 2026-11-25 at 20:08 UTC:
1. Move `/var/lib/sl-postgres/live-copy/` aside (that day: `live-copy.run1-969/`). A leftover `post-copy.json` or
   `finish-done.json` there would make the finisher and `post-copy.sh` think the new copy has already finished.
2. `ALTER SUBSCRIPTION sl_from_supabase DISABLE; DROP SUBSCRIPTION sl_from_supabase;` on ours (this drops the slot on
   Supabase). Then on Supabase, read only, check that no `sl_from_supabase` or `pg_%_sync_%` slot is left.
   The publications stay.
3. `rewriters.sh pause` on main, then `fresh-schema.sh` and `create-subscription.sh` as in the table above.
   `fresh-schema.sh` also drops what lived only in our database: the front's caller table, the `sl_owner`
   ownership and the read-key hardening. Save the caller table first (`pg_dump -n private`, root-only, never into
   the repo).
4. Start the finisher with its own unit name and parameters, e.g. `--unit=sl-live-copy-finish-991
   --setenv=ISSUE=991 --setenv=NEXT_ISSUE=1007 --setenv=NEXT_JOB=pg-recopy-finish-1007
   --setenv=NEXT_BRIEF=/root/claude-jobs/pending/pg-recopy-finish-1007.txt`. `PAUSED_DIR` points at the other boxes'
   pause lists (the first copy's had none).

After the finisher reports ok, the second half (v3 #1007, ran 22:27–22:53 UTC the same day), in this order:
5. `front/sql/owner-role.sql` (as the superuser, `-1`, `lock_timeout` 5 s). Then the held foreign key again,
   `NOT VALID` (`held-errors.txt` names it: `translation_jobs_user_id_fkey` to the empty `auth.users`, as on #968).
6. `front/install.sh --apply`, which recreates the caller table empty. **Load the saved rows back** (`COPY
   private.api_callers … FROM stdin` with the data block of the step-3 dump) rather than minting again: the keys
   are signed with `/etc/sl-postgres/jwt.secret`, which belongs to the box, not the database, so the saved
   caller, role, generation and `enabled` make every key file on main valid again unchanged. Check: the dry run
   counts 0 superuser-owned `SECURITY DEFINER` functions and 0 writable views; owners, the database ACL and the
   default ACLs equal what was saved; each key through the loopback front gives 200 if its caller is enabled and
   401 if not, and no key gives 401.
7. A full backup (`backup/backup.sh full`) **before** the replica: `make-replica.sh` restores from the newest
   backup, and the older one holds the dropped database. Then `make-replica.sh` on `sl-pg-2`.
8. `equality.py`, then the four orderings above, whole table on both sides, by an md5 of the ordered id list.
   2026-11-25: all four identical (598,942 and 29,895 rows), and so were `bph_catalogue_worklist()` and
   `match_site_pages_by_name()`, which sort by text.

## Guard

Every 10 minutes: table states, bytes received on the public interface since the subscription was made,
`sync_error_count`, `apply_error_count`, free disk, and on Supabase each slot's `behind` and `wal_status`.

**It stops the copy** (`ALTER SUBSCRIPTION sl_from_supabase DISABLE`, page at priority 5, latched in
`guard-tripped`; it never enables the subscription again) when, before every table is `r`:
- one table's copy has started three times (restarted twice), counted from the postgres log;
- 170 GB has been received;
- free disk on `/` falls under 40 GB.

**It pages** (does not stop) when the copy received under 50 MB in 30 min (stalled), when the finisher's heartbeat
is older than 30 min, or when it cannot read Supabase's slots. Test: `GUARD_TEST=1 guard.sh`.

### Stop: what to do when it tripped

The slot on Supabase is kept by a disabled subscription and holds WAL there up to the 3 GB cap, after which
Supabase invalidates it. Decide within a few hours:
- **resume** (the cause is fixed): `rm /var/lib/sl-postgres/live-copy/guard-tripped`, then
  `ALTER SUBSCRIPTION sl_from_supabase ENABLE`. A table whose copy had not finished starts again (billed again);
- **give up**: `ALTER SUBSCRIPTION sl_from_supabase DISABLE; ALTER SUBSCRIPTION sl_from_supabase SET (slot_name =
  NONE); DROP SUBSCRIPTION sl_from_supabase;` on ours, then on Supabase `select pg_drop_replication_slot(slot_name)
  from pg_replication_slots where slot_name like 'sl_from_supabase' or slot_name like 'pg\_%\_sync\_%'`.
  The finisher has already failed and commented on #969; the rewriters must then be resumed by hand (below).

## Lag alarm

`logical-lag` in `alarms/check.sh` (CUTOVER.md, "Lag"): priority 4 when the subscription's slot on Supabase is
more than 1 GB behind, an apply error appeared since the last run, or the apply worker has had no report for
10 minutes; priority 5 at 2 GB, `wal_status` `unreserved` or `lost`, or the subscription disabled. Test:
`ALARM_TEST=logical-lag alarms/check.sh` (fires and clears).

## Resume post-copy after a failed run

`post-copy.sh --resume` on the box, started detached as the header of the script shows. It does not repeat the
held post-data once that has finished (`held.done`, or the "held post-data done" line an older run left in
`post-copy.log`), keeps a valid HNSW index, and drops and rebuilds an invalid
one. If the finisher on main has already exited, start it again in its post phase:
`systemd-run --unit=sl-live-copy-finish-969 --collect --property=Restart=no --setenv=HOME=/root
--setenv=PATH=… --setenv=PHASE=post --setenv=T_READY=<when the 89 tables were ready> /root/.sl-pg/live-copy/finish.sh`.

What happened on 2026-11-25: all 89 tables were ready at 09:03 UTC. The first HNSW build asked for a fixed 45 GB
on top of 15 GB of `shared_buffers` on the 61 GB box, the kernel killed the checkpointer at 09:10, systemd ended
the unit, and Postgres stayed down until 10:33. The finisher had also exited at 09:05 on a false "could not
start" (its ssh start line never returned). No caller used the box. Since then: build memory is worked out from
the box, the unit has `OOMPolicy=continue` (`systemd/postgresql-oom.conf`; installed by hand on `sl-pg-1` that
day, on any other box by the two commands in that file or the next `install.sh` run), and the start line returns.

A fast build of the page-vector index needs its graph in memory (33 GB index; 40 GB was enough on 25 November
under `shared_buffers = 8GB`). Under the steady profile on a 61 GB box the budget is 38 GB: if `hnsw.log`
says the graph no longer fits, the build finishes on disk, slower. To get the fast build back, set
`15-memory.conf` aside, restart Postgres (8 GB of `shared_buffers` from `10-tuning.conf`), run the build, put the
file back and restart once more.

## Resume the rewriters by hand

`finish.sh` does it when the copy has finished. If it failed: on main `bash /root/.sl-pg/live-copy/rewriters.sh
resume`; on gex45, l7a and cloudlayer nothing was paused on 2026-11-25 (their crontabs had no bulk Supabase
rewriter). Each box kept its crontab as `/root/crontab.pre-969.<time>`.

## WAL on our side during the copy

The copy writes about 150 GB of WAL on `sl-pg-1` (inserts, primary keys), then the post-data and HNSW builds add
their own. Decided 2026-11-25:
- **Archive (pgBackRest):** left on. `archive-async=y` with `process-max=12` pushes to the bucket at hundreds of
  MB/s (a full backup of 186 GB took 3 min 45 s), faster than the copy arrives (about 18 MB/s). If it ever fell
  behind, `archive-push-queue-max=40GB` makes pgBackRest drop WAL rather than let `pg_wal` grow past 40 GB: the
  disk cannot fill from the archive. A gap would only matter for a restore to a point inside the copy, which no
  one needs: #968 takes a fresh full backup afterwards. The backup timer is off during the copy (a differential
  against the old database's full would upload everything); `post-copy.sh` puts it back.
- **`sl-pg-2`:** left to follow. It streams the copy over the private network; its slot on `sl-pg-1` is capped at
  40 GB, so if it fell that far behind the slot would be invalidated and the primary's disk kept safe. It is
  rebuilt by #968 in any case. Its disk (301 GB) freed the old 186 GB database when it replayed the drop.
- **Disk:** 341 GB free on `sl-pg-1` after the drop. The finished copy is about 210–230 GB with every index, plus
  at most 16 GB of `pg_wal` (`max_wal_size`), 40 GB for `sl-pg-2`'s slot and 40 GB of archive queue in the worst
  case. The guard stops the copy under 40 GB free.

## Are both sides equal, and how far behind (#968)

- **`equality.py`** (sl-pg-1, as root): `python3 -I equality.py`. For each published table, counts on both sides
  started together, and md5 per row for 1,000 keys drawn on ours and 1,000 drawn on Supabase, compared key by key.
  Read only on Supabase (`BEGIN READ ONLY`, a statement timeout, no scan of a table over 5 GB: those get the
  planner's estimate, and the keys drawn on Supabase show whether any of its rows are missing on ours). Writes
  `/var/lib/sl-postgres/live-copy/equality-<time>.json`. Run it again before the switch is dated. 2026-11-25:
  89 of 89 equal (`equality-run2.json`), 7.5 min.
- **`behind-daily.sh`** (main, crontab line `# behind-daily-968`, 05:10 UTC): the last 24 hours of the guard's
  `behind` samples as a comment on #968, with the hours over 100 MB and the count of samples. Removes its own
  line after its run on 2026-11-28. `--dry-run` prints the comment.
