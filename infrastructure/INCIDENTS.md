# Incidents: what to do when production breaks (v3 #2154)

PRIOR ART: `infrastructure/hetzner-down.md` (all of Hetzner gone: the rescue box), `workers/web-origin/README.md`
("The automatic stop", "Operating", "The stored copy"), `infrastructure/web-box/README.md` (rollback),
`infrastructure/mongo-selfhost/README.md` ("What runs where", "Upkeep"), `infrastructure/postgres-selfhost/README.md`
("Replica and failover") and `CUTOVER.md` (the front and the SQL listener on a failover), `.claude/docs/database-incidents.md`
(the March Atlas log; history only). Each covers its own piece. This page is the index a cold session opens first:
one page per failure, the first commands, the switch and its undo. It links out for the long version.

**Read this when** something readers use is down or wrong, or an alarm fired and you are the session on duty.
Every command below was run on 2026-12-10 between 22:30 and 22:45 UTC while this page was written; the line under
it is the real shape of its output then (a healthy system). Run them **on main** (`clawdbot`) unless the page says
the laptop. Box names only; no address, key or token appears here (the repo is mirrored publicly).

## Before anything: where am I, what is up

```
hostname                                         # clawdbot = main. Elsewhere: start a job on main (box.sh main start)
scripts/workers/sl-ssh.sh check                  # every Source Library box, ~10 s
  sl-db-2        ok     1134 ms  sl-db-2 load 0.78 0.48 0.51 up 773062s
  sl-masters-1   ok      394 ms  size 20T used 19T avail 1.9T 91%
/root/bin/situation                              # jobs, lanes, alarms, open decisions, ~7 s
```

- One way into any box by name: `scripts/workers/sl-ssh.sh <name> '<command>'` (`sl-ssh.sh list` for names and
  routes). cloudlayer and l7a take the mesh only: `/root/bin/box.sh l7a health` →
  `host earthai-l7a up up 2 weeks, 3 days ... load 21.73 11.35 7.84 cpus 16`.
- What each box is for, what dies with it and what takes over: `infrastructure/machine-roles.md` (generated from
  the boxes by `scripts/maintenance/machine-roles.mjs`) and `infrastructure/machines.json` (`if_down`, `backup`).
- Alarm logs on main: `/var/log/sourcelibrary/<name>.log` (web-origin-fallbacks, uptime-monitor, vercel-prod-watch,
  speed-probe, search-probe, machines-heartbeat, machines-check, signin-outcome-alarm, traffic-anomaly).
- **Who may act.** A switch with an undo (a Worker var, a box rollback, a tunnel stopped, a member stepped down,
  a Postgres promotion) is the session on duty's to take when readers are hurt now: do it, verify, then report on
  the issue. Deleting data, spending above $20, a new key or grant, or telling outside people: Derek's word.
- **Undo first, report second** when a change you made goes wrong.

## How a request reaches readers (one paragraph)

`sourcelibrary.org` is Cloudflare. The `sourcelibrary-web-origin` Worker sends anonymous `/book` pages (PERCENT 100),
crawlers (BOT_PERCENT 100) and shares of the API (50), images (50) and page families (all=50) to the two web boxes
`sl-web-2` and `sl-web-3` through Cloudflare tunnels; everything else, signed-in readers, and any request both boxes
fail goes to Vercel (project `sourcelibrary-v2`, branch `release`). When Vercel fails too, the Worker serves its
stored copy of the page (up to 24 h old). Data: MongoDB `rs0` (`sl-db-2` primary, `sl-db-3`, hidden `sl-db-1` in
Helsinki) behind haproxy listeners on db-2/db-3; Postgres `sl-pg-1` (primary) streaming to `sl-pg-2`, reached by
PostgREST through the `cloudflared-sl-pg` tunnel. Page images: R2 (`images.sourcelibrary.org`), Cloudflare only.
Every alarm and the pipeline run on main.

---

## 1. The site is down (every page errors)

**Readers see:** an error or Cloudflare's 5xx page on the homepage and on books.

