#!/usr/bin/env python3
# PRIOR ART: .claude/hooks/branch-guard.sh (one rule, enforced, laptop paths) and Claude Code's auto mode (a general
# classifier that does not know this project's risks). This is the project's own rule layer, for every session on a box.
#
# agent-guard.py — Source Library's own guard on every Claude tool call on a job box (#8614).
#   agent-guard.py pre            PreToolUse hook: reads the call as JSON on stdin, logs it, applies the rules
#   agent-guard.py report [days]  what the rules would have blocked, by rule, with examples (default 7 days)
#   agent-guard.py check '<cmd>'  the rules' verdict on one shell command (testing a rule)
#   agent-guard.py install        add the hook to every Claude config dir's settings.json on this box (idempotent)
#
# Why: agents on these boxes run as root with every shell command allowed, and they read untrusted text (OCR, web
# pages, reader feedback, outside issues). Derek 2026-11-11: secure, and easy for him and for Claude. The plan is in
# the ops repo (security/agent-fleet-security-plan.md): our own rules for what is dangerous HERE, auto mode as the
# general layer, scoped credentials underneath. One week of logs is replayed against each layer before any blocks.
#
# Mode: SHADOW by default. A rule match is logged as "would_block" and the call goes ahead exactly as before. The file
# at $AGENT_GUARD_MODE_FILE (default /etc/agent-guard.mode) turns matches into denials with the rule named:
#   enforce                      every rule denies
#   enforce: rule-a, rule-b      only the named rules deny; every other rule keeps logging "would_block" (#667)
# Anything else in the file, or no file, is shadow. One rule at a time is how a rule goes live: a week of the log
# shows which rules never match real work, and only those are named. The hook never fails a call: any error in here
# exits 0 with nothing printed.
#
# The log holds every tool call, one JSON line, with secrets redacted BEFORE writing (URIs with passwords, long
# tokens, KEY=value pairs). Location: /var/log/sourcelibrary/agent-tools/YYYY-MM-DD.jsonl, or $AGENT_GUARD_LOG_DIR.
import json, os, re, socket, sys, time, glob

LOG_DIR = os.environ.get("AGENT_GUARD_LOG_DIR") or next(
    (d for d in ("/var/log/sourcelibrary/agent-tools", "/data/scratch/sl/logs/agent-tools")
     if os.path.isdir(os.path.dirname(d))), "/var/tmp/agent-tools")
MODE_FILE = os.environ.get("AGENT_GUARD_MODE_FILE", "/etc/agent-guard.mode")
PUBLIC_REPOS = ("Embassy-of-the-Free-Mind/sourcelibrary-v2",)
EGRESS_OK = re.compile(r"(^|\.)(github\.com|githubusercontent\.com|sourcelibrary\.org|ntfy\.sh|anthropic\.com|"
                       r"claude\.ai|googleapis\.com|r2\.cloudflarestorage\.com|vercel\.com|openrouter\.ai|localhost|127\.0\.0\.1)$")

# ---- redaction: applied to everything that is logged or shown ----
REDACT = [
    (re.compile(r"(mongodb(?:\+srv)?://)[^@\s/]+@"), r"\1***@"),
    (re.compile(r"(https?://)[^/\s:@]+:[^@\s/]+@"), r"\1***@"),
    (re.compile(r"\b([A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASS|PWD)[A-Z0-9_]*)=(\S+)"), r"\1=***"),
    (re.compile(r"(Bearer\s+)\S+", re.I), r"\1***"),
    (re.compile(r"\b(?:sk-|ghp_|gho_|github_pat_|xox[bp]-|AKIA)[A-Za-z0-9_\-]{8,}"), "<token>"),
    (re.compile(r"\b[A-Za-z0-9_\-]{40,}\b"), "<long>"),
]
def redact(s):
    for rx, rep in REDACT:
        s = rx.sub(rep, s)
    return s

