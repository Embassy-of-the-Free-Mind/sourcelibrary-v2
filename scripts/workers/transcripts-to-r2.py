#!/usr/bin/env python3
# PRIOR ART: scripts/workers/transcripts-to-volume.py (step 1g: MOVES idle transcript folders to a second disk; it
#   never archives, and boxes without a second disk get nothing from it); disk-steward.sh step 3 (the verified R2
#   archive this feeds: tar + zstd, upload, full read-back, entry count, then remove). Neither knows which transcript
#   belongs to a finished job, nor whether the offsite backup already holds it.
#
# Chooses the Claude Code transcript folders disk-steward.sh's step 3 may archive to R2 (#367; Derek 2026-11-21:
# "Yes, all boxes, with the backup kept as the second copy"). This script only SELECTS; the archive itself is the
# steward's archive_one, the same verified routine every other cold folder goes through.
#   transcripts-to-r2.py --jobs-dir /root/claude-jobs --open-list <file> /root/.claude/projects /root/.claude-milo/projects
# A folder <home>/projects/<F> (or the real folder its link points at, after step 1g moved it) is a candidate only
# when ALL of:
#   1. it is a FINISHED job's: its name (the session's working directory, slashes as dashes) names a job in
#      --jobs-dir as `job-<name>` or `jobs-<name>` (the longest such name wins, so job `foo` never claims `foo-2`'s
#      folder), and that job has its <name>.done file. Interactive sessions (-root-sourcelibrary, -tmp) never are.
#   2. nothing in it was written for --counted-idle-days (default 1) when the claude-usage ledger (--ledger-state,
#      scripts/workers/claude-usage-ledger.mjs, #367) has counted every transcript in it, else for --idle-days
#      (default 16: without the ledger, /admin/tokens and spend-vs-output read the last 15 days of raw transcripts);
#   3. no process holds a file in it or works inside it;
#   4. the second copy exists: a restic snapshot tagged `transcripts` for this host (restic-transcripts.sh, nightly)
#      began AFTER the folder's newest write and lists a path that contains the folder's real path. No restic, no
#      readable snapshot, or a folder outside every snapshot path: nothing is archived, and the line says so.
#   5. it holds at least --min-mb (default 50): a small folder frees nothing worth a restore.
# Output, one line per candidate, for the steward's list:  <newest epoch> <kb> <real path> <pointer path> <link or ->
# The pointer goes to --pointer-dir/<home>/<F>.IN-R2.txt, never inside projects/, which Claude Code lists itself.
# Kept folders are printed to stderr as "keep <path> (<GB>): <why>" when --verbose.
import argparse, json, os, re, subprocess, sys, time
from datetime import datetime


def newest_write(root):
    newest = 0.0
    for d, ds, fs in os.walk(root):
        for n in fs:
            try: newest = max(newest, os.lstat(os.path.join(d, n)).st_mtime)
            except OSError: pass
    return newest or os.lstat(root).st_mtime


def size_kb(root):
    total = 0
    for d, ds, fs in os.walk(root):
        for n in fs:
            try: total += os.lstat(os.path.join(d, n)).st_blocks * 512
            except OSError: pass
    return total // 1024


def jobs(jobs_dir):
    """{name: done?} for every job the wrapper has a brief or a done file for."""
    out = {}
    try: names = os.listdir(jobs_dir)
    except OSError: return out
    for n in names:
        m = re.match(r'^([A-Za-z0-9_-]+)\.(brief\.txt|done)$', n)
        if m: out[m.group(1)] = out.get(m.group(1), False) or m.group(2) == 'done'
    return out


def job_of(folder, known):
    """The longest known job name the folder names as job-<name> or jobs-<name> at a word boundary."""
    best = None
    for name in known:
        if best and len(name) <= len(best): continue
        if re.search(r'(?:^|-)jobs?-' + re.escape(name) + r'(?:-|$)', folder): best = name
    return best


def parse_time(s):
    # restic writes nanoseconds and a zone: 2026-11-21T02:30:01.772370986Z
    s = re.sub(r'(\.\d{6})\d+', r'\1', s.replace('Z', '+00:00'))
    return datetime.fromisoformat(s).timestamp()


def snapshots(args):
    """[(start epoch, [paths])] of this host's transcript snapshots, or (None, why)."""
    if args.snapshots_json:
        try: data = json.load(open(args.snapshots_json))
        except (OSError, ValueError) as e: return None, f'snapshot list {args.snapshots_json} unreadable: {e}'
    else:
        if not os.path.exists(args.restic_env): return None, f'no restic config {args.restic_env} on this box'
        cmd = (f'source {args.restic_env} && restic snapshots --tag transcripts --host "$(hostname)" '
               '--latest 1 --json --no-lock')
        try: r = subprocess.run(['bash', '-c', cmd], capture_output=True, text=True, timeout=300)
        except subprocess.TimeoutExpired: return None, 'restic snapshots timed out'
        if r.returncode != 0: return None, f'restic snapshots failed: {r.stderr.strip()[:200]}'
        try: data = json.loads(r.stdout or '[]')
        except ValueError: return None, 'restic snapshots printed no JSON'
    snaps = [(parse_time(s['time']), [p.rstrip('/') for p in s.get('paths', [])]) for s in data or []]
    if not snaps: return None, 'no restic snapshot tagged transcripts for this host'
    return snaps, None


