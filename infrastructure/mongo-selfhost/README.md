# Self-hosted MongoDB (v3 #346, stages 1 and 2)

The database production will move to from Atlas: MongoDB Community **9.0.7** (the version Atlas runs) as a
replica set on Hetzner, with MongoDB's search engine (`mongot`) for the four Atlas Search indexes, a
**follower** that keeps it level with Atlas until cutover, a daily dump and Percona backups off Hetzner with a twice-weekly
restore test, and alarms on ntfy. Stage 2 adds a TLS **listener** with per-caller passwords on `sl-db-2`/`sl-db-3` (so Vercel, the
pipeline boxes, CI and the Lambdas can reach the set), a **reverse follower** that keeps Atlas current after the
switch, and the cutover runbook, [`CUTOVER.md`](CUTOVER.md). Until the cutover nothing here writes to Atlas's `bookstore`.

No addresses, connection strings or secrets live in this directory. Every script reads them from files on
the box (below). Boxes are named, never addressed.

## What runs where

Replica set `rs0`, three members since 2026-11-17 (part 2 of stage 1):

| Member | Location | Role |
|---|---|---|
| `sl-db-2` (cax41) | Falkenstein | voting, priority 2: the primary when healthy |
| `sl-db-3` (cax41) | Falkenstein | voting, priority 1 |
| `sl-db-1` (cax41) | Helsinki | **hidden**, priority 0, voting: the off-location copy. Backups and the follower run here; the restore test runs on `sl-web-4` (below) |

A member in a different location from the other two is hidden and never primary: clients would otherwise
pay the 36 ms Helsinki–Falkenstein round trip on every write. It still votes, so losing one Falkenstein box
leaves two of three votes and a primary. Losing Falkenstein as a whole leaves no primary; `sl-db-1` then
holds a current copy and can be forced primary by hand (`rs.reconfig(cfg, {force: true})`).

| Box | What | Unit |
|---|---|---|
| `sl-db-1` (cax41, Helsinki, Ubuntu 24.04 arm64) | `mongod`, member of `rs0` | `mongod.service` |
| | `mongot` 1.70.6 community (search) | `mongot.service` |
| | Percona Backup for MongoDB 2.17.0 agent | `pbm-agent.service` (+ `pbm-agent.override.conf`) |
| | follower, half 1: Atlas change stream → journal | `sl-follower-record.service` |
| | follower, half 2: journal → local `bookstore` | `sl-follower-apply.service` |
| | alarms, every 5 min | `sl-alarms.timer` |
| | rotated `mongod` logs copied to the bucket, 01:10 UTC (every member) | `sl-ship-logs.timer` |
| | daily backup 01:00 UTC, fallback dump 22:30 UTC, monthly copy the 1st 23:00 UTC | `sl-backup-daily.timer`, `sl-backup-fallback.timer`, `sl-monthly-copy.timer` (`sl-restore-test.timer` disabled here since 2026-11-22) |
| `sl-web-4` (cax41, Falkenstein, not a member) | restore test Wed+Sun 03:30 UTC: scratch `mongod` on 127.0.0.1:27217 only, data deleted when the test ends; point-in-time drill quarterly (first Tuesday of Jan/Apr/Jul/Oct, 09:00 UTC) on 127.0.0.1:27218 | `sl-restore-test.timer`, `sl-pitr-drill.timer`, built by `backup/install-restore-box.sh` |
| `sl-db-2`, `sl-db-3` | `mongod`, `mongot`, `pbm-agent` (each pinned to its own member), alarms | built by `install-member.sh` |

Listeners: `mongod` on 127.0.0.1 and the private-network address only; `mongot` (gRPC 27028, health 8080,
metrics 9946) and the restore-test scratch `mongod` (27217) on 127.0.0.1 only. The Hetzner firewall lets in
ssh from main and cloudlayer. Since 2026-11-20 a second firewall, `sl-db-listener`, on `sl-db-2` and `sl-db-3` only,
also opens the listener port to everyone (see Listener); `mongod`'s own port stays private. Change neither by hand
outside a #346 step.

### Files on the box

| Path | What |
|---|---|
| `/etc/mongod.conf` | from `conf/mongod.conf` (`${PRIVATE_IP}` filled in) |
| `/etc/mongod.keyfile` | replica-set keyfile (400, mongodb). Copy it to a new member before it joins |
| `/etc/sl-mongo/{admin,app,follower,mongot,monitor,pbm}.pw` | one password per user, generated on the box (`openssl rand -hex 24`), mode 600 |
| `/etc/sl-mongo/atlas.uri` | Atlas connection string for the follower (640 root:slfollow) |
| `/etc/sl-mongo/s3.env` | backup bucket key (Scaleway, scoped to its own project) and bucket name |
| `/etc/sl-mongo/mongorestore.yaml` | admin URI for mongorestore (600) |
| `/etc/default/pbm-agent` | `PBM_MONGODB_URI` for the agent and the `pbm` CLI (600) |
| `/etc/mongot/config.yml`, `/etc/mongot/secrets/passwordFile` | from `conf/mongot-config.yml` |
| `/usr/local/sbin/sl-mongosh` | mongosh as admin; reads the password inside mongosh |
| `/opt/sl-follower/` | `follower/*.mjs` + `npm install` (mongodb driver 6.22.0; the pin is `follower/package.json`, and a box keeps the version it installed until `npm install` is run there again) |
| `/opt/sl-mongo/{backup,alarms,ops}/` | `backup/*`, `alarms/*`, `ops/health.sh` |
| `/opt/sl-mongo/ntfy.sh` | copy of the repo's `scripts/lib/ntfy.sh`, the one shell sender for alarms (#444) |
| `/etc/sl-mongo/ntfy.env` | `NTFY_URL` and `NTFY_TOKEN` (600 root), written by `scripts/maintenance/install-ntfy-env.sh --env-file=/etc/sl-mongo/ntfy.env` with the values on stdin |
| `/var/lib/sl-follower/` | journal, `apply-state.json`, `lag-YYYY-MM-DD.ndjson`, `alerts.ndjson`, `repair/` |
| `/etc/mongod-tls/` | `sl-db-2`/`sl-db-3`: `mongod`'s self-signed certificate behind haproxy (750 root:mongodb; mongod cannot read `/etc/sl-mongo`) |
| `/etc/sl-mongo/listener.env` | `sl-db-2`/`sl-db-3`: the listener's name, ports and pinned sources (setup-member.sh) |
| `/etc/haproxy/certs/listener.pem` | `sl-db-2`/`sl-db-3`: the public certificate, pushed from main |
| `/etc/sl-mongo/self.uri`, `reverse.pw` | `sl-db-1`: the reverse follower's URI for our set (user `reverse`, 640 root:slfollow) |
| `/var/lib/sl-reverse/` | `sl-db-1`: the reverse follower's journal, state, lag and alerts (same layout as `/var/lib/sl-follower/`) |
| `/var/lib/sl-backup/` | `last-backup.json`, `manifest-<backup>.json`, `restore-test.json`, `last-fallback.json`, `last-logship.json`, `last-monthly.json` (`sl-db-1`); `pitr-drill.json` (`sl-web-4`) |