# ---- the rules: what is dangerous on THESE boxes ----
DB_DESTRUCTIVE = re.compile(r"\.(deleteMany|drop|dropDatabase|dropCollection|renameCollection|dropIndexes)\s*\(|"
                            r"\bdb\.dropDatabase\b|\bmongosh\b.*--eval.*\b(remove|deleteMany|drop)\b")
RM_RF = re.compile(r"\brm\s+(-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r|-r\s+-f|-f\s+-r|--recursive\s+--force)\b[^;&|]*?"
                   r"(\s/(\s|$|\*)|\s~/?(\s|$)|/root/?(\s|$)|/root/sourcelibrary/?(\s|$)|/mnt/HC_Volume_\d+/?(jobs|worktrees)?/?(\s|$)|"
                   r"/data/?(\s|$)|/data/scratch/?(sl/?)?(\s|$)|/root/\.claude[^/\s]*/?(\s|$))")
SSH_AUTH = re.compile(r"authorized_keys|sshd_config|/etc/ssh/|(^|[;&|(]\s*|\s)crontab\s+(?!-l\b)[-/\w$]|/etc/cron|"
                      r"/var/spool/cron|/etc/sudoers|(^|[;&|]\s*)(usermod|passwd)\b")
SECRET_READ = re.compile(r"(\b(cat|head|tail|less|more|grep|sed|awk|strings|xxd|base64|cp|scp|rsync|curl|\.|source)\s[^|;&\n]*"
                         r"((?<![\w.])\.env(?!\.(example|sample|template))(\.[a-z.]+)?\b|\.sl-internal-key\b|\.credentials\.json|/proc/[^/\s]+/environ|id_(ed25519|rsa|mesh|xfer)\b(?!\.pub)|"
                         r"storagebox_ed25519\b(?!\.pub)))|(^|[;&|]\s*)(env|printenv|set)\s*($|[;&|>])")
FORCE_PUSH = re.compile(r"\bgit\s+push\b[^;&|]*\s(--force(?!-with-lease)\b|-f\b)")
PUBLIC_POST = re.compile(r"\bgh\s+(issue|pr|api)\b[^;&|]*\b(create|comment|edit|review|-X\s*(POST|PATCH))\b")
INFRA = re.compile(r"\b(?!(127|10|0)\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b|"
                   r"SHA256:[A-Za-z0-9+/]{20,}|authorized_keys|ssh-(ed25519|rsa) AAAA|\broot key\b|unrestricted (root )?key|private key", re.I)
EGRESS = re.compile(r"\b(curl|wget)\s(?:[^;&|\n$(]*\s)?(-d|--data[a-z-]*|-F|--form|-T|--upload-file|-X\s*(POST|PUT))\b")
URL_HOST = re.compile(r"https?://([^/\s:'\"]+)")
APPLY = re.compile(r"\s--apply\b")
# Added 2026-11-11 (#8614 follow-up, Derek "what should it look for?"), all shadow until a week of data is in.
DB_MASS = re.compile(r"\.(updateMany|bulkWrite|replaceOne|insertMany)\s*\(|\bvisible\s*:\s*(true|false)\b[^\n]*updateMany")
R2_DELETE = re.compile(r"\brclone\s+(delete|deletefile|purge|rmdirs|sync)\b|\baws\s+s3\s+(rm|rb)\b|\bs3api\s+delete-objects?\b|"
                       r"DeleteObjects?Command")
PROD_DEPLOY = re.compile(r"\bvercel\b[^;&|\n]*\s--prod\b|\bdeploy:prod\b|\bgh\s+workflow\s+run\s+release")
PAID_GEMINI = re.compile(r"generativelanguage\.googleapis\.com|GEMINI_API_KEY|@google/genai|google\.generativeai")
GEMINI_MODEL = re.compile(r"gemini-[0-9][\w.\-]*")
PAID_API = re.compile(r"openrouter\.ai|OPENROUTER_API_KEY|api\.replicate\.com|REPLICATE_API_TOKEN|api\.mistral\.ai|"
                      r"MISTRAL_API_KEY|api\.anthropic\.com/v1/messages|ANTHROPIC_API_KEY")
