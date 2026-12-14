#!/usr/bin/env bash
# Copy one schema of the fundraising tables from Supabase into our database, and prove the copy (v3 #2227). Run on main.
#   SRC_URL_FILE=<600 file with the Supabase URL> load.sh <primary ssh target> <public|blacksea>
#   … load.sh <primary ssh target> <schema> live     mark it as the one in use, BEFORE its app is switched over
# Replaces the schema each time, so it refuses once that schema is marked live. Run `setup.sh grants` after every load.
# Rows travel by pipe, never to a file, and none is printed: the report is counts and hashes.
set -euo pipefail
box=${1:?ssh target}; s=${2:?public or blacksea}; case "$s" in public|blacksea) ;; *) echo "public or blacksea"; exit 2 ;; esac
dst() { ssh -o BatchMode=yes "$box" "sudo -u postgres psql -X -q -At -v ON_ERROR_STOP=1 -d fundraising"; }
if [ "${3:-}" = live ]; then echo "insert into private.live (schema_name) values ('$s') on conflict do nothing" | dst; echo "$s is live here"; exit 0; fi
export PGURL; PGURL=$(cat "${SRC_URL_FILE:?}"); IMG=${IMG:-supabase/postgres:17.6.1.178}
[ "$(echo "select count(*) from private.live where schema_name = '$s'" | dst)" = 0 ] || { echo "$s is live here: refusing to replace it"; exit 1; }
{ echo "SET client_min_messages = warning; BEGIN; DROP SCHEMA IF EXISTS $s CASCADE;"
  echo 'GRANT CREATE ON DATABASE fundraising TO fundraising_owner; GRANT USAGE ON SCHEMA auth TO fundraising_owner; SET ROLE fundraising_owner;'
  docker run --rm -e PGURL -e S="$s" --network host --entrypoint sh "$IMG" -c 'exec pg_dump "$PGURL" -n "$S" --no-owner --no-privileges' \
    | sed -E "/^CREATE POLICY/{s/ TO authenticated( |;)/ TO fundraising_user\1/;s/'authenticated'::text/'fundraising_user'::text/g}" \
    | grep -vE '^\\(un)?restrict '
  echo 'RESET ROLE; REVOKE CREATE ON DATABASE fundraising FROM fundraising_owner; COMMIT;'; } | dst >/dev/null
sums="set timezone='UTC'; select format('select %L, count(*), md5(coalesce(string_agg(t::text, chr(10) order by t::text collate \"C\"), '''')) from %I.%I t;', schemaname||'.'||tablename, schemaname, tablename)
  from pg_tables where schemaname = '$s' and tablename <> 'sl_login_tokens' order by 1 \gexec"
a=$(echo "$sums" | psql "$PGURL" -X -q -At); b=$(echo "$sums" | dst)
echo "$b" | awk -F'|' '{print $1, $2; s+=$2} END {print "total", s, "tables", NR}'
[ -n "$a" ] && [ "$a" = "$b" ] && echo "PASS: every table has the same rows on both sides" || { echo "FAILED: the copies differ"; exit 1; }