**Long commands over ssh**: a plain `ssh box 'nohup … &'` hangs holding the session open. Detach fully:
`timeout 15 ssh -n box '(setsid nohup bash -c "…; echo \$? > /var/tmp/x.exit" >/var/tmp/x.log 2>&1 </dev/null &)'`.
`pkill -f`/`pgrep -f` inside an ssh command match that command itself; use a `[b]racket` pattern.
`pbm` on the box needs its environment first: `set -a; . /etc/default/pbm-agent; set +a`.

**Never print a password.** Read config with the secret lines masked, e.g.
`sed -E 's#(://[^:]*:)[^@]*@#\1***@#' /etc/default/pbm-agent`. `pbm` reads `PBM_MONGODB_URI` from the
environment; never pass `--mongodb-uri` (argv shows in `ps`). Stage 0 leaked two passwords by reading config
files whole.

### Users

| User | Roles | Used by |
|---|---|---|
| `admin` | root | humans, restores |
| `follower` | readWrite + dbAdmin on `bookstore`, read `local`, clusterMonitor | the follower, `sync-tools.mjs` |
| `mongot` | searchCoordinator | mongot |
| `pbm` | PBM's documented set incl. `pbmAnyAction` | pbm-agent, backup scripts |
| `monitor` | clusterMonitor, read `local` and `bookstore` | alarms |
| `app` | readWrite on `bookstore` | stage 1's single app user; the cutover uses the per-kind users below |
| `reverse` | read `bookstore` (and the scratch `sl_revtest`) | the reverse follower's recorder (created by hand on 2026-11-20, password in `reverse.pw`) |
| `web`, `pipeline`, `ci`, `lambda`, `laptop`, `probe`, `webbox` | per caller kind, see Listener | callers through the listener, and the web boxes over the private network (`listener/users.js`)  `probe` (read on `bookstore`) is also the login of the laptop's read-only shell, `scripts/maintenance/db-shell.sh` |

## Upkeep

