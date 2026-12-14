# The slapps database (v3 #2227)

Five small sites that kept their tables in the Supabase project `source-library`, moved off it before that project is
deleted. It shares `sl-pg-1`'s Postgres, Caddy and tunnel with the library and nothing else, exactly as
[`../codevibing`](../codevibing/README.md) and [`../fundraising`](../fundraising/README.md) do: read the fundraising
file for how to build it, failover and the traps. This one lists only what differs.

| | |
|---|---|
| Database | `slapps`: each site's tables (list in `tables.sh`), copied with the functions and types they need |
| Address | `https://pg-api.sourcelibrary.org/apps` as the Supabase URL in each app → Caddy → `127.0.0.1:3013` |
| Secrets | `/etc/sl-postgres/slapps/` on both boxes |
| Unit | `postgrest-slapps`, made by `setup.sh service` from the fundraising unit |
| Keys | `APP_DB=slapps ../fundraising/mint.py <caller> <role> 3650`; in the Vercel settings of each project |

| site (`load.sh` name) | Vercel project | caller / role | may |
|---|---|---|---|
| `secondrenaissance` | `secondrenaissance` (secondrenaissance.ai) | `secondrenaissance` / `slapps_sr_anon` (public key), `slapps_sr_service` (server key) | its nine tables; the public key what the copied policies allowed it on Supabase, but only read `latin_translations` |
| `albert` | `albert` | `albert` / `slapps_albert` (server key; was the Supabase role `albert_app`), `slapps_albert_anon` (public key: nothing) | the `albert_` tables |
| `quiz` | `quiz-chatbot` | `quiz-chatbot` / `slapps_quiz` (was `anon`) | insert answers and generated questions |
| `smartpaper` | `smartpaper` (smartpaper.pro) | `smartpaper` / `slapps_sp` | the `sp_` tables |
| `yam` | `yam-packet` | `yam-packet` / `slapps_yam` (was the Supabase role `yam_marks`) | sightings and flags |

**Order:** `setup.sh base`; per site `load.sh <primary> <site> load`, then `setup.sh grants`; `setup.sh service` on both
boxes (secrets copied to the standby first); the Caddyfile; per site the settings, a redeploy, a check, then
`load.sh <primary> <site> live`. Afterwards `load.sh <primary> <site> sums` shows whether Supabase was still written to.

- There is no auth, storage or realtime here. What each site lost by that, and what replaced it, is on #2227:
  secondrenaissance.ai's translation sign-in (one account, last used Sep 2026; the site now says it is closed), Albert's "who else is here" presence dots,
  SmartPaper's sign-in and scan storage (replaced in its own repo).
- `auth.users` is a stand-in holding only the ids `translation_jobs` refers to.
- Supabase prints floats rounded (`extra_float_digits` 0); `load.sh` compares with exact floats on both sides.