```
curl -sS -o /dev/null -w '%{http_code} %{time_total}s\n' https://sourcelibrary.org/
  200 0.290395s
curl -sS -o /dev/null -D - https://sourcelibrary.org/book/6836f8ee811c8ab470a5ff35 | grep -i -E '^(HTTP|x-sl-origin)'
  HTTP/2 302          x-sl-origin: box        (a box answered; "vercel-fallback" = every box failed; none = Vercel)
curl -sS -o /dev/null -D - https://sourcelibrary.org/collections | grep -i -E '^(HTTP|x-vercel-cache)'
  HTTP/2 200          x-vercel-cache: MISS    (Vercel answered)
```

Then sort by which half is broken: `/book` broken and `/collections` fine → the boxes (pages 3, 4); `/collections`
broken and `/book` fine → Vercel (page 6); both broken → the Worker (page 5), the databases (pages 7, 8) or
Cloudflare (page 10). Check the data side in one call: `curl -sS https://sourcelibrary.org/api/status` →
`{"status":"ok","latency":{"db_ping":7,"book_query":55},...,"version":"0c16af31"}` (a Mongo round trip; `version`
is the release commit Vercel serves). A release that just went out and broke everything: page 2's rollback.

**Owner:** the session on duty; Derek for anything under "Who may act".

## 2. Book pages are slow, or a release broke them

**Readers see:** `/book` pages take seconds, or render wrong (unstyled, missing text) since the last release
(07:00, 13:00, 19:00 UTC).

```
tail -1 /var/log/sourcelibrary/speed-probe.log        # every 15 min; JSON rows per request
  {"ts":"2026-12-10T22:24:05Z",...,"rows":[{"req":"book","mode":"cached","ms":625,...,"origin":"box","ok":true},
   {"req":"book","mode":"origin","ms":1139,...,"cf":"MISS",...
tail -2 /var/log/sourcelibrary/web-origin-fallbacks.log   # every 5 min: the Worker's own counters
  2026-12-10T22:37:04Z ok: pages: 0 of 330 box misses failed (0.0%, 8 cache hits); ... api: 0 of 172 failed ...
  2026-12-10T22:37:04Z standby: ok: Vercel 200 ..., deployment dpl_8PGa... on 0c16af31 = release
bash infrastructure/web-box/rollback-all.sh status   # which release each box serves, and any hold
  == sl-web-2
  live: 0c16af31a771a72f2d7ee228eb08c22573a70ad4
  hold: none
  built: 0c16af31... b04c9072... c8b66400...
```

Load on the boxes: `scripts/workers/sl-ssh.sh check sl-web-2 sl-web-3` (load above ~8 on 16 CPUs is the box).

**The switch (a bad release):** `bash infrastructure/web-box/rollback-all.sh rollback <previous sha from "built">`
puts both boxes on the earlier release, one box after the other, and holds them there. It refuses unless every box
has that release built. Vercel serves the rest of the site and is NOT rolled back by it: `npx vercel rollback` from
the laptop (or the Vercel dashboard → Deployments → Promote the previous one), and revert the bad commit on main so
the next release window does not ship it again.
**Undo:** `rollback-all.sh resume` (each box follows `release` again within 5 min).
**Owner:** the session on duty. Long version: `infrastructure/web-box/README.md`, "Rollback (#903)".

## 3. One web box is down

**Readers see:** almost nothing. The Worker tries the other box; each Worker isolate skips a box after 3 failures in
a row for 30 s, so a dead box costs a reader at most one 1.5 s wait. The automatic stop pages when more than 2% of
the requests to a box fail; its line names the cause: `tunnel down`, `Caddy down behind a live tunnel`, `Next down
behind Caddy`.

```
tail -1 /var/log/sourcelibrary/web-origin-fallbacks.log      # look for "per box: web2 40/540 (tunnel down ...)"
scripts/workers/sl-ssh.sh sl-web-2 'systemctl is-active caddy sl-web@3101 sl-web@3102 sl-web@3103 sl-web@3104 cloudflared-sl-web cloudflared-sl-web-edge | paste -sd" "'
  active active active active active active active
scripts/workers/sl-ssh.sh sl-web-2 'journalctl -u sl-web@3101 -n 30 --no-pager'
```

