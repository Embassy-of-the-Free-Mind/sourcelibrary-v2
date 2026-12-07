#!/usr/bin/env python3
"""Run psql against the PUBLISHER (Supabase) with the connection the subscription itself uses (v3 #969).

PRIOR ART: scripts/workers/lib/pg-env-from-url.mjs turns SUPABASE_DB_URL into libpq variables on the job boxes;
sl-pg-1 has no SUPABASE_DB_URL and must not get one (#969: the password lives only in the subscription). This
reads pg_subscription.subconninfo (superuser only) and hands each part to psql as a PG* environment variable, so
the password is never on a command line, in a file, or on screen.

  python3 -I pub-psql.py [psql args...]        e.g. -XAt -c "select 1"
Runs as root on sl-pg-1. Exits 3 when the subscription does not exist.
"""
import os, re, subprocess, sys

SUB = os.environ.get("SUB_NAME", "sl_from_supabase")
q = subprocess.run(["sudo", "-u", "postgres", "psql", "-XAtq", "-d", "postgres", "-c",
                    "select subconninfo from pg_subscription where subname = '%s'" % SUB.replace("'", "''")],
                   capture_output=True, text=True)
ci = q.stdout.strip()
if not ci:
    sys.stderr.write("no subscription %s\n" % SUB)
    sys.exit(3)

# libpq conninfo: key = value, value bare or single-quoted with \\ and \' escapes
pairs, i = {}, 0
tok = re.compile(r"\s*([A-Za-z_]+)\s*=\s*")
while i < len(ci):
    m = tok.match(ci, i)
    if not m:
        break
    k, i = m.group(1), m.end()
    if i < len(ci) and ci[i] == "'":
        i += 1; v = []
        while i < len(ci) and ci[i] != "'":
            if ci[i] == "\\" and i + 1 < len(ci):
                i += 1
            v.append(ci[i]); i += 1
        i += 1; v = "".join(v)
    else:
        j = i
        while j < len(ci) and not ci[j].isspace():
            j += 1
        v, i = ci[i:j], j
    pairs[k] = v

envmap = {"host": "PGHOST", "hostaddr": "PGHOSTADDR", "port": "PGPORT", "user": "PGUSER", "password": "PGPASSWORD",
          "dbname": "PGDATABASE", "sslmode": "PGSSLMODE", "options": "PGOPTIONS", "connect_timeout": "PGCONNECT_TIMEOUT"}
env = {k: v for k, v in os.environ.items() if not k.startswith("PG")}
for k, v in pairs.items():
    if k in envmap:
        env[envmap[k]] = v
env["PGAPPNAME"] = "sl-live-copy-check"
env.setdefault("PGCONNECT_TIMEOUT", "15")
os.execvpe("psql", ["psql"] + sys.argv[1:], env)
