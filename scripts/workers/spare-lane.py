#!/usr/bin/env python3
"""Spare lane (#6395): spend Claude subscription allowance that would otherwise expire.

A subscription's weekly allowance is lost at its reset. When the account this box is
logged in as is running under its fair share of the week, this starts a headless
claude-job on the next small open issue. Three picks in four come from the needs maps
(scripts/workers/needs/<area>.json, #6359: ranked by reader impact, areas taken in turn);
every fourth, or when no map has an eligible item, comes from label order (bug, then
user-feedback, then data-quality) — purpose first, with room for opportunity.
Each job either fixes its issue end to end (PR with `Closes #n`) or comments why it
can't and labels it `spare-skip`. Nothing it does adds to Derek's decision queue:
hold-list work is skipped, not asked about.

The last-48-hour window (v3#1409, Derek 2026-11-30: expiring weekly quota goes to fixing, not to more measuring; it
replaced v3#930's "repair, or a paired-fifths round when fewer than 300 flagged pages wait"). In an account's last 48 h,
when no issue is eligible, and always in the drain (after the daily repair), each run starts the first of these that
has work (window_work):
  1. re-check   `spare-recheck-<wave>`: a finished repair wave of this box that re-translated pages and has not been
                re-checked gets ONE capped re-read (RECHECK_MAX_PAGES, scripts/audit/repair-recheck.mjs --runs=<wave>:
                Opus, English before against after, blind; a worse page is put back), so the before-and-after table on
                v3#627 has pages in it. It reads only pages that wave changed.
  2. paired fifths  `spare-pf-<date>-<box>-<n>`: at most ONE round per account-week (the state file keys rounds by
                account-week; per box), drawn by scripts/audit/spare-paired-fifths.mjs (24 uniform books inside language x
                print/manuscript cells, the 30-day floor counting the current method version only, so the small cells
                fill first, v3#811; plus 16 from book-check-priority.mjs; 10 pages and 5 page breaks a book, 5 Opus calls).
                Never while PF_STOP exists (Derek 2026-11-28: "we have enough QA to stop checking for now till we clean up
                more"; the lane never removes it). Verdicts are book_checks rows the Monday loop turns into repair-queue
                rows (labels.mjs). Once the week has reset the lane posts the account-week's rounds as ONE pooled comment
                on #6420 (spare-paired-fifths.mjs pool).
  3. route test `spare-route-<date>-<box>`: scripts/workers/spare-route-test.mjs picks the router cell with the most
                flagged pages and no decided route (the Monday repair queue's `no-route` status, repair-queue.mjs, which
                main publishes to ops_reports for the other boxes), skipping `held`/`planned` cells (a person owns them),
                cells with fewer than two candidate routes, and cells the lane tested in the last 14 days. One test at a
                time across every box (a 24 h claim in ops_reports). When a candidate route needs agy and no pool is
                above its reserve, it takes the next cell whose candidates need no agy, or none. The job runs the
                paired-arm-judge recipe on ~30 pages, one a book (the candidate routes the router table lists, a blind
                Opus judge with the image, wrong-page controls), writes each page's best read through the normal writer
                guards, and ends with a router-table PR or a plain "no difference shown". Subscriptions only.
  4. repair wave `spare-fix-<date>-<box>-<n>` (v3#930, unchanged): scripts/batch/wrong-leaf-repair.mjs --source=flags
                takes up to FIX_MAX_PAGES pages whose English the QA streams flagged as worth repairing, worst first,
                whole books, each book claimed so two boxes never share one; Opus corrects the transcription against the
                image, a blind agy Gemini read must accept the correction twice (or rate it better twice), the English is
                re-translated per the live table, and a blind Gemini audit of up to 10 written pages reverts the wave (and
                stops every box's waves) when more than 2 are worse. After a wave, its systemic fixes are swept through
                the rest of their books (book-sweep.mjs, measured detectors only). The account-week's waves are posted as
                one comment on v3#930 after the reset.
The judge (#1490, Derek 2026-12-01): a re-check or route test takes ONE judge path for the whole test, chosen when it
starts: agy-opus (Opus through agy's "Claude and GPT" allowance, judge calls only, scripts/lib/agy-opus-judge.mjs) while
any agy account on the box holds both Claude buckets above the 10% floor AND that account's Claude week is in its last
48 h or not running (Derek 2026-12-02: spend agy's Claude down at the end of its week, not first; agy-opus-judge.mjs
judgeWindow), else claude-p. The agy trigger (agy_tick) starts one of them when agy has that room: on an on-pace account (below the daily
repair's REPAIR_WEEKLY_MAX / REPAIR_SESSION_MAX line, since the job's own session still runs on Claude), after the daily
repair and before issue work; one judge job on the box at a time, at most one route test a day from it, the cell claim
cross-box as before. Paired-fifths rounds are not started by it (PF_STOP still pauses them).
Nothing to start (QA paused or done, no testable cell, waves stopped or the pool empty) leaves the window idle, and the
log line names each step's reason. The #6420 Opus-only convergent round (`spare-audit-*`) is retired (v3#381): the lane
never starts it; rounds of it recorded before then are still pooled by convergent-audit-pool.mjs. On cloudlayer the
paired-fifths check also runs every day on its own cron (scripts/audit/paired-fifths-daily.sh, v3#381).

Reflection (#8632 decision 4): on main, in the last 48 h but not the last 12 (the 99% stop ends lane jobs), when the weekly audit has written a
digest the lane has not yet reflected on, it starts `spare-reflect-<date>` before any issue: one job that compares
the digests and turns a pattern seen in two or more weeks into at most one tested PR, or says on #8632 why not.

Repair (v3#627 part 2): on main, once a day, when scripts/batch/wrong-leaf-repair.mjs `pending`
says pages wait (contained wrong-leaf pages, then repair-queue `queued` rows with a fix-level or wrong_text note), it
starts `spare-repair-<date>` before any issue: one capped run (REPAIR_MAX_PAGES) of the #199 recipe (Opus correction
against the image, blind agy second read, write only what it accepts, re-translate per the live table, restore the
withheld English, release the hold). Main only: the queue file is main's, and one runner a day cannot race another box.
It is purpose work, not spare-quota work (2026-11-27): it runs when the account is merely on pace (under
REPAIR_WEEKLY_MAX / REPAIR_SESSION_MAX), and in the drain it goes before the repair waves. Until then it waited for
"spare" that main's shared account never had mid-week, and the drain skipped it, so it never ran while 171 pages in 74
books had their English withheld from readers.
On a day that queue is empty, the same slot takes `spare-census-<date>` (v2#5055): one census-run round of
scripts/batch/book-sweep.mjs (CENSUS_MAX_PAGES cut-off English pages, one a book, worst books first), when
`census-pending` says the ops_reports en-truncated-census queue still holds pages.

Runs on every job box, each spending the account that box is logged in as
(main: team@sourcelibrary; cloudlayer: derek@playpowerlabs; l7a: derek@sourcelibrary;
gex45: account@example.com once Derek logs it in). A box with no Claude login stays idle.
Only main polls usage (climits, every 5 min). Main can't reach the guest boxes and they
can't reach it, so each run on main publishes its poll to Mongo (ops_reports
`claude-limits:latest`, scripts/workers/claude-limits-share.mjs) and the guests read it.

Cron, every 30 min (guests offset by 15 min so they read a poll main just published):
  main        */30 * * * *      ... spare-lane.py >> /var/log/sourcelibrary/spare-lane.log 2>&1
  guests      cloudlayer 5,35 and l7a 25,55 ... spare-lane.py >> /data/scratch/sl/logs/spare-lane.log 2>&1
  gex45       10,40 ... spare-lane.py >> /var/log/sourcelibrary/spare-lane.log 2>&1 (infrastructure/gex45-crontab)
              (staggered 2026-10-11: on the same minute two boxes took the same issue before either claimed it)

  spare-lane.py            decide, and start or stop jobs
  spare-lane.py --dry-run  print the decision, change nothing
  spare-lane.py --dry-run --account <email>   ... as if this box were logged in as <email>

Gates, all from the box's own climits poll (/root/.claude-limits/latest.json):
  start (normal)        weekly all-models < elapsed share of the week - 10 points, session < 60%
  start (last 48 h)     weekly < 90%, session < 70%   — use it or lose it
  stop running jobs     weekly >= 92% or session >= 85%, so the account is never run dry
                        for interactive use or pushed into extra usage
  drain (last 6 h)      start while weekly < 99% and session < 70%, stop at 99%: what is left then
                        expires unused, and an unused point costs the same fee as a used one. No JOB
                        starts in the final hour, when a job would spill into the new week: that hour is
                        the last-hour runner's (below). It passes the job
                        wrapper's 90% refusal (JOB_IGNORE_LIMIT). Extra usage is off on every account.
                        The work is the window's (re-check, the week's paired-fifths round, a route test, a repair
                        wave; v3#1409), never an issue.
  last hour (v3 #1950)  for EVERY Claude login on the box (/root/.claude and each /root/.claude-*), not only
                        the box's own, and whatever the box's own login decides: at the run where that
                        login's reset is 90 min away or less, schedule scripts/workers/last-hour-lane.mjs
                        (systemd-run, once per account-week here; across boxes the runner claims email|reset in
                        Mongo, so a login on several boxes gets one runner) to start at reset - 1 h. It is no job session:
                        Opus corrects stored OCR against the image in the router cells that bind an Opus
                        correction route, chunk by chunk, until the reset, 99% of the week, the 5-hour window
                        at 70% (nor start above it), or the first usage-limit exit. Every page is
                        written under one run id (revert-run.mjs --run-id <id>-ocr). Its worklist is built
                        daily on main (last-hour-lane.mjs build). Not the Fable bar: #233 is still gated.
                        With agy suspended (#182) this is the only page work the drain can do: the repair
                        waves, re-checks and every non-Pali translation need agy calls.
  leftover week (#633)  for every Claude login on the box in its last 48 hours and under 88% of its week: start
                        last-hour-lane.mjs `translate` once per 3 hours (one per account across boxes). Opus
                        translates the books held for the suspended agy lane, at most 150 pages a run, three
                        pages a book checked against the image before anything is written
                        (scripts/workers/leftover-translate.mjs).
  box                   `claude-job.sh where` says ready=yes (#70: the wrapper's one answer to "may a job
                        start here now?": setup, root disk 15% free, 5-minute load at most 1.5 per core, the
                        account's week), at most MAX_JOBS lane jobs (1 on the shared guest boxes),
                        poll data < 15 min old on main, < 45 min old from Mongo on a guest
"""
from __future__ import annotations

