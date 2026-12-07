#!/bin/bash
# Opens mongosh on the production database with a login that can only READ (v3 #833 item 8).
#
# Why: Atlas had a Data Explorer for looking at a document by hand. On our own replica set the way to look is
# mongosh, and the laptop's everyday login (`laptop`, in .env.production.local) can write. Looking around should
# not be able to change anything, so this uses the `probe` login (role: read on `bookstore`,
# infrastructure/mongo-selfhost/listener/users.js). A typo here cannot update or drop.
#
# Use, from the laptop (Touch ID asks once, because the login is read from secret-lover):
#   bash scripts/maintenance/db-shell.sh                                   an interactive shell; `db` is bookstore
#   bash scripts/maintenance/db-shell.sh --eval 'db.books.findOne({id: "..."}, {title: 1})'
#   bash scripts/maintenance/db-shell.sh --file some-query.js
#
# The connection string never appears in the process list: mongosh starts with no connection (--nodb) and
# connects from the environment variable secret-lover injects. It is stored as SL_DB_PROBE_URI in secret-lover's
# `sourcelibrary` project (set up 2026-11-24: the laptop's own string with the probe login swapped in).
# Not for scripts: a script reads .env.production.local like every other script here. Not for the boxes: they
# have no secret-lover; on a member use `sl-mongosh` (admin) as the runbook says.
#
# PRIOR ART: none — ls scripts/maintenance scripts/audit and git grep mongosh: every hit is a script that runs
# one fixed query or a box-side helper (sl-mongosh, admin). Nothing opens a read-only shell from the laptop.
set -uo pipefail
command -v mongosh >/dev/null || { echo "mongosh is not installed: brew install mongosh" >&2; exit 1; }
command -v secret-lover >/dev/null || { echo "secret-lover is not installed: this helper is for Derek's laptop" >&2; exit 1; }
CONNECT='db = connect(process.env.SL_DB_PROBE_URI).getSiblingDB("bookstore");
const who = db.runCommand({connectionStatus: 1}).authInfo.authenticatedUsers.map((u) => u.user).join(",");
if (who !== "probe") { print("refusing: signed in as " + who + ", not the read-only login"); quit(1); }
void 0;'
if [ $# -eq 0 ]; then
  exec secret-lover run --project sourcelibrary --secret SL_DB_PROBE_URI -- \
    mongosh --nodb --quiet --eval "$CONNECT" --eval 'print("read-only shell on " + db.getName() + " (login: probe). Try: db.books.findOne()")' --shell
fi
exec secret-lover run --project sourcelibrary --secret SL_DB_PROBE_URI -- mongosh --nodb --quiet --eval "$CONNECT" "$@"
