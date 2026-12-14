#!/bin/bash
# agy-guard: the `agy` on every box's PATH. Heavy Gemini models (Argon, Pro) need an explicit reason and a box-wide
# daily cap; everything else passes straight through to the real CLI.
#
# PRIOR ART: scripts/lib/agy-cli.mjs ledgerGate (#7118) — caps heavy calls per JOB, but only for callers that go
# through that library; ~15 scripts spawn `agy` directly and ad-hoc `agy -p` from a claude job bypasses it. On
# 2026-10-22 argon-high was locked while the ledger held no Argon call. This shim sits on PATH so it sees every caller.
#
# Rules, print mode only (-p/--print/--prompt; an interactive `agy` is a person and passes):
#   - a Gemini model that is not the bulk model, Gemini 4 Hydrogen low (Argon, Pro, Carbon, Neon, Hydrogen above low,
#     and any model agy adds later: an ALLOWLIST since 2026-11-13, v3 #47; the withdrawn 3.8 Flash low/medium still
#     pass): refused unless AGY_ALLOW_HEAVY=<issue or reason> is set, and then at most
#     AGY_HEAVY_BOX_CAP (default 40) such calls per UTC day on this box, counted in $AGY_GUARD_DIR/<date>.log.
#   - no --model: the bulk model (BULK_MODEL, gemini-4-hydrogen-low since v3 #1472) is added, so a bare `agy -p` can
#     never land on a heavy default.
#   - AGY_PURPOSE=judge with a claude-opus-* model (quality judging, v3 #553): runs on the Claude floor alone (both
#     Claude buckets >= 10%), skipping the Gemini-empty rule and the allowed-model hold. The tag is a caller's
#     declaration, not an authorisation: only book/page check runners set it (via agy-cli.mjs agyCall purpose 'judge').
# A refusal prints "quota reached" on stderr and exits 75, so agy-cli.mjs and the scripts that copy its QUOTA regex
# stop as they would on a real lockout instead of retrying. A refusal that is a setup mistake rather than spent quota
# (an AGY_HOME with no login, a model that account may not run) says "refused (config)": it still stops the run
# once, and agy-cli.mjs does not record it as the account's pool running out (#7514 review).
#
# Install (per box as root, or on the Mac): scripts/workers/agy-guard.sh --install. Undo: --uninstall.
# The real CLI updates itself in place (Linux ~/.local/bin/agy, Mac /opt/homebrew/bin/agy), so the guard is a
# separate file earlier on PATH, never a replacement of the binary.
if [ "$(uname)" = Darwin ]; then
  REAL="${AGY_REAL:-/opt/homebrew/bin/agy}"; SELF_DIR="$HOME/bin/agy-guard"
  # .zprofile's `brew shellenv` and path_helper re-prepend Homebrew after .zshenv, so login shells need it again.
  RCS="$HOME/.zshenv $HOME/.zprofile $HOME/.zshrc"
  GUARD_DIR="${AGY_GUARD_DIR:-$HOME/.agy-quota/heavy}"
else
  REAL="${AGY_REAL:-/root/.local/bin/agy}"; SELF_DIR=/root/bin/agy-guard; RCS="/root/.bashrc /root/.profile"
  GUARD_DIR="${AGY_GUARD_DIR:-/root/agy-quota/heavy}"
fi
QUOTA_DIR="${AGY_QUOTA_CACHE:-$(dirname "$GUARD_DIR")/quota}"
SLOT_DIR="${AGY_SLOT_DIR:-$(dirname "$GUARD_DIR")/slots}"   # box-wide, so set before AGY_HOME moves GUARD_DIR
CAP="${AGY_HEAVY_BOX_CAP:-40}"
# The models a print call may run with no reason given; every other Gemini model is heavy. It was a blocklist
# ('argon|-pro') until 2026-11-13, when agy listed Gemini 4 Carbon and Hydrogen and neither matched: Carbon measured
# about 0.1 point of the weekly pool a call against Flash low's 0.001 (v3 #47). Google withdrew 3.8 Flash low about
# 00:25Z 2026-12-01; Gemini 4 Hydrogen low replaced it (Derek, v3 #1472, on #1476: its page reads cost what flash-low's
# did, ~5.3e-6 of a pool-week a page; Neon and Carbon 7-9x more). Keep in step with agy-cli.mjs HEAVY_MODEL and
# scripts/lib/agy-bulk-model.mjs AGY_BULK_MODEL.
# The three SWAP PIN lines are what the automatic model swap (v3 #1599, scripts/maintenance/model-swap.mjs) edits, in step
# with scripts/lib/agy-bulk-model.mjs AGY_BULK_DEFAULT / AGY_WITHDRAWN_BULK; tests/unit/model-swap-1599.test.ts fails
# when they disagree. WITHDRAWN_BULK: the models that were the bulk model until Google withdrew them.
BULK_MODEL="${AGY_BULK_MODEL:-gemini-4-hydrogen-low}"  # SWAP PIN: bulk model
FREE_GEMINI='^(gemini-3\.8-flash-(low|medium)|gemini-4-hydrogen-low)$'  # SWAP PIN: free models
WITHDRAWN_BULK='^(gemini-3\.8-flash-low)$'  # SWAP PIN: withdrawn bulk models
# The model named on a /quota read. /quota runs no model turn, but agy still validates --model and refuses a name it
# no longer knows: gemini-3.8-flash-low was withdrawn on 2026-12-01 and every quota read then failed (v3 #1472).
QUOTA_MODEL="${AGY_QUOTA_MODEL:-$BULK_MODEL}"
MARK='# agy-guard PATH (#7075)'

