#!/usr/bin/env bash
# Run a Claude Code brief HEADLESSLY on this box, in its own git worktree, inside tmux,
# so it survives Derek closing his laptop.
#   claude-job.sh start [--force-claim] <name> <brief-file> | resume <name> | status [days] | log <name> | stop <name> | sweep
#                 where (this box's load, memory, disk, live jobs: one line) | backtest (old vs new landing verdicts)
#                 move <name> [box] (stop here, checkpoint, continue as <name>-mv on another box; #70)
# Each job: worktree $WT/job-<name> on branch job-<name> (main box: on the volume since #6223; older
# jobs keep /root/sourcelibrary/.claude/worktrees/job-<name>), output dir $JOB_SCRATCH = $DATA/<name>,
# from origin/main (never the live checkout, which the hourly pull rewrites); the brief
# must use node --env-file=/root/sourcelibrary/.env.production.local for secrets.
# Log: /var/log/sourcelibrary/claude-jobs/<name>.log. Model: opus; `Model: sonnet|fable` in the brief overrides.
# ONE script for every job host. Source of truth: scripts/workers/claude-job.sh in the repo (#6358).
# Never edit /root/bin/claude-job.sh on a box: scripts/workers/install-claude-job.sh copies this file
# there after each pull (new file, then mv; live jobs are executing the old one). Twice the hand-copied
# twins drifted: on 2026-10-04 the cloudlayer copy had no `_run_resume`, so `resume` silently did nothing;
# on 2026-10-09 main had a pushed-commit fix cloudlayer lacked. How to place a job: scripts/workers/JOB-HOSTS.md.
# Host differences live in the HOST block below. On the guest hosts (cloudlayer = earthai-live, shared with
# the live Cloud Layer globe; l7a = earthai-l7a, shared with the 0.6 km archive tick; both ARM) everything
# runs inside sourcelibrary.slice (MemoryMax 14G, CPUWeight 30) so a guest job can never starve the public
# tick, and /root/sourcelibrary is a symlink to /data/scratch/sl/sourcelibrary so briefs written for the
# main box run unchanged.
#
# Why the resume loop (2026-10-01): `claude -p` ends the moment the model ends its turn;
# jobs that ended on "a watcher will tell me" never finished. Every brief gets HEADLESS
# RULES prepended, and a job that exits without its done file is resumed.
#
# Why shared node_modules + sl-tsc + reap (2026-10-01): 36 job worktrees held ~17 GB, and
# per-job `npm ci` plus full type checks (~3 GB each, several at once) were what the OOM
# killer took 12 times that day. Worktrees now symlink the checkout's node_modules,
# `sl-tsc` (flock) is the only sanctioned type check, and a DONE job with a clean, pushed
# worktree has it removed (reap_if_clean, #5534/#5536). Anything else is kept, reason logged.
set -u
# Jobs started from cron (the spare lane) get cron's bare PATH, so `sl-tsc` in /root/bin was
# "not installed" to them and two l7a jobs on 2026-10-11 skipped the type check (#6360).
case ":$PATH:" in *:/root/bin:*) ;; *) export PATH="/root/bin:$PATH" ;; esac
# The same for the Claude CLI: a brief that calls bare `claude` (run-readers.sh, claude-ocr) found none
# under cron's PATH, and spare-audit rounds stopped on a false "this claude CLI has no --restricted" (#6781).
case ":$PATH:" in *:/root/.local/bin:*) ;; *) export PATH="$PATH:/root/.local/bin" ;; esac
# ---- HOST block ----
if [ -d /data/scratch/sl/sourcelibrary ] && systemctl cat sourcelibrary.slice >/dev/null 2>&1; then
  HOST=cloudlayer; SL=/data/scratch/sl/sourcelibrary; LOGD=/data/scratch/sl/logs/claude-jobs; JD=/data/scratch/sl/claude-jobs
  [ "$(hostname)" = earthai-l7a ] && HOST=l7a
  HOST_RULES="- This host is SHARED with a live public service and capped at 14 GB for all Source Library work.
  node_modules is shared with the main checkout: NEVER run npm ci / npm install. To type-check run
  \`sl-tsc\` (one at a time, box-wide), never a bare \`npx tsc\`.
- The box is ARM64: Python ML tools (kraken, CLIP, onnx venvs) are NOT installed here; if the brief needs
  them, say so on the issue and stop."
  # Through the pace guard when it is installed (#7869): the real CLI here ran every main session unpaced.
  CLAUDE_BIN=${CLAUDE_BIN:-$([ -L /usr/local/bin/claude ] && echo /usr/local/bin/claude || echo /root/.local/bin/claude)}
  claude_capped() { systemd-run --quiet --scope --slice=sourcelibrary.slice -- "$CLAUDE_BIN" "$@"; }
  WT=$SL/.claude/worktrees; DATA=/data/scratch/sl/jobs
elif [ "$(hostname)" = gex45-1 ]; then
  # GEX45-1 (#5660): dedicated x86_64 i5-13500 (20 threads), 62 GB, RTX PRO 4000 Blackwell 24 GB, one 436 GB
  # RAID1 root and no separate volume, so everything stays under /root like main. Job output goes to
  # /root/jobs/<name>: that is the directory gex45-idle-alert.sh watches, so a running job counts as use.
  HOST=gex45; SL=/root/sourcelibrary; LOGD=/var/log/sourcelibrary/claude-jobs; JD=/root/claude-jobs
  HOST_RULES="- This box (gex45) is DEDICATED x86_64: 20 threads, 62 GB, one NVIDIA RTX PRO 4000 Blackwell (24 GB).
  node_modules is shared with the checkout: NEVER run npm ci / npm install. Type-check with \`sl-tsc\`.
- It is the only x86 box, so Python ML tools belong here. GPU stack: /root/pz (PaddleOCR-VL, vLLM 0.10.2,
  torch 2.8 cu129; vLLM needs VLLM_USE_FLASHINFER_SAMPLER=0). Run \`nvidia-smi\` before loading a model:
  the 24 GB card is shared by every job AND by other tenants of this box. Keep vLLM to
  --gpu-memory-utilization 0.6 unless the brief says the card is free, never hold VRAM idle, and stop any
  model you start before the done file. Jobs run in sourcelibrary.slice (44 GB RAM cap, CPU weight 50)."
  # Through the pace guard when it is installed (#7869): the real CLI here ran every main session unpaced.
  CLAUDE_BIN=${CLAUDE_BIN:-$([ -L /usr/local/bin/claude ] && echo /usr/local/bin/claude || echo /root/.local/bin/claude)}
  # The slice (infrastructure/systemd/gex45-sourcelibrary.slice) leaves room for the box's other tenants.
  claude_capped() { systemd-run --quiet --scope --slice=sourcelibrary.slice -- "$CLAUDE_BIN" "$@"; }
  WT=/root/worktrees; DATA=/root/jobs
else
  HOST=hetzner; SL=/root/sourcelibrary; LOGD=/var/log/sourcelibrary/claude-jobs; JD=/root/claude-jobs
  HOST_RULES="- This box has 16 GB shared by every worker. node_modules is shared with the main checkout: NEVER run
  npm ci / npm install. To type-check run \`sl-tsc\` (one at a time, box-wide), never a bare \`npx tsc\`."
  CLAUDE_BIN=${CLAUDE_BIN:-claude}
  claude_capped() { "$CLAUDE_BIN" "$@"; }
  # Disk (#6223): the 150 GB root filled to 100% on 10-01 and again on 10-07 (job worktrees + experiment
  # output in /root) while the 492 GB volume sat half empty. New worktrees and all job output go to the volume.
  VOL=/mnt/HC_Volume_105839809; WT=$VOL/worktrees; DATA=$VOL/jobs
fi
WT_OLD=$SL/.claude/worktrees  # worktrees made before #6223 stay where they are
MIN_ROOT_FREE_PCT=${MIN_ROOT_FREE_PCT:-15}  # job-where.sh skips a box under the same line
# ---- end HOST block ----
MAX_RESUMES=${MAX_RESUMES:-8}
# CLAUDE_JOB_LIB=1 `source`s the functions without running a command or making directories (tests/unit/claude-job-thrift.test.ts).
[ -n "${CLAUDE_JOB_LIB:-}" ] || mkdir -p "$LOGD" "$JD" "$WT" "$DATA"
wt_dir() { if [ -d "$WT_OLD/job-$1" ]; then echo "$WT_OLD/job-$1"; else echo "$WT/job-$1"; fi; }
root_free_gb() { df -BG --output=avail / | tail -1 | tr -dc '0-9'; }
root_free_pct() { echo $(( 100 - $(df --output=pcent / | tail -1 | tr -dc '0-9') )); }

rules() { cat <<R
HEADLESS RULES (prepended by claude-job.sh; they override anything below):
- You run as \`claude -p\` with no human and no notifications. Your session ENDS the moment you end a turn.
  Never use run_in_background, Monitor, or "I'll be notified when X finishes" — nothing will ever notify you.
- Long work: run it in the foreground (Bash timeout up to 600000 ms), or detach it with nohup writing to a
  file and then wait in the FOREGROUND with an until-loop on that file (each call <= 10 min, repeat the call).
$HOST_RULES
- SOURCE LIBRARY API: send \`-H "Authorization: Bearer \$(cat /root/.sl-internal-key)"\` on every sourcelibrary.org/api call.
  It is an internal full-tier key (no daily page budget, 300 req/min); anonymous calls stop at 500 pages/day.
  Never print, commit or post the key. Bulk reads (thousands of pages) go to Mongo directly, not the API.
- DISK: write every large or bulky output (reports, jsonl, images, model files, downloads) under
  \$JOB_SCRATCH ($DATA/$1), never in /root or the repo checkout. \$TMPDIR points there too. Gzip big reports.
  The root disk is small and shared; when it fills, every job on the box dies without a word (#6223).
  \$JOB_SCRATCH is archived to R2 and removed once nothing has touched it for 7 days: what must last goes to Mongo, a PR or R2.
- Vercel previews are opt-in (#5976, #6000): only main and preview/** branches deploy. If a human must look at
  a page, push ONCE at the end: git push origin HEAD:preview/<job-name>, and post that preview URL. Otherwise check
  locally (route harness, next dev --webpack). Never push preview/ on every commit; it holds the one build slot.
- COMMITS: always \`git commit -s\`, which signs as this checkout's git identity. Never type a Signed-off-by
  line yourself: a hand-typed trailer (e.g. the box's Claude login, team@) does not match the commit author,
  fails DCO, and a tier:auto PR then never merges (#6960, #6715 sat for days).
- Before you write the done file, \`git status --porcelain\` in your worktree must be empty: commit and push what
  is worth keeping, move scratch to \$JOB_SCRATCH, delete the rest. Anything left uncommitted or unpushed pages
  Derek at high priority as work at risk (#6358).
- DECIDE, don't ask. Every choice is one of three kinds (v3#1718); unsure between two, it is the later one.
  (1) YOURS: anything not in (2) or (3): a \$0.15 arm, copying a fix to another box, resuming after a reset,
  rejecting a model, which of two equivalent methods, public copy and wording (Derek delegated it 2026-10-15,
  no AI flourish). Take the default, do it, and log it in your FINAL message as
  \`TAKEN: <what you decided> — why: <one line> (#issue)\`.
  (2) REVIEW-AND-TAKE: a change to production or security that HAS AN UNDO: a deploy, a traffic share, a
  tier:hold merge, a withhold or a publish, a box or cron setting (a cron install: back up the crontab, append
  only, verify), a change that narrows access, doctrine, hooks, workflows. Derek is not asked. (a) Name the undo
  and check it is real. (b) Write a packet file: for each item the diff or plan, its evidence and its undo, NOT
  your conclusion. Batch what is ready; never hold a ready item to fill a batch; a reader-facing breakage goes
  alone. (c) Run \`claude-job.sh reader <packet-file>\` once per batch (it takes minutes: Bash timeout 600000):
  a fresh Fable session (Opus when this login's Fable week is at 80%) that only judges, asked for reasons NOT
  to do each item. \`READ FAILED\` means nothing may be taken. (d) No blocking
  objection: do it and verify it. An objection: fix it, or raise that one item as a DECISION; a blocked item
  never holds the rest. If a reader-facing change goes wrong, undo it first and report second. (e) Report each
  on its own issue and in your FINAL message, what it means first:
  \`TAKEN after review: <what it means for readers, the bill and safety> — undo: <how> (#issue)\`.
  The wrapper keeps these lines in taken.txt (\`box.sh <box> taken\`); a line with no read behind it is a false report.
  (3) DEREK'S WORD, never taken whatever the read says: it cannot be undone (deleting or migrating data or
  files), spends above the \$20 floor or adds a recurring cost, contacts outside people or changes copy Derek
  wrote himself, or WIDENS access (a new login, key or grant; a guard or alarm removed or loosened). End your
  FINAL message with one line each, a yes/no question with what happens meanwhile:
  \`DECISION: <question> — default: <recommended answer> (#issue)\`. The wrapper collects them into
  $JD/decisions.txt for the morning digest and posts each on the issue it names; they do not page. Ask each
  question once, end the line with the issue it belongs to, and read that issue first: it may already be answered (#8551).
- SITUATION: \`/root/bin/situation\` prints every box's running and stopped jobs, red cron lanes, standing stops,
  Gemini pools, Claude accounts, recent alarms and the open decisions in ~7 s (\`--box=<name>\`, \`--hours=N\`).
  Run it before you start, stop, move or blame anything shared (a lane, a pool, a box, another job), and believe
  it over a doc or a brief that says what is running.
- A STEP THAT MUST RUN ON ANOTHER BOX (restart a process there, read its files): you cannot ssh there, but you
  can start a job there. Write a short brief (Lands:/PR: header lines, the exact commands, how to verify) and run
  \`/root/bin/box.sh <main|cloudlayer|l7a|gex45> start <job-name> < brief.txt\`; name that job in your report.
  Never leave such a step as instructions in a comment: nobody owns them (#5942: a restart written up on
  2026-11-03 waited 8 days while the process it named hung).
- INBOX: Derek's sessions can steer you mid-run with \`claude-job.sh note $1 "<message>"\`, which appends to
  $JD/$1.inbox. Run \`cat $JD/$1.inbox 2>/dev/null\` at the start of each new step, before each report you
  post, and before the done file. A note overrides the brief where they conflict. Name the notes you acted
  on in your next issue/PR comment (#6534).
- FRESH SESSION PER STAGE (#7869): every turn re-reads the whole context, and those cache reads were 53% of job
  cost. At each stage boundary (a step of the brief finished, a commit pushed, a report posted) run
  \`claude-job.sh ctx $1\`. If it says FRESH and work remains, write $JD/$1.state.md (under 60 lines: what is
  done, with PR/commit/comment links; what is next; the paths, branches and scratch files that matter; detached
  processes and their output files; inbox notes acted on) and end your turn WITHOUT the done file. The wrapper
  starts a fresh session in this worktree with the brief and that file. Never mid-step.
- Subagents run on Sonnet (CLAUDE_CODE_SUBAGENT_MODEL) unless the brief has a \`Subagents: opus — <why>\` line.
  An Agent call that judges, reads page images or translates passes \`model: "opus"\` itself, which overrides that
  default; a skill's "Opus reviewer" without it would silently run on Sonnet and change what the measurement means.
- A session past about 300K context is compacted automatically, mid-step if need be, and keeps only a short summary
  (measured: 184K down to 7K). Keep what you need in files, and re-read your brief ($JD/$1.brief.txt) if it happens.
- When the brief's definition of done is met (or you hit a STOP condition it names), run:
  touch $JD/$1.done   — and only then end. Exiting without it makes the wrapper resume you.
R
skill_note "$1"
}

# `Skill: <name>[, <name>]` brief header line (#6553): a job uses a repo skill only when its brief names one (370
# job transcripts on cloudlayer: `review` was the only skill ever invoked, in 6 sessions). The named skills are put
# into the prompt as an instruction, and one that is not in .claude/skills/ is said so at start.
brief_skills() {  # $1 brief file -> skill names, one per line
  brief_header Skill "$1" | tr ',' '\n' | sed -E 's/^[[:space:]/]+//; s/[[:space:]]+$//' | grep -E '^[A-Za-z0-9:_-]+$'
}
skill_note() {  # $1 job name -> the SKILLS block for the prompt, or nothing
  local sk; sk=$(brief_skills "$JD/$1.brief.txt" | paste -sd, | sed 's/,/, /g')
  [ -n "$sk" ] || return 0
  cat <<S
- SKILLS (the brief's \`Skill:\` line): $sk. Invoke each with the Skill tool BEFORE the step it covers and follow
  it; where it runs a script (a check, a score), that script's pass is part of the definition of done. Say in your
  final message which skill steps ran, and any rule it waived and why.
S
}


# Remove a finished job's worktree so checkouts stop filling the root disk (#5534, #5536 point 2).
# Only when ALL hold, else it is kept and the reason logged: the job wrote its done file; nothing
# uncommitted AND nothing gitignored is left (scratch data such as scratch/ or scripts/output is
# ignored by git, so `status --ignored` is what sees it); HEAD is on a branch whose commits are on
# origin (or it has none beyond origin/main); no live process has a file open inside it.
# `git worktree remove` without --force keeps the branch. Disable: JOB_KEEP_WORKTREE=1.
reap_if_clean() {
  local name="$1" d="$(wt_dir "$1")" log="$LOGD/$1.log" why=""
  [ -n "${JOB_KEEP_WORKTREE:-}" ] && return
  [ -f "$JD/$name.done" ] || return
  cd /root
  local left; left=$(git -C "$d" status --porcelain --ignored 2>/dev/null | grep -vE '(node_modules/?|src/lib/vendor(/lamejs-bundle\.js|/)?|\.vercel/?|tsconfig\.tsbuildinfo|next-env\.d\.ts|\.next/)$' | head -3 | tr '
' ' ')
  [ -n "$left" ] && why="uncommitted or ignored files: $left"
  local br; br=$(git -C "$d" rev-parse --abbrev-ref HEAD 2>/dev/null)
  if [ -z "$why" ] && [ -n "$(git -C "$d" log --oneline origin/main..HEAD 2>/dev/null)" ]; then
    if [ "$br" = "HEAD" ]; then why="detached HEAD with commits"
    elif git -C "$d" fetch -q origin "$br" 2>/dev/null && git -C "$d" merge-base --is-ancestor HEAD FETCH_HEAD; then :
    elif for r in sourcelibrary-v3 sourcelibrary-v2; do [ "$(gh pr list --repo "Embassy-of-the-Free-Mind/$r" --head "$br" --state merged --json number --jq length 2>/dev/null)" = "1" ] && break; done; then :  # squash-merged, branch deleted
    else why="branch $br not pushed"; fi
  fi
  [ -z "$why" ] && lsof +D "$d" >/dev/null 2>&1 && why="a live process has files open inside"
  if [ -n "$why" ]; then echo "[claude-job] worktree KEPT: $why" >> "$log"; return; fi
  [ -L "$d/node_modules" ] && rm -f "$d/node_modules"  # shared symlink: never let a removal reach through it
  git -C "$SL" worktree remove "$d" >> "$log" 2>&1 && echo "[claude-job] worktree removed (branch $br kept) $(date -u +%FT%TZ)" >> "$log"
}

# Did a DONE job LAND its result? (Derek 2026-10-04: "how do we know we collect them?") The done
# file is the job's own word; the 2026-09-11 per-language study "finished" in a worktree whose
# session died before committing, and its result sat unseen for two weeks.
#
# The landing contract (#6358). A brief declares it in two header lines (first 15 lines of the brief):
#   Lands: #NNNN      the issue the job reports on (`Lands: none` = no comment is expected)
#   PR: yes|no        whether a pull request is expected
#   Skill: <name>     optional (#6553): repo skills the job must use; put into the prompt by skill_note()
# Without them the wrapper guesses: the issue is the number the job NAME ends in, else the first #NNNN
# in the brief; a PR is expected only if the worktree holds commits beyond main. Why headers: by
# 2026-10-09, 58 of 113 finished jobs on the main box had paged "did NOT land" at high priority. The
# first #NNNN in a brief is often a cross-reference (second-reader-pilot-6338 was checked against #6345),
# and a PR was demanded of any brief containing the word "PR", including "no PR is expected".
#
# Two severities, because they are two different questions:
#   AT-RISK  work exists only on this box: uncommitted files, or commits on no remote. Pages high.
#   REPORT   the comment or the PR was not found. Usually a wrong guess. Low, plus the morning digest.
# Prints "ok <pr-url> [contract]", "AT-RISK: <what> [contract]" or "REPORT: <what> [contract]".
# Never fails the job. Test one: `claude-job.sh _land <name>`; all of them: `claude-job.sh backtest`.
# Code, PRs and new issues live in the private repo; issues opened before the 2026-11-12 move stay on
# the public one (written v2#N). issue_repo picks the repo an issue number belongs to.
REPO=Embassy-of-the-Free-Mind/sourcelibrary-v3
REPO_V2=Embassy-of-the-Free-Mind/sourcelibrary-v2
issue_repo() {  # $1 issue number, $2 optional "v2" -> the repo holding it (v3 when it exists there, else v2)
  [ "$2" = v2 ] && { echo "$REPO_V2"; return; }
  gh issue view "$1" --repo "$REPO" --json number >/dev/null 2>&1 && echo "$REPO" || echo "$REPO_V2"
}
brief_header() {  # $1 key, $2 brief file -> the value of the first "Key: value" header line
  head -15 "$2" 2>/dev/null | grep -m1 -iE "^[[:space:]]*$1:[[:space:]]" | sed -E 's/^[^:]*:[[:space:]]*//; s/[[:space:]]+$//'
}
landing_contract() {  # $1 name, $2 brief file -> sets LC_ISSUE (number | none | ""), LC_ISSUE_SRC, LC_PR (yes | no | auto)
  local v; LC_ISSUE=""; LC_ISSUE_SRC=""; LC_ISSUE_REPO=""; LC_PR=auto
  v=$(brief_header Lands "$2")
  if echo "$v" | grep -qiE '^(none|no|n/a|-)([^a-z]|$)'; then LC_ISSUE=none; LC_ISSUE_SRC="Lands header"
  # A Lands header names its issue outright, so one digit is enough: v3 began at #1 on 2026-11-12 (#90).
  # Prefer the number after '#' (so the 2 in "v2#7860" is not read as the issue), else the first bare
  # number; leading zeros are dropped ("#090" is 90). The job-name and first-number guesses keep 4-5 digits.
  elif echo "$v" | grep -qE '(^|[^A-Za-z0-9])[0-9]{1,5}([^0-9]|$)'; then
    LC_ISSUE=$(echo "$v" | grep -oE '#[0-9]{1,5}' | head -1 | tr -d '#')
    [ -n "$LC_ISSUE" ] || LC_ISSUE=$(echo "$v" | grep -oE '(^|[^A-Za-z0-9])[0-9]{1,5}([^0-9]|$)' | head -1 | tr -dc '0-9')
    LC_ISSUE=$(echo "$LC_ISSUE" | sed -E 's/^0+([0-9])/\1/'); LC_ISSUE_SRC="Lands header"
  else
    LC_ISSUE=$(echo "$1" | grep -oE '(^|-)[0-9]{4,5}[a-z]?(-|$)' | tail -1 | tr -dc '0-9')
    if [ -n "$LC_ISSUE" ]; then LC_ISSUE_SRC="job name"
    else LC_ISSUE=$(grep -oE '#[0-9]{4,5}' "$2" 2>/dev/null | head -1 | tr -d '#'); [ -n "$LC_ISSUE" ] && LC_ISSUE_SRC="first number in brief"; fi
  fi
  case "$LC_ISSUE" in ""|none) ;; *) LC_ISSUE_REPO=$(issue_repo "$LC_ISSUE" "$(echo "$v" | grep -qiE 'v2#' && echo v2)") ;; esac
  v=$(brief_header PR "$2" | tr 'A-Z' 'a-z')
  case "$v" in yes*) LC_PR=yes ;; no*) LC_PR=no ;; esac
}
pr_of() {  # $1 head branch -> "<url> <head sha>" of its newest PR in any state, or nothing
  gh pr list --repo "$REPO" --head "$1" --state all --json url,headRefOid --jq '.[0] // empty | "\(.url) \(.headRefOid)"' 2>/dev/null
}
# Uncommitted files whose content is on no remote. A job sometimes builds in its worktree and lands the
# same files from another branch or clone: embed-integrity-6175b paged for seven uncommitted files, each
# byte-identical to what PR #6273 had merged. A file is landed when its blob equals origin/main's at that
# path, or appears in any commit pushed to origin since the job started. Anything else (and a deletion)
# is listed. Reads at most 500 paths.
pushed_blobs() {  # $1 worktree, $2 job start (ISO) -> every blob in a commit pushed to origin since then
  git -C "$1" log --remotes=origin --since="$2" --raw --no-abbrev --no-renames --format= 2>/dev/null | awk '$4 ~ /^[0-9a-f]+$/ {print $4}' | sort -u
}
dirty_not_landed() {  # $1 worktree, $2 job start (ISO) -> one path per line
  local d="$1" seen l f h; seen=$(mktemp)
  pushed_blobs "$d" "$2" > "$seen"
  git -C "$d" status --porcelain -uall 2>/dev/null | grep -vE '(node_modules|src/lib/vendor/lamejs-bundle\.js|\.vercel/.*)$' | head -500 | while IFS= read -r l; do
    f=${l:3}; f=${f##* -> }
    if [ -f "$d/$f" ]; then
      h=$(cd "$d" && git hash-object -- "$f" 2>/dev/null)
      [ -n "$h" ] && [ "$h" = "$(git -C "$d" rev-parse -q --verify "origin/main:$f" 2>/dev/null)" ] && continue
      [ -n "$h" ] && grep -qx "$h" "$seen" && continue
    fi
    echo "$f"
  done
  rm -f "$seen"
}
# The same test for commits on no remote. A squash merge puts the job's files on main and deletes its
# branch, so the commits are then on no branch at all; a job that opens its PR from a second clone leaves
# the same shape. Of twelve such worktrees checked by hand on 2026-10-09, twelve held nothing that was not
# already on GitHub (#6358). For every path those commits touch: the file as it stands at HEAD is landed
# when its blob equals origin/main's at that path or appears in a commit pushed since the job started; a
# path HEAD deleted is landed when origin/main lacks it too. Prints the paths that are not landed.
unpushed_not_landed() {  # $1 worktree, $2 job start (ISO) -> one path per line
  local d="$1" seen f h; seen=$(mktemp)
  pushed_blobs "$d" "$2" > "$seen"
  git -C "$d" log HEAD --not --remotes=origin --name-only --no-renames --format= -z 2>/dev/null | sort -zu | while IFS= read -r -d '' f; do
    [ -n "$f" ] || continue
    h=$(git -C "$d" rev-parse -q --verify "HEAD:$f" 2>/dev/null)
    if [ -z "$h" ]; then git -C "$d" rev-parse -q --verify "origin/main:$f" >/dev/null 2>&1 || continue
    else
      [ "$h" = "$(git -C "$d" rev-parse -q --verify "origin/main:$f" 2>/dev/null)" ] && continue
      grep -qx "$h" "$seen" && continue
    fi
    echo "$f"
  done
  rm -f "$seen"
}
landing_check() {
  local name="$1" d="$(wt_dir "$1")" brief="$JD/$1.brief.txt" risk="" rep="" since br="" ahead=0 nc p1="" p2="" pr="" dirty unp unl h
  [ -f "$brief" ] || { echo "REPORT: no brief file $brief"; return; }
  since=$(date -u -d "@$(stat -c %Y "$brief")" +%FT%TZ)
  landing_contract "$name" "$brief"
  if [ -d "$d" ]; then
    git -C "$d" fetch -q origin 2>/dev/null
    br=$(git -C "$d" rev-parse --abbrev-ref HEAD 2>/dev/null)
    ahead=$(git -C "$d" rev-list --count origin/main..HEAD 2>/dev/null)
  fi
  # 1. The report: a comment on the contract's issue, made after the job started.
  if [ "$LC_ISSUE" = none ]; then :
  elif [ -n "$LC_ISSUE" ]; then
    if nc=$(gh issue view "$LC_ISSUE" --repo "$LC_ISSUE_REPO" --json comments --jq "[.comments[] | select(.createdAt >= \"$since\")] | length" 2>/dev/null); then
      [ "${nc:-0}" -gt 0 ] || rep="$rep no comment on #$LC_ISSUE since start;"
    else rep="$rep could not read #$LC_ISSUE (gh failed);"; fi
  else rep="$rep brief names no issue (add a 'Lands: #NNNN' line);"; fi
  # 2. The PR. Jobs often open it from another branch (fix/…-5517, eval/…-6141), so look under the
  # job branch, the branch the worktree is on, and any PR naming the issue opened since the brief
  # (without that, 21 of 78 pages on 2026-10-07 were false, #6181).
  p1=$(pr_of "job-$name")
  [ -n "$br" ] && [ "$br" != HEAD ] && [ "$br" != main ] && [ "$br" != "job-$name" ] && p2=$(pr_of "$br")
  pr=${p2%% *}; [ -n "$pr" ] || pr=${p1%% *}
  [ -z "$pr" ] && [ -n "$LC_ISSUE" ] && [ "$LC_ISSUE" != none ] && pr=$(gh pr list --repo "$REPO" --state all --search "$LC_ISSUE created:>=${since%T*}" --json url,headRefName,title,body,createdAt \
      --jq "[.[] | select(.createdAt >= \"$since\") | select((.headRefName + \" \" + .title + \" \" + .body) | test(\"(^|[^0-9])$LC_ISSUE([^0-9]|\$)\"))][0].url // empty" 2>/dev/null)
  if [ -z "$pr" ]; then
    if [ "$LC_PR" = yes ]; then rep="$rep no PR (brief says PR: yes);"
    elif [ "$LC_PR" = auto ] && [ "${ahead:-0}" -gt 0 ]; then rep="$rep $ahead commit(s) beyond main but no PR;"; fi
  fi
  # 3. Work at risk: it exists only in this worktree. A commit counts as pushed when some remote branch
  # holds it (jobs push under other names: eleven false "unpushed" on 2026-10-07), when it is the head
  # of a PR, or when every file it touched is on GitHub already (unpushed_not_landed).
  if [ -d "$d" ]; then
    dirty=$(dirty_not_landed "$d" "$since")
    [ -n "$dirty" ] && risk="$risk $(echo "$dirty" | wc -l) uncommitted file(s) in $d ($(echo "$dirty" | head -3 | tr '\n' ' ' | sed 's/ $//'));"
    unp=$(git -C "$d" rev-list --count HEAD --not --remotes=origin 2>/dev/null); h=$(git -C "$d" rev-parse HEAD 2>/dev/null)
    if [ "${unp:-0}" -gt 0 ]; then
      case " $p1 $p2 " in *" $h "*) ;; *)
        unl=$(unpushed_not_landed "$d" "$since")
        [ -n "$unl" ] && risk="$risk $unp unpushed commit(s) on $br ($(echo "$unl" | wc -l) file(s) on no remote: $(echo "$unl" | head -3 | tr '\n' ' ' | sed 's/ $//'));" ;;
      esac
    fi
  fi
  local c="[#${LC_ISSUE:-?} from ${LC_ISSUE_SRC:-nothing}; PR: $LC_PR]"
  if [ -n "$risk" ]; then echo "AT-RISK:$risk${rep:+ also:$rep} $c"
  elif [ -n "$rep" ]; then echo "REPORT:$rep $c"
  else echo "ok ${pr:-no PR expected} $c"; fi
}

# Checkpoint on every exit that is not DONE (#6360 fix 1): GAVE UP, a weekly cap, stopped, died twice.
# On 2026-10-09 cli38-xl-6331 and judge-fable-6182b ended on a limit with scores and scripts uncommitted;
# they were saved by hand. Commits whatever the worktree holds (git's ignore rules apply; the shared
# node_modules link, the vendored bundle, .vercel and files over 5 MB are left out) and pushes it to the
# job's branch, or to <branch>-checkpoint-<time> when that push is refused. --no-verify: a failing hook
# must not cost the results. Prints the branch it pushed to, or nothing. Never fails the caller.
checkpoint() {  # $1 name, $2 why
  local name="$1" d="$(wt_dir "$1")" log="$LOGD/$1.log" br big to
  [ -d "$d" ] || return 0
  ( cd "$d" || exit 0
    git add -A -- . ':!node_modules' ':!src/lib/vendor/lamejs-bundle.js' ':!.vercel' 2>/dev/null
    big=$(git diff --cached --name-only -z 2>/dev/null | xargs -0 -I{} find {} -maxdepth 0 -type f -size +5M 2>/dev/null)
    [ -n "$big" ] && echo "$big" | while IFS= read -r f; do git reset -q -- "$f"; done
    git diff --cached --quiet || git commit -q -s --no-verify -m "checkpoint: job $name ended without DONE ($2)

Committed by claude-job.sh so the work survives the job (#6360).${big:+ Left out (over 5 MB): $(echo "$big" | tr '\n' ' ')}" >/dev/null 2>&1
    [ -n "$(git rev-list HEAD --not --remotes=origin 2>/dev/null | head -1)" ] || exit 0
    br=$(git rev-parse --abbrev-ref HEAD 2>/dev/null); [ "$br" = HEAD ] && br="job-$name"
    to="$br"
    git push -q origin "HEAD:refs/heads/$to" >/dev/null 2>&1 || { to="$br-checkpoint-$(date -u +%Y%m%d%H%M)"; git push -q origin "HEAD:refs/heads/$to" >/dev/null 2>&1 || to=""; }
    if [ -n "$to" ]; then echo "[claude-job] checkpoint pushed to $to ($2) $(date -u +%FT%TZ)" >> "$log"; echo "$to"
    else echo "[claude-job] checkpoint push FAILED ($2) $(date -u +%FT%TZ)" >> "$log"; fi
  )
  return 0
}

# Jobs run `claude -p --permission-mode acceptEdits`, which allows edits and nothing else: every shell
# command, the `touch <name>.done` included, needs "Bash" in the user settings' allow-list. On 2026-10-09
# earthai-l7a read ready=yes with no permissions block, and its first job looped, unable to write its done
# file (#6358). True when the allow-list holds a bare Bash rule or the default mode skips the prompt.
can_run_bash() {  # [$1 settings file]
  python3 -c '
import json, sys
p = json.load(open(sys.argv[1])).get("permissions") or {}
ok = any(a in ("Bash", "Bash(*)") for a in p.get("allow") or []) or p.get("defaultMode") == "bypassPermissions"
sys.exit(0 if ok else 1)' "${1:-/root/.claude/settings.json}" 2>/dev/null
}

# The login a job is about to run on must carry the job permission profile (v3#176). On 2026-11-12 four
# jobs were started with JOB_CLAUDE_HOME=/root/.claude-derek, whose settings.json held a hook and no
# permissions block: `start` accepted it, every job was refused almost every command, two gave up within
# minutes and about 14 DECISION lines asked for a re-dispatch. `where` only ever checked the box's own login.
# Prints why and returns 1 when the login has no settings.json, cannot run Bash, or lacks an allow rule the
# box's own login has. Skip: JOB_IGNORE_PROFILE=1. JOB_PROFILE_REF names the reference file (tests).
login_profile_gap() {  # [$1 config dir, default the login in use]
  local s="${1:-${CLAUDE_CONFIG_DIR:-/root/.claude}}/settings.json" ref="${JOB_PROFILE_REF:-/root/.claude/settings.json}" missing
  [ -f "$s" ] || { echo "$s does not exist"; return 1; }
  python3 -c 'import json, sys; json.load(open(sys.argv[1]))' "$s" 2>/dev/null || { echo "$s is not valid JSON"; return 1; }
  can_run_bash "$s" || { echo "$s has no Bash rule in permissions.allow"; return 1; }
  if [ ! -f "$ref" ] || [ "$s" -ef "$ref" ]; then return 0; fi
  missing=$(python3 -c '
import json, sys
def perms(f): return json.load(open(f)).get("permissions") or {}
mine, ref = perms(sys.argv[1]), perms(sys.argv[2])
if mine.get("defaultMode") != "bypassPermissions":
    print(" ".join(r for r in ref.get("allow") or [] if r not in (mine.get("allow") or [])))' "$s" "$ref" 2>/dev/null)
  [ -z "$missing" ] && return 0
  echo "$s lacks allow rules the box's own login has: $missing"; return 1
}
refuse_login_without_profile() {  # exits 9 when the login in use cannot run a job
  [ -n "${JOB_IGNORE_PROFILE:-}" ] && return 0
  local why; why=$(login_profile_gap) && return 0
  echo "REFUSED: the Claude login this job would run on lacks the job permissions ($why)."
  echo "  Jobs run with --permission-mode acceptEdits, so a tool that is not in the allow list is refused and the job loops."
  echo "  Start it on the box's own login or one that carries the same permissions block (JOB-HOSTS.md), or JOB_IGNORE_PROFILE=1."
  exit 9
}

# Fix 2 (placement half): the box's own account, from the climits meter (#6359). The meter runs on the
# main box and box.sh push-limits copies it to the others every 5 min, so the account is looked up by this
# box's own Claude login, not by the meter's. Prints the weekly all-models percent, or nothing when the
# meter is absent, stale (> 30 min) or unreadable.
weekly_pct() {  # $1 the limit key, default the all-models week
  local f=${CLAUDE_LIMITS_FILE:-/root/.claude-limits/latest.json} key=${1:-weekly_all:all}
  [ -f "$f" ] && [ -n "$(find "$f" -mmin -30 2>/dev/null)" ] || return 0
  python3 -c '
import json, sys
d = json.load(open(sys.argv[1])); me = d.get("claude_code_account")
try: me = json.load(open(sys.argv[2]))["oauthAccount"]["emailAddress"] or me
except Exception: pass
for a in d.get("accounts", []):
    if a.get("email") == me and a.get("ok"):
        for l in a.get("limits", []):
            if l.get("key") == sys.argv[3]: print(int(l.get("percent") or 0))
' "$f" "$(claude_json)" "$key" 2>/dev/null | head -1
}
# Spend-down (v3 #1949, Derek 2026-12-08: "I want to leave 10% that I can use if necessary -- but if I want to spend it
# down, I want to"). The last 10% of a week is Derek's reserve; he releases it by calling `drain on` (here, or on
# every box from the laptop with scripts/workers/drain-week.sh). A flag is a file in DRAIN_DIR named for the login's
# email, or `all`, holding the UTC time it was set. It counts only inside the week it was set in: set after this
# login's week began (reset minus 7 days) and before the reset. So it lapses at the reset by itself, and the next
# week starts with the reserve back. No meter reading = no flag (and no weekly check either, as before).
DRAIN_DIR=${DRAIN_DIR:-/root/.claude-limits/drain}
drain_active() {  # exit 0 when this login's reserve has been released for the current week
  local f=${CLAUDE_LIMITS_FILE:-/root/.claude-limits/latest.json}
  [ -d "$DRAIN_DIR" ] && [ -f "$f" ] && [ -n "$(find "$f" -mmin -30 2>/dev/null)" ] || return 1
  python3 -c '
import json, os, sys
from datetime import datetime, timezone, timedelta
def t(s): return datetime.fromisoformat(s.strip().replace("Z", "+00:00"))
d = json.load(open(sys.argv[1])); me = d.get("claude_code_account")
try: me = json.load(open(sys.argv[2]))["oauthAccount"]["emailAddress"] or me
except Exception: pass
reset = None
for a in d.get("accounts", []):
    if (a.get("email") or "").lower() == (me or "").lower() and a.get("ok"):
        for l in a.get("limits", []):
            if l.get("key") == "weekly_all:all" and l.get("resets_at"): reset = t(l["resets_at"])
now = datetime.now(timezone.utc)
if not me or reset is None or now >= reset: sys.exit(1)
for name in ((me or "").lower(), "all"):
    try: set_at = t(open(os.path.join(sys.argv[3], name)).read())
    except Exception: continue
    if reset - timedelta(days=7) <= set_at < reset: sys.exit(0)
sys.exit(1)
' "$f" "$(claude_json)" "$DRAIN_DIR" 2>/dev/null
}
# Every account on the meter whose reserve is released this week, comma-joined (lowercase), for `where`'s drain=
# field: job-where.sh scores each login row on the laptop and needs the same answer drain_active gives here.
drain_released() {
  local f=${CLAUDE_LIMITS_FILE:-/root/.claude-limits/latest.json}
  [ -d "$DRAIN_DIR" ] && [ -f "$f" ] && [ -n "$(find "$f" -mmin -30 2>/dev/null)" ] || return 0
  python3 -c '
import json, os, sys
from datetime import datetime, timezone, timedelta
def t(s): return datetime.fromisoformat(s.strip().replace("Z", "+00:00"))
d = json.load(open(sys.argv[1])); now = datetime.now(timezone.utc); out = []
def flag(name):
    try: return t(open(os.path.join(sys.argv[2], name)).read())
    except Exception: return None
for a in d.get("accounts", []):
    e = (a.get("email") or "").lower()
    w = next((l for l in a.get("limits", []) if l.get("key") == "weekly_all:all" and l.get("resets_at")), None)
    if not e or not a.get("ok") or not w: continue
    reset = t(w["resets_at"])
    if now >= reset: continue
    if any(s and reset - timedelta(days=7) <= s < reset for s in (flag(e), flag("all"))): out.append(e)
print(",".join(sorted(set(out))))
' "$f" "$DRAIN_DIR" 2>/dev/null
}
drain_cmd() {  # drain on|off|status [email|all]: release or keep this box's reserve for the current week
  local what=${1:-status} who; who=$(echo "${2:-all}" | tr 'A-Z' 'a-z')
  case "$who" in */*|.*|"") echo "drain: '$who' is not an email or all" >&2; return 2 ;; esac
  case "$what" in
    on) mkdir -p "$DRAIN_DIR" && date -u +%FT%TZ > "$DRAIN_DIR/$who" && echo "drain on: $who (until its weekly reset)" ;;
    off) rm -f "$DRAIN_DIR/$who" && echo "drain off: $who" ;;
    status) ls "$DRAIN_DIR" 2>/dev/null | while read -r n; do echo "drain flag: $n set $(cat "$DRAIN_DIR/$n")"; done
      drain_active && echo "this login: reserve released (cap ${DRAIN_WEEKLY_PCT}%)" || echo "this login: reserve kept (cap ${MAX_WEEKLY_PCT}%)" ;;
    *) echo "usage: claude-job.sh drain on|off|status [email|all]" >&2; return 2 ;;
  esac
}
# The independent read of review-and-take (v3#1718). Fable judges; when this login's Fable week is at 80% or more
# the reader is Opus. No meter (absent, stale, account not in it) reads as Fable. READER_MODEL overrides.
reader_model() {
  local f; f=$(weekly_pct weekly_scoped:Fable)
  if [ -n "${READER_MODEL:-}" ]; then echo "$READER_MODEL"
  elif [ -n "$f" ] && [ "$f" -ge "${READER_OPUS_AT:-80}" ]; then echo claude-opus-5-5
  else echo claude-fable-5-2; fi
}
reader_prompt() { cat <<'P'
You are the independent reader for a batch of changes someone else wants to make to a production system. You
only judge. You change nothing: no edits, no commits, no comments, no merges, no writes of any kind.
For each item in the packet below, look for reasons NOT to do it: a claim the evidence does not support, an undo
that would not really put things back, a way readers, the bill or safety could be hurt, something the packet
leaves out. Also say if an item is not reversible at all, deletes or migrates data, spends more than $20 or adds
a recurring cost, contacts outside people, or widens access: such an item is not for this process, whatever
its merits.
The packet is your evidence. Do not survey the repository. You may check a specific doubt with read-only
commands (gh pr diff, gh issue view, git show, reading one file), at most about 15 tool calls in all; for
anything larger send a subagent, not yourself.
Answer per item, in the packet's order, in this shape:
  ITEM <n>: BLOCK | NO BLOCKING OBJECTION
  Reasons not to do it: <the strongest first; "none found" is allowed only after you looked>
  Before or after taking it: <a condition or a check, or "nothing">
Then one last line: what you could not check.

THE PACKET
P
}
# It judges only by its prompt: the file-edit tools are off, but it has the job's own shell. A read counts only when
# it gives a verdict line for at least one item (a limit notice or a cut-off answer is ordinary text, and has none).
# Every read is kept in $JD/reads/, so a `TAKEN after review` line can be traced to the read behind it.
run_reader() {  # $1 packet file -> the read on stdout, then one READ line with the model, tokens, turns and the kept copy
  local model out keep; model=$(reader_model); out=$(mktemp "${TMPDIR:-/tmp}/reader.XXXXXX")
  mkdir -p "$JD/reads" 2>/dev/null; keep="$JD/reads/$(date -u +%Y%m%dT%H%M%SZ)-$$.txt"
  { reader_prompt; cat "$1"; } | CLAUDE_CODE_SUBAGENT_MODEL=sonnet claude_capped -p --model "$model" \
    --disallowedTools Edit Write NotebookEdit --output-format json > "$out" 2>"$out.err" || true
  python3 - "$out" "$model" "$keep" <<'PY'
import json, re, sys
try: d = json.load(open(sys.argv[1]))
except Exception as e:
    print("READ FAILED: no answer from the reader (%s). Nothing may be taken on this read." % e); sys.exit(4)
if isinstance(d, list): d = next((x for x in reversed(d) if isinstance(x, dict) and x.get("type") == "result"), {})
text = d.get("result") or ""
if d.get("is_error") or not text.strip():
    print("READ FAILED: %s. Nothing may be taken on this read." % (text.strip()[:300] or "empty answer")); sys.exit(4)
if not re.search(r"ITEM\s+\S+\s*:\s*\**\s*(BLOCK|NO BLOCKING OBJECTION)", text):
    print(text.rstrip()); print("READ FAILED: the answer has no verdict line for any item. Nothing may be taken on this read."); sys.exit(4)
u = d.get("usage") or {}
tok = sum(int(u.get(k) or 0) for k in ("input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"))
last = "READ: model=%s tokens=%d turns=%s kept=%s" % (sys.argv[2], tok, d.get("num_turns", "?"), sys.argv[3])
try: open(sys.argv[3], "w", encoding="utf-8").write(text.rstrip() + "\n" + last + "\n")
except OSError: last = last.rsplit(" kept=", 1)[0] + " kept=no"
print(text.rstrip()); print(last)
PY
  local rc=$?; [ $rc -eq 0 ] || head -c 400 "$out.err" >&2; rm -f "$out" "$out.err"; return $rc
}
MAX_WEEKLY_PCT=${MAX_WEEKLY_PCT:-90}
# Derek's reserve (#1949, drain_active above): a start is refused at MAX_WEEKLY_PCT (90), or at DRAIN_WEEKLY_PCT (99)
# once he has released the reserve for this login's week. Without the flag the only way past 90% was
# JOB_IGNORE_LIMIT, an override that a reviewing agent refuses to set, and rightly: the 10% is his to release.
DRAIN_WEEKLY_PCT=${DRAIN_WEEKLY_PCT:-99}
weekly_cap() { if drain_active; then echo "$DRAIN_WEEKLY_PCT"; else echo "$MAX_WEEKLY_PCT"; fi; }

# Burn alarm (#1863). On 2026-12-03/04 the USTC judge (#1804) took team@ from 16% to 76% of its week in seven hours,
# and nothing paged: the weekly cap only stops a job at MAX_WEEKLY_PCT, after the spend. While a job runs, this
# compares its login's weekly % with the value at the job's start and pages once per JOB_BURN_ALERT (15) points
# gained, naming the brief's own `Cost:` estimate when it has one. Other jobs on the same login move the same meter,
# so the page lists the box's live jobs; the ledger's week_pct (job-ledger.sh) tells them apart afterwards.
JOB_BURN_ALERT=${JOB_BURN_ALERT:-15}
burn_watch() {  # $1 job name; runs in the background for the life of run()
  local name="$1" w0 w next est live
  w0=$(weekly_pct); [ -n "$w0" ] || w0=""
  next=$JOB_BURN_ALERT
  est=$(head -15 "$JD/$name.brief.txt" 2>/dev/null | grep -m1 -iE '^[[:space:]]*Cost:' | sed -E 's/^[^:]*:[[:space:]]*//' | cut -c1-80)
  while sleep "${JOB_BURN_EVERY:-600}"; do
    tmux has-session -t "=job-$name" 2>/dev/null || exit 0   # the job was stopped or ended: never page for it
    w=$(weekly_pct); [ -n "$w" ] || continue
    if [ -z "$w0" ] || [ "$w" -lt "$w0" ]; then w0=$w; next=$JOB_BURN_ALERT; continue; fi   # first reading, or the week reset
    if [ $((w - w0)) -ge "$next" ]; then
      live=$(tmux ls -F '#{session_name}' 2>/dev/null | sed -n 's/^job-//p' | paste -sd ' ' - | cut -c1-200)
      ntfy_job high moneybag "Job $name has used $((w - w0)) points of its login's week ($HOST)" \
        "Login week ${w0}% -> ${w}% since the job started. Brief's estimate: ${est:-none stated}. Live jobs on $HOST: ${live:-?}. Stop it: claude-job.sh stop $name"
      echo "[claude-job] burn alarm: login week ${w0}% -> ${w}% $(date -u +%FT%TZ)" >> "$LOGD/$name.log"
      next=$((next + JOB_BURN_ALERT))
    fi
  done
}

# May a job start on this box now? ONE answer (#70). Before this, `where` and `start` each decided for themselves.
# On 2026-11-12 gex45's `where` said ready=yes with 13% of its root disk free and a load of 110 on 20 threads,
# while `start` refused under 15% free and paged high: the spare lane asked `start` every 30 minutes, and each
# refusal was a page on Derek's phone.
# ready_state prints `yes`, or `no:<reason>[,<reason>]`. `where` prints it as ready=, and job-where.sh, box.sh pick
# and spare-lane.py read it there before they start anything. `start` takes its refusals from the same answer
# (start_refusal), so it cannot refuse for a reason `where` did not give. The reasons, in the order printed:
#   no-claude, claude-not-logged-in, gh-not-logged-in, no-env-file, no-node_modules, no-bash-permission
#                       the box's setup (existence checks only; nothing is read or printed)
#   root-NNpct-free     under MIN_ROOT_FREE_PCT (15) percent of the root disk is free (#6223). Off: JOB_IGNORE_DISK=1
#   load-N.NN-per-core  the 5-minute load is over MAX_LOAD_PER_CORE (1.5) per core. The 5-minute figure, because
#                       l7a's archive tick swings the 1-minute load from 1 to 60 every ten minutes. Off: JOB_IGNORE_LOAD=1
#   weekly-NNpct        this box's Claude account is at MAX_WEEKLY_PCT (90) or more of its week, or at DRAIN_WEEKLY_PCT
#                       (99) in a week Derek released with `drain on` (weekly_cap). Off: JOB_IGNORE_LIMIT=1
# The three switches act on `where` and `start` alike: a caller who sets one gets the same answer from both.
MAX_LOAD_PER_CORE=${MAX_LOAD_PER_CORE:-1.5}  # job-where.sh skips a box over the same line
load5_per_core() { awk -v c="$(nproc 2>/dev/null)" '{printf "%.2f", $2 / (c > 0 ? c : 1)}' /proc/loadavg 2>/dev/null; }
setup_gaps() {  # what this box lacks to run any job, comma-separated, or nothing
  local why=""
  [ -x /root/.local/bin/claude ] || command -v claude >/dev/null 2>&1 || why="$why,no-claude"
  [ -s /root/.claude/.credentials.json ] || why="$why,claude-not-logged-in"
  gh auth status >/dev/null 2>&1 || why="$why,gh-not-logged-in"
  [ -s /root/sourcelibrary/.env.production.local ] || why="$why,no-env-file"
  [ -d "$SL/node_modules" ] || why="$why,no-node_modules"
  can_run_bash || why="$why,no-bash-permission"
  echo "${why#,}"
}
ready_state() {
  local why fpct per wk
  why=$(setup_gaps)
  fpct=$(root_free_pct)  # empty when df fails: counted as 0% free, as `start` always has
  [ -z "${JOB_IGNORE_DISK:-}" ] && [ "${fpct:-0}" -lt "$MIN_ROOT_FREE_PCT" ] && why="$why,root-${fpct:-0}pct-free"
  per=$(load5_per_core)
  [ -z "${JOB_IGNORE_LOAD:-}" ] && [ -n "$per" ] && awk -v p="$per" -v m="$MAX_LOAD_PER_CORE" 'BEGIN { exit !(p > m) }' && why="$why,load-${per}-per-core"
  wk=$(weekly_pct)
  [ -z "${JOB_IGNORE_LIMIT:-}" ] && [ -n "$wk" ] && [ "$wk" -ge "$(weekly_cap)" ] && why="$why,weekly-${wk}pct"
  why=${why#,}
  if [ -n "$why" ]; then echo "no:$why"; else echo yes; fi
}
# What `start` does with that answer. It refuses where the job would die or could not run at all: a full root
# disk (exit 5, and a high page: the disk steward has failed) and a spent account (exit 6). Every other reason is
# about PLACEMENT: `where` says ready=no, so nothing that places jobs picks this box, but a start that names the
# box goes ahead with a `warn:` line. Why load does not refuse: some jobs can run on one box only (the GPU rescue
# job that ocr-filler.sh starts on gex45), cron callers that name their box page or stop their lane when a start
# fails (gex45-idle-alert.sh, page-frame-sweep-waves.sh), and a start that arrives through the mesh cannot pass
# JOB_IGNORE_LOAD. On 2026-11-13 gex45 stood at 4.8 per core and cloudlayer at 1.6.
start_refusal() {  # $1 job name, $2 ready_state's answer -> prints why; returns 0 (start), 5 (root disk) or 6 (weekly limit)
  local name="$1" rs="$2" r fpct="" wk="" jw
  [ "$rs" = yes ] && return 0
  for r in $(echo "${rs#no:}" | tr ',' ' '); do
    case "$r" in
      root-*pct-free) fpct=${r#root-}; fpct=${fpct%pct-free} ;;
      weekly-*pct) wk=${r#weekly-}; wk=${wk%pct} ;;
    esac
  done
  # 15% free, not a GB count (#6223): the steward keeps every disk at or under 75% (2026-10-29), so under 15% free
  # means it could not, and a new job's output would only push the box toward the 95% where jobs die without a word.
  if [ -n "$fpct" ]; then
    echo "REFUSED: root disk has ${fpct}% free ($(root_free_gb)G; the floor is ${MIN_ROOT_FREE_PCT}%). Place the job on another box, or JOB_IGNORE_DISK=1."
    echo "  /root/bin/disk-steward.sh (dry run) says what it is keeping on this box and why."
    jw="$SL/scripts/workers/job-where.sh"
    [ -x "$jw" ] && { echo "  job-where.sh:"; timeout 120 "$jw" 2>/dev/null | sed -n '/^use:/,$p; /^no box/p' | sed 's/^/    /'; }
    ntfy_job high warning "Job refused, root disk ${fpct}% free: $name ($HOST)" "The disk steward could not keep this box under 85%; see its log (#6223). \`claude-job.sh where\` reports it as ready=$rs: ask that before a start and nothing is refused."
    return 5
  fi
  if [ -n "$wk" ]; then
    echo "REFUSED: this box's Claude account is at ${wk}% of its weekly limit (>= $(weekly_cap)%; the last 10% is Derek's reserve, released only by \`drain on\`). Place it elsewhere (scripts/workers/job-where.sh), or JOB_IGNORE_LIMIT=1."
    return 6
  fi
  echo "warn: \`where\` reports this box as ready=$rs, so job-where.sh, box.sh pick and the spare lane place nothing here. This start names the box, so it goes ahead."
  return 0
}

# A second Claude login on one box (2026-10-26): an account with no box of its own (milolomas200921@,
# added 2026-10-26) gets a config dir beside the box's own login, e.g. /root/.claude-milo, logged in once
# with `CLAUDE_CONFIG_DIR=/root/.claude-milo claude`. `JOB_CLAUDE_HOME=<dir> claude-job.sh start ...`
# pins the job to it: the dir is recorded in $JD/<name>.claude-home, so resume and sweep keep the same
# login, and the weekly check reads that login's account, not the box's.
claude_json() { if [ -n "${CLAUDE_CONFIG_DIR:-}" ]; then echo "$CLAUDE_CONFIG_DIR/.claude.json"; else echo /root/.claude.json; fi; }
job_claude_home() { [ -s "$JD/$1.claude-home" ] && export CLAUDE_CONFIG_DIR="$(cat "$JD/$1.claude-home")"; return 0; }

# The extra logins this box holds (#931), for `where`'s logins= field: one "<dir>:<email>:<profile>" per
# /root/.claude-<name> dir whose `claude auth status` says loggedIn, comma-joined; profile is ok, or noprofile when
# login_profile_gap would refuse it at start. A login on the box's own account is left out (same meter, same
# row). On 2026-11-24 gex45 held account@example.com at /root/.claude-dgmail with 0% of a fresh week, and
# job-where.sh, which saw one account per box, never offered it. CLAUDE_LOGIN_DIRS overrides the glob (tests).
extra_logins() {  # $1 the box's own account email
  local d st email prof out="" seen=" ${1,,} "
  for d in ${CLAUDE_LOGIN_DIRS:-/root/.claude-*}; do
    [ -d "$d" ] && [ -f "$d/.claude.json" ] || continue
    case "$d" in *[,:\ ]*) continue ;; esac
    st=$(CLAUDE_CONFIG_DIR="$d" timeout 15 claude auth status --json 2>/dev/null) || continue
    email=$(printf '%s' "$st" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d.get("email") or "" if d.get("loggedIn") else "")' 2>/dev/null)
    email=${email,,}
    [ -n "$email" ] || continue
    case "$seen" in *" $email "*) continue ;; esac
    seen="$seen$email "
    if login_profile_gap "$d" >/dev/null; then prof=ok; else prof=noprofile; fi
    out="$out,$d:$email:$prof"
  done
  echo "${out#,}"
}
# A start through the mesh (box.sh <box> start) cannot pass JOB_CLAUDE_HOME, so the brief may name the login in a
# `Claude-home: /root/.claude-<name>` header line (#931); job-where.sh prints it when an extra login wins.
# JOB_CLAUDE_HOME, when set, wins. Returns 1 (and says why) on a value that is not an existing /root/.claude-* dir.
brief_login_home() {  # $1 brief file; sets and exports JOB_CLAUDE_HOME
  local h; h=$(brief_header Claude-home "$1")
  [ -z "$h" ] || [ -n "${JOB_CLAUDE_HOME:-}" ] && return 0
  case "$h" in ${CLAUDE_LOGIN_DIRS:-/root/.claude-*}) ;; *) h="" ;; esac
  if [ -z "$h" ] || [ ! -f "$h/.claude.json" ] || case "$h" in *[!A-Za-z0-9/._-]*) true ;; *) false ;; esac; then
    echo "REFUSED: the brief's Claude-home: line names $(brief_header Claude-home "$1"), which is not a logged-in /root/.claude-* dir on this box"
    return 1
  fi
  export JOB_CLAUDE_HOME="$h"; echo "login: $h (brief's Claude-home line)"
}

# The job session's transcript lives on the job disk (#367). Claude Code keeps every session's transcript in
# <home>/projects/<working directory, each non-alphanumeric character a dash>, and on 2026-11-15 those folders held
# 17 GB of main's 150 GB root disk, 15.5 GB of it written in two days: a job that reads page images keeps them in its
# transcript (one job 3.4 GB). So before the session starts, the job's folder is made on the job disk and linked
# from projects/; Claude Code writes through the link and `--continue` finds it there. A folder that already exists
# (a job started before this, or resumed) is left alone: disk-steward.sh step 1g moves it once it is idle 12 h, to the
# same place (<dest>/<home without its dot>/<folder>). No second disk (gex45): nothing to do.
TRANSCRIPT_DEST=${JOB_TRANSCRIPT_DEST:-$(case "$HOST" in hetzner) echo "${VOL:-}/claude-projects" ;; cloudlayer|l7a) echo /data/scratch/sl/claude-projects ;; esac)}
link_transcripts() {  # $1 name; prints what it did. Never fails the job.
  local d home p h dst
  [ -n "$TRANSCRIPT_DEST" ] && [ "$TRANSCRIPT_DEST" != /claude-projects ] || return 0
  [ -d "$(dirname "$TRANSCRIPT_DEST")" ] || return 0
  [ "$(df --output=target "$(dirname "$TRANSCRIPT_DEST")" 2>/dev/null | tail -1)" != "$(df --output=target "${CLAUDE_CONFIG_DIR:-/root/.claude}" 2>/dev/null | tail -1)" ] || return 0
  d=$(wt_dir "$1"); home=${CLAUDE_CONFIG_DIR:-/root/.claude}
  p="$home/projects/$(printf %s "$d" | sed 's/[^A-Za-z0-9]/-/g')"
  if [ -L "$p" ] || [ -e "$p" ]; then return 0; fi
  h=$(basename "$home"); dst="$TRANSCRIPT_DEST/${h#.}/$(basename "$p")"
  if mkdir -p "$home/projects" "$dst" && ln -sn "$dst" "$p" 2>/dev/null; then echo "transcript folder on the job disk: $p -> $dst"
  else echo "note: could not link $p to $dst; the transcript stays on the root disk"; fi
  return 0
}

# A job capped on this box's account continues on the emptiest other box (#6360 fix 2), through the box
# mesh (box.sh / box-rpc.sh). The new job is <name>-mv, starts from origin/main like any job, and its brief
# tells it to pick up the checkpoint branch. One move per job: a -mv job that is capped again pages.
# Prints the box it moved to, or nothing.
BOX_SH=${BOX_SH:-/root/bin/box.sh}
move_job() {  # $1 name, $2 checkpoint branch, [$3 box: default the emptiest ready other box], [$4 why: default the weekly cap]
  local name="$1" br="${2:-job-$1}" to="${3:-}" why="${4:-}" new b
  case "$name" in *-mv) return 0 ;; esac
  [ -x "$BOX_SH" ] || return 0
  [ -n "$to" ] || to=$("$BOX_SH" pick --exclude "$("$BOX_SH" self)" 2>/dev/null); [ -n "$to" ] || return 0
  new="$name-mv"; b=$(mktemp)
  { cat "$JD/$name.brief.txt"; printf '\n\n## Moved from %s %s (claude-job.sh, %s)\n' "$HOST" "${why:-on its weekly usage cap}" "$(date -u +%FT%TZ)"
    printf 'An earlier run of this brief stopped %s. Its work is on branch %s: start with\n' "${why:-on the weekly cap}" "$br"
    printf '`git fetch origin %s && git merge --no-edit FETCH_HEAD`, read what it already did (the issue thread too), and continue to done. Do not redo finished steps.\n' "$br"
    [ -s "$JD/$name.state.md" ] && { printf '\nIts last state file (#7869; paths on %s may not exist here):\n\n' "$HOST"; cat "$JD/$name.state.md"; }
  } > "$b"
  if "$BOX_SH" "$to" start "$new" < "$b" >> "$LOGD/$name.log" 2>&1; then
    echo "[claude-job] moved to $to as $new $(date -u +%FT%TZ)" >> "$LOGD/$name.log"; echo "$to"
  else echo "[claude-job] move to $to FAILED $(date -u +%FT%TZ)" >> "$LOGD/$name.log"; fi
  rm -f "$b"; return 0
}

# `move <name> [box]` (#70 step 4): the weekly-cap move, by hand. Stop the job here, checkpoint its worktree to a
# branch, start <name>-mv on the named box (or the emptiest ready other box) through the mesh's `start` verb.
# Nothing is copied box to box: the state travels as the git branch, the brief and the state file inside the new
# brief. Every refusal comes BEFORE the job is stopped, so a refused move leaves the job running.
# Exit: 1 no such job, 3 refused (already moved, finished, no mesh, target not ready), 4 stopped but not moved
# (checkpoint push or the far start failed: the line printed says how to resume here).
move_by_hand() {  # $1 name, [$2 box]
  local name="${1:-}" to="${2:-}" me line d cp br
  [ -n "$name" ] || { echo "usage: claude-job.sh move <name> [main|cloudlayer|l7a|gex45]"; return 2; }
  [ -f "$JD/$name.brief.txt" ] || { echo "REFUSED: no job named $name on $HOST"; return 1; }
  case "$name" in *-mv) echo "REFUSED: $name has already moved once (one move per job). Stop it and start a new job from its branch instead."; return 3 ;; esac
  [ -f "$JD/$name.done" ] && { echo "REFUSED: $name has finished (done file present); there is nothing to move."; return 3; }
  [ -x "$BOX_SH" ] || { echo "REFUSED: no box mesh on $HOST ($BOX_SH missing), so nothing can be started on another box."; return 3; }
  me=$("$BOX_SH" self 2>/dev/null)
  if [ -n "$to" ]; then
    [ "$to" = "$me" ] && { echo "REFUSED: $name is already on $to."; return 3; }
    line=$("$BOX_SH" "$to" where </dev/null 2>/dev/null)
    case " $line " in
      *" ready=yes "*) ;;
      *) echo "REFUSED: $to is not ready for a job ($(echo "$line" | grep -oE 'ready=[^ ]+' || echo 'no answer from its where')). $name was left running."; return 3 ;;
    esac
  else
    to=$("$BOX_SH" pick --exclude "$me" 2>/dev/null)
    [ -n "$to" ] || { echo "REFUSED: no other box is ready for a job (box.sh pick). $name was left running."; return 3; }
  fi
  touch "$JD/$name.stopped"; tmux kill-session -t "=job-$name" 2>/dev/null && echo "stopped job-$name"
  cp=$(checkpoint "$name" "moved by hand to $to")
  d=$(wt_dir "$name"); br="$cp"
  if [ -z "$br" ] && [ -d "$d" ]; then
    # Nothing new to push. That is a move only when the work is already on origin; unpushed commits mean the push failed.
    if [ -n "$(git -C "$d" rev-list HEAD --not --remotes=origin 2>/dev/null | head -1)" ]; then
      echo "NOT MOVED: $name is stopped, but its work could not be pushed (see $LOGD/$name.log). Nothing was started on $to. Continue here: claude-job.sh resume $name"
      return 4
    fi
    br=$(git -C "$d" rev-parse --abbrev-ref HEAD 2>/dev/null)
    git -C "$d" ls-remote --exit-code --heads origin "$br" >/dev/null 2>&1 || br=main  # no commits of its own yet
  fi
  if [ -n "$(move_job "$name" "${br:-main}" "$to" "when it was moved by hand")" ]; then
    ledger record moved "$name" "$JD/$name.brief.txt"
    echo "moved $name to $to as $name-mv; it continues from branch ${br:-main}"
  else
    echo "NOT MOVED: $name is stopped and its work is on branch ${br:-main}, but the start on $to failed (see $LOGD/$name.log). Continue here: claude-job.sh resume $name"
    return 4
  fi
}
# ntfy page for job outcomes (Derek 2026-10-04: "not getting notifications any more").
# Same topic as the box alerts. Never fails the job: a dead ntfy is not a dead job.
NTFY_TOPIC="${NTFY_TOPIC:-}"  # "" = the alarm topic; topic + token from scripts/lib/ntfy.sh in $SL (#444)
# The topic can be read by anyone and a page can quote a job's log, so credentials, addresses and IPs are removed first.
ntfy_scrub() {
  printf '%s' "$1" | sed -E \
    -e 's#://[^/[:space:]]+@#://[credentials]@#g' \
    -e 's/[[:alnum:]._%+-]+@[[:alnum:].-]+\.[[:alpha:]]{2,}/[email]/g' \
    -e 's/(^|[^0-9.])([0-9]{1,3}\.){3}[0-9]{1,3}($|[^0-9.])/\1[ip]\3/g' \
    -e 's/((password|passwd|secret|token|api[_-]?key)[[:space:]]*[=:][[:space:]]*)[^[:space:]]+/\1[redacted]/Ig' \
    -e 's/(sk-[[:alnum:]_-]{10,}|gh[pousr]_[[:alnum:]]{10,}|AKIA[0-9A-Z]{12,}|AIza[[:alnum:]_-]{20,})/[redacted]/g'
}
ntfy_job() {  # $1 priority (min|low|default|high|urgent)  $2 tags  $3 title  $4 message
  bash "$SL/scripts/lib/ntfy.sh" ${NTFY_TOPIC:+"--url=$NTFY_TOPIC"} -s -m 10 -H "Title: $(ntfy_scrub "$3")" -H "Priority: $1" -H "Tags: $2" -d "$(ntfy_scrub "$4")" >/dev/null 2>&1 || true
}

# Auth preflight (#5627). On 2026-10-02 two cloudlayer jobs hit "Not logged in · Please run /login": the
# wrapper resumed each 8 times in 4 minutes, logged GAVE UP, and nothing said so for two hours (jobs report
# by issue comment, and these never ran). Before start/resume/sweep, one tiny `claude -p` must answer OK,
# run from the checkout so a workspace-trust or settings failure shows here too. A usage-limit answer
# passes: that is a wait, and the run loop handles it. Prints the failing output; returns 1 on failure.
# Skip: JOB_SKIP_PREFLIGHT=1.
AUTH_FAIL_RE='not logged in|please run /login|invalid api key|oauth token (has expired|revoked)|authentication_error'
LIMIT_RE="hit your (session|usage|weekly|monthly) limit|usage limit reached|rate limit"
preflight_auth() {
  [ -n "${JOB_SKIP_PREFLIGHT:-}" ] && return 0
  local out rc
  # Unpaced: one Sonnet call that a full pace queue would hold past its 120 s and misreport as a login failure.
  out=$(cd "$SL" && export -f claude_capped && export CLAUDE_BIN CLAUDE_PACE_OFF=1 && timeout 120 bash -c 'claude_capped -p "Reply with exactly: OK" --model sonnet' < /dev/null 2>&1); rc=$?
  echo "$out" | grep -qE '(^|[^A-Za-z])OK([^A-Za-z]|$)' && ! echo "$out" | grep -qiE "$AUTH_FAIL_RE" && return 0
  echo "$out" | grep -qiE "$LIMIT_RE" && return 0
  # A timeout is a busy box, not a logout: on 2026-10-27 l7a ran out of memory and two jobs paged
  # NOT LOGGED IN while the login was fine. Return 2 so the sweep waits quietly and retries.
  [ $rc -eq 124 ] && { echo "timed out after 120 s (box busy, not an auth failure)"; return 2; }
  echo "${out:-no output, exit $rc}" | tr '\n' ' ' | cut -c1-200
  return 1
}
# Say an auth failure loudly: a high page, and a comment on the brief's issue when it names one.
auth_fail_report() {  # $1 name, $2 brief file, $3 what happened
  ntfy_job high warning "Job NOT LOGGED IN: $1 ($HOST)" "$3 — log in on $HOST (claude, then /login), then \`claude-job.sh resume $1\` or start it again (#5627)."
  landing_contract "$1" "$2"
  case "$LC_ISSUE" in ""|none) return 0 ;; esac
  gh issue comment "$LC_ISSUE" --repo "$LC_ISSUE_REPO" --body "claude-job: job \`$1\` on **$HOST** did not run: Claude is not logged in there ($3). Nothing was done on this issue. Fix: log in on $HOST, then \`claude-job.sh resume $1\` (or start it again). (#5627)" >/dev/null 2>&1 || true
}

# A job owns its PR until the checks are green (Derek 2026-10-08). PR #5832 sat red for four days and
# 304 commits behind because the job that opened it had exited DONE. After DONE, from outside: find the
# job's OPEN PR, wait for its checks in bash (never in the model), and if one failed, resume the job
# ONCE with the failing check names. A marker file keeps it to one fix resume. Never fails the job.
pr_fix_once() {
  local name="$1" d="$(wt_dir "$1")" log="$LOGD/$1.log" br url bad
  [ -f "$JD/$name.prfix" ] && return 0
  br=$(git -C "$d" rev-parse --abbrev-ref HEAD 2>/dev/null)
  url=$(gh pr list --repo "$REPO" --head "job-$name" --state open --json url --jq '.[0].url // empty' 2>/dev/null)
  [ -z "$url" ] && [ -n "$br" ] && [ "$br" != main ] && [ "$br" != HEAD ] && url=$(gh pr list --repo "$REPO" --head "$br" --state open --json url --jq '.[0].url // empty' 2>/dev/null)
  [ -n "$url" ] || return 0
  timeout 1200 gh pr checks "$url" --watch --interval 30 >/dev/null 2>&1
  # `gh pr checks --json` needs gh >= 2.50 and the main box has 2.45, where it printed nothing and this never fired.
  # Latest run per check name: the rollup keeps a failed first attempt beside the rerun that passed.
  bad=$(gh pr view "$url" --json statusCheckRollup --jq '[.statusCheckRollup | group_by(.name // .context)[] | sort_by(.completedAt // .startedAt // "") | last | select((.conclusion // .state // "") | test("^(FAILURE|ERROR|TIMED_OUT)$")) | (.name // .context)] | join(", ")' 2>/dev/null)
  if [ -z "$bad" ]; then echo "[claude-job] PR checks not failing: $url" >> "$log"; return 0; fi
  touch "$JD/$name.prfix"; rm -f "$JD/$name.done"
  echo "[claude-job] PR $url has failing checks ($bad): one fix resume $(date -u +%FT%TZ)" >> "$log"
  claude_main -p --continue "$(rules $name)

Your PR $url has failing checks: $bad. A job owns its PR until it is green. Read the failing logs (gh run view --log-failed), fix the cause, push, then wait for the checks in ONE bash call (timeout 1200 gh pr checks $url --watch). If a failure is not yours to fix (a flaky test, main is broken, a check that wants a PR-description line you can add), fix what you can and say the rest in a PR comment. Then touch $JD/$name.done." --model "${MAIN_MODEL:-opus}" --permission-mode acceptEdits --verbose >> "$log" 2>&1
  echo "[claude-job] exit $? $(date -u +%FT%TZ)" >> "$log"
  touch "$JD/$name.done"
}

# Keep the job's unwritten reads (#7075): the backstop for a reader that ran before it kept its own reads, or whose
# R2 write failed. Copies every <page_id>.txt + .meta.json read in $DATA/<name> to R2 candidate-reads/ (private bucket),
# skipping what a page or page_revisions already holds; unknown shapes are only counted. Best effort: never blocks DONE.
# Runs the script from the main checkout (on main), else the job's worktree, whichever has it.
keep_reads() {
  local name="$1" dir="$DATA/$1" script="" out
  [ -d "$dir" ] || return 0
  for c in "$SL" "$(wt_dir "$name")"; do
    [ -f "$c/scripts/maintenance/archive-candidate-reads.mjs" ] && { script="$c/scripts/maintenance/archive-candidate-reads.mjs"; break; }
  done
  [ -n "$script" ] && [ -s "$SL/.env.production.local" ] || return 0
  out=$(timeout 1800 node --env-file="$SL/.env.production.local" "$script" --roots="$dir" --apply \
    --checkpoint="$dir/archive-candidate-reads.checkpoint.jsonl" 2>/dev/null | grep -E '^[0-9]+ meta files|^apply ' | tr '\n' ' ')
  echo "[claude-job] kept reads: ${out:-none or failed} $(date -u +%FT%TZ)" >> "$LOGD/$name.log"
  return 0
}

# Fresh session per stage (#7869, Derek 2026-10-31). The 2026-10-31 subscription audit: on cloudlayer 53% of job
# transcript cost was cache reads, and 14 of 37 jobs averaged over 150K context a turn (estimator-v2-6740: one
# session, 320 turns, 477K average). Every turn re-reads the whole prefix, so a long session costs quadratically.
# The wrapper cannot cut a `claude -p` mid-turn, so the cut is the job's, at a stage boundary: it asks
# `claude-job.sh ctx <name>`, and at FRESH_CTX or more writes $JD/<name>.state.md and ends its turn. The loop
# below sees a state file newer than the session's mark ($JD/<name>.session, touched at each session start) and
# starts a fresh session (rules + brief + state file) instead of `--continue`. A job that exits without one at a
# large context is resumed with one instruction: write the state file now. Fresh sessions do not spend resumes;
# MAX_FRESH caps them. Off: JOB_FRESH_CTX=0. Measured on 45 cloudlayer job transcripts (2026-10-24..11-01), cutting
# at the first commit/push/comment past 150K: 28.5% of main-chain cost, 49% on estimator-v2-6740.
FRESH_CTX=${JOB_FRESH_CTX:-150000}
MAX_FRESH=${MAX_FRESH:-12}
session_ctx() {  # $1 name -> context tokens of the last main-chain turn of the job's newest transcript, or nothing
  local d p; d=$(wt_dir "$1")
  for p in "$d" "$(realpath -m "$d" 2>/dev/null)"; do
    p="${CLAUDE_CONFIG_DIR:-/root/.claude}/projects/$(printf %s "$p" | sed 's/[^A-Za-z0-9]/-/g')"
    [ -d "$p" ] || continue
    python3 - "$p" <<'P' 2>/dev/null
import glob, json, os, sys
# The newest transcript that is a job session: per-call `claude -p` lanes run from the worktree leave newer, tiny ones.
fs = sorted(glob.glob(os.path.join(sys.argv[1], '*.jsonl')), key=os.path.getmtime, reverse=True)[:200]
f = next((f for f in fs if 'HEADLESS RULES (prepended by claude-job.sh' in open(f, errors='replace').read(262144)), None)
last = None
for l in (open(f) if f else []):
    try: d = json.loads(l)
    except Exception: continue
    if d.get('type') == 'assistant' and not d.get('isSidechain'):
        u = (d.get('message') or {}).get('usage') or {}
        last = u.get('input_tokens', 0) + u.get('cache_read_input_tokens', 0) + u.get('cache_creation_input_tokens', 0)
if last is not None: print(last)
P
    return 0
  done
}
# The job's token total (#1879), for its end record: its session transcripts (and subagents), its claudeCall() log and
# its agy rows, by model (scripts/workers/job-tokens.mjs). Prints one JSON line, or "null". Never fails the job.
job_tokens() {  # $1 name
  local d p dirs=() since jt
  d=$(wt_dir "$1")
  for p in "$d" "$(realpath -m "$d" 2>/dev/null)"; do
    p="${CLAUDE_CONFIG_DIR:-/root/.claude}/projects/$(printf %s "$p" | sed 's/[^A-Za-z0-9]/-/g')"
    [ -d "$p" ] && dirs+=(--transcripts "$p")
  done
  since=$(date -u -r "$JD/$1.brief.txt" +%FT%TZ 2>/dev/null)
  jt="$(dirname "$0")/job-tokens.mjs"; [ -f "$jt" ] || jt="$SL/scripts/workers/job-tokens.mjs"
  [ -f "$jt" ] || { echo null; return 0; }
  timeout 300 nice -n 19 node "$jt" --job "$1" "${dirs[@]}" --calls "$DATA/$1/claude-calls.jsonl" \
    --agy-dir "${AGY_USAGE_LOG:-/root/agy-quota/usage}" ${since:+--since "$since"} 2>/dev/null || echo null
}
ctx_verdict() {  # $1 name -> one line for the job: "... FRESH ..." or "... continue"
  local c; c=$(session_ctx "$1")
  if [ -z "$c" ]; then echo "context unknown (no transcript found): continue"
  elif [ "$FRESH_CTX" -gt 0 ] && [ "$c" -ge "$FRESH_CTX" ]; then
    echo "context $((c/1000))K >= $((FRESH_CTX/1000))K: FRESH — if work remains, write $JD/$1.state.md and end your turn without the done file"
  else echo "context $((c/1000))K < $((FRESH_CTX/1000))K: continue"; fi
}
session_mark() { touch "$JD/$1.session"; }
# Today's router, spend dial, holds and same-issue jobs, read from their live sources and appended after the brief
# (job-state-digest.sh); kept beside the brief as <name>.digest.txt so a reader can see what the job was told.
state_digest() {
  local d="$SL/scripts/workers/job-state-digest.sh"; [ -f "$d" ] || return 0
  printf '\n\n'; bash "$d" "$JD/$1.brief.txt" "$1" 2>/dev/null | head -60 | tee "$JD/$1.digest.txt"
}
fresh_due() { [ "$FRESH_CTX" -gt 0 ] && [ -s "$JD/$1.state.md" ] && [ "$JD/$1.state.md" -nt "$JD/$1.session" ]; }
fresh_prompt() {  # $1 name, $2 n -> rules, brief, then the state file the last session left
  rules "$1"; echo; cat "$JD/$1.brief.txt"; state_digest "$1"
  printf '\n\n## Fresh session %s (claude-job.sh, %s)\n' "$2" "$(date -u +%FT%TZ)"
  printf 'An earlier session of this job ended at a stage boundary to start with a short context (#7869), in this same worktree. Its state file (%s) follows. Trust it for what is done and do not redo finished steps; check the data before any step that writes. Re-read your inbox. Rewrite the state file the next time `claude-job.sh ctx` says FRESH.\n\n' "$JD/$1.state.md"
  cat "$JD/$1.state.md"
}
# Subagents on Sonnet (#7869): they were 11% of transcript cost, all Opus. A brief that needs Opus subagents
# says `Subagents: opus — <why>` in its first 15 lines.
subagent_model() { case "$(brief_header Subagents "$1" | tr 'A-Z' 'a-z')" in opus*) echo opus ;; *) echo sonnet ;; esac; }
# What the job's subagents actually ran on, read from its transcripts when it ends (v3#628). The Sonnet default above
# is overridden by any Agent call that passes `model: "opus"`, which the rules allow for judging and page reading, and
# which left no trace: on gex45 in the week to 2026-11-20 one job spent $66-eq on nine such subagents. Logged, never
# refused. Prints one line when a subagent ran on Opus or Fable, else nothing. $-eq as in claude-limits/per_session.py
# (Opus list prices; Sonnet x0.6, Haiku x0.2). Never fails the job.
opus_subagent_note() {  # $1 name
  local d p; d=$(wt_dir "$1")
  for p in "$d" "$(realpath -m "$d" 2>/dev/null)"; do
    p="${CLAUDE_CONFIG_DIR:-/root/.claude}/projects/$(printf %s "$p" | sed 's/[^A-Za-z0-9]/-/g')"
    [ -d "$p" ] || continue
    python3 - "$p" <<'P' 2>/dev/null
import collections, glob, json, os, sys
big, n_big, n_all, small, seen = 0.0, 0, 0, 0.0, set()
for f in glob.glob(os.path.join(sys.argv[1], '**', 'subagents', '*.jsonl'), recursive=True):
    by = collections.Counter()
    for l in open(f, errors='replace'):
        try: m = json.loads(l).get('message') or {}
        except Exception: continue
        u, mid, model = m.get('usage'), m.get('id'), (m.get('model') or '').lower()
        if not u or not mid or mid in seen: continue
        seen.add(mid)
        cc = u.get('cache_creation') or {}
        w1 = cc.get('ephemeral_1h_input_tokens', 0); w5 = cc.get('ephemeral_5m_input_tokens', 0) if cc else u.get('cache_creation_input_tokens', 0)
        k = 0.2 if 'haiku' in model else 0.6 if 'sonnet' in model else 1.0
        by[model] += k * (u.get('input_tokens', 0) * 5 + w1 * 10 + w5 * 6.25 + u.get('cache_read_input_tokens', 0) * 0.5 + u.get('output_tokens', 0) * 25) / 1e6
    if not by: continue
    n_all += 1; top = by.most_common(1)[0][0]
    if 'opus' in top or 'fable' in top: n_big += 1; big += sum(by.values())
    else: small += sum(by.values())
if n_big: print(f'{n_big} of {n_all} subagents on Opus or Fable, ${big:.0f}-eq (the others ${small:.0f}-eq)')
P
    return 0
  done
}
# Hard backstop for the fresh-session rule above, which only fires when a job reaches a stage boundary and asks:
# compact automatically at 30% of the 1M window, about 300K (#7869). Twelve jobs averaged over 300K a turn in the week
# to 2026-11-03, read-surface-2-6740 519K. Measured 2026-11-03 on Claude Code 2.1.316: at 5%, a 35K context did not
# compact and a 60K one did, so the percentage is of about 1M. Off: `Compact: off — <why>` in the brief's first 15
# lines, for a job that cannot survive a mid-step summary. Tuning: JOB_COMPACT_PCT.
compact_pct() { case "$(brief_header Compact "$1" | tr 'A-Z' 'a-z')" in off*) ;; *) echo "${JOB_COMPACT_PCT:-30}" ;; esac; }
# The main session's model (#7869): Opus unless the brief says `Model: sonnet — <why>` in its first 15 lines, for a
# job whose own turns are mechanical (babysitting a runner, waiting on CI, merging). Judging still goes to Opus
# subagents named in the brief. Nothing else changes. `Model: fable — <why>` runs the main session on Fable, for
# spending an account's weekly Fable bucket before it resets (it is a separate bar from the all-models week).
main_model() { case "$(brief_header Model "$1" | tr 'A-Z' 'a-z')" in sonnet*) echo sonnet ;; fable*) echo claude-fable-5-2 ;; *) echo opus ;; esac; }
# A main session takes a slot from the pace guard's main pool, not its child pool (claude-pace-guard.sh, #7869), so an
# over-pace account waits at a stage start instead of running every job at full width. Only through the guard: the
# real CLI would pass the flag on to the session's own children, which would then be paced as main sessions.
claude_main() {
  if [ -L /usr/local/bin/claude ] && { [ "$CLAUDE_BIN" = claude ] || [ "$CLAUDE_BIN" = /usr/local/bin/claude ]; }; then
    CLAUDE_PACE_AGENT=1 claude_capped "$@"
  else claude_capped "$@"; fi
}

run() {  # inside tmux
  name="$1"; d="$(wt_dir "$name")"; log="$LOGD/$name.log"; cd "$d" || exit 3
  job_claude_home "$name"
  link_transcripts "$name" >> "$log"  # a resumed or moved job whose folder is not there yet (#367)
  export JOB_SCRATCH="$DATA/$name" TMPDIR="$DATA/$name/tmp"; mkdir -p "$TMPDIR"
  # The job's name and Lands issue, for the subscription readers' book list (scripts/lib/lane-book-list.mjs, #7301).
  landing_contract "$name" "$JD/$name.brief.txt"; export JOB_NAME="$name" JOB_LANDS="$LC_ISSUE"
  # Heartbeat (2026-10-04, #5709): `claude -p` writes nothing to the log until it exits, so an empty
  # log cannot tell a working job from one the OOM killer took with its tmux. This file can.
  ( while :; do date +%s > "$JD/$name.hb"; sleep 60; done ) & hb=$!
  burn_watch "$name" & bw=$!
  trap 'kill $hb $bw 2>/dev/null' EXIT
  rm -f "$JD/$name.stopped"
  export CLAUDE_CODE_SUBAGENT_MODEL="$(subagent_model "$JD/$name.brief.txt")"
  MAIN_MODEL="$(main_model "$JD/$name.brief.txt")"
  pct="$(compact_pct "$JD/$name.brief.txt")"
  if [ -n "$pct" ]; then export CLAUDE_AUTOCOMPACT_PCT_OVERRIDE="$pct"; else unset CLAUDE_AUTOCOMPACT_PCT_OVERRIDE; fi
  echo "[claude-job] main: $MAIN_MODEL; subagents: $CLAUDE_CODE_SUBAGENT_MODEL; fresh session at ${FRESH_CTX} context tokens; auto-compact at ${pct:-default}%" >> "$log"
  f=0
  if [ "${2:-fresh}" = manual ] && fresh_due "$name"; then  # `resume` or a sweep after the job wrote its state file
    f=1; echo "[claude-job] manual resume as fresh session 1/$MAX_FRESH (state file) $(date -u +%FT%TZ)" >> "$log"
    session_mark "$name"
    claude_main -p "$(fresh_prompt "$name" 1)" --model "${MAIN_MODEL:-opus}" --permission-mode acceptEdits --verbose >> "$log" 2>&1
  elif [ "${2:-fresh}" = manual ]; then  # `resume`: re-enter the session, then the same loop
    echo "[claude-job] manual resume $(date -u +%FT%TZ)" >> "$log"
    session_mark "$name"
    claude_main -p --continue "$(rules $name)

Resumed by hand. Re-read your brief ($JD/$name.brief.txt) and the issue thread, establish the current state from data, and continue to done." --model "${MAIN_MODEL:-opus}" --permission-mode acceptEdits --verbose >> "$log" 2>&1
  else
    session_mark "$name"
    claude_main -p "$(rules $name; echo; cat $JD/$name.brief.txt; state_digest $name)" --model "${MAIN_MODEL:-opus}" --permission-mode acceptEdits --verbose >> "$log" 2>&1
  fi
  echo "[claude-job] exit $? $(date -u +%FT%TZ)" >> "$log"
  i=0; capped=""; authfail=""
  while [ ! -f "$JD/$name.done" ] && [ $i -lt $MAX_RESUMES ]; do
    # Not logged in is not resumable (#5627): every resume fails the same way in seconds. Stop and say so.
    authfail=$(grep -v '^\[claude-job\]' "$log" | tail -n 2 | grep -iE -m1 "$AUTH_FAIL_RE" | cut -c1-160)
    if [ -n "$authfail" ]; then
      echo "[claude-job] NOT LOGGED IN: not resuming ($authfail) $(date -u +%FT%TZ)" >> "$log"; break
    fi
    # A usage/session limit is a wait, not a failure (2026-10-03: all 8 resumes burned in 3 min on
    # "You've hit your session limit", then GAVE UP for 7 h). When the last claude output is a
    # limit message, sleep 20 min and retry WITHOUT spending a resume, for up to 18 waits (6 h).
    # A WEEKLY cap resets in days, not inside the 6 h wait (#6360 fix 2: 15 jobs gave up on a limit in a
    # week, 10 of them on the weekly or monthly cap). Stop now; the GAVE UP path checkpoints and says
    # how to restart it on a box whose account has headroom.
    if grep -v '^\[claude-job\]' "$log" | tail -n 2 | grep -qiE "hit your (weekly|monthly) limit"; then
      echo "[claude-job] weekly cap: not waiting $(date -u +%FT%TZ)" >> "$log"; capped=weekly; break
    fi
    # The job ended a stage with a state file (#7869): a fresh session, not a resume of the long one.
    if fresh_due "$name" && [ $f -lt $MAX_FRESH ]; then
      f=$((f+1)); echo "[claude-job] fresh session $f/$MAX_FRESH (state file, resume not counted) $(date -u +%FT%TZ)" >> "$log"
      session_mark "$name"
      claude_main -p "$(fresh_prompt "$name" $f)" --model "${MAIN_MODEL:-opus}" --permission-mode acceptEdits --verbose >> "$log" 2>&1
      echo "[claude-job] exit $? $(date -u +%FT%TZ)" >> "$log"
      continue
    fi
    if grep -v '^\[claude-job\]' "$log" | tail -n 2 | grep -qiE "hit your (session|usage) limit|usage limit reached|rate limit"; then
      w=$((${w:-0}+1))
      if [ $w -gt 18 ]; then echo "[claude-job] limit wait exhausted (6 h) $(date -u +%FT%TZ)" >> "$log"; break; fi
      [ $w -eq 1 ] && ntfy_job low hourglass "Job waiting on usage limit: $name ($HOST)" "Retries every 20 min for up to 6 h without spending a resume."
      echo "[claude-job] limit wait $w/18 (20 min, resume not counted) $(date -u +%FT%TZ)" >> "$log"; sleep 1200
    else
      i=$((i+1)); sleep 30
    fi
    echo "[claude-job] resume $i/$MAX_RESUMES $(date -u +%FT%TZ) (no $name.done)" >> "$log"
    # A long session that died without a state file: one turn to write it, then the fresh session above (#7869).
    next="Re-read your brief ($JD/$name.brief.txt) and the issue thread, establish the current state from data, and continue to done."
    case "$(ctx_verdict "$name")" in *FRESH*) [ $f -lt $MAX_FRESH ] && next="Your session is past ${FRESH_CTX} context tokens. Do not continue the work here: check what is still running (ps, its output files), write $JD/$name.state.md as the HEADLESS RULES describe, and end your turn without the done file. A fresh session continues from that file." ;; esac
    session_mark "$name"
    claude_main -p --continue "$(rules $name)

You exited before writing $JD/$name.done. Any background task or watcher you started is GONE (detached nohup processes may still run — check with ps and their output files). $next" --model "${MAIN_MODEL:-opus}" --permission-mode acceptEdits --verbose >> "$log" 2>&1
    echo "[claude-job] exit $? $(date -u +%FT%TZ)" >> "$log"
  done
  if [ -f "$JD/$name.done" ]; then
    echo "[claude-job] DONE $(date -u +%FT%TZ)" >> "$log"
    keep_reads "$name"
    pr_fix_once "$name"
    land=$(landing_check "$name"); echo "[claude-job] landing: $land" >> "$log"
    # One line per finished job, for the morning digest: ntfy.sh keeps only ~12 h of the topic.
    echo "$(date -u +%FT%TZ) | $HOST | $name | $land" >> "$JD/landings.txt"
    tok=$(job_tokens "$name"); echo "[claude-job] tokens: $tok" >> "$log"
    JOB_LEDGER_TOKENS="$tok" ledger record done "$name" "$JD/$name.brief.txt"
    # "landed" is routine: priority min = no sound, no popup, but it stays in the topic history, which is what
    # the 07:00 morning digest counts (it reads the topic; the two boxes have separate landings.txt files).
    # "report not found" stays a real push (low) and the digest lists it under "did NOT land".
    case "$land" in
      ok*) ntfy_job min white_check_mark "Job done + landed: $name ($HOST)" "${land#ok }" ;;
      AT-RISK:*) ntfy_job high warning "Job finished, work at risk on the box: $name ($HOST)" "${land#AT-RISK:} — commit and push it from the worktree, or \`claude-job.sh resume $name\`" ;;
      *) ntfy_job low mag "Job done, report not found: $name ($HOST)" "${land#REPORT:}" ;;
    esac
  else
    echo "[claude-job] GAVE UP${capped:+ on the $capped cap}${authfail:+ (not logged in)} after $i resumes $(date -u +%FT%TZ)" >> "$log"
    tok=$(job_tokens "$name"); echo "[claude-job] tokens: $tok" >> "$log"
    JOB_LEDGER_TOKENS="$tok" ledger record gave_up "$name" "$JD/$name.brief.txt"   # an end record, so the ledger never shows it as running (#1863)
    cp=$(checkpoint "$name" "${authfail:+not logged in}${authfail:-${capped:+$capped cap}${capped:-gave up}}")
    moved=""; [ -n "${capped:-}" ] && moved=$(move_job "$name" "${cp:-}")
    if [ -n "$authfail" ]; then
      auth_fail_report "$name" "$JD/$name.brief.txt" "$authfail${cp:+; work checkpointed to $cp}"
    elif [ -n "$moved" ]; then
      ntfy_job low arrow_right "Job moved on the weekly cap: $name ($HOST -> $moved)" "Continues as ${name%-mv}-mv on $moved from branch ${cp:-job-$name}."
    else
      move=""; [ -n "${capped:-}" ] && move=" No box could take it (box.sh pick). Move it by hand: job-where.sh on the laptop; branch ${cp:-job-$name} holds the work."
      ntfy_job high warning "Job GAVE UP${capped:+ (weekly cap)}: $name ($HOST)" "$(grep -vE '^\[claude-job\]|^\s*$' "$log" | tail -n 1 | cut -c1-160)${cp:+ — work checkpointed to $cp.}$move"
    fi
  fi
  # One line per job whose subagents ran on Opus or Fable, with what its brief asked for (v3#628); the weekly
  # efficiency review reads $JD/opus-subagents.txt on each box.
  sa=$(opus_subagent_note "$name")
  if [ -n "$sa" ]; then
    sl=$(brief_header Subagents "$JD/$name.brief.txt")
    echo "[claude-job] subagents: $sa; brief Subagents line: ${sl:-none}" >> "$log"
    echo "$(date -u +%FT%TZ) | $HOST | $name | $sa | brief Subagents line: ${sl:-none}" >> "$JD/opus-subagents.txt"
  fi
  collect_decisions "$name"
  # Count the job's transcript into the claude-usage ledger now (#367), so the steward may archive it a day after,
  # not 16: /admin/tokens and spend-vs-output read the ledger. The steward also counts hourly; this is only sooner.
  local cul; cul="$(dirname "$0")/claude-usage-ledger.mjs"; [ -f "$cul" ] || cul="$SL/scripts/workers/claude-usage-ledger.mjs"
  [ -f "$cul" ] && timeout 900 nice -n 19 node "$cul" --quiet >> "$log" 2>&1
  rm -f "$JD/$name.hb"
  reap_if_clean "$name"
}

# Prints the date of the earlier row this DECISION line repeats, or nothing (#520). A repeat comes from the same job
# (a moved <name>-mv counts as <name>), names the same last #NNNN, and shares at least 0.6 of its question words
# (Jaccard; lowercase, 3+ letters, the text before "— default:") with a row of that job, marked or not. Of 396 lines
# read by eye, 0.5 joined different questions. No issue on the line, or any failure here, means not a repeat.
decision_repeat_of() {  # $1 job name, $2 the DECISION line
  python3 - "$1" "$2" "$JD/decisions.txt" 2>/dev/null <<'PY' || true
import re, sys
name, line, path = sys.argv[1:4]
base = lambda j: re.sub(r'-mv$', '', j.strip())
issue = lambda t: (re.findall(r'#([0-9]{3,5})', t) or [''])[-1]
words = lambda t: set(re.findall(r'[^\W\d_]{3,}', re.split(r'\s[—-]+\s*default:', t)[0].replace('DECISION:', '').lower()))
want, mine = issue(line), words(line)
if want and mine:
    for row in open(path, encoding='utf-8', errors='replace'):
        m = re.search(r'([0-9]{4}-[0-9]{2}-[0-9]{2}) \| ([^|]+) \| DECISION: (.*)$', row)
        if not m or base(m[2]) != base(name) or issue(m[3]) != want: continue
        old = words(m[3])
        if old and len(mine & old) / len(mine | old) >= 0.6:
            print(m[1]); break
PY
}

# DECISION: lines from the job's output -> one shared file + a page (#5709 follow-up, 2026-10-04).
collect_decisions() {
  local name="$1" log="$LOGD/$1.log" new rep
  new=$(grep -oE 'DECISION: .*' "$log" 2>/dev/null | sed 's/\\n.*//; s/[`"]*$//' | sort -u | while read -r l; do
    grep -qF "$name | $l" "$JD/decisions.txt" 2>/dev/null && continue
    # A resumed job asks its question again in new words (#520): keep the row, marked, and do not post it.
    rep=$(decision_repeat_of "$name" "$l")
    # The lock is shared with box-rpc.sh decisions-mark, which rewrites the file (#90 item 6).
    ( flock -w 30 9; echo "${rep:+[REPEAT of $rep] }$(date -u +%F) | $name | $l" >> "$JD/decisions.txt" ) 9>"$JD/decisions.txt.lock"
    [ -n "$rep" ] || echo "$l"
  done)
  [ -n "$new" ] && post_decisions "$name" "$new"
  # Decisions reach Derek through the morning digest, which reads decisions.txt, never one page each
  # (#6360 fix 3). TAKEN lines are the record of what a job decided alone, for the weekly measure.
  # "TAKEN after review:" is a review-and-take change, already made (v3#1718): same file, so `box.sh <box> taken`
  # carries both. Nothing lists them for Derek yet: the job reports each on its issue (the brief is a later PR).
  grep -oE 'TAKEN( after review)?: .*' "$log" 2>/dev/null | sed 's/\\n.*//; s/[`"]*$//' | sort -u | while read -r l; do
    grep -qF "$name | $l" "$JD/taken.txt" 2>/dev/null || echo "$(date -u +%F) | $name | $l" >> "$JD/taken.txt"
  done
  return 0
}
# Each NEW DECISION line also goes to the issue it names, one comment per issue (#8551). In
# decisions.txt alone, 127 lines piled up in a week (2026-11-04..11) where no owner of the work saw them,
# so the same question was asked two or three times. The issue is the line's last #NNNN, else the brief's
# Lands issue. DECISION_COMMENTS=0 turns this off. A failed post never fails the job.
post_decisions() {  # $1 name, $2 the new DECISION lines, one per line
  [ "${DECISION_COMMENTS:-1}" = 0 ] && return 0
  local fallback tagged n body
  landing_contract "$1" "$JD/$1.brief.txt"; fallback=$LC_ISSUE; [ "$fallback" = none ] && fallback=""
  tagged=$(printf '%s\n' "$2" | while IFS= read -r l; do
    n=$(printf '%s' "$l" | grep -oE '#[0-9]{3,5}' | tail -1 | tr -d '#'); n=${n:-$fallback}
    [ -n "$n" ] && printf '%s\t%s\n' "$n" "$l"
  done)
  for n in $(printf '%s\n' "$tagged" | cut -f1 | sort -u); do
    body="claude-job: job \`$1\` on **$HOST** ended with a decision for this issue:

$(printf '%s\n' "$tagged" | awk -F'\t' -v n="$n" '$1 == n { print "- " substr($0, index($0, "\t") + 1) }')

Answer it here. The line is also in \`$JD/decisions.txt\`; the morning digest counts the lines nobody has marked (#8551)."
    gh issue comment "$n" --repo "$(issue_repo "$n")" --body "$body" >/dev/null 2>&1 || true
  done
  return 0
}

# One line per job: LIVE / DONE / GAVE-UP / DIED / STOPPED (2026-10-04). DIED = no tmux, no done
# file, no terminal line in the log. For LIVE, the deepest child process says what it is waiting on.
job_state() {
  local name="$1" log="$LOGD/$1.log" hbage="-" now; now=$(date +%s)
  [ -f "$JD/$name.hb" ] && hbage=$(( (now - $(cat "$JD/$name.hb" 2>/dev/null || echo $now)) / 60 ))m
  if tmux has-session -t "=job-$name" 2>/dev/null; then
    local pid; pid=$(tmux list-panes -t "=job-$name" -F '#{pane_pid}' 2>/dev/null | head -1)
    local leaf; leaf=$(ps -eo pid=,ppid=,args= | awk -v root="$pid" '{p[$1]=$2; a[$1]=substr($0, index($0,$3))} END{best=""; bd=-1; for(k in p){d=0;x=k; while(x in p && x!=root && d<40){x=p[x];d++} if(x==root && d>bd && a[k] !~ /^(sleep|tail|tmux)/){bd=d;best=a[k]}} print best}' | cut -c1-110)
    echo "LIVE    $name  hb=$hbage  :: $leaf"
  elif [ -f "$JD/$name.stopped" ]; then echo "STOPPED $name"
  elif [ -f "$JD/$name.done" ]; then echo "DONE    $name  $(grep -oE '\[claude-job\] DONE [0-9T:-]+' "$log" 2>/dev/null | tail -1 | cut -c19-)"
  elif grep -q 'GAVE UP\|limit wait exhausted' "$log" 2>/dev/null; then echo "GAVE-UP $name  :: $(grep -vE '^\[claude-job\]|^\s*$' "$log" | tail -1 | cut -c1-110)"
  elif [ -f "$JD/$name.hb" ]; then echo "DIED    $name  hb=$hbage  :: no tmux, no done file — check dmesg/df; \`$0 sweep\` resumes it (max 2)"
  elif [ ! -s "$log" ]; then echo "NOSTART $name  :: brief only, empty log (never started, or died before the heartbeat existed)"
  else echo "ENDED?  $name  :: no done file, no terminal line (pre-heartbeat job) :: $(grep -vE '^\[claude-job\]|^\s*$' "$log" | tail -1 | cut -c1-90)"
  fi
}

# The job ledger (#8606): one record per start / done / stop, with who launched it and why, pushed to the ops repo
# so any box or the phone can answer "where did this job come from?". Best effort: it never fails or delays a job.
ledger() {
  local jl; jl="$(dirname "$0")/job-ledger.sh"; [ -f "$jl" ] || jl="$SL/scripts/workers/job-ledger.sh"
  [ -f "$jl" ] && JOB_LEDGER_TOKENS="${JOB_LEDGER_TOKENS:-}" bash "$jl" "$@" >/dev/null 2>&1; return 0
}

# `where`: one line a dispatcher can compare across boxes (job-where.sh, box.sh pick and spare-lane.py ask for it).
where_line() {
  local cores load load5 mem cap cur room disk live ready wk acct pf pace logins
  cores=$(nproc); load=$(cut -d' ' -f1 /proc/loadavg); load5=$(cut -d' ' -f2 /proc/loadavg)
  mem=$(awk '/MemAvailable/{printf "%d", $2/1024}' /proc/meminfo)
  if [ "$HOST" != hetzner ]; then  # guest hosts and gex45: what the slice still allows, if that is less
    cap=$(systemctl show sourcelibrary.slice -p MemoryMax --value 2>/dev/null); cur=$(systemctl show sourcelibrary.slice -p MemoryCurrent --value 2>/dev/null)
    case "$cap$cur" in *[!0-9]*|"") ;; *) room=$(( (cap - cur) / 1048576 )); [ "$room" -lt "$mem" ] && mem=$room ;; esac
  fi
  disk=$(df -BG --output=avail "$DATA" | tail -1 | tr -dc '0-9')
  live=$(tmux ls -F '#{session_name}' 2>/dev/null | grep -c '^job-')
  # May a job start here now? The one answer `start` also acts on (ready_state, #70).
  ready=$(ready_state); wk=$(weekly_pct)
  # account= lets job-where.sh look up this box's 5-hour and weekly headroom (#6751); logins change.
  acct=$(python3 -c 'import json;print(json.load(open("/root/.claude.json"))["oauthAccount"]["emailAddress"])' 2>/dev/null)
  # pace= is the pace guard's last decision for that login: slots/why/age in min. Anything but burn= is fail-open
  # (meter-error:..., burn-unknown:..., no-account), shown here so a blind guard is visible from the mesh (#7869).
  pf=/root/claude-pace/${acct:-?}.slots; pace="-"
  [ -s "$pf" ] && pace="$(tr ' ' '/' < "$pf" | tr -d '\n')/$(( ($(date +%s) - $(stat -c %Y "$pf")) / 60 ))m"
  # logins= the box's other Claude logins (#931); job-where.sh scores each as its own row. Last, so readers that
  # split on spaces keep every field they had; "-" when there are none.
  logins=$(extra_logins "${acct:-}")
  echo "host=$HOST cores=$cores load1=$load load5=$load5 mem_free_mb=$mem job_disk_free_gb=$disk root_free_gb=$(root_free_gb) root_free_pct=$(root_free_pct) live_jobs=$live weekly_pct=${wk:-?} account=${acct:-?} ready=$ready pace=$pace logins=${logins:--} drain=$(d=$(drain_released); echo "${d:--}")"
}

# Claim guard (#239). On 2026-11-13 job error-zoo-site-244 commented "taking this" on #244 at 13:22Z, and a second job
# was started on #244 at ~14:10Z by a session that had not read the thread; both worked the same issue. `start`
# now reads the Lands issue's comments from the last CLAIM_HOURS (12) and refuses (exit 10) when a line starting
# "taking" or "claiming" ("taking this (job X)", "Taking step 2 (job X)", "spare-lane: taking this") names someone else:
# any such line that does not contain this job's name (or, for a moved
# <name>-mv job, the name it was moved from). It prints who claimed it and when. `--force-claim`, JOB_FORCE_CLAIM=1, or a
# `Force-claim: <why>` header in the brief (the only way through box.sh, which passes no flags) starts it anyway.
# GitHub unreadable: a note, and the start goes ahead (fail open: an outage must not stop every lane).
CLAIM_HOURS=${CLAIM_HOURS:-12}
issue_claim_lines() {  # $1 issue, $2 repo, $3 since (ISO) -> "<created_at>\t<first claim line>" per comment
  gh api --paginate "repos/$2/issues/$1/comments?since=$3&per_page=100" --jq '.[] | select(.created_at >= "'"$3"'") | . as $c
    | [.body | split("\n")[] | select(test("^[\\s*_`]*([\\w-]+:\\s*)?(taking|claiming)\\b"; "i"))][0] // empty | [$c.created_at, .[0:200]] | @tsv'
}
claim_guard() {  # $1 job name, $2 brief; landing_contract must have run. Prints and returns 10 when someone else holds the claim.
  local name="$1" since out others own
  [ "${JOB_FORCE_CLAIM:-0}" = 1 ] && { echo "claim guard: skipped (--force-claim)"; return 0; }
  [ -n "$(brief_header Force-claim "$2")" ] && { echo "claim guard: skipped (Force-claim header: $(brief_header Force-claim "$2"))"; return 0; }
  [ "$LC_ISSUE_SRC" = "Lands header" ] || return 0
  case "$LC_ISSUE" in ""|none) return 0 ;; esac
  since=$(date -u -d "$CLAIM_HOURS hours ago" +%FT%TZ)
  if ! out=$(issue_claim_lines "$LC_ISSUE" "${LC_ISSUE_REPO:-$REPO}" "$since" 2>/dev/null); then
    echo "note: could not read the comments on #$LC_ISSUE; claim not checked"; return 0
  fi
  own="${name%-mv}"; own=$(printf '%s' "$own" | sed 's/[.[\*^$/]/\\&/g')
  others=$(printf '%s\n' "$out" | grep . | grep -viE "(^|[^a-z0-9_-])(job-)?$own(-mv)?([^a-z0-9_-]|$)")
  [ -z "$others" ] && return 0
  echo "REFUSED: #$LC_ISSUE was claimed in the last ${CLAIM_HOURS} h by another job or session:"
  printf '%s\n' "$others" | while IFS=$'\t' read -r at line; do echo "  $at  $line"; done
  echo "  Ask that job or session first (claude-job.sh status, /root/bin/situation). To start anyway: claude-job.sh start --force-claim $name <brief>, or a 'Force-claim: <why>' header line through box.sh."
  return 10
}

