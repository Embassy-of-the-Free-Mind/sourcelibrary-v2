#!/usr/bin/env python3
"""Keys for the front of our PostgREST (v3 #967). Run on the primary Postgres box, as root.

PRIOR ART: bench/postgrest-parity.mjs mints a throwaway JWT the same way (HS256 over the box's jwt.secret) for a
test; nothing mints keys for callers. Python, not node: the Postgres boxes have python3 and no node.

  keys.py mint  --url https://<name> --out DIR [--callers web-prod,web-preview,web-box,laptop,pipeline] [--days 365]
                [--db-url-file /etc/sl-postgres/pipeline-db.url]
      For each caller its keys: a read key (role anon) and, except for web-box, a write key (role service_role), each a JWT with claims
      caller, role, gen, iat, exp, signed with /etc/sl-postgres/jwt.secret. Records (caller, role, gen, exp)
      in private.api_callers, enabled, with gen one higher than before, so any older key for that caller stops
      at its next request. Writes DIR/<caller>.env, mode 600:
          SUPABASE_URL=<url>
          SUPABASE_ANON_KEY=<read key>
          SUPABASE_SERVICE_ROLE_KEY=<write key>    (not for web-box)
          SUPABASE_DB_URL=<the box login URL>     (pipeline only, when --db-url-file is given)
      Refuses, minting nothing, while a key role may execute a SECURITY DEFINER function owned by a superuser
      (#983 item 3; apply sql/owner-role.sql first). Prints nothing. A file that already exists is replaced only with --force.
  keys.py list                       caller, role, gen, enabled, expires_at, changed_at. No key is printed.
  keys.py disable <caller> [--role anon|service_role|sl_app_box]    cut off at its next request
  keys.py enable  <caller> [--role …]
  keys.py rotate  <caller> --url … --out DIR             = mint for that one caller (new gen, new file)

Settings: JWT_SECRET_FILE (default /etc/sl-postgres/jwt.secret), PSQL (default `sudo -u postgres psql`, as a
shell-split list), PGDATABASE (default postgres).

Expiry: 365 days by default. The caller table, not the expiry, is the off switch (one update, effective at the
next request). The expiry bounds the one case the table cannot see: a key copied somewhere and forgotten while
its caller stays enabled. A year is one rotation per caller per year, done at a planned hour (a Vercel key change
needs a rebuild); `keys.py list` shows what is due. ACCESS.md, "Keys".
"""
import argparse, base64, hashlib, hmac, json, os, re, shlex, subprocess, sys, time

CALLERS = ['web-prod', 'web-preview', 'web-box', 'laptop', 'pipeline']
ROLES = {'anon': 'SUPABASE_ANON_KEY', 'service_role': 'SUPABASE_SERVICE_ROLE_KEY', 'sl_app_box': 'SUPABASE_SERVICE_ROLE_KEY'}
DEFAULT_ROLES = ['anon', 'service_role']
# The web boxes (sl-web-2, sl-web-3) run the site's server code with only SUPABASE_URL and SUPABASE_ANON_KEY
# (infrastructure/web-box/make-env.mjs), so web-box gets a read key and no write key at all.
# The app box (infrastructure/app-box, #1987) gets a write key whose role is sl_app_box (infrastructure/app-box/
# pg-grants.sql: writes on the ten tables the app writes), not service_role. It is not in CALLERS: it is minted only
# by name (--callers app-box), after pg-grants.sql is applied; before that the caller table refuses the role.
CALLER_ROLES = {'web-box': ['anon'], 'app-box': ['anon', 'sl_app_box']}
CALLER_RE = re.compile(r'^[a-z][a-z0-9-]{1,40}$')


def b64(b):
    return base64.urlsafe_b64encode(b).rstrip(b'=').decode()


def jwt(claims, secret):
    head = b64(json.dumps({'alg': 'HS256', 'typ': 'JWT'}, separators=(',', ':')).encode())
    body = b64(json.dumps(claims, separators=(',', ':')).encode())
    sig = hmac.new(secret, f'{head}.{body}'.encode(), hashlib.sha256).digest()
    return f'{head}.{body}.{b64(sig)}'


def psql(sql, **vars_):
    """Run SQL from stdin with psql variables. Only names, roles and times go through -v (visible in ps); a key
    or a secret never reaches psql."""
    cmd = shlex.split(os.environ.get('PSQL', 'sudo -u postgres psql')) + ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1',
                                                                          '-d', os.environ.get('PGDATABASE', 'postgres')]
    for k, v in vars_.items():
        cmd += ['-v', f'{k}={v}']
    r = subprocess.run(cmd, input=sql, capture_output=True, text=True)
    if r.returncode != 0:
        sys.exit(f'psql failed: {r.stderr.strip()[:400]}')
    return r.stdout


def read_secret():
    path = os.environ.get('JWT_SECRET_FILE', '/etc/sl-postgres/jwt.secret')
    with open(path, 'rb') as f:
        s = f.read().strip()
    if len(s) < 32:
        sys.exit(f'{path}: shorter than 32 bytes; PostgREST would refuse it')
    return s