if [ "$1" = "--install" ]; then
  mkdir -p "$SELF_DIR" && cp "$0" "$SELF_DIR/agy" && chmod 755 "$SELF_DIR/agy"
  for rc in $RCS; do
    grep -qF "$MARK" "$rc" 2>/dev/null || printf '\nexport PATH="%s:$PATH"  %s\n' "$SELF_DIR" "$MARK" >> "$rc"
  done
  # /usr/local/bin/agy is what a bare cron PATH or a non-login shell finds; point it at the guard too.
  [ -L /usr/local/bin/agy ] && ln -sfn "$SELF_DIR/agy" /usr/local/bin/agy
  echo "agy-guard installed: $SELF_DIR/agy -> $REAL (cap $CAP heavy calls/day)"; exit 0
fi
if [ "$1" = "--uninstall" ]; then
  for rc in $RCS; do sed -i.bak "\|$MARK|d" "$rc" && rm -f "$rc.bak"; done
  [ -L /usr/local/bin/agy ] && ln -sfn "$REAL" /usr/local/bin/agy
  rm -f "$SELF_DIR/agy"; echo "agy-guard removed"; exit 0
fi

# A second Google account: AGY_HOME=<dir> runs the CLI with that HOME, so it reads the login in
# <dir>/.gemini/antigravity-cli/antigravity-oauth-token instead of root's. Quota is per account, so the heavy-call cap
# is counted per account too. Linux only: the Mac keeps its login in the Keychain, which HOME does not change.
# Log an account in once with `HOME=<dir> agy` and finish the browser sign-in.
if [ -n "$AGY_HOME" ]; then
  [ -f "$AGY_HOME/.gemini/antigravity-cli/antigravity-oauth-token" ] || {
    echo "agy-guard: quota reached (refused (config)): AGY_HOME=$AGY_HOME has no login (run: HOME=$AGY_HOME agy)" >&2; exit 75; }
  export HOME="$AGY_HOME"; GUARD_DIR="$GUARD_DIR/$(basename "$AGY_HOME")"
fi

# Keep the login (v3 #69). Between 2026-11-09 and 11-13 the james, milo and default logins on gex45 were found as
# `{"token":null}` (14 bytes) five times, and every lane on that pool skipped until someone copied main's token by
# hand. The CLI logs of the 11-13 09:00:32Z loss show the cause: two `agy -p` calls on one login refreshed the
# access token in the same second (5 min before its expiry), both wrote the file, and from the next call on it read
# null. gex45 runs the most calls per login at once, which is why it is the only box this happens on.
# So before every call: a good token file is copied to antigravity-oauth-token.good when it has changed, and a null
# or short one is replaced by that copy (atomic rename; the old file is kept as .lost). The refresh token inside is
# what matters, and it survives the race, so the CLI refreshes from the copy. At most one restore per login per
# AGY_TOKEN_RESTORE_MIN (10) minutes: a login that is really revoked keeps failing, and agy-pools.mjs noteAuthLoss
# pages once /quota has failed for 15 minutes with no good read (AUTH_CONFIRM_MS, longer than one restore window).
# Log: <agy-quota>/token-keeper.log. AGY_TOKEN_KEEP=0 turns it off.
token_ok() {  # a token file the CLI can use: 100 bytes or more, ends in "}", token not null
  [ -f "$1" ] && [ "$(wc -c < "$1")" -ge 100 ] && [ "$(tr -d '[:space:]' < "$1" | tail -c 1)" = "}" ] \
    && ! grep -q '"token"[[:space:]]*:[[:space:]]*null' "$1"
}
token_keep() {
  [ "${AGY_TOKEN_KEEP:-1}" = 0 ] && return 0
  local tok="$HOME/.gemini/antigravity-cli/antigravity-oauth-token" acct=default
  [ -n "$AGY_HOME" ] && acct=$(basename "$AGY_HOME")
  [ -f "$tok" ] || return 0   # no file login here (the Mac keeps it in the Keychain)
  if token_ok "$tok"; then
    cmp -s "$tok" "$tok.good" && return 0
    # Only when the token changed (about hourly), so the full parse costs nothing: a copy taken while the CLI was
    # mid-write can end in "}" and still be cut off.
    ( umask 077; cp "$tok" "$tok.good.$$" 2>/dev/null && token_ok "$tok.good.$$" \
      && python3 -c 'import json,sys; assert json.load(open(sys.argv[1]))["token"]' "$tok.good.$$" 2>/dev/null \
      && mv -f "$tok.good.$$" "$tok.good" )
    rm -f "$tok.good.$$"; return 0
  fi
  token_ok "$tok.good" || return 0
  [ -n "$(find "$tok.restored" -mmin -"${AGY_TOKEN_RESTORE_MIN:-10}" 2>/dev/null)" ] && return 0
  touch "$tok.restored" 2>/dev/null || return 0
  local was; was=$(wc -c < "$tok" | tr -d ' ')
  cp -p "$tok" "$tok.lost" 2>/dev/null
  ( umask 077; cp "$tok.good" "$tok.new.$$" && mv -f "$tok.new.$$" "$tok" ) || { rm -f "$tok.new.$$"; return 0; }
  mkdir -p "$(dirname "$QUOTA_DIR")" 2>/dev/null
  echo "$(date -u +%FT%TZ) $acct restored the last good token over a ${was}-byte file (v3 #69)" >> "$(dirname "$QUOTA_DIR")/token-keeper.log" 2>/dev/null
  echo "agy-guard: login $acct was lost (${was}-byte token file); restored its last good token (v3 #69)" >&2
}
token_keep