def backed_up(real, newest, snaps):
    return any(t > newest and any(real == p or real.startswith(p + '/') for p in paths) for t, paths in snaps)


def ledger_state(path):
    """(state, start of covers_from in epoch s, why) of the claude-usage ledger; state None when unusable."""
    if not path: return None, 0, 'no ledger given'
    try: st = json.load(open(path))
    except (OSError, ValueError) as e: return None, 0, f'ledger state unreadable: {e}'
    if st.get('pending'): return None, 0, 'a ledger run is in progress'
    try: start = datetime.fromisoformat(st['covers_from'] + 'T00:00:00+00:00').timestamp()
    except (KeyError, ValueError): return None, 0, 'ledger state has no covers_from'
    return st, start, ''


def counted(p, st, start):
    """Whether the ledger has counted every transcript under p (the projects/<F> path it walks): all bytes read, or
    written before covers_from (never the ledger's, nor any reader's window). Mirrors claude-usage-ledger checkCounted."""
    files = st.get('files', {})
    for d, ds, fs in os.walk(p, followlinks=True):
        for n in fs:
            if not n.endswith('.jsonl'): continue
            f = os.path.join(d, n)
            try: size, mtime = os.stat(f).st_size, os.stat(f).st_mtime
            except OSError: continue
            rec = files.get(f)
            if rec and rec.get('off', 0) >= size: continue
            if not rec and mtime < start: continue
            return False
    return True


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('projects', nargs='+')
    ap.add_argument('--jobs-dir', default='/root/claude-jobs')
    ap.add_argument('--idle-days', type=float, default=16, help='idle days for a folder the ledger has not counted')
    ap.add_argument('--counted-idle-days', type=float, default=1, help='idle days once the ledger counted it (#367)')
    ap.add_argument('--ledger-state', help='claude-usage ledger state.json; absent = the --idle-days rule for all')
    ap.add_argument('--min-mb', type=float, default=50)
    ap.add_argument('--open-list')
    ap.add_argument('--pointer-dir', default='/root/claude-transcripts-in-r2')
    ap.add_argument('--restic-env', default='/root/.config/restic-hetzner.env')
    ap.add_argument('--snapshots-json', help='restic snapshots --json output (tests)')
    ap.add_argument('--verbose', action='store_true')
    args = ap.parse_args()

    known = jobs(args.jobs_dir)
    lst, lstart, lwhy = ledger_state(args.ledger_state)
    opened = set()
    if args.open_list:
        with open(args.open_list, errors='replace') as f: opened = {l.rstrip('\n') for l in f}
    held = lambda p: any(o == p or o.startswith(p + '/') for o in opened)
    now = time.time()
    snaps, why_none = None, None
    keep = []
    cands = []
    for proj in args.projects:
        home = os.path.basename(os.path.dirname(os.path.abspath(proj))).lstrip('.') or 'claude'
        try: names = sorted(os.listdir(proj))
        except OSError: continue
        for f in names:
            p = os.path.join(proj, f)
            if not os.path.isdir(p): continue          # a dangling link, a file
            real = os.path.realpath(p)
            link = p if os.path.islink(p) else '-'
            j = job_of(f, known)
            if not j: continue                          # not a job's session: never archived here
            if not known[j]: keep.append((p, None, f'job {j} has no .done')); continue
            newest = newest_write(real)
            idle_d = (now - newest) / 86400
            if idle_d < min(args.idle_days, args.counted_idle_days): keep.append((p, None, f'written {idle_d:.0f} d ago')); continue
            if idle_d < args.idle_days:
                if lst is None: keep.append((p, None, f'written {idle_d:.0f} d ago and not counted: {lwhy}')); continue
                if not counted(p, lst, lstart): keep.append((p, None, f'written {idle_d:.0f} d ago and the usage ledger has not counted it yet')); continue
            kb = size_kb(real)
            if kb < args.min_mb * 1024: continue
            if held(real) or held(p): keep.append((p, kb, 'open files or a process working inside it')); continue
            if snaps is None and why_none is None: snaps, why_none = snapshots(args)
            if why_none: keep.append((p, kb, f'no second copy: {why_none}')); continue
            if not backed_up(real, newest, snaps): keep.append((p, kb, 'no restic snapshot holds it yet')); continue
            ptr = os.path.join(args.pointer_dir, home, f + '.IN-R2.txt')
            cands.append((int(newest), kb, real, ptr, link))
    # "newest kb path\tpointer\tlink": the steward's other candidate lines are "newest kb path", and a path may
    # hold spaces, so the two extra fields ride after tabs.
    for n, kb, real, ptr, link in cands: print(f'{n} {kb} {real}\t{ptr}\t{link}')
    if args.verbose:
        for p, kb, why in keep:
            print(f'  keep transcript {p}{f" ({kb / 1048576:.2f} GB)" if kb else ""}: {why}', file=sys.stderr)
    tot = sum(c[1] for c in cands)
    print(f'  transcripts for R2: {len(cands)} finished-job folder(s) idle {args.counted_idle_days:g}+ d and counted '
          f'(or {args.idle_days:g}+ d) and backed up '
          f'({tot / 1048576:.1f} GB)' + (f'; none archivable: {why_none}' if why_none else ''), file=sys.stderr)


if __name__ == '__main__':
    main()
