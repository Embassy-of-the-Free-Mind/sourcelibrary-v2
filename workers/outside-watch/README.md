# Outside watch (v3 #2326, plan step 8)

Every alarm we have runs on `main` (Nuremberg). If Hetzner Germany goes away, or main's crons stop, the alarm
topic goes **quiet, not red**. This Worker runs at Cloudflare and pages the alarm topic when the boxes stop
reporting.

- **Beats in:** `scripts/maintenance/machines-heartbeat.mjs` POSTs `/beat` after every run: on main every
  5 min (`--ssh`: main itself plus every database and web box it reached), and on any job box whose 10-min
  work-board push carries `--self`. It reads `/root/.outside-watch.env` (`OUTSIDE_WATCH_URL`,
  `OUTSIDE_WATCH_TOKEN`; root only, `chmod 600`). If that file is missing it does nothing. The beat is sent
  before any MongoDB write, so a database outage does not silence it.
- **Pages:** a cron every 5 min. A **high** page goes to the alarm topic when no box at all, or `main`
  (`MUST_BEAT`), has beaten for 30 min (`SILENT_MIN`). Each alarm pages once; a **low** all-clear follows when
  beats return. Nothing pages before the first beat.
- **Secrets** (Worker secrets, never in the repo): `BEAT_TOKEN` (the same value as `OUTSIDE_WATCH_TOKEN` on the
  boxes; it opens nothing outside this Worker: beats, `/status`, and at most one drill page an hour), `NTFY_URL`,
  `NTFY_TOKEN` (copies of the alarm topic's values; rotate the ntfy token if this Worker is ever doubted).
- **State:** one Durable Object (`Watch`, name `fleet`), SQLite-backed: the last beat per box and what has paged.

## Endpoints (workers.dev only, each needs `Authorization: Bearer <BEAT_TOKEN>`)

| | |
|---|---|
| `POST /beat` `{"boxes":["main"]}` | record a beat |
| `GET /status` | stored state, and what a check would do now |
| `POST /drill` | the positive control, at most one an hour: ONE page through the same `evaluate()` and `send()` as the cron, with the clock moved past the threshold, titled `TEST (on purpose)`. Stores only the drill time |

## Deploy, check, undo

From a fresh `origin/main` worktree on main, with the Workers deploy token:

```bash
cd workers/outside-watch
CLOUDFLARE_API_TOKEN=$(cat /root/.cf-web-origin-token) CLOUDFLARE_ACCOUNT_ID=<account> npx --yes wrangler@4.169.1 deploy  # the version web-origin-raise.mjs pins
# secrets once: npx wrangler secret put BEAT_TOKEN | NTFY_URL | NTFY_TOKEN
```

Check: `curl -H "Authorization: Bearer $OUTSIDE_WATCH_TOKEN" $OUTSIDE_WATCH_URL/status` shows `last_check_at`
moving every 5 min and a fresh `beats.main`. After any change, run `POST /drill` and confirm the page arrives on
the phone. An alarm is untested until a page arrives.

Undo, in this order: `npx wrangler delete --name sourcelibrary-outside-watch`, then remove
`/root/.outside-watch.env` on main. The other order pages for real: with the file gone and the Worker still up,
"NO BOX has reported" goes out 30 minutes later.

**Not covered:** nothing watches this Worker. If Cloudflare's cron stops, the silence is not seen. `/status`
shows `last_check_at`, so a check on main can be added later.