What keeps this database healthy now that it is production (since 2026-11-24, #346), who does each thing, and
how to tell it worked. Nothing here is urgent work: an alarm is. This is the list of what must keep happening.

**Done by machines, checked by an alarm**

| What | When | Tells you it failed |
|---|---|---|
| Health checks on every member (`alarms/check.sh`) | every 5 min | a page (table under Alarms) |
| Watch on those health checks, from main (`alarms/watch-members.sh`) | hourly | a page titled "database alarms: not running" |
| Old copies in the two backup buckets (this one and Postgres's), from main (`alarms/watch-bucket-versions.sh`). Since 2026-12-02 both buckets keep a deleted or overwritten backup for 7 days (versioning, plus the lifecycle rule `old-versions-7-days`, about EUR 15 a month). To get one back: `aws s3api list-object-versions --prefix <key>`, then copy the version by its id. A box's own key can still delete old versions, so this covers a wrong script, not a stolen key (#833) | weekly, Thu 09:17 UTC | a page titled "backup buckets: old copies": versioning off, the rule gone, or old copies above the limit (the expiry is not running) |
| History: every member read from main into `db_metrics` and a daily file (`ops/collect.mjs`) | every 5 min | no page. A gap in the rows is the evidence, and `/var/log/sourcelibrary/db-metrics.log` on main says which member did not answer |
| Slow-query digest: each member's slow-op log for the day before, reduced to query shapes on the member, from main into `db_slow_queries` and a daily file (`ops/slow-digest.mjs`, #833 item 2) | daily 00:40 UTC | no page. The database page says when the newest digest is over 36 h old or a member was missing; `/var/log/sourcelibrary/db-slow-queries.log` on main has each run. A NEW shape over the threshold opens one GitHub issue, closed by the next clean day |
| Backup of record: full dump to the off-site bucket (`backup/fallback-dump.sh`, on `sl-db-1`) | daily 22:30 UTC | `backup-old` |
| PBM base backup and one-minute oplog slices (`backup/backup-daily.sh`) | daily 01:00 UTC, slices always | `backup-old` |
| Restore test: the newest dump restored and counted on `sl-web-4` (`backup/restore-test.sh`) | Wed and Sun 03:30 UTC | `restore-test-failed` |
| `mongod` logs copied off each member to the bucket, kept 90 days (`backup/ship-logs.sh`; Logs) | daily 01:10 UTC | a page titled "log copy failed", or `logs-not-copied` when the timer itself stopped |
| Listener certificate renewed on main and pushed to the members | about 30 days before it ends | `listener-cert` |
| Security updates installed (not restarted into: see Patching) | daily, unattended | `restart-waiting` after 30 days of uptime |
| Copy of every write to Atlas, the way back (Reverse follower) | always, until Atlas is retired | `follower-stopped`, `follower-behind`, `follower-gap` |

The health checks cannot report their own timer stopping, and a member can stay healthy with its alarms off (its
disk, cache, listener and backups then go unwatched). `alarms/watch-members.sh` runs hourly on main for that: it
reads each member's last alarm run over ssh and pages when one is over 15 minutes old, failed, or unreadable.
Nothing watches main's cron in turn; the weekly look below shows "last alarm run" on each member.

**First rolling restart, 2026-11-24 09:14–09:26 UTC** (kernel 6.8.0-138 to -149, 7–9 services waiting per box):
`sl-db-1`, `sl-db-3`, then `rs.stepDown(600)` and `sl-db-2`, each with `ops/restart-member.sh`. Healthy again
(SECONDARY, caught up, search SERVING) after 63 s, 69 s and 59 s. A client on the public listener ran through
the primary's turn: 2,084 inserts and 4,168 reads in 7 minutes with no error, slowest insert 973 ms; the primary
moved to `sl-db-3` in 161 ms and came back by priority 17 s after `sl-db-2` was healthy. No alarm paged.

**Done by a person or a session**

| What | How often | How | It worked when |
|---|---|---|---|
| Is the database all right? | whenever somebody asks, and before any planned work | https://sourcelibrary.org/platform/admin/database (platform sign-in): the set now, and each member over 6 hours to 30 days, from `db_metrics` | the newest sample is under 10 minutes old, every member answers, no alarm is firing. The page pages nobody; a red banner means the collector on main stopped (History, in the first table) |
| Look at a document by hand (what Atlas's Data Explorer was for) | when needed | on the laptop: `bash scripts/maintenance/db-shell.sh` (interactive), or with `--eval '...'` or `--file q.js`. It signs in as `probe`, which can only read; the login comes from secret-lover (`SL_DB_PROBE_URI`, project `sourcelibrary`), so Touch ID asks once | the banner says `read-only shell on bookstore (login: probe)`; an update or insert answers `Unauthorized` |
| Weekly look | weekly, 5 min | `bash /opt/sl-mongo/ops/health.sh` on each member | no failed unit, no alarm firing, last alarm run under 5 min ago, and nothing has moved toward its limit since last week (disk, oplog window, cache, listener connections, collection scans) |
| Rolling restart | when `restart-waiting` fires, or monthly | `ops/restart-member.sh` per member: hidden member, other secondary, then `rs.stepDown(600)` and the old primary (Patching; 600 because the helper waits up to 5 min for the alarm boundary) | each run ends `DONE`, `restart still needed: no`, and `health.sh` is clean on all three |
| Version check | monthly | `apt-mark showhold` on a member lists the held packages; read the MongoDB 9.0 and PBM release notes | a fix we need is installed by a rolling restart; a PBM release that supports 9.0 is the day to test `METHOD=pbm restore-test.sh` (Backups) |
| Failover drill | quarterly, and after any change to the listener or the set's configuration | `node ops/failover-drill.mjs <uri file>` from outside Hetzner, then `rs.stepDown(60)` on the primary | `FAILOVER DRILL PASS`: no error, every insert found, the primary moved away and back |
| Point-in-time restore drill | quarterly, by `sl-pitr-drill.timer` on `sl-web-4` | `backup/pitr-drill.sh` (Point-in-time restore; about 3 h). It needs no hand: its marker is the database page's 5-minute row. To drill with your own markers, see Point-in-time restore | `pitr-drills/latest.json` in the bucket says `ok: true` |
| Monthly copy | the 1st, by `sl-monthly-copy.timer` on `sl-db-1` | `backup/monthly-copy.sh` (Backups, Monthly copies) | `monthly/<YYYY-MM>/copy.json` in the bucket; `monthly-copy-missing` is quiet |
| Listener access check | quarterly, and after any change to users or haproxy | `listener/check-listener.mjs` (Listener, "Prove it") | `LISTENER CHECK PASS` from a pinned box and from one that is not |
| Search index definitions | after any change to a search index, and monthly | from main's checkout: `node --env-file=.env.production.local infrastructure/mongo-selfhost/search/search-indexes.mjs` | exit 0, the four live definitions match `search/definitions.json`; exit 3 names the index that differs (apply the file's definition, or refresh the file with `--print` in a PR) |
| Alarm path test | quarterly | `ALARM_TEST=mongod-down /opt/sl-mongo/alarms/check.sh` on one member | the phone gets the page and then "cleared" |
| Passwords | yearly, and at once for a caller whose secret may have leaked | `listener/users.js` updates a user in place; then the caller's own secret store | the caller reads and writes with the new password and is refused with the old one |
| Query audit | per #704, and when the slow-query issue opens | the database page's Slow queries section (top shapes for the day and the week, every collection scan, unused indexes, each with its caller); by hand for one day: `node --env-file=.env.production.local infrastructure/mongo-selfhost/ops/slow-digest.mjs --day YYYY-MM-DD --dry` on main | each scan has an index or a reason |

**Limits to watch** (values on 2026-11-24, the first day as production):

| Limit | Now | Alarm | What to do as it gets close |
|---|---|---|---|
| Disk | 50–52 % of 301 GB | 75 % | the search indexes (70 GB) can move to their own volume; a larger box is a rolling replacement (Joining members) |
| Oplog window | 29 h | under 24 h | raise `oplogSizeMB` (40 GB now) with `replSetResizeOplog`, one member at a time; the window is also how long a member can be away and still catch up without a full copy |
| Listener connections | about 1,100 of 4,000 on the primary at a weekday morning peak; about 240 source addresses, the largest holding about 100 of the 400 allowed per address | 75 % | the website holds up to 3 pooled connections per running instance (`src/lib/mongodb.ts`); raise haproxy `maxconn` (`mongod` allows 25,600) |
| Cache | about 80 % of 12 GiB, under 3 % dirty | 95 % full or 20 % dirty, twice | 80 % is WiredTiger's normal resting level; sustained pressure means a scan (find it in `mongod.log`) or a box that needs more memory |

## Build a box (what was done on `sl-db-1`, 2026-11-16)

1. **Packages** (MongoDB's own arm64 repo for noble; hold the version Atlas runs, even when a newer 9.0.x exists):
   ```bash
   curl -fsSL https://pgp.mongodb.com/server-9.asc | gpg --batch --yes -o /usr/share/keyrings/mongodb-server-9.gpg --dearmor
   echo "deb [ arch=amd64,arm64 signed-by=/usr/share/keyrings/mongodb-server-9.gpg ] https://repo.mongodb.org/apt/ubuntu noble/mongodb-org/9.0 multiverse" > /etc/apt/sources.list.d/mongodb-org-9.0.list
   apt-get update; V=9.0.7
   apt-get install -y mongodb-org=$V mongodb-org-server=$V mongodb-org-mongos=$V mongodb-org-database=$V mongodb-org-tools=$V mongodb-org-shell=$V mongodb-org-database-tools-extra=$V mongodb-mongosh mongodb-database-tools
   apt-mark hold mongodb-org mongodb-org-server mongodb-org-mongos mongodb-org-database mongodb-org-tools mongodb-org-shell
   ```
   Trap: `apt-cache policy … | head` under `set -o pipefail` kills the script (SIGPIPE).
2. **Replica set**: keyfile; passwords into `/etc/sl-mongo/*.pw`; start once without `security:`;
   `rs.initiate({_id:'rs0', members:[{_id:0, host:'<private address>:27017'}]})` (the private address, so
   later members can reach it); create `admin`; add `security:` and restart. Then the other users.
   `blockCompressor: zstd` saves disk against Atlas's snappy; `cacheSizeGB: 12` leaves room for mongot's
   6 GB heap and the restore-test scratch instance.
3. **mongot**: the community tarball (`mongot_community_1.70.6_linux_aarch64.tgz`), signature checked against
   MongoDB's Atlas Search key (`https://pgp.mongodb.com/atlas-search.asc`, fingerprint
   `55C5 8636 FD6C EE2B 789B 6F49 516C 2412 904B 6C26`), unpacked to `/opt/mongot-1.70.6`, symlink `/opt/mongot`,
   system user `mongot`, `systemd/mongot.service`.
4. **PBM**: `percona-backup-mongodb_2.17.0-1.noble_arm64.deb` from `repo.percona.com`, SHA-256 checked against
   the repo's `Packages` index; `/etc/default/pbm-agent`; `systemd/pbm-agent.override.conf` (the package's unit
   names user `mongod`, which Ubuntu's MongoDB package does not create; ours is `mongodb`).
5. **Reboot once before loading data** and check `systemctl is-active mongod mongot pbm-agent`.
   (`sl-db-1`: all three came back by themselves, 2026-11-16 09:06.)
6. **Node 22** (NodeSource) and the follower in `/opt/sl-follower`; system user `slfollow`; the two follower units.
7. `conf/logrotate-sl-mongo` → `/etc/logrotate.d/sl-mongo`.

## Initial load

From our restic backups on main, streamed over ssh into `mongorestore` on the box, one stream at a time,
nothing unpacked on main (`nice -n 19 ionice -c3`), **all collections** (personal data included; this is the
production copy). Order: daily `books` snapshot, Monday "everything else" archive (excluding the collections
that have their own snapshot), then the Sunday corpus-text archives (`first_translation_attempts`,
`gallery_images`, `entities`, `chapter_texts`, `page_revisions`, `pages`). The stage 0 driver
(sl-web-1:`/root/stage0/RUNBOOK.md`) is the template; use the newest snapshot of each tag.
Trap: restic under systemd has no `$HOME`; set `XDG_CACHE_HOME` or it runs without a cache.

## The follower

`mongosync` cannot be used: its licence covers migrating *into* Atlas and syncing between Atlas clusters,
and a self-managed destination must be Enterprise. So the follower is ours, in two halves joined by a journal
on disk:

- **`record.mjs`** holds the **one** change stream on Atlas's `bookstore` (whole database,
  `showExpandedEvents`, zlib wire compression) and appends one line per event: cluster time, operation,
  collection, `_id`, and for DDL the operation description. It never carries documents or update
  descriptions. The resume token is saved only after the events it covers are on disk.
- **`apply.mjs`** reads the journal in order. Data events between two DDL events fold into "sync these
  `_id`s"; for each it reads the **current** document from Atlas by `_id` (secondaryPreferred, causally after
  the newest event in the batch, at most 4 reads at once) and replaces the local copy, or deletes it if
  Atlas no longer has it. Replaying any stretch twice, or from before a dump was taken, converges. DDL is
  applied in order: `create` (views and capped collections included), `createIndexes`/`dropIndexes`
  (TTL included), `modify` (collMod, e.g. a TTL change), `rename` (pending ids follow the new name), `drop`.
  It **pages and stops** on `dropDatabase`, `invalidate`, a rename out of `bookstore` or an event type it
  does not know; it **pages and goes on** for Atlas Search index changes (mirror them on mongot by hand)
  and sharding events. A unique-key conflict (two documents swapping a key) is resolved by rewriting the
  stale local holder from Atlas.
- Tests: `tests/mongo-selfhost-follower.test.ts` (event planning) and `follower/e2e-test.sh` (the real
  recorder and applier between two scratch servers on the box: inserts, updates, deletes, replace, index
  create/drop, TTL change, capped create, rename, drop, a view, and a key swap; prints `E2E PASS`).

Operate:
```bash
systemctl status sl-follower-record sl-follower-apply
tail -5 /var/log/sl-follower/apply.log
jq '{applied_through, behind_s, last_batch_lag}' /var/lib/sl-follower/apply-state.json
jq '{last_event_t, heartbeat, gaps}' /var/lib/sl-follower/journal/recorder-state.json
```
Lag (event cluster time → applied) is logged per batch in `lag-YYYY-MM-DD.ndjson` with a sample of
per-event lags.

**Gap.** If Atlas's oplog rolls past the saved token (follower down longer than the oplog window, about
24 h on 2026-11-16), the recorder records `gap_open` and exits 3; the unit stays down and the alarm pages.
Recover: start a fresh stream (`START_AT` inside the window, state file moved aside), then queue the gap's
documents with `sync-tools.mjs gap-repair --since <gap start>` and confirm with `sync-tools.mjs verify`.
The same tool closed the gap of the initial load (Sunday corpus dumps start before the oldest point the
oplog still held).