**The switch:** restart what is down (`systemctl restart sl-web@3101` and the like, or `caddy`). If the box itself
is sick (load, disk, a bad build), take it out of the Worker by stopping its tunnels: `sl-ssh.sh sl-web-2
'systemctl stop cloudflared-sl-web cloudflared-sl-web-edge'`. A dead tunnel fails in under 0.1 s, so readers go
straight to the other box. The cleaner way, from the laptop, is to deploy the Worker with one box:
`npx wrangler deploy --var BOX_BINDINGS:BOX_WEB3=https://box1.sourcelibrary.org` (in `workers/web-origin`).
**Undo:** `systemctl start cloudflared-sl-web cloudflared-sl-web-edge`; or `npx wrangler deploy` from main's tree.
**Owner:** the session on duty. Box gone entirely (Hetzner shows it off): page 9.

## 4. Both web boxes are down

**Readers see:** `/book` pages still load, from Vercel, after the boxes fail (a dead tunnel fails fast; a hung box
costs 1.5 s + 3 s). The counters show `fallback`; the page says "fail".

```
curl -sS -o /dev/null -D - https://sourcelibrary.org/book/6836f8ee811c8ab470a5ff35 | grep -i x-sl-origin
  x-sl-origin: box               (both down: "x-sl-origin: vercel-fallback")
scripts/workers/sl-ssh.sh check sl-web-2 sl-web-3 sl-db-2
```