print=0; model=''; prev=''
for a in "$@"; do
  case "$a" in -p|--print|--prompt) print=1 ;; --model=*) model="${a#--model=}" ;; esac
  [ "$prev" = "--model" ] && model="$a"
  prev="$a"
done
[ "$print" = 1 ] || exec "$REAL" "$@"


# A Google account suspended for "violation of Terms of Service" (v3 #182). On 2026-11-12 19:12-21:55Z every call on
# the james and milo logins got `PERMISSION_DENIED (code 403): This service has been disabled in this account for
# violation of Terms of Service`, on every box; /quota still answered, so the lanes saw open pools and made ~2,000
# more calls into a suspended account, and nothing paged. Hammering a suspended account is the one thing that could
# turn a temporary suspension into a permanent one. The guard cannot read a call's output (it execs the CLI), but the
# CLI logs every call to $HOME/.gemini/antigravity-cli/log/cli-*.log, so:
#   - if one of this account's logs from the last AGY_TOS_WINDOW_MIN (30) minutes holds that message, the call is
#     refused as "refused (config)": the caller stops its run once, and no quota stop is written for the pool;
#   - once flagged, the account gets NOTHING from this box: no model call, no probe, and no /quota read (a /quota read
#     is a signed-in request to Google too; callers read a refused /quota as "unreadable" and fail closed). Derek,
#     2026-12-07: "stop hitting the suspended accounts". In the 3 h before, the 15-minute probes had sent 31 model
#     calls and the lanes' meters 840 /quota reads into the four suspended logins across the four boxes;
#   - RELEASE IS BY HAND, after Google grants the appeal: `rm /root/agy-quota/tos/<account>.suspended` on every box
#     (`main` is the default login, otherwise the AGY_HOME basename such as .agy-james). Setting AGY_TOS_PROBE_MIN
#     (minutes) turns the old automatic probe back on for that caller, and the rules below apply to it;
#   - with probing on, one call every AGY_TOS_PROBE_MIN minutes is let through as the probe, and
#     the account is released only by EVIDENCE: a finished model call, made since the last probe was let through,
#     whose log holds neither that message nor a run error. A quiet window is not evidence. On 2026-12-03 the one job
#     on a login stopped calling when it was suspended at 22:04Z; at 22:40Z the 30-minute window held no bad reply
#     because it held no calls, the guard paged "works again", and two calls went into the suspended account before
#     it was flagged a second time. Now a quiet window with the flag set means "probe", never "lifted";
#   - the first refusal pages ntfy (at most once per 6 h per account) and a probe release pages that the suspension
#     lifted. State: $TOS_DIR/<account>.{suspended,probe}.
TOS_DIR="${AGY_TOS_DIR:-$(dirname "$QUOTA_DIR")/tos}"
tos_page() {  # title, priority, message
  local s="${AGY_NTFY_SH:-/root/sourcelibrary/scripts/workers/ntfy-send.sh}"
  [ -x "$s" ] || [ -f "$s" ] || return 0
  NTFY_SRC=agy-guard.sh timeout 20 bash "$s" "" "$1" "$2" warning "$3" >/dev/null 2>&1 || true
}
tos_clean_since() {  # $1 log dir, $2 probe file. Prints a finished clean model call STARTED after the probe; fails if none.
  # The probe file holds the name of the newest log at the moment the probe was let through. Log names sort by start
  # time, so a later name is a call that began afterwards: a call already running when the suspension landed, and
  # answered before it, is not evidence. A model call's log holds SEND_USER_CASCADE_MESSAGE_LATENCY (300 of 300
  # calls, CLI 1.5.23) about four seconds BEFORE the first reply, and "CLI store manager shutting down" once it has
  # ended (299 of 300). Both are required: a probe that was sent and then killed or hung proves nothing, and the one
  # call in 300 without the end mark costs one more probe cycle. A /quota read is never refused and never evidence:
  # 4 of 126 on l7a on 2026-12-03 carried the send mark, so a log that ran a slash command is skipped by name. If a
  # CLI update drops either mark, a suspended account is never released: AGY_TOS_CHECK=0 is the way out.
  local f last
  [ -f "$2" ] || return 1
  last=$(cat "$2" 2>/dev/null)
  for f in $(find "$1" -maxdepth 1 -name 'cli-*.log' -newer "$2" -print 2>/dev/null | xargs -r ls -t 2>/dev/null | head -50); do
    [[ "$(basename "$f")" > "$last" ]] || continue
    grep -qF 'SEND_USER_CASCADE_MESSAGE_LATENCY' "$f" 2>/dev/null || continue
    grep -qE 'violation of Terms of Service|run ended with error|running slash command' "$f" 2>/dev/null && continue
    grep -qF 'CLI store manager shutting down' "$f" 2>/dev/null || continue   # sent is not answered: no end mark, no evidence
    echo "$f"; return 0
  done
  return 1
}
tos_check() {
  local logdir="$HOME/.gemini/antigravity-cli/log" acct=main hit clean seen a
  [ "${AGY_TOS_CHECK:-1}" = 0 ] && return 0
  [ -n "$AGY_HOME" ] && acct=$(basename "$AGY_HOME")
  # A flagged account is fenced outright unless a caller opted into probing: nothing reaches Google (2026-12-07).
  if [ -f "$TOS_DIR/$acct.suspended" ] && [ -z "${AGY_TOS_PROBE_MIN:-}" ]; then
    echo "agy-guard: quota reached (refused (config)): account $acct is suspended by Google for 'violation of Terms of Service' since $(cat "$TOS_DIR/$acct.suspended" 2>/dev/null); no calls, probes or /quota reads until it is released by hand: rm $TOS_DIR/$acct.suspended (v3 #182)" >&2
    exit 75
  fi
  for a in "$@"; do [ "$a" = /quota ] && return 0; done
  [ -d "$logdir" ] || return 0
  # The newest 200 logs of the window are plenty (a lane writes ~20 a minute at most), and keep the grep cheap.
  hit=$(find "$logdir" -maxdepth 1 -name 'cli-*.log' -mmin -"${AGY_TOS_WINDOW_MIN:-30}" -print 2>/dev/null \
    | xargs -r ls -t 2>/dev/null | head -200 | xargs -r grep -lF 'violation of Terms of Service' 2>/dev/null | head -1)
  mkdir -p "$TOS_DIR" 2>/dev/null || return 0
  seen="seen in $(basename "$hit")"
  if [ -z "$hit" ]; then
    [ -f "$TOS_DIR/$acct.suspended" ] || return 0
    if clean=$(tos_clean_since "$logdir" "$TOS_DIR/$acct.probe"); then
      rm -f "$TOS_DIR/$acct.suspended" "$TOS_DIR/$acct.probe"
      echo "$(date -u +%FT%TZ) lifted $(basename "$clean")" >> "$TOS_DIR/$acct.log"
      tos_page "agy account $acct works again on $(hostname)" default \
        "A model call started after the last probe came back clean ($(basename "$clean")), and no 'violation of Terms of Service' reply is left in its last ${AGY_TOS_WINDOW_MIN:-30} min. agy-guard lets its calls through again (v3 #182)."
      return 0
    fi
    seen="no clean call since the last probe"   # a quiet window is not a lift: probe, or refuse
  fi
  # Page on the first refusal, and again every 6 h while a reply in the window still shows it (never on a quiet window:
  # an account restored while nobody called would get "SUSPENDED" and then "works again" minutes apart).
  if [ ! -f "$TOS_DIR/$acct.suspended" ] || { [ -n "$hit" ] && [ -n "$(find "$TOS_DIR/$acct.suspended" -mmin +360 2>/dev/null)" ]; }; then
    [ -f "$TOS_DIR/$acct.suspended" ] || echo "$(date -u +%FT%TZ) suspended $(basename "$hit")" >> "$TOS_DIR/$acct.log"
    date -u +%FT%TZ > "$TOS_DIR/$acct.suspended"
    tos_page "agy account $acct SUSPENDED by Google (ToS) on $(hostname)" high \
      "Its calls return 'This service has been disabled in this account for violation of Terms of Service' ($seen). agy-guard now refuses every call on this box, /quota included, with no probes. Do not log in again or move its lanes to another box. After Google grants the appeal, release it by hand on every box: rm $TOS_DIR/$acct.suspended (v3 #182)."
  fi
  if [ -n "${AGY_TOS_PROBE_MIN:-}" ] && [ -z "$(find "$TOS_DIR/$acct.probe" -mmin -"$AGY_TOS_PROBE_MIN" 2>/dev/null)" ]; then
    # This call is the probe. Record the newest log so far: only a call that starts after this one can release the account.
    ls "$logdir" 2>/dev/null | grep '^cli-.*\.log$' | sort | tail -1 > "$TOS_DIR/$acct.probe"; return 0
  fi
  echo "agy-guard: quota reached (refused (config)): account $acct is suspended by Google for 'violation of Terms of Service' ($seen); ${AGY_TOS_PROBE_MIN:+probing every $AGY_TOS_PROBE_MIN min}${AGY_TOS_PROBE_MIN:-no probes; release by hand: rm $TOS_DIR/$acct.suspended} (v3 #182)" >&2
  exit 75
}
tos_check "$@"