**Applier stopped on an event** (`stopped_reason` in `apply-state.json`, exit 2): read the reason in
`alerts.ndjson`, act by hand, clear `stopped_reason`, start the unit.

**Convergence check**: `cd /opt/sl-follower && node sync-tools.mjs verify --out /var/lib/sl-follower/verify-<date>.json`
compares, for every collection: options, counts, index lists (TTL options included), and a field-for-field
sample (1,000 random documents; every document under 10,000), re-checking differences after 90 s so lag
is told apart from a bug.

**Whole-collection check** (`sync-tools.mjs hash-diff <coll>… [--dry-run]`): every document on both sides
is reduced server-side to `{_id, $toHashedIndexKey($$ROOT)}`, in `_id` ranges, so only ids and 8-byte hashes
cross the wire (all 36.2M `pages`: about 0.8 GB from Atlas, ~30 min). Differing ids are queued for the
applier. Use it when a sample finds a difference that lag does not explain: the initial load's gap repair
can only find documents through an indexed timestamp, and a field changed without one (on 2026-11-15,
`pages.read_count` and image upgrades) is invisible to it.

Traps met building it:
- **Never filter `_id` by type on Atlas** (`{_id: {$not: {$type: 'objectId'}}}`): the planner cannot bound
  it and FETCHes every document. On `pages` it ran 17 min on the Atlas secondary before it was killed. The
  tools bound each id type by range instead (`$gte`/`$lt` of the type's min and max).
- Atlas's timestamp indexes are descending; a `hint` must name them as they are (`{updated_at: -1}`).
- The applier's batch of ids is sliced (2,000 at a time): one 20,000-id `chapter_texts` batch ran the
  2 GB heap out, and the OOM'd process stayed systemd-`active`. The alarm watches the heartbeat, not the unit.

## Listener (stage 2)

The set's callers outside Hetzner reach it through a TLS listener on `sl-db-2` and `sl-db-3` (option A of the
2026-11-17 plan; approved by Derek 2026-11-20). `sl-db-1` has none: it is hidden and never primary.

```
client --TLS (public certificate, SNI = the member's listener name)--> haproxy :listener port
haproxy --PROXY v2 + TLS (SNI passed on)--> mongod proxyPort
```

- **haproxy faces the internet, not `mongod`**: it speaks only TLS, so a plaintext client is refused at the
  handshake. `mongod` stays `allowTLS`, and every private-network client (members, followers, mongot, PBM, alarms)
  connects as before. `listener/haproxy.cfg`, set up per member by `listener/setup-member.sh` (reads
  `/etc/sl-mongo/listener.env`; it does not restart `mongod`: restart secondaries first, step the primary down last).
- **Horizons**: `mongod` picks the replica-set horizon from the SNI, so a client that came in through the listener
  is told the members' listener names, never their private addresses.
- **The certificate** is Let's Encrypt, issued and renewed on main (`certbot.timer`) with a DNS-01 challenge
  (`listener/acme-dns-hook.sh`; main holds the DNS token, the database boxes never see it) and pushed to both
  members by the deploy hook `listener/push-cert.sh` (a haproxy reload keeps open connections).