# #983 item 3: a key that calls a SECURITY DEFINER function runs it with its owner's rights, and on our box `postgres`
# is a superuser. So no key is minted while a key role may execute such a function owned by a superuser, in any
# schema but the catalog's. The one exception is the caller check itself (private.check_caller: search_path
# pinned, reads only the caller table; sql/callers.sql). The fix is sql/owner-role.sql (ACCESS.md, "Keys").
SUPERUSER_DEFINER_SQL = """
select p.oid::regprocedure::text || ' (owner ' || pg_get_userbyid(p.proowner) || ')'
  from pg_proc p join pg_roles o on o.oid = p.proowner join pg_namespace n on n.oid = p.pronamespace
 where p.prosecdef and o.rolsuper
   and n.nspname not in ('pg_catalog', 'information_schema')
   and p.oid is distinct from to_regprocedure('private.check_caller()')
   and exists (select 1 from pg_roles k where k.rolname in ('anon', 'authenticated', 'service_role')
                and has_function_privilege(k.oid, p.oid, 'EXECUTE'))
 order by 1"""


def refuse_superuser_definers():
    found = [l for l in psql(SUPERUSER_DEFINER_SQL).splitlines() if l.strip()]
    if found:
        sys.exit('refusing to mint: a key could run %d SECURITY DEFINER function(s) owned by a superuser, with superuser '
                 'rights: %s%s. Apply sql/owner-role.sql first (ACCESS.md, "Keys"); no key was minted.'
                 % (len(found), ', '.join(found[:5]), ' …' if len(found) > 5 else ''))


def mint(callers, url, out, days, db_url_file, force):
    if not re.match(r'^https?://[^/\s]+$', url or ''):
        sys.exit('--url must be scheme://host with no path (supabase-js appends /rest/v1)')
    secret = read_secret()
    refuse_superuser_definers()
    db_url = None
    if db_url_file:
        with open(db_url_file) as f:
            db_url = f.read().strip()
    os.makedirs(out, mode=0o700, exist_ok=True)
    now = int(time.time())
    exp = now + days * 86400
    for caller in callers:
        if not CALLER_RE.match(caller):
            sys.exit(f'bad caller name: {caller}')
        path = os.path.join(out, f'{caller}.env')
        if os.path.exists(path) and not force:
            sys.exit(f'{path} exists; pass --force to replace it (the old keys stop working either way once minted)')
        lines = [f'SUPABASE_URL={url}']
        for role in CALLER_ROLES.get(caller, DEFAULT_ROLES):
            var = ROLES[role]
            gen = psql("""insert into private.api_callers (caller, role, gen, enabled, expires_at, note)
                          values (:'caller', :'role', 1, true, to_timestamp(:'exp'::bigint), 'keys.py mint')
                          on conflict (caller, role) do update
                             set gen = private.api_callers.gen + 1, enabled = true,
                                 expires_at = excluded.expires_at, changed_at = now(), note = 'keys.py mint'
                          returning gen""", caller=caller, role=role, exp=exp).strip()
            token = jwt({'role': role, 'caller': caller, 'gen': int(gen), 'iat': now, 'exp': exp}, secret)
            lines.append(f'{var}={token}')
        if caller == 'pipeline' and db_url:
            lines.append(f'SUPABASE_DB_URL={db_url}')
        tmp = path + '.tmp'
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'w') as f:
            f.write('\n'.join(lines) + '\n')
        os.chmod(tmp, 0o600)
        os.replace(tmp, path)


def set_enabled(caller, role, enabled):
    n = psql("""update private.api_callers set enabled = :'en'::boolean, changed_at = now()
                 where caller = :'caller' and (:'role' = '' or role = :'role') returning 1""",
             caller=caller, role=role or '', en='true' if enabled else 'false')
    if not n.strip():
        sys.exit(f'no such caller/role: {caller} {role or ""}')


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest='cmd', required=True)
    m = sub.add_parser('mint')
    m.add_argument('--url', required=True)
    m.add_argument('--out', required=True)
    m.add_argument('--callers', default=','.join(CALLERS))
    m.add_argument('--days', type=int, default=365)
    m.add_argument('--db-url-file')
    m.add_argument('--force', action='store_true')
    r = sub.add_parser('rotate')
    r.add_argument('caller')
    r.add_argument('--url', required=True)
    r.add_argument('--out', required=True)
    r.add_argument('--days', type=int, default=365)
    r.add_argument('--db-url-file')
    sub.add_parser('list')
    for name in ('disable', 'enable'):
        p = sub.add_parser(name)
        p.add_argument('caller')
        p.add_argument('--role', choices=list(ROLES))
    a = ap.parse_args()
    os.umask(0o077)
    if a.cmd == 'mint':
        if not 1 <= a.days <= 730:
            sys.exit('--days must be 1..730')
        mint([c for c in a.callers.split(',') if c], a.url, a.out, a.days, a.db_url_file, a.force)
    elif a.cmd == 'rotate':
        mint([a.caller], a.url, a.out, a.days, a.db_url_file, True)
    elif a.cmd == 'list':
        sys.stdout.write(psql("""select caller, role, gen, enabled, to_char(expires_at, 'YYYY-MM-DD') as expires,
                                        date_part('day', expires_at - now())::int as days_left, to_char(changed_at, 'YYYY-MM-DD HH24:MI') as changed
                                   from private.api_callers order by caller, role""").replace('|', '\t'))
    else:
        set_enabled(a.caller, a.role, a.cmd == 'enable')


if __name__ == '__main__':
    main()
