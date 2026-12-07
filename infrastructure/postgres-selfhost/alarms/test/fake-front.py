#!/usr/bin/env python3
"""A stand-in for PostgREST or Caddy on 127.0.0.1, for alarms/test/run.sh (v3 #1179).

PRIOR ART: alarms/test/fake-ntfy.py (the same stand-in shape, for ntfy); front/test/run.sh runs the real PostgREST
and Caddy, which this test does not need: check.sh only asks each one for a status code.

Every GET answers what the mode file says, read at each request:
    401, 200, 502, ...   that status, empty JSON body
    drop                 the connection is closed with no answer (curl reports 000)
    flap                 the first request is dropped and the file becomes 401: one bad probe, then it answers

    python3 -I fake-front.py <port> <mode file>
"""
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT, MODE = int(sys.argv[1]), sys.argv[2]


def mode():
    try:
        with open(MODE) as f:
            return f.read().strip()
    except OSError:
        return "drop"


class H(BaseHTTPRequestHandler):
    def do_GET(self):
        m = mode()
        if m == "flap":
            with open(MODE, "w") as f:
                f.write("401\n")
            m = "drop"
        if m == "drop":
            self.close_connection = True
            self.connection.close()
            return
        self.send_response(int(m))
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(b"{}")

    def log_message(self, *a):
        pass


ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