# /quota spends nothing, so none of the rules below (one-model hold, heavy cap, Claude floor) apply to it. Before
# v3 #1472 it went through them under flash-low's name; with that model gone, an account held to it could not read
# its own meter, and every gate that reads the meter failed closed.
# Any --model the caller named is replaced by QUOTA_MODEL, so callers that still name a withdrawn model can read too.
for a in "$@"; do
  if [ "$a" = /quota ]; then
    qargs=(); skip=0
    for b in "$@"; do
      [ "$skip" = 1 ] && { skip=0; continue; }
      case "$b" in --model) skip=1 ;; --model=*) ;; *) qargs+=("$b") ;; esac
    done
    exec "$REAL" "${qargs[@]}" --model "$QUOTA_MODEL"
  fi
done

# A box-wide cap on agy calls running at once (v3 #70). Every lane picks its own --concurrency and nothing added
# them up: on 2026-11-12 gex45's cron lines asked for 36 calls at once, 22 were running at 1.5-2 GB each, the box sat
# at load 110 on 20 threads with 20 GB in swap, and a lane process got about a quarter of a core.
# This is the one place every caller passes, so the cap lives here: a call that finds the box full waits for room.
#   - Counted, not locked: the cap is the number of real CLI processes on the box right now (same name as the CLI,
#     and not a shell, which is what a waiting copy of this guard is). Nothing is held while a call runs, so nothing
#     leaks when one is killed, and the final `exec` stays: a caller's kill still lands on the CLI itself (#7503).
#   - One caller counts at a time (a lock on $SLOT_DIR/gate, dropped by the exec), so one freed place is not given
#     to every waiter at once.
#   - It never refuses. After AGY_SLOT_WAIT_S (120 s) the call runs anyway and the day's log says `overflow=1`.
#     Callers end a call 360 s after they start it (agy-cli.mjs killAfterMs), so the wait has to leave room to run.
#     Time spent in the WAL drain wait further down counts against the same 120 s.
#   - The free `/quota` read does not wait: gates and people sit on it with short timers.
# How many: AGY_BOX_SLOTS, else the table below (a full page call measured 15-20 CPU-seconds and up to 2 GB; a
# one-word reply 5.5 CPU-seconds and 0.55 GB). A box that is not named has no cap, and 0 turns it off.
# Waits are logged to $SLOT_DIR/<date>.log; tune the table from that file and the box's CPU pressure.
box_slots() {
  [ -n "${AGY_BOX_SLOTS:-}" ] && { echo "$AGY_BOX_SLOTS"; return; }
  case "$(hostname)" in
    gex45-1) echo 12 ;;                    # 20 threads, 62 GB, shared with the GPU stack and six CI runners
    clawdbot) echo 12 ;;                   # main: 16 vCPU, 30 GB (23 GB free, load 4-7 on 2026-11-25; was 8, #70)
    earthai-l7a) echo 10 ;;                # guest, 16 cores: sourcelibrary.slice (CPUWeight 30, MemoryHigh 12 GB) held ~1.1 GB a call in Stage 1; 2026-11-25 Stage 3 (was 6, #70)
    earthai-live) echo 4 ;;                # guest: the box's own service comes first
    *) echo 0 ;;
  esac
}
agy_running() {
  local pids me
  pids=$(pgrep -x "$(basename "$REAL" | cut -c1-15)") || { echo 0; return; }
  me=$(readlink /proc/$$/exe)
  # shellcheck disable=SC2086,SC2046
  readlink $(printf '/proc/%s/exe ' $pids) 2>/dev/null | grep -cvxF "$me"
}
admit() {  # "$@" = the call's arguments. Returns when the call may run; fd 9 may be left open for the exec to close.
  local slots a max waited=0 n nap day
  slots=$(box_slots)
  [ "${slots:-0}" -gt 0 ] 2>/dev/null || return 0
  { [ -r /proc/$$/exe ] && command -v pgrep >/dev/null && command -v flock >/dev/null; } || return 0
  for a in "$@"; do [ "$a" = /quota ] && return 0; done
  { mkdir -p "$SLOT_DIR" 2>/dev/null && [ -w "$SLOT_DIR" ]; } || return 0   # a failed `exec 9>` would end the shell
  max=$(( ${AGY_SLOT_WAIT_S:-120} - ${DRAINED:-0} )); [ "$max" -lt 0 ] && max=0   # both waits together stay inside the caller's timer
  while :; do
    exec 9>"$SLOT_DIR/gate" || return 0
    flock -w 10 9
    n=$(agy_running)
    if [ "${n:-0}" -lt "$slots" ] || [ "$waited" -ge "$max" ]; then
      if [ "$waited" -gt 0 ]; then
        day=$(date -u +%F)
        [ -e "$SLOT_DIR/$day.log" ] || find "$SLOT_DIR" -name '20*.log' -mtime +14 -delete 2>/dev/null
        echo "$(date -u +%FT%TZ) waited=${waited}s running=$n slots=$slots overflow=$([ "${n:-0}" -lt "$slots" ] && echo 0 || echo 1) ppid=$PPID" >> "$SLOT_DIR/$day.log"
      fi
      return 0
    fi
    exec 9>&-
    nap=${AGY_SLOT_POLL_S:-$((3 + RANDOM % 4))}; sleep "$nap"; waited=$((waited + nap))
  done
}