Both boxes down at once is usually their common cause: a bad release (page 2's rollback), MongoDB (page 7), or
Falkenstein (page 9).

**The switch:** the kill switch, from the laptop, `npx wrangler deploy --var PERCENT:0 --var BOT_PERCENT:0 --var
API_PERCENT:0 --var IMAGE_PERCENT:0 --var FAMILY_PERCENT:all=0` in `workers/web-origin` (or the Cloudflare dashboard
→ Workers → `sourcelibrary-web-origin` → Settings → Variables). Under a minute; every reader goes to Vercel without
waiting on a box. No box holds a Workers-edit key, so main cannot do this: the dashboard, or the laptop.
Read the live values first, from main (read-only token):
```
bash -c 'set -a; . /root/sourcelibrary/.env.production.local; set +a; T=$CLOUDFLARE_READ_ALL_TOKEN
 A=$(curl -s -H "Authorization: Bearer $T" https://api.cloudflare.com/client/v4/accounts | python3 -c "import json,sys;print(json.load(sys.stdin)[\"result\"][0][\"id\"])")
 curl -s -H "Authorization: Bearer $T" https://api.cloudflare.com/client/v4/accounts/$A/workers/scripts/sourcelibrary-web-origin/settings \
 | python3 -c "import json,sys;print(\" \".join(b[\"name\"]+\"=\"+str(b.get(\"text\")) for b in json.load(sys.stdin)[\"result\"][\"bindings\"] if \"PERCENT\" in b[\"name\"]))"'
  API_PERCENT=50 APP_PERCENT=0 BOT_PERCENT=100 FAMILY_BOT_PERCENT=all=25,home=0,search=0,library=0 FAMILY_PERCENT=all=50 IMAGE_PERCENT=50 PERCENT=100
```
**Undo:** `npx wrangler deploy` from an up-to-date main (the vars come back from
`wrangler.toml`). Vercel's bill rises while the boxes are out (about $576 a month of crawler traffic alone).
**Owner:** the session on duty decides; whoever has the laptop or the dashboard flips it.

## 5. The Worker is broken (every page errors or misroutes)

**Readers see:** errors on every route, including routes Vercel serves, right after a Worker deploy.

```
# from main, read-only (CLOUDFLARE_READ_ALL_TOKEN in .env.production.local):
bash -c 'set -a; . /root/sourcelibrary/.env.production.local; set +a; T=$CLOUDFLARE_READ_ALL_TOKEN
 A=$(curl -s -H "Authorization: Bearer $T" https://api.cloudflare.com/client/v4/accounts | python3 -c "import json,sys;print(json.load(sys.stdin)[\"result\"][0][\"id\"])")
 curl -s -H "Authorization: Bearer $T" https://api.cloudflare.com/client/v4/accounts/$A/workers/scripts/sourcelibrary-web-origin/deployments \
 | python3 -c "import json,sys;[print(x[\"created_on\"][:19],[(v[\"version_id\"][:8],v[\"percentage\"]) for v in x[\"versions\"]],(x.get(\"annotations\") or {}).get(\"workers/message\",\"\")[:60]) for x in json.load(sys.stdin)[\"result\"][\"deployments\"][:3]]"'
  2026-12-09T11:05:05 [('6fa5a56a', 100)] reader pass evasion flags (#2028), from origin/main 09ef3076
  2026-12-09T09:45:09 [('f11696aa', 100)]
```

**The switch:** roll the Worker back to the previous version: `npx wrangler rollback <version-id>` (laptop, in
`workers/web-origin`), or the dashboard → Workers → `sourcelibrary-web-origin` → Deployments → Rollback. Wrangler is
not installed on main and no box holds a Workers-edit token. If the Worker cannot be fixed at all, the route itself
can be removed in the dashboard (Workers Routes), which sends everything to Vercel: a bigger switch, Derek's word
unless the site is fully down. **Undo:** deploy the newer version again (`npx wrangler deploy` from main's tree).
**Owner:** the session that deployed it; else the session on duty with Derek's laptop session.

## 6. Vercel is down, or the Vercel deployment is broken

**Readers see:** `/book` still works (the boxes); everything else (`/collections`, search pages, sign-in, the
admin) errors. Signed-in readers see errors everywhere (they are always sent to Vercel). After Vercel fails the
Worker serves its stored copy of a page if a Cloudflare data centre stored one in the last 24 h.

```
tail -2 /var/log/sourcelibrary/vercel-prod-watch.log
  behind main: 4 commits, 0 touching build inputs
  no open issue
tail -1 /var/log/sourcelibrary/web-origin-fallbacks.log | grep -o 'standby: .*'
  standby: ok: Vercel 200 (after a 301 to the book's slug), operator pass sent, deployment dpl_8PGa... on 0c16af31 = release
curl -sS -o /dev/null -w '%{http_code}\n' https://sourcelibrary.org/collections     # 200 while Vercel serves
```

Then `https://www.vercel-status.com`. A broken deployment (not Vercel itself): `npx vercel ls sourcelibrary-v2
--meta githubCommitSha=<sha>` from a checkout with `.vercel/project.json`, and promote the previous one
(`npx vercel rollback`, laptop). Unstyled pages after a deploy are stale HTML pointing at dead CSS, not a data
problem: `.claude/docs/invariants/deploy-and-caching.md`.

**The switch (Vercel itself down):** none fast. The boxes already serve `/book` and shares of everything else;
raising the shares (`API_PERCENT`, `IMAGE_PERCENT`, `FAMILY_PERCENT` to 100, laptop as on page 4) moves more readers
onto the boxes. Signed-in pages stay on Vercel. **Undo:** `npx wrangler deploy` from main's tree.
**Owner:** the session on duty; raising shares above the README's ladder is review-and-take.

## 7. MongoDB primary lost (or the database is slow)

**Readers see:** if `sl-db-2` dies, a few seconds of failed writes and slow reads while `sl-db-3` is elected
(automatic, three votes). If both Falkenstein members die: no primary, so every page that is not cached errors.

```
scripts/workers/sl-ssh.sh sl-db-2 'bash /opt/sl-mongo/ops/health.sh'      # read-only, ~5 s; or on sl-db-3
  == sl-db-2  2026-12-10 22:39:14 UTC
  disk /: 54% 135G  (alarm above 75 %)
  enabled units: mongod=active mongot=active pbm-agent=active haproxy=active sl-alarms.timer=active
  set: this member PRIMARY, 0 s behind the primary; members SECONDARY, PRIMARY, SECONDARY
  oplog window: 367.3 h  (alarm under 24 h)
  mongod 9.0.7, up 8.9 days; connections 425 of 25600 (73 active), rejected 0
  listener: 199 connections of 4000 from 67 addresses ...; certificate ... ends in 69 days (alarm under 21)
curl -sS https://sourcelibrary.org/api/status       # db_ping in ms; an error here = the app cannot reach Mongo
```

**The switch:** one member lost: nothing (the set elects); restart it when the box is back
(`systemctl start mongod` on it; `ops/restart-member.sh` for the order). Slow, and the primary is the cause:
`rs.stepDown(600)` on the primary moves it to `sl-db-3` (undo: wait 600 s; `sl-db-2` has priority 2 and takes it
back). Both Falkenstein members lost: `sl-db-1` holds a current copy and can be forced primary by hand
(`rs.reconfig(cfg, {force: true})`, mongo-selfhost README "What runs where"); clients reach the set through the
listeners on db-2/db-3, which are down with them, so this also needs a listener on `sl-db-1`. That is Derek's word:
a forced config can lose the writes the dead members held. All of Hetzner gone: `infrastructure/hetzner-down.md`.
**Owner:** the session on duty for restarts and step-downs; Derek for a forced reconfig.

## 8. Postgres primary lost

**Readers see:** what reads Postgres fails: translation search, the embedding and related lanes, analytics,
catalogue tables; book pages from MongoDB still render. Job boxes' SQL scripts fail.

```
scripts/workers/sl-ssh.sh sl-pg-1 "sudo -u postgres psql -Atc \"select pg_is_in_recovery(), application_name, state, coalesce(replay_lag::text,'0') from pg_stat_replication right join (select 1) x on true\"; systemctl is-active postgresql@17-main postgrest caddy cloudflared-sl-pg sl-pg-backup.timer | paste -sd' '"
  f|sl-pg-2|streaming|00:00:00.004055       (f = primary; the standby streaming, lag 4 ms)
  active active active active active
scripts/workers/sl-ssh.sh sl-pg-2 "sudo -u postgres psql -Atc 'select pg_is_in_recovery(), now()-pg_last_xact_replay_timestamp()'; systemctl is-active postgresql@17-main postgrest caddy cloudflared-sl-pg | paste -sd' '"
  t|00:00:51.512043                          (t = standby; 51 s since the last replayed write)
  active inactive active active              (postgrest off on the standby, as it should be)
# the public API through the tunnel (prints a status, never the key):
bash -c 'set -a; . /root/sourcelibrary/.env.production.local; set +a; curl -s -o /dev/null -w "%{http_code} %{time_total}s\n" "$SUPABASE_URL/rest/v1/page_translations?select=book_id&limit=1" -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY"'
  200 0.119674s
```

**The switch:** only once `sl-pg-1` is really gone (Hetzner shows it off or it has not answered for 10 min) and
NOT while it might come back as a primary. On `sl-pg-2`: `sudo -u postgres psql -c 'select pg_promote()'`, then
`touch /etc/sl-postgres/is-primary /var/lib/sl-pg-alarms/archive-expected /var/lib/sl-pg-alarms/backup-expected`
and `systemctl enable --now sl-pg-backup.timer postgrest` (3 s measured, 2026-11-22). Then move the public API name's
route to `sl-pg-2`'s tunnel (Cloudflare dashboard → Zero Trust → Tunnels; laptop) and, for the job boxes, the four
listener steps in `infrastructure/postgres-selfhost/CUTOVER.md` ("The SQL listener on a failover"). Exact steps and
the way back: postgres-selfhost README "Replica and failover". Never start the old primary while the new one serves:
it would write on its old timeline.
**Undo:** "The way back" in that README (make the old primary a replica of the new one; a planned switchover back).
**Owner:** the session on duty (it has an undo and readers are hurt); tell Derek in the same hour.

## 9. A box is unreachable

**Readers see:** depends on the box: `infrastructure/machine-roles.md`, column "if it dies". Only the web boxes
(page 3), the database boxes (pages 7, 8) and main (CLIP search; every alarm goes quiet) touch readers.

```
scripts/workers/sl-ssh.sh check <name>                          # ok/FAIL and the time; three tries on a connection failure
bash -c 'set -a; . /root/.hcloud.env; set +a; curl -s -H @<(printf "Authorization: Bearer %s\n" "$HCLOUD_TOKEN") "https://api.hetzner.cloud/v1/servers?per_page=50" | python3 -c "import json,sys;[print(s[\"name\"],s[\"status\"]) for s in json.load(sys.stdin)[\"servers\"]]"'
  clawdbot running
  earthai-live running
  sl-db-1 running
tail -3 /var/log/sourcelibrary/machines-heartbeat.log          # every 5 min, every box
  [machines-heartbeat] sl-pg-2: load 0.01/16, mem 23043/31337 MB free, disk 76%
```

`running` in the API and no ssh: the box is up and wedged (load, memory, a full disk) or its firewall changed.
Look at it through the Hetzner Cloud console (web) before rebooting; `status.hetzner.com` for a location outage.
main itself drops new ssh under load (seen at load 4, 2026-12-10): sl-ssh retries three times.

**The switch:** a reboot through the Hetzner console or API (`POST /v1/servers/<id>/actions/reboot`) is the session
on duty's when the box serves readers and has been unreachable 10 min; a database box only after its page (7, 8)
says the set or the standby has taken over. Never rebuild, resize or delete. **Undo:** none needed; a reboot keeps
the disk. **Owner:** the session on duty; a box of earthlove or MakeMode is theirs (see `project` in machines.json).

## 10. Cloudflare is down

**Readers see:** nothing loads, the site and the images both: DNS, the Worker, the tunnels and R2 are all Cloudflare.

```
curl -sS -o /dev/null -w '%{http_code}\n' https://sourcelibrary.org/              # 200
curl -sS -o /dev/null -w '%{http_code}\n' https://images.sourcelibrary.org/       # 404 (R2's answer for the bare root): Cloudflare is up; a timeout is not
```

Then `https://www.cloudflarestatus.com`. **The switch:** none. The boxes have no public web port (tunnels only, by
design) and DNS is at Cloudflare. Wait, and say so on the issue. **Owner:** Cloudflare; the session on duty watches.

## 11. The pipeline (or the alarms) went silent

**Readers see:** nothing at first. The tell is the absence: the ntfy topic goes quiet, `/root/bin/situation`'s
lanes go red, no new pages are translated. Almost everything automatic runs from main's crontab.

```
crontab -l | grep -v -E '^\s*(#|$)' | wc -l              # main's live crontab
  200
ls -t /var/log/sourcelibrary/*.log | head -3 | xargs -n1 stat -c '%y %n'
  2026-12-10 22:42:20 /var/log/sourcelibrary/pipeline.log     (minutes old = cron is running)
journalctl -u cron --since '-10 min' --no-pager | grep -c CMD
  57
/root/bin/situation                                       # red lanes, stopped jobs, the spend dial
```

Old logs: is cron running (`systemctl is-active cron`), is the disk full (`df -h / /mnt/HC_Volume_105839809`), is
the spend dial paused (`node --env-file=.env.production.local scripts/maintenance/set-dial.mjs --show`, a pause is
deliberate, read why before lifting it; shape `current: paused=false daily_budget_usd=$0`). main unreachable: page 9; every alarm is on main, so its loss is silent.
**The switch:** restart what stopped; never re-install the crontab wholesale (back it up, append only, verify).
**Owner:** the session on duty; the pipeline lanes in `.claude/docs/book-process.md`.

## 12. A key leaked

**Readers see:** nothing, until it is used: a bill, a database dump, a defaced page.

```
git log --oneline -S '<first 8 characters of the key>' --all | head   # did it reach a commit? (in a checkout)
grep -n 'public-mirror' scripts/workers/crontab.production
  10 5 * * 1 ... public-mirror.sh ...          (Mondays 05:10 UTC: main is copied to the PUBLIC v2 repo)
```

**The switch, in this order:** (1) revoke it at the provider first (Cloudflare, Hetzner, Vercel, Gemini, the database
password); a revoked key is harmless wherever it sits. (2) Put the new value where the old one was: Vercel env vars,
`/root/sourcelibrary/.env.production.local` on main, the box env files that hold it. (3) If it is in a commit on
main, it is in the next public mirror run: stop that run, and remove the key from history with Derek. Where each
key lives and its rotation steps: the private ops repo, `security/` (never this repo). `security-scan` (gitleaks) runs
on every PR. **Undo:** none: a revoked key stays revoked. **Owner:** revoking is the session on duty's (it narrows
access); a new key or a history rewrite is Derek's word.
