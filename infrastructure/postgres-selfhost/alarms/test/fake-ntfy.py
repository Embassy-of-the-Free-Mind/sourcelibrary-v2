#!/usr/bin/env python3
"""A stand-in for ntfy.sh on 127.0.0.1, for alarms/test/run.sh (v3 #1155).

PRIOR ART: none for ntfy in this repo (scripts/audit/ntfy-topic-locked.mjs talks to the real server).
Implements only what check.sh uses: POST /<topic> (Title, Priority, Tags/X-Tags, Actions headers; the body is
the message), and GET /<topic>/json?poll=1&since=<epoch|Nh|Nm|Ns|all>&tags=<t>. GET /_all returns every
message as one JSON list, for the test's assertions; while <clock file>.refuse exists every post gets 503. Message times come from the clock file (the test moves
it forward), so a 10-minute repeat is checked without waiting 10 minutes.

    python3 -I fake-ntfy.py <port> <clock file>
"""
import json
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

PORT, CLOCK = int(sys.argv[1]), sys.argv[2]
MSGS, LOCK = [], threading.Lock()


def now():
    try:
        with open(CLOCK) as f:
            return int(f.read().strip())
    except (OSError, ValueError):
        return int(time.time())


def since_epoch(s):
    if not s or s == "all":
        return 0
    if s[-1] in "smh" and s[:-1].isdigit():
        return now() - int(s[:-1]) * {"s": 1, "m": 60, "h": 3600}[s[-1]]
    return int(s) if s.isdigit() else 0


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _send(self, code, body, ctype="application/json"):
        b = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_POST(self):
        topic = urlparse(self.path).path.strip("/")
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0)).decode()
        if os.path.exists(CLOCK + ".refuse"):  # the test's switch for "ntfy refuses every post"
            return self._send(503, "{}")
        tags = self.headers.get("Tags") or self.headers.get("X-Tags") or ""
        with LOCK:
            m = {"id": f"m{len(MSGS) + 1}", "event": "message", "time": now(), "topic": topic, "message": body,
                 "title": self.headers.get("Title", ""), "priority": int(self.headers.get("Priority") or 3),
                 "tags": [t.strip() for t in tags.split(",") if t.strip()],
                 "actions": self.headers.get("Actions", ""), "auth": bool(self.headers.get("Authorization"))}
            MSGS.append(m)
        self._send(200, json.dumps(m))

    do_PUT = do_POST

    def do_GET(self):
        u = urlparse(self.path)
        if u.path == "/_all":
            with LOCK:
                return self._send(200, json.dumps(MSGS))
        parts = u.path.strip("/").split("/")
        if len(parts) != 2 or parts[1] != "json":
            return self._send(404, "{}")
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        t0, want = since_epoch(q.get("since")), [t for t in q.get("tags", "").split(",") if t]
        with LOCK:
            out = [m for m in MSGS if m["topic"] == parts[0] and m["time"] >= t0 and all(t in m["tags"] for t in want)]
        self._send(200, "".join(json.dumps(m) + "\n" for m in out), "application/x-ndjson")


ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