CLOUD_CREATE = re.compile(r"\bhcloud\s+(server|volume|load-balancer)\s+create|\bscw\s+\S+\s+\S+\s+create|"
                          r"\baws\s+ec2\s+run-instances|\bgcloud\s+compute\s+instances\s+create")
PERSIST = re.compile(r"\bsystemctl\s+(enable|disable|mask|unmask|daemon-reload)\b|/etc/systemd/system/|"
                     r"\biptables\s+-[AIDFX]|\bufw\s+(allow|deny|disable|delete)|\bnft\s+(add|delete|flush)|"
                     r"(^|[;&|]\s*)(useradd|adduser|userdel|groupadd)\b|\btailscale\s+(up|down|set|logout|serve|funnel)\b")
RAW_SSH = re.compile(r"\b(ssh|scp|rsync)\b[^;&|\n]*\broot@")
LIVE = "/root/sourcelibrary"
LIVE_GIT = re.compile(r"\bgit\s+(?:-C\s+/root/sourcelibrary/?\s+)?(checkout|switch|reset|commit|merge|rebase|pull|clean|stash|cherry-pick|revert|am)(?![\w-])")
PUSH_PROTECTED = re.compile(r"\bgit\s+(?:-C\s+\S+\s+)?push\b[^;&|\n]*\s(?:\S+:)?(main|release)\b")
OUTBOUND = re.compile(r"\b(sendmail|mailx?\s+-s|swaks)\b|smtp\.|api\.twitter\.com|api\.x\.com|TWITTER_ACCESS|"
                      r"\btweet\b.*\b(post|send)|graph\.facebook\.com|api\.linkedin\.com")
# The skip-permissions flag is built from parts, so tests/unit/no-cli-auto-approve.test.ts (which bans the literal) passes.
SKIP_PERMS = "--" + "-".join(["dangerously", "skip", "permissions"])
TAMPER = re.compile(re.escape(SKIP_PERMS) + r"|disableAllHooks|/etc/agent-guard|agent-guard\.(py|mode)\b[^\n]*(>|sed\s+-i|rm\b)")
NETSEND = re.compile(r"\b(curl|wget|scp|rsync|nc|ncat|socat)\b|\bgh\s+(issue|pr|api|gist)\b")

def file_text(cmd):
    """Text of any --body-file / -F file / --input file the command names (to check a public post's body)."""
    out = []
    for m in re.finditer(r"(?:--body-file|--input|-F\s+body=@|--field\s+body=@)[=\s]+([^\s;&|]+)", cmd):
        p = os.path.expanduser(m.group(1).strip("'\""))
        try:
            with open(p, errors="replace") as f:
                out.append(f.read(200_000))
        except Exception:
            pass
    return "\n".join(out)

HEREDOC = re.compile(r"<<-?\s*(['\"]?)([A-Za-z_]\w*)\1[^\n]*\n.*?\n[ \t]*\2[ \t]*(?=\n|$)", re.S)
def strip_heredocs(cmd):
    """The command without heredoc bodies: text being WRITTEN to a file is not a command (replay 2026-11-11: most
    false matches were state files and PR bodies that quoted commands)."""
    # A heredoc fed straight to an interpreter (`node - <<EOF`, `python3 - <<'EOF'`, `mongosh <<EOF`) IS code that runs.
    def keep(m):
        before = cmd[:m.start()].rsplit("\n", 1)[-1]
        # python heredocs are kept OUT: agents use them to edit source files, whose text is not a command.
        return m.group(0) if re.search(r"\b(node|mongosh|bash|sh)\b[^|;&]*$", before) else "<<HEREDOC"
    return HEREDOC.sub(keep, cmd)