[ -n "${CLAUDE_JOB_LIB:-}" ] && return 0 2>/dev/null
case "${1:-status}" in
  start)
    shift; pos=()
    for a in "$@"; do [ "$a" = --force-claim ] && JOB_FORCE_CLAIM=1 || pos+=("$a"); done  # not exported: the job must not inherit it
    name="${pos[0]:-}"; brief="${pos[1]:-}"; [ -f "$brief" ] || { echo "no brief file $brief"; exit 2; }
    brief_login_home "$brief" || exit 2
    [ -n "${JOB_CLAUDE_HOME:-}" ] && export CLAUDE_CONFIG_DIR="$JOB_CLAUDE_HOME"
    # An empty brief launched harmony-authors-a and -b on 2026-10-21: each ran with only the HEADLESS RULES.
    grep -q '[^[:space:]]' "$brief" || { echo "REFUSED: brief file $brief is empty"; exit 2; }
    refuse_login_without_profile
    # An OCR/translation brief names its router cell and k/n, or says it is untested (#7701, brief-route-check.sh).
    rc_script="$SL/scripts/workers/brief-route-check.sh"
    if [ -f "$rc_script" ]; then rc_out=$(bash "$rc_script" "$brief") || { echo "$rc_out"; exit 8; }; echo "route check: $rc_out"
    else echo "note: $rc_script not on this box yet; route header not checked"; fi
    # A job estimated at 25% or more of a login's week needs Derek's yes first (#1863, brief-cost-check.sh).
    cc_script="$SL/scripts/workers/brief-cost-check.sh"
    if [ -f "$cc_script" ]; then cc_out=$(bash "$cc_script" "$brief") || { echo "$cc_out"; exit 11; }; echo "cost check: $cc_out"
    else echo "note: $cc_script not on this box yet; Cost header not checked"; fi
    # Preflight (#6223, #70): a job started on a full root disk dies silently with an empty log, and one on a spent
    # account cannot run. Both refusals come from ready_state, the answer `where` prints, so the two cannot differ.
    start_refusal "$name" "$(ready_state)" || exit $?
    landing_contract "$name" "$brief"; claim_guard "$name" "$brief" || exit $?
    if ! why=$(preflight_auth); then
      echo "REFUSED: claude on this box did not answer a one-line preflight ($why). Log in (claude, then /login), or JOB_SKIP_PREFLIGHT=1."
      auth_fail_report "$name" "$brief" "refused at start: $why"
      exit 7
    fi
    d="$(wt_dir "$name")"
    if [ ! -d "$d" ]; then
      git -C "$SL" fetch -q origin main && git -C "$SL" worktree add -q "$d" -b "job-$name" origin/main || exit 3
      ln -s "$SL/node_modules" "$d/node_modules"
    fi
    mkdir -p "$d/src/lib/vendor"; cp "$SL/src/lib/vendor/lamejs-bundle.js" "$d/src/lib/vendor/" 2>/dev/null || true
    link_transcripts "$name"
    [ "$(realpath "$brief")" = "$JD/$name.brief.txt" ] || cp "$brief" "$JD/$name.brief.txt"
    landing_contract "$name" "$JD/$name.brief.txt"
    for sk in $(brief_skills "$JD/$name.brief.txt"); do
      [ -f "$d/.claude/skills/${sk#*:}/SKILL.md" ] || [ "${sk#*:}" != "$sk" ] || echo "note: brief names Skill: $sk, but .claude/skills/$sk/SKILL.md is not on main; the job is told to use it anyway"
    done
    [ "$LC_ISSUE_SRC" = "Lands header" ] && [ "$LC_PR" != auto ] || echo "note: brief has no 'Lands: #NNNN' / 'PR: yes|no' header lines; the landing check will guess (issue: ${LC_ISSUE:-none found}${LC_ISSUE_SRC:+ from $LC_ISSUE_SRC}; PR: only if it commits)"
    rm -f "$JD/$name.done" "$JD/$name.state.md" "$JD/$name.session"
    if [ -n "${JOB_CLAUDE_HOME:-}" ]; then echo "$JOB_CLAUDE_HOME" > "$JD/$name.claude-home"; else rm -f "$JD/$name.claude-home"; fi
    tmux new -d -s "job-$name" "$0 _run $name"
    sleep 20  # a job that dies at launch must say so here, not look blank in `status` (#5709)
    if tmux has-session -t "=job-$name" 2>/dev/null || [ -f "$JD/$name.done" ]; then
      echo "started job-$name (tmux) → $LOGD/$name.log"
      ledger record start "$name" "$JD/$name.brief.txt"
    else echo "job-$name DIED within 20 s:"; tail -5 "$LOGD/$name.log"; exit 4; fi ;;
  resume)
    name="$2"
    job_claude_home "$name"
    refuse_login_without_profile
    if ! why=$(preflight_auth); then
      echo "REFUSED: claude on this box did not answer a one-line preflight ($why). Log in (claude, then /login), or JOB_SKIP_PREFLIGHT=1."
      exit 7
    fi
    rm -f "$JD/$name.done"
    tmux new -d -s "job-$name" "MAX_RESUMES=${MAX_RESUMES} $0 _run_resume $name"
    echo "resuming job-$name (tmux) → $LOGD/$name.log" ;;
  _run) run "$2" ;;
  _run_resume) run "$2" manual ;;
  _resume) run "$2" manual ;;  # name used by sessions started before 2026-10-01's rewrite
  status)  # jobs started in the last ${2:-3} days, plus anything still live; `status 30` looks further back
    [ "$HOST" = cloudlayer ] && systemctl show sourcelibrary.slice -p MemoryCurrent | sed 's/MemoryCurrent=/slice memory bytes: /'
    { tmux ls -F '#{session_name}' 2>/dev/null | sed -n 's/^job-//p'
      find "$JD" -maxdepth 1 -name '*.brief.txt' -mtime -"${2:-3}" -printf '%f\n' | sed 's/\.brief\.txt$//'; } | sort -u |
      while read -r n; do job_state "$n"; done | sort > "/tmp/cj-status.$$"
    # DONE jobs older than a day are counted, not listed: the list is for what needs eyes.
    since=$(date -u -d '1 day ago' +%FT%T)
    awk -v since="$since" '$1!="DONE" || $3>=since' "/tmp/cj-status.$$"
    echo "-- $(awk -v since="$since" '$1=="DONE" && $3<since' "/tmp/cj-status.$$" | wc -l) older DONE jobs not listed (see \`ls -t $JD/*.done\`)"
    rm -f "/tmp/cj-status.$$"
    [ -s "$JD/decisions.txt" ] && { echo "-- decisions for Derek (last 5; all in $JD/decisions.txt):"; tail -5 "$JD/decisions.txt" | cut -c1-200; } ;;
  sweep)  # cron: resume jobs that DIED (heartbeat era only: needs a .hb file), at most twice each
    ledger flush &   # ledger records a GitHub outage left spooled (#8606)
    for hb in "$JD"/*.hb; do [ -f "$hb" ] || continue; n=$(basename "$hb" .hb)
      tmux has-session -t "=job-$n" 2>/dev/null && continue
      [ -f "$JD/$n.done" ] || [ -f "$JD/$n.stopped" ] && { rm -f "$hb"; continue; }
      k=$(grep -c '\[claude-job\] sweep-resume' "$LOGD/$n.log" 2>/dev/null || true)
      if [ "${k:-0}" -ge 2 ]; then
        echo "[claude-job] sweep gave up after 2 resumes $(date -u +%FT%TZ)" >> "$LOGD/$n.log"; rm -f "$hb"
        cp=$(checkpoint "$n" "died twice")
        ntfy_job high warning "Job DIED twice, not resumed: $n" "Check dmesg/df on the box; \`claude-job.sh resume $n\` by hand.${cp:+ Work checkpointed to $cp.}"; continue; fi
      # Not logged in: a resume would die the same way and spend one of the two (#5627). Wait for a login.
      if [ -z "${swept_auth:-}" ]; then swept_auth=ok; why=$(preflight_auth); src=$?; [ $src -eq 0 ] || swept_auth="$why"; fi
      if [ "${src:-0}" -eq 2 ]; then  # busy, not logged out: the next sweep retries, no resume spent, no page
        echo "[claude-job] sweep held: preflight timed out, box busy $(date -u +%FT%TZ)" >> "$LOGD/$n.log"; continue
      fi
      if [ "$swept_auth" != ok ]; then
        grep -q '\[claude-job\] sweep held: not logged in' "$LOGD/$n.log" 2>/dev/null || {
          echo "[claude-job] sweep held: not logged in ($swept_auth) $(date -u +%FT%TZ)" >> "$LOGD/$n.log"
          auth_fail_report "$n" "$JD/$n.brief.txt" "sweep could not resume it: $swept_auth"; }
        continue
      fi
      echo "[claude-job] sweep-resume $((k+1))/2: no tmux, no done file, heartbeat $(( ($(date +%s)-$(cat "$hb"))/60 ))m old $(date -u +%FT%TZ)" >> "$LOGD/$n.log"
      dmesg -T 2>/dev/null | grep -i 'killed process' | tail -1 >> "$LOGD/$n.log"
      tmux new -d -s "job-$n" "$0 _run_resume $n"
    done ;;
  log) tail -"${3:-40}" "$LOGD/$2.log" ;;
  note)  # steer a running job (#6534): the job reads its inbox at each step (HEADLESS RULES)
    [ -n "${2:-}" ] && [ -n "${3:-}" ] || { echo "usage: claude-job.sh note <name> \"<message>\""; exit 2; }
    [ -f "$JD/$2.brief.txt" ] || { echo "no job named $2 on $HOST"; exit 1; }
    printf '[%s] %s\n' "$(date -u +%FT%TZ)" "$3" >> "$JD/$2.inbox"
    if tmux has-session -t "=job-$2" 2>/dev/null; then echo "noted for job-$2 (live)"; else echo "noted for job-$2 (not running; read on resume)"; fi ;;
  stop) touch "$JD/$2.stopped"; tmux kill-session -t "=job-$2" && echo "stopped job-$2"
    ledger record stopped "$2" "$JD/$2.brief.txt"
    cp=$(checkpoint "$2" stopped); [ -n "$cp" ] && echo "work checkpointed to $cp" ;;
  move) move_by_hand "${2:-}" "${3:-}"; exit $? ;;  # stop here, checkpoint, continue as <name>-mv on another box (#70)
  _reap) reap_if_clean "$2"; tail -1 "$LOGD/$2.log" ;;  # test/one-off: apply the reap rule to one job
  _land) landing_check "$2" ;;  # test/one-off: would this job count as landed?
  reader)  # review-and-take's one independent read per batch (v3#1718); run by the job itself, in its own login
    [ -s "${2:-}" ] || { echo "usage: claude-job.sh reader <packet-file>   (each item: the diff or plan, its evidence, its undo; not your conclusion)"; exit 2; }
    run_reader "$2"; exit $? ;;
  ctx)  # fresh session per stage (#7869): the job asks at each stage boundary whether to hand over to a fresh session
    [ -n "${2:-}" ] || { echo "usage: claude-job.sh ctx <name>"; exit 2; }
    job_claude_home "$2"; ctx_verdict "$2" ;;
  backtest)  # every finished job on this box: the verdict as logged (what Derek was paged) vs the check run again NOW
    # TSV: name, logged verdict, new verdict. The new column sees today's state (later comments, reaped worktrees).
    for b in "$JD"/*.brief.txt; do n=$(basename "$b" .brief.txt); [ -f "$JD/$n.done" ] || continue
      old=$(grep -h '\[claude-job\] landing:' "$LOGD/$n.log" 2>/dev/null | tail -1 | sed 's/.*landing: //')
      [ -n "$old" ] || continue  # finished before there was a landing check
      printf '%s\t%s\t%s\n' "$n" "$old" "$(landing_check "$n")"
    done ;;
  where) where_line ;;
  drain) drain_cmd "${2:-status}" "${3:-}"; exit $? ;;  # Derek's reserve, released per week (#1949)
esac