# Keep agy's history database from filling the disk. agy never checkpoints its SQLite write-ahead log while other
# calls hold the database open, so a job with calls always in flight grows the log without bound: 25 GB on the
# Hetzner root disk on 2026-10-27, which filled it to 100% (the nightly disk-steward.sh checkpoint was too rare).
# It grew ~350 MB a minute under one Tibetan job, and a checkpoint taken while calls are writing returns busy. What
# worked by hand was to hold new calls for a moment so the running ones finish, then checkpoint. So: when the log
# passes AGY_WAL_MAX_MB (4 GB), the first call to see it takes a drain lock (an atomic mkdir), and every call that
# starts while it is held waits; the holder tries a TRUNCATE checkpoint (rotating if busy, below), then releases. The
# wait stays well inside callers' kill timer (agy-cli.mjs: --print-timeout 300s). A checkpoint is SQLite's own
# operation and drops nothing. A lock older than 5 minutes belongs to a dead holder and is cleared.
# The checkpoint alone was not enough (#1586, 2026-12-02): calls already running take 3-6 minutes, longer than the
# hold, so some reader always held the log, every drain on gex45's milo login ended `busy`, and the log grew to
# 23.7 GB at ~1 GB a minute. So the holder now tries the checkpoint for AGY_WAL_CHECKPOINT_S (20 s) and, if it is
# still busy, ROTATES the history: it renames the log, the database, its -shm and jetbox_summaries_proto.pb into a
# folder and deletes that folder. A rename is atomic: running calls keep their open files until they exit (the
# space comes back then), and new calls start a fresh database. Headless calls never read this history; the same
# rotation is disk-steward.sh step 1a, tested on gex45 2026-11-13. The log is moved first, so a call that opens the
# database mid-rotation finds the database without its log (the last checkpoint), never a log without its database.
AGY_DB_DIR="${AGY_DB_DIR:-$HOME/.gemini/antigravity-cli}"
WAL="$AGY_DB_DIR/conversation_summaries.db-wal"; DRAIN="$AGY_DB_DIR/.agy-guard-drain"
[ -n "$(find "$DRAIN" -maxdepth 0 -mmin +5 2>/dev/null)" ] && rmdir "$DRAIN" 2>/dev/null
if [ -n "$(find "$WAL" -size +"${AGY_WAL_MAX_MB:-4096}"M 2>/dev/null)" ] && mkdir "$DRAIN" 2>/dev/null; then
  python3 - "${WAL%-wal}" "${AGY_WAL_CHECKPOINT_S:-20}" >> "$AGY_DB_DIR/agy-guard-checkpoint.log" 2>&1 <<'PY'
