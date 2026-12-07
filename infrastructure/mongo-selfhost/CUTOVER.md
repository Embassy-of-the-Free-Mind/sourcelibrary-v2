# Cutover: production from Atlas to our set (v3 #346, stage 2)

Run from **Derek's laptop session**, in a window announced beforehand. A job on main has prepared and rehearsed
everything here, but it cannot run the steps marked **[laptop]**: they touch other boxes, AWS or the laptop itself.
Steps marked **[main]** can be run from a session on main (or from the laptop over ssh to main).

Readers should not notice. Bulk writers pause for about **15 minutes** (steps 2 to 5). Atlas stays as the way back
for a month: once the switch is done the reverse follower keeps it current, so going back loses no write.

No address, password or connection string appears here. Members are `sl-db-1/2/3`; main keeps the box list in
`/root/.sl-db/` and the per-caller password files beside it. Nothing in this file may be pasted into an issue.

## The callers, and the URI each one gets

Build each URI on main with `cutover/make-uri.sh <kind>` (writes `/root/.sl-db/cutover/<kind>.uri`, mode 600; prints
the path only). Copy values with `scp`/a pipe, never through a terminal echo.

| Where `MONGODB_URI` lives | Kind | Fixed address? | How it is switched | Who |
|---|---|---|---|---|
| main `/root/sourcelibrary/.env.production.local` (161 cron lines, workers, `claude -p` jobs) | `pipeline` | yes, pinned | edit the file | [main] |
| gex45, l7a, cloudlayer: the same file on each | `pipeline` | yes, pinned | edit the file on that box | [laptop] (ssh), or `box.sh <box> start` a job |
| cloudlayer `/etc/keyword-search.env` | `pipeline` | yes | edit, `systemctl restart keyword-search` | [laptop] |
| **tmux archive lanes** (`archive-lane.sh`; `lane-*` sessions: 2 on main, 7 on l7a on 2026-11-22) and other tmux-started writers (gex45: `notes-layer-backfill-5942`) | `pipeline` | yes | **not by the file**: a lane sources `.env.production.local` once at start and hands that copy to every run, and it is not a cron line, so `writers.sh pause` misses it. `tmux kill-session` each in step 2; the cron `archive-lanes-revive.sh` (paused with the rest) starts them again from the new file after step 6 | [main] main, [laptop] the others |
| Vercel production + preview (`MONGODB_URI`; `MONGODB_DB` unchanged) | `web` | **no** (password + TLS only) | `vercel env rm/add` or the API, then a release | [laptop] or [main] |
| Vercel **development** `MONGODB_URI` (what `vercel env pull` and `vercel dev` hand a laptop) | `laptop` | **no** | same command, target `development`; no build needed | [laptop] or [main] |
| GitHub Actions `secrets.MONGODB_URI` (10 workflows: articles-cited-pages, auto-merge, bph-lockdown-audit, corpus-integrity-watch, field-sprawl-watch, library-coverage-watch, master-copy-watch, prompt-defaults-watch, quality-center-watch, release) | `ci` | **no** | `gh secret set MONGODB_URI -R Embassy-of-the-Free-Mind/sourcelibrary-v3 < ci.uri` | [main] |
| AWS Lambdas (`src/workers/*-processor.ts`, env set by `scripts/aws-lambda/deploy-lambda.sh`) | `lambda` | **no** | **not switched** (default since 2026-11-22): the enqueue is turned off instead, see "The Lambdas" below | — |
| Laptop: every checkout's `.env.production.local` and `.env.local`, and any LaunchAgent or keychain entry holding a `mongodb` URI | `laptop` | **no** | edit; `launchctl kickstart` an agent that holds one | [laptop] |
| sl-web-1/2/3 (staged web boxes, `/etc/sl-web/env` from `make-env.mjs`, `guard.cjs` allows only `*.mongodb.net`) | — | — | not switched now. All three run the app on Atlas (sl-web-1 holds about 50 idle pooled connections); none has had a request since 2026-11-21 17:23 UTC. Send them **no rehearsal traffic** after step 7 until stage 3 moves them to `env.self`: their writes would land on Atlas and be lost | — |
| Public mirror `sourcelibrary-v2` repo secret `MONGODB_URI` (Atlas, set 2026-08-19) | — | — | dormant: no v2 workflow has run since the move on 2026-11-12 except Dependabot. Leave it; delete it when Atlas is retired | — |
| Scripts reading `MONGO_URI` / `MONGODB_URL` / `ADMIN_MONGODB_URI` / `MONGODB_ATLAS_URI` | as their box | | they fall back to `MONGODB_URI` from the same file; none of those names is set in the box env files (checked on main 2026-11-20) | — |
| `mirror-changelog` and `atlas-egress-meter` on main | | | both read `.env.production.local`, so step 4 moves them at their **next start**. `mirror-changelog` holds a 29-day-old Atlas connection: TERM it in step 4 with the other holders; it restarts on our set, records one gap (an Atlas resume token is not valid on our set), and the next mirror export walks `pages` in full from our set, at no Atlas cost. `atlas-egress-sample` (hourly) would then sample our set: for the month, run it with `--env-file=/root/.sl-db/cutover/atlas.env` instead, because its `$currentOp` view of Atlas is the stray-caller detector (window step 8) | [main] |
| **People**: anyone else whose own machine holds the Atlas string (outside authors with commits on `main` in the last 45 days: one with 33, one with 1; and anyone who ran `vercel env pull`) | none on the day; later a read-only user per person, never `laptop` (Derek's read-write) | **no** | told before Tuesday: after 05:30 their Atlas writes are lost (nothing carries Atlas to our set once step 7 runs), reads go stale, and after the Atlas lockdown (step 7) the string stops working. Their scripts that write wait for a URI of their own | Derek (DECISION on #346) |
| Left on Atlas on purpose | | | the research cluster: leave, retire after the month | — |

Found by the 2026-11-22 preflight, to settle before the day (open items on #346):

- **No decisions sync exists.** `DECISIONS_SYNC_MONGO_URI` comes from the *design* in `docs/DECISION-QUEUE.md`
  ("Stage 2 design: stuck background sessions (not built)"), which puts it in the laptop keychain via secret-lover, not
  in a plist; nothing wrote `decision_sessions` on Atlas from 2026-11-19 12:00 to 2026-11-22 13:00. The laptop session
  looks instead for what actually holds an Atlas connection: `lsof -nP -iTCP -sTCP:ESTABLISHED | grep -F -f atlas-addrs.txt` (live holders; `atlas-addrs.txt` = `dig +short` of each Atlas shard host name),
  `grep -ls mongodb ~/Library/LaunchAgents/*.plist`, `grep -l '^MONGODB_URI=' ~/*/.env* ~/*/*/.env*` (every checkout,
  `.env.local` from `vercel env pull` included), and secret-lover entries whose value starts `mongodb`.
- **The `ci` user cannot create indexes**, and `articles-cited-pages.yml` runs `scripts/seo/flag-indexable-pages.mjs`, which calls `createIndex` on `pages` every run. MongoDB checks that right even for an index that already exists: measured with `ci.uri` on 2026-11-22, `Unauthorized`. The other nine workflows only read, insert and update. Fix before the secret is switched: catch that error in the script when the index already exists, or grant `createIndex` on `pages` to `slCiWriter`.

### The Lambdas: not switched; the enqueue is turned off (default since 2026-11-22)

They are a leftover path, and they are idle: Atlas's `jobs` collection (every Lambda path updates it) had no document created or updated in the 7 days to
2026-11-22, the forward journal shows 0 `jobs` writes from 2026-11-19 12:00 to 2026-11-22 13:00, and the newest job
was cancelled on 2026-10-30. The pipeline orchestrator cannot send them work (phases 4 and 8 sit behind the hard-coded
`PAID_DISPATCH_RETIRED = true`). What can still enqueue: the web app's `/api/jobs/queue-books`, `/api/scan/start-ocr`
(admin) and `/api/jobs/[id]/retry`, and the hand-run `scripts/batch/*-lambda.mjs` and `queue-*.mjs`. Image
extraction too: phase 8 sits behind the same flag, main's crontab runs the orchestrator only with `--phase 9`, and the
newest `image_extraction` job was cancelled on 2026-10-30 (`memory/pipeline-ops.md` calling phase 8 a Lambda phase is
stale). All three SQS queues were empty on 2026-11-22 13:2x UTC (0 visible, 0 in flight). No AWS sign-in is needed.

So the window leaves them on Atlas and makes sure nothing reaches them:

1. In window step 5 (Vercel), in the same env change, **remove** `SQS_PAGE_OCR_QUEUE_URL`, `SQS_PAGE_TRANSLATION_QUEUE_URL`
   and `SQS_PAGE_IMAGE_EXTRACTION_QUEUE_URL` from production and preview (save their values first with
   `vercel env pull --environment=production`; keep the file 600 on the laptop). `enqueuePagesForJob` refuses when the
   queue URL is empty ("Queue URL not configured"), so no job reaches a Lambda. The same rebuild carries it.
2. Do not run `scripts/batch/*lambda*` or `queue-*.mjs` until the Lambdas are switched.
3. If the Lambdas are ever wanted again: someone with Lambda rights runs `aws lambda update-function-configuration`
   with `lambda.uri` on every function (`aws lambda list-functions --query 'Functions[].FunctionName'`), then the three
   SQS values go back and Vercel is rebuilt. Until then the routes answer an error instead of queueing work that would
   be written where nothing carries it over, which is the intended behaviour.
4. Detector: Atlas `jobs` documents whose `updated_at` is newer than the same document on our set are
   Lambda writes that our set never received.

Users on our set and what they may do: README, "Listener". The `pipeline` user signs in only from the four pinned
box addresses; the others sign in from anywhere, with TLS and their password. A caller that is not in the table
and still holds `MONGODB_URI` = Atlas keeps working against Atlas: the reverse follower does **not** carry writes made
on Atlas after step 7, so find it before then (step 5 check).

## Before the day

1. **[main]** Install the stage 2 follower code on `sl-db-1` (it is backward compatible with the running units):
   copy `follower/*.mjs` to `/opt/sl-follower/`, copy `systemd/sl-follower-*.service` and `systemd/sl-reverse-*.service`
   to `/etc/systemd/system/`, `mkdir -p /var/lib/sl-reverse && chown slfollow: /var/lib/sl-reverse`, `systemctl daemon-reload`,
   `systemctl restart sl-follower-record sl-follower-apply`. Do **not** enable the reverse units. Copy `alarms/check.sh`
   to `/opt/sl-mongo/alarms/` on all three members, **from a main that has PR #747 merged**: `sl-db-1`'s installed copy
   is main's plus #747's restore-test fetch (installed by job mongo-restore-test-346), and main's alone would remove it.
   Copy `cutover/recent-writes.sh` to `/opt/sl-mongo/cutover/` on `sl-db-1`: the window's checks run it there, and it is
   not installed yet. Check: forward `behind_s` back under 10 within 2 minutes.
   *Preflight 2026-11-22:* the installed `apply.mjs`, `lib.mjs`, `record.mjs` and both forward units are exactly
   5a4732b2b (before #688); the new code adds the source/target env names, the apply lock and the same-set guard, and
   the apply unit's `replset.conf` drop-in (the replica-set seeds) survives copying the unit file. The new `apply.mjs`
   ran on `sl-db-1` as a throwaway unit (empty scratch journal, its own lock file): it connected to both sides, passed
   the same-set guard, took and released its lock, and stopped cleanly; the live follower stayed at `behind_s` 0. The
   live applier's own restarts on 2026-11-17 (12:23, 14:16) were back under 5 s lag within the minute; the one that
   restarted the recorder too (06:18) peaked at 65 s for one minute.
2. **[main]** `/etc/sl-mongo/self.uri` on `sl-db-1` (the reverse recorder's source, user `reverse`) reads `bookstore`:
   `node -e` a `findOne` with it. The Atlas URI the reverse applier writes with (`/etc/sl-mongo/atlas.uri`) has
   `readWriteAnyDatabase` (checked 2026-11-20).
3. **[main]** All four search indexes READY on `sl-db-2` and `sl-db-3` (`db.books.getSearchIndexes()` etc.).
4. **[main]** `node listener/check-listener.mjs --seeds … --probe-pw /root/.sl-db/probe.pw --pipeline-pw /root/.sl-db/pipeline.pw --expect-pipeline ok` → `LISTENER CHECK PASS`.
5. Build all six URIs with `make-uri.sh`. Save the current Atlas value: `grep ^MONGODB_URI= .env.production.local > /root/.sl-db/cutover/atlas.env` (600). That file is the way back.
6. Know what the entities interlock will say: `node --env-file=.env.production.local scripts/audit/entities-sweep-active.mjs`.
   It is **busy most of the day**, and every morning in the window: the `enrich-worker.mjs --agy` lane runs every two hours
   at :35 for up to 110 minutes and syncs entities for each book it writes. From the forward journal, more than 50 entity
   writes per 10 minutes (the interlock's bar) in 40 to 46 of the 46 minutes 05:30–06:15 on 2026-11-20, 11-21 and 11-22;
   the 04:35 run wrote until 06:25–06:37. (On 11-16 to 11-18 its queue was empty and the mornings were quiet; about
   4,600 books are queued now.) The 03:30 `sync-entities` and 03:45 `build-canonical-entities` runs end by 03:50. So the
   interlock clears in the window only after step 2 stops that run; that is why Vercel (step 5) comes before the resume.
7. **Monday evening, after the 19:00 UTC release:** no merge to `main` until the window is over. `gh workflow disable
   auto-merge.yml -R Embassy-of-the-Free-Mind/sourcelibrary-v3` (enable it again after step 8), and no hand merges.
   Then `release` equals main's tip at 05:30, step 5 is a plain `vercel redeploy`, and the scheduled 07:00 release
   finds "nothing to ship". If main moved anyway, the 07:00 run waits on the interlock and then pushes main's tip,
   which starts a production build with **whatever env Vercel holds at that minute**: it can race step 5's own build or
   the way back's, and it mixes code changes into the switch. If a window is still open at 06:50 with main ahead of
   `release`, cancel that run (`gh run cancel`) and release by hand afterwards.
8. **[main] Listener limits exempt the pinned boxes.** The per-address limits (300 new connections a minute, 400 open)
   now skip the pinned box addresses (`listener/haproxy.cfg`): main alone was measured at 172 open connections to the
   primary and at least 210 new a minute in 30-second samples on 2026-11-22, which is 43% and 70% of the caps, and a
   nightly burst could cross them. Vercel's busiest single address opened at most 8 connections in a 55-minute run and
   at most 18 addresses were in use at once, far under. Install on `sl-db-2` and `sl-db-3`: edit the
   `stick-table`/`track-sc0`/`reject` lines in `/etc/haproxy/haproxy.cfg` to match the repo file (do not re-run
   `setup-member.sh`: it also rewrites `mongod.conf`), `haproxy -c -f /etc/haproxy/haproxy.cfg`, `systemctl reload
   haproxy`. **Check** (no `socat` on the members): `python3 -c "import socket;s=socket.socket(socket.AF_UNIX);s.connect('/run/haproxy/admin.sock');s.send(b'show stat\n');print(s.recv(65536).decode())" | cut -d, -f1,2,5,6,8` (denied connections column `dcon` stays 0).

## The window

Record each step's UTC time in `/root/.sl-db/cutover/log.txt` as you go.

1. **[main] T_switch.** `date -u -d '-60 seconds' +%FT%TZ > /root/.sl-db/cutover/T_switch`. The reverse follower
   starts reading our set from here (step 7). Starting early only replays writes, which converges.
2. **Pause bulk writers on every box.** On each of main, gex45, l7a, cloudlayer: `infrastructure/mongo-selfhost/cutover/writers.sh pause`.
   It comments every cron line that can write Mongo (150 of 162 on main), saves the crontab, and lists the processes
   still holding a Mongo connection. TERM each listed writer (on main 2026-11-20: `archive-bulk`, `archive-acquired.ts`,
   a job's `rearchive-iiif-fullres`; on 2026-11-22 also `backfill-display-images`, `pipeline-orchestrator`, and
   `enrich-worker.mjs --agy`, which **must** go: at 05:30 its 04:35 run is writing entities and the interlock cannot clear
   while it runs). **Then the tmux writers `writers.sh` does not see** (callers table): on every box
   `tmux ls | grep '^lane-'` and `tmux kill-session -t <each>` (they restart from the new file after step 6, when
   `archive-lanes-revive.sh` is unpaused), and on gex45 the `notes-layer-backfill-5942` tmux run (stop it; restart it
   by hand after step 6). Leave `mirror-changelog` until step 4. Running `claude -p` jobs: let them be, or
   `claude-job.sh stop` the ones that write pages; they resume from their state files. [laptop] for the three other boxes.
   **The laptop is a bulk writer too** [laptop]: its launchd agents `org.sourcelibrary.archive-acquired-mac` and
   `archive-iiif` run continuously, and `archive-erara`, `archive-harvard`, `archive-gallica` and
   `com.sourcelibrary.gallica-retry` are scheduled (each reads the laptop's `.env.production.local`). Stop each for the
   window: `launchctl bootout gui/$(id -u)/<label>` (note the list). Check on the laptop:
   `lsof -nP -iTCP -sTCP:ESTABLISHED | grep -F -f atlas-addrs.txt` (preflight item above) lists no writer.
   **Check:** on `sl-db-1`, `/opt/sl-mongo/cutover/recent-writes.sh 120` shows only web-app collections (`analytics_*`, `bot_reads`,
   `presence`, `api_usage`, `reading_history`, `users`…), no `pages`, `page_revisions`, `sweep_log`, `books`.
   *Back:* `writers.sh resume` on each box.
3. **Forward drains.** `jq '{applied_through, behind_s}' /var/lib/sl-follower/apply-state.json` on `sl-db-1`: `behind_s` ≤ 5 and
   `applied_through` after step 2. Then, as the follower's user with its unit's environment:
   `cd /opt/sl-follower && sudo -u slfollow env $(systemctl show sl-follower-apply -p Environment --value) node sync-tools.mjs verify --out /var/lib/sl-follower/verify-cutover.json`
   (counts, indexes, a 1,000-document sample per collection; differences re-checked after 90 s). Measured on 2026-11-22:
   7 min 4 s, 218 collections, 247,947 documents compared, about 0.5 GB read from Atlas (about $0.05). Expected
   persistent differences: today's counter documents in `analytics_traffic_class` and `analytics_agent_requests`
   (incremented many times a second, so the re-check always catches them moving; counts equal). Anything else is a
   finding. *Back:* resume, nothing moved.
4. **Switch the non-Vercel callers** (order inside this step does not matter; all of them before step 5):
   - boxes: `cp .env.production.local .env.production.local.pre-cutover`, replace the `MONGODB_URI=` line with `pipeline.uri`; cloudlayer's `/etc/keyword-search.env` the same way, then `systemctl restart keyword-search` and `vector-search` (l7a's `vector-search.env` holds no Mongo variable: it reads `.env.production.local`, measured 2026-11-22). [main] for main, [laptop] for the rest.
   - `gh secret set MONGODB_URI … < ci.uri` [main]
   - Lambdas: not switched ("The Lambdas" above)
   - the laptop's env files (and any agent the laptop row finds) with `laptop.uri`, and Vercel's development `MONGODB_URI` [laptop]
   - on main, TERM `mirror-changelog` (its cron restarts it on our set within 5 minutes)
   From here to step 5 both sides take writes. The forward follower copies whole documents from Atlas, so a document
   written on **both** sides in this stretch (a `books` record edited on the web while a box writes it) ends with
   Atlas's version and the box's change is lost. The writer pause keeps that rare; keep steps 4 and 5 short. (The loop
   test's window writes touch different documents on each side, so it does not exercise this.)
   **Check:** from each box, `node --env-file=.env.production.local -e` a `hello` shows `setName: rs0` and the listener names; and
   `writers.sh status` shows no holder older than the switch. *Back:* restore `.pre-cutover` / the saved value.
5. **Switch Vercel, writers still paused.** Set `MONGODB_URI` for production and preview to `web.uri`, and remove the three
   `SQS_PAGE_*_QUEUE_URL` in the same change ("The Lambdas" above).
   An env change reaches readers only
   with a new **build**, and `release.yml` does not make one for it: it skips when `release` already holds main's tip
   ("nothing to ship"; `force=true` does not override that) and otherwise skips when no build input changed. So:
   - if `git rev-parse origin/release` ≠ `git rev-parse origin/main`: `gh workflow run release.yml -f reason="Atlas cutover #346" -f force=true`;
   - if they are equal (the usual case at 05:30, and certain if auto-merge was paused after Monday's 19:00 release):
     redeploy the live production build, which rebuilds it with the
     current env: `npx vercel inspect sourcelibrary.org` (note its deployment URL), `npx vercel redeploy <that URL>`.
     The entities interlock must be clear first: re-run Before the day 6 now (after step 4 it reads our set, which is
     what the build reads). It clears about 10 minutes after step 2 stopped the enrich run; if it is still busy, a
     writer is still running (`writers.sh status` on each box). After it is Ready, the purge and warm
     from `.claude/docs/invariants/deploy-and-caching.md` ("A failed deploy:prod may still have shipped": the
     Cloudflare purge, then `/api/deploy-warm`); a redeploy does not run them.
   This step comes **before** the resume because the interlock is reliably clear only while the enrich lane is paused
   (Before the day 6), and because a document can be written on both sides only until Vercel leaves Atlas.
   While the old deployment serves, its writes go to Atlas and the forward follower carries them over. **Check:**
   `npx vercel inspect sourcelibrary.org` names a deployment created after the env change, status Ready (the commit
   is the same one, so `vercel ls --meta githubCommitSha` alone cannot tell the two builds apart). Then a sign-in,
   a page edit and a reader page on production. During the build and the first minutes of traffic, watch the haproxy
   log on `sl-db-2`/`sl-db-3` for rejected connections (the per-address limits; measured peaks in Before the day 8). **Check (stray writers):** on `sl-db-1`, `/opt/sl-mongo/cutover/recent-writes.sh 180` stays at **0 events** for 3 minutes
   once the old deployment has stopped taking traffic. Anything left is a caller still on Atlas: find it before step 7
   (its collection names it; the `$currentOp` records of `atlas-egress-sample`, by client address, help). *Back:* set the saved value, rebuild the
   same way (5 to 6 min).
6. **Resume bulk writers.** `writers.sh resume` on each box (prints `crontab identical to the one saved at pause`); relaunch the
   workers you TERMed (their watchdog crons do most of it; the archive lanes come back within 10 minutes through
   `archive-lanes-revive.sh`: check `tmux ls | grep -c '^lane-'` matches step 2's count). On the laptop, after its env files carry `laptop.uri`:
   `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/<label>.plist` for each agent stopped in step 2; then
   `lsof -nP -iTCP -sTCP:ESTABLISHED | grep -F -f atlas-addrs.txt` on the laptop is **empty** (no laptop process left on Atlas). The bulk-writer pause ends here: measured pieces on main were
   1 s to pause and 0.03 s to resume; the length is set by steps 3 to 5, about 25 to 35 minutes.
   **Check:** on the primary (`sl-db-2`), with `T` = the resume time in epoch seconds:
   `db.getSiblingDB('local').oplog.rs.find({ts: {$gt: Timestamp({t: T, i: 0})}, ns: 'bookstore.pages', op: 'u', 'o.$v': 2}).limit(5)`
   returns rows: the pipeline now writes to our set. Query by `ts`, never by `wall`: the `wall` form scans the whole
   oplog and did not answer in 120 s on 2026-11-22; the `ts` form answered in 11 ms. `o.$v: 2` (a diff update) is what
   only a real writer makes: the forward follower writes whole-document replacements, so a plain `ns` match would pass
   even if no box had switched (on 2026-11-22, 5 rows in 120 s by `ns`, 0 by `o.$v: 2`).
7. **Forward off, reverse on** [main, on `sl-db-1`]:
   ```bash
   systemctl stop sl-follower-record sl-follower-apply && systemctl disable sl-follower-record sl-follower-apply
   # START_AT without an editor: on main, V=$(cat /root/.sl-db/cutover/T_switch), then on sl-db-1:
   mkdir -p /etc/systemd/system/sl-reverse-record.service.d
   printf '[Service]\nEnvironment=START_AT=%s\n' "$V" > /etc/systemd/system/sl-reverse-record.service.d/start-at.conf
   systemctl daemon-reload && systemctl show sl-reverse-record -p Environment | grep -o 'START_AT=[^ ]*'
   systemctl enable --now sl-reverse-record sl-reverse-apply
   ```
   The units carry `Conflicts=` on each other and the appliers share one lock, so the two directions can never apply at
   the same time (the scratch test looped writes when they did). The alarms follow whichever applier is enabled.
   **Check:** `tail /var/log/sl-follower/reverse-apply.log`: `behind` under 60 s once the replay from T_switch is done;
   a marker document written on our set (`db.cutover_markers.insertOne({at: new Date()})` as admin, then delete it) is on
   Atlas within a minute. *Back:* the full way back, below.

   **At production volume.** The reverse follower has run only against the scratch database; in production it carries
   everything every caller writes. Measured on 2026-11-21 (forward journal): 3,368,598 change events in the day, busiest
   hour 19:00 UTC at 478,636 (133 a second), the 05:00 and 06:00 hours about 150,000 each, and about 1 GB of oplog an
   hour from entities updates. The rehearsal applied 105,920 events in under 10 minutes, at least 176 a second, so
   the busiest hour leaves a margin of about 1.3×, and the window's replay from T_switch (writers paused) takes about
   10 to 15 minutes. Falling behind loses nothing: the recorder journals to disk and our oplog holds 34.6 hours
   (2026-11-22), so the only bound is that the recorder must not stay stopped longer than that. It does delay the way
   back (its step 4 waits for the drain). **Proof before anyone relies on the way back:** `behind` under 60 s
   (a) once the replay is done, (b) through the next `enrich-worker --agy` run (07:35), and (c) through Tuesday's 19:00
   hour; record the highest `behind` of each on #346. If (c) exceeds 15 minutes, the way back is "slow", not "broken":
   say so on #346 and plan any going back outside 18:00–22:00 UTC.

   **Then lock Atlas to the reverse follower** (proposed; DECISION on #346, default yes). Once step 5's stray-writer
   check was clean and the marker reached Atlas, a caller we missed should fail loudly instead of writing where nothing
   carries it over. Derek, in the Atlas console (main holds no Atlas admin key: no `ATLAS_*` variables and no `atlas`
   CLI, checked 2026-11-22): **Database Access → the application user → Edit password**. Write the new value straight
   into `/root/.sl-db/cutover/atlas.env` on main (it stays the way back; update the GitHub secret and the box
   `.pre-cutover` files from it if the way back is used). The reverse applier signs in as a different Atlas user, so it
   keeps working; check its log for one more minute. Not the network access list: the Atlas project also holds other
   applications' users, which that list would cut off. Expect, and treat as the point: the sl-web boxes' idle pools,
   the dormant v2 secret, and any outside developer's Atlas string start failing. *Back:* the way back begins by
   putting the new password in the restored values (step 2 there).

   **Not before the Vercel skew window has passed.** A Vercel deployment keeps the environment it was built with, and
   skew protection (project setting, 172,800 s = two days, read 2026-11-24) keeps sending the in-page navigations of
   clients that hold an old page to the deployment that built it. So for two days after step 5 the deployments built
   before it still answer some production requests on the Atlas string: they read Atlas (current through the reverse
   follower) and their writes land on Atlas only. Measured 2026-11-24: all four pre-switch deployments still answered
   requests 15 hours after the switch, and 161 crawler shortlink visits were written on Atlas only (#346, comment
   7146949774). Locked inside that window, those navigations fail. Earliest lock: the creation time of the last
   pre-switch deployment plus the window (`npx vercel api "/v6/deployments?projectId=sourcelibrary-v2&target=production&limit=6"`
   lists creation times; the project's `skewProtectionMaxAge` is the window). To lock sooner, set the skew-protection
   threshold in the Vercel project (Settings → Advanced) to the step-5 build, which cuts the older deployments off.
   The same holds for any later change made through a Vercel environment value: it does not reach deployments already
   built.
8. **Afterwards:** the next scheduled run of a GitHub workflow that reads Mongo (and `articles-cited-pages`, once its
   `createIndex` is fixed), the SQS variables still absent on Vercel (the enqueue routes refuse), and a laptop
   script each succeed. **Stray callers, daily for the month:** run `atlas-egress-sample` against Atlas (`--env-file=/root/.sl-db/cutover/atlas.env`);
   any client address in its `$currentOp` records other than `sl-db-1` (the reverse applier) and the sampler itself is
   a caller still on Atlas, and its writes are lost. Comment on #346 with the log.

## Stop rule: when the laptop session goes back instead of forward

The window ends by **06:45 UTC** (07:45 in Amsterdam), a quarter of an hour before the scheduled 07:00 release. Go
back at the first row that holds; do not debug inside the window.

| At | Go back if | How |
|---|---|---|
| Before step 1 | a Before the day row is not checked on Monday; the newest restore test failed; the forward follower is not active or `behind_s` > 60; the listener check is not PASS | do not start: nothing has moved |
| Step 2 | a listed writer that writes `pages` cannot be stopped within 5 minutes | `writers.sh resume` on each box |
| Step 3 | `behind_s` is not ≤ 5 within 10 minutes of the pause; `verify` reports a persistent difference it does not explain (TTL or lag) | `writers.sh resume` on each box: nothing has moved |
| Step 4 | a box's `hello` check fails and is not fixed in 5 minutes; the `pipeline` user is refused from a pinned box | put back every `.pre-cutover` file and the saved secret, restart `keyword-search` and `vector-search`, then as below |
| Step 5 | the interlock is not clear by 06:10; the new build is not Ready by **06:20**; a sign-in, a page edit or a reader page fails on it; haproxy rejects connections | Vercel back to the saved value and rebuilt (5 to 6 min), then as below |
| Steps 4–5, every case | | writers stay paused. Every switched caller back on Atlas (the way back, step 2). Then window step 7 as written: the reverse follower replays our set from T_switch, which carries to Atlas what the switched callers wrote meanwhile. Then the way back from its step 4. |
| Step 7 | the replay from T_switch is not under 60 s `behind` within 30 minutes | not a go-back by itself: nothing is lost (journal on disk). Leave Atlas unlocked, report on #346, and do not use the way back until it is |
| Step 7 or later | anything | there is no deadline: Atlas stays current for the month, so use the way back at a calm hour |

If the window started late, shift every time by the delay but keep 06:45: a window that cannot finish step 5 by
06:20 does not start step 4.



## Least-privilege users (part of the move, #90 step 3)

Derek, 2026-11-21: "Yes, on the new database, during the move." No new users on Atlas: Atlas is retired at the end
of the month, so the scoped users are made on our set only. Today one `pipeline` user (readWrite + dbAdmin) serves
every cron line, worker and job on the four boxes, so an audit that only reads holds the rights of an import.
The window above does not wait for this; it runs with `pipeline`, and these steps follow it, one at a time.

- [ ] **Measure first.** For a week on our set, record which collections each box's writers touch (the primary's
      oplog by `ns`, joined to the cron line or job that holds the connection; `writers.sh status` lists the
      holders). Output: a table, cron line or lane → collections written. Guessing the list is how a lane breaks.
- [ ] **Add the users to `listener/users.js`** (same file, same password files, same pin to the box addresses):
      `sl_read` with `read` on `bookstore`, and one writer per lane from the table, each a custom role with
      `find`/`insert`/`update` on that lane's collections only. No writer gets `remove`, `dropCollection`,
      `createIndex` or `renameCollection`: deletion stays an `admin` action (`deleteBookArchived()` and restore).
      Build their URIs with `make-uri.sh` (add the kinds there).
- [ ] **Move readers first.** Give the `scripts/audit/` cron lines, reports and digests the `sl_read` URI. They are
      read-only by contract (`detectors-that-file-issues.md`), so a permission error there is a finding, not an outage.
- [ ] **Then the writers, one lane a day**, main first, then gex45, l7a, cloudlayer. Watch `/progress` for a phase
      that stops after each move; going back is putting the `pipeline` URI back on that line.
- [ ] **Retire `pipeline` on the boxes** once `writers.sh status` and the oplog show nothing signing in as it; keep it
      for `admin`-approved work only. Then rotate its password. Record what moved on #346.

## The way back (any time in the month)

The reverse follower keeps running until **every** caller, the Vercel build included, has left our set: a write
made on our set after it stops never reaches Atlas. (The old Vercel deployment keeps writing to our set until the
rebuild in step 3 takes the traffic.)

1. Pause bulk writers (window step 2). Note the time.
2. Put every non-Vercel caller back on the saved Atlas value (`.pre-cutover` files; `atlas.env` for GitHub and the
   laptop), as in window step 4. If Atlas was locked after window step 7, the saved values carry the old password:
   take the password from `atlas.env` (updated at the lockdown) into each of them. The reverse follower is still on and carries what was written on
   our set meanwhile.
3. Vercel back to the saved value and rebuilt, as in window step 5 (release with `force=true`, or `vercel redeploy`,
   then purge and warm). **Check:** `/opt/sl-mongo/cutover/recent-writes.sh 180 /var/lib/sl-reverse/journal` on `sl-db-1` stays at
   **0 events** for 3 minutes: nothing writes our set any more.
4. Reverse drains: `/var/lib/sl-reverse/apply-state.json` `behind_s` ≤ 5; run
   `SOURCE_URI_FILE=/etc/sl-mongo/self.uri sync-tools.mjs verify` the other way round (or `hash-diff` on `pages`).
5. Stop and disable the reverse units.
6. Start the forward follower on a **fresh stream**: move `/var/lib/sl-follower/journal/recorder-state.json` aside,
   `START_AT` = the time of step 1, start both units, then `sync-tools.mjs verify`. (The fresh stream also replays the
   reverse applier's own writes on Atlas; it copies current documents, so that converges.)
7. Resume writers. **Checks:** a reader page, a sign-in, and `recent-writes.sh 120` on the forward journal showing
   the pipeline's collections again.

## What was rehearsed (2026-11-20)

| Piece | Result |
|---|---|
| Reverse follower, scratch db both sides, 90 min at 20 ops/s | lag p95 3.4 s, no gaps, SIGKILL and a 2 h 42 min stop both resumed, both sides equal |
| Loop guards (`e2e-loop-test.sh`) | a second applier refused (exit 4); the cutover order converges; both directions at once looped |
| Writer pause on main | 150 cron lines paused in 1 s, held 2 min, resumed in 0.03 s, crontab byte-identical |
| Outside caller in Vercel's Frankfurt region (a scratch project, deleted after) | 239 queries a pass (129 reader lookups, 110 searches), 4 passes, through the listener and on Atlas: no errors, same document counts |
| Timing of the same queries (warm passes) | indexed reader lookups p50 3.3 → 8.2 ms (about +5 ms a round trip), p95 86 → 55 ms; searches p50 45 → 29 ms, p95 584 → 74 ms; the 129 reader queries one after another: −21 %, +10 %, −4 % per pass |
