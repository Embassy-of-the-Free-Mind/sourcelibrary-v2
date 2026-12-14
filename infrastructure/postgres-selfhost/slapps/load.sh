#!/usr/bin/env bash
# Copy one site's tables from the Supabase project `source-library` into `slapps`, and prove the copy (v3 #2227).
# Run on main. PRIOR ART: ../codevibing/load.sh — that one takes whole schemas; this one takes the listed tables of
# one site (tables.sh), with the functions and types they need, and renames Supabase roles in their policies.
#   SRC_URL_FILE=<600 file with the Supabase URL> load.sh <primary ssh target> <site> load|sums|live
#     load    replace that site's tables, compare counts and hashes       (refuses once that site is live)
#     sums    counts and hashes at Supabase now: run after the switch, to see whether it was still written to
#     live    from now on the site writes here
# Sites: secondrenaissance albert quiz smartpaper yam. Rows travel by pipe, never to a file, and none is printed.
# Run `setup.sh grants` on the primary after every load.
set -euo pipefail
box=${1:?ssh target}; site=${2:?site}; IMG=${IMG:-supabase/postgres:17.6.1.178}
. "$(dirname "$(readlink -f "$0")")/tables.sh"
tabs=${SITE_TABLES[$site]:?unknown site}
dst() { ssh -o BatchMode=yes "$box" "sudo -u postgres psql -X -q -At -v ON_ERROR_STOP=1 -d slapps"; }
isnew() { [ "$(echo "select count(*) from private.live where site = '$site'" | dst)" = 0 ] || { echo "$site is live here: refusing"; exit 1; }; }
list=$(printf "'%s'," $tabs); list=${list%,}
sums="set timezone='UTC'; set extra_float_digits = 3;   -- Supabase prints floats rounded (its default is 0)
  select format('select %L, count(*), md5(coalesce(string_agg(t::text, chr(10) order by t::text collate \"C\"), '''')) from public.%I t;', tablename, tablename)
  from pg_tables where schemaname = 'public' and tablename in ($list) order by 1 \gexec"
src() { PGURL=$(cat "${SRC_URL_FILE:?}"); export PGURL; }
sp() { psql "$PGURL" -X -q -At -v ON_ERROR_STOP=1 "$@"; }
case "${3:-}" in
  load)
    src; isnew; before=$(echo "$sums" | sp)
    [ "$(echo "$before" | grep -c .)" = "$(echo $tabs | wc -w)" ] || { echo "not every table is at Supabase"; exit 1; }
    {
      echo "SET client_min_messages = warning; BEGIN;"
      for t in $tabs; do echo "DROP TABLE IF EXISTS public.$t CASCADE;"; done
      for y in ${SITE_TYPES[$site]:-}; do echo "DROP TYPE IF EXISTS public.$y CASCADE;"; done
      [ "$site" = secondrenaissance ] && sp -c "select 'INSERT INTO auth.users (id) VALUES ' || string_agg(format('(%L)', id), ',') || ' ON CONFLICT DO NOTHING;' from auth.users where id in (select user_id from public.translation_jobs)" | grep . || true
      echo 'GRANT CREATE ON SCHEMA public TO slapps_owner; SET ROLE slapps_owner;'
      for y in ${SITE_TYPES[$site]:-}; do
        sp -c "select format('CREATE TYPE public.%I AS ENUM (%s);', t.typname, string_agg(quote_literal(e.enumlabel), ',' order by e.enumsortorder)) from pg_type t join pg_enum e on e.enumtypid = t.oid where t.typnamespace = 'public'::regnamespace and t.typname = '$y' group by t.typname"
      done
      for f in ${SITE_FUNCS[$site]:-}; do sp -c "select pg_get_functiondef('public.$f'::regproc) || ';'"; done
      args=$(for t in $tabs; do printf -- "-t public.%s " "$t"; done)
      docker run --rm -e PGURL --network host --entrypoint sh "$IMG" -c "exec pg_dump \"\$PGURL\" $args --no-owner --no-privileges" \
        | grep -vE '^\\(un)?restrict ' | grep -vE '^ALTER PUBLICATION ' \
        | { s=cat; for m in ${SITE_ROLES[$site]:-}; do s="$s | sed -E 's/^(CREATE POLICY .* TO )${m%%:*}( |;)/\\1${m##*:}\\2/'"; done; eval "$s"; }
      echo 'RESET ROLE; REVOKE CREATE ON SCHEMA public FROM slapps_owner; COMMIT;'
    } | dst >/dev/null
    here=$(echo "$sums" | dst); echo "$here" | awk -F'|' '{print $1, $2; s+=$2} END {print "total", s, "tables", NR}'
    [ -n "$before" ] && [ "$before" = "$here" ] && echo "PASS: every table has the same rows on both sides" || { echo "FAILED: the copies differ"; exit 1; } ;;
  sums) src; echo "$sums" | sp ;;
  live) echo "insert into private.live (site) values ('$site') on conflict do nothing" | dst; echo "$site live here" ;;
  *) sed -n '2,10p' "$0"; exit 2 ;;
esac