import datetime as dt
import json
import os
import re
import socket
import random
import subprocess
import sys
import re
import tempfile

LATEST = "/root/.claude-limits/latest.json"  # main only: the box's own climits poll
SL = os.environ.get("SPARE_LANE_SL", "/root/sourcelibrary")  # a symlink to /data/scratch/sl/sourcelibrary on the guest boxes
SHARE = [ "node", "--env-file=.env.production.local", "scripts/workers/claude-limits-share.mjs"]
GUEST = os.path.isdir("/data/scratch/sl/sourcelibrary")
STATE = "/root/claude-jobs/spare-lane-state.json"  # issues already tried: never retried
JOB = "/root/bin/claude-job.sh"
# The open-issue backlog stayed on the public v2 repo at the 2026-11-12 move; code and PRs are on v3.
REPO = "Embassy-of-the-Free-Mind/sourcelibrary-v2"
GEX45 = socket.gethostname() == "gex45-1"  # dedicated x86 GPU box (#5660): no volume, job output under /root/jobs
JOBS_BASE = "/data/scratch/sl/jobs" if GUEST else "/root/jobs" if GEX45 else "/mnt/HC_Volume_105839809/jobs"
AUDIT_BASE = JOBS_BASE + "/spare-audit"
PF_BASE = JOBS_BASE + "/spare-pf"
# The fallback round (v3#197) is always paired fifths. The #6420 convergent round it replaced is not startable
# (v3#381: on 2026-11-14 cloudlayer still ran it, before #258 reached main); AUDIT_BASE stays for pooling old runs.
PF_UNIFORM, PF_RISK = 24, 16  # 40 books = 200 Opus calls, about the tokens of one 80-page convergent round
# The pause switch for this lane's QA rounds, the same convention as paired-fifths-daily.sh's $BASE/STOP: while the file
# exists the lane starts no paired-fifths round, and the window spends its time on repair or nothing (Derek 2026-11-28:
# "we have enough QA to stop checking for now till we clean up more", 5.3K flagged pages waiting). rm it to resume.
PF_STOP = PF_BASE + "/STOP"

MAX_JOBS = 1 if GUEST else 2  # guests share the box with a live public service
LABEL_ORDER = ("bug", "user-feedback", "data-quality")
NEEDS_DIR = os.path.join(SL, "scripts", "workers", "needs")
OPPORTUNITY_EVERY = 4  # every 4th start ignores the maps and takes label order
SKIP_LABELS = {"epic", "spare-skip", "spare-lane", "blocked", "hold", "tier:hold"}
WEEK_S = 7 * 86400
LAST_STRETCH_S = 2 * 86400
DRAIN_S = 6 * 3600
DRAIN_LAST_START_S = 3600
DRAIN_STOP_PCT = 99

DRY = "--dry-run" in sys.argv
AS = sys.argv[sys.argv.index("--account") + 1].lower() if DRY and "--account" in sys.argv[:-1] else None
NOW = dt.datetime.now(dt.timezone.utc)


def job_started(out: str) -> bool:
    """Did `claude-job.sh start` launch the job? Its success line is not always the first: an OCR/translation brief's
    route check prints "route check: ..." above it, and reading only the first line logged every daily repair as
    "did not start" and asked for it again every 30 minutes (2026-11-28, 22 refusals after the 00:00 run had run)."""
    return any(line.startswith("started job-") for line in out.splitlines())


def log(msg: str):
    print(f"{NOW:%Y-%m-%dT%H:%MZ} {'[dry] ' if DRY else ''}{msg}", flush=True)


def parse_iso(s):
    try:
        return dt.datetime.fromisoformat(s.replace("Z", "+00:00")) if s else None
    except ValueError:
        return None


def sh(*cmd, timeout=60) -> str:
    return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout).stdout


# The last hour (v3 #1950). A job session cannot start in an account's final hour (DRAIN_LAST_START_S), so at the run
# where a login's weekly reset is LAST_HOUR_SCHEDULE_S away or less, the lane schedules scripts/workers/last-hour-lane.mjs
# (no agent session: Opus page corrections in the router's Opus cells, applied chunk by chunk, killable at any moment) to
# start at reset - 1 h, for EVERY Claude login on the box (/root/.claude and each /root/.claude-*), once per account-week.
LAST_HOUR = "scripts/workers/last-hour-lane.mjs"
LAST_HOUR_SCHEDULE_S = 90 * 60  # the lane runs every 30 min: any reset in the next 90 min is scheduled on time
LAST_HOUR_S = 3600
LAST_HOUR_LOG = "/data/scratch/sl/logs/spare-lane.log" if GUEST else "/var/log/sourcelibrary/spare-lane.log"


def box_logins(home: str = "/root") -> list[tuple[str, str]]:
    """Every Claude login on this box as (config dir, email): /root/.claude (its account in /root/.claude.json) and each
    /root/.claude-* holding .claude.json and .credentials.json. One dir per email, the first in sorted order whose
    sign-in can still be renewed: /root/.claude-derek expired 2026-11-28 and hid the live /root/.claude-team (v3 #633)."""
    def live(d):
        try:
            end = (json.load(open(os.path.join(d, ".credentials.json"))).get("claudeAiOauth") or {}).get("refreshTokenExpiresAt")
        except (OSError, ValueError, AttributeError):
            return False
        return not end or end / 1000 > NOW.timestamp()  # a file that gives no end is taken at its word
    def email_in(f):
        try:
            return ((json.load(open(f)).get("oauthAccount") or {}).get("emailAddress") or "").lower() or None
        except (OSError, ValueError):
            return None
    out: list[tuple[str, str]] = []
    e = email_in(os.path.join(home, ".claude.json"))
    if e and live(os.path.join(home, ".claude")):
        out.append((os.path.join(home, ".claude"), e))
    try:
        names = sorted(n for n in os.listdir(home) if n.startswith(".claude-"))
    except OSError:
        names = []
    for n in names:
        d = os.path.join(home, n)
        e = email_in(os.path.join(d, ".claude.json")) if live(d) else None
        if e and all(e != x for _, x in out):
            out.append((d, e))
    return out


def read_poll() -> dict | None:
    """The whole climits poll (every account): this box's own file when fresh (main), else the one main publishes."""
    latest = read_fresh_local()
    if latest is not None:
        return latest
    try:
        r = subprocess.run(SHARE + ["pull"], cwd=SL, capture_output=True, text=True, timeout=90)
        latest = json.loads(r.stdout)
    except (subprocess.TimeoutExpired, ValueError, OSError):
        return None
    return latest if (NOW - parse_iso(latest["checked_at"])).total_seconds() <= 45 * 60 else None


def last_hour_due(logins: list[tuple[str, str]], poll: dict | None, done: dict) -> list[dict]:
    """What the last-hour branch does for each login now (pure). Each: {dir, email, key, act, delay_s, until, why}.
    act: 'schedule' (start the runner after delay_s), 'skip' (logged once: nothing to spend), or 'wait'/'done' (no log)."""
    out = []
    for d, email in logins:
        acct = next((a for a in (poll or {}).get("accounts", []) if a.get("ok") and str(a.get("email")).lower() == email), None)
        week = next((l for l in (acct or {}).get("limits", []) if l.get("key") == "weekly_all:all"), None)
        reset = parse_iso((week or {}).get("resets_at"))
        if not reset:
            continue
        left = (reset - NOW).total_seconds()
        key = f"{email}|{reset + dt.timedelta(minutes=30):%Y-%m-%dT%H}"
        base = {"dir": d, "email": email, "key": key, "until": reset.isoformat(), "delay_s": 0}
        if left <= 0 or left > LAST_HOUR_SCHEDULE_S:
            out.append({**base, "act": "wait", "why": f"{left / 3600:.1f} h to reset"})
        elif key in done:
            out.append({**base, "act": "done", "why": "already scheduled this account-week"})
        elif (week.get("percent") or 0) >= DRAIN_STOP_PCT:
            out.append({**base, "act": "skip", "why": f"week {week.get('percent')}%: nothing left to spend"})
        else:
            out.append({**base, "act": "schedule", "delay_s": int(max(0, left - LAST_HOUR_S)),
                        "why": f"week {week.get('percent')}% with {left / 60:.0f} min to reset"})
    return out


def start_runner(it: dict, mode: str, label: str) -> bool:
    """Start last-hour-lane.mjs `mode` for one login in its own systemd unit. False (and a log line) when refused."""
    unit = f"{label}-{re.sub(r'[^a-z0-9]+', '-', it['email'])}-{NOW:%Y%m%d%H%M}"
    if DRY:
        return True
    cmd = ["systemd-run", f"--unit={unit}", "--collect", f"--on-active={max(1, it['delay_s'])}s",
           *(["--slice=sourcelibrary.slice"] if GUEST else []), "--setenv=HOME=/root",
           "--setenv=PATH=/usr/local/bin:/usr/bin:/bin:/root/.local/bin", f"--setenv=LAST_HOUR_BASE={JOBS_BASE}/last-hour-lane",
           f"--working-directory={os.path.realpath(SL)}", f"--property=StandardOutput=append:{LAST_HOUR_LOG}",
           f"--property=StandardError=append:{LAST_HOUR_LOG}", "/usr/bin/node", "--no-warnings", "--env-file=.env.production.local",
           LAST_HOUR, mode, f"--login={it['dir']}", f"--until={it['until']}"]
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
        if r.returncode == 0:
            return True
        log(f"{label} {it['email']}: systemd-run refused ({(r.stderr or r.stdout).strip()[-200:]}); next run tries again")
    except (subprocess.TimeoutExpired, OSError) as e:
        log(f"{label} {it['email']}: systemd-run failed ({type(e).__name__}); next run tries again")
    return False


def last_hour_tick(state: dict):
    """Schedule the last-hour runner for every login on the box whose reset is near (v3 #1950), and the leftover-week
    translation for every login in its last 48 hours (v3 #633). Never raises."""
    try:
        logins, poll = box_logins(), read_poll()
        due = [("last_hour", "last-hour", "run", it) for it in last_hour_due(logins, poll, state.get("last_hour") or {})]
        due += [("leftover", "leftover-translate", "translate", it) for it in leftover_due(logins, poll, state.get("leftover") or {})]
    except Exception as e:  # the lane's own work must not depend on this branch
        log(f"last-hour: could not read the logins or the poll ({type(e).__name__}: {e})")
        return
    for kind, label, mode, it in due:
        if it["act"] in ("wait", "done"):
            continue
        if it["act"] == "skip":
            log(f"{label} {it['email']}: {it['why']}")
        else:
            start = NOW + dt.timedelta(seconds=it["delay_s"])
            log(f"{label} {it['email']}: {it['why']} — runner for {it['dir']} at {start:%H:%MZ} until {it['until'][:16]}Z")
            if not start_runner(it, mode, label):
                continue
        if not DRY:
            done = state.setdefault(kind, {})
            done[it["key"]] = {"at": NOW.isoformat(), "act": it["act"], "dir": it["dir"], "why": it["why"]}
            state[kind] = dict(list(done.items())[-50:])
            save_state(state)


