#!/usr/bin/env bash
# Archive one Supabase project and prove the archive restores (v3 #2227). Read-only on Supabase.
#   PGURL=<session-port URL> SB_URL=<https://ref.supabase.co> SB_KEY=<service key> \
#     archive-project.sh <name> <work-dir> <age-recipient-file> <out-dir>
# Writes <out-dir>/<name>-<date>.tar.age and its .sha256; plaintext stays in <work-dir> and is removed at exit.
# Optional: PRE_SQL=<file> is run in the scratch database before the restore; AGE=<path to age>.
# Exit 0 only when every file was checked, the restore had no unexpected error and all row counts match.
set -euo pipefail
umask 077
name=${1:?name}; work=${2:?work dir}; rcpt=$(readlink -f "${3:?age recipient file}"); out=$(readlink -f "${4:?out dir}")
[[ $name =~ ^[a-z0-9-]+$ ]] || { echo "bad name"; exit 2; }
here=$(dirname "$(readlink -f "$0")"); AGE=${AGE:-age}; IMG=${IMG:-supabase/postgres:17.6.1.178}
stamp=$name-$(date -u +%F); C=sbx-archive-$name; db=r_${name//-/_}
mkdir -p "$work"; work=$(readlink -f "$work"); d=$work/$stamp; mkdir "$d"
trap 'docker rm -fv "$C" >/dev/null 2>&1 || true; rm -rf "$d" "$d.tar"' EXIT
export PGURL

echo "== $stamp: counts and dump"
psql "$PGURL" -At -F $'\t' -f "$here/counts.sql" 2>/dev/null > "$d/rows-live.tsv"
docker run --rm -e PGURL --network host --entrypoint sh "$IMG" -c 'exec pg_dump "$PGURL" -Fc' > "$d/full.dump" 2>/dev/null
docker run --rm -i --entrypoint pg_restore "$IMG" -f - < "$d/full.dump" | gzip > "$d/full.sql.gz"
mkdir "$d/storage"; node "$here/storage-pull.mjs" "$d/storage"

echo "== restore into a scratch server with no network"
docker run -d --name "$C" --network none -e POSTGRES_PASSWORD="$(openssl rand -hex 16)" "$IMG" >/dev/null
q() { docker exec -i "$C" psql -U supabase_admin -At "$@"; }
up() { for _ in $(seq 90); do q -d postgres -c 'select 1' </dev/null >/dev/null 2>&1 && return; sleep 2; done; echo "scratch server did not start"; exit 1; }
up; sleep 8; up   # the image restarts Postgres once while it initialises
for r in $(zcat "$d/full.sql.gz" | grep -E '^(GRANT|ALTER|CREATE POLICY)' | grep -oE '(OWNER TO|FOR ROLE| TO) "?[a-z_][a-z0-9_]*"?( WITH GRANT OPTION)?;?' \
    | sed -E 's/ WITH GRANT OPTION//; s/.* //; s/[";]//g' | sort -u | grep -vxiE 'public|role|to'); do
  q -d postgres -c "do \$\$ begin if not exists (select 1 from pg_roles where rolname='$r') then create role \"$r\" nologin; end if; end \$\$" </dev/null >/dev/null
done
q -d postgres -c "create database $db template template0" -c "alter system set cron.database_name='$db'" </dev/null >/dev/null
docker restart "$C" >/dev/null; up; sleep 2
[ -z "${PRE_SQL:-}" ] || { cp "$PRE_SQL" "$d/pre.sql"; q -d "$db" < "$d/pre.sql" >/dev/null 2>&1; }
zcat "$d/full.sql.gz" | python3 -I "$here/strip_attver.py" | docker exec -i "$C" psql -U supabase_admin -d "$db" > /dev/null 2> "$d/restore.err" || true
unexpected=$(grep 'ERROR:' "$d/restore.err" | grep -vcE 'already exists|function graphql_public.graphql\(text, text, jsonb, jsonb\) does not exist' || true)
grep 'ERROR:' "$d/restore.err" | sed 's/.*ERROR:/ERROR:/' | cut -c1-200 | sort | uniq -c || true
q -F $'\t' -d "$db" -f - < "$here/counts.sql" > "$d/rows-restored.tsv" 2>/dev/null
echo "tables $(wc -l < "$d/rows-live.tsv"), rows live $(awk -F'\t' '{s+=$2}END{print s+0}' "$d/rows-live.tsv"), restored $(awk -F'\t' '{s+=$2}END{print s+0}' "$d/rows-restored.tsv"), unexpected errors $unexpected"
[ -s "$d/rows-live.tsv" ] && [ "$unexpected" = 0 ] || { echo "FAILED: restore"; exit 1; }
diff <(sort "$d/rows-live.tsv") <(sort "$d/rows-restored.tsv") || { echo "FAILED: row counts differ (a live project was written to during the dump, or the dump is short)"; exit 1; }

echo "== encrypt"
(cd "$d" && find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > "$work/$stamp.sums" && mv "$work/$stamp.sums" SHA256SUMS)
tar -C "$work" -cf "$d.tar" "$stamp"
"$AGE" -R "$rcpt" -o "$out/$stamp.tar.age" "$d.tar" 2>/dev/null
{ (cd "$out" && sha256sum "$stamp.tar.age"); echo "# after decryption: $(sha256sum "$d.tar" | cut -d' ' -f1)"; } > "$out/$stamp.sha256"
echo "PASS $(cat "$out/$stamp.sha256")"
