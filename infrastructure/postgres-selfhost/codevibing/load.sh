#!/usr/bin/env bash
# Copy the codevibing tables from Supabase into our database, and prove the copy (v3 #2227). Run on main.
# PRIOR ART: ../fundraising/load.sh — loads one schema and rewrites its policies; this one takes both schemas unchanged
# and can compare again after the switch.
#   SRC_URL_FILE=<600 file with the Supabase URL> load.sh <primary ssh target> load|sums|images|live
#     load    replace the tables, compare counts and hashes       (refuses once live)
#     sums    counts and hashes at Supabase now: run after the switch, to see whether it was still written to
#     images  point the replay pictures at codevibing.com, where they now live    (after `load`, before `live`)
#     live    from now on the apps write here
# Rows travel by pipe, never to a file, and none is printed. Run `setup.sh grants` after every load.
set -euo pipefail
box=${1:?ssh target}; IMG=${IMG:-supabase/postgres:17.6.1.178}
dst() { ssh -o BatchMode=yes "$box" "sudo -u postgres psql -X -q -At -v ON_ERROR_STOP=1 -d codevibing"; }
isnew() { [ "$(echo 'select count(*) from private.live' | dst)" = 0 ] || { echo "live here: refusing"; exit 1; }; }
sums="set timezone='UTC'; select format('select %L, count(*), md5(coalesce(string_agg(t::text, chr(10) order by t::text collate \"C\"), '''')) from %I.%I t;', schemaname||'.'||tablename, schemaname, tablename)
  from pg_tables where schemaname in ('public','codevibing') order by 1 \gexec"
src() { PGURL=$(cat "${SRC_URL_FILE:?}"); export PGURL; }
case "${2:-}" in
  load)
    src; isnew; before=$(echo "$sums" | psql "$PGURL" -X -q -At)
    { echo "SET client_min_messages = warning; BEGIN; DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS codevibing CASCADE;"
      echo 'GRANT CREATE ON DATABASE codevibing TO codevibing_owner; SET ROLE codevibing_owner;'
      docker run --rm -e PGURL --network host --entrypoint sh "$IMG" -c 'exec pg_dump "$PGURL" -n public -n codevibing --no-owner --no-privileges' \
        | grep -vE '^\\(un)?restrict '
      echo 'RESET ROLE; REVOKE CREATE ON DATABASE codevibing FROM codevibing_owner; COMMIT;'; } | dst >/dev/null
    here=$(echo "$sums" | dst); echo "$here" | awk -F'|' '{print $1, $2; s+=$2} END {print "total", s, "tables", NR}'
    [ -n "$before" ] && [ "$before" = "$here" ] && echo "PASS: every table has the same rows on both sides" || { echo "FAILED: the copies differ"; exit 1; } ;;
  sums) src; echo "$sums" | psql "$PGURL" -X -q -At ;;
  images)
    isnew; dst <<'S'
begin;
create function pg_temp.mv(x text) returns text language sql immutable as $$ select replace(x,
  'https://vexesfijormuasquctiz.supabase.co/storage/v1/object/public/session-images/', 'https://codevibing.com/session-images/') $$;
update public.cv_sessions set thumbnail = pg_temp.mv(thumbnail), html_url = pg_temp.mv(html_url),
  image_urls = pg_temp.mv(image_urls::text)::jsonb, events = pg_temp.mv(events::text)::jsonb where cv_sessions::text like '%supabase.co%';
update public.cv_projects set preview = pg_temp.mv(preview) where preview like '%supabase.co%';
commit;
select 'still naming supabase.co: ' || (select count(*) from public.cv_sessions s where s::text like '%supabase.co%') + (select count(*) from public.cv_projects p where p::text like '%supabase.co%');
S
    ;;
  live) echo "insert into private.live default values on conflict do nothing" | dst; echo "live here" ;;
  *) sed -n '2,12p' "$0"; exit 2 ;;
esac