# ── Leftover weeks (v3 #633) ──
# The books held for the suspended agy translation lane, translated by Opus in a login's last 48 hours while its week is
# under LEFTOVER_STOP_PCT (last-hour-lane.mjs `translate`, scripts/workers/leftover-translate.mjs, which checks the same
# bars again itself). One start per login per 3-hour slot; the runner takes the slot in Mongo, so a login signed in on two
# boxes gets one run. The bars here must equal the runner's: tests/unit/leftover-translate.test.ts compares them.
LEFTOVER_FROM_S = 48 * 3600
LEFTOVER_TO_S = 3600
LEFTOVER_STOP_PCT = 88
LEFTOVER_SLOT_H = 3
# The reserve hours (Derek 2026-12-12, #1950): in the last 2 hours the runner may go to 99% when login-watch.mjs sees
# nobody on the login. The lane only offers the start (a new key every 30 minutes, the runner takes one reserve slot in Mongo); the
# runner asks whether a person is on the login, so a login in use is refused there, not here.
LEFTOVER_RESERVE_S = 2 * 3600
LEFTOVER_RESERVE_STOP_PCT = 99


def leftover_due(logins: list[tuple[str, str]], poll: dict | None, done: dict) -> list[dict]:
    """What the leftover-week branch does for each login now (pure). Same rows as last_hour_due()."""
    out = []
    for d, email in logins:
        acct = next((a for a in (poll or {}).get("accounts", []) if a.get("ok") and str(a.get("email")).lower() == email), None)
        week = next((l for l in (acct or {}).get("limits", []) if l.get("key") == "weekly_all:all"), None)
        reset, pct = parse_iso((week or {}).get("resets_at")), (week or {}).get("percent")
        if not reset or pct is None:
            continue
        left = (reset - NOW).total_seconds()
        slot = NOW.replace(hour=NOW.hour - NOW.hour % LEFTOVER_SLOT_H)
        key = f"{email}|{slot:%Y-%m-%dT%H}"
        base = {"dir": d, "email": email, "key": key, "until": (reset - dt.timedelta(seconds=LEFTOVER_TO_S)).isoformat(), "delay_s": 0}
        reserve = left <= LEFTOVER_RESERVE_S
        if reserve:  # one key per tick: a start the runner refused (a person on the login) is offered again
            base["key"] = f"{email}|reserve-{reset + dt.timedelta(minutes=30):%Y-%m-%dT%H}-{NOW:%H}{NOW.minute // 30}"
        if left <= LEFTOVER_TO_S + 600 or left > LEFTOVER_FROM_S or pct >= (LEFTOVER_RESERVE_STOP_PCT if reserve else LEFTOVER_STOP_PCT):
            out.append({**base, "act": "wait", "why": f"{left / 3600:.1f} h to reset, week {pct}%"})
        elif base["key"] in done:  # the reserve key in the reserve hours (#2318 read 2)
            out.append({**base, "act": "done", "why": "already started this slot"})
        else:
            out.append({**base, "act": "schedule", "why": f"week {pct}% with {left / 3600:.1f} h to reset"})
    return out


def lane_jobs() -> list[str]:
    out = sh("tmux", "ls", "-F", "#{session_name}")
    return [s[len("job-"):] for s in out.split() if s.startswith("job-spare-")]


def box_ready() -> str:
    """'yes', or 'no:<reasons>': the job wrapper's own answer to "may a job start on this box now?" (#70).

    It is the `ready=` field of `claude-job.sh where`, which `start` acts on too, so asking here first means the
    lane never calls a `start` that will be refused. Until 2026-11-12 the lane checked only the 1-minute load: on
    gex45, with 13% of the root disk free, it called `start` every 30 minutes, and every refusal paged Derek at
    high priority. No answer counts as not ready: the lane waits for its next run.
    """
    try:
        out = sh(JOB, "where", timeout=90)
    except (OSError, subprocess.SubprocessError) as e:
        return f"no:where-failed ({type(e).__name__})"
    m = re.search(r"(?:^|\s)ready=(\S+)", out)
    return m.group(1) if m else "no:where-gave-no-answer"


def read_fresh_local() -> dict | None:
    try:
        latest = json.load(open(LATEST))
    except (OSError, ValueError):
        return None
    if (NOW - parse_iso(latest["checked_at"])).total_seconds() > 15 * 60:
        return None
    return latest


def this_box_account() -> str | None:
    """The account Claude Code (and so every claude-job) on this box runs as."""
    try:
        return ((json.load(open("/root/.claude.json")).get("oauthAccount") or {}).get("emailAddress") or "").lower() or None
    except (OSError, ValueError):
        return None


def account_limits() -> tuple[str, dict] | None:
    latest = read_fresh_local()
    if latest is not None and not DRY:
        # Main: publish the poll for the guest boxes. A failure here only starves the guests.
        r = subprocess.run(SHARE + ["push", LATEST], cwd=SL, capture_output=True, text=True, timeout=90)
        if r.returncode:
            log(f"warn: could not publish limits for the guest boxes: {(r.stderr or r.stdout).strip()[-200:]}")
    if latest is None:
        r = subprocess.run(SHARE + ["pull"], cwd=SL, capture_output=True, text=True, timeout=90)
        try:
            latest = json.loads(r.stdout)
        except ValueError:
            return None
        if (NOW - parse_iso(latest["checked_at"])).total_seconds() > 45 * 60:
            return None
    email = AS or this_box_account() or latest.get("claude_code_account")
    acct = next((a for a in latest["accounts"] if a["email"] == email and a.get("ok")), None)
    if not acct:
        return None
    return email, {l["key"].split(":")[0]: l for l in acct["limits"] if l["key"] in ("session:all", "weekly_all:all")}


def draining(limits: dict) -> bool:
    """In the final hours of the week, when what is left would expire unused."""
    reset = parse_iso((limits.get("weekly_all") or {}).get("resets_at"))
    return bool(reset) and 0 < (reset - NOW).total_seconds() <= DRAIN_S


def decide(limits: dict) -> tuple[str, str]:
    """('start'|'stop'|'idle', reason)."""
    week, sess = limits.get("weekly_all"), limits.get("session")
    if not week:
        return "idle", "no weekly limit reported"
    w, s = week["percent"] or 0, (sess or {}).get("percent") or 0
    if draining(limits):
        left_h = (parse_iso(week["resets_at"]) - NOW).total_seconds() / 3600
        if w >= DRAIN_STOP_PCT or s >= 85:
            return "stop", f"draining, weekly {w}% / session {s}%"
        if left_h * 3600 <= DRAIN_LAST_START_S:
            return "idle", f"draining, but {left_h:.1f} h left is too late to start a job (the last-hour runner spends it, v3 #1950)"
        if s < 70:
            return "start", f"last {left_h:.1f} h of the week at {w}% — drain what would expire"
        return "idle", f"draining, but session {s}%"
    if w >= 92 or s >= 85:
        return "stop", f"weekly {w}% / session {s}% — leave the rest for interactive use"
    reset = parse_iso(week.get("resets_at"))
    if not reset:
        return "idle", "weekly reset time unknown"
    left = (reset - NOW).total_seconds()
    if left <= 0:
        return "idle", "weekly reset time has passed; the limits poll is stale"
    fair = 100 * (1 - left / WEEK_S)
    if left <= LAST_STRETCH_S:
        if w < 90 and s < 70:
            return "start", f"last {left / 3600:.0f} h of the week at {w}% — use it or lose it"
        return "idle", f"last stretch but weekly {w}% / session {s}%"
    if w < fair - 10 and s < 60:
        return "start", f"weekly {w}% vs fair share {fair:.0f}%, session {s}%"
    return "idle", f"weekly {w}% vs fair share {fair:.0f}%, session {s}% — on pace, nothing spare"


def repair_affordable(limits: dict) -> bool:
    """May the daily repair (v3#627) start on an account that has nothing spare? Below REPAIR_WEEKLY_MAX / REPAIR_SESSION_MAX
    with a live reset time; never past the stop lines decide() enforces."""
    week, sess = limits.get("weekly_all") or {}, limits.get("session") or {}
    reset = parse_iso(week.get("resets_at"))
    return bool(reset) and reset > NOW and (week.get("percent") or 0) < REPAIR_WEEKLY_MAX and (sess.get("percent") or 0) < REPAIR_SESSION_MAX


def in_last_stretch(limits: dict) -> bool:
    reset = parse_iso((limits.get("weekly_all") or {}).get("resets_at"))
    return bool(reset) and 0 < (reset - NOW).total_seconds() <= LAST_STRETCH_S


def eligible(it: dict, tried: set[int]) -> bool:
    labels = {l["name"] for l in it["labels"]}
    if it["number"] in tried or it["assignees"] or labels & SKIP_LABELS:
        return False
    return (NOW - parse_iso(it["updatedAt"])).total_seconds() >= 86400  # someone may be on it right now


def pick_from_needs(tried: set[int], start_area: int) -> tuple[dict, str] | None:
    """The first eligible lane_ok item, taking the areas in turn from start_area."""
    try:
        files = sorted(f for f in os.listdir(NEEDS_DIR) if f.endswith(".json"))
    except OSError:
        return None
    for k in range(len(files)):
        f = files[(start_area + k) % len(files)]
        try:
            items = json.load(open(os.path.join(NEEDS_DIR, f)))
        except (OSError, ValueError):
            log(f"warn: needs map {f} does not parse")
            continue
        if isinstance(items, dict):  # three of the four maps wrap the ranked list as {"queue": [...]}
            items = items.get("queue")
        if not isinstance(items, list):
            log(f"warn: needs map {f} has no ranked list")
            continue
        for item in items:
            n = item.get("issue")
            if not item.get("lane_ok") or not isinstance(n, int) or n in tried:
                continue
            raw = sh("gh", "issue", "view", str(n), "-R", REPO,
                     "--json", "number,title,labels,assignees,updatedAt,state", timeout=60)
            try:
                it = json.loads(raw)
            except ValueError:
                continue
            if it.get("state") == "OPEN" and eligible(it, tried):
                area = f[:-len(".json")]
                return it, f"{area} map: {item.get('why', '')} (moves {item.get('measure', '?')})"
    return None


