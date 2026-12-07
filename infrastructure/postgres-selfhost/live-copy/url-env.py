#!/usr/bin/env python3
"""Turn one postgres URL on stdin into libpq settings (v3 #969).

PRIOR ART: scripts/workers/lib/pg-env-from-url.mjs does this on the job boxes, but needs node and the repo;
sl-pg-1 has neither. Same rule: the password goes only into the environment or a conninfo string handed to
psql on stdin, never onto a command line, into a file, or onto the screen.

  ... | python3 -I url-env.py env        prints `export PGHOST=... PGPASSWORD=...` for eval (port forced 5432)
  ... | python3 -I url-env.py conninfo   prints a libpq conninfo string for CREATE SUBSCRIPTION
The port is always 5432: the boxes' SUPABASE_DB_URL names the 6543 transaction pooler, which cannot carry
replication (CUTOVER.md, Staying current). statement_timeout = 0 for the session: Supabase's server default is
120 s (configuration file, read 2026-11-25) and a table copy longer than that would be cancelled and restarted.
"""
import shlex, sys, urllib.parse

line = sys.stdin.readline().strip().strip('"').strip("'")
u = urllib.parse.urlparse(line)
if u.scheme not in ("postgres", "postgresql") or not u.hostname or not u.password:
    sys.stderr.write("url-env: stdin is not a postgres URL with a password\n")
    sys.exit(2)
vals = {"host": u.hostname, "port": "5432", "user": urllib.parse.unquote(u.username or "postgres"),
        "password": urllib.parse.unquote(u.password), "dbname": (u.path.lstrip("/") or "postgres"),
        "sslmode": "require", "options": "-c statement_timeout=0", "connect_timeout": "20",
        "keepalives_idle": "30"}
mode = sys.argv[1] if len(sys.argv) > 1 else "env"
if mode == "env":
    m = {"host": "PGHOST", "port": "PGPORT", "user": "PGUSER", "password": "PGPASSWORD", "dbname": "PGDATABASE",
         "sslmode": "PGSSLMODE", "options": "PGOPTIONS", "connect_timeout": "PGCONNECT_TIMEOUT"}
    print(" ".join("export %s=%s;" % (m[k], shlex.quote(v)) for k, v in vals.items() if k in m))
elif mode == "conninfo":
    q = lambda v: "'" + v.replace("\\", "\\\\").replace("'", "\\'") + "'"
    print(" ".join("%s=%s" % (k, q(v)) for k, v in vals.items()))
else:
    sys.exit(2)
