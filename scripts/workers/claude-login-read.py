#!/usr/bin/env python3
"""Read every Claude Code login on this box: who it is, and its usage meter. Installed at /root/bin/claude-login-read.py.

PRIOR ART: climits REMOTE_SCRIPT (JDerekLomas/claude-limits climits.py), which the laptop sends over ssh and which
keeps idle logins warm, and box-rpc.sh `usage`, which main's climits ran over the mesh and which did not. Two readers
of the same files drifted: the mesh one skipped an idle login once its ~8 h access token lapsed, so with the laptop
asleep nothing renewed it and dereklomas@gmail went unread for 22 h through its weekly reset (2026-11-24, v3#945).
This is the one reader both now run (box-rpc.sh `usage`; climits REMOTE_SCRIPT when this file is installed).

Prints, one per line, never a token:
  LOGIN <config json path> <email>      a login with a refresh token (a live login, not a leftover name)
  RENEW <config json path> <rc>         claude itself was asked to renew a near-expiry access token
  USAGE <email> <usage json>            GET /api/oauth/usage with that login's own access token
  AGY <pools json>                      /root/agy-quota/pools.json, when the box has one (#7545)

Tokens: read-only. This script never refreshes a token; a refresh rotates it under the running CLI and logs that
login out. When an access token is within 10 min of expiry (or past it, up to 30 days) and its refresh token is
alive, it runs `claude auth status` for that login, which makes no model call and lets Claude Code renew its own
credential with its own locking, as any claude start would. CLAUDE_LOGIN_READ_NO_RENEW=1 skips that step.
"""
import glob
import json
import os
import pwd
import shutil
import subprocess
import sys
import time
import urllib.request

USAGE_URL = os.environ.get("CLAUDE_LOGIN_READ_USAGE_URL", "https://api.anthropic.com/api/oauth/usage")
RENEW_BEFORE_S = 600
RENEW_DEAD_AFTER_S = 30 * 86400


def homes():
    """(config json, credentials json, login dir) for /root, each /home/<user>, and each /root/.claude-* second login."""
    out = []
    primary = os.environ.get("CLAUDE_LOGIN_READ_PRIMARY")  # tests: colon-separated config json paths
    for j in (primary.split(":") if primary is not None else ["/root/.claude.json"] + sorted(glob.glob("/home/*/.claude.json"))):
        if not j:
            continue
        d = os.path.dirname(j)
        out.append((j, os.path.join(d, ".claude", ".credentials.json"), d, False))
    for d in sorted(glob.glob(os.environ.get("CLAUDE_LOGIN_READ_SECOND", "/root/.claude-*"))):
        out.append((os.path.join(d, ".claude.json"), os.path.join(d, ".credentials.json"), d, True))
    return out


def load(j, c):
    try:
        email = ((json.load(open(j)).get("oauthAccount") or {}).get("emailAddress") or "").lower()
        o = json.load(open(c)).get("claudeAiOauth") or {}
    except Exception:  # noqa: BLE001
        return "", {}
    return email, o


def claude_bin():
    for p in (shutil.which("claude"), "/root/.local/bin/claude", "/usr/local/bin/claude"):
        if p and os.path.exists(p):
            return p
    return None


def renew(j, d, second, cl):
    """Let claude renew its own token (no model call). Returns its exit code."""
    env = dict(os.environ)
    try:
        if second:
            env["CLAUDE_CONFIG_DIR"] = d
            return subprocess.run([cl, "auth", "status"], env=env, stdin=subprocess.DEVNULL,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=20).returncode
        user = pwd.getpwuid(os.stat(j).st_uid).pw_name
        if user == "root":
            env["HOME"] = d
            return subprocess.run([cl, "auth", "status"], env=env, stdin=subprocess.DEVNULL,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=20).returncode
        return subprocess.run(["su", "-s", "/bin/sh", user, "-c", f"HOME='{d}' '{cl}' auth status"],
                              stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                              timeout=20).returncode
    except subprocess.TimeoutExpired:
        return 124
    except Exception:  # noqa: BLE001
        return 1


def main():
    cl = None if os.environ.get("CLAUDE_LOGIN_READ_NO_RENEW") else claude_bin()
    seen = set()
    for j, c, d, second in homes():
        if not os.path.isfile(j):
            continue
        email, o = load(j, c)
        if not email or not o:
            continue
        now = time.time()
        rexp = o.get("refreshTokenExpiresAt")
        alive = bool(o.get("refreshToken")) and (not rexp or rexp / 1000 > now)
        if o.get("refreshToken"):
            print("LOGIN", j, email, flush=True)
        left = (o.get("expiresAt") or 0) / 1000 - now
        if cl and alive and -RENEW_DEAD_AFTER_S < left < RENEW_BEFORE_S:
            print("RENEW", j, renew(j, d, second, cl), flush=True)
            email, o = load(j, c)  # claude may have written a new token
            left = (o.get("expiresAt") or 0) / 1000 - time.time()
        if email in seen or not o.get("accessToken") or left <= 60:
            continue
        try:
            req = urllib.request.Request(USAGE_URL, headers={
                "Authorization": "Bearer " + o["accessToken"], "anthropic-beta": "oauth-2025-04-20",
                "User-Agent": "climits/1.0 (box read)"})
            print("USAGE", email, json.dumps(json.load(urllib.request.urlopen(req, timeout=15))), flush=True)
            seen.add(email)
        except Exception:  # noqa: BLE001  (an error body could echo request details; print nothing)
            pass
    pools = os.environ.get("CLAUDE_LOGIN_READ_AGY", "/root/agy-quota/pools.json")
    try:
        if os.path.getsize(pools) < 65536:
            print("AGY", json.dumps(json.load(open(pools))), flush=True)
    except Exception:  # noqa: BLE001
        pass


if __name__ == "__main__":
    sys.exit(main())