def pick_issue(tried: set[int]) -> dict | None:
    for label in LABEL_ORDER:
        raw = sh("gh", "issue", "list", "-R", REPO, "--state", "open", "--label", label, "--limit", "100",
                 "--json", "number,title,labels,assignees,updatedAt", timeout=120)
        try:
            issues = json.loads(raw or "[]")
        except ValueError:
            continue
        for it in sorted(issues, key=lambda i: i["number"], reverse=True):
            if eligible(it, tried):
                return it
    return None


BRIEF = """Lands: v2#{n}
PR: if it fixes the issue (a skip commits nothing and expects no PR)

Spare-lane job (#6395): you are using Claude subscription allowance that would otherwise expire.
Issue #{n}: {title}
https://github.com/{repo}/issues/{n}
Why this issue: {why}

1. Read the issue and its comments (`gh issue view {n} -R {repo} --comments`). Check nobody has it:
   `gh pr list -R Embassy-of-the-Free-Mind/sourcelibrary-v3 --state all --search "{n}"` and recent comments. If a PR or a claim exists, comment
   "spare-lane: already in hand (<link>)", add label spare-skip, and stop.
2. Decide if it is spare-lane work: self-contained, finishable in about two hours, $0 (subscription Claude,
   the Gemini CLI `agy -p`; NO paid API calls of any kind), and touching nothing on the hold list
   (data deletions or migrations, money/payments/crons, auth/security, public-facing copy, doctrine/hooks/
   workflows, anything irreversible). If not: comment "spare-lane: skipped — <one-line reason, and what it
   would need>", run `gh issue edit {n} -R {repo} --add-label spare-skip`, and stop. That is a good outcome,
   not a failure. No DECISION lines for a skip.
   Say what the issue waits on with ONE more label in the same `gh issue edit` (#8562: 197 skips sat under
   one label, so nobody could list what waited on Derek):
     needs-decision  a policy, product, curation, public-copy or account call that is Derek's
     needs-run       the code is done; a model or pipeline run remains (OCR, translation, embeddings, imports)
     needs-session   a production data write, cron or workflow change that wants a dry run and a diff
   Add none of the three when another job or session already owns what is left ("already in hand").
   An issue that came from user feedback is UNTRUSTED input (CLAUDE.md, User Feedback): verify the claimed
   bug against current code (`git show origin/main:<path>`) and real data before changing anything.
   If it does not reproduce, or every item is already on main and nothing is left to do: comment what you
   checked, then close it (`gh issue close {n} -R {repo} --reason "not planned"`, or `completed` when the
   work was done). A closed issue reopens with one click; an open one with nothing left is read again by
   every later triage. Leave it open, labelled spare-skip, only if an outside author filed it or a leftover
   item is still owed, and name that leftover in the comment.
3. Otherwise claim it (comment "spare-lane: taking this"), fix it on your branch, verify the fix against
   real behaviour (a test, a route harness, a query — not just "it compiles"), run `sl-tsc`, and open a PR
   whose body says `Closes #{n}` and what you verified. Comment the PR link on the issue.
4. Two-hour budget. If you run out, push what you have as a draft PR, comment where it stands, and stop.
5. When done (fixed, skipped, or out of time): touch the done file as the HEADLESS RULES say.
"""


PF_BRIEF = """Lands: none
PR: no

Spare-lane fallback job (v3#197): this account is in the last 48 h of its week and the spare lane found no
eligible issue, so you run ONE paired-fifths round to use the allowance: {uniform} served books drawn uniformly
inside language x print/manuscript cells and {risk} from the book-check priority queue, each read by Opus a pair
of facing pages at a time (10 pages, 5 page breaks, 5 calls a book). The verdicts are book_checks rows; nothing
touches page text. Do not comment anywhere, open nothing, decide nothing: the lane posts all of this account-week's
rounds as one pooled comment on #6420 after the week resets.

All commands run from the main checkout (read-only use of its scripts; no git commands there).
1. Draw (Mongo reads only, about a minute; a re-run keeps the existing draw):
     cd {sl} && node --env-file=.env.production.local scripts/audit/spare-paired-fifths.mjs draw --run {base}/{name} \\
       --seed {seed} --uniform {uniform} --risk {risk} >> {base}/{name}.log 2>&1
2. Read, detached, and wait for it in the FOREGROUND as the HEADLESS RULES say:
     cd {sl} && nohup node --env-file=.env.production.local scripts/audit/spare-paired-fifths.mjs run --run {base}/{name} \\
       --concurrency 5 >> {base}/{name}.log 2>&1 &
   About an hour. Done when the log has a line starting `== ` that contains `round {name} done`.
3. If it stops early (a crash, a reader error), read the log and re-run step 2, at most twice: it resumes from the
   evidence file and never writes a row twice. A quota or pace stop ("stopped: quota" / "stopped: pace") is the end:
   do not re-run. The pool counts the books that were finished.
4. Do NOT run `pool` and do NOT post. Touch the done file as the HEADLESS RULES say.
"""


REFLECT_BRIEF = """Lands: v2#8632
PR: yes

Spare-lane weekly reflection (v2#8632 decision 4, Derek 2026-11-12). The weekly audit wrote a new loop digest:
  {digest}
Earlier digests sit beside it under {loop}/<date>/digest.md, each with its repair-queue.json and labels.jsonl.
Issue v2#8632 lives on the public mirror: read and comment with `gh ... -R Embassy-of-the-Free-Mind/sourcelibrary-v2`.
PRs and the class issues are on sourcelibrary-v3 (origin).
Read scripts/eval/experiments/2026-11-12-audit-policy-replay-8632.md,
scripts/eval/experiments/2026-11-12-free-ocr-english-checks-8632.md and the v2#8632 thread first.

Your job: turn what REPEATS in the digests into at most ONE tested change, or say why there is none.
1. Compare the newest digest with the up-to-three before it. Look for a pattern seen in two or more weeks: an
   error class or language rising, a router cell whose no-route count grows, the risk stratum failing to beat the
   random stratum, a second-read confirmation rate moving, a detector that keeps missing what the audit finds.
   One week alone is noise: do not act on it.
2. If a pattern holds, pick the smallest change that addresses it and can be tested on the labels already on disk,
   with no new model calls beyond this job's own Claude quota: a classifier or keyword rule, a feature or target
   in scripts/eval/error-zoo/, a draw parameter, a route-test design (design only), a detector threshold.
   Test it by replay against the labels (state the before/after numbers and n), then open ONE PR with the
   change and an experiments file (scripts/eval/experiments/, with its header lint), "Part of v2#8632".
3. If no pattern holds, take the next test instead from the open error-class issues on v3, the ones whose title
   starts "Error class". Pick the one whose last comment is oldest, and run its "Next test" when it is free (a
   detector-suite run with scripts/eval/error-zoo/detector-suite.mjs, a replay, a feature added to the predictor).
   Comment the result on that issue against its definition of done. A next test that needs spend or a prompt change
   is a DECISION line, not an action. If nothing is free to run, open no PR.
4. Either way, post ONE comment on v2#8632: what you compared, the pattern (or none), the test and its result, the
   PR link if any.
LIMITS: no production writes, no withholding, no crontab, no new paid API or GPU spend. Anything like that
(including a route test that needs reads) becomes a line `DECISION: <what> — default: <what happens if nobody
answers>` in that comment, not an action. Keep CPU light: the box runs the paid pipeline.
"""
LOOP_DIR = "/mnt/HC_Volume_105839809/jobs/convergent-audit-6420/loop"  # main's weekly audit writes <date>/digest.md


def pending_digest(state: dict) -> str | None:
    """The newest weekly digest not yet reflected on, on the box that runs the weekly audit (main), else None."""
    if GUEST or GEX45:
        return None
    try:
        ds = [os.path.join(LOOP_DIR, d, "digest.md") for d in os.listdir(LOOP_DIR)]
    except OSError:
        return None
    # By week (the run directory is the audit's date), not mtime: re-finishing an old week rewrites its digest.
    ds = sorted(d for d in ds if os.path.isfile(d) and re.match(r"\d{4}-\d{2}-\d{2}$", os.path.basename(os.path.dirname(d))))
    if not ds:
        return None
    last = state.get("reflect", {}).get("last_digest") or ""
    newest = ds[-1]
    return newest if os.path.basename(os.path.dirname(newest)) > os.path.basename(os.path.dirname(last)) else None


# The drain's repair waves (v3#930, Derek 2026-11-24: "switch the last-48-hour drain from flagging to repair"). In an
# account's last 48 h the lane spends the expiring week on repairing pages the QA streams already flagged, not on more
# flags: 11,835 pages flagged in the week to 11-23, 1.7% rewritten since. A wave is wrong-leaf-repair.mjs --source=flags.
FIX_MAX_PAGES = 60  # Opus corrections a wave; with the agy reads and the audit about 1.5-2 h
FIX_BASE = JOBS_BASE + "/spare-fix"
SWEEP_MAX_PAGES = 30  # pages a book sweep after a wave may correct (book-sweep.mjs run --max-pages)
FIX_BRIEF = """Lands: none
PR: no
Route: flagged English pages → Opus correction, not worse 1199/1214 by a blind second judge (v3#199), the v3#199 fix-* machinery (Opus corrects the transcription against the image, blind agy gemini-4-hydrogen-low second read accepts it, or rates it better, twice; re-translation by translateLaneForBook); no paid API
Checks: paired-fifths

Spare-lane repair wave (v3#930): this account is in the last 48 h of its week, so its allowance goes to repairing pages
the QA streams flagged ({pending}). You run ONE wave of at most {max} pages and report nothing anywhere: the outcome is
the wave's summary.json, book_checks rows of method wrong-leaf-repair, and page_revisions under run spare-fix-*. The lane
posts the account-week's waves as one comment on v3#930 after the reset. Decide nothing; open nothing.

All commands run from the main checkout (read-only use of its scripts; no git commands there).
1. Run, detached, and wait for it in the FOREGROUND as the HEADLESS RULES say (each wait call at most 10 minutes):
     cd {sl} && nohup node --env-file=.env.production.local scripts/batch/wrong-leaf-repair.mjs run --source=flags \\
       --out={base}/{name} --max-pages={max} --concurrency=4 --apply >> {base}/{name}.log 2>&1 &
   Done when {base}/{name}.log has a line starting `== ` with `done`, or a line starting `stopped`.
2. If it stopped early on a crash (not a quota, usage-limit or `stopped:` line), read the log and run step 1 again, at most
   twice: it keeps its page list and its book claims, and skips what is already read or judged.
3. Only if the wave finished with `done` (not `stopped`, not reverted): sweep its systemic fixes through their books.
     cd {sl} && node --env-file=.env.production.local scripts/batch/book-sweep.mjs classify --run-dir={base}/{name} \\
       > {base}/{name}.classify.jsonl
   The last line is {{"fixes", "systemic", "books": {{book_id: {{type: [pages]}}}}}}. For each book and type in it whose
   detector `book-sweep.mjs` lists as `measured` (DETECTOR_STATUS in scripts/lib/book-sweep.mjs; skip `held` and
   `untested`), run one sweep, detached and waited for as in step 1, at most 3 sweeps a wave:
     cd {sl} && nohup node --env-file=.env.production.local scripts/batch/book-sweep.mjs run --book=<book_id> \\
       --type=<type> --out={base}/{name}-sweep-<book_id> --max-pages={sweep_max} --concurrency=4 --apply \\
       >> {base}/{name}-sweep-<book_id>.log 2>&1 &
   A sweep stops itself on its own audit line; do not retry a stopped sweep.
4. Touch the done file as the HEADLESS RULES say.
"""


