#!/bin/bash
# PRIOR ART: none — the runner's ACTIONS_RUNNER_HOOK_JOB_COMPLETED takes a script path and no arguments; this is that path.
# Runs after every job on a self-hosted runner (v3#952): ends what the job left in this runner unit. Its output is the
# job log's "Complete runner" step. Installed as /usr/local/lib/sl-ci-runner/job-completed.sh; never fails the job.
"$(dirname "$(readlink -f "$0")")/reap.sh" hook || true
exit 0
