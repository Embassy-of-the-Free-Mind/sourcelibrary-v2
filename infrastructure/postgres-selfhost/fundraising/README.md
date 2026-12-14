# The fundraising database (v3 #2227)

The donor CRM (campaign HQ, repo `sourcelibrary-fundraising`) and the Black Sea map's marks (repo `blacksea-packet`),
moved from Supabase. It shares `sl-pg-1`'s Postgres, Caddy and tunnel with the library, and nothing else: its own
database, roles, signing secret, caller table, PostgREST process and port. A library key does not work here, nor one of
these there.

| | |
|---|---|
| Database | `fundraising` on the primary; streams to `sl-pg-2` and is in pgBackRest with everything else in the cluster |
| Address | `https://pg-api.sourcelibrary.org/fundraising/rest/v1/<table>` → Caddy → `127.0.0.1:3011` |
| Secrets | `/etc/sl-postgres/fundraising/` on **both** boxes (`jwt.secret`, `authenticator.pw`, `postgrest.conf`), 600 |
| Who | `fundraising_user`: the signed-in person, row policies apply. `fundraising_service`: every row. `blacksea_marks`: one table, no delete |
| Keys | The app signs its own, good for a minute. Long-lived ones come from `mint.py`: `laptop` (365 days), `blacksea` (ten years). In `/root/.sl-pg/fundraising/` on main |

## Build it

On the primary, from this directory: `setup.sh base`; on main, `load.sh <primary> public` and
`load.sh <primary> blacksea`; then `setup.sh grants` and
`setup.sh service`. Copy `/etc/sl-postgres/fundraising/{jwt.secret,authenticator.pw}` to the standby by ssh pipe and run
`setup.sh service` there: it installs the unit and leaves it stopped. Put `../front/Caddyfile` on both boxes and
reload with `systemctl kill --kill-whom=main -s USR1 caddy` (Caddy 2.11 re-reads its file; in a test no request of 913
failed). `systemctl reload caddy` does not work here, because the admin endpoint is off. **`caddy validate` with the settings from
`front-caddy.env` first.**

## Do

- **Cut a key off:** in database `fundraising`, `update private.api_callers set enabled = false where caller = '…'`. It
  holds from the next request.
- **Sign everybody out:** change `SESSION_SECRET` on the Vercel project `sourcelibraryfundraising` and redeploy.
- **Failover:** after the steps in `../README.md`, run `setup.sh service` on the new primary. It starts the service there.
- **Switch an app over:** load its schema again, `setup.sh grants`, `load.sh <primary> <schema> live`, and only then deploy
  the app. `load.sh` refuses a schema marked live, because a reload would wipe what the app wrote here.

## Traps

- **Rolling an app back** to its old deployment puts it on the Supabase copy again: what it wrote here stays here.
- Donor addresses used as filters appear in the Caddy access log on the box, as query strings do for every table API.
- The service's session name must not begin with `PostgREST`: `../alarms/check.sh` counts sessions by that name to tell
  that the library's own is connected, and ours would hide its outage.
- **No alarm watches this service.** systemd restarts it; a failure beyond that shows in the app.
- PostgREST returns at most 1,000 rows a request, as the library's does. The largest table here has 318.