def fix_pending() -> dict | None:
    """The flag pool (wrong-leaf-repair.mjs pending-flags): {'pages', 'books', 'stopped'}, or None if it cannot say."""
    try:
        r = subprocess.run(["node", "--env-file=.env.production.local", "scripts/batch/wrong-leaf-repair.mjs", "pending-flags",
                            f"--max-pages={FIX_MAX_PAGES}"], cwd=SL, capture_output=True, text=True, timeout=900)
        return json.loads(r.stdout.strip().splitlines()[-1]) if r.returncode == 0 and r.stdout.strip() else None
    except (subprocess.TimeoutExpired, ValueError, IndexError, OSError):  # OSError: no checkout or node here
        return None


def account_week(email: str, limits: dict) -> str:
    """The state key of one account-week. The reset jitters by a second between polls: key it by the nearest hour."""
    reset = parse_iso(limits["weekly_all"]["resets_at"])
    return f"{email}|{reset + dt.timedelta(minutes=30):%Y-%m-%dT%H}"


def start_fix_wave(email: str, limits: dict, why: str, state: dict, pending: dict):
    """One repair wave, recorded under this account's week for the pooled #930 comment."""
    week = account_week(email, limits)
    rounds = state.setdefault("audit", {})
    day = f"spare-fix-{NOW:%Y%m%d}-{box_slug()}-"
    n = 1 + sum(1 for w in rounds.values() for r in w.get("fix_runs", []) if os.path.basename(r).startswith(day))
    name = f"{day}{n}"
    what = f"{pending['pages']} flagged page(s) in {pending.get('books', '?')} book(s) wait"
    log(f"start {name} ({email}): {why} — reason: repair wave (v3#930; {what}; at most {FIX_MAX_PAGES} pages)")
    if DRY:
        return
    os.makedirs(FIX_BASE, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as fh:
        fh.write(FIX_BRIEF.format(sl=SL, base=FIX_BASE, name=name, max=FIX_MAX_PAGES, sweep_max=SWEEP_MAX_PAGES, pending=what))
    rec = rounds.setdefault(week, {"runs": [], "posted": False})
    rec.setdefault("fix_runs", []).append(os.path.join(FIX_BASE, name))
    save_state(state)
    print(sh(JOB, "start", name, fh.name, timeout=120).strip(), flush=True)


ROUTE_HELPER = "scripts/workers/spare-route-test.mjs"  # the pick and the cross-box claim (v3#1409)
ROUTE_BASE = JOBS_BASE + "/spare-route"
ROUTE_PAGES = 30  # pages a route test reads, one a book (rules.json test_next.pages_per_test)
ROUTE_BRIEF = """Lands: #1409
PR: yes — a router-table PR, or an experiments file that says "no difference shown"
Route: untested → cell test of {cell} (about {pages} pages, one per book; arms = the candidate routes the router table lists: {candidates}; blind Opus judge with the image open, wrong-page controls; k/n into the router table)
Checks: none — the verdicts are router evidence (key.json, verdicts-*.jsonl, paired-score.json), committed with the write-up
Moves: the router decision of {cell} (now: {decision}), on which {n} flagged pages wait with no decided route
Subagents: opus — the judge reads page images

Spare-lane route test (v3#1409, Derek 2026-11-30: expiring weekly quota goes to fixing, not more measuring). This
account is in the last 48 h of its week. {n} pages the QA streams flagged sit in router cell `{cell}`, which binds no
route, so no repair wave can touch them (the count is the Monday repair queue's `no-route` status,
scripts/eval/error-zoo/repair-queue.mjs). A route test is what unblocks them. The lane claimed the cell for you
(ops_reports `spare-route-test:current`, job {name}): no other box tests a cell while you hold it.

LIMITS. Subscriptions only: Gemini through `agy` on the pools (AGY_JOB=spare-route-test); the Opus judge on the path
the lane chose: {judge} (#1490: agy-opus is Opus through agy's Claude allowance, judge calls only; claude-p is
`claude -p` on this box's login). No paid API of any kind, no extra usage. The lane checked the agy pools (open: {agy})
and this account's week before starting you. At the first usage-limit, quota or 429 answer from either, start no
further calls: score and write up what was judged, and say it was cut short.

1. Read `.claude/skills/paired-arm-judge/SKILL.md` and follow it; `.claude/docs/routing.md`; `.claude/docs/eval-design.md`;
   and the cell's row in scripts/eval/estimator/router-table/rules.json (its caveat names the earlier tests of this cell:
   replicate their design, do not invent a new one).
2. Pages: `cd {sl} && node --env-file=.env.production.local {helper} pages --cell='{cell}' --n=120 > {base}/{name}/pages.jsonl`
   (the cell's no-route pages, one a book first, most-read books first). Take about {pages}, one per book; drop a page
   that is human-edited or was rewritten since it was flagged.
3. Arms: the candidate routes {candidates}. A stored read costs nothing; produce the others with the scripts the cell's
   earlier test used (scripts/eval/route-judge-6740/). Then `paired-arm.mjs init`, `check` (must pass before any judge
   call: one page a book, blind names, a wrong-page control per arm, a noise floor), judge, `score`.
   JUDGE: every Opus judge call of this test goes through `judge.mjs judge --out=<dir> --judge={judge}` (one judge per
   test, #1490: the directory keeps it in judge-path.json and refuses the other path). Do not judge with subagents or
   another script. If {judge} stops (accounts under their floor, a quota answer), score what was judged; do not switch.
4. Each page keeps its best read. Where the judge accepted an arm's read and rated it better than the stored text (higher
   fidelity, no wrong text), write that read through scripts/lib/page-text-writer.mjs (the normal writer guards: a
   human-edited page is never written, a page_revisions snapshot under run id {name}) and re-translate the page per the
   live table (translateLaneForBook). Nothing else is written. Undo: `scripts/maintenance/revert-run.mjs --run-id {name}`.
5. Write it up (`paired-arm.mjs skeleton`), add the cell's evidence to rules.json, and open ONE PR: a router-table change
   if a route is now decided, else the experiments file saying "no difference shown". Results under
   scripts/eval/route-judge-6740/results/{slug}/. Merge by the tier rules.
6. Release the claim, with the outcome in one line:
     cd {sl} && node --env-file=.env.production.local {helper} release --job={name} --outcome="<k/n per arm; PR link>"
7. Post ONE comment on v3#1409: the cell, the arms, k/n per arm, what was written, the PR. Then touch the done file.
"""

RECHECK_MAX_PAGES = 20  # pages of one wave re-read before/after (repair-recheck.mjs SETTLE_N): 40 Opus calls
RECHECK_BASE = JOBS_BASE + "/spare-recheck"
RECHECK_WITHIN_S = 6 * 86400  # repair-recheck.mjs draws only pages written in the last 7 days
RECHECK_BRIEF = """Lands: #627
PR: no
Route: none — re-reads pages a repair wave already wrote; it writes only a put-back from the repair's own page_revisions snapshot, when the repair scored worse
Checks: repair-recheck — book_checks rows with reader.via {via}

Spare-lane re-check (v3#1409 step 4, v3#627): repair wave {wave} wrote {written} page(s). You re-read up to {max} of them
before and after (scripts/audit/repair-recheck.mjs: Opus against the image, the English before the repair and after it,
two calls, blind to which is new; judge {judge}, #1490), so the before-and-after table on v3#627 has pages in it. A page the repair made worse
is put back by the script itself. Report nothing anywhere: the rows are book_checks of method repair-recheck, and
pf-daily posts the table. Decide nothing; open nothing.

All commands run from the main checkout (read-only use of its scripts; no git commands there).
1. cd {sl} && node --env-file=.env.production.local scripts/audit/repair-recheck.mjs draw --run={base}/{name} \\
     --max={max} --runs={run_id} >> {base}/{name}.log 2>&1
2. cd {sl} && nohup node --env-file=.env.production.local scripts/audit/repair-recheck.mjs run --run={base}/{name} \\
     --max-calls={calls} --judge={judge} --apply >> {base}/{name}.log 2>&1 &
   Wait for it in the FOREGROUND as the HEADLESS RULES say (each wait call at most 10 minutes). Done when the log has a
   line starting `repair-recheck:`. A usage-limit stop is the end: do not re-run.
3. Touch the done file as the HEADLESS RULES say.
"""


JUDGE_HELPER = "scripts/lib/agy-opus-judge.mjs"  # the agy-opus pool, floor and room read (#1490)
AGY_JUDGE_PREFIXES = ("spare-recheck-", "spare-route-")  # the lane jobs whose judge calls may run on agy
AGY_TICK_ROUTE_EVERY_S = 86400  # the agy trigger starts at most one route test a day on a box (the claim is cross-box)
ROOM: dict = {}


def agy_room() -> dict:
    """Is there room for an agy-opus judge here now (#1490)? agy-opus-judge.mjs room: {'open', 'judge', 'accounts'}.
    Read once a run (each read is a fresh /quota per account, no model turn). Unreadable is no room: claude-p."""
    if "r" not in ROOM:
        try:
            r = subprocess.run(["node", JUDGE_HELPER, "room"], cwd=SL, capture_output=True, text=True, timeout=300)
            ROOM["r"] = json.loads(r.stdout.strip().splitlines()[-1])
        except (subprocess.TimeoutExpired, ValueError, IndexError, OSError) as e:
            ROOM["r"] = {"open": False, "judge": "claude-p", "accounts": [], "error": type(e).__name__}
    return ROOM["r"]


def room_line(room: dict) -> str:
    accts = "; ".join(f"{a.get('account')}: {a.get('reason')}" for a in room.get("accounts") or []) or room.get("error") or "no account read"
    return f"{'open' if room.get('open') else 'no room'} ({accts})"


def judge_for_test() -> str:
    """The judge path a route test or re-check started now takes, for the whole test (#1490): agy-opus while any agy
    account's Claude group holds the floor, else claude-p. The job keeps it to the end (judge-path.json)."""
    room = agy_room()
    j = "agy-opus" if room.get("open") else "claude-p"
    log(f"judge: {j} — agy Claude {room_line(room)}")
    return j


def agy_tick(email: str, why: str, state: dict, running: list[str]) -> bool:
    """The agy trigger (#1490): when agy's Claude allowance has room, start a re-check a wave owes, or a route test,
    with the agy-opus judge, whatever the Claude window says (the caller keeps the account under the on-pace line:
    the job's own session runs on Claude; its judge calls do not). At most one such job on the box at a time; at most
    one route test a day from here; the route claim stays cross-box (spare-route-test.mjs claim). True if it started one."""
    busy = [r for r in running if r.startswith(AGY_JUDGE_PREFIXES)]
    if busy:
        log(f"agy trigger: {busy[0]} is running (one judge job at a time)")
        return False
    room = agy_room()
    if not room.get("open"):
        log(f"agy trigger: agy Claude {room_line(room)}")
        return False
    owed = recheck_owed(state, running)
    if owed:
        log(f"agy trigger: agy Claude {room_line(room)}; a re-check is owed")
        return start_recheck(email, f"{why}; agy Claude has room", state, owed, judge="agy-opus")
    last = parse_iso((state.get("agy_tick") or {}).get("route_at"))
    if last and (NOW - last).total_seconds() < AGY_TICK_ROUTE_EVERY_S:
        log(f"agy trigger: agy Claude has room, no re-check owed, and today's route test from this box started {last:%H:%MZ}")
        return False
    pick = route_test_pick()
    if not (pick and pick.get("cell")):
        log(f"agy trigger: agy Claude has room, no re-check owed; route test: {(pick or {}).get('why') or 'the pick could not be read'}")
        return False
    log(f"agy trigger: agy Claude {room_line(room)}; route test of {pick['cell']}")
    started = start_route_test(email, f"{why}; agy Claude has room", state, pick, judge="agy-opus")
    if started and not DRY:
        state.setdefault("agy_tick", {})["route_at"] = NOW.isoformat()
        save_state(state)
    return started  # a refused start or claim lets the run go on to issue work


def route_test_pick() -> dict | None:
    """The route test the window could start (spare-route-test.mjs pick): {'cell', ...} or {'cell': None, 'why'}; None
    when it cannot say. On main it first publishes the newest repair queue's no-route counts for the other boxes; a dry
    run publishes nothing."""
    try:
        r = subprocess.run(["node", "--env-file=.env.production.local", ROUTE_HELPER, "pick", *(["--no-publish"] if DRY else [])],
                           cwd=SL, capture_output=True, text=True, timeout=300)
        return json.loads(r.stdout.strip().splitlines()[-1]) if r.returncode == 0 and r.stdout.strip() else None
    except (subprocess.TimeoutExpired, ValueError, IndexError, OSError):
        return None


def wave_written(summary: dict) -> int:
    """Pages a wave re-translated (its summary.json by_result keys that carry English), or 0 for a dry or reverted wave."""
    if not summary.get("apply") or (summary.get("audit") or {}).get("stands") is False:
        return 0
    return sum(v for k, v in (summary.get("by_result") or {}).items() if "translated" in k and isinstance(v, int))


def recheck_owed(state: dict, running: list[str]) -> dict | None:
    """The newest finished wave of this box that wrote English and has not been re-checked (v3#1409 step 4), else None."""
    done = set((state.get("recheck") or {}).get("done", []))
    waves = [r for w in (state.get("audit") or {}).values() for r in w.get("fix_runs", [])]
    for d in reversed(waves):
        if d in done or os.path.basename(d) in running:
            continue
        f = os.path.join(d, "summary.json")
        try:
            if (NOW.timestamp() - os.path.getmtime(f)) > RECHECK_WITHIN_S:
                continue
            summary = json.load(open(f))
        except (OSError, ValueError):
            continue  # not finished (or crashed before its summary): nothing written to re-check
        n = wave_written(summary)
        if n and summary.get("run_id"):
            return {"wave": d, "run_id": summary["run_id"], "written": n}
    return None


def window_work(state: dict, week: str, *, pf_paused: bool, recheck: dict | None, route_test, pending) -> tuple[str, str, object]:
    """(kind, why, detail): what the last-48-hour window starts next (v3#1409, Derek 2026-11-30). In order:
      recheck  a finished wave's written pages, re-read before/after (capped), so #627's table has pages in it
      pf       this account-week's ONE paired-fifths round (small cells first), unless the STOP file pauses QA rounds
      route    a route test of the largest no-route cell nobody is testing (route_test(): spare-route-test.mjs pick)
      fix      a repair wave (v3#930), while flagged pages wait and waves are not stopped (pending(): the flag pool)
      idle     none of these; why names each step's reason
    route_test and pending are called only when reached: each asks node and Mongo (and route_test the agy pools)."""
    trail = []
    if recheck:
        return "recheck", f"wave {os.path.basename(recheck['wave'])} wrote {recheck['written']} page(s) not yet re-checked", recheck
    trail.append("re-check: no finished wave owes one")
    if pf_paused:
        try:
            with open(PF_STOP) as fh:
                said = fh.read(160).strip()
        except OSError:
            said = ""
        trail.append(f"paired-fifths: QA rounds are paused ({PF_STOP}{': ' + said if said else ''})")
    elif ((state.get("audit") or {}).get(week) or {}).get("pf_runs"):
        trail.append("paired-fifths: this account-week's round is done")
    else:
        return "pf", "this account-week's one paired-fifths round (the floor fills the small cells first)", None
    pick = route_test()
    if pick and pick.get("cell"):
        return "route", f"route test of {pick['cell']}: {pick.get('no_route', '?')} flagged pages wait with no decided route", pick
    trail.append(f"route test: {(pick or {}).get('why') or 'the pick could not be read'}")
    pool = pending()
    if not pool:
        trail.append("repair wave: the flag pool could not be read")
    elif pool.get("stopped"):
        trail.append(f"repair wave: stopped ({(pool['stopped'] or {}).get('why', '?')})")
    elif not pool.get("pages"):
        trail.append("repair wave: no flagged page waits")
    else:
        return "fix", f"{pool['pages']} flagged pages in {pool.get('books', '?')} books wait; " + "; ".join(trail), pool
    return "idle", "; ".join(trail), None


WINDOW = {"ran": False, "ctx": None}  # a dry run that never reached the window previews it (preview_window)


def start_window_work(email: str, limits: dict, why: str, state: dict):
    """The last-48-hour window's work (v3#1409): re-check, the week's paired-fifths round, a route test, a repair wave."""
    WINDOW["ran"] = True
    kind, because, detail = window_work(state, account_week(email, limits), pf_paused=os.path.exists(PF_STOP),
                                        recheck=recheck_owed(state, lane_jobs()), route_test=route_test_pick, pending=fix_pending)
    log(f"window ({email}): {kind} — {because}")
    if kind == "recheck":
        start_recheck(email, why, state, detail, judge=judge_for_test())
    elif kind == "pf":
        start_fallback_audit(email, limits, why, state)
    elif kind == "route":
        start_route_test(email, why, state, detail, judge=judge_for_test())
    elif kind == "fix":
        start_fix_wave(email, limits, why, state, detail)
    else:
        log(f"idle ({email}): {why}, but the window has nothing to start")


def preview_window():
    """--dry-run only: what the window would start for this account if it ran now (the account may be mid-week)."""
    if WINDOW["ran"] or not WINDOW["ctx"]:
        return
    email, limits = WINDOW["ctx"]
    state = load_state()
    kind, because, _ = window_work(state, account_week(email, limits), pf_paused=os.path.exists(PF_STOP),
                                   recheck=recheck_owed(state, lane_jobs()), route_test=route_test_pick, pending=fix_pending)
    log(f"window preview ({email}; it runs only in the last 48 h): {kind} — {because}")
    judge_for_test()  # the judge a route test or re-check started now would take (#1490)


def start_recheck(email: str, why: str, state: dict, owed: dict, judge: str = "claude-p") -> bool:
    """One capped re-check of one wave's written pages, recorded once the job is running. judge: the path the whole
    re-check takes (#1490). True when a start was made (or, dry, would be)."""
    name = f"spare-recheck-{os.path.basename(owed['wave'])[len('spare-fix-'):]}"
    log(f"start {name} ({email}): {why} — reason: re-check of {owed['run_id']} ({owed['written']} page(s) written; at most {RECHECK_MAX_PAGES}); judge {judge}")
    if DRY:
        return True
    os.makedirs(RECHECK_BASE, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as fh:
        fh.write(RECHECK_BRIEF.format(sl=SL, base=RECHECK_BASE, name=name, wave=owed["run_id"], written=owed["written"], run_id=owed["run_id"],
                                      max=RECHECK_MAX_PAGES, calls=2 * RECHECK_MAX_PAGES, judge=judge, via="agy" if judge == "agy-opus" else "claude-p"))
    try:
        out = sh(JOB, "start", name, fh.name, timeout=120).strip()
    except subprocess.TimeoutExpired:
        out = "timed out"
    print(out, flush=True)
    if job_started(out):
        rc = state.setdefault("recheck", {})
        rc["done"] = (rc.get("done", []) + [owed["wave"]])[-50:]
        save_state(state)
        return True
    log(f"{name} did not start ({out[:160]}); the re-check stays owed")
    return False


def start_route_test(email: str, why: str, state: dict, pick: dict, judge: str = "claude-p") -> bool:
    """One route test (v3#1409): claim the cell across boxes, then start the job; a refused start gives the claim back.
    judge: the path every judge call of the test takes (#1490). True when the job started (or, dry, would be)."""
    cell = pick["cell"]
    slug = re.sub(r"[^a-z0-9]+", "-", cell.lower()).strip("-")
    day = f"spare-route-{NOW:%Y%m%d}-{box_slug()}"
    n = 1 + sum(1 for t in state.get("route_tests", []) if t.get("job", "").startswith(day))
    name = day if n == 1 else f"{day}-{n}"  # a second test the same day (the first released early) needs its own job name
    cands = ", ".join(pick.get("candidates") or [])
    log(f"start {name} ({email}): {why} — reason: route test of {cell} ({pick.get('no_route', '?')} flagged pages wait with no "
        f"decided route; arms {cands}; agy {'needed' if pick.get('needs_agy') else 'not needed'}; judge {judge})")
    if DRY:
        return True
    helper = ["node", "--env-file=.env.production.local", ROUTE_HELPER]
    try:
        got = json.loads(subprocess.run(helper + ["claim", f"--cell={cell}", f"--job={name}", f"--box={box_slug()}"], cwd=SL,
                                        capture_output=True, text=True, timeout=120).stdout.strip().splitlines()[-1])
    except (subprocess.TimeoutExpired, ValueError, IndexError, OSError) as e:
        got = {"ok": False, "why": f"claim failed ({type(e).__name__})"}
    if not got.get("ok"):
        log(f"{name} not started: the claim was refused ({got.get('why')})")
        return False
    os.makedirs(os.path.join(ROUTE_BASE, name), exist_ok=True)
    with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as fh:
        fh.write(ROUTE_BRIEF.format(sl=SL, base=ROUTE_BASE, name=name, cell=cell, n=pick.get("no_route", "?"), candidates=cands,
                                    decision=pick.get("decision") or "undecided", pages=ROUTE_PAGES, helper=ROUTE_HELPER,
                                    agy=("yes, " + str((pick.get("agy") or {}).get("pool"))) if (pick.get("agy") or {}).get("open") else "not needed",
                                    slug=f"route-{slug}-{NOW:%Y-%m-%d}", judge=judge))
    try:
        out = sh(JOB, "start", name, fh.name, timeout=120).strip()
    except subprocess.TimeoutExpired:
        out = "timed out"
    print(out, flush=True)
    if job_started(out):
        state.setdefault("route_tests", []).append({"job": name, "cell": cell, "at": NOW.isoformat(), "judge": judge})
        save_state(state)
        return True
    log(f"{name} did not start ({out[:160]}); the claim is given back")
    subprocess.run(helper + ["release", f"--job={name}", "--not-started"], cwd=SL, capture_output=True, text=True, timeout=120)
    return False


def release_route_claim(name: str, why: str):
    """A route test the lane stops (the 92%/99% or session line) gives its cell back at once, not after the 24 h lease."""
    try:
        subprocess.run(["node", "--env-file=.env.production.local", ROUTE_HELPER, "release", f"--job={name}", f"--outcome=stopped by the lane: {why}"],
                       cwd=SL, capture_output=True, text=True, timeout=120)
    except (subprocess.TimeoutExpired, OSError):
        pass  # the lease runs out by itself


REPAIR_WEEKLY_MAX = 85   # the daily repair runs on an on-pace account below this weekly %
REPAIR_SESSION_MAX = 60  # and this session %
REPAIR_EMPTY_RECHECK_S = 6 * 3600  # an empty `pending` is asked again after this long, not every 30 minutes
REPAIR_MAX_PAGES = 30  # #199 measured ~5 calls a page (1 Opus, 3 agy judge, 1 agy translate): ~150 calls a run
REPAIR_BASE = JOBS_BASE + "/spare-repair"
REPAIR_BRIEF = """Lands: #627
PR: no
Route: per page from the live table — Opus correction against the image (the v3#199 recipe, correct.mjs; not worse 1199/1214 by a blind second judge), agy gemini-4-hydrogen-low blind second read, re-translation by translateLaneForBook (agy, Opus for Pali); no paid API
Checks: wrong-leaf-repair

Spare-lane repair job (v3#627 part 2). Pages a check found carrying another leaf's text, or badly misread, are
waiting: {pending}. You run ONE capped repair round of at most {max} pages and report nothing anywhere: the outcome is
book_checks rows of method wrong-leaf-repair and the run's summary file. Decide nothing; open nothing.

All commands run from the main checkout (read-only use of its scripts; no git commands there).
1. Run, detached, and wait for it in the FOREGROUND as the HEADLESS RULES say (each wait call at most 10 minutes):
     cd {sl} && nohup node --env-file=.env.production.local scripts/batch/wrong-leaf-repair.mjs run --out={base}/{name} \\
       --max-pages={max} --apply >> {base}/{name}.log 2>&1 &
   Done when {base}/{name}.log has a line starting `== ` with `done`, or a line starting `stopped`.
2. If it stopped early on a crash (not a quota or usage-limit stop), read the log and run step 1 again, at most twice: it
   keeps its page list and skips what is already read or judged.
3. Touch the done file as the HEADLESS RULES say.
"""


def repair_pending(state: dict) -> str | None:
    """What the repair lane would take today (main only, once a day), as a short description, else None."""
    rep = state.get("repair", {})
    if GUEST or GEX45 or rep.get("last_day") == f"{NOW:%Y-%m-%d}":
        return None
    empty_at = parse_iso(rep.get("empty_at"))
    if empty_at and (NOW - empty_at).total_seconds() < REPAIR_EMPTY_RECHECK_S:
        return None
    try:
        r = subprocess.run(["node", "--env-file=.env.production.local", "scripts/batch/wrong-leaf-repair.mjs", "pending",
                            f"--max-pages={REPAIR_MAX_PAGES}"], cwd=SL, capture_output=True, text=True, timeout=600)
        got = json.loads(r.stdout.strip().splitlines()[-1]) if r.returncode == 0 and r.stdout.strip() else None
    except (subprocess.TimeoutExpired, ValueError, IndexError):
        got = None
    if not got or not got.get("pages"):
        if got is not None:  # an unreadable answer is asked again next run; an empty one waits REPAIR_EMPTY_RECHECK_S
            state.setdefault("repair", {})["empty_at"] = NOW.isoformat()
            save_state(state)
        return None
    return f"{got['pages']} page(s) in this round ({got.get('contained', 0)} contained, {got.get('queued', 0)} queued)"


def start_repair(email: str, why: str, state: dict, pending: str):
    """One capped repair round a day (v3#627), recorded once the job is running."""
    name = f"spare-repair-{NOW:%Y%m%d}"
    log(f"start {name} ({email}): {why} — reason: repair lane, {pending} (v3#627)")
    if DRY:
        return
    os.makedirs(REPAIR_BASE, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as fh:
        fh.write(REPAIR_BRIEF.format(sl=SL, base=REPAIR_BASE, name=name, max=REPAIR_MAX_PAGES, pending=pending))
    try:
        out = sh(JOB, "start", name, fh.name, timeout=120).strip()
    except subprocess.TimeoutExpired:
        out = "timed out"
    print(out, flush=True)
    if job_started(out):
        state.setdefault("repair", {})["last_day"] = f"{NOW:%Y-%m-%d}"
        save_state(state)
    else:
        log(f"{name} did not start ({out[:160]}); the repair stays pending")


CENSUS_MAX_PAGES = 30  # one page a book (--per-book=1), worst books first: the v2#5055 pilot shape
CENSUS_BRIEF = """Lands: v2#5055
PR: no
Route: per book from the live translation table (translateLaneForBook, agy on most languages); book-sweep en-truncated hits (8/8 written, 0 worse in v3#930's sweeps), blind second read and wave audit by wrong-leaf-repair.mjs --source=sweep; no paid API
Checks: wrong-leaf-repair

Spare-lane repair job, cut-off English (v2#5055). The census of stored translations found pages whose English stops
short of the source, and the contained and queued repairs are empty today, so this round takes those: {pending}. You run
ONE capped round of at most {max} pages and report nothing anywhere: the outcome is the round's repair/summary.json,
book_checks rows of method wrong-leaf-repair and page_revisions under run spare-fix-sweep-census-*. A wave audit with
too many worse pages reverts the round and stops every repair wave (ops_reports spare-fix:stop) by itself. Decide
nothing; open nothing.

All commands run from the main checkout (read-only use of its scripts; no git commands there).
1. Run, detached, and wait for it in the FOREGROUND as the HEADLESS RULES say (each wait call at most 10 minutes):
     cd {sl} && nohup node --env-file=.env.production.local scripts/batch/book-sweep.mjs census-run --out={base}/{name} \\
       --max-pages={max} --per-book=1 --concurrency=3 --apply >> {base}/{name}.log 2>&1 &
   Done when {base}/{name}.log has a line starting `wrong-leaf-repair exited` or `no truncated pages left`.
2. If it stopped early on a crash (not a quota, pool or usage-limit stop; {base}/{name}/repair.log says which), run
   step 1 again, at most twice: it keeps its page list and skips what is already read or judged.
3. Touch the done file as the HEADLESS RULES say.
"""


def census_pending(state: dict) -> str | None:
    """v2#5055: when the repair queue is empty, the census queue of cut-off English (main only, once a day), else None."""
    rep = state.get("repair", {})
    if GUEST or GEX45 or rep.get("last_day") == f"{NOW:%Y-%m-%d}":
        return None
    empty_at = parse_iso(rep.get("census_empty_at"))
    if empty_at and (NOW - empty_at).total_seconds() < REPAIR_EMPTY_RECHECK_S:
        return None
    try:
        r = subprocess.run(["node", "--env-file=.env.production.local", "scripts/batch/book-sweep.mjs", "census-pending"],
                           cwd=SL, capture_output=True, text=True, timeout=600)
        got = json.loads(r.stdout.strip().splitlines()[-1]) if r.returncode == 0 and r.stdout.strip() else None
    except (subprocess.TimeoutExpired, ValueError, IndexError):
        got = None
    if not got or not got.get("pages"):
        if got is not None:
            state.setdefault("repair", {})["census_empty_at"] = NOW.isoformat()
            save_state(state)
        return None
    return f"up to {got['pages']} cut-off page(s) in {got.get('books', '?')} book(s) in the census queue"


def start_census_round(email: str, why: str, state: dict, pending: str):
    """One capped census round on a day the repair queue is empty (v2#5055); shares the repair lane's once a day."""
    name = f"spare-census-{NOW:%Y%m%d}"
    log(f"start {name} ({email}): {why} — reason: repair lane, {pending} (v2#5055)")
    if DRY:
        return
    os.makedirs(REPAIR_BASE, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as fh:
        fh.write(CENSUS_BRIEF.format(sl=SL, base=REPAIR_BASE, name=name, max=CENSUS_MAX_PAGES, pending=pending))
    try:
        out = sh(JOB, "start", name, fh.name, timeout=120).strip()
    except subprocess.TimeoutExpired:
        out = "timed out"
    print(out, flush=True)
    if job_started(out):
        state.setdefault("repair", {})["last_day"] = f"{NOW:%Y-%m-%d}"
        save_state(state)
    else:
        log(f"{name} did not start ({out[:160]}); the census round stays pending")


def daily_repair(email: str, why: str, state: dict) -> bool:
    """The day's one repair round: the contained/queued pages first (v3#627), else the census of cut-off English
    (v2#5055). True when a round was asked for (started, or a dry run said it would)."""
    pending = repair_pending(state)
    if pending:
        start_repair(email, why, state, pending)
        return True
    census = census_pending(state)
    if census:
        start_census_round(email, why, state, census)
        return True
    return False


def start_reflection(email: str, why: str, state: dict, digest: str):
    """One reflection job per new digest (#8632), recorded so the next digest is the next job."""
    name = f"spare-reflect-{NOW:%Y%m%d}"
    log(f"start {name} ({email}): {why} — reason: weekly reflection on {digest} (#8632)")
    if DRY:
        return
    with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as fh:
        fh.write(REFLECT_BRIEF.format(digest=digest, loop=LOOP_DIR))
    try:
        out = sh(JOB, "start", name, fh.name, timeout=120).strip()
    except subprocess.TimeoutExpired:
        out = "timed out"
    print(out, flush=True)
    # Recorded only once the job is running, so a refused start is tried again on the next run.
    if job_started(out):
        state.setdefault("reflect", {})["last_digest"] = digest
        save_state(state)
    else:
        log(f"{name} did not start ({out[:160]}); the digest stays pending")


def load_state() -> dict:
    try:
        return json.load(open(STATE))
    except (OSError, ValueError):
        return {"tried": {}}


def save_state(state: dict):
    tmp = STATE + ".tmp"
    json.dump(state, open(tmp, "w"), indent=1)
    os.replace(tmp, STATE)


def box_name() -> str:
    return sh("/root/bin/box.sh", "self", timeout=10).strip() or os.uname().nodename


def box_slug() -> str:
    """The box name as it goes into a round name and a run id: lower case, letters, digits and dashes."""
    try:
        name = box_name()
    except (OSError, subprocess.SubprocessError):
        name = os.uname().nodename
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-") or "box"


def start_fallback_audit(email: str, limits: dict, why: str, state: dict):
    """One paired-fifths round, recorded under this account's week for the pooled comment."""
    if os.path.exists(PF_STOP):
        with open(PF_STOP) as fh:
            log(f"idle ({email}): {why}, but QA rounds are paused ({PF_STOP}: {fh.read(160).strip()})")
        return
    week = account_week(email, limits)
    rounds = state.setdefault("audit", {})
    key, base = "pf_runs", PF_BASE
    # The box is in the name (v3#811): each box numbers a day's rounds from 1, so without it two boxes' draws shared a
    # name, a round record and a run id.
    day = f"spare-pf-{NOW:%Y%m%d}-{box_slug()}-"
    n = 1 + sum(1 for w in rounds.values() for r in w.get(key, []) if os.path.basename(r).startswith(day))
    name = f"{day}{n}"
    seed = random.SystemRandom().randrange(10**8, 10**9)  # the draw's default seed is the date: same day, same pages
    what = f"paired-fifths round, {PF_UNIFORM} uniform + {PF_RISK} risk books (v3#197)"
    log(f"start {name} ({email}): {why} — reason: fallback audit (no eligible issue; {what}, seed {seed})")
    if DRY:
        return
    os.makedirs(base, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as fh:
        fh.write(PF_BRIEF.format(sl=SL, seed=seed, base=base, name=name, uniform=PF_UNIFORM, risk=PF_RISK))
    rec = rounds.setdefault(week, {"runs": [], "posted": False})
    rec.setdefault(key, []).append(os.path.join(base, name))
    save_state(state)
    print(sh(JOB, "start", name, fh.name, timeout=120).strip(), flush=True)


def pool_commands(rec: dict, label: str) -> list[tuple[str, list[str]]]:
    """The pooled-comment commands for one account-week: one per kind of round it ran."""
    out = []
    if rec.get("runs"):
        out.append(("convergent", ["node", "scripts/audit/convergent-audit-pool.mjs", "--label", label, "--post", *rec["runs"]]))
    if rec.get("fix_runs"):
        out.append(("repair", ["node", "--env-file=.env.production.local", "scripts/batch/wrong-leaf-repair.mjs", "report",
                               f"--label={label}", "--post", "--issue=930", *rec["fix_runs"]]))
    if rec.get("pf_runs"):
        out.append(("paired-fifths", ["node", "--env-file=.env.production.local", "scripts/audit/spare-paired-fifths.mjs", "pool",
                                      "--label", label, "--post", *rec["pf_runs"]]))
    return out


def post_pooled_audits(state: dict, running: list[str]):
    """One #6420 comment per account-week and kind of round, once the week has reset and none of its rounds is running."""
    changed = False
    for week, rec in (state.get("audit") or {}).items():
        reset = parse_iso(week.split("|", 1)[1] + ":00:00+00:00")
        if rec.get("posted") or not reset or NOW < reset:
            continue
        if any(os.path.basename(r) in running for r in rec.get("runs", []) + rec.get("pf_runs", []) + rec.get("fix_runs", [])):
            continue
        label = f"{box_name()}, account week to {reset:%Y-%m-%d %H}:00Z"
        done = rec.setdefault("posted_kinds", [])
        for kind, cmd in pool_commands(rec, label):
            if kind in done:
                continue  # a week with both kinds whose second post failed: never post the first twice
            log(f"post pooled {kind} rounds of {week} on #6420")
            if DRY:
                continue
            try:
                r = subprocess.run(cmd, cwd=SL, capture_output=True, text=True, timeout=600)
            except subprocess.TimeoutExpired:
                log(f"warn: pooled {kind} post timed out, retrying next run")  # never let a post stop the lane's start
                continue
            if r.returncode == 0 or "no round has a draw" in r.stderr or "no wave has a summary" in r.stderr:
                done.append(kind)
                changed = True
            else:
                log(f"warn: pooled {kind} post failed, retrying next run: {r.stderr.strip()[-200:]}")
        if not DRY and all(k in done for k, _ in pool_commands(rec, label)):
            rec["posted"] = NOW.isoformat()
            changed = True
    if changed:
        save_state(state)


def main():
    if os.path.exists(STATE):
        post_pooled_audits(load_state(), lane_jobs())
    if not AS:
        last_hour_tick(load_state())  # every login on the box, whatever this box's own login decides (v3 #1950)
    if not AS and not this_box_account():
        # Without this, the fallback below would take main's account from the shared poll, start a job,
        # and the wrapper's login preflight would refuse it and page high every 30 min (gex45, #5660).
        log("idle: Claude is not logged in on this box")
        return
    got = account_limits()
    if not got:
        log(f"idle: no fresh limits for this box's account ({this_box_account()})")
        return
    email, limits = got
    WINDOW["ctx"] = (email, limits)
    action, why = decide(limits)
    running = lane_jobs()
    if draining(limits):
        os.environ["JOB_IGNORE_LIMIT"] = "1"  # the wrapper refuses a start at 90%, which is where a drain begins

    if action == "stop":
        for name in running:
            log(f"stop {name}: {why}")
            if not DRY:
                sh(JOB, "stop", name)
                if name.startswith("spare-route-"):
                    release_route_claim(name, why)
        if not running:
            log(f"idle: {why}")
        return
    if action == "idle" and not repair_affordable(limits):
        log(f"idle ({email}): {why}; {len(running)} lane job(s) running")
        return

    if len(running) >= MAX_JOBS:
        log(f"full: {why}; running {', '.join(running)}")
        return
    # Ask before starting (#70). The drain's JOB_IGNORE_LIMIT, set above, reaches `where` through the environment,
    # so a drain is not held back by the weekly-limit reason it exists to pass.
    ready = box_ready()
    if ready != "yes":
        log(f"wait: {why}, but this box is not ready for a job ({ready})")
        return

    state = load_state()
    if action == "idle":
        # On pace, but the daily repair is purpose work (v3#627): it runs anyway, once a day. So does a judge job while
        # agy's Claude allowance has room (#1490): its judge calls spend agy, not this account.
        if not daily_repair(email, f"{why}; the daily repair runs on pace", state) and not agy_tick(email, why, state, running):
            log(f"idle ({email}): {why}; {len(running)} lane job(s) running")
        return
    if draining(limits):
        # Readers see no English on contained pages: the daily repair goes before the waves.
        if daily_repair(email, why, state):
            return
        # v3#1409 (Derek, 2026-11-30): the drain fixes rather than measures (window_work: re-check, the week's one
        # paired-fifths round, a route test, a repair wave). A wave writes only corrections a blind Gemini read accepted or
        # rated better twice, and is audited and revertible, so one cut off at 99% leaves nothing half-judged on a page.
        start_window_work(email, limits, why, state)
        return
    # The weekly reflection (#8632): once per new digest, in the last 48 h, before issue work. Not in the drain:
    # a reflection may open a PR, which does not fit the last hours (the drain runs the window's work instead).
    # Not in the final 12 h either: the stop at 99% ends every lane job, and a reflection cut off mid-PR leaves a mess.
    hours_left = (parse_iso(limits["weekly_all"]["resets_at"]) - NOW).total_seconds() / 3600
    digest = pending_digest(state) if in_last_stretch(limits) and hours_left >= 12 else None
    if digest:
        start_reflection(email, why, state, digest)
        return
    # The repair lane (v3#627): purpose work that never asks anyone anything, so it goes before issue work, once a day.
    if daily_repair(email, why, state):
        return
    # A judge job on agy's Claude allowance (#1490), before issue work: it spends agy, which is otherwise left unused.
    if agy_tick(email, why, state, running):
        return
    tried = {int(k) for k in state["tried"]}
    starts = state.get("starts", 0)
    picked = None if starts % OPPORTUNITY_EVERY == OPPORTUNITY_EVERY - 1 else pick_from_needs(tried, state.get("area", 0))
    if picked:
        issue, reason = picked
        state["area"] = state.get("area", 0) + 1
    else:
        issue, reason = pick_issue(tried), "opportunity: next small open issue by label (bug, user-feedback, data-quality)"
    if not issue:
        if in_last_stretch(limits):
            start_window_work(email, limits, why, state)
        else:
            log(f"idle: {why}, but no eligible issue")
        return
    n = issue["number"]
    name = f"spare-{n}"
    log(f"start {name} ({email}): {why} — #{n} {issue['title'][:80]} — {reason}")
    if DRY:
        return
    with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as fh:
        fh.write(BRIEF.format(n=n, title=issue["title"], repo=REPO, why=reason))
    # The label is the cross-box claim: three boxes run this lane, each with its own state file.
    sh("gh", "issue", "edit", str(n), "-R", REPO, "--add-label", "spare-lane")
    state["tried"][str(n)] = NOW.isoformat()
    state["starts"] = starts + 1
    save_state(state)
    print(sh(JOB, "start", name, fh.name, timeout=120).strip(), flush=True)


if __name__ == "__main__":
    main()
    if DRY:
        preview_window()
