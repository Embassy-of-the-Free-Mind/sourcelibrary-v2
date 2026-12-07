#!/usr/bin/env python3
"""Print a Postgres SCRAM-SHA-256 verifier for the password read on stdin (v3 #978).

PRIOR ART: none in this repo; ../install.sh and front/install.sh sent the plain password through `psql -v pw=…`
(visible in the process list; the ALTER ROLE text reachable by the server log). This computes what Postgres
itself stores in pg_authid.rolpassword (RFC 5802/7677, 4096 iterations, 16-byte salt, as libpq's
PQencryptPasswordConn does), so `ALTER ROLE … PASSWORD '<verifier>'` sets the password without sending it.

  python3 -I conf/scram-verifier.py < /etc/sl-postgres/sl_pipeline.pw

Reads one line (trailing newline stripped). The password must be ASCII (ours are hex from openssl rand), so no
SASLprep is needed. Prints only the verifier.
"""
import base64, hashlib, hmac, os, sys

pw = sys.stdin.readline().rstrip('\r\n')
if not pw or not pw.isascii() or not pw.isprintable():
    sys.exit('scram-verifier.py: password missing or not printable ASCII')
salt = os.urandom(16)
it = 4096
salted = hashlib.pbkdf2_hmac('sha256', pw.encode(), salt, it)
client_key = hmac.new(salted, b'Client Key', hashlib.sha256).digest()
stored_key = hashlib.sha256(client_key).digest()
server_key = hmac.new(salted, b'Server Key', hashlib.sha256).digest()
b = lambda x: base64.b64encode(x).decode()
print(f'SCRAM-SHA-256${it}:{b(salt)}${b(stored_key)}:{b(server_key)}')