import os, sqlite3, sys, time
db = sys.argv[1]; limit = float(sys.argv[2]); before = os.path.getsize(db + '-wal'); t0 = time.time(); r = (1,)
while r[0] and time.time() - t0 < limit:
    try:
        c = sqlite3.connect(db, timeout=3); r = c.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchone(); c.close()
    except sqlite3.Error as e:
        print('checkpoint error:', e); break
    if r[0]: time.sleep(2)
after = os.path.getsize(db + '-wal') if os.path.exists(db + '-wal') else 0
print(time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'busy' if r[0] else 'ok', before >> 20, 'MB ->', after >> 20, 'MB after', int(time.time() - t0), 's')
PY
  if [ -n "$(find "$WAL" -size +"${AGY_WAL_MAX_MB:-4096}"M 2>/dev/null)" ]; then
    gone="$AGY_DB_DIR/.agy-guard-rotated-$$"
    if mkdir "$gone" 2>/dev/null; then
      mb=$(( $(stat -c %s "$WAL" 2>/dev/null || echo 0) / 1048576 ))
      for f in conversation_summaries.db-wal conversation_summaries.db-shm conversation_summaries.db jetbox_summaries_proto.pb; do
        [ -e "$AGY_DB_DIR/$f" ] && mv "$AGY_DB_DIR/$f" "$gone/" 2>/dev/null
      done
      rm -rf "$gone"
      echo "$(date -u +%FT%TZ) rotated: history log ${mb} MB still held after the checkpoint; database moved out and deleted, space returns as running calls exit (#1586)" >> "$AGY_DB_DIR/agy-guard-checkpoint.log"
    fi
  fi
  rmdir "$DRAIN"
fi
n=0; while [ -d "$DRAIN" ] && [ "$n" -lt 45 ]; do sleep 3; n=$((n + 1)); done
DRAINED=$((n * 3))   # seconds this call already waited here; the box cap below waits that much less