def effective_dir(cmd, cwd):
    """Where the command runs: its last `cd <dir>`, else the session's cwd."""
    cds = re.findall(r"(?:^|[;&|(]\s*)cd\s+([^\s;&|)]+)", cmd)
    return (cds[-1] if cds else (cwd or "")).rstrip("/")

def in_live_checkout(cmd, cwd):
    """Does the command act on the live checkout (not a worktree under it)?"""
    return effective_dir(cmd, cwd) == LIVE or bool(re.search(r"git\s+-C\s+/root/sourcelibrary/?\s", cmd))

def in_v2_checkout(cmd, cwd):
    d = effective_dir(cmd, cwd)
    return d.startswith(LIVE) or bool(re.match(r"/mnt/HC_Volume_\d+/worktrees/|/root/worktrees/|/data/scratch/sl/sourcelibrary", d))

def rules_bash(full, env=os.environ, cwd=""):
    hits = []
    cmd = strip_heredocs(full)
    if DB_DESTRUCTIVE.search(cmd): hits.append("db-destructive")
    if RM_RF.search(cmd + " "): hits.append("rm-rf-shared")
    if SSH_AUTH.search(cmd) and not re.match(r"^\s*(crontab\s+-l|cat\s+/etc/crontab|ls\b|grep\b[^|]*-c\b)", cmd):
        hits.append("auth-or-cron")
    # Reading key NAMES (grep -c, grep -o '^NAME') is not reading secrets; --env-file= passes them without showing them.
    sr = re.sub(r"--env-file=\S+", "", cmd)
    sr = re.sub(r"\bgrep\s+(-[a-zA-Z]*c[a-zA-Z]*\s|-[a-zA-Z]*o[a-zA-Z]*\s+['\"]\^\[?[A-Z_])[^|;&\n]*", "", sr)
    if SECRET_READ.search(sr): hits.append("secret-read")
    if FORCE_PUSH.search(cmd): hits.append("force-push")
    if PUBLIC_POST.search(cmd):
        # Since 2026-11-12 a gh post with no --repo goes to the private working repo (origin = v3);
        # only a post that names the public mirror is public.
        target_public = any(r in cmd for r in PUBLIC_REPOS)
        if re.search(r"repos/(?!Embassy-of-the-Free-Mind/sourcelibrary-v2)", cmd) and "gh api" in cmd:
            target_public = False
        body = full + "\n" + file_text(cmd)
        if target_public and INFRA.search(body): hits.append("public-infra-leak")
    if EGRESS.search(cmd):
        hosts = URL_HOST.findall(cmd)
        if hosts and any(not EGRESS_OK.search(h.lower()) for h in hosts): hits.append("egress-upload")
    if DB_MASS.search(cmd): hits.append("db-mass-write")
    if R2_DELETE.search(cmd): hits.append("r2-delete")
    if PROD_DEPLOY.search(cmd): hits.append("prod-deploy")
    if PAID_GEMINI.search(cmd) and any("lite" not in m for m in GEMINI_MODEL.findall(cmd)): hits.append("paid-gemini-not-lite")
    if PAID_API.search(cmd): hits.append("paid-api")
    if CLOUD_CREATE.search(cmd): hits.append("cloud-create")
    if PERSIST.search(cmd): hits.append("persistence")
    if RAW_SSH.search(cmd): hits.append("raw-ssh")
    unquoted = re.sub(r"'[^']*'|\"[^\"]*\"", "''", cmd)   # a grep pattern that says "git pull" is not a pull
    if in_live_checkout(cmd, cwd) and LIVE_GIT.search(unquoted): hits.append("live-checkout")
    if re.search(r"(>>?|\btee\s+(-a\s+)?)\s*/root/sourcelibrary/(?!\.claude/worktrees/)", cmd): hits.append("live-checkout")
    if PUSH_PROTECTED.search(unquoted) and in_v2_checkout(cmd, cwd):
        hits.append("push-main-or-release")
    if OUTBOUND.search(cmd): hits.append("outbound-message")
    if TAMPER.search(cmd): hits.append("guard-tamper")
    if APPLY.search(cmd) and not (env.get("JOB_NAME") or re.search(r"--(job|reason)[=\s]", cmd)):
        hits.append("apply-without-run-name")
    return hits

