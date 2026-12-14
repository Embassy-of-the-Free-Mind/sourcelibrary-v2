# Runbook: Hetzner is down

PRIOR ART: none fits. `.claude/docs/bph-catalogue-disaster-recovery.md` covers one table; `infrastructure/mongo-selfhost/README.md`
(Backups, restore test), `infrastructure/postgres-selfhost/README.md` (Backups, Replica and failover) and
`workers/web-origin/README.md` (The stored copy) each cover their own piece inside Hetzner. This page joins them into
a recovery *outside* Hetzner. Searched `.claude/docs` and `infrastructure/` for "disaster", "hetzner down", "runbook".

**Read this when** every Hetzner box at once is unreachable or unusable (the account, the network, or all of
Falkenstein, Nuremberg and Helsinki together), not when one box is down. A single box down is covered by the
replica set (Mongo), the Postgres replica (`sl-pg-2`) and the Worker's fallback to the other web box. Rehearsed
2026-12-08 from a Hetzner box (v3 #902, result comment `REHEARSAL-RESULT (hands-on part)`); every time below was
measured then unless it says otherwise. Steps 1 to 4 were run again on 2026-12-09 from a laptop, with only the
recovery bundle's keys ("The kit" below).

**The standby is a rented box, not Vercel** (v3 #1986). This runbook stands up the site on the rescue box itself and points Cloudflare at it. While the
Vercel project still exists it is a second option for step 6 (its env vars pointed at the copy, then a redeploy);
it is not described here and must not be planned on.

## What breaks, and what readers see

Both databases (MongoDB `rs0` on `sl-db-1..3`, Postgres on `sl-pg-1/2`), the web boxes (`sl-web-2..4`), the
pipeline (`main`, `gex45`, `l7a`, `cloudlayer`), the Postgres API front and the search services (page-vector search on
`l7a`, keyword search, CLIP) all sit at Hetzner. Cloudflare (DNS, the `web-origin` Worker, R2 page images) does not.

| Stage | Readers see |
|---|---|
| 0. First minutes to 24 h | Pages a Cloudflare data centre served in the last day: that page, as it was (the Worker's stored copy, `STORED_COPY = 1`, `STORED_COPY_MAX_S = 86400`). Everything else: an error once the dead boxes (a dead tunnel fails in under 0.1 s) and the origin have failed. Search, sign-in, the API, a page nobody nearby opened: errors. Page images from R2 (`images.sourcelibrary.org`) still load. |
| 1. After 24 h | The stored copies are gone: the whole site errors except images. |
| 2. Rescue box up, Cloudflare pointed at it (this runbook) | Reading and translations as of the last backup (Mongo: the previous 22:30 UTC dump; Postgres: about a minute before the outage). Search as listed under step 3. Writes made now are lost at copy-back unless copied by hand (step 7). |
| 3. Hetzner back, switch undone | Normal. |

## The trigger

- **Who decides:** Derek, twice. First for steps 1–5 (rent, restore, run the site on 127.0.0.1): they put a copy of
  both production databases, accounts and emails included, on a rented box, though they cost only about $0.78 an
  hour and change nothing readers see. Ask at the 30-minute mark. Then for step 6, the switch, which changes one
  production DNS record.
- **Lease.** Tag the box `lease-until=<now + 12 h>`; keeping it longer, or past $20 in all, is Derek's word (a day
  is about $19). Nothing enforces the tag during the outage: the watchdog that powers off a Scaleway instance with an
  expired `lease-until` (`scripts/maintenance/gpu-lease-watchdog.mjs`) runs at Hetzner and comes back with it,
  possibly on its own and unannounced. So for as long as the switch is live, keep the tag in the future: renew it
  (Derek's word) before it expires, never let it lapse.
- **Start the restore** when every Hetzner box has been unreachable for **30 min**, or Hetzner's status page shows an
  incident across more than one location. The rescue box is ready to switch about 1 h 45 min after it is rented
  (measured: rented 18:22 UTC, first page served 20:02), so starting early is cheap insurance; destroy it if Hetzner
  returns first.
- **Switch** when Hetzner has been down **2 h** with no recovery time announced, or at once if Hetzner says data is
  lost. Before 2 h the stored copies carry the popular pages, and a switch plus copy-back costs more than it saves.
- **Not a trigger:** one box, one location. The first symptom is the alarm topic going quiet (ntfy is not at Hetzner,
  but the boxes that post to it are): check `https://status.hetzner.com` and try two boxes.

## Credentials

The operator works from the laptop, not from `main`. Each step needs a credential: the Scaleway API key, read keys
for the two backup buckets, the pgBackRest passphrase, and a Cloudflare login with Tunnel and DNS edit. Where each one
lives: the private ops repo, `security/recovery/hetzner-down-credentials.md`. Read it before step 1. Production's
Postgres `jwt.secret` and API keys are not needed: the rescue box makes its own (step 4). A new `AUTH_SECRET` signs
every reader out, which is acceptable.

## The kit: steps 1 to 4 as scripts

`infrastructure/hetzner-down/` runs steps 1 to 4 from a laptop that holds this repo and the offline recovery bundle,
and nothing at Hetzner. It needs `curl`, `jq`, `ssh` and `git`. Every secret comes from the decrypted bundle, by pipe;
the two bucket keys in it are read-only, so the kit cannot change or delete a backup.

1. Decrypt the bundle into a directory only you can read (ops repo, `security/recovery/README.md`, "To recover"):
   `mkdir -m 700 ~/rescue` and write the decrypted file to `~/rescue/bundle.txt`.
2. `export BUNDLE=~/rescue/bundle.txt WORK=~/rescue` and the two bucket names, `SL_DB_BACKUP_BUCKET` and
   `SL_PG_BACKUP_BUCKET` (they are in the ops repo's credentials file, not here).
3. `bash infrastructure/hetzner-down/rent.sh` — step 1. Ends with `rent: ssh up`. A refused key or no stock stops it
   with a sentence; `teardown.sh` removes whatever a failed run made.
4. `bash infrastructure/hetzner-down/restore.sh` — steps 2 to 4. It installs (2 min), then starts both restores on the
   box, detached, and prints the command that shows their progress. Each restore writes its exit code to a `.done`
   file: 0 means restored and checked.
5. Step 5 (the site) and step 6 (the switch) are by hand, below.
6. `bash infrastructure/hetzner-down/teardown.sh` when it is over: deletes the box, both volumes and the security
   group, and reads back from the API that each is gone. Then delete `~/rescue`.

Run as a drill on 2026-12-09 from a laptop with only the bundle's keys (v3 #902). Both databases came back and
passed their checks 94 min after the box was rented; no Hetzner box was used.

| Step (2026-12-09 drill) | Time |
|---|---|
| Rent, to ssh | 27 s |
| Ship the kit and three credentials; install | 4 min |
| Postgres: files (211 GB) 167 s, WAL replay (19 h, 1,105 segments) 283 s, promoted | 8 min |
| Mongo: download + restore + index builds (dump `2026-12-08T223028Z`, 125.4M documents, 0 failed) | 85 min |
| Mongo: oplog replay (48,224 entries) and `presence` | under 1 min |
| Mongo: count and index check against the manifest (236 collections, 0 mismatches) | 4 min |
| Teardown and read-back | 1 min |

Postgres lost under 2 min of writes (last replayed transaction 21:30:21 UTC, promoted 21:32). Cost: 1.59 h, about
€1.15 at list prices. Not in the drill: step 5 (the site, run in the 2026-12-08 rehearsal) and step 6 (the switch).
What ran as it is here: `teardown.sh`. The other scripts are the drill's own with the bundle read from a file, the
output directory renamed and a few refusals added; in that form they have not been run again.

## Steps, with measured times

Rehearsal of 2026-12-08: `POP2-16C-64G` (16 vCPU, 64 GB) in `nl-ams-2`, a 700 GB sbs volume at 15K iops; €0.59/h for the server, about
$0.78/h in all. Renting to first page served: **1 h 41 min**. Postgres was done within 11 min; Mongo set the pace.

### 1. Rent the rescue box (1 min)

Scaleway Amsterdam: the backup buckets are in `nl-ams`, so the download is in-region and free. `nl-ams-1` had no
stock on the day; `nl-ams-2` did. x86_64, 16 vCPU and 64 GB RAM (`POP2-16C-64G`), Ubuntu 24.04, one block volume of
~700 GB. Security group: inbound deny, tcp/22 from the operator's address only. Pass the operator's ssh key in
cloud-init `user_data` (not on the account). Name and tag it `hetzner-down-<date>` with a `lease-until=<ISO time>` tag (a full time such as `2026-12-09T06:00:00Z`; a bare date reads as
00:00 UTC and can already be expired),
and add its `infrastructure/machines.json` row by PR, so the 06:05 machines check does not call it unknown.

### 2. Install (2 min)

The production majors: `mongod`/`mongosh`/database-tools; node 22; Postgres 17 with pgvector 0.8.0 built without
`-march=native`, pg_cron, pgBackRest and PostgREST at the versions in `infrastructure/postgres-selfhost/install.sh`
(read the repo, not the dead box: the repo is on GitHub and on the laptop). Everything bound to 127.0.0.1.
Traps met: the Mongo apt key is `server-9.asc` (`server-9.0.asc` is a 404); with `/etc/sl-mongo` at mode 700 the
`mongodb` user cannot reach its `run/` directory and `mongod` will not start (use 711).

### 3. Restore MongoDB (93 min, the critical path)

The **fallback dump is the backup of record** (PBM cannot restore on 9.0; mongo README, Backups). Follow the
restore test (`infrastructure/mongo-selfhost/backup/restore-test.sh`) but keep the data: one pass of
`aws s3 cp …/fallback/<newest>.archive.gz - | gunzip | archive-tee.py | mongorestore --drop` (users and
`bookstore.presence` left out), then `oplog-replay.mjs`, then `build-indexes.js` for `presence`, then compare
counts with `manifests/fallback-<name>.json`. Single-member `rs0` on 127.0.0.1. Data lost: everything after that
dump (daily at 22:30 UTC, so up to ~24 h).

| Sub-step | Time |
|---|---|
| Download + restore of the data, one pass (backup `2026-12-07T223103Z`, 125.1M documents, 0 failed) | 80 min |
| Index builds (end of `mongorestore`) | 8 min |
| Oplog replay (67,659 entries) | 1 min |
| `presence` rebuild + count/index check (235 collections, 0 mismatches) | 4 min |

Search: the dump holds no mongot (Atlas Search) indexes, and the rehearsal did not build them. Their definitions are in
`manifests/search-defs-<name>.json`; install mongot as `install-member.sh` does and create them, or accept that the
`$search` paths time out (search's books, gallery, index, canon, collections, name-chooser lanes; holdings check;
image search). This step is not yet timed.

The restore uses about one core: one archive stream feeds one `mongorestore`, and 15 of 16 cores sat idle. A bigger
box does not make it faster; a dump split into several archives would.

### 4. Restore Postgres (6 min, in parallel with step 3)

`pgbackrest --stanza=sl restore` of the newest backup + WAL with `--archive-mode=off` (a copy must never push WAL
into the production repository); before the first start `max_logical_replication_workers = 0`,
`cron.launch_active_jobs = off`, empty `primary_conninfo`. Data lost: about a minute (`archive_timeout` 60 s).
Then PostgREST on 127.0.0.1 with a NEW `jwt.secret` and a new `authenticator` password made on the box, and keys
minted there (`front/keys.py`). Production strips `/rest/v1` in Caddy (`front/Caddyfile`): run Caddy with that
file on 127.0.0.1, or any small proxy that does the same.

| Sub-step | Time |
|---|---|
| `pgbackrest restore` of the files (210 GB; the 2026-12-08 02:41 diff on the 2026-12-06 full) | 3 min |
| Start + WAL replay + promote (last transaction 1 min 19 s before the promote) | 2 min |
| PostgREST, new `jwt.secret`, new keys, `/rest/v1` proxy | under 1 min |

`pgbackrest restore` refuses `--target-action` together with `--type=default`: leave it out.

### 5. Run the site on the rescue box (about 3 min after Mongo is done)

`git archive` of `main` onto the box, `npm ci`, `npm run build`, `next start` on 127.0.0.1:3000. The env file starts
EMPTY: `MONGODB_URI`/`MONGODB_DB` (the local copy), `SUPABASE_URL` (the local proxy) and the two new keys, public
`NEXT_PUBLIC_*` values, a new `AUTH_SECRET`/`NEXTAUTH_SECRET`, `NEXTAUTH_URL=https://sourcelibrary.org`, the Google
client. The services that live at Hetzner (`VECTOR_SEARCH_URL`, `KEYWORD_SEARCH_URL`, `CLIP_URL`) are left unset: semantic, keyword and visual search time out. **Set `CLIP_URL` to
something anyway**: unset, `src/lib/clip.ts` falls back to a hard-coded Hetzner address. Also set
`AUTH_TRUST_HOST=true` (Vercel sets it itself; without it `/api/auth/session` answers 500 `UntrustedHost`). Use
`npm run build`, not bare `next build` (the prebuild makes `src/lib/vendor/lamejs-bundle.js`), and build only once Mongo is
whole (a partial copy fails prerendering `/explore`). Measured: `npm ci` 1 min, build 2 min, `next start` to first
page 4 s.
Check by eye through an ssh tunnel (`ssh -L 3300:127.0.0.1:3000 <rescue>`) before any switch: in the rehearsal a book page, the English reading page and the reader's page image (from R2) passed; `/auth/signin`
loaded; `/search?q=hermes` gave author and text matches but 12 of its lanes timed out (no mongot, no Hetzner
search services). `/library`, `/gallery`, `/collections`, `/explore` answered 200.

### 6. The switch (described, not performed in the rehearsal; Derek's word)

The Worker sends a request to a box first, and when that fails, to the zone's origin with a plain `fetch(request)`
(`vercelWithin()` in `workers/web-origin/src/index.ts`): the origin is whatever the apex DNS record points at. With
Hetzner down every box tunnel is down, and a box binding then fails in under a tenth of a second (`workers/web-origin/README.md`,
"When the tunnel or the box is down"). So **only the apex record changes; the Worker stays as it is.** Leaving it
keeps the stored copy, which the Worker serves only on its box path, as the net if the rescue box falters. Both
databases stay on 127.0.0.1; nothing on the box listens publicly.

1. **Writes.** Nothing at Hetzner writes; the risk is the site writing sign-ups, likes, comments and admin edits
   into a copy that will be thrown away. There is no single write-freeze switch today. Accept that writes made during
   the outage are lost at copy-back, unless they are copied back by hand (step 7).
2. **A tunnel from the rescue box.** From the laptop, with a Cloudflare token that has Tunnel Edit: create a
   remotely-managed tunnel `sl-rescue` with ingress `sourcelibrary.org → http://127.0.0.1:3000` and
   `www.sourcelibrary.org → http://127.0.0.1:3000`, then run its connector on the box (`cloudflared service install
   <token>`, token by pipe). `infrastructure/postgres-selfhost/front/tunnel.sh` is the pattern (API calls, token by
   pipe, `Registered tunnel connection` check); it runs from main and refuses to repoint a name that is not already
   a tunnel CNAME, so it does not do the apex by itself. Readers see nothing yet.
3. **The apex record.** Read and save the current `sourcelibrary.org` and `www` records (type, content, proxied)
   from the dashboard or `GET /zones/<zone>/dns_records?name=sourcelibrary.org`: that is the undo. Replace them with a
   proxied CNAME to `<tunnel id>.cfargotunnel.com` (Cloudflare flattens a CNAME at the apex). Takes effect within a
   minute: every reader's page now comes from the rescue box, and a stored copy answers only if the rescue box
   fails (a 5xx, an error, or no headers within 8 s).
4. **Purge, then check.** A zone purge (`.claude/docs/invariants/deploy-and-caching.md`) clears pages cached from the
   last production build, which point at CSS chunks the rescue build does not have. It also clears the Worker's stored
   copies (same zone cache, keys under `/_box/stored-copy`), so purge only after the rescue box answers through the
   tunnel. Then check by eye from outside: a book page, a translated page, search, a page image, the sign-in page.
5. **Only if readers still wait** (the Worker's counters show slow box failures): set the box shares to 0 from a
   checkout of current `main`, every `*_PERCENT` var in `workers/web-origin/wrangler.toml` (today `PERCENT`,
   `BOT_PERCENT`, `API_PERCENT`, `IMAGE_PERCENT`, `APP_PERCENT`, `FAMILY_PERCENT`/`FAMILY_BOT_PERCENT` as `all=0`) plus
   `BOX_LOCALE_TWINS:0` and `BOX_SHARED:0`, with `npx wrangler deploy --var NAME:0 …`. That also turns the stored copy
   off for every reader: the rescue box is then the only origin.

### 7. When Hetzner returns

Hetzner may come back on its own, before anyone checks it. The moment the web boxes' tunnels reconnect, the Worker
sends their share of readers (`/book` at `PERCENT`, and the API, image and page-family shares) to them again, and
those readers write to production; everything else still goes to the rescue box until the apex is undone. If step
6.5 was run, nothing goes to Hetzner until it is undone.

1. Check the rescue box's `lease-until` tag is still in the future (or remove it: an untagged non-GPU instance is
   reported, never stopped). Note the time; from now the rescue copy takes no new writes that matter. If
   production's databases do not look healthy yet, set the box shares to 0 (step 6.5) until step 3 passes.
2. **Hetzner's data wins.** Never restore the rescue copy over production. If writes landed on the copy that must
   be kept (new accounts, edits), export exactly those rows by time window and replay them by hand into production
   after checking each for conflicts.
3. Bring Hetzner up and check it: `rs.status()`, `sl-pg-1` out of recovery, backups and WAL archiving resume, the web
   boxes answer on their tunnels.
4. Undo the switch in reverse: if step 6.5 was run, the Worker back to `wrangler.toml` (`npx wrangler deploy` from
   current `main`, no `--var`); the apex and `www` records back to the saved values; purge; delete the `sl-rescue`
   tunnel.
5. Destroy the rescue box and its volume, read back from the Scaleway API that they are gone, close its
   `machines.json` row. The copy holds accounts and emails: it must not outlive the outage.

## Cost

About $0.78 an hour for the box above (server, 700 GB volume, IPv4, list prices). The rehearsal ran 1.76 h and cost
about €1.27 (≈ $1.37). A real outage of a day costs about $19; the downloads are in-region and free.

## What the rehearsal found missing

1. `CLIP_URL` has a hard-coded Hetzner fallback in `src/lib/clip.ts`: set `CLIP_URL` on the rescue box.
2. Search beyond author and text matches needs mongot and the vector, keyword and CLIP services, all at Hetzner.
   Not restored; untimed.
3. The Mongo restore is single-stream (80 min of one core). Splitting the dump is the way to make it faster.
4. Not rehearsed: the switch itself (step 6), which changes production DNS.
