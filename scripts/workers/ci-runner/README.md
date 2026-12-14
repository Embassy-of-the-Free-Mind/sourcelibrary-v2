# Self-hosted CI runners: leftovers, memory limit, alarm (v3#952)

PRIOR ART: scripts/workers/JOB-HOSTS.md covers the job boxes, not the runner units; scripts/workers/ci-queue-alarm.sh
watches the queue, not the runners. Nothing else in the repo set up the runner units (they came from the runner's
own `svc.sh` template, by hand).

Nine runners serve this repo (v3#1121, 2026-11-26; sl-web-4's two moved to gex45 on 2026-12-11, #1987, when it became the
app box): `gex45-1..8` (X64) and `cloudlayer-1` (ARM64,
labels `self-hosted,Linux,sl,ARM64`). Each is a systemd unit `actions.runner.Embassy-of-the-Free-Mind-sourcelibrary-v3.<name>.service`
running as the unprivileged `gha` account. On gex45 and cloudlayer it sits inside `sourcelibrary.slice`, the memory group
the box's Claude jobs share; on sl-web-4, which has no jobs, in the runners' own `cirunners.slice` (sizing in that file).
cloudlayer had three until 2026-11-26: two `next-build`s at once overran its 14 GB slice (#952), so one is left there.

## What a stalled runner looks like

- At GitHub (`gh api repos/Embassy-of-the-Free-Mind/sourcelibrary-v3/actions/runners`) the runner is `offline`, or
  `online` and `busy` for far longer than any job runs. PR checks queue for half an hour instead of minutes.
- On the box, `systemd-cgls -u <unit>` shows processes in the runner's unit that are older than its current job: a
  `next build` or `node` hours old, with no `Runner.Worker` above it. `systemctl status <unit>` may say `failed`.
- `cat /sys/fs/cgroup/sourcelibrary.slice/memory.pressure`: a `full avg60` in the tens means every job in the group is
  waiting on memory, the runners' and everyone else's.

Why it happened on 2026-11-24: the runner's unit template has `KillMode=process`, so a cancelled job's `next build`
kept running after the job, and a runner restart did not end it either (systemd only stopped the main process). Three
of those filled the slice; the runners stopped answering GitHub for 4.5 hours.

## The three commands that clear one

```
systemctl kill -s KILL --kill-whom=all <unit>
systemctl reset-failed <unit>
systemctl start <unit>
```

Then check it is `online` at GitHub. Do one runner at a time; a running job on that runner is lost.

## What now prevents it

| Piece | File | What it does |
|---|---|---|
| Job-completed hook | `job-completed.sh` → `reap.sh hook` | The runner runs it after every job, cancelled and timed-out ones included (`ACTIONS_RUNNER_HOOK_JOB_COMPLETED`). Ends every process in the runner unit's own cgroup except the hook's own ancestors (`runsvc.sh`, `RunnerService.js`, `Runner.Listener`, `Runner.Worker`), the hook itself and a runner self-update. TERM, then KILL after 10 s. Logs to the journal as `ci-runner-reap`. |
| Idle reaper | `sl-ci-runner-reap.timer` → `reap.sh idle` | Every 5 min. For each runner unit with no `Runner.Worker` (no job), ends processes older than 300 s that no longer descend from the unit's main process (orphans). The net for a job whose hook never ran (Worker killed, runner crash). |
| Unit drop-in | `infrastructure/systemd/ci-runner/<box>.conf` | `KillMode=control-group` (a restart ends everything in the unit), `MemoryMax` per runner below the slice's, `OOMPolicy=continue` + `Restart=on-failure` (a job over the limit loses its biggest process, exit 137; the runner stays up), the hook's environment variable, and `NODE_OPTIONS=--max-old-space-size=4096`: Node halves its default heap (4,144 MB to 2,096 MB) inside a cgroup limited below about 15 GB, and the type check needs more than 2 GB. |
| Alarm | `../ci-runner-alarm.sh` | Every 5 min from cron on cloudlayer. Pages once (and once on clear) when a runner is offline at GitHub for 30 min, or the slice's `full` memory stall is over 50 % for 15 min. |

Nothing matches processes by name across the box: both reapers read only `/sys/fs/cgroup/<runner unit>/` .

## Install, check, put back (as root, from a checkout)

```
scripts/workers/ci-runner/install.sh files          # reaper scripts + timer; touches no runner
scripts/workers/ci-runner/install.sh unit <unit>    # one runner; refuses while it has a job or another is offline
scripts/workers/ci-runner/install.sh status         # every runner: drop-in, KillMode, MemoryMax, hook, GitHub state
scripts/workers/ci-runner/install.sh revert <unit>  # put one back
# a NEW runner <box>-N: creates the gha account, unpacks the pinned runner release, registers it, writes the drop-in.
# The registration token goes on stdin (never argv, never printed):
gh api -X POST repos/Embassy-of-the-Free-Mind/sourcelibrary-v3/actions/runners/registration-token --jq .token \
  | ssh <box> '<checkout>/scripts/workers/ci-runner/install.sh register N'
```

The box needs `node`, `git`, `gh` (no login: workflows pass their own token), `python3`, `jq` and `build-essential`.
sl-web-4 has no gh login, so `unit` and `revert` cannot run their GitHub idle check there: use `--force` while the
runner is idle, and read its state at GitHub from main.

Put back without a checkout:
`rm /etc/systemd/system/<unit>.d/ci-runner-952.conf && systemctl daemon-reload && systemctl restart <unit>`.
The unit's settings before the change are in `/etc/systemd/system/<unit>.d/ci-runner-952.previous`.

Tests: `test-alarm.sh` (fixtures, touches no runner). The hook and the idle reaper were tested on fake runner units
and on real cancelled and timed-out jobs; results on v3#952.
