#!/bin/bash
# On main (v3 #969): print Supabase's SUPABASE_DB_URL from main's settings file, for a pipe into ssh. Never run it
# to a terminal: it refuses when stdout is one.
# PRIOR ART: none: CUTOVER.md says the password goes "by pipe"; this is that pipe's one source.
set -euo pipefail
[ -t 1 ] && { echo "send-url.sh: stdout is a terminal; pipe it into ssh" >&2; exit 2; }
ENV_FILE=${ENV_FILE:-/root/sourcelibrary/.env.production.local}
grep -m1 '^SUPABASE_DB_URL=' "$ENV_FILE" | cut -d= -f2-