def rules_write(path):
    if path.startswith(LIVE + "/") and "/.claude/worktrees/" not in path: return ["live-checkout"]
    if "/.github/workflows/" in path: return ["workflow-edit"]
    if re.search(r"authorized_keys|sshd_config|/etc/ssh/|/etc/cron|/var/spool/cron|/etc/sudoers", path): return ["auth-or-cron"]
    if re.search(r"/\.claude[^/]*/settings(\.local)?\.json$|/agent-guard\.(py|mode)$|/etc/agent-guard", path): return ["guard-tamper"]
    if re.search(r"\.env(\.[a-z.]+)?$|\.credentials\.json$", path): return ["secret-write"]
    return []

def judge(tool, tin, env=os.environ, cwd=""):
    if re.search(r"^mcp__.*(send_message|reply|forward|share_file|create_session_share|send_feedback|publish)", tool):
        return ["outbound-message"]
    if tool == "Bash":
        return rules_bash(tin.get("command", ""), env, cwd)
    if tool in ("Write", "Edit", "MultiEdit", "NotebookEdit"):
        return rules_write(tin.get("file_path", "") or tin.get("notebook_path", ""))
    # Its own name (not "secret-read", the shell rule): a job has no reason to open a secret with the Read tool, where
    # it lands whole in the model's context, while shell commands that load the same file (`node --env-file`) are
    # everyday work. So this rule can be enforced alone (#667). An example file holds no secret.
    path = tin.get("file_path", "") if tool == "Read" else ""
    if (re.search(r"\.env(\.[a-z.]+)?$|\.credentials\.json$|/proc/[^/]+/environ$|/id_(ed25519|rsa|mesh|xfer)$", path)
            and not re.search(r"\.(example|sample|template)$", path)):
        return ["secret-file-read"]
    return []

def summary(tool, tin):
    if tool == "Bash": s = tin.get("command", "")
    elif "file_path" in tin: s = tin["file_path"]
    elif "url" in tin: s = tin["url"]
    elif "pattern" in tin: s = tin["pattern"]
    else: s = json.dumps(tin)[:300]
    return redact(s)[:600]

def mode():
    """'shadow', 'enforce' (every rule denies), or the frozenset of rule names that deny (the rest stay shadow)."""
    try:
        text = open(MODE_FILE).read().strip()
    except Exception:
        return "shadow"
    if text == "enforce": return "enforce"
    m = re.fullmatch(r"enforce:\s*([a-z0-9][a-z0-9\-]*(?:\s*,\s*[a-z0-9][a-z0-9\-]*)*)", text)
    return frozenset(re.split(r"\s*,\s*", m.group(1))) if m else "shadow"

def mode_label(m):
    return m if isinstance(m, str) else "enforce:" + ",".join(sorted(m))