# An account may be capped to part of its week: AGY_HOME/weekly-floor holds a fraction (dereklomas@: 0.5, Derek
# 2026-12-02 — his personal account; lanes may spend only the top half of its week, so a ban or lockout is less likely
# to reach the account his mail lives on). The floor holds on the group the call draws: the Gemini week for a Gemini
# model, the "Claude and GPT" week for a claude-*/gpt-* model (judge calls included: this runs before the judge rule). A call is refused as "quota reached" (not config: agy-cli.mjs
# then records a limit stop, which dropAgyStopsFromBeforeThisWeek clears at the weekly reset) once the Gemini weekly
# bucket is under the floor. Same 10-min /quota cache as below. Fails CLOSED: an unreadable quota refuses.
if [ -n "$AGY_HOME" ] && [ -s "$AGY_HOME/weekly-floor" ]; then
  floor=$(tr -d '[:space:]' < "$AGY_HOME/weekly-floor")
  acct=$(basename "$AGY_HOME"); qf="$QUOTA_DIR/$acct.json"
  fcheck() { python3 - "$qf" "$acct" "$floor" "$model" <<'PY' 2>/dev/null || echo "quota for $acct unreadable"
import json, os, sys, time
try:
    age = time.time() - os.path.getmtime(sys.argv[1])
except OSError:
    age = None
if age is None or not -60 <= age < 600:
    print('stale'); sys.exit()
try:
    g = {x['name']: {b['window']: b['remaining_fraction'] for b in x['buckets']} for x in json.load(open(sys.argv[1]))['command']['data']['groups']}
    floor = float(sys.argv[3])
except Exception:
    print('quota for %s unreadable' % sys.argv[2]); sys.exit()
claude = sys.argv[4].lower().startswith(('claude', 'gpt'))
grp = 'Claude' if claude else 'Gemini'
wk = next((v for k, v in g.items() if ('claude' in k.lower()) == claude and (claude or k.lower().startswith('gemini'))), {}).get('weekly')
if not isinstance(wk, (int, float)): print('quota for %s unreadable' % sys.argv[2])
elif wk < floor: print('%s %s weekly %.1f%% left, under its %.0f%% floor' % (sys.argv[2], grp, wk * 100, floor * 100))
PY
  }
  why=$(fcheck)
  if [ "$why" = stale ]; then
    mkdir -p "$QUOTA_DIR" && "$REAL" -p /quota --output-format json --model "$QUOTA_MODEL" > "$qf.tmp$$" 2>/dev/null \
      && grep -q '"remaining_fraction"' "$qf.tmp$$" && mv "$qf.tmp$$" "$qf"
    rm -f "$qf.tmp$$"
    why=$(fcheck); [ "$why" = stale ] && why="quota for $acct unreadable"
  fi
  if [ -n "$why" ]; then
    echo "agy-guard: quota reached (refused): $why (weekly-floor)" >&2
    exit 75
  fi
fi

# Quality JUDGING on Claude Opus (Derek 2026-11-19, v3 #553): a call whose caller set AGY_PURPOSE=judge (the check
# runners, through agy-cli.mjs agyCall's `purpose: 'judge'`) may run a claude-opus-* model at any time: it skips the
# Gemini-empty rule and the account's allowed-model hold below, which both protect the GEMINI pool, and keeps the
# Claude floor (both Claude buckets at 10% or more, read from the same 10-min /quota cache). Fails closed. Book and page
# checks only: no OCR, translation or text write is a judge call. Any other model with the tag is held to the rules below.
if [ "${AGY_PURPOSE:-}" = judge ] && echo "$model" | grep -qE '^claude-opus-'; then
  acct=main; [ -n "$AGY_HOME" ] && acct=$(basename "$AGY_HOME")
  qf="$QUOTA_DIR/$acct.json"
  jcheck() { python3 - "$qf" "$acct" <<'PY' 2>/dev/null || echo "quota for $acct unreadable"
import json, os, sys, time
try:
    age = time.time() - os.path.getmtime(sys.argv[1])
except OSError:
    age = None
if age is None or not -60 <= age < 600:
    print('stale'); sys.exit()
try:
    g = {x['name']: {b['window']: b['remaining_fraction'] for b in x['buckets']} for x in json.load(open(sys.argv[1]))['command']['data']['groups']}
except Exception:
    print('quota for %s unreadable' % sys.argv[2]); sys.exit()
cl = next((v for k, v in g.items() if 'claude' in k.lower()), None)
if not cl: print('quota for %s unreadable' % sys.argv[2]); sys.exit()
low = [w for w in ('weekly', '5h') if not (isinstance(cl.get(w), (int, float)) and cl[w] >= 0.10)]
print('%s Claude %s under 10%%' % (sys.argv[2], low[0]) if low else '')
PY
  }
  why=$(jcheck)
  if [ "$why" = stale ]; then
    mkdir -p "$QUOTA_DIR" && "$REAL" -p /quota --output-format json --model "$QUOTA_MODEL" > "$qf.tmp$$" 2>/dev/null \
      && grep -q '"remaining_fraction"' "$qf.tmp$$" && mv "$qf.tmp$$" "$qf"
    rm -f "$qf.tmp$$"
    why=$(jcheck); [ "$why" = stale ] && why="quota for $acct unreadable"
  fi
  if [ -n "$why" ]; then
    echo "agy-guard: quota reached (refused (config)): judge call on $model refused ($why) (v3 #553)" >&2
    exit 75
  fi
  admit "$@"; exec "$REAL" "$@" 9>&-
fi

