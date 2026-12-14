#!/usr/bin/env python3
"""Mint one long-lived key for the fundraising PostgREST (v3 #2227). Run on the primary, as root.
PRIOR ART: ../front/keys.py mints the library's keys, against another secret, other roles and another caller table.
  mint.py <caller> <role> [days]     prints the key (pipe it into a 600 file); the pair must be in private.api_callers
APP_DB=codevibing or APP_DB=slapps mints for that database instead (../codevibing, ../slapps).
"""
import base64, hashlib, hmac, json, os, sys, time
b = lambda x: base64.urlsafe_b64encode(x).rstrip(b'=').decode()
caller, role, days = sys.argv[1], sys.argv[2], int((sys.argv[3:] or ['365'])[0])
now = int(time.time())
body = '.'.join(b(json.dumps(x, separators=(',', ':')).encode()) for x in (
    {'alg': 'HS256', 'typ': 'JWT'}, {'caller': caller, 'role': role, 'iat': now, 'exp': now + days * 86400}))
secret = open(f"/etc/sl-postgres/{os.environ.get('APP_DB', 'fundraising')}/jwt.secret").read().strip().encode()
print(body + '.' + b(hmac.new(secret, body.encode(), hashlib.sha256).digest()))