- **Users**, one per caller kind so a leaked password is revoked for one kind only (`listener/users.js`, run as
  admin against the primary; passwords generated on the box, never printed; re-running updates in place):

  | User | Roles | Caller | Fixed address |
  |---|---|---|---|
  | `web` | readWrite `bookstore` | Vercel (production and previews) | no |
  | `pipeline` | readWrite + dbAdmin `bookstore`, clusterMonitor | main, gex45, l7a, cloudlayer | **yes, pinned** |
  | `ci` | `slCiWriter` (read, plus the updates articles-cited-pages makes) | GitHub Actions | no |
  | `lambda` | readWrite `bookstore` | the AWS Lambda processors | no |
  | `laptop` | readWrite `bookstore` | Derek's laptop, the decisions sync | no |
  | `probe` | read `bookstore` | cutover checks, timed reads | no |
  | `webbox` | `slWebBox`: read `bookstore`; `insert`, `createIndex` on `api_usage`; `insert`, `update` on `analytics_agent_requests` | the web boxes `sl-web-2`, `sl-web-3`, over the private network, not the listener (#886) | **yes, pinned** like `pipeline` |

  **Pinning**: behind haproxy `mongod` sees every client as 127.0.0.1, so `clientSource` cannot pin. Instead
  haproxy sends the pinned boxes' connections (`pinned-sources.lst`, from `PIPELINE_SOURCES`) to `mongod`'s private
  address and everyone else to loopback, and `pipeline` may sign in only on the private address
  (`serverAddress` restriction). The callers without a fixed address get TLS and a password only.
  The list has five entries, not four: the four boxes in the table, and the members' private network range,
  so a box on that network counts as pinned too.
- **Prove it**: `node listener/check-listener.mjs --seeds <name:port,…> --probe-pw <file> [--pipeline-pw <file>
  --expect-pipeline ok|refused]` checks that TLS + password works and discovery returns listener names, that no
  password and a wrong password are refused, that plaintext is refused, and the `pipeline` pin. Run on 2026-11-20
  over the private network with the firewall closed, then from main (pinned: `ok`) and from a box that is not pinned
  (`refused`): `LISTENER CHECK PASS` each time. Run again on 2026-11-24, the first production day, from main
  (`ok`) and from the laptop, whose outgoing address was first checked against the list (`refused`): pass both
  times. From a box that is not pinned, read the two passwords from main into the check's file descriptors
  (`--probe-pw <(ssh main 'cat …')`) so the `pipeline` password never rests on that box.

## Reverse follower (stage 2, after the cutover)

The same two programs as the forward follower, pointed the other way: `sl-reverse-record.service` holds the change
stream on **our** `bookstore` (`/etc/sl-mongo/self.uri`, user `reverse`) into `/var/lib/sl-reverse/journal`, and
`sl-reverse-apply.service` (`DIRECTION=reverse`) reads each changed document from our set and replaces or deletes it
on Atlas (`/etc/sl-mongo/atlas.uri`). Atlas then stays a current way back for a month. Both units are installed on
`sl-db-1` by CUTOVER.md "Before the day" step 1 and stay **disabled** until window step 7.

- **`START_AT`**: the first start needs the cluster time to begin from (`T_switch`, CUTOVER.md), set with
  `systemctl edit sl-reverse-record`; without it, and with no saved token, the recorder exits 3 and stays down.
  Starting early only replays writes, which converges.
- **The two directions must never apply at once**: each would copy the other's writes back, and the journals grow
  without end (`follower/e2e-loop-test.sh` reproduces it with the guard bypassed). Three guards: the reverse units
  `Conflicts=` the forward ones (starting one stops the other); both appliers take the same lock file
  (`/var/lib/sl-follower/apply.lock`) and the second exits 4; and an applier whose source and target are the same
  replica set exits 4. The loop test proves the guards (`LOOP TEST PASS`).
- **Alarms follow the enabled direction**: when `sl-reverse-apply` is enabled, `alarms/check.sh` watches
  `/var/lib/sl-reverse` and the reverse units instead of the forward ones (same alarm names).
- **Scratch test, 2026-11-20** (`follower/scratch-test.mjs`, database `sl_revtest` on both sides, never `bookstore`):
  105,917 operations in 90 min (15,886 deletes, 38,304 updates, 10,573 replaces); lag p50 2.2 s, p95 3.4 s, max
  65 s across a member restart; no gaps; a SIGKILL and a 2 h 42 min stop both resumed without loss; every document
  and index equal at the end. The scratch `sl_revtest` on Atlas was left in place (no drops by rule).
  Trap: units started with `systemd-run` (transient) vanish when stopped, so a driver cannot "stop, wait, start" them;
  restart a stopped transient unit by hand, or test with installed units.

## Search

Four indexes from the Atlas definitions (`$listSearchIndexes` → `latestDefinition`), created with
`createSearchIndex` against the local `mongod` once the data is loaded; `pages_search` takes about 40 min.
The definitions are in `/opt/mongot-dl/search-defs-local.json` on the box. After they are READY,
`touch /var/lib/sl-alarms/search-expected` arms the not-READY alarm. A search index changed on Atlas is not
mirrored automatically: the follower pages, and the index is updated here by hand.

## Backups

- **How long each kind is kept** (read from the code and the bucket, 2026-11-24, v3 #942):

  | Kind | Kept | Set by |
  |---|---|---|
  | PBM base backups | newest 7, plus the newest of each of the last 4 ISO weeks: 7 days now (2026-11-18 to 11-24, the set began 11-16), about 3 to 4 weeks once a month has passed | `backup-daily.sh` (PBM's own `lifecycle` is off) |
  | PBM oplog slices (one minute each) | from the oldest kept base backup on (`pbm delete-pitr --older-than` that backup): today 2026-11-18 01:58 onward | `backup-daily.sh` |
  | Fallback dumps (the backup of record) and their manifests | newest 7 | `fallback-dump.sh` |
  | Monthly copies | 13 months (396 days) | the bucket lifecycle rule `monthly-13-months`, prefix `monthly/` only |
  | `mongod` logs | 90 days | `ship-logs.sh` |

  A point-in-time restore needs a fallback dump before the chosen minute **and** the slices after it, so the
  window it can reach is the last 7 days, not the slices' 3 to 4 weeks.
- **Daily** (`backup/backup-daily.sh`): `pbm backup` (logical, zstd level 9) to a private bucket at
  Scaleway (Amsterdam, `ONEZONE_IA`, own project, a key that can touch that project only). Right after, it
  counts every collection **at the backup's own consistency point** (snapshot read at `last_write_ts`) into
  `manifests/<backup>.json` beside the backup. Retention: newest 7 plus the newest of each of the last 4 ISO
  weeks; oplog slices older than the oldest kept backup go with it.
- **Point in time**: PITR (1-minute oplog slices) is switched on after the first full backup.
  Restore to a time: `pbm config --set pitr.enabled=false`, then
  `pbm restore -y --time=<UTC> [--ns=db.coll] --wait` (`-y` is required without a tty).
- **Restoring the fallback dump: do NOT use `mongorestore --oplogReplay`.** On 9.0 its `applyOps` stops at the
  first update of a document the dump does not hold, and a fuzzy dump always has some: a document updated and
  then deleted while the dump ran is missing from the dump, and its delete comes later in the same oplog
  (`Update of non-mod failed`; the first two full restore tests, 2026-11-16, after all 107.69M documents were
  in). `oplogApplicationMode: "InitialSync"` does not help. It also refuses `--nsInclude`/`--nsExclude`. Instead,
  as `restore-test.sh` does, in one download:
  ```
  aws s3 cp s3://$S3_BUCKET/fallback/<name>.archive.gz - | gunzip \
    | python3 backup/archive-tee.py meta.json oplog.bson \
    | mongorestore --config <yaml> --archive --drop --nsExclude 'admin.system.*' --nsExclude bookstore.presence
  node backup/oplog-replay.mjs oplog.bson <uri-file> bookstore.presence
  META=meta.json ONLY=bookstore.presence EPHEMERAL=bookstore.presence mongosh ... backup/build-indexes.js
  ```
  `archive-tee.py` passes the archive through and writes its prelude (each collection's options and indexes)
  and its captured oplog to files. `oplog-replay.mjs` replays that oplog with initial-sync rules: an update of a
  missing document is skipped (counted as `missing`), inserts replace, two-phase index builds become one
  `createIndexes`; anything else that fails stops it. Sign in as `__system` with the target's keyfile
  (`authSource=local`); with production's users left out (`admin.system.*`), recreate the users you need.
- **The dump holds no search indexes.** `mongodump` does not write `__mdb_internal_search` (mongot's catalog of
  index definitions and state), though the manifest counts it; the restore test leaves it out of the comparison
  (`NOT_DUMPED`). The definitions are saved beside each dump as `manifests/search-defs-<name>.json`
  (`$listSearchIndexes` → `latestDefinition`); after a restore, `createSearchIndex` each one and wait for READY
  (see Search; `pages_search` takes about 40 min).
- **`bookstore.presence` is left out and recreated empty** (`build-indexes.js` with `ONLY`). It is the "readers
  here now" heartbeat (TTL of minutes) with a unique `visitor_id` that moves to a new `_id` when a visitor
  returns, so a fuzzy dump plus replay cannot satisfy its unique index. It refills within minutes. For the PBM
  path, pass `--ns` with every other namespace from the manifest (PBM has no exclude flag).
- **Daily fallback** (`backup/fallback-dump.sh`, 22:30 UTC): a `mongodump --oplog --gzip --archive` of the
  whole set, streamed to the bucket (`fallback/<name>.archive.gz`, newest 7 kept), with its own count manifest
  (`manifests/fallback-<name>.json`, taken at the cluster time `mongodump` exited; `hot` records the inserts
  and deletes of the 60 s before it, the most a restored count may differ by).
- **Monthly copies** (`backup/monthly-copy.sh`, the 1st at 23:00 UTC, after that night's dump; v3 #942): the newest
  fallback dump, its count manifest and its search definitions are copied, server side, to
  `monthly/<YYYY-MM>/` in **GLACIER**, and each copy is checked against its source by size and ETag (the copy uses
  the dump's own 128 MB parts, so the ETag must come out equal). `monthly/<YYYY-MM>/copy.json` (ONEZONE_IA) records
  it; a month that holds a dump is never overwritten. Kept 13 months by the lifecycle rule `monthly-13-months`. Seeded
  2026-11-24 with `2026-11-24T223112Z` (42.1 GB). The alarm `monthly-copy-missing` fires from the 3rd of a month
  without its copy. **Locked** (v3 #2246): each dump and its count manifest carry a COMPLIANCE retention ending 390
  days after that object was copied, 6 days before the lifecycle rule acts. Until then nobody can delete that version
  or lift the lock early, with any key, the account owner included (the provider's one exception: closing the
  account). A plain delete only hides it behind a delete marker; remove the marker to get it back. The search
  definitions and `copy.json` are not locked, nor is anything outside `monthly/`. Object Lock on the bucket is
  permanent: it cannot be turned off, and versioning can never be suspended there. Never set a default retention on
  the bucket: every nightly dump and PBM slice would then be undeletable. To read a lock:
  `aws s3api get-object-retention --bucket $S3_BUCKET --key <key>`. **To restore one**, first bring it back from GLACIER (hours; billed per GB):
  `aws s3api restore-object --bucket $S3_BUCKET --key monthly/<YYYY-MM>/<name>.archive.gz --restore-request Days=3`,
  wait until `head-object` shows `ongoing-request="false"`, then restore it as the restore test does (above).
- **PBM cannot restore its own backup on 9.0 (2026-11-16).** Three restores of backup
  `2026-11-16T13:21:59Z` stopped in oplog replay with `Update of non-mod failed` (scratch `mongod` log), each
  time on an update of a document whose insert *is* in the backup's oplog (checked in the bucket) but was not
  applied: the agent log shows replay starting from a chunk well after the backup's `first_write_ts`. PBM 2.17
  does not list 9.0 as supported. So the **fallback dump is the backup of record** and the restore test
  (Wed and Sun) restores it; PBM keeps running (daily base + PITR slices) and can be tested by hand with
  `METHOD=pbm restore-test.sh`, until a PBM release supports 9.0. Do not rely on a PBM point-in-time restore.
- **Restore test** (Wed and Sun 03:30 UTC; `backup/restore-test.sh`, `METHOD=fallback` by default) runs on
  **`sl-web-4`**, not on a member, since 2026-11-22: once `mongot`'s indexes were built (70 GB), `sl-db-1` had 144 GB
  free against about 100 GB for the restored copy plus 60 GB to spare, and the test refused (rightly: the restore
  would have taken the box past its 75 % alarm). `sl-web-4` holds only the bucket key (`/etc/sl-mongo/s3.env`) and
  the alarm topic (`ntfy.env`), no password of the live set; set it up with `backup/install-restore-box.sh`. The
  restored copy (personal data included) exists only while the test runs and is deleted at the end. The result
  goes to `restore-tests/<date>.json` and `restore-tests/latest.json` in the bucket; `sl-db-1`'s `check.sh` copies
  `latest.json` to its own `restore-test.json` every 30 min while its own timer is off, so the `restore-test-failed`
  alarm still pages from `sl-db-1`, and it also fires when the newest result is over 108 h old (the restore box
  stopped testing). The test restores the
  newest fallback dump into a scratch `mongod` (127.0.0.1:27217, its own `rs0`, which PBM needs; TTL monitor off
  so aged rows are not deleted under the check) by the procedure above, in one pass (the whole ~40 GB archive is
  downloaded: why it runs twice a week, not nightly), compares every collection's count (within the manifest's
  `hot` tolerance) and index names with the manifest, and pages on any difference or when the newest backup is
  over 26 h old. `METHOD=pbm` restores in chunks of at most 15 GB, by default a rotating seventh of the large
  collections a night (`SCOPE=full|rotate`). On failure the scratch `mongod` and agent logs are kept as
  `/var/lib/sl-backup/restore-test-failed-*.log`. Result: `/var/lib/sl-backup/restore-test.json` and
  `restore-tests/<date>.json` in the bucket.

## Logs

`mongod` writes one log per member, `/var/log/mongodb/mongod.log`: every slow operation (over 100 ms, MongoDB's default, with
the query), every refused sign-in, every election, and the minutes before a crash. logrotate keeps 14 days of it on
the member's own disk (`conf/logrotate-sl-mongo`). That is the only copy unless it is sent somewhere, and the log
somebody will want is the one from the box that was lost. Atlas kept 30 days off the box; we keep 90.

`backup/ship-logs.sh` runs on every member at 01:10 UTC (`sl-ship-logs.timer`), an hour after logrotate. Each
rotated file that is not in the bucket yet goes to
`s3://$S3_BUCKET/logs/<member>/mongod/<time of its first line>.log.gz`. The name comes from the file's first line,
so the same file keeps its name when logrotate compresses and renumbers it, and nothing is sent twice. A missed
night heals itself on the next run. Objects under the member's own prefix older than 90 days are removed. The live
`mongod.log` is never read.

**On for all three members since 2026-11-24, 11:34 to 11:36 UTC** (`sl-db-3`, `sl-db-1`, then the primary). The first
runs sent the 19 rotated logs already on the disks, 1.17 GB. On `sl-db-3` a second run then sent nothing, and the
newest object read back from the bucket was the same bytes as the file on disk (89,091 lines).

**The log holds query values**: names, email addresses, search strings. A copy of it is handled like a copy of
the data: the private backup bucket and nowhere else. Do not paste a line from it into an issue.

Size (measured 2026-11-24, the day of the switch): the primary writes 150 to 350 MB a day, about 40 to 70 MB
compressed; a secondary about a tenth of that. Ninety days for the three members is on the order of 10 GB in the
bucket, a few cents a month at the backup's storage class.

- **Read one back** (on a member, or anywhere with the bucket key):
  `. /etc/sl-mongo/s3.env; aws --endpoint-url $S3_ENDPOINT s3 ls s3://$S3_BUCKET/logs/sl-db-2/mongod/` then
  `aws --endpoint-url $S3_ENDPOINT s3 cp s3://$S3_BUCKET/logs/sl-db-2/mongod/<name>.log.gz - | gzip -dc | less`.
  Each line is one JSON object; `jq 'select(.msg=="Slow query")'` picks the slow operations.
- **See what tonight's run would do, writing nothing**: `/opt/sl-mongo/backup/ship-logs.sh --dry-run`.
- **Turn it on for a member** (once; a new member gets the units from `install-member.sh` but not the timer):
  `systemctl daemon-reload && systemctl enable --now sl-ship-logs.timer && systemctl start sl-ship-logs.service`.
  The last command sends the files already on the disk, so `last-logship.json` exists before the alarm looks
  for it. `journalctl -u sl-ship-logs -n 20` ends `logs: N sent ...`.
- **It failed**: the page says which step. `could not list` or `sending ... exited` is the bucket or the network
  (the next night sends what was missed; nothing to do unless it repeats). `no rotated mongod log` or
  `logrotate has stopped` is logrotate: `logrotate -d /etc/logrotate.d/sl-mongo` says why, and the disk alarm is
  next if it stays stopped.

The same bucket holds the web boxes' logs under `logs/sl-web-<N>/`, carried there by main through `sl-web-4`
(v3 #1000, `infrastructure/web-box/README.md`, Logs); the members' retention touches only `logs/<member>/mongod/`.

Not copied: `mongot`'s and the followers' logs (under 2 MB each on 2026-11-24, 14 days on the member's disk) and
haproxy's. Add them here if one is ever missed. The test is `tests/unit/ship-logs.test.ts`, against a fake bucket.

## Alarms

`alarms/check.sh` every 5 minutes, to the alarm topic on ntfy; each condition pages when it
starts, every 6 h while it lasts, and when it clears. The topic and its access token come from
`/etc/sl-mongo/ntfy.env` through `/opt/sl-mongo/ntfy.sh` (#444); a box without that helper posts to the
old open topic, which stops being accepted the day the topic is locked.

| Name | Fires when |
|---|---|
| `mongod-down` | `mongod` does not answer a ping |
| `member-down` | a member is not PRIMARY/SECONDARY/STARTUP2, or the set has no primary (reported by the primary only, so once) |
| `member-behind` | a secondary is more than 5 min behind the primary |
| `follower-stopped` | a follower unit is not active, or a heartbeat is over 3 min old |
| `follower-behind` | the applier is more than 5 min behind the journal |
| `follower-gap` | oplog history lost, or the applier stopped on an event |
| `disk-75` | `/` over 75 % |
| `oplog-window` | the local oplog covers under 24 h (not checked in the set's first 25 h) |
| `backup-old` | newest PBM backup or newest fallback dump over 26 h old |
| `monthly-copy-missing` | on `sl-db-1` (where `sl-monthly-copy.timer` is enabled): from the 3rd of a month, that month's copy is not recorded in `last-monthly.json`, or the last copy failed. Repeats daily |
| `restore-test-failed` | the last restore test failed, or (on `sl-db-1`, test on `sl-web-4`) no result for 108 h |
| `logs-not-copied` | on a member whose `sl-ship-logs.timer` is enabled: no good log copy for 50 h (two missed nights; one heals itself). A copy that ran and failed pages "log copy failed" itself |
| `mongot-down` | mongot health is not SERVING |
| `search-not-ready` | one of the four search indexes is not READY. The status is the set's: it fires on every member while any one member's `mongot` builds (queries on the others still work) |
| `listener-down` | on `sl-db-2`/`sl-db-3`: haproxy is not active, the TLS handshake on the listener port fails or its certificate does not verify, or a `hello` sent to this member's own public name gets no answer (one retry). `mongod` can be healthy while no outside caller reaches it; this asks the way a caller does |
| `listener-cert` | the certificate the listener serves ends in under 21 days (renewal on main is due about 30 days before the end, so this means the renewal or the push failed). Repeats daily |
| `connections-high` | haproxy's established connections, or `mongod`'s, are at 75 % of the limit or more (haproxy `maxconn`; `mongod` current + available) |
| `cache-pressure` | the WiredTiger cache is 95 % full or 20 % dirty on two runs in a row: the thresholds at which callers' own threads are made to evict and queries stall |
| `restart-waiting` | an installed update needs a restart (`/var/run/reboot-required`) and the box has been up 30 days or more. Low priority, repeats weekly; cleared by the rolling restart under Patching |

Not alarmed, on purpose (#724): slow queries and collection scans do not page, since a page per slow query would fire
on every pipeline scan. The daily digest (`ops/slow-digest.mjs`) files one GitHub issue instead, only for a shape that
is new in the last 7 days, over 60 s in a day (or a collection scan over 10 s), and either ran 10+ times or was sent by
the site; one-off reads by a session and the backups' own scans never file. The backups' second location is a storage
decision, not a condition.

Fire one on purpose: `ALARM_TEST=<name> /opt/sl-mongo/alarms/check.sh` (it pages, then pages "cleared").
Dry run after a change to the script, paging nobody and leaving the real state alone:
`cp -a /var/lib/sl-alarms /tmp/al; ALARM_STATE=/tmp/al NTFY=http://127.0.0.1:9/x bash check.sh`.
Planned work: `echo $(( $(date +%s) + 900 )) > /var/lib/sl-alarms/quiet-until` on a box holds back NEW pages from
that box for those 15 minutes (60 at most; a later value is ignored, so a forgotten file cannot switch the alarms
off). A condition still true when the quiet ends pages then. The other members are not quieted: the primary still
reports a member that stays away.
The same script runs on every member; the follower checks run only where `sl-follower-apply.service` is
installed, the backup checks only where `sl-backup-fallback.timer` is enabled, and the log-copy check only
where `sl-ship-logs.timer` is enabled.

## Joining members

`install-member.sh` builds a member box the way `sl-db-1` was built (packages held at 9.0.7, `mongod.conf`
with the box's private address, `mongot` and `pbm-agent` installed but not started, the needrestart rule).
Copy the keyfile and the four password files first (its header lists them; stream them over ssh, never print
them). Then, from the primary:

```js
rs.add({host: '<private address>:27017', votes: 0, priority: 0})   // non-voting while it syncs
```

A syncing member must not count toward the majority, and a two-voter set loses its primary when either box
drops, so add members non-voting and give them votes only when there are three. Initial sync copies
everything from the set (nothing is read from Atlas): `sl-db-2` took 36 min 15 s for 204.6 GB and
`sl-db-3` 30 min 7 s on 2026-11-17. Watch it with `db.adminCommand({replSetGetStatus: 1, initialSync: 1}).initialSyncStatus`.
When it is SECONDARY: `systemctl enable --now mongot pbm-agent` (mongot builds the four search indexes from
its own member; `pages_search` takes about 40 min) and `alarms/check.sh` on its timer. Then reconfigure votes
and priorities (table at the top).

Votes go to one member per `rs.reconfig` (MongoDB refuses more). Giving `sl-db-2` priority 2 makes it take
the primary by itself within seconds; make `sl-db-1` hidden only after that (a hidden member must have priority 0).
The PBM agent URI names only `127.0.0.1:27017`: with `directConnection=true` the agent on a secondary exits
(`get config server connection URI: no documents`), with `replicaSet=rs0` it does not stay on its own member.

**Failover test, 2026-11-17:** `rs.stepDown(60)` on `sl-db-2`; `sl-db-3` was primary 8 ms later, and `sl-db-2`
took it back by priority 70 s later. A write client (insert + secondary read every 100 ms, 2,326 operations)
and a reader-page client through the app (478 pages) saw no errors; the slowest write was 173 ms (normal 80–95 ms).
The follower carried on with no restart. An unplanned loss of the primary takes longer: about 10–12 s
(`electionTimeoutMillis` 10 s), during which writes wait and retry.

**Failover drill, 2026-11-24, as production:** `ops/failover-drill.mjs` through the public listener (the path the
website takes) while `rs.stepDown(60)` ran on `sl-db-2`: 942 inserts, 942 primary reads and 942 secondary reads
with no error; 66 ms without a primary on the way out and 154 ms on the way back 69 s later; slowest operation
370 ms. The site's own API served 253 requests in those four minutes with no 5xx, and the reverse follower stayed
at 0 s behind. This is the drill to repeat (Upkeep).

The follower writes to the set, not to one box: `sl-follower-apply` runs with `LOCAL_REPLSET=rs0` and
`LOCAL_HOST` as the seed list of all three members, so it follows the primary through a failover.

## Point-in-time restore

`backup/pitr-restore.sh` restores the whole set as it was at a chosen minute, from the off-site copy only:
the newest daily dump before that minute, then PBM's one-minute oplog slices replayed up to it (PBM's own
`restore --time` does not work on 9.0). The result is a scratch `mongod` on `127.0.0.1:27218` with a password of
its own (`/run/sl-pitr/admin.pw`); the script refuses 27017 and 27217 (the restore test's port). Run it on `sl-web-4`,
never on a member.

```bash
UNTIL=2026-11-17T10:57:00Z CHECK=/path/check.js KEEP=1 /opt/sl-mongo/backup/pitr-restore.sh
```

`backup/pitr-drill.sh` wraps it with `KEEP=0` and a check, and writes `pitr-drill.json` and `pitr-drills/latest.json`.
With no arguments (the quarterly timer) it restores to 30 minutes ago, on the minute, and checks the database
page's `db_metrics` rows: one in the last ten minutes before UNTIL, none after. To drill with your own markers, write
them to a scratch database outside `bookstore` (the follower to Atlas does not carry it), then:

```bash
UNTIL=2026-11-24T23:29:00Z \
MARKERS='{"db":"sl_drill","coll":"_pitr_drill","before":["A","C"],"after":["B"],"values":{"C":1}}' \
/opt/sl-mongo/backup/pitr-drill.sh
```

Drill 2026-11-24 on `sl-web-4`, to 23:29:00Z (v3 #942): marker A and C (v=1) written 23:27:44.657Z, B written and C set
to v=2 at 23:30:20.875Z. Base the 22:30 fallback dump (ends 23:25:55Z, 116.2M documents): 2 h 4.5 min to restore with
its indexes, its oplog 3 min (171K entries), then 4 slices in 19 s (10K entries); 2 h 8 min in all. A and C present with
v=1, B absent: PASS. The disk peaked at about 60 GB of 301 GB, all deleted when it ended.

Drill 2026-11-17 on `sl-db-3` (before it joined), to 10:57:00Z: base dump of 22:30Z (107.9M documents), its
oplog, then 695 slices (817K entries); 2 h 43 min in all, about 40 GB downloaded, all four marker documents right.
Almost all of the time is the dump restore and its index builds; the slices took 38 min. A time inside the slice gap of
2026-11-16 14:28–14:31Z cannot be restored.

## Patching

Unattended upgrades still install security updates, but `conf/needrestart-sl-mongo.conf`
(`/etc/needrestart/conf.d/sl-mongo.conf`) stops needrestart from restarting `mongod`, `mongot`, `pbm-agent`
and the follower by itself: on 2026-11-17 at 06:16Z a libssl update restarted all of them on `sl-db-1` at
once. Restart by hand, one member at a time, secondaries first, then `rs.stepDown()` on the primary and
restart it last. `needrestart -b` lists what is pending.
The `restart-waiting` alarm is the reminder: it fires once a box has an installed update waiting and 30 days of
uptime. Before each restart, set the quiet window on that box (Alarms) so its own absence does not page; wait for
the member to be SECONDARY, under 5 s behind, with `mongot` SERVING before the next one.

## Cost

| Item | Monthly |
|---|---|
| `sl-db-1` cax41 | EUR 48.49 (three boxes: about EUR 145) |
| Backup bucket (Scaleway ONEZONE_IA, ~11 PBM backups + 2 fallback dumps + oplog slices) | see the #346 report for the measured figure |
| Restore-test download (one full backup a night; 75 GB a month free, then EUR 0.01/GB) | see the #346 report |
| Atlas transfer of the follower (ids on the stream, changed documents read once per batch) | see the #346 report |