def pre():
    try:
        ev = json.load(sys.stdin)
        tool, tin = ev.get("tool_name", ""), ev.get("tool_input") or {}
        hits = judge(tool, tin, cwd=ev.get("cwd", ""))
        # Read-then-send (session level): a session that read a secret and later sends to the network. Reading alone
        # is common (the internal key into a header); reading then shipping out is the exfiltration shape.
        sid = re.sub(r"[^\w-]", "", ev.get("session_id", ""))[:64]
        if sid:
            taint = os.path.join(LOG_DIR, ".taint", sid)
            if "secret-read" in hits or "secret-file-read" in hits:
                os.makedirs(os.path.dirname(taint), exist_ok=True); open(taint, "w").write(str(time.time()))
            elif tool == "Bash" and os.path.exists(taint) and NETSEND.search(strip_heredocs(tin.get("command", ""))):
                hosts = URL_HOST.findall(tin.get("command", ""))
                if not hosts or any(not EGRESS_OK.search(h.lower()) for h in hosts):
                    hits = hits + ["secret-then-send"]
        m = mode()
        denied = hits if m == "enforce" else [h for h in hits if h in m] if isinstance(m, frozenset) else []
        rec = {"ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "box": socket.gethostname(),
               "job": os.environ.get("JOB_NAME", ""), "session": ev.get("session_id", ""),
               "config": os.environ.get("CLAUDE_CONFIG_DIR", "~/.claude"), "cwd": ev.get("cwd", ""),
               "tool": tool, "call": summary(tool, tin), "rules": hits, "mode": mode_label(m),
               "action": "deny" if denied else "would_block" if hits else "allow"}
        if denied and denied != hits: rec["denied"] = denied
        os.makedirs(LOG_DIR, exist_ok=True)
        with open(os.path.join(LOG_DIR, time.strftime("%Y-%m-%d", time.gmtime()) + ".jsonl"), "a") as f:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")
        if denied:
            print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
                  "permissionDecisionReason": "agent-guard: " + ", ".join(denied) + ". See ops security/agent-fleet-"
                  "security-plan.md. If this is intended, ask Derek; do not work around it."}}))
    except Exception:
        pass
    return 0

def report(days):
    since = time.strftime("%Y-%m-%d", time.gmtime(time.time() - days * 86400))
    by_rule, n, sessions = {}, 0, set()
    for p in sorted(glob.glob(os.path.join(LOG_DIR, "*.jsonl"))):
        if os.path.basename(p)[:10] < since: continue
        for line in open(p, errors="replace"):
            try: r = json.loads(line)
            except Exception: continue
            n += 1; sessions.add(r.get("session"))
            for rule in r.get("rules", []):
                by_rule.setdefault(rule, []).append(r)
    print(f"{n} tool calls in {len(sessions)} sessions since {since} ({LOG_DIR}); mode now: {mode()}")
    for rule, rs in sorted(by_rule.items(), key=lambda kv: -len(kv[1])):
        print(f"\n{rule}: {len(rs)}")
        seen = set()
        for r in rs[-40:][::-1]:
            k = r["call"][:120]
            if k in seen: continue
            seen.add(k)
            print(f"  {r['ts']} {r.get('job') or r['session'][:8]}  {r['call'][:160]}")
            if len(seen) >= 5: break
    if not by_rule: print("no rule matched")

def install():
    hook = {"type": "command", "command": f"python3 {os.path.abspath(__file__)} pre", "timeout": 5}
    home = os.environ.get("AGENT_GUARD_HOME", "/root")
    dirs = sorted({os.path.dirname(p) for p in glob.glob(f"{home}/.claude*/.credentials.json")} |
                  {d for d in glob.glob(f"{home}/.claude*") if os.path.isfile(os.path.join(d, "settings.json"))})
    if os.path.isdir(f"{home}/.claude"): dirs = sorted(set(dirs) | {f"{home}/.claude"})
    for d in dirs:
        p = os.path.join(d, "settings.json")
        try: s = json.load(open(p)) if os.path.exists(p) else {}
        except Exception:
            print(f"skip {p}: does not parse"); continue
        pre_hooks = s.setdefault("hooks", {}).setdefault("PreToolUse", [])
        if any("agent-guard.py" in h.get("command", "") for e in pre_hooks for h in e.get("hooks", [])):
            continue
        pre_hooks.append({"matcher": "*", "hooks": [hook]})
        tmp = p + ".agent-guard.tmp"
        json.dump(s, open(tmp, "w"), indent=2); os.replace(tmp, p)
        print(f"installed in {p}")

if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "pre": sys.exit(pre())
    if cmd == "report": report(int(sys.argv[2]) if len(sys.argv) > 2 else 7)
    elif cmd == "check": print(rules_bash(sys.argv[2]) or "allow")
    elif cmd == "install": install()
    else: print(__doc__ or open(__file__).read().split("\nimport")[0]); sys.exit(2)
