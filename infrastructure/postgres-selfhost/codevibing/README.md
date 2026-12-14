# The codevibing database (v3 #2227)

codevibing.com's tables, moved from the Supabase project `codevibing-db`, with three small sites that kept theirs in
it. It shares `sl-pg-1`'s Postgres, Caddy and tunnel with the library and nothing else, exactly as
[`../fundraising`](../fundraising/README.md) does: read that file for how to build it, failover and the traps. This one
lists only what differs.

| | |
|---|---|
| Database | `codevibing`, 33 tables. `public` is served; the old `codevibing` schema (3 rows) is kept, not served |
| Address | `https://pg-api.sourcelibrary.org/codevibing` as the Supabase URL in each app → Caddy → `127.0.0.1:3012` |
| Secrets | `/etc/sl-postgres/codevibing/` on both boxes |
| Unit | `postgrest-codevibing`, made by `setup.sh service` from the fundraising unit |
| Files | the 233 replay pictures are in the codevibing repo, `public/session-images/` |
| Keys | `APP_DB=codevibing ../fundraising/mint.py <caller> <role> 3650`; in the Vercel settings of each project |

| Vercel project | caller and role | may |
|---|---|---|
| `codevibing` | `codevibing` / `codevibing_anon`, `codevibing_service` | read every `cv_` table but `cv_users`; write them all from the server |
| `learnvibecoding` | `learnvibecoding` / `codevibing_learn` | physics sessions and teams |
| `ai-growth` | `ai-growth` / `codevibing_growth` | submitted stories, projects, quiz items |
| `face-jury` | `face-jury` / `codevibing_face` | its one table, no delete |

**Order:** `setup.sh base`, `load.sh <primary> load`, `setup.sh grants`, `load.sh <primary> images`, `setup.sh service`,
the Caddyfile, `load.sh <primary> live`, then the settings and a redeploy of all four (they read the settings when they
are built). Afterwards `load.sh <primary> sums` shows whether Supabase was still written to.

- There is no auth, storage or realtime here. Sign-in on codevibing.com is its own API keys and e-mail links; the link is
  signed with `SUPABASE_SERVICE_ROLE_KEY`, so changing that key ends links already sent.
- `auth.users` is an empty stand-in: two unused tables refer to it.