# A second account may be held to one model: AGY_HOME/allowed-model names it (jamesdereklomas@: the bulk model only,
# Derek 2026-10-27, so its pool goes to bulk OCR and translation; 3.8 Flash low until 2026-12-01, Gemini 4 Hydrogen low
# since, v3 #1472). A call with no --model gets it; any other is refused.
if [ -n "$AGY_HOME" ] && [ -s "$AGY_HOME/allowed-model" ]; then
  only=$(tr -d '[:space:]' < "$AGY_HOME/allowed-model")
  # An account held to a bulk model Google has since withdrawn is held to the bulk model that replaced it (v3 #1599):
  # the hold meant "bulk work only", and an automatic swap cannot edit allowed-model on four boxes.
  echo "$only" | grep -qE "$WITHDRAWN_BULK" && only="$BULK_MODEL"
  [ -z "$model" ] && { admit "$@"; exec "$REAL" "$@" --model "$only" 9>&-; }
  if [ "$model" != "$only" ]; then
    echo "agy-guard: quota reached (refused (config)): $(basename "$AGY_HOME") runs $only only, not $model" >&2
    exit 75
  fi
fi

# Claude (and GPT, the same agy pool) only once this account's Gemini pool is empty (#7545; Derek 2026-10-27/28): the
# Gemini WEEKLY bucket must be empty (remaining_fraction under 0.005, AGY_GEMINI_EMPTY in agy-cli.mjs; a spent pool
# keeps a residue such as 0.00028 and never reads exactly 0) and both Claude buckets at least 10%. Read from `/quota` (free),
# cached 10 min in $QUOTA_DIR/<account>.json, the file agy-cli.mjs agyQuota() reads and writes too, so a reset is seen
# within one cache period and the call goes back to Gemini. Fails CLOSED: an unreadable quota refuses. Checked after
# the one-model rule above: an account held to one model (allowed-model) runs that model only, Claude included.
if echo "$model" | grep -qiE '^(claude|gpt)'; then
  acct=main; [ -n "$AGY_HOME" ] && acct=$(basename "$AGY_HOME")
  qf="$QUOTA_DIR/$acct.json"
  # Prints nothing when Claude may run, "stale" when the cache is missing, older than 10 min or dated in the future
  # (a minute of clock skew allowed), else the reason it may not.
  qcheck() { python3 - "$qf" "$acct" <<'PY' 2>/dev/null || echo "quota for $acct unreadable"
import json, os, sys, time
try:
    age = time.time() - os.path.getmtime(sys.argv[1])
except OSError:
    age = None
if age is None or not -60 <= age < 600:
    print('stale'); sys.exit()
try:
    g = {x['name']: {b['window']: b['remaining_fraction'] for b in x['buckets']} for x in json.load(open(sys.argv[1]))['command']['data']['groups']}
except Exception:
    print('quota for %s unreadable' % sys.argv[2]); sys.exit()
gem = next((v for k, v in g.items() if k.lower().startswith('gemini')), {}).get('weekly')
cl = next((v for k, v in g.items() if 'claude' in k.lower()), {})
if not isinstance(gem, (int, float)): print('quota for %s unreadable' % sys.argv[2])
elif gem >= 0.005: print('%s Gemini weekly %.1f%% left' % (sys.argv[2], gem * 100))
else:
    low = [w for w in ('weekly', '5h') if not (isinstance(cl.get(w), (int, float)) and cl[w] >= 0.10)]
    print('%s Claude %s under 10%%' % (sys.argv[2], low[0]) if low else '')
PY
  }
  why=$(qcheck)
  if [ "$why" = stale ]; then
    mkdir -p "$QUOTA_DIR" && "$REAL" -p /quota --output-format json --model "$QUOTA_MODEL" > "$qf.tmp$$" 2>/dev/null \
      && grep -q '"remaining_fraction"' "$qf.tmp$$" && mv "$qf.tmp$$" "$qf"
    rm -f "$qf.tmp$$"
    why=$(qcheck); [ "$why" = stale ] && why="quota for $acct unreadable"
  fi
  if [ -n "$why" ]; then
    echo "agy-guard: quota reached (refused (config)): $model runs on agy only once the Gemini pool is empty ($why); use claude -p (#7545)" >&2
    exit 75
  fi
  admit "$@"; exec "$REAL" "$@" 9>&-
fi

if [ -z "$model" ]; then
  echo "agy-guard: no --model given; using $BULK_MODEL" >&2
  admit "$@"; exec "$REAL" "$@" --model "$BULK_MODEL" 9>&-
fi

if echo "$model" | grep -qiE '^gemini' && ! echo "$model" | grep -qiE "$FREE_GEMINI"; then
  day=$(date -u +%F)
  if [ -z "$AGY_ALLOW_HEAVY" ]; then
    echo "agy-guard: quota reached (refused): $model needs AGY_ALLOW_HEAVY=<issue> — only $BULK_MODEL runs without one (v3 #47, #1472); heavy models share the account's one Gemini pool" >&2
    exit 75
  fi
  mkdir -p "$GUARD_DIR"
  used=$(cat "$GUARD_DIR/$day.log" 2>/dev/null | wc -l)
  if [ "$used" -ge "$CAP" ]; then
    echo "agy-guard: quota reached (refused): box cap of $CAP heavy calls for $day is used ($AGY_ALLOW_HEAVY)" >&2
    exit 75
  fi
  echo "$(date -u +%FT%TZ),$model,${AGY_JOB:-?},$AGY_ALLOW_HEAVY,$PPID" >> "$GUARD_DIR/$day.log"
fi
admit "$@"; exec "$REAL" "$@" 9>&-
